import { afterEach, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { SQL } from "bun";
import type { MigrationSet } from "./migrate";
import { openPostgres, type PostgresOptions, type PostgresSettings } from "./postgres";
import type { HubStore } from "./store";
import { type Link, linkTo, testPostgres, testSchema } from "./testing";

const target = testPostgres();
const LONG = 30_000;

const EVENTS = `CREATE TABLE events (id INTEGER PRIMARY KEY, session_id TEXT NOT NULL, seq INTEGER NOT NULL, visible INTEGER NOT NULL, op_id TEXT, payload TEXT NOT NULL) STRICT;
CREATE UNIQUE INDEX events_seq ON events(session_id, seq)`;
const PEOPLE = `CREATE TABLE people (id TEXT PRIMARY KEY, name TEXT NOT NULL, age INTEGER, share REAL) STRICT;
CREATE UNIQUE INDEX people_name ON people(name);
CREATE TABLE pets (owner TEXT NOT NULL REFERENCES people(id) ON DELETE CASCADE, nr INTEGER NOT NULL, name TEXT, PRIMARY KEY (owner, nr)) STRICT;
CREATE TABLE notes (id INTEGER PRIMARY KEY, text TEXT NOT NULL) STRICT`;

const set = (...sqls: string[]): MigrationSet[] => [
  {
    module: "main",
    core: true,
    migrations: sqls.map((sql, index) => ({ version: index + 1, name: `m${index + 1}`, sql })),
  },
];
const FIRST = set(EVENTS, PEOPLE);

const stores: HubStore[] = [];
const links: Link[] = [];

afterEach(async () => {
  await Promise.all(stores.splice(0).map((store) => store.close()));
  for (const link of links.splice(0)) {
    link.close();
  }
});

describe.skipIf(target === null)("the hub's data in Postgres", () => {
  const settings = target as PostgresSettings;
  const deaths: Error[] = [];
  const warnings: string[] = [];

  const open = async (schema: string, more: Partial<PostgresOptions> = {}): Promise<HubStore> => {
    const store = await openPostgres({
      settings,
      schema,
      migrations: FIRST,
      warn: (message) => warnings.push(message),
      fatal: (error) => deaths.push(error),
      ...more,
    });
    stores.push(store);
    return store;
  };
  const outside = async <T>(work: (sql: SQL) => Promise<T>): Promise<T> => {
    const sql = new SQL({
      adapter: "postgres",
      hostname: settings.host,
      port: settings.port,
      username: settings.user,
      password: settings.password,
      database: settings.database,
      max: 1,
    });
    try {
      return await work(sql);
    } finally {
      await sql.close();
    }
  };
  const people = (store: HubStore) => store.db.query("SELECT * FROM people ORDER BY id").all();

  test(
    "what was settled is there after a new start: inserts, changes, moved keys, cascades and numbers",
    async () => {
      const schema = testSchema();
      const first = await open(schema);
      expect(first.settled()).toBeNull();
      const { db } = first;
      db.run(
        "INSERT INTO people VALUES ('a', ?, 41, 0.25), ('b', 'Mert', NULL, NULL), ('c', 'Can', 9007199254740991, 1)",
        ["Ayşe \u0000 😀"],
      );
      db.run("INSERT INTO pets VALUES ('a', 1, 'Boncuk'), ('b', 1, 'Pamuk'), ('b', 2, 'Karabaş')");
      db.run("INSERT INTO notes (text) VALUES ('one'), ('two')");
      await first.settled();
      db.run("UPDATE people SET age = age + 1 WHERE id = 'a'");
      db.run("DELETE FROM people WHERE id = 'b'");
      db.run("UPDATE pets SET nr = 7 WHERE owner = 'a'");
      db.run("INSERT OR REPLACE INTO people VALUES ('d', 'Can', 1, 2)");
      expect(first.settled()).not.toBeNull();
      await first.close();
      const second = await open(schema);
      expect(people(second)).toEqual([
        { id: "a", name: "Ayşe \u2400 😀", age: 42, share: 0.25 },
        { id: "d", name: "Can", age: 1, share: 2 },
      ]);
      expect(second.db.query("SELECT * FROM pets").all()).toEqual([{ owner: "a", nr: 7, name: "Boncuk" }]);
      second.db.run("INSERT INTO notes (text) VALUES ('three')");
      expect(second.db.query("SELECT max(id) AS id FROM notes").get()).toEqual({ id: 3 });
    },
    LONG,
  );

  test(
    "messages go to Postgres only, in order and once, and leave with their session",
    async () => {
      const schema = testSchema();
      const store = await open(schema);
      const stored: [string, number][] = [];
      store.remote?.onEventsStored((lastSeqs) => stored.push(...lastSeqs));
      const insert = store.db.query(
        "INSERT INTO events (session_id, seq, visible, op_id, payload) VALUES (?, ?, 1, ?, ?)",
      );
      for (let seq = 1; seq <= 3000; seq += 1) {
        insert.run("s1", seq, seq === 7 ? "op" : null, `line ${seq} \\u0000 ${"x".repeat(50)}`);
      }
      insert.run("s2", 1, null, "y".repeat(12_000_000));
      insert.run("s2", 2, null, "after the large one");
      await store.settled();
      expect(new Map(stored)).toEqual(
        new Map([
          ["s1", 3000],
          ["s2", 2],
        ]),
      );
      const table = store.remote?.table("events") ?? "";
      const count = async () =>
        store.remote?.read(
          `SELECT session_id, count(*) AS n, max(seq) AS last, sum(length(payload)) AS chars FROM ${table} GROUP BY session_id ORDER BY session_id`,
        );
      expect(await count()).toMatchObject([
        { session_id: "s1", n: 3000, last: 3000 },
        { session_id: "s2", n: 2, last: 2, chars: 12_000_019 },
      ]);
      expect(
        await store.remote?.read(`SELECT payload FROM ${table} WHERE session_id = $1 AND seq = $2`, [
          "s1",
          7,
        ]),
      ).toEqual([{ payload: `line 7 \\u0000 ${"x".repeat(50)}` }]);
      store.db.run("DELETE FROM events WHERE seq < 2990");
      await store.settled();
      expect(await count()).toHaveLength(2);
      store.db.run("DELETE FROM events WHERE session_id = 's1'");
      store.remote?.run(`DELETE FROM ${store.remote.table("events")} WHERE session_id = $1`, ["s1"]);
      expect(await count()).toMatchObject([{ session_id: "s2", n: 2 }]);
      await store.close();
      const next = await open(schema);
      expect(next.db.query("SELECT count(*) AS n FROM events").get()).toEqual({ n: 0 });
    },
    LONG,
  );

  test(
    "nothing counts as settled before Postgres has it, and one transaction arrives whole or not at all",
    async () => {
      const schema = testSchema();
      const link = linkTo(settings);
      links.push(link);
      const store = await open(schema, { settings: link.settings, leaseSeconds: 1 });
      link.hold();
      store.db.transaction(() => {
        store.db.run("INSERT INTO people VALUES ('a', 'Ayşe', 1, 1)");
        store.db.run("INSERT INTO pets VALUES ('a', 1, 'Boncuk')");
      })();
      let settled = false;
      const waiting = store.settled()?.then(
        () => {
          settled = true;
        },
        () => undefined,
      );
      await Bun.sleep(300);
      expect(settled).toBe(false);
      const seen = () =>
        outside(async (sql) => [
          ...(await sql.unsafe(
            `SELECT (SELECT count(*) FROM ${schema}.people)::int AS people, (SELECT count(*) FROM ${schema}.pets)::int AS pets`,
          )),
        ]);
      expect(await seen()).toMatchObject([{ people: 0, pets: 0 }]);
      link.release();
      await waiting;
      expect(settled).toBe(true);
      expect(await seen()).toMatchObject([{ people: 1, pets: 1 }]);
    },
    LONG,
  );

  test(
    "while Postgres is away the hub waits, and nothing is lost or doubled when it is back",
    async () => {
      const schema = testSchema();
      const link = linkTo(settings);
      links.push(link);
      warnings.length = 0;
      const store = await open(schema, { settings: link.settings });
      const insert = store.db.query(
        "INSERT INTO events (session_id, seq, visible, payload) VALUES ('s', ?, 1, 'x')",
      );
      for (let seq = 1; seq <= 400; seq += 1) {
        insert.run(seq);
        if (seq % 100 === 50) {
          link.cut();
          setTimeout(() => link.mend(), 150);
        }
        void store.settled()?.catch(() => undefined);
        await Bun.sleep(1);
      }
      await store.settled();
      expect(
        await store.remote?.read(
          `SELECT count(*) AS n, max(seq) AS last FROM ${store.remote.table("events")}`,
        ),
      ).toEqual([{ n: 400, last: 400 }]);
      expect(warnings).toContain("Postgres is back");
      expect(deaths).toEqual([]);
    },
    LONG,
  );

  test(
    "a row Postgres refuses is left out with a warning, and everything beside it is kept",
    async () => {
      const schema = testSchema();
      deaths.length = 0;
      warnings.length = 0;
      const store = await open(schema);
      const far = randomBytes(6000).toString("base64");
      store.db.transaction(() => {
        store.db.run("INSERT INTO people VALUES ('a', 'Ayşe', 1, 1)");
        store.db.run("INSERT INTO people VALUES (?, 'Far', 2, 1)", [far]);
        store.db.run("INSERT INTO people VALUES ('b', 'Banu', 3, 1)");
        store.db.run("INSERT INTO pets VALUES ('a', 1, 'Boncuk')");
      })();
      await store.settled();
      store.db.run("INSERT INTO people VALUES (?, 'One', 4, 1)", ["x\0"]);
      store.db.run("INSERT INTO people VALUES (?, 'Two', 5, 1)", ["x\u2400"]);
      await store.settled();
      expect(deaths).toEqual([]);
      expect(warnings).toEqual(["Postgres refused rows; they are gone after a restart"]);
      await store.close();
      const again = await open(schema);
      expect(people(again)).toEqual([
        { id: "a", name: "Ayşe", age: 1, share: 1 },
        { id: "b", name: "Banu", age: 3, share: 1 },
        { id: "x\u2400", name: "Two", age: 5, share: 1 },
      ]);
      expect(again.db.query("SELECT * FROM pets").all()).toEqual([{ owner: "a", nr: 1, name: "Boncuk" }]);
    },
    LONG,
  );

  test(
    "a table of its own in Postgres takes rows in order, and a search index of SQLite stays at home",
    async () => {
      const schema = testSchema();
      deaths.length = 0;
      warnings.length = 0;
      const index = "CREATE VIRTUAL TABLE words USING fts5(word, content = '', contentless_delete = 1)";
      const store = await open(schema, { migrations: set(EVENTS, PEOPLE, index) });
      const { remote } = store;
      if (remote === null) {
        throw new Error("no Postgres");
      }
      store.db.run("INSERT INTO words (rowid, word) VALUES (1, 'local')");
      const kept = await remote.read<{ name: string }>(
        "SELECT table_name AS name FROM information_schema.tables WHERE table_schema = $1 AND table_name LIKE 'words%'",
        [schema],
      );
      expect(kept).toEqual([]);
      const table = remote.table("shelf");
      await remote.read(`CREATE TABLE ${table} (id bigint PRIMARY KEY, body text NOT NULL, words tsvector)`);
      const text = `INSERT INTO ${table} SELECT id, body, array_to_tsvector(string_to_array(words, ' ')) FROM json_to_recordset($1::text::json) AS r(id bigint, body text, words text) ON CONFLICT (id) DO NOTHING`;
      const put = (id: number, words: string, body = "text"): void =>
        remote.put({ table: "shelf", key: ["id"], text, rows: [{ id, body, words }] });
      put(1, "first");
      remote.run(`DELETE FROM ${table} WHERE id = $1`, [1]);
      put(2, "second", "a\0b \ud800");
      put(3, "x".repeat(5000));
      put(4, "fourth");
      expect(await remote.read(`SELECT id, body FROM ${table} ORDER BY id`)).toEqual([
        { id: 2, body: "a\u2400b \ufffd" },
        { id: 4, body: "text" },
      ]);
      expect(
        await remote.read(`SELECT id FROM ${table} WHERE words @@ $1::text::tsquery`, ["'fou':*"]),
      ).toEqual([{ id: 4 }]);
      expect(deaths).toEqual([]);
      expect(warnings).toEqual(["Postgres refused rows; they are gone after a restart"]);
      await store.close();
      const again = await open(schema, { migrations: set(EVENTS, PEOPLE, index) });
      expect(again.db.query("SELECT rowid FROM words WHERE words MATCH 'local'").all()).toEqual([]);
      expect(await again.remote?.read(`SELECT count(*) AS n FROM ${table}`)).toEqual([{ n: 2 }]);
    },
    LONG,
  );

  test(
    "one hub per database: the next one waits for the first to end, and takes over from one that vanished",
    async () => {
      const schema = testSchema();
      const first = await open(schema, { leaseSeconds: 2 });
      await expect(open(schema, { connectWaitMs: 100, leaseSeconds: 0.2 })).resolves.toBeDefined();
      deaths.length = 0;
      first.db.run("INSERT INTO people VALUES ('late', 'Late', 1, 1)");
      await expect(Promise.resolve(first.settled())).rejects.toThrow("another hub has taken over");
      expect(deaths).toHaveLength(1);
      deaths.length = 0;
      const third = testSchema();
      const holding = await open(third);
      const refused = open(third, { connectWaitMs: 0, leaseSeconds: 1 });
      await Bun.sleep(300);
      await holding.close();
      expect(people(await refused)).toEqual([]);
    },
    LONG,
  );

  test(
    "a newer build changes the tables with their rows, an older one is refused, and foreign tables stay",
    async () => {
      const schema = testSchema();
      const first = await open(schema);
      first.db.run("INSERT INTO people VALUES ('a', 'Ayşe', 1, 1)");
      first.db.run("INSERT INTO notes (text) VALUES ('kept')");
      first.db.run("INSERT INTO events (session_id, seq, visible, payload) VALUES ('s', 1, 1, 'kept too')");
      await first.close();
      await outside((sql) => sql.unsafe(`CREATE TABLE ${schema}.mine (id int)`));
      const newer = set(
        EVENTS,
        PEOPLE,
        "ALTER TABLE people ADD COLUMN town TEXT NOT NULL DEFAULT 'İzmir'; UPDATE people SET age = 50; DROP TABLE notes; CREATE TABLE teams (id TEXT PRIMARY KEY) STRICT; ALTER TABLE events ADD COLUMN extra TEXT",
      );
      const second = await open(schema, { migrations: newer });
      second.db.run("INSERT INTO teams VALUES ('t')");
      second.db.run(
        "INSERT INTO events (session_id, seq, visible, payload, extra) VALUES ('s', 2, 1, 'new', 'e')",
      );
      await second.close();
      const third = await open(schema, { migrations: newer });
      expect(people(third)).toEqual([{ id: "a", name: "Ayşe", age: 50, share: 1, town: "İzmir" }]);
      expect(third.db.query("SELECT * FROM teams").all()).toEqual([{ id: "t" }]);
      expect(
        await third.remote?.read(
          `SELECT seq, payload, extra FROM ${third.remote.table("events")} ORDER BY seq`,
        ),
      ).toEqual([
        { seq: 1, payload: "kept too", extra: null },
        { seq: 2, payload: "new", extra: "e" },
      ]);
      await third.close();
      await expect(open(schema)).rejects.toThrow("an older build cannot open newer data");
      const names = await outside((sql) =>
        sql.unsafe(
          "SELECT table_name AS name FROM information_schema.tables WHERE table_schema = $1 ORDER BY 1",
          [schema],
        ),
      );
      expect(names.map((row: { name: string }) => row.name)).toEqual([
        "_hub",
        "_migrations",
        "_schema_owners",
        "events",
        "mine",
        "people",
        "pets",
        "teams",
      ]);
    },
    LONG,
  );

  test(
    "the database remembers its hub, and a wrong address or password says so without the password",
    async () => {
      const schema = testSchema();
      const store = await open(schema);
      await store.remote?.bind("hub1hub1hub1");
      await store.remote?.bind("hub1hub1hub1");
      await expect(store.remote?.bind("hub2hub2hub2") ?? Promise.resolve()).rejects.toThrow(
        "belongs to the hub hub1hub1hub1",
      );
      const wrong = open(testSchema(), {
        settings: { ...settings, password: "not-the-password" },
        connectWaitMs: 500,
      });
      const error = await wrong.catch((reason: unknown) => reason);
      expect(String(error)).toContain("cannot use Postgres at");
      expect(String(error)).not.toContain("not-the-password");
      await expect(
        open(testSchema(), { settings: { ...settings, port: 1 }, connectWaitMs: 300 }),
      ).rejects.toThrow("cannot use Postgres at");
      await expect(
        open(testSchema(), { settings: { ...settings, host: "nowhere.invalid" }, connectWaitMs: 300 }),
      ).rejects.toThrow("cannot use Postgres at nowhere.invalid");
    },
    LONG,
  );
});
