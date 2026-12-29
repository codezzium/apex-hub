import { afterEach, describe, expect, test } from "bun:test";
import { systemClock } from "@apex-hub/server-kernel";
import { type HubStore, openDatabase, openPostgres, type PostgresSettings } from "@apex-hub/server-store";
import { testPostgres, testSchema } from "@apex-hub/server-store/testing";
import { type ArchiveLimits, createArchivedJournal } from "./archive";
import { createJournal, type EventInput, type Journal } from "./journal";
import eventsSql from "./migrations/0001-events.sql" with { type: "text" };

const target = testPostgres();
const LIMITS: ArchiveLimits = {
  rows: 20,
  bytes: 4000,
  totalBytes: 9000,
  waitingBytes: 10_000_000,
  pressureBytes: 5_000_000,
};
const OUTBOX = "CREATE TABLE waiting (id TEXT PRIMARY KEY) STRICT";
const stores: HubStore[] = [];

afterEach(async () => {
  await Promise.all(stores.splice(0).map((store) => store.close()));
});

describe.skipIf(target === null)("a journal whose messages are in Postgres", () => {
  const settings = target as PostgresSettings;
  const failures: Error[] = [];

  const open = async (schema: string, limits = LIMITS): Promise<{ store: HubStore; journal: Journal }> => {
    const store = await openPostgres({
      settings,
      schema,
      migrations: [
        {
          module: "main",
          core: true,
          migrations: [
            { version: 1, name: "events", sql: eventsSql },
            { version: 2, name: "waiting", sql: OUTBOX },
          ],
        },
      ],
      warn: () => undefined,
      fatal: (error) => failures.push(error),
    });
    stores.push(store);
    if (store.remote === null) {
      throw new Error("no remote store");
    }
    const journal = await createArchivedJournal(store.db, systemClock, () => undefined, store.remote, limits);
    await journal.keep((table) => `op_id IN (SELECT id FROM ${table("waiting")})`);
    return { store, journal };
  };

  const event = (n: number, more: Partial<EventInput> = {}): EventInput => ({
    runId: "r",
    stream: "out",
    offFrom: n,
    offTo: n + 1,
    kind: "assistant",
    subtype: null,
    lane: "main",
    visible: n % 3 !== 0,
    opId: n % 10 === 1 ? `op${n}` : null,
    payload: `${n} ${"x".repeat((n * 37) % 300)}`,
    ...more,
  });
  const inMemory = (store: HubStore): number =>
    store.db.query<{ n: number }, []>("SELECT count(*) AS n FROM events").get()?.n ?? -1;

  test("answers like the one in SQLite at every place, while only the newest messages stay in memory", async () => {
    const schema = testSchema();
    const db = openDatabase(":memory:");
    db.run(eventsSql);
    const plain = createJournal(db, systemClock, () => undefined);
    const first = await open(schema);
    const same = async (journal: Journal): Promise<void> => {
      const strip = (rows: readonly { seq: number; payload: string; opId: string | null }[]) =>
        rows.map(({ seq, payload, opId }) => [seq, payload, opId]);
      for (const sessionId of ["a", "b", "none"]) {
        expect(journal.head(sessionId)).toBe(plain.head(sessionId));
        for (const limit of [1, 7, 60]) {
          for (const before of [undefined, 1, 2, 90, 131, 180, 199, 200, 5000]) {
            const options = before === undefined ? { limit } : { before, limit };
            const [mine, theirs] = [
              await journal.window(sessionId, options),
              plain.window(sessionId, options),
            ];
            expect([sessionId, options, strip(mine.items), mine.olderSeq]).toEqual([
              sessionId,
              options,
              strip(theirs.items),
              theirs.olderSeq,
            ]);
          }
          for (const after of [0, 50, 179, 180, 190, 199, 200, 300]) {
            expect(strip(await journal.after(sessionId, after, limit))).toEqual(
              strip(plain.after(sessionId, after, limit)),
            );
          }
        }
        expect(journal.seqOf(sessionId, "op1")).toBe(plain.seqOf(sessionId, "op1"));
        expect(journal.seqOf(sessionId, "op191")).toBe(plain.seqOf(sessionId, "op191"));
      }
    };
    for (let n = 1; n <= 200; n += 1) {
      for (const [sessionId, part] of [
        ["a", 1],
        ["b", 2],
      ] as const) {
        if (n % part === 0) {
          first.journal.append(sessionId, [event(n)]);
          plain.append(sessionId, [event(n)]);
        }
      }
      if (n % 25 === 0) {
        await first.store.settled();
      }
    }
    await first.store.settled();
    await Bun.sleep(5);
    expect(inMemory(first.store)).toBeLessThan(70);
    await same(first.journal);
    expect(first.journal.append("a", [event(1)])).toEqual({ fromSeq: 1, toSeq: 1, duplicate: true });
    await first.store.close();
    const second = await open(schema);
    expect(inMemory(second.store)).toBe(0);
    await same(second.journal);
    second.journal.append("a", [event(201)]);
    plain.append("a", [event(201)]);
    await same(second.journal);
    second.journal.deleteSession("a");
    plain.deleteSession("a");
    await same(second.journal);
    await second.store.close();
    const third = await open(schema);
    await same(third.journal);
    db.close();
  }, 60_000);

  test("finds the message above a point and what happened to it, in memory and in Postgres", async () => {
    const schema = testSchema();
    const db = openDatabase(":memory:");
    db.run(eventsSql);
    const plain = createJournal(db, systemClock, () => undefined);
    const first = await open(schema);
    const said: Readonly<Record<number, Partial<EventInput>>> = {
      3: { kind: "user_input", visible: true, opId: "one" },
      4: { kind: "command_lifecycle", visible: false },
      40: { kind: "user_input", visible: false, opId: "hidden" },
      41: { kind: "user_input", visible: true, lane: "sub", opId: null },
      60: { kind: "user_input", visible: true, opId: "two" },
      61: { kind: "notice", subtype: "delivery_dropped", visible: false },
      62: { kind: "notice", subtype: "forked", visible: true },
      63: { kind: "notice", subtype: "account_switched", visible: true },
      150: { kind: "result", visible: true },
      195: { kind: "user_input", visible: true, opId: "three" },
      198: { kind: "command_lifecycle", visible: false },
    };
    for (let n = 1; n <= 200; n += 1) {
      first.journal.append("a", [event(n, { opId: null, ...said[n] })]);
      plain.append("a", [event(n, { opId: null, ...said[n] })]);
      if (n % 25 === 0) {
        await first.store.settled();
      }
    }
    await first.store.settled();
    await Bun.sleep(5);
    expect(inMemory(first.store)).toBeLessThan(70);
    const same = async (journal: Journal): Promise<void> => {
      const found = [];
      for (const before of [1, 3, 4, 45, 60, 61, 180, 195, 196, 201, 900]) {
        const mine = await journal.prompt("a", before);
        expect([before, mine?.seq, mine?.payload]).toEqual([
          before,
          plain.prompt("a", before)?.seq,
          plain.prompt("a", before)?.payload,
        ]);
        found.push(mine?.seq ?? null);
      }
      expect(found).toEqual([null, null, 3, 3, 3, 60, 60, 60, 195, 195, 195]);
      for (const after of [0, 4, 61, 150, 197, 198, 300]) {
        const seqs = (rows: readonly { seq: number }[]) => rows.map(({ seq }) => seq);
        expect(seqs(await journal.marks("a", after))).toEqual(seqs(plain.marks("a", after)));
      }
      expect((await journal.marks("a", 3)).map(({ seq }) => seq)).toEqual([4, 61, 62, 150, 198]);
      expect(await journal.prompt("none", 9)).toBeNull();
    };
    await same(first.journal);
    await first.store.close();
    await same((await open(schema)).journal);
    db.close();
  }, 60_000);

  test("messages that are still needed stay in memory, also after a new start", async () => {
    const schema = testSchema();
    const first = await open(schema);
    first.store.db.run("INSERT INTO waiting VALUES ('op1')");
    for (let n = 1; n <= 100; n += 1) {
      first.journal.append("a", [event(n)]);
    }
    await first.store.settled();
    await Bun.sleep(5);
    const ops = (store: HubStore) =>
      store.db
        .query<{ op_id: string }, []>("SELECT op_id FROM events WHERE op_id = 'op1' OR op_id = 'op11'")
        .all();
    expect(ops(first.store)).toEqual([{ op_id: "op1" }]);
    await first.store.close();
    const second = await open(schema);
    expect(ops(second.store)).toEqual([{ op_id: "op1" }]);
    second.store.db.run("DELETE FROM waiting");
    for (let n = 101; n <= 200; n += 1) {
      second.journal.append("a", [event(n)]);
    }
    await second.store.settled();
    await Bun.sleep(5);
    expect(ops(second.store)).toEqual([]);
  }, 30_000);

  test("too many messages that wait for the database end the hub instead of its memory", async () => {
    failures.length = 0;
    const { store, journal } = await open(testSchema(), { ...LIMITS, waitingBytes: 5000 });
    for (let n = 1; n <= 60; n += 1) {
      journal.append("a", [event(n, { payload: "x".repeat(100) })]);
    }
    expect(failures.map((error) => error.message)).toEqual([
      "too many messages wait for Postgres; the hub starts again and reads them from the machines",
    ]);
    await expect(Promise.resolve(store.settled())).rejects.toThrow("too many messages");
  });
});
