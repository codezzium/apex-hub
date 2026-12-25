import { describe, expect, test } from "bun:test";
import { type HasManifest, ModuleGraphError, type ModuleManifest, resolveModules } from "./module";

const mod = (id: string, deps: string[] = [], core = false, phase = 1): HasManifest => {
  const manifest: ModuleManifest = core
    ? { id, phase, core: true, dependsOn: deps }
    : { id, phase, dependsOn: deps };
  return { manifest };
};

const ids = (modules: readonly HasManifest[]): string[] => modules.map((m) => m.manifest.id);

const on = (...names: string[]): Map<string, boolean> => new Map(names.map((n) => [n, true]));

describe("resolveModules", () => {
  test("core modules are always active and feature modules only when enabled", () => {
    const available = [mod("journal", [], true), mod("search", ["journal"]), mod("voice")];
    expect(ids(resolveModules(available, new Map()))).toEqual(["journal"]);
    expect(ids(resolveModules(available, on("search")))).toEqual(["journal", "search"]);
    expect(ids(resolveModules(available, new Map([["search", false]])))).toEqual(["journal"]);
  });

  test("dependencies come before their dependents", () => {
    const available = [mod("c", ["b"]), mod("b", ["a"]), mod("a")];
    expect(ids(resolveModules(available, on("a", "b", "c")))).toEqual(["a", "b", "c"]);
  });

  test("order is stable for independent modules", () => {
    const available = [mod("x"), mod("y"), mod("z")];
    expect(ids(resolveModules(available, on("z", "x", "y")))).toEqual(["x", "y", "z"]);
  });

  test("rejects an unknown module named in config", () => {
    expect(() => resolveModules([mod("a")], on("typo"))).toThrow('unknown module "typo" in config');
  });

  test("a config entry without an enabled flag changes nothing but is still checked", () => {
    const available = [mod("journal", [], true), mod("search", ["journal"])];
    const unspecified = new Map<string, boolean | undefined>([
      ["journal", undefined],
      ["search", undefined],
    ]);
    expect(ids(resolveModules(available, unspecified))).toEqual(["journal"]);
    expect(() => resolveModules(available, new Map([["typo", undefined]]))).toThrow('unknown module "typo"');
  });

  test("rejects disabling a core module", () => {
    expect(() => resolveModules([mod("journal", [], true)], new Map([["journal", false]]))).toThrow(
      'core module "journal" cannot be disabled',
    );
  });

  test("rejects an enabled module whose dependency is disabled", () => {
    expect(() => resolveModules([mod("a"), mod("b", ["a"])], on("b"))).toThrow(
      'module "b" needs module "a", which is not enabled',
    );
  });

  test("rejects a dependency on a module that does not exist", () => {
    expect(() => resolveModules([mod("b", ["ghost"])], on("b"))).toThrow(
      'module "b" depends on unknown module "ghost"',
    );
  });

  test("rejects a core module that depends on a feature module", () => {
    expect(() => resolveModules([mod("feat"), mod("journal", ["feat"], true)], on("feat"))).toThrow(
      'core module "journal" depends on non-core module "feat"',
    );
  });

  test("rejects duplicate ids", () => {
    expect(() => resolveModules([mod("a"), mod("a")], new Map())).toThrow('duplicate module id "a"');
  });

  test("rejects self dependency and cycles with the full path", () => {
    expect(() => resolveModules([mod("a", ["a"])], on("a"))).toThrow('module "a" depends on itself');
    expect(() =>
      resolveModules([mod("a", ["b"]), mod("b", ["c"]), mod("c", ["a"])], on("a", "b", "c")),
    ).toThrow("module dependency cycle: a -> b -> c -> a");
  });

  test("rejects invalid manifests", () => {
    const bad = [
      { manifest: { id: "Bad", phase: 1 } },
      { manifest: { id: "ok", phase: 0 } },
      { manifest: { id: "ok", phase: 1, extra: true } as unknown as ModuleManifest },
      { manifest: { id: "a--b", phase: 1 } },
    ];
    for (const module of bad) {
      expect(() => resolveModules([module], new Map())).toThrow(ModuleGraphError);
    }
  });

  test("any input order yields a valid order with the same set", () => {
    let seed = 12345;
    const random = (): number => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed / 2147483648;
    };
    const graph = [
      mod("kernel", [], true),
      mod("store", ["kernel"], true),
      mod("journal", ["store"], true),
      mod("runs", ["journal", "kernel"], true),
      mod("search", ["journal"]),
      mod("terminal", ["runs"]),
      mod("previews", ["terminal", "search"]),
      mod("voice"),
    ];
    const selection = on("search", "terminal", "previews", "voice");
    for (let round = 0; round < 200; round++) {
      const shuffled = [...graph];
      for (let i = shuffled.length - 1; i > 0; i--) {
        const j = Math.floor(random() * (i + 1));
        const a = shuffled[i];
        const b = shuffled[j];
        if (a !== undefined && b !== undefined) {
          shuffled[i] = b;
          shuffled[j] = a;
        }
      }
      const order = ids(resolveModules(shuffled, selection));
      expect([...order].sort()).toEqual(ids(graph).sort());
      for (const module of graph) {
        for (const dep of module.manifest.dependsOn ?? []) {
          expect(order.indexOf(dep)).toBeLessThan(order.indexOf(module.manifest.id));
        }
      }
    }
  });
});
