import { afterEach, describe, expect, test } from "bun:test";
import { connect } from "node:net";
import type { Duplex } from "node:stream";
import { SshError } from "@apex-hub/machine-ssh";
import { stubTransport } from "@apex-hub/machine-ssh/testing";
import type { PreviewDoor, PreviewPage, PreviewShare, Previews, PreviewTrial } from "@apex-hub/protocol";
import { FLEET } from "@apex-hub/server-fleet";
import { AUTH } from "@apex-hub/server-identity";
import type { Clock } from "@apex-hub/server-kernel";
import { serveHub } from "./start";
import { boot, cleanup, data, op, people, until, uuid, world } from "./test-support";

const servers: { stop(close?: boolean): Promise<void> }[] = [];

afterEach(async () => {
  for (const server of servers.splice(0)) {
    await server.stop(true);
  }
  await cleanup();
});

interface Heard {
  readonly method: string;
  readonly path: string;
  readonly headers: Headers;
  readonly body: string;
}

const html = (body: string, headers: Record<string, string> = {}): Response =>
  new Response(body, { headers: { "content-type": "text/html; charset=utf-8", ...headers } });

function site(heard: Heard[]) {
  const server: Bun.Server<{ readonly protocol: string }> = Bun.serve<{ readonly protocol: string }>({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 0,
    fetch: async (request, bun): Promise<Response | undefined> => {
      const { pathname, search } = new URL(request.url);
      heard.push({
        method: request.method,
        path: `${pathname}${search}`,
        headers: request.headers,
        body: await request.text(),
      });
      if (pathname === "/ws") {
        const protocol = request.headers.get("sec-websocket-protocol") ?? "";
        const upgraded = bun.upgrade(request, {
          data: { protocol },
          ...(protocol === "" ? {} : { headers: { "sec-websocket-protocol": protocol.split(",")[0] ?? "" } }),
        });
        return upgraded ? undefined : new Response("no", { status: 400 });
      }
      switch (pathname) {
        case "/tr/games/crates/":
          return html('<a href="/play/crates/">Oyna</a>', { "referrer-policy": "no-referrer" });
        case "/play/crates/":
          return html("<script src=./game.js></script>", {
            "content-security-policy": "frame-ancestors 'self'",
          });
        case "/play/crates/game.js":
          return new Response("play()", { headers: { "content-type": "text/javascript" } });
        case "/static/app.css":
          return new Response(Bun.gzipSync("body{}"), {
            headers: { "content-type": "text/css", "content-encoding": "gzip", etag: '"1"' },
          });
        case "/static/secret.html":
          return html("the hidden page");
        case "/login":
          return new Response(null, {
            status: 302,
            headers: [
              ["location", `http://localhost:${server.port}/admin/`],
              ["set-cookie", "sid=1; Path=/; Domain=127.0.0.1; HttpOnly"],
              ["set-cookie", "__Host-apex_p=stolen; Path=/"],
              ["strict-transport-security", "max-age=1000; includeSubDomains"],
            ],
          });
        case "/slow":
          await Bun.sleep(12_000);
          return html("late");
        case "/stream":
          return new Response(
            new ReadableStream({
              async start(controller) {
                controller.enqueue(new TextEncoder().encode("data: 1\n\n"));
                await Bun.sleep(300);
                controller.enqueue(new TextEncoder().encode("data: 2\n\n"));
                controller.close();
              },
            }),
            { headers: { "content-type": "text/event-stream" } },
          );
        default:
          return html(`page ${pathname}`);
      }
    },
    websocket: {
      open: (socket) => void socket.send(`hello ${socket.data.protocol}`),
      message: (socket, message) => void socket.send(message),
    },
  });
  servers.push(server);
  const { port } = server;
  if (port === undefined) {
    throw new Error("the site has no port");
  }
  return port;
}

