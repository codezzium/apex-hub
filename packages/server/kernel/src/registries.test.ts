import { describe, expect, test } from "bun:test";
import { HubError } from "@apex-hub/protocol";
import { z } from "zod";
import { createAuthRegistry } from "./auth";
import { createHookBus } from "./hooks";
import { createHostRegistry, normalizeHost } from "./hosts";
import { createImportRegistry } from "./importers";
import { createLaunchRegistry, LaunchError, type LaunchHook } from "./launch";
import { memoryLogger } from "./log";
import { createOpRegistry } from "./ops";
import { createServiceRegistry, serviceKey } from "./services";
import { createTopicRegistry } from "./topics";

const user = { realm: "user", id: "u_1" } as const;
const other = { realm: "user", id: "u_2" } as const;

describe("ops", () => {
  const setup = () => {
    const log = memoryLogger();
    const ops = createOpRegistry(log);
    ops.register("fixture", "fixture.echo", {
      realm: "user",
      input: z.object({ text: z.string().min(1) }),
      handler: (args, call) => ({ text: args.text, by: call.principal.id }),
    });
    ops.register("fixture", "fixture.add", {
      realm: "user",
      mutation: true,
      input: z.object({}),
      handler: (_args, call) => ({ opId: call.opId }),
    });
    ops.register("fixture", "fixture.fail", {
      realm: "user",
      input: z.unknown(),
      handler: (args) => {
        if (args === "hub") {
          throw new HubError("conflict", "taken");
        }
        throw new Error("secret detail");
      },
    });
    ops.register("fixture", "fixture.nothing", {
      realm: "user",
      input: z.unknown(),
      handler: () => undefined,
    });
    ops.register("fixture", "fixture.guarded", {
      realm: "user",
      allow: (principal) => principal.id === "u_1",
      input: z.unknown(),
      handler: () => "in",
    });
    return { ops, log };
  };

  test("dispatches with validated input", async () => {
    const { ops } = setup();
    expect(await ops.dispatch(user, "fixture.echo", { text: "hi" })).toEqual({
      ok: true,
      data: { text: "hi", by: "u_1" },
    });
    expect(await ops.dispatch(user, "fixture.nothing", null)).toEqual({ ok: true, data: null });
  });

  test("unknown op, refused rights, missing opId and bad input fail with stable codes", async () => {
    const { ops } = setup();
    expect(await ops.dispatch(user, "fixture.nope", {})).toMatchObject({
      ok: false,
      err: { code: "not_found" },
    });
    expect(await ops.dispatch(other, "fixture.guarded", null)).toMatchObject({
      ok: false,
      err: { code: "forbidden", retry: false },
    });
    expect(await ops.dispatch(user, "fixture.guarded", null)).toEqual({ ok: true, data: "in" });
    expect(await ops.dispatch(user, "fixture.add", {})).toMatchObject({
      ok: false,
      err: { code: "invalid" },
    });
    expect(await ops.dispatch(user, "fixture.add", {}, "")).toMatchObject({
      ok: false,
      err: { code: "invalid" },
    });
    expect(await ops.dispatch(user, "fixture.add", {}, "op-1")).toEqual({ ok: true, data: { opId: "op-1" } });
    expect(await ops.dispatch(user, "fixture.echo", { text: "" })).toMatchObject({
      ok: false,
      err: { code: "invalid" },
    });
  });

  test("hub errors pass through and other errors become internal without leaking", async () => {
    const { ops, log } = setup();
    expect(await ops.dispatch(user, "fixture.fail", "hub")).toEqual({
      ok: false,
      err: { code: "conflict", retry: false, message: "taken" },
    });
    const internal = await ops.dispatch(user, "fixture.fail", "other");
    expect(internal).toEqual({ ok: false, err: { code: "internal", retry: false } });
    expect(JSON.stringify(internal)).not.toContain("secret detail");
    expect(log.entries.at(-1)).toMatchObject({
      level: "error",
      fields: { op: "fixture.fail", module: "fixture" },
    });
  });

  test("names are unique across modules", () => {
    const { ops } = setup();
    expect(() =>
      ops.register("other", "fixture.echo", { realm: "user", input: z.unknown(), handler: () => null }),
    ).toThrow('op "fixture.echo" is already registered by module "fixture"');
    expect(ops.names()).toEqual([
      "fixture.add",
      "fixture.echo",
      "fixture.fail",
      "fixture.guarded",
      "fixture.nothing",
    ]);
  });
});

