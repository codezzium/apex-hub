import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  defineServerModule,
  type FileUpload,
  HOOK_NAMES,
  type HubConfig,
  manualClock,
  memoryLogger,
} from "@apex-hub/server-kernel";
import { appliedMigrations } from "@apex-hub/server-store";
import { testPostgres } from "@apex-hub/server-store/testing";
import { FIXTURE_USER_HEADER, fixtureServerModule } from "@apex-hub/tool-fixture-module/server";
import { z } from "zod";
import { composeHub, type Hub, HubStartError } from "./compose";
import { type AnyServerModule, coreServerModules, productionModules } from "./modules";
import { storeOptions } from "./test-support";

const dirs: string[] = [];
const hubs: Hub[] = [];

afterEach(async () => {
  for (const hub of hubs.splice(0)) {
    await hub.close();
  }
  for (const dir of dirs.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

const available: readonly AnyServerModule[] = [...coreServerModules, fixtureServerModule];

async function dataDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "apex-hub-"));
  dirs.push(dir);
  return dir;
}

function config(dir: string, modules: HubConfig["modules"] = {}): HubConfig {
  return { dataDir: dir, host: "127.0.0.1", port: 0, webDist: null, modules };
}

const fixtureOn = (settings: Record<string, unknown> = {}): HubConfig["modules"] => ({
  fixture: { enabled: true, settings },
});

async function start(
  dir: string,
  modules: HubConfig["modules"] = {},
  extra: readonly AnyServerModule[] = [],
) {
  const log = memoryLogger();
  const hub = await composeHub({
    config: config(dir, modules),
    modules: [...available, ...extra],
    log,
    clock: manualClock(1_765_000_000_000),
    ...storeOptions(dir),
  });
  hubs.push(hub);
  return { hub, log };
}

function op(hub: Hub, name: string, body: unknown, headers: Record<string, string> = {}): Promise<Response> {
  return hub.fetch(
    new Request(`https://hub.test/api/op/${name}`, {
      method: "POST",
      headers: { "content-type": "application/json", host: "hub.test", ...headers },
      body: JSON.stringify(body),
    }),
  );
}

const asUser = { [FIXTURE_USER_HEADER]: "u_1" };

function surface(hub: Hub) {
  const r = hub.registries;
  return {
    modules: hub.modules,
    ops: r.ops.names(),
    topics: r.topics.families(),
    hosts: r.hosts.kinds(),
    files: r.files.owners(),
    providers: r.auth.providers(),
    signInSteps: r.auth.signInSteps(),
    actions: r.policy.actions(),
    visibility: r.policy.visibilityRules(),
    launch: r.launch.hooks(),
    importers: r.importers.names(),
    hooks: HOOK_NAMES.map((name) => [name, r.hooks.owners(name)]),
    schema: hub.db
      .query<{ type: string; name: string }, []>("SELECT type, name FROM sqlite_master ORDER BY type, name")
      .all(),
    migrations: appliedMigrations(hub.db),
  };
}

function fixtureObjects(hub: Hub): string[] {
  return hub.db
    .query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE name LIKE 'fixture%' ORDER BY name")
    .all()
    .map((row) => row.name);
}

describe("hub composition", () => {
  test("production builds never include the fixture module", () => {
    expect(productionModules.map((m) => m.manifest.id)).not.toContain("fixture");
    expect(productionModules.every((m) => m.manifest.core === true)).toBe(true);
  });

  test("core modules start in dependency order and health answers", async () => {
    const { hub } = await start(await dataDir());
    expect(hub.modules).toEqual([
      "identity",
      "fleet",
      "journal",
      "projections",
      "runs",
      "sessions",
      "terminals",
      "accounts",
      "updates",
      "spaces",
      "admin",
      "attachments",
      "files",
      "previews",
      "search",
      "commands",
      "realtime",
      "ops",
    ]);
    expect(hub.registries.hooks.owners("userFocus")).toEqual(["accounts"]);
    expect(hub.registries.hooks.owners("accountsChanged")).toEqual(["realtime"]);
    expect(hub.registries.hooks.owners("spacesChanged")).toEqual(["realtime"]);
    expect(hub.registries.topics.resolve("accounts")).toMatchObject({ owner: "accounts", key: null });
    const health = await hub.fetch(new Request("https://hub.test/health"));
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({ ok: true, bootId: hub.bootId, build: "dev" });
    expect(health.headers.get("x-content-type-options")).toBe("nosniff");
    expect(health.headers.get("x-frame-options")).toBe("DENY");
    const modules = await hub.fetch(new Request("https://hub.test/api/modules"));
    expect(await modules.json()).toEqual({ modules: [...hub.modules] });
  });

  test("unknown API paths are JSON 404s", async () => {
    const { hub } = await start(await dataDir());
    const response = await hub.fetch(new Request("https://hub.test/api/nope"));
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ ok: false, err: { code: "not_found", retry: false } });
  });
});