async function start(modules: Parameters<typeof boot>[1] = {}) {
  let ahead = 0;
  const clock: Clock = { now: () => Date.now() + ahead };
  const w = await world();
  const hub = await boot(w, modules, clock);
  const { ayse, mert, ayseGrant } = await people(hub);
  const heard: Heard[] = [];
  const port = site(heard);
  const dialed: string[] = [];
  const machine = { up: true, open: 0 };
  const forward = async (to: number, host = "127.0.0.1"): Promise<Duplex> => {
    dialed.push(`${host}:${to}`);
    if (!machine.up) {
      throw new SshError("unreachable", "the machine is away");
    }
    const socket = connect(to, "127.0.0.1");
    return new Promise((resolve, reject) => {
      socket.once("connect", () => {
        machine.open += 1;
        socket.once("close", () => {
          machine.open -= 1;
        });
        resolve(socket);
      });
      socket.once("error", () => reject(new SshError("channel_failed", `cannot open ${host}:${to}`)));
    });
  };
  hub.service(FLEET).setConnector(() => stubTransport({ forward }));
  const { id: sessionId } = await data<{ id: string }>(
    hub,
    ayse.id,
    "sessions.create",
    { grantId: ayseGrant.id, cwd: "/home/dev/shop" },
    uuid(),
  );
  const server = serveHub(hub, { hostname: "127.0.0.1", port: 0 });
  servers.push(server);
  const outer = server.port ?? 0;
  const here = `http://127.0.0.1:${outer}`;
  const hostOf = (inner = port) => `dev-box-${inner}.localhost:${outer}`;
  const visit = (path: string, init: RequestInit & { readonly port?: number } = {}): Promise<Response> => {
    const headers = new Headers(init.headers);
    headers.set("host", hostOf(init.port));
    return fetch(`${here}${path}`, { redirect: "manual", ...init, headers });
  };
  const spot = (path: string) => ({ sessionId, link: `http://localhost:${port}${path}`, here });
  const doorTo = (path: string, inner = port, asked = true, userId = ayse.id) =>
    data<PreviewDoor>(
      hub,
      userId,
      "previews.open",
      { link: `http://${hostOf(inner)}${path}`, asked, here },
      uuid(),
    );
  const enter = async (path = "/", inner = port): Promise<string> => {
    const door = await doorTo(path, inner);
    if (!("go" in door)) {
      throw new Error("the hub asked");
    }
    const { pathname, search } = new URL(door.go);
    const entered = await visit(`${pathname}${search}`, { port: inner });
    expect(entered.status).toBe(303);
    expect(entered.headers.get("location")).toBe(path);
    return entered.headers.get("set-cookie")?.split(";")[0] ?? "";
  };
  const state = (userId = ayse.id) => data<Previews>(hub, userId, "previews.state", { sessionId, here });
  await state();
  const play = async (cookie: string): Promise<void> => {
    const origin = `http://${hostOf()}`;
    const ask = async (path: string, dest: string, from: string | null) =>
      (
        await visit(path, {
          headers: {
            cookie,
            "sec-fetch-dest": dest,
            "sec-fetch-site": from === null ? "none" : "same-origin",
            ...(from === null ? {} : { referer: `${origin}${from}` }),
          },
        })
      ).arrayBuffer();
    await ask("/tr/games/crates/", "document", null);
    await ask("/static/app.css", "style", "/tr/games/crates/");
    await ask("/play/crates/", "iframe", "/tr/games/crates/");
    await ask("/play/crates/game.js", "script", "/play/crates/");
  };
  return {
    hub,
    claude: w.machine,
    ayse,
    mert,
    ayseGrant,
    port,
    outer,
    here,
    heard,
    dialed,
    machine,
    sessionId,
    hostOf,
    visit,
    spot,
    doorTo,
    enter,
    state,
    play,
    later: (ms: number) => {
      ahead += ms;
    },
    share: (path: string, wish: unknown, days: number | null = 7) =>
      op(hub, ayse.id, "previews.share", { ...spot(path), wish, days }, uuid()),
  };
}

const problemOf = (result: Awaited<ReturnType<typeof op>>): string | undefined =>
  result.body.ok ? undefined : result.body.err?.detail?.problem;

