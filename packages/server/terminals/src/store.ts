import type { Database } from "@apex-hub/server-store";
import type { LiveRow } from "./live";

interface Row {
  readonly id: string;
  readonly user_id: string;
  readonly grant_id: string;
  readonly cwd: string;
  readonly created_at: number;
  readonly used_at: number;
  readonly closed_at: number | null;
}

export interface KeptRow extends LiveRow {
  readonly usedAt: number;
  readonly closedAt: number | null;
}

export interface TerminalStore {
  all(): readonly KeptRow[];
  add(row: LiveRow): void;
  used(id: string, at: number): void;
  closed(id: string, at: number): void;
  drop(id: string): void;
}

export function createTerminalStore(db: Database): TerminalStore {
  const every = db.query<Row, []>(
    "SELECT id, user_id, grant_id, cwd, created_at, used_at, closed_at FROM terminals ORDER BY created_at, id",
  );
  const insert = db.query<unknown, [string, string, string, string, number, number]>(
    "INSERT INTO terminals (id, user_id, grant_id, cwd, created_at, used_at) VALUES (?, ?, ?, ?, ?, ?)",
  );
  const use = db.query<unknown, [number, string]>("UPDATE terminals SET used_at = ? WHERE id = ?");
  const close = db.query<unknown, [number, string]>(
    "UPDATE terminals SET closed_at = ? WHERE id = ? AND closed_at IS NULL",
  );
  const remove = db.query<unknown, [string]>("DELETE FROM terminals WHERE id = ?");
  return {
    all: () =>
      every.all().map((row) => ({
        id: row.id,
        userId: row.user_id,
        grantId: row.grant_id,
        cwd: row.cwd,
        createdAt: row.created_at,
        usedAt: row.used_at,
        closedAt: row.closed_at,
      })),
    add: ({ id, userId, grantId, cwd, createdAt }) => {
      insert.run(id, userId, grantId, cwd, createdAt, createdAt);
    },
    used: (id, at) => {
      use.run(at, id);
    },
    closed: (id, at) => {
      close.run(at, id);
    },
    drop: (id) => {
      remove.run(id);
    },
  };
}