describe("fixture module switched on", () => {
  test("ops work over HTTP with its settings and auth provider", async () => {
    const { hub } = await start(await dataDir(), fixtureOn({ greeting: "merhaba" }));
    expect(hub.modules.at(-1)).toBe("fixture");
    const echo = await op(hub, "fixture.echo", { args: { text: "çalıştı" } }, asUser);
    expect(echo.status).toBe(200);
    expect(await echo.json()).toEqual({
      ok: true,
      data: { text: "çalıştı", greeting: "merhaba", by: "u_1" },
    });
    const add = await op(hub, "fixture.items.add", { args: { body: "x" }, opId: "op-1" }, asUser);
    expect(await add.json()).toEqual({ ok: true, data: { id: "op-1" } });
    const count = await op(hub, "fixture.items.count", {}, asUser);
    expect(await count.json()).toEqual({ ok: true, data: 1 });
  });

  test("the op route maps failures to status codes", async () => {
    const { hub } = await start(await dataDir(), fixtureOn());
    expect((await op(hub, "fixture.echo", { args: { text: "x" } })).status).toBe(401);
    expect((await op(hub, "fixture.nope", {}, asUser)).status).toBe(404);
    expect((await op(hub, "fixture.admin.ping", {}, asUser)).status).toBe(403);
    expect((await op(hub, "fixture.items.add", { args: { body: "x" } }, asUser)).status).toBe(400);
    expect((await op(hub, "fixture.echo", { args: { text: 1 } }, asUser)).status).toBe(400);
    expect((await op(hub, "fixture.echo", { args: {}, extra: 1 }, asUser)).status).toBe(400);
    const notJson = await hub.fetch(
      new Request("https://hub.test/api/op/fixture.echo", {
        method: "POST",
        headers: { host: "hub.test", ...asUser },
        body: "{",
      }),
    );
    expect(notJson.status).toBe(400);
  });

  test("cross-origin calls are refused before authentication", async () => {
    const { hub } = await start(await dataDir(), fixtureOn());
    expect(
      (await op(hub, "fixture.echo", { args: { text: "x" } }, { ...asUser, origin: "https://evil.test" }))
        .status,
    ).toBe(403);
    expect(
      (await op(hub, "fixture.echo", { args: { text: "x" } }, { ...asUser, "sec-fetch-site": "cross-site" }))
        .status,
    ).toBe(403);
    expect(
      (await op(hub, "fixture.echo", { args: { text: "x" } }, { ...asUser, origin: "not a url" })).status,
    ).toBe(403);
    expect(
      (await op(hub, "fixture.echo", { args: { text: "x" } }, { ...asUser, origin: "https://hub.test" }))
        .status,
    ).toBe(200);
  });

  test("its host kind, tables, hooks, policy, launch, topics, sign-in step, importer and blobs are live", async () => {
    const { hub } = await start(await dataDir(), fixtureOn());
    const preview = await hub.fetch(
      new Request("http://app.fixture.test/page", { headers: { host: "app.fixture.test" } }),
    );
    expect(await preview.text()).toBe("fixture:/page");
    expect(fixtureObjects(hub)).toEqual(["fixture_items", "fixture_items_body"]);
    const r = hub.registries;
    await r.hooks.emit("runStarted", { runId: "r_1", sessionId: "s_1", machineId: "m_1" });
    await r.hooks.emit("chatLink", { sessionId: "s_1", seq: 3, url: "http://localhost:3000" });
    expect(await (await op(hub, "fixture.hooks.seen", {}, asUser)).json()).toEqual({
      ok: true,
      data: ["runStarted", "chatLink"],
    });
    expect(r.policy.hasAction("fixture.share")).toBe(true);
    expect(r.policy.canViewSession({ realm: "user", id: "u_2" }, { id: "shared-1", ownerId: "u_1" })).toBe(
      true,
    );
    expect(
      r.launch.plan({ sessionId: "s", runId: "r", grantId: "g", cwd: "/w", resume: false }).args,
    ).toEqual(["--fixture-flag"]);
    expect(r.topics.families()).toEqual(["accounts", "fixture.items", "s", "settings", "sidebar", "spaces"]);
    expect(await r.topics.canSubscribe({ realm: "user", id: "u_1" }, "fixture.items")).toBe(true);
    expect(r.auth.signInSteps()).toEqual(["fixture.check"]);
    await r.importers.apply("fixture.items", { id: "imp-1", body: "imported" });
    expect(await (await op(hub, "fixture.items.count", {}, asUser)).json()).toEqual({ ok: true, data: 1 });
    const blob = await op(
      hub,
      "fixture.blobs.roundTrip",
      { args: { sessionId: "s_1", text: "ğüşiöç" } },
      asUser,
    );
    expect(await blob.json()).toEqual({ ok: true, data: "ğüşiöç" });
  });

  test("invalid settings stop the hub with the module's name", async () => {
    await expect(start(await dataDir(), fixtureOn({ greeting: 5 }))).rejects.toThrow(
      'settings for module "fixture" are invalid',
    );
    await expect(start(await dataDir(), { identity: { enabled: true, settings: { x: 1 } } })).rejects.toThrow(
      'module "identity" takes no settings',
    );
  });
});