describe("the owner of a preview", () => {
  test("opens a site of the machine with one press, signed in, and the site sees a visitor on the machine", async () => {
    const { state, visit, enter, heard, port, outer, hostOf } = await start();
    expect(await state()).toEqual({
      address: `http://dev-box-*.localhost:${outer}`,
      hosts: ["10.0.0.5", "dev box"],
      shares: [],
    });
    const cookie = await enter("/tr/games/crates/?a=1");
    const page = await visit("/tr/games/crates/?a=1", {
      headers: {
        cookie: `sid=7; ${cookie}`,
        referer: `http://${hostOf()}/tr/`,
        "x-forwarded-for": "1.2.3.4",
        "cf-connecting-ip": "1.2.3.4",
      },
    });
    expect(page.status).toBe(200);
    expect(await page.text()).toContain("Oyna");
    expect(page.headers.get("referrer-policy")).toBe("same-origin");
    expect(page.headers.get("cache-control")).toBe("private, no-cache");
    expect(page.headers.get("x-robots-tag")).toBe("noindex, nofollow");
    expect(page.headers.get("content-security-policy")).toBe("frame-ancestors 'self'");
    const asked = heard.at(-1);
    expect(asked?.path).toBe("/tr/games/crates/?a=1");
    expect(asked?.headers.get("host")).toBe(`127.0.0.1:${port}`);
    expect(asked?.headers.get("cookie")).toBe("sid=7");
    expect(asked?.headers.get("referer")).toBe(`http://127.0.0.1:${port}/tr/`);
    expect(asked?.headers.get("x-forwarded-for")).toBeNull();
    expect(asked?.headers.get("cf-connecting-ip")).toBeNull();
  });

  test("sends forms, but only from the site itself", async () => {
    const { visit, enter, heard, port, hostOf } = await start();
    const cookie = await enter();
    const send = (origin: string | null) =>
      visit("/form", {
        method: "POST",
        body: "x=1",
        headers: { cookie, ...(origin === null ? {} : { origin }) },
      });
    expect((await send(`http://${hostOf()}`)).status).toBe(200);
    expect(heard.at(-1)).toMatchObject({ method: "POST", path: "/form", body: "x=1" });
    expect(heard.at(-1)?.headers.get("origin")).toBe(`http://127.0.0.1:${port}`);
    const before = heard.length;
    expect((await send("https://evil.example")).status).toBe(403);
    expect((await send(null)).status).toBe(403);
    expect(heard).toHaveLength(before);
  });

  test("keeps the answer as the site gave it, apart from what would lead away or stay behind", async () => {
    const { visit, enter, hostOf } = await start();
    const cookie = await enter();
    const packed = await visit("/static/app.css", { headers: { cookie, "accept-encoding": "gzip" } });
    expect(packed.headers.get("content-encoding")).toBe("gzip");
    expect(await packed.text()).toBe("body{}");
    const moved = await visit("/login", { headers: { cookie } });
    expect(moved.status).toBe(302);
    expect(moved.headers.get("location")).toBe(`http://${hostOf()}/admin/`);
    expect(moved.headers.getSetCookie()).toEqual(["sid=1; Path=/; HttpOnly"]);
    expect(moved.headers.get("strict-transport-security")).toBeNull();
    const stream = await visit("/stream", { headers: { cookie } });
    const reader = stream.body?.getReader();
    expect(new TextDecoder().decode((await reader?.read())?.value)).toBe("data: 1\n\n");
    expect(new TextDecoder().decode((await reader?.read())?.value)).toBe("data: 2\n\n");
  });

  test("waits for a slow page", async () => {
    const { visit, enter } = await start();
    const cookie = await enter();
    const late = await visit("/slow", { headers: { cookie } });
    expect(await late.text()).toBe("late");
  }, 30_000);

  test("has the live connections of the site, also one that is called like the hub's own", async () => {
    const { enter, hostOf, here, machine } = await start();
    const cookie = await enter();
    const open = (headers: Record<string, string>) => {
      const socket: WebSocket = Reflect.construct(WebSocket, [
        `${here.replace("http", "ws")}/ws`,
        { headers: { host: hostOf(), ...headers }, protocols: ["vite-hmr"] },
      ]);
      const heard: unknown[] = [];
      socket.addEventListener("message", ({ data: part }) => heard.push(part));
      return { socket, heard };
    };
    const own = open({ cookie, origin: `http://${hostOf()}` });
    await until(async () => own.heard.length === 1, "the first word of the site");
    expect(own.heard).toEqual(["hello vite-hmr"]);
    expect(own.socket.protocol).toBe("vite-hmr");
    own.socket.send("ping");
    own.socket.send(new Uint8Array([1, 2, 3]));
    await until(async () => own.heard.length === 3, "the echo");
    expect(own.heard[1]).toBe("ping");
    expect(Buffer.from(own.heard[2] as ArrayBuffer)).toEqual(Buffer.from([1, 2, 3]));
    const busy = machine.open;
    own.socket.close();
    await until(async () => machine.open < busy, "the end of the connection to the machine");
    const wrongs: Record<string, string>[] = [
      { cookie, origin: "https://evil.example" },
      { origin: `http://${hostOf()}` },
    ];
    for (const wrong of wrongs) {
      const { socket } = open(wrong);
      await until(async () => socket.readyState === WebSocket.CLOSED, "the refusal");
    }
  });

  test("is asked once before a port opens that no link of the chat led to", async () => {
    const { doorTo, port } = await start();
    expect(await doorTo("/", port, false)).toEqual({ ask: { machine: "dev box", port } });
    expect(await doorTo("/", port, true)).toHaveProperty("go");
    expect(await doorTo("/x", port, false)).toHaveProperty("go");
    expect(await doorTo("/", port + 1, false)).toHaveProperty("ask");
  });

  test("is led to the hub and back when the visit is over, and signing out ends it", async () => {
    const { hub, visit, enter, here, hostOf, later, ayse } = await start();
    const page = { "sec-fetch-dest": "document", "accept-language": "tr-TR" };
    const first = await visit("/a?b=1", { headers: page });
    expect(first.status).toBe(401);
    expect(await first.text()).toContain("Bu linki önce hub'dan aç");
    const cookie = await enter();
    const back = `${here}/open.html#${encodeURIComponent(`http://${hostOf()}/a?b=1`)}`;
    const led = await visit("/a?b=1", { headers: page });
    expect([led.status, led.headers.get("location")]).toEqual([303, back]);
    expect((await visit("/", { headers: { cookie } })).status).toBe(200);
    hub.service(AUTH).revokeAll(ayse.id);
    expect((await visit("/", { headers: { cookie } })).status).toBe(401);
    const again = await enter();
    expect((await visit("/", { headers: { cookie: again } })).status).toBe(200);
    later(13 * 3_600_000);
    expect((await visit("/", { headers: { cookie: again } })).status).toBe(401);
  });

  test("is nobody else, and no other site speaks in their name", async () => {
    const { hub, visit, enter, mert, hostOf, here, doorTo, port, sessionId } = await start();
    const cookie = await enter();
    const link = `http://${hostOf()}/`;
    expect(problemOf(await op(hub, mert.id, "previews.open", { link, asked: true, here }, uuid()))).toBe(
      "preview_not_yours",
    );
    expect((await op(hub, mert.id, "previews.state", { sessionId, here })).status).toBe(404);
    expect((await visit("/", { headers: { cookie, "sec-fetch-site": "same-site" } })).status).toBe(401);
    expect(
      (await visit("/", { headers: { cookie, "sec-fetch-site": "cross-site", "sec-fetch-dest": "iframe" } }))
        .status,
    ).toBe(401);
    expect(
      (
        await visit("/", {
          headers: { cookie, "sec-fetch-site": "cross-site", "sec-fetch-dest": "document" },
        })
      ).status,
    ).toBe(200);
    expect((await visit("/", { port: port + 1, headers: { cookie } })).status).toBe(401);
    const door = await doorTo("/");
    const { search } = new URL("go" in door ? door.go : link);
    expect((await visit(`/__apex/enter${search}`, { port: port + 1 })).status).toBe(400);
    expect((await visit(`/__apex/enter${search}`)).status).toBe(400);
    const away = await doorTo("//evil.example/");
    const query = new URL("go" in away ? away.go : link).search;
    expect((await visit(`/__apex/enter${query}`)).status).toBe(400);
  });

  test("reads in plain words that nothing runs there, or that the machine is away", async () => {
    const { visit, enter, machine, dialed, port, hub, ayseGrant } = await start();
    const cookie = await enter("/", 1025);
    const closed = await visit("/", { port: 1025, headers: { cookie, "accept-language": "tr" } });
    expect(closed.status).toBe(502);
    expect(await closed.text()).toContain("1025 portunda çalışan bir şey yok");
    expect(dialed.slice(-2)).toEqual(["127.0.0.1:1025", "::1:1025"]);
    machine.up = false;
    const own = await enter();
    const away = await visit("/", { headers: { cookie: own } });
    expect(await away.text()).toContain("The machine cannot be reached");
    machine.up = true;
    expect((await visit("/", { headers: { cookie: own } })).status).toBe(200);
    hub.service(FLEET).removeGrant(ayseGrant.id);
    expect((await visit("/", { headers: { cookie: own } })).status).toBe(404);
    expect(port).toBeGreaterThan(1024);
  });
});

