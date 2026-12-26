import type { Database } from "./database";
import type { Row } from "./store";

export const EVENTS_TABLE = "events";
const EVENTS_KEY = ["session_id", "seq"];

const TYPES: Readonly<Record<string, string>> = {
  TEXT: "text",
  INTEGER: "bigint",
  REAL: "double precision",
};

export interface Column {
  readonly name: string;
  readonly type: string;
  readonly required: boolean;
}

export interface Table {
  readonly name: string;
  readonly columns: readonly Column[];
  readonly key: readonly string[];
}

const TEMPORARY = "CREATE TEMP TABLE _changed (tbl TEXT NOT NULL, row_id INTEGER, gone TEXT) STRICT";

export function quoted(name: string): string {
  return `"${name.replaceAll('"', '""')}"`;
}

function typeOf(table: string, name: string, type: string): string {
  const known = TYPES[type.toUpperCase()];
  if (known === undefined) {
    throw new Error(`column "${table}.${name}" has the type "${type}", which cannot be kept in Postgres`);
  }
  return known;
}

export function tablesOf(db: Database): Table[] {
  const names = db
    .prepare<{ name: string }, []>(
      "SELECT name FROM pragma_table_list WHERE schema = 'main' AND type = 'table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' ORDER BY name",
    )
    .all();
  return names.map(({ name }) => {
    const info = db
      .prepare<{ name: string; type: string; notnull: number; pk: number }, [string]>(
        'SELECT name, type, "notnull", pk FROM pragma_table_info(?) ORDER BY cid',
      )
      .all(name);
    const isEvents = name === EVENTS_TABLE;
    const key = isEvents
      ? EVENTS_KEY
      : info
          .filter((column) => column.pk > 0)
          .sort((a, b) => a.pk - b.pk)
          .map((column) => column.name);
    if (key.length === 0) {
      throw new Error(`table "${name}" needs a primary key to be kept in Postgres`);
    }
    return {
      name,
      key,
      columns: info
        .filter((column) => !(isEvents && column.pk > 0))
        .map((column) => ({
          name: column.name,
          type: typeOf(name, column.name, column.type),
          required: column.notnull === 1 || key.includes(column.name),
        })),
    };
  });
}

export function watchChanges(db: Database, tables: readonly Table[]): void {
  db.run(TEMPORARY);
  for (const table of tables) {
    const name = quoted(table.name);
    const literal = `'${table.name.replaceAll("'", "''")}'`;
    const trigger = (when: string): string => quoted(`_${when}_${table.name}`);
    const pick = (row: "OLD" | "NEW"): string => table.key.map((key) => `${row}.${quoted(key)}`).join(", ");
    db.run(
      `CREATE TEMP TRIGGER ${trigger("insert")} AFTER INSERT ON main.${name} BEGIN INSERT INTO _changed VALUES (${literal}, NEW.rowid, NULL); END`,
    );
    if (table.name === EVENTS_TABLE) {
      continue;
    }
    const moved = table.key.map((key) => `OLD.${quoted(key)} IS NOT NEW.${quoted(key)}`).join(" OR ");
    db.run(
      `CREATE TEMP TRIGGER ${trigger("update")} AFTER UPDATE ON main.${name} BEGIN INSERT INTO _changed VALUES (${literal}, NEW.rowid, NULL); INSERT INTO _changed SELECT ${literal}, NULL, json_array(${pick("OLD")}) WHERE ${moved}; END`,
    );
    db.run(
      `CREATE TEMP TRIGGER ${trigger("delete")} AFTER DELETE ON main.${name} BEGIN INSERT INTO _changed VALUES (${literal}, NULL, json_array(${pick("OLD")})); END`,
    );
  }
}

export function lastOfEach(rows: readonly Row[], key: readonly string[]): Row[] {
  const last = new Map<string, Row>();
  for (const row of rows) {
    for (const [name, value] of Object.entries(row)) {
      if (typeof value === "string" && (value.includes("\0") || !value.isWellFormed())) {
        row[name] = value.replaceAll("\0", "\u2400").toWellFormed();
      }
    }
    last.set(JSON.stringify(key.map((name) => row[name])), row);
  }
  return [...last.values()];
}

export interface TableSql {
  readonly create: string;
  readonly put: string;
  readonly remove: string;
  readonly select: string;
}

export function sqlFor(schema: string, table: Table): TableSql {
  const target = `${quoted(schema)}.${quoted(table.name)}`;
  const names = table.columns.map((column) => quoted(column.name)).join(", ");
  const key = table.key.map(quoted).join(", ");
  const shape = (columns: readonly Column[]): string =>
    columns.map((column) => `${quoted(column.name)} ${column.type}`).join(", ");
  const others = table.columns.filter((column) => !table.key.includes(column.name));
  const onConflict =
    table.name === EVENTS_TABLE || others.length === 0
      ? "DO NOTHING"
      : `DO UPDATE SET ${others.map(({ name }) => `${quoted(name)} = excluded.${quoted(name)}`).join(", ")}`;
  return {
    create: `CREATE TABLE ${target} (${table.columns
      .map((column) => `${quoted(column.name)} ${column.type}${column.required ? " NOT NULL" : ""}`)
      .join(", ")}, PRIMARY KEY (${key}))`,
    put: `INSERT INTO ${target} (${names}) SELECT ${names} FROM json_to_recordset($1::text::json) AS r(${shape(table.columns)}) ON CONFLICT (${key}) ${onConflict}`,
    remove: `DELETE FROM ${target} AS t USING json_to_recordset($1::text::json) AS r(${shape(
      table.columns.filter((column) => table.key.includes(column.name)),
    )}) WHERE ${table.key.map((name) => `t.${quoted(name)} = r.${quoted(name)}`).join(" AND ")}`,
    select: `SELECT ${names} FROM ${target}`,
  };
}
