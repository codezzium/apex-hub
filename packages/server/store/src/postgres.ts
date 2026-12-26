import { SQL } from "bun";
import { openDatabase } from "./database";
import { applyMigrations, MigrationError, type MigrationSet } from "./migrate";
import type { HubStore, Param, Row } from "./store";
import {
  EVENTS_TABLE,
  lastOfEach,
  quoted,
  sqlFor,
  type Table,
  type TableSql,
  tablesOf,
  watchChanges,
} from "./tables";

export const TLS_MODES = ["disable", "prefer", "require", "verify-ca", "verify-full"] as const;
export type TlsMode = (typeof TLS_MODES)[number];

export interface PostgresSettings {
  readonly host: string;
  readonly port: number;
  readonly database: string;
  readonly user: string;
  readonly password: string;
  readonly tls: TlsMode;
}

export interface PostgresOptions {
  readonly settings: PostgresSettings;
  readonly migrations: readonly MigrationSet[];
  readonly now?: () => number;
  readonly schema?: string;
  readonly warn: (message: string, detail: object) => void;
  readonly fatal: (error: Error) => void;
  readonly connectWaitMs?: number;
  readonly leaseSeconds?: number;
}

export class PostgresError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PostgresError";
  }
}

const DEFAULT_SCHEMA = "apex_hub";
const LEASE_TABLE = "_hub";
const LEDGER_TABLE = "_migrations";
const CONNECTIONS = 5;
const CONNECT_SECONDS = 10;
const CONNECT_WAIT_MS = 30_000;
const LEASE_SECONDS = 10;
const LOOK_MS = 50;
const TELL_MS = 2000;
const CLOSE_WAIT_MS = 10_000;
const RETRY_MS: readonly number[] = [100, 200, 500, 1000, 2000, 5000];
const PART_BYTES = 8 * 1024 * 1024;
const PART_ROWS = 2000;
const INT8 = 20;
const NUMERIC = 1700;
const TRY_AGAIN: ReadonlySet<string> = new Set(["08", "40", "53", "55", "57", "58"]);
const READ_ONLY = "25006";
const BAD_ROWS: ReadonlySet<string> = new Set(["21", "22", "23", "54"]);
const AWAY = /CONNECT|TIMEOUT|CLOSED|SOCKET|TLS|RESOLVE|DNS/;

const reasonOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

function mayPass(error: unknown): boolean {
  if (!(error instanceof SQL.PostgresError)) {
    return false;
  }
  const state = error.errno;
  return state === undefined
    ? AWAY.test(error.code)
    : state === READ_ONLY || TRY_AGAIN.has(state.slice(0, 2));
}

function refusesRows(error: unknown): boolean {
  return error instanceof SQL.PostgresError && BAD_ROWS.has(error.errno?.slice(0, 2) ?? "");
}

function asNumbers<T>(result: T[] & { readonly columns?: SQL.ResultColumn[] | null }): T[] {
  const wide = (result.columns ?? [])
    .filter((column) => column.type === INT8 || column.type === NUMERIC)
    .map((column) => column.name);
  for (const row of result) {
    if (typeof row !== "object" || row === null) {
      continue;
    }
    for (const name of wide) {
      const value: unknown = Reflect.get(row, name);
      if (typeof value === "string") {
        Reflect.set(row, name, Number(value));
      }
    }
  }
  return [...result];
}

function* inParts(rows: readonly Row[], key: readonly string[]): Generator<string> {
  let part: Row[] = [];
  let bytes = 0;
  for (const row of lastOfEach(rows, key)) {
    const size = Object.values(row).reduce<number>(
      (sum, value) => sum + (typeof value === "string" ? value.length : 20),
      0,
    );
    if (part.length > 0 && (part.length >= PART_ROWS || bytes + size > PART_BYTES)) {
      yield JSON.stringify(part);
      part = [];
      bytes = 0;
    }
    part.push(row);
    bytes += size;
  }
  if (part.length > 0) {
    yield JSON.stringify(part);
  }
}

interface Statement {
  readonly text: string;
  readonly params: readonly Param[];
  readonly puts?: string;
}

interface Batch {
  readonly version: number;
  readonly statements: readonly Statement[];
  readonly stored: ReadonlyMap<string, number>;
}

interface Waiter {
  readonly version: number;
  readonly done: () => void;
  readonly failed: (error: Error) => void;
}

interface LedgerRow {
  readonly module: string;
  readonly version: number;
  readonly name: string;
}