describe("a shared link", () => {
  test("opens the page for anyone with the frame that a script put in, and nothing beside it", async () => {
    const { hub, ayse, visit, enter, play, spot, share, heard, state, hostOf } = await start();
    const unopened = await data<PreviewPage>(hub, ayse.id, "previews.page", spot("/tr/games/crates/"));
    expect(unopened).toMatchObject({ opened: false, rules: [] });
    expect(problemOf(await share("/tr/games/crates/", { scope: "page", mark: unopened.mark }))).toBe(
      "preview_unopened",
    );
    await play(await enter());
    const page = await data<PreviewPage>(hub, ayse.id, "previews.page", spot("/tr/games/crates/"));
    expect(page.link).toBe(`http://${hostOf()}/tr/games/crates/`);
    expect(page.rules).toEqual([
      { path: "/tr/games/crates/", folder: false, part: "page" },
      { path: "/play/crates/", folder: true, part: "frame" },
      { path: "/static/", folder: true, part: "asset" },
    ]);
    expect(problemOf(await share("/tr/games/crates/", { scope: "page", mark: "older" }))).toBe(
      "preview_changed",
    );
    expect((await visit("/tr/games/crates/")).status).toBe(401);
    const made = await share("/tr/games/crates/", { scope: "page", mark: page.mark });
    expect(made.body.data).toMatchObject({ link: page.link, scope: "page" });
    expect((await state()).shares).toHaveLength(1);

    for (const path of ["/tr/games/crates/", "/play/crates/", "/play/crates/game.js", "/static/app.css"]) {
      const answer = await visit(path);
      expect([path, answer.status]).toEqual([path, 200]);
      await answer.arrayBuffer();
    }
    const before = heard.length;
    for (const path of [
      "/",
      "/tr/games/other/",
      "/play/other/",
      "/admin/",
      "/play/crates/%2e%2e%5cadmin",
      "/play/crates/;/admin",
    ]) {
      expect([path, (await visit(path)).status]).toEqual([path, 404]);
    }
    expect((await visit("/tr/games/crates/", { method: "POST", body: "x" })).status).toBe(404);
    expect(heard).toHaveLength(before);
    expect((await visit("/static/secret.html")).status).toBe(404);
  });

  test("covers a pattern or the whole site, tells before what a pattern leaves out, and closes at once", async () => {
    const { hub, ayse, visit, enter, play, spot, share, state } = await start();
    await play(await enter());
    const trial = (regex: boolean, patterns: string[]) =>
      data<PreviewTrial>(hub, ayse.id, "previews.trial", {
        ...spot("/tr/games/crates/"),
        regex,
        patterns,
      });
    expect(await trial(false, ["/tr/games/*"])).toEqual({
      problem: null,
      page: true,
      asked: 4,
      covered: 1,
      missing: ["/static/app.css", "/play/crates/", "/play/crates/game.js"],
    });
    expect(await trial(true, ["/(tr|en)/games/.*", "/(play|static)/.*"])).toMatchObject({
      page: true,
      asked: 4,
      covered: 4,
    });
    expect((await trial(true, ["/ok", "(oops"])).problem).toMatchObject({ pattern: 1 });
    const pattern = (patterns: string[], regex = false) => ({ scope: "pattern", regex, patterns });
    expect(problemOf(await share("/tr/games/crates/", pattern(["/play/*"])))).toBe("preview_misses_page");
    expect(problemOf(await share("/tr/games/crates/", pattern(["(oops"], true)))).toBe("preview_bad_pattern");
    const some = await share("/tr/games/crates/", pattern(["/tr/games/*"]), null);
    expect((await visit("/tr/games/other/")).status).toBe(200);
    expect((await visit("/play/other/")).status).toBe(404);
    const all = await share("/tr/games/crates/", { scope: "site" });
    expect((await visit("/admin/")).status).toBe(200);
    const [first, second] = [some, all].map(({ body }) => body.data as PreviewShare);
    expect(second?.patterns).toEqual(["/*"]);
    expect(first?.until).toBeNull();
    await data(hub, ayse.id, "previews.close", { id: second?.id }, uuid());
    expect((await visit("/admin/")).status).toBe(404);
    expect((await state()).shares.map(({ id }) => id)).toEqual([first?.id ?? ""]);
    await data(hub, ayse.id, "previews.close", { id: first?.id }, uuid());
    expect((await visit("/tr/games/other/")).status).toBe(401);
  });

  test("ends with its days, its session and the access to the machine", async () => {
    const { hub, ayse, ayseGrant, visit, share, later, sessionId } = await start();
    await share("/", { scope: "site" }, 7);
    expect((await visit("/")).status).toBe(200);
    later(7 * 86_400_000 - 60_000);
    expect((await visit("/")).status).toBe(200);
    later(120_000);
    expect((await visit("/")).status).toBe(401);
    await share("/", { scope: "site" }, null);
    expect((await visit("/")).status).toBe(200);
    await data(hub, ayse.id, "sessions.delete", { sessionId }, uuid());
    expect((await visit("/")).status).toBe(401);
    expect(hub.service(FLEET).grant(ayseGrant.id)?.removedAt).toBeNull();
  });

  test("lets only so many in at once, and the owner never waits for them", async () => {
    const { visit, enter, share, heard } = await start();
    const cookie = await enter();
    await share("/", { scope: "site" });
    const leave = new AbortController();
    const crowd = Array.from({ length: 32 }, () =>
      visit("/slow", { signal: leave.signal }).catch(() => null),
    );
    await until(async () => heard.filter(({ path }) => path === "/slow").length === 32, "a full house");
    const late: number[] = [];
    const next = visit("/x").then(({ status }) => {
      late.push(status);
    });
    expect((await visit("/y", { headers: { cookie } })).status).toBe(200);
    await Bun.sleep(100);
    expect([late, heard.some(({ path }) => path === "/x")]).toEqual([[], false]);
    leave.abort();
    await Promise.all([...crowd, next]);
    expect(late).toEqual([200]);
  });
});

