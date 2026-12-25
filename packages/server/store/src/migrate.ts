import type { Database } from "bun:sqlite";

export interface Migration {
  readonly version: number;
  readonly name: string;
  readonly sql: string;
}

export interface MigrationSet {
  readonly module: string;
  readonly core: boolean;
  readonly migrations: readonly Migration[];
}

export interface AppliedMigration {
  readonly module: string;
  readonly version: number;
  readonly name: string;
}

export class MigrationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MigrationError";
  }
}

const LEDGER_TABLE = "_migrations";
const OWNERS_TABLE = "_schema_owners";
const BOOKKEEPING: ReadonlySet<string> = new Set([LEDGER_TABLE, OWNERS_TABLE]);
const MIGRATION_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

const LEDGER_SQL = `CREATE TABLE IF NOT EXISTS ${LEDGER_TABLE} (
  module TEXT NOT NULL,
  version INTEGER NOT NULL,
  name TEXT NOT NULL,
  checksum TEXT NOT NULL,
  applied_at INTEGER NOT NULL,
  PRIMARY KEY (module, version)
) STRICT`;

const OWNERS_SQL = `CREATE TABLE IF NOT EXISTS ${OWNERS_TABLE} (
  type TEXT NOT NULL,
  name TEXT NOT NULL,
  module TEXT NOT NULL,
  PRIMARY KEY (type, name)
) STRICT`;

interface SchemaObject {
  readonly type: string;
  readonly name: string;
  readonly tbl_name: string;
  readonly sql: string | null;
}

interface LedgerRow {
  readonly version: number;
  readonly name: string;
  readonly checksum: string;
}

export function migrationChecksum(sql: string): string {
  return new Bun.CryptoHasher("sha256").update(sql).digest("hex");
}

export function tablePrefix(moduleId: string): string {
  return `${moduleId.replaceAll("-", "_")}_`;
}

function schemaSnapshot(db: Database): Map<string, SchemaObject> {
  const rows = db
    .query<SchemaObject, []>(
      "SELECT type, name, tbl_name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite\\_%' ESCAPE '\\'",
    )
    .all();
  return new Map(rows.map((row) => [`${row.type}:${row.name}`, row]));
}

interface SchemaChange {
  readonly created: readonly SchemaObject[];
  readonly altered: readonly SchemaObject[];
  readonly dropped: readonly SchemaObject[];
}

function diffSchema(before: Map<string, SchemaObject>, after: Map<string, SchemaObject>): SchemaChange {
  const created: SchemaObject[] = [];
  const altered: SchemaObject[] = [];
  const dropped: SchemaObject[] = [];
  for (const [key, row] of after) {
    const old = before.get(key);
    if (old === undefined) {
      created.push(row);
    } else if (old.sql !== row.sql) {
      altered.push(row);
    }
  }
  for (const [key, row] of before) {
    if (!after.has(key)) {
      dropped.push(row);
    }
  }
  return { created, altered, dropped };
}

function validateSet(set: MigrationSet): void {
  set.migrations.forEach((migration, index) => {
    if (migration.version !== index + 1) {
      throw new MigrationError(
        `module "${set.module}": migration versions must be 1..n in order; found ${migration.version} at position ${index + 1}`,
      );
    }
    if (!MIGRATION_NAME.test(migration.name)) {
      throw new MigrationError(`module "${set.module}": invalid migration name "${migration.name}"`);
    }
    if (migration.sql.trim() === "") {
      throw new MigrationError(`module "${set.module}": migration ${migration.version} is empty`);
    }
  });
}

function ownerKey(type: string, name: string): string {
  return `${type}:${name}`;
}

function checkOwnership(
  set: MigrationSet,
  migration: Migration,
  change: SchemaChange,
  owners: ReadonlyMap<string, string>,
): void {
  const prefix = tablePrefix(set.module);
  const where = `module "${set.module}" migration ${migration.version}`;
  const ownedTables = new Set(
    [...owners]
      .filter(([key, module]) => module === set.module && key.startsWith("table:"))
      .map(([key]) => key),
  );
  for (const object of change.created) {
    if (object.type === "table") {
      ownedTables.add(ownerKey("table", object.name));
    }
  }
  for (const object of [...change.created, ...change.altered, ...change.dropped]) {
    if (BOOKKEEPING.has(object.name) || BOOKKEEPING.has(object.tbl_name)) {
      throw new MigrationError(`${where} touches the migration ledger`);
    }
  }
  for (const object of [...change.altered, ...change.dropped]) {
    const owner = owners.get(ownerKey(object.type, object.name));
    if (owner !== set.module) {
      throw new MigrationError(
        `${where} changes ${object.type} "${object.name}", which belongs to ${owner === undefined ? "no module" : `module "${owner}"`}`,
      );
    }
  }
  for (const object of change.created) {
    if (!set.core && !object.name.startsWith(prefix)) {
      throw new MigrationError(
        `${where} creates ${object.type} "${object.name}"; a module may only create objects named "${prefix}*"`,
      );
    }
    if (
      object.type !== "table" &&
      object.type !== "view" &&
      !ownedTables.has(ownerKey("table", object.tbl_name))
    ) {
      throw new MigrationError(
        `${where} creates ${object.type} "${object.name}" on "${object.tbl_name}", a table it does not own`,
      );
    }
  }
}