describe("topics", () => {
  test("resolves families, checks realm, key shape and authorization", async () => {
    const log = memoryLogger();
    const topics = createTopicRegistry(log);
    topics.register("sessions", "s", {
      realm: "user",
      keyed: true,
      authorize: (_p, key) => key === "s_mine",
    });
    topics.register("projections", "sidebar", { realm: "user", keyed: false, authorize: () => true });
    topics.register("fixture", "fixture.broken", {
      realm: "user",
      keyed: false,
      authorize: () => {
        throw new Error("boom");
      },
    });
    expect(await topics.canSubscribe(user, "s:s_mine")).toBe(true);
    expect(await topics.canSubscribe(user, "s:s_other")).toBe(false);
    expect(await topics.canSubscribe(user, "s")).toBe(false);
    expect(await topics.canSubscribe(user, "sidebar")).toBe(true);
    expect(await topics.canSubscribe(user, "sidebar:x")).toBe(false);
    expect(await topics.canSubscribe(user, "unknown")).toBe(false);
    expect(await topics.canSubscribe(user, "BAD TOPIC")).toBe(false);
    expect(await topics.canSubscribe(user, "fixture.broken")).toBe(false);
    expect(log.entries).toHaveLength(1);
    expect(topics.resolve("s:s_1")).toMatchObject({ family: "s", key: "s_1", owner: "sessions" });
    expect(topics.families()).toEqual(["fixture.broken", "s", "sidebar"]);
  });

  test("rejects duplicate and malformed families", () => {
    const topics = createTopicRegistry(memoryLogger());
    const def = { realm: "user", keyed: false, authorize: () => true } as const;
    topics.register("a", "sidebar", def);
    expect(() => topics.register("b", "sidebar", def)).toThrow("already registered");
    expect(() => topics.register("b", "s:key", def)).toThrow("invalid topic family");
    expect(() => topics.register("b", "Bad", def)).toThrow("invalid topic family");
  });
});

describe("hooks", () => {
  test("calls handlers in registration order and isolates failures", async () => {
    const log = memoryLogger();
    const bus = createHookBus(log);
    const calls: string[] = [];
    bus.on("a", "runStarted", (p) => {
      calls.push(`a:${p.runId}`);
    });
    bus.on("b", "runStarted", () => {
      throw new Error("b broke");
    });
    bus.on("c", "runStarted", async (p) => {
      await Bun.sleep(1);
      calls.push(`c:${p.runId}`);
    });
    await bus.emit("runStarted", { runId: "r_1", sessionId: "s_1", machineId: "m_1" });
    expect(calls).toEqual(["a:r_1", "c:r_1"]);
    expect(log.entries).toHaveLength(1);
    expect(log.entries[0]).toMatchObject({ level: "error", fields: { hook: "runStarted", module: "b" } });
    expect(bus.owners("runStarted")).toEqual(["a", "b", "c"]);
    await bus.emit("machineUp", { machineId: "m_1" });
  });

  test("handlers cannot change the payload seen by later handlers", async () => {
    const bus = createHookBus(memoryLogger());
    const seen: string[] = [];
    bus.on("a", "chatLink", (p) => {
      (p as { url: string }).url = "https://evil.test";
    });
    bus.on("b", "chatLink", (p) => {
      seen.push(p.url);
    });
    await bus.emit("chatLink", { sessionId: "s", seq: 1, url: "https://ok.test" });
    expect(seen).toEqual(["https://ok.test"]);
  });

  test("rejects unknown hooks", () => {
    const bus = createHookBus(memoryLogger());
    expect(() => bus.on("a", "nope" as "runStarted", () => {})).toThrow('unknown hook "nope"');
  });
});

