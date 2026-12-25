import type { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { openDatabase } from "./database";
import {
  appliedMigrations,
  applyMigrations,
  MigrationError,
  type MigrationSet,
  tablePrefix,
} from "./migrate";

const objects = (db: Database): string[] =>
  db
    .query<{ name: string }, []>(
      "SELECT name FROM sqlite_master WHERE name NOT LIKE 'sqlite\\_%' ESCAPE '\\' ORDER BY name",
    )
    .all()
    .map((row) => row.name);

const withDb = (fn: (db: Database) => void): void => {
  const db = openDatabase(":memory:");
  try {
    fn(db);
  } finally {
    db.close();
  }
};

const core: MigrationSet = {
  module: "identity",
  core: true,
  migrations: [
    {
      version: 1,
      name: "users",
      sql: "CREATE TABLE users (id TEXT PRIMARY KEY, name TEXT NOT NULL) STRICT;",
    },
    {
      version: 2,
      name: "users-locale",
      sql: "ALTER TABLE users ADD COLUMN locale TEXT NOT NULL DEFAULT 'en';\nCREATE INDEX users_name ON users(name);",
    },
  ],
};

const feature: MigrationSet = {
  module: "fixture-module",
  core: false,
  migrations: [
    {
      version: 1,
      name: "items",
      sql: "CREATE TABLE fixture_module_items (id TEXT PRIMARY KEY, body TEXT NOT NULL) STRICT;\nCREATE INDEX fixture_module_items_body ON fixture_module_items(body);",
    },
  ],
};

describe("applyMigrations", () => {
  test("applies every migration once, in order, and records it", () => {
    withDb((db) => {
      let clock = 1000;
      const applied = applyMigrations(db, [core, feature], () => clock++);
      expect(applied).toEqual([
        { module: "identity", version: 1, name: "users" },
        { module: "identity", version: 2, name: "users-locale" },
        { module: "fixture-module", version: 1, name: "items" },
      ]);
      expect(objects(db)).toEqual([
        "_migrations",
        "_schema_owners",
        "fixture_module_items",
        "fixture_module_items_body",
        "users",
        "users_name",
      ]);
      expect(applyMigrations(db, [core, feature])).toEqual([]);
      expect(appliedMigrations(db)).toHaveLength(3);
      const times = db
        .query<{ applied_at: number }, []>("SELECT applied_at FROM _migrations ORDER BY applied_at")
        .all();
      expect(times.map((row) => row.applied_at)).toEqual([1000, 1001, 1002]);
    });
  });

  test("multi-statement migrations run completely", () => {
    withDb((db) => {
      applyMigrations(db, [core]);
      const columns = db
        .query<{ name: string }, []>("PRAGMA table_info(users)")
        .all()
        .map((row) => row.name);
      expect(columns).toEqual(["id", "name", "locale"]);
    });
  });

  test("a later build adds only the new migrations", () => {
    withDb((db) => {
      const first = { ...core, migrations: core.migrations.slice(0, 1) };
      expect(applyMigrations(db, [first])).toHaveLength(1);
      expect(applyMigrations(db, [core])).toEqual([{ module: "identity", version: 2, name: "users-locale" }]);
    });
  });

  test("refuses a migration whose text changed after it was applied", () => {
    withDb((db) => {
      applyMigrations(db, [feature]);
      const edited: MigrationSet = {
        ...feature,
        migrations: [
          { version: 1, name: "items", sql: "CREATE TABLE fixture_module_items (id TEXT) STRICT;" },
        ],
      };
      expect(() => applyMigrations(db, [edited])).toThrow(
        'module "fixture-module" migration 1 (items) changed after it was applied',
      );
    });
  });

  test("refuses to open data written by a newer build", () => {
    withDb((db) => {
      applyMigrations(db, [core]);
      const older = { ...core, migrations: core.migrations.slice(0, 1) };
      expect(() => applyMigrations(db, [older])).toThrow("an older build cannot open newer data");
    });
  });

  test("versions must be 1..n without gaps", () => {
    withDb((db) => {
      const gap: MigrationSet = {
        ...feature,
        migrations: [{ version: 2, name: "x", sql: "SELECT 1" }],
      };
      expect(() => applyMigrations(db, [gap])).toThrow("migration versions must be 1..n in order");
      const badName: MigrationSet = {
        ...feature,
        migrations: [{ version: 1, name: "Bad Name", sql: "SELECT 1" }],
      };
      expect(() => applyMigrations(db, [badName])).toThrow('invalid migration name "Bad Name"');
      const empty: MigrationSet = { ...feature, migrations: [{ version: 1, name: "x", sql: "  " }] };
      expect(() => applyMigrations(db, [empty])).toThrow("migration 1 is empty");
    });
  });

  test("a failing migration leaves no trace", () => {
    withDb((db) => {
      const broken: MigrationSet = {
        ...feature,
        migrations: [
          {
            version: 1,
            name: "half",
            sql: "CREATE TABLE fixture_module_a (id TEXT) STRICT;\nCREATE TABLE fixture_module_b (id NOPE NOPE NOPE;",
          },
        ],
      };
      expect(() => applyMigrations(db, [broken])).toThrow(MigrationError);
      expect(objects(db)).toEqual(["_migrations", "_schema_owners"]);
      expect(appliedMigrations(db)).toEqual([]);
    });
  });

  test("a module may not create objects outside its prefix", () => {
    withDb((db) => {
      const sneaky: MigrationSet = {
        ...feature,
        migrations: [{ version: 1, name: "sneaky", sql: "CREATE TABLE sessions_extra (id TEXT) STRICT;" }],
      };
      expect(() => applyMigrations(db, [sneaky])).toThrow(
        'a module may only create objects named "fixture_module_*"',
      );
      expect(objects(db)).toEqual(["_migrations", "_schema_owners"]);
    });
  });

  test("a module may not change a core table, not even through a prefixed index", () => {
    withDb((db) => {
      applyMigrations(db, [core]);
      const alter: MigrationSet = {
        ...feature,
        migrations: [
          { version: 1, name: "alter", sql: "ALTER TABLE users ADD COLUMN fixture_module_flag TEXT;" },
        ],
      };
      expect(() => applyMigrations(db, [alter])).toThrow(
        'changes table "users", which belongs to module "identity"',
      );
      const index: MigrationSet = {
        ...feature,
        migrations: [{ version: 1, name: "index", sql: "CREATE INDEX fixture_module_users ON users(name);" }],
      };
      expect(() => applyMigrations(db, [index])).toThrow('on "users", a table it does not own');
      const drop: MigrationSet = {
        ...feature,
        migrations: [{ version: 1, name: "drop", sql: "DROP INDEX users_name;" }],
      };
      expect(() => applyMigrations(db, [drop])).toThrow(
        'changes index "users_name", which belongs to module "identity"',
      );
      expect(objects(db)).toEqual(["_migrations", "_schema_owners", "users", "users_name"]);
    });
  });

  test("nobody may touch the ledger", () => {
    withDb((db) => {
      const tamper: MigrationSet = {
        module: "ops",
        core: true,
        migrations: [{ version: 1, name: "tamper", sql: "CREATE INDEX ops_ledger ON _migrations(name);" }],
      };
      expect(() => applyMigrations(db, [tamper])).toThrow("touches the migration ledger");
      const owners: MigrationSet = {
        module: "ops",
        core: true,
        migrations: [{ version: 1, name: "owners", sql: "DROP TABLE _schema_owners;" }],
      };
      expect(() => applyMigrations(db, [owners])).toThrow("touches the migration ledger");
    });
  });

  test("a module whose prefix matches a core table still cannot change it", () => {
    withDb((db) => {
      const sessions: MigrationSet = {
        module: "sessions",
        core: true,
        migrations: [
          { version: 1, name: "state", sql: "CREATE TABLE session_state (id TEXT PRIMARY KEY) STRICT;" },
        ],
      };
      applyMigrations(db, [sessions]);
      const lookalike: MigrationSet = {
        module: "session",
        core: false,
        migrations: [{ version: 1, name: "grab", sql: "ALTER TABLE session_state ADD COLUMN extra TEXT;" }],
      };
      expect(() => applyMigrations(db, [lookalike])).toThrow(
        'changes table "session_state", which belongs to module "sessions"',
      );
      const trigger: MigrationSet = {
        module: "session",
        core: false,
        migrations: [
          {
            version: 1,
            name: "watch",
            sql: "CREATE TRIGGER session_watch AFTER INSERT ON session_state BEGIN SELECT 1; END;",
          },
        ],
      };
      expect(() => applyMigrations(db, [trigger])).toThrow('on "session_state", a table it does not own');
    });
  });

  test("core modules may not change each other's tables either", () => {
    withDb((db) => {
      applyMigrations(db, [core]);
      const other: MigrationSet = {
        module: "accounts",
        core: true,
        migrations: [{ version: 1, name: "reach", sql: "ALTER TABLE users ADD COLUMN plan TEXT;" }],
      };
      expect(() => applyMigrations(db, [other])).toThrow('which belongs to module "identity"');
    });
  });

  test("a module may change and drop its own objects, and ownership follows", () => {
    withDb((db) => {
      const own: MigrationSet = {
        ...feature,
        migrations: [
          ...feature.migrations,
          { version: 2, name: "extend", sql: "ALTER TABLE fixture_module_items ADD COLUMN extra TEXT;" },
          { version: 3, name: "drop", sql: "DROP TABLE fixture_module_items;" },
          { version: 4, name: "again", sql: "CREATE TABLE fixture_module_items (id TEXT) STRICT;" },
        ],
      };
      expect(applyMigrations(db, [own])).toHaveLength(4);
      const owned = db
        .query<{ type: string; name: string; module: string }, []>(
          "SELECT type, name, module FROM _schema_owners ORDER BY type, name",
        )
        .all();
      expect(owned).toEqual([{ type: "table", name: "fixture_module_items", module: "fixture-module" }]);
    });
  });

  test("table prefixes replace dashes", () => {
    expect(tablePrefix("fixture-module")).toBe("fixture_module_");
    expect(tablePrefix("search")).toBe("search_");
  });
});