function recordOwners(db: Database, module: string, change: SchemaChange): void {
  const insert = db.query<unknown, [string, string, string]>(
    `INSERT INTO ${OWNERS_TABLE} (type, name, module) VALUES (?, ?, ?)`,
  );
  const remove = db.query<unknown, [string, string]>(
    `DELETE FROM ${OWNERS_TABLE} WHERE type = ? AND name = ?`,
  );
  for (const object of change.dropped) {
    remove.run(object.type, object.name);
  }
  for (const object of change.created) {
    insert.run(object.type, object.name, module);
  }
}

function readOwners(db: Database): Map<string, string> {
  const rows = db
    .query<{ type: string; name: string; module: string }, []>(
      `SELECT type, name, module FROM ${OWNERS_TABLE}`,
    )
    .all();
  return new Map(rows.map((row) => [ownerKey(row.type, row.name), row.module]));
}

export function applyMigrations(
  db: Database,
  sets: readonly MigrationSet[],
  now: () => number = Date.now,
): AppliedMigration[] {
  db.run(LEDGER_SQL);
  db.run(OWNERS_SQL);
  const applied: AppliedMigration[] = [];
  const readLedger = db.query<LedgerRow, [string]>(
    `SELECT version, name, checksum FROM ${LEDGER_TABLE} WHERE module = ? ORDER BY version`,
  );
  const writeLedger = db.query<unknown, [string, number, string, string, number]>(
    `INSERT INTO ${LEDGER_TABLE} (module, version, name, checksum, applied_at) VALUES (?, ?, ?, ?, ?)`,
  );

  for (const set of sets) {
    validateSet(set);
    const known = new Map(set.migrations.map((migration) => [migration.version, migration]));
    const rows = readLedger.all(set.module);
    for (const row of rows) {
      const migration = known.get(row.version);
      if (migration === undefined) {
        throw new MigrationError(
          `module "${set.module}" has applied migration ${row.version} (${row.name}) that this build does not know; an older build cannot open newer data`,
        );
      }
      if (migrationChecksum(migration.sql) !== row.checksum) {
        throw new MigrationError(
          `module "${set.module}" migration ${row.version} (${migration.name}) changed after it was applied`,
        );
      }
    }
    const done = new Set(rows.map((row) => row.version));
    for (const migration of set.migrations) {
      if (done.has(migration.version)) {
        continue;
      }
      db.transaction(() => {
        const before = schemaSnapshot(db);
        const owners = readOwners(db);
        try {
          db.run(migration.sql);
        } catch (error) {
          const reason = error instanceof Error ? error.message : String(error);
          throw new MigrationError(
            `module "${set.module}" migration ${migration.version} (${migration.name}) failed: ${reason}`,
          );
        }
        const change = diffSchema(before, schemaSnapshot(db));
        checkOwnership(set, migration, change, owners);
        recordOwners(db, set.module, change);
        writeLedger.run(
          set.module,
          migration.version,
          migration.name,
          migrationChecksum(migration.sql),
          now(),
        );
      })();
      applied.push({ module: set.module, version: migration.version, name: migration.name });
    }
  }
  return applied;
}

export function appliedMigrations(db: Database): AppliedMigration[] {
  const exists = db
    .query<{ n: number }, [string]>(
      "SELECT count(*) AS n FROM sqlite_master WHERE type = 'table' AND name = ?",
    )
    .get(LEDGER_TABLE);
  if (exists === null || exists.n === 0) {
    return [];
  }
  return db
    .query<AppliedMigration, []>(`SELECT module, version, name FROM ${LEDGER_TABLE} ORDER BY module, version`)
    .all();
}
