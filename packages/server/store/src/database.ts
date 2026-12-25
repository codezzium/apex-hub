import { Database } from "bun:sqlite";
import { chmodSync, closeSync, existsSync, openSync } from "node:fs";

export type { Database };

export type Unrestricted = (path: string, error: unknown) => void;

export function restrictMode(path: string, mode: number, failed: Unrestricted): void {
  try {
    chmodSync(path, mode);
  } catch (error) {
    failed(path, error);
  }
}

export function openDatabase(path: string, failed: Unrestricted = () => undefined): Database {
  if (path !== ":memory:") {
    closeSync(openSync(path, "a", 0o600));
    for (const file of [path, `${path}-wal`, `${path}-shm`]) {
      if (existsSync(file)) {
        restrictMode(file, 0o600, failed);
      }
    }
  }
  const db = new Database(path, { create: true, strict: true });
  db.run("PRAGMA journal_mode = WAL");
  db.run("PRAGMA synchronous = FULL");
  db.run("PRAGMA foreign_keys = ON");
  db.run("PRAGMA busy_timeout = 5000");
  return db;
}