describe("the address for previews", () => {
  test("is told to Claude only where such links open", async () => {
    const { hub, ayse, ayseGrant, claude } = await start();
    const told = async (here: string): Promise<string | undefined> => {
      const { id } = await data<{ id: string }>(
        hub,
        ayse.id,
        "sessions.create",
        { grantId: ayseGrant.id, cwd: "/w" },
        uuid(),
      );
      await data(hub, ayse.id, "previews.state", { sessionId: id, here });
      const before = new Set(claude.specs.keys());
      const fresh = () => [...claude.specs].find(([runId]) => !before.has(runId))?.[1].argv;
      await data(hub, ayse.id, "sessions.send", { sessionId: id, text: "hi" }, uuid());
      await until(async () => fresh() !== undefined, "a start of Claude");
      const argv = fresh() ?? [];
      const at = argv.indexOf("--append-system-prompt");
      return at === -1 ? undefined : argv[at + 1];
    };
    expect(await told("http://127.0.0.1:8792")).toContain("http://127.0.0.1:8090/");
    expect(await told("https://hub.example.com")).toBeUndefined();
  });

  test("can be a domain of its own, and without one a hub on the internet has no previews", async () => {
    const set = await start({ previews: { settings: { address: "https://*.preview.example.com" } } });
    expect((await set.state()).address).toBe("https://dev-box-*.preview.example.com");
    const plain = await start();
    const there = { sessionId: plain.sessionId, here: "https://hub.example.com" };
    expect(await data(plain.hub, plain.ayse.id, "previews.state", there)).toEqual({
      address: null,
      hosts: ["10.0.0.5", "dev box"],
      shares: [],
    });
    expect(
      problemOf(
        await op(
          plain.hub,
          plain.ayse.id,
          "previews.share",
          { ...plain.spot("/"), here: "https://hub.example.com", wish: { scope: "site" }, days: 7 },
          uuid(),
        ),
      ),
    ).toBe("previews_off");
  });
});