function knownSets(sets: readonly MigrationSet[], ledger: readonly LedgerRow[]): MigrationSet[] {
  return sets.flatMap((set) => {
    const applied = ledger.filter((row) => row.module === set.module);
    const unknown = applied.find((row) => row.version > set.migrations.length);
    if (unknown !== undefined) {
      throw new MigrationError(
        `module "${set.module}" has applied migration ${unknown.version} (${unknown.name}) that this build does not know; an older build cannot open newer data`,
      );
    }
    return applied.length === 0 ? [] : [{ ...set, migrations: set.migrations.slice(0, applied.length) }];
  });
}

export async function openPostgres(options: PostgresOptions): Promise<HubStore> {
  const { settings, warn } = options;
  const schema = options.schema ?? DEFAULT_SCHEMA;
  const leaseSeconds = options.leaseSeconds ?? LEASE_SECONDS;
  const connectWaitMs = options.connectWaitMs ?? CONNECT_WAIT_MS;
  const now = options.now ?? Date.now;
  const holder = crypto.randomUUID();
  const at = (name: string): string => `${quoted(schema)}.${quoted(name)}`;
  const lease = at(LEASE_TABLE);
  const where = `${settings.host}:${settings.port}/${settings.database}`;
  const sql = new SQL({
    adapter: "postgres",
    hostname: settings.host,
    port: settings.port,
    username: settings.user,
    password: settings.password,
    database: settings.database,
    max: CONNECTIONS,
    connectionTimeout: CONNECT_SECONDS,
    tls: settings.tls,
  });

  const until = async <T>(what: string, attempt: () => Promise<T | null>, waitMs: number): Promise<T> => {
    const from = Date.now();
    let told = false;
    for (;;) {
      let failure = what;
      try {
        const found = await attempt();
        if (found !== null) {
          return found;
        }
      } catch (error) {
        if (!mayPass(error)) {
          throw new PostgresError(`cannot use Postgres at ${where}: ${reasonOf(error)}`);
        }
        failure = reasonOf(error);
      }
      if (Date.now() - from >= waitMs) {
        throw new PostgresError(`cannot use Postgres at ${where}: ${failure}`);
      }
      if (!told && Date.now() - from > TELL_MS) {
        told = true;
        warn("the hub waits for its database", { reason: failure });
      }
      await Bun.sleep(Math.min(500, Math.max(10, waitMs / 20)));
    }
  };

  const db = openDatabase(":memory:");
  db.run("PRAGMA recursive_triggers = ON");

  const beat = `UPDATE ${lease} SET beat = now() WHERE holder = $1`;
  const lost = (): PostgresError =>
    new PostgresError(`another hub has taken over the database at ${where}; only one hub can use it`);
  const together = async (statements: readonly Statement[]): Promise<void> => {
    await sql.begin(async (tx) => {
      const [mine, ...rest] = await Promise.allSettled([
        tx.unsafe(beat, [holder]),
        ...statements.map(({ text, params }) => tx.unsafe(text, [...params])),
      ]);
      for (const result of [mine, ...rest]) {
        if (result?.status === "rejected") {
          throw result.reason;
        }
      }
      if (mine?.status !== "fulfilled" || mine.value.affectedRows !== 1) {
        throw lost();
      }
    });
  };

  const rowByRow = async (statements: readonly Statement[]): Promise<void> => {
    const refused = new Map<string, { rows: number; reason: string }>();
    await sql.begin(async (tx) => {
      if ((await tx.unsafe(beat, [holder])).affectedRows !== 1) {
        throw lost();
      }
      const put = async (text: string, rows: readonly Row[], table: string): Promise<void> => {
        try {
          await tx.savepoint((sp) => sp.unsafe(text, [JSON.stringify(rows)]));
        } catch (error) {
          if (!refusesRows(error)) {
            throw error;
          }
          if (rows.length > 1) {
            const half = Math.ceil(rows.length / 2);
            await put(text, rows.slice(0, half), table);
            await put(text, rows.slice(half), table);
            return;
          }
          refused.set(table, { rows: (refused.get(table)?.rows ?? 0) + 1, reason: reasonOf(error) });
        }
      };
      for (const { text, params, puts } of statements) {
        if (puts === undefined) {
          await tx.unsafe(text, [...params]);
        } else {
          await put(text, JSON.parse(String(params[0])), puts);
        }
      }
    });
    for (const [table, { rows, reason }] of refused) {
      warn("Postgres refused rows; they are gone after a restart", { table, rows, reason });
    }
  };

  const load = async (tables: readonly Table[]): Promise<void> => {
    const contents = await Promise.all(
      tables.map(async (table) => ({
        table,
        rows: asNumbers<Row>(await sql.unsafe<Row[]>(sqlFor(schema, table).select)),
      })),
    );
    db.run("PRAGMA foreign_keys = OFF");
    db.transaction(() => {
      for (const { table, rows } of contents) {
        const names = table.columns.map((column) => column.name);
        db.run(`DELETE FROM ${quoted(table.name)}`);
        const insert = db.prepare<unknown, Param[]>(
          `INSERT INTO ${quoted(table.name)} (${names.map(quoted).join(", ")}) VALUES (${names.map(() => "?").join(", ")})`,
        );
        for (const row of rows) {
          insert.run(...names.map((name) => row[name] ?? null));
        }
      }
    })();
    db.run("PRAGMA foreign_keys = ON");
  };

  const rowsOf = (table: Table): Row[] =>
    db
      .prepare<Row, []>(
        `SELECT ${table.columns.map((column) => quoted(column.name)).join(", ")} FROM ${quoted(table.name)}`,
      )
      .all();

  const layOut = async (tables: readonly Table[], before: ReadonlySet<string>): Promise<void> => {
    const statements: Statement[] = [];
    const add = (text: string, params: readonly Param[] = []): void => {
      statements.push({ text, params });
    };
    const current = new Set(tables.map((table) => table.name));
    for (const name of before) {
      if (!current.has(name) && name !== EVENTS_TABLE) {
        add(`DROP TABLE IF EXISTS ${at(name)}`);
      }
    }
    for (const table of tables) {
      const texts = sqlFor(schema, table);
      if (table.name !== EVENTS_TABLE) {
        add(`DROP TABLE IF EXISTS ${at(table.name)}`);
        add(texts.create);
        for (const part of inParts(rowsOf(table), table.key)) {
          add(texts.put, [part]);
        }
        continue;
      }
      const existing = await sql.unsafe<{ name: string; type: string }[]>(
        "SELECT column_name AS name, data_type AS type FROM information_schema.columns WHERE table_schema = $1 AND table_name = $2",
        [schema, table.name],
      );
      if (existing.length === 0) {
        add(texts.create);
        add(`CREATE INDEX events_visible ON ${at(table.name)} (session_id, visible, seq)`);
        add(`CREATE INDEX events_op ON ${at(table.name)} (session_id, op_id) WHERE op_id IS NOT NULL`);
        continue;
      }
      const wanted = new Map(table.columns.map((column) => [column.name, column]));
      for (const column of existing) {
        if (wanted.get(column.name)?.type !== column.type) {
          throw new MigrationError(`the column events.${column.name} cannot be changed in Postgres this way`);
        }
        wanted.delete(column.name);
      }
      for (const column of wanted.values()) {
        if (column.required) {
          throw new MigrationError(`the new column events.${column.name} must allow null`);
        }
        add(`ALTER TABLE ${at(table.name)} ADD COLUMN ${quoted(column.name)} ${column.type}`);
      }
    }
    await together(statements);
  };

  let applied = 0;
  let small: Table[] = [];
  try {
    await until("no answer", async () => (await sql.unsafe("SELECT 1 AS ok"))[0] ?? null, connectWaitMs);
    await sql.unsafe(`CREATE SCHEMA IF NOT EXISTS ${quoted(schema)}`);
    await sql.unsafe(
      `CREATE TABLE IF NOT EXISTS ${lease} (id bigint PRIMARY KEY CHECK (id = 1), holder text, beat timestamptz NOT NULL, hub_id text)`,
    );
    await sql.unsafe(`INSERT INTO ${lease} (id, beat) VALUES (1, now()) ON CONFLICT (id) DO NOTHING`);
    await until(
      "another hub is using this database; stop it first",
      async () =>
        (
          await sql.unsafe<{ id: string }[]>(
            `UPDATE ${lease} SET holder = $1, beat = now() WHERE holder IS NULL OR beat < now() - make_interval(secs => $2) RETURNING id`,
            [holder, leaseSeconds],
          )
        )[0] ?? null,
      connectWaitMs + leaseSeconds * 1000,
    );
    const [found] = await sql.unsafe<{ ledger: string | null }[]>("SELECT to_regclass($1)::text AS ledger", [
      `${quoted(schema)}.${quoted(LEDGER_TABLE)}`,
    ]);
    const existed = (found?.ledger ?? null) !== null;
    let before: ReadonlySet<string> = new Set();
    if (existed) {
      const ledger = asNumbers<LedgerRow>(
        await sql.unsafe<LedgerRow[]>(`SELECT module, version, name FROM ${at(LEDGER_TABLE)}`),
      );
      applyMigrations(db, knownSets(options.migrations, ledger), now);
      const loaded = tablesOf(db);
      before = new Set(loaded.map((table) => table.name));
      await load(loaded.filter((table) => table.name !== EVENTS_TABLE));
    }
    applied = applyMigrations(db, options.migrations, now).length;
    const tables = tablesOf(db);
    small = tables.filter((table) => table.name !== EVENTS_TABLE);
    if (!existed || applied > 0) {
      await layOut(tables, before);
    }
    watchChanges(db, tables);
  } catch (error) {
    db.close();
    await sql.unsafe(`UPDATE ${lease} SET holder = NULL WHERE holder = $1`, [holder]).catch(() => undefined);
    await sql.close({ timeout: 1 }).catch(() => undefined);
    throw error;
  }

  const texts = new Map<string, TableSql>();
  const events = tablesOf(db).find((table) => table.name === EVENTS_TABLE);
  for (const table of [...small, ...(events === undefined ? [] : [events])]) {
    texts.set(table.name, sqlFor(schema, table));
  }
  const changes = db.prepare<{ n: number }, []>("SELECT total_changes() AS n");
  const touched = db.prepare<{ tbl: string }, []>("SELECT DISTINCT tbl FROM _changed");
  const removals = db.prepare<{ tbl: string; gone: string }, []>(
    "SELECT DISTINCT tbl, gone FROM _changed WHERE gone IS NOT NULL",
  );
  const forget = db.prepare<unknown, []>("DELETE FROM _changed");
  const changed = new Map(
    [...small, ...(events === undefined ? [] : [events])].map((table) => [
      table.name,
      db.prepare<Row, [string]>(
        `SELECT ${table.columns.map((column) => quoted(column.name)).join(", ")} FROM ${quoted(table.name)} WHERE rowid IN (SELECT row_id FROM _changed WHERE tbl = ? AND row_id IS NOT NULL) ORDER BY rowid`,
      ),
    ]),
  );
  const keys = new Map(tablesOf(db).map((table) => [table.name, table.key]));

  const storedListeners: ((lastSeqs: ReadonlyMap<string, number>) => void)[] = [];
  let asked: Statement[] = [];
  let waiters: Waiter[] = [];
  let seen = changes.get()?.n ?? 0;
  let version = 0;
  let committed = 0;
  let running = false;
  let closing = false;
  let dead: Error | null = null;
  let look: ReturnType<typeof setInterval> | undefined;
  let heart: ReturnType<typeof setInterval> | undefined;

  const die = (error: Error): void => {
    if (dead !== null) {
      return;
    }
    dead = error;
    clearInterval(look);
    clearInterval(heart);
    for (const waiter of waiters.splice(0)) {
      waiter.failed(error);
    }
    options.fatal(error);
  };

  const collect = (): Batch => {
    const statements: Statement[] = [];
    const stored = new Map<string, number>();
    const gone = new Map<string, Row[]>();
    for (const { tbl, gone: values } of removals.all()) {
      const parsed: (string | number | null)[] = JSON.parse(values);
      const row = Object.fromEntries(
        (keys.get(tbl) ?? []).map((name, index) => [name, parsed[index] ?? null]),
      );
      gone.set(tbl, [...(gone.get(tbl) ?? []), row]);
    }
    for (const [name, rows] of gone) {
      const params = [JSON.stringify(lastOfEach(rows, keys.get(name) ?? []))];
      statements.push({ text: texts.get(name)?.remove ?? "", params });
    }
    for (const { tbl } of touched.all()) {
      const rows = changed.get(tbl)?.all(tbl) ?? [];
      if (tbl === EVENTS_TABLE) {
        for (const row of rows) {
          stored.set(
            String(row.session_id),
            Math.max(stored.get(String(row.session_id)) ?? 0, Number(row.seq)),
          );
        }
      }
      for (const part of inParts(rows, keys.get(tbl) ?? [])) {
        statements.push({ text: texts.get(tbl)?.put ?? "", params: [part], puts: tbl });
      }
    }
    statements.push(...asked);
    asked = [];
    forget.run();
    seen = changes.get()?.n ?? 0;
    return { version, statements, stored };
  };

  const commit = async (batch: Batch): Promise<void> => {
    let away = 0;
    let send = together;
    for (let attempt = 0; ; attempt += 1) {
      try {
        await send(batch.statements);
        if (away > 0) {
          warn("Postgres is back", { awayMs: Date.now() - away });
        }
        return;
      } catch (error) {
        if (dead !== null) {
          throw dead;
        }
        if (send === together && refusesRows(error)) {
          send = rowByRow;
          continue;
        }
        if (!mayPass(error)) {
          throw error;
        }
        if (away === 0) {
          away = Date.now();
          warn("Postgres does not answer; the hub waits for it", { reason: reasonOf(error) });
        }
        await Bun.sleep(RETRY_MS[Math.min(attempt, RETRY_MS.length - 1)] ?? 1000);
      }
    }
  };

  const work = async (): Promise<void> => {
    try {
      while (dead === null && committed < version) {
        const batch = collect();
        if (batch.statements.length > 0) {
          await commit(batch);
        }
        committed = batch.version;
        const ready = waiters.filter((waiter) => waiter.version <= committed);
        waiters = waiters.filter((waiter) => waiter.version > committed);
        for (const waiter of ready) {
          waiter.done();
        }
        if (batch.stored.size > 0) {
          for (const listener of storedListeners) {
            listener(batch.stored);
          }
        }
        notice();
      }
    } catch (error) {
      die(error instanceof Error ? error : new Error(String(error)));
    } finally {
      running = false;
    }
  };

  function notice(): void {
    const n = changes.get()?.n ?? 0;
    if (n !== seen || asked.length > 0) {
      seen = n;
      version += 1;
    }
  }

  const start = (): void => {
    if (!running && dead === null && committed < version) {
      running = true;
      queueMicrotask(() => void work());
    }
  };

  const settled = (): Promise<void> | null => {
    if (dead !== null) {
      return Promise.reject(dead);
    }
    notice();
    if (committed >= version) {
      return null;
    }
    start();
    const wanted = version;
    return new Promise((done, failed) => {
      waiters.push({ version: wanted, done, failed });
    });
  };

  look = setInterval(() => {
    notice();
    start();
  }, LOOK_MS);
  look.unref?.();
  heart = setInterval(
    () => {
      sql
        .unsafe(beat, [holder])
        .then((result) => {
          if (result.affectedRows !== 1 && !closing) {
            die(lost());
          }
        })
        .catch(() => undefined);
    },
    (leaseSeconds * 1000) / 3,
  );
  heart.unref?.();

  return {
    db,
    settled,
    remote: {
      table: at,
      async read<T>(text: string, params: readonly Param[] = []) {
        await settled();
        for (let attempt = 0; ; attempt += 1) {
          try {
            return asNumbers<T>(await sql.unsafe<T[]>(text, [...params]));
          } catch (error) {
            if (attempt >= 2 || !mayPass(error)) {
              throw error;
            }
            await Bun.sleep(RETRY_MS[attempt] ?? 500);
          }
        }
      },
      put({ table, key, text, rows }) {
        for (const part of inParts(rows, key)) {
          asked.push({ text, params: [part], puts: table });
        }
      },
      run(text, params) {
        asked.push({ text, params });
      },
      onEventsStored(fn) {
        storedListeners.push(fn);
      },
      settled,
      fail(reason) {
        die(new PostgresError(reason));
      },
      async bind(hubId) {
        const [row] = await sql.unsafe<{ hub_id: string }[]>(
          `UPDATE ${lease} SET hub_id = coalesce(hub_id, $1) WHERE id = 1 RETURNING hub_id`,
          [hubId],
        );
        if (row?.hub_id !== hubId) {
          throw new PostgresError(
            `the database at ${where} belongs to the hub ${row?.hub_id ?? "?"}, but this data folder belongs to ${hubId}; use the data folder of that hub (it holds the SSH keys) or an empty database`,
          );
        }
      },
    },
    async close() {
      if (dead === null) {
        const rest = settled();
        closing = true;
        if (rest !== null) {
          await Promise.race([rest, Bun.sleep(CLOSE_WAIT_MS)]).catch(() => undefined);
        }
      }
      closing = true;
      clearInterval(look);
      clearInterval(heart);
      dead ??= new PostgresError("the hub is closed");
      await sql
        .unsafe(`UPDATE ${lease} SET holder = NULL WHERE holder = $1`, [holder])
        .catch(() => undefined);
      await sql.close({ timeout: 1 }).catch(() => undefined);
      db.close();
    },
  };
}