describe("hosts", () => {
  test("normalizes host headers", () => {
    expect(normalizeHost("Example.TEST:8080")).toBe("example.test");
    expect(normalizeHost("a.test.")).toBe("a.test");
    expect(normalizeHost("[::1]:8080")).toBe("[::1]");
    expect(normalizeHost("[::1")).toBeNull();
    expect(normalizeHost("")).toBeNull();
    expect(normalizeHost(":80")).toBeNull();
    expect(normalizeHost(null)).toBeNull();
  });

  test("finds the first matching kind and survives a throwing matcher", () => {
    const log = memoryLogger();
    const hosts = createHostRegistry(log);
    const reply = () => new Response("x");
    hosts.register("a", "a.broken", {
      match: () => {
        throw new Error("boom");
      },
      fetch: reply,
    });
    hosts.register("a", "a.preview", { match: (h) => h.endsWith(".preview.test"), fetch: reply });
    hosts.register("b", "b.any-preview", { match: (h) => h.includes("preview"), fetch: reply });
    expect(hosts.find("x.preview.test:443")?.kind).toBe("a.preview");
    expect(hosts.find("preview.other")?.kind).toBe("b.any-preview");
    expect(hosts.find("hub.test")).toBeNull();
    expect(log.entries.length).toBeGreaterThan(0);
    expect(() => hosts.register("c", "a.preview", { match: () => true, fetch: reply })).toThrow(
      "already registered",
    );
  });
});

describe("auth", () => {
  const request = (headers: Record<string, string> = {}) => new Request("https://hub.test/", { headers });

  test("the first provider that recognizes the request wins; broken ones are skipped", async () => {
    const log = memoryLogger();
    const auth = createAuthRegistry(log);
    auth.provider("a", "a.broken", {
      authenticate: () => {
        throw new Error("boom");
      },
    });
    auth.provider("a", "a.invalid", {
      authenticate: (r) => (r.headers.has("x-bad") ? ({ realm: "root", id: "" } as never) : null),
    });
    auth.provider("b", "b.header", {
      authenticate: (r) => {
        const id = r.headers.get("x-user");
        return id === null ? null : { realm: "user", id };
      },
    });
    expect(await auth.authenticate(request())).toBeNull();
    expect(await auth.authenticate(request({ "x-user": "u_9" }))).toEqual({ realm: "user", id: "u_9" });
    expect(await auth.authenticate(request({ "x-bad": "1" }))).toBeNull();
    expect(auth.providers()).toEqual(["a.broken", "a.invalid", "b.header"]);
  });

  test("sign-in steps run in order, stop at the first challenge and fail closed on errors", async () => {
    const auth = createAuthRegistry(memoryLogger());
    const order: string[] = [];
    auth.signInStep("a", "a.one", {
      run: () => {
        order.push("one");
        return { ok: true };
      },
    });
    auth.signInStep("b", "b.totp", {
      run: ({ principal }) => {
        order.push("totp");
        return principal.id === "u_2fa" ? { ok: false, challenge: "totp" } : { ok: true };
      },
    });
    const input = (id: string) => ({ principal: { realm: "user", id } as const, request: request() });
    expect(await auth.runSignInSteps(input("u_1"))).toEqual({ ok: true });
    expect(await auth.runSignInSteps(input("u_2fa"))).toEqual({ ok: false, challenge: "totp" });
    expect(order).toEqual(["one", "totp", "one", "totp"]);
    auth.signInStep("c", "c.broken", {
      run: () => {
        throw new Error("boom");
      },
    });
    expect(await auth.runSignInSteps(input("u_1"))).toEqual({ ok: false, challenge: "error" });
    expect(() => auth.signInStep("d", "a.one", { run: () => ({ ok: true }) })).toThrow("already registered");
  });
});

