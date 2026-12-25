import { afterEach, describe, expect, test } from "bun:test";
import { chmod, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase } from "./database";

const dirs: string[] = [];

afterEach(async () => {
  for (const dir of dirs.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

describe("openDatabase", () => {
  test("a file database uses WAL, full sync, foreign keys and a busy timeout", async () => {
    const dir = await mkdtemp(join(tmpdir(), "apex-store-"));
    dirs.push(dir);
    const db = openDatabase(join(dir, "hub.db"));
    try {
      expect(db.query<{ journal_mode: string }, []>("PRAGMA journal_mode").get()?.journal_mode).toBe("wal");
      expect(db.query<{ synchronous: number }, []>("PRAGMA synchronous").get()?.synchronous).toBe(2);
      expect(db.query<{ foreign_keys: number }, []>("PRAGMA foreign_keys").get()?.foreign_keys).toBe(1);
      expect(db.query<{ timeout: number }, []>("PRAGMA busy_timeout").get()?.timeout).toBe(5000);
    } finally {
      db.close();
    }
  });

  test.skipIf(process.platform === "win32")(
    "only the hub's own user can read the database files",
    async () => {
      const dir = await mkdtemp(join(tmpdir(), "apex-store-"));
      dirs.push(dir);
      const path = join(dir, "hub.db");
      const modes = async () =>
        Promise.all(
          [path, `${path}-wal`, `${path}-shm`].map(async (file) => (await stat(file)).mode & 0o777),
        );
      const before = process.umask(0o022);
      try {
        const fresh = openDatabase(path);
        fresh.run("CREATE TABLE t (id INTEGER)");
        expect(await modes()).toEqual([0o600, 0o600, 0o600]);
        fresh.close();
        await chmod(path, 0o644);
        await writeFile(`${path}-wal`, "", { mode: 0o644 });
        const again = openDatabase(path);
        again.run("INSERT INTO t VALUES (1)");
        expect(await modes()).toEqual([0o600, 0o600, 0o600]);
        again.close();
      } finally {
        process.umask(before);
      }
    },
  );

  test("foreign keys are enforced", () => {
    const db = openDatabase(":memory:");
    try {
      db.run("CREATE TABLE a (id TEXT PRIMARY KEY) STRICT");
      db.run("CREATE TABLE b (a_id TEXT NOT NULL REFERENCES a(id)) STRICT");
      expect(() => db.run("INSERT INTO b (a_id) VALUES ('missing')")).toThrow();
    } finally {
      db.close();
    }
  });

  test("strict binding rejects missing parameters", () => {
    const db = openDatabase(":memory:");
    try {
      db.run("CREATE TABLE t (x TEXT, y TEXT)");
      expect(() => db.query("INSERT INTO t (x, y) VALUES ($x, $y)").run({ x: "1" })).toThrow();
    } finally {
      db.close();
    }
  });
});