describe("fixture module switched off", () => {
  test("the hub looks exactly like one built without the module", async () => {
    const { hub } = await start(await dataDir(), { fixture: { enabled: false, settings: {} } });
    const plain = await dataDir();
    const baseline = await composeHub({
      ...storeOptions(plain),
      config: config(plain),
      modules: coreServerModules,
      log: memoryLogger(),
      clock: manualClock(1_765_000_000_000),
    });
    hubs.push(baseline);
    expect(surface(hub)).toEqual(surface(baseline));
    expect(hub.modules).not.toContain("fixture");
    expect(fixtureObjects(hub)).toEqual([]);
    const preview = await hub.fetch(
      new Request("http://app.fixture.test/page", { headers: { host: "app.fixture.test" } }),
    );
    expect(await preview.text()).not.toContain("fixture:");
    expect((await op(hub, "fixture.echo", { args: { text: "x" } }, asUser)).status).toBe(401);
    expect(
      await hub.registries.ops.dispatch({ realm: "user", id: "u_1" }, "fixture.echo", { text: "x" }),
    ).toMatchObject({
      ok: false,
      err: { code: "not_found" },
    });
  });

  test("switching it off keeps its data untouched, and on again does not migrate twice", async () => {
    const dir = await dataDir();
    const first = await start(dir, fixtureOn());
    await op(first.hub, "fixture.items.add", { args: { body: "kept" }, opId: "op-1" }, asUser);
    await first.hub.close();
    hubs.splice(hubs.indexOf(first.hub), 1);

    const off = await start(dir);
    expect(fixtureObjects(off.hub)).toEqual(
      testPostgres() === null ? ["fixture_items", "fixture_items_body"] : [],
    );
    expect(off.hub.registries.ops.has("fixture.echo")).toBe(false);
    await off.hub.close();
    hubs.splice(hubs.indexOf(off.hub), 1);

    const again = await start(dir, fixtureOn());
    expect(await (await op(again.hub, "fixture.items.count", {}, asUser)).json()).toEqual({
      ok: true,
      data: 1,
    });
    expect(appliedMigrations(again.hub.db).filter((m) => m.module === "fixture")).toEqual([
      { module: "fixture", version: 1, name: "items" },
    ]);
  });
});

