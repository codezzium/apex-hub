import { newId, type ServiceKey, serviceKey } from "@apex-hub/server-kernel";
import type { Database } from "@apex-hub/server-store";

export interface User {
  readonly id: string;
  readonly username: string;
  readonly displayName: string;
  readonly locale: string;
  readonly admin: boolean;
  readonly createdAt: number;
}

export interface Users {
  create(input: { readonly username: string; readonly displayName?: string; readonly locale?: string }): User;
  get(id: string): User | null;
  byUsername(username: string): User | null;
  list(): readonly User[];
  passwordHash(id: string): string | null;
  setPasswordHash(id: string, hash: string): void;
  replacePasswordHash(id: string, expected: string | null, hash: string): boolean;
  clearPassword(id: string): void;
  lockOut(id: string): void;
  hasPassword(id: string): boolean;
  setLocale(id: string, locale: string): void;
  setAdmin(id: string, admin: boolean): void;
  adminCount(): number;
  remove(id: string): void;
}

export function isUsername(value: string): boolean {
  return USERNAME.test(value);
}

export const USERS: ServiceKey<Users> = serviceKey<Users>("identity", "users");

const USERNAME = /^[a-z][a-z0-9._-]{1,31}$/;

interface Row {
  readonly id: string;
  readonly username: string;
  readonly display_name: string;
  readonly locale: string;
  readonly is_admin: number;
  readonly created_at: number;
}

const toUser = (row: Row): User => ({
  id: row.id,
  username: row.username,
  displayName: row.display_name,
  locale: row.locale,
  admin: row.is_admin === 1,
  createdAt: row.created_at,
});

export function createUsers(db: Database, now: () => number, created?: (userId: string) => void): Users {
  const insert = db.query<unknown, [string, string, string, string, number]>(
    "INSERT INTO users (id, username, display_name, locale, created_at) VALUES (?, ?, ?, ?, ?)",
  );
  const byId = db.query<Row, [string]>(
    "SELECT id, username, display_name, locale, is_admin, created_at FROM users WHERE id = ?",
  );
  const byName = db.query<Row, [string]>(
    "SELECT id, username, display_name, locale, is_admin, created_at FROM users WHERE username = ?",
  );
  const all = db.query<Row, []>(
    "SELECT id, username, display_name, locale, is_admin, created_at FROM users ORDER BY username",
  );
  const hashOf = db.query<{ password_hash: string | null }, [string]>(
    "SELECT password_hash FROM users WHERE id = ?",
  );
  const setHash = db.query<unknown, [string, number, string]>(
    "UPDATE users SET password_hash = ?, password_changed_at = ? WHERE id = ?",
  );
  const replaceHash = db.query<unknown, [string, number, string, string | null]>(
    "UPDATE users SET password_hash = ?, password_changed_at = ? WHERE id = ? AND password_hash IS ?",
  );
  const clearHash = db.query<unknown, [number, string]>(
    "UPDATE users SET password_hash = NULL, password_changed_at = ? WHERE id = ?",
  );
  const lockOutQuery = db.query<unknown, [number, string]>(
    "UPDATE users SET password_hash = NULL, is_admin = 0, password_changed_at = ? WHERE id = ?",
  );
  const setLocaleQuery = db.query<unknown, [string, string]>("UPDATE users SET locale = ? WHERE id = ?");
  const setAdminQuery = db.query<unknown, [number, string]>("UPDATE users SET is_admin = ? WHERE id = ?");
  const countAdmins = db.query<{ n: number }, []>("SELECT count(*) AS n FROM users WHERE is_admin = 1");
  const removeQuery = db.query<unknown, [string]>("DELETE FROM users WHERE id = ?");
  return {
    create(input) {
      if (!USERNAME.test(input.username)) {
        throw new Error(`invalid username "${input.username}"`);
      }
      const locale = input.locale ?? "en";
      if (locale !== "en" && locale !== "tr") {
        throw new Error(`unsupported locale "${locale}"`);
      }
      const at = now();
      const id = newId("u", at);
      insert.run(id, input.username, input.displayName ?? input.username, locale, at);
      created?.(id);
      return {
        id,
        username: input.username,
        displayName: input.displayName ?? input.username,
        locale,
        admin: false,
        createdAt: at,
      };
    },
    get(id) {
      const row = byId.get(id);
      return row === null ? null : toUser(row);
    },
    byUsername(username) {
      const row = byName.get(username);
      return row === null ? null : toUser(row);
    },
    list() {
      return all.all().map(toUser);
    },
    passwordHash(id) {
      return hashOf.get(id)?.password_hash ?? null;
    },
    setPasswordHash(id, hash) {
      setHash.run(hash, now(), id);
    },
    replacePasswordHash(id, expected, hash) {
      return replaceHash.run(hash, now(), id, expected).changes === 1;
    },
    clearPassword(id) {
      clearHash.run(now(), id);
    },
    lockOut(id) {
      lockOutQuery.run(now(), id);
    },
    hasPassword(id) {
      return (hashOf.get(id)?.password_hash ?? null) !== null;
    },
    setLocale(id, locale) {
      if (locale !== "en" && locale !== "tr") {
        throw new Error(`unsupported locale "${locale}"`);
      }
      setLocaleQuery.run(locale, id);
    },
    setAdmin(id, admin) {
      setAdminQuery.run(admin ? 1 : 0, id);
    },
    adminCount() {
      return countAdmins.get()?.n ?? 0;
    },
    remove(id) {
      removeQuery.run(id);
    },
  };
}