describe("launch", () => {
  const context = { sessionId: "s_1", runId: "r_1", grantId: "g_1", cwd: "/home/u/p", resume: false };

  test("collects args, env and one working folder in registration order", () => {
    const launch = createLaunchRegistry();
    launch.hook("fork", "fork.at", (c) =>
      c.resume ? { args: ["--resume-session-at", "uuid-1"] } : undefined,
    );
    launch.hook("worktrees", "worktrees.cwd", () => ({ cwd: "/home/u/p-wt", args: ["--add-dir=/x"] }));
    launch.hook("suggest", "suggest.env", () => ({ env: { CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION: "1" } }));
    expect(launch.plan(context)).toEqual({
      args: ["--add-dir=/x"],
      cwd: "/home/u/p-wt",
      env: { CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION: "1" },
    });
    expect(launch.plan({ ...context, resume: true }).args).toEqual([
      "--resume-session-at",
      "uuid-1",
      "--add-dir=/x",
    ]);
    expect(launch.hooks()).toEqual(["fork.at", "worktrees.cwd", "suggest.env"]);
  });

  test("refuses core flags, secrets, conflicts and control characters", () => {
    const cases: [string, LaunchHook][] = [
      ["core flag", () => ({ args: ["--resume", "x"] })],
      ["core flag with value", () => ({ args: ["--model=opus"] })],
      ["token env", () => ({ env: { CLAUDE_CODE_OAUTH_TOKEN: "x" } })],
      ["api key env", () => ({ env: { ANTHROPIC_API_KEY: "x" } })],
      ["lower case env", () => ({ env: { path: "x" } })],
      ["newline arg", () => ({ args: ["a\nb"] })],
      ["newline env", () => ({ env: { X_Y: "a\nb" } })],
      ["relative cwd", () => ({ cwd: "relative" })],
    ];
    for (const [label, fn] of cases) {
      const launch = createLaunchRegistry();
      launch.hook("m", `m.${label.replaceAll(" ", "")}`, fn);
      expect(() => launch.plan(context), label).toThrow(LaunchError);
    }
    const twoCwd = createLaunchRegistry();
    twoCwd.hook("a", "a.cwd", () => ({ cwd: "/a" }));
    twoCwd.hook("b", "b.cwd", () => ({ cwd: "/b" }));
    expect(() => twoCwd.plan(context)).toThrow(
      'launch hooks "a.cwd" and "b.cwd" both change the working folder',
    );
    const twoEnv = createLaunchRegistry();
    twoEnv.hook("a", "a.env", () => ({ env: { X: "1" } }));
    twoEnv.hook("b", "b.env", () => ({ env: { X: "2" } }));
    expect(() => twoEnv.plan(context)).toThrow('both set "X"');
    const throwing = createLaunchRegistry();
    throwing.hook("a", "a.boom", () => {
      throw new Error("boom");
    });
    expect(() => throwing.plan(context)).toThrow('launch hook "a.boom" failed: boom');
  });
});

describe("importers", () => {
  test("validates records before applying them", async () => {
    const importers = createImportRegistry();
    const applied: string[] = [];
    importers.target("fixture", "fixture.items", {
      record: z.object({ id: z.string() }),
      apply: async (record) => {
        applied.push(record.id);
      },
    });
    await importers.apply("fixture.items", { id: "i_1" });
    await expect(importers.apply("fixture.items", { id: 1 })).rejects.toThrow();
    await expect(importers.apply("nope", {})).rejects.toThrow('unknown import target "nope"');
    expect(applied).toEqual(["i_1"]);
    expect(() =>
      importers.target("x", "fixture.items", { record: z.unknown(), apply: async () => {} }),
    ).toThrow("already registered");
  });
});

describe("services", () => {
  test("only the owner provides and only dependents use", () => {
    const services = createServiceRegistry();
    const key = serviceKey<{ readonly answer: number }>("journal", "api");
    expect(() => services.provide("sessions", key, { answer: 1 })).toThrow('cannot provide "journal.api"');
    services.provide("journal", key, { answer: 42 });
    expect(() => services.provide("journal", key, { answer: 2 })).toThrow("already provided");
    expect(services.use("sessions", new Set(["journal"]), key).answer).toBe(42);
    expect(services.use("journal", new Set(), key).answer).toBe(42);
    expect(() => services.use("voice", new Set(["identity"]), key)).toThrow('without depending on "journal"');
    expect(() => services.use("journal", new Set(), serviceKey("journal", "missing"))).toThrow(
      "is not provided",
    );
    expect(services.names()).toEqual(["journal.api"]);
  });
});