describe("start-up failures", () => {
  test("a module enabled in config but missing from the build stops the hub", async () => {
    await expect(start(await dataDir(), { voice: { enabled: true, settings: {} } })).rejects.toThrow(
      'unknown module "voice" in config',
    );
  });

  test("a module whose setup throws stops the hub and names it", async () => {
    const broken = defineServerModule({
      manifest: { id: "broken", phase: 2 },
      setup: () => {
        throw new Error("no luck");
      },
    });
    await expect(
      start(await dataDir(), { broken: { enabled: true, settings: {} } }, [broken]),
    ).rejects.toThrow(new HubStartError('module "broken" failed to start: no luck'));
  });

  test("a module that registers outside its namespace cannot collide with another", async () => {
    const clash = defineServerModule({
      manifest: { id: "clash", phase: 2, dependsOn: ["fixture"] },
      setup: (ctx) => {
        ctx.hosts.register("preview", { match: () => false, fetch: () => new Response("") });
        ctx.ops.register("echo", { realm: "user", input: z.unknown(), handler: () => 1 });
      },
    });
    const { hub } = await start(await dataDir(), { ...fixtureOn(), clash: { enabled: true, settings: {} } }, [
      clash,
    ]);
    expect(hub.registries.hosts.kinds()).toEqual(["previews.site", "fixture.preview", "clash.preview"]);
    expect(hub.registries.ops.has("clash.echo")).toBe(true);
  });

  test("a module's file route stands under its own name, and only while the module is on", async () => {
    const shelf = defineServerModule({
      manifest: { id: "shelf", phase: 2 },
      setup: (ctx) => {
        const route = {
          realm: "user",
          uploads: {
            maxBytes: 4,
            receive: async ({ principal, body }: FileUpload) => {
              let size = 0;
              for await (const chunk of body) {
                size += chunk.byteLength;
              }
              return { size, by: principal.id };
            },
          },
          serve: async () => {
            throw new Error("the shelf fell down");
          },
        } as const;
        ctx.files.register(route);
        expect(() => ctx.files.register(route)).toThrow('module "shelf" already registered its file route');
      },
    });
    const send = (hub: Hub, body: string): Promise<Response> =>
      hub.fetch(
        new Request("https://hub.test/api/file/shelf", {
          method: "POST",
          headers: { host: "hub.test", "content-type": "application/octet-stream", ...asUser },
          body,
        }),
      );
    const on = await start(await dataDir(), { ...fixtureOn(), shelf: { enabled: true, settings: {} } }, [
      shelf,
    ]);
    expect(on.hub.registries.files.owners()).toEqual(["attachments", "files", "shelf"]);
    expect(await (await send(on.hub, "abcd")).json()).toEqual({ size: 4, by: "u_1" });
    const large = await send(on.hub, "abcde");
    expect([large.status, await large.json()]).toEqual([
      413,
      {
        ok: false,
        err: {
          code: "invalid",
          retry: false,
          message: "the limit is 4 bytes",
          detail: { problem: "file_too_large", params: { limit: "4 bytes" } },
        },
      },
    ]);
    const broken = await on.hub.fetch(
      new Request("https://hub.test/api/file/shelf/x", {
        headers: { host: "hub.test", "sec-fetch-site": "same-origin", ...asUser },
      }),
    );
    expect([broken.status, await broken.json()]).toEqual([
      500,
      { ok: false, err: { code: "internal", retry: false } },
    ]);
    expect(on.log.entries.some((entry) => entry.message === "file route failed")).toBe(true);
    const off = await start(await dataDir(), fixtureOn(), [shelf]);
    expect((await send(off.hub, "abcd")).status).toBe(404);
  });

  test("feature modules may not emit core hooks", async () => {
    let outcome: Promise<string> = Promise.resolve("setup never ran");
    const emitter = defineServerModule({
      manifest: { id: "emitter", phase: 2 },
      setup: (ctx) => {
        outcome = ctx.hooks.emit("machineUp", { machineId: "m_1" }).then(
          () => "emitted",
          (error: unknown) => (error instanceof Error ? error.message : String(error)),
        );
      },
    });
    await start(await dataDir(), { emitter: { enabled: true, settings: {} } }, [emitter]);
    expect(await outcome).toBe('module "emitter" may not emit core hooks');
  });
});
