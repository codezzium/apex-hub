import { afterEach, describe, expect, test } from "bun:test";
import { createHmac, randomBytes } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { AUTH, SETTINGS, USERS } from "@apex-hub/server-identity";
import { REALTIME } from "@apex-hub/server-realtime";
import type { Hub } from "./compose";
import { boot, cleanup, type World, world } from "./test-support";

afterEach(cleanup);

const ORIGIN = "https://hub.test";

interface Reply {
  readonly status: number;
  readonly body: { ok: boolean; data?: unknown; err?: { code: string; message?: string; detail?: unknown } };
  readonly cookie: string | null;
  readonly browser: string | null;
}

async function call(
  hub: Hub,
  method: string,
  path: string,
  options: { body?: unknown; cookie?: string; origin?: string | null; client?: string } = {},
): Promise<Reply> {
  const headers: Record<string, string> = { host: "hub.test", "content-type": "application/json" };
  if (options.origin !== null) {
    headers.origin = options.origin ?? ORIGIN;
  }
  if (options.cookie !== undefined) {
    headers.cookie = options.cookie;
  }
  const response = await hub.fetch(
    new Request(`${ORIGIN}${path}`, {
      method,
      headers,
      ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
    }),
    options.client,
  );
  const setCookie = response.headers.get("set-cookie");
  return {
    status: response.status,
    body: (await response.json()) as Reply["body"],
    cookie: setCookie === null ? null : (setCookie.split(";")[0] ?? null),
    browser: response.headers.getSetCookie().find((line) => line.startsWith("__Host-apex_d=")) ?? null,
  };
}

const firstRunCode = (w: World): string => {
  const line = w.log.entries.find((entry) => entry.message.startsWith("first run:"));
  const code = /([A-Z0-9]{4}-[A-Z0-9]{4})$/.exec(line?.message ?? "")?.[1];
  if (code === undefined) {
    throw new Error("no first-run code in the log");
  }
  return code;
};

async function everything(w: World, hub: Hub, answers: readonly unknown[]): Promise<string> {
  const parts = [Buffer.from(hub.db.serialize()).toString("latin1"), JSON.stringify(answers)];
  for (const entry of await readdir(w.dir, { withFileTypes: true, recursive: true })) {
    if (entry.isFile()) {
      parts.push((await readFile(join(entry.parentPath, entry.name))).toString("latin1"));
    }
  }
  return parts.join("\n");
}

describe("sign-in", () => {
  test("the first run needs the code from the log, creates one admin person with a personal space and signs them in", async () => {
    const w = await world();
    const hub = await boot(w);
    const answers: unknown[] = [];
    const state = await call(hub, "GET", "/api/auth/state");
    expect(state.body.data).toEqual({ user: null, firstRun: true });
    const code = firstRunCode(w);
    const password = "doğru-at-pil-zımba";

    const wrong = await call(hub, "POST", "/api/auth/first-run", {
      body: { code: "AAAA-AAAA", username: "kurucu", password },
    });
    expect([wrong.status, wrong.body.err?.code]).toEqual([403, "forbidden"]);
    const short = await call(hub, "POST", "/api/auth/first-run", {
      body: { code, username: "kurucu", password: "kısa" },
    });
    expect(short.body.err?.code).toBe("invalid");
    const foreign = await call(hub, "POST", "/api/auth/first-run", {
      body: { code, username: "kurucu", password },
      origin: "http://evil.test",
    });
    expect(foreign.status).toBe(403);

    const [first, second] = await Promise.all([
      call(hub, "POST", "/api/auth/first-run", {
        body: { code: code.toLowerCase(), username: "kurucu", displayName: "Kurucu", password },
      }),
      call(hub, "POST", "/api/auth/first-run", { body: { code, username: "ikinci", password } }),
    ]);
    answers.push(first.body, second.body);
    const winners = [first, second].filter((reply) => reply.status === 200);
    expect(winners).toHaveLength(1);
    expect([first, second].find((reply) => reply.status !== 200)?.body.err?.code).toBe("conflict");
    const cookie = winners[0]?.cookie ?? "";
    expect(cookie).toStartWith("__Host-apex_u=");
    expect(winners[0]?.browser).toStartWith("__Host-apex_d=");
    expect(hub.service(USERS).list()).toHaveLength(1);

    const signedIn = await call(hub, "GET", "/api/auth/state", { cookie });
    expect(signedIn.body.data).toMatchObject({ firstRun: false, user: { admin: true } });
    expect(hub.service(AUTH).firstRunCode()).toBeNull();
    const sessions = await call(hub, "POST", "/api/op/sessions.list", { cookie, body: { args: {} } });
    expect(sessions.status).toBe(200);
    const overview = await call(hub, "POST", "/api/op/admin.overview", { cookie, body: { args: {} } });
    expect(overview.status).toBe(200);
    const spaces = await call(hub, "POST", "/api/op/spaces.list", { cookie, body: { args: {} } });
    expect(spaces.body.data).toMatchObject([{ kind: "personal" }]);

    const text = await everything(w, hub, answers);
    expect(text).not.toContain(password);
    expect(text).not.toContain(cookie.split("=")[1] ?? "");
    const mentions = w.log.entries.filter((entry) => JSON.stringify(entry).includes(code));
    expect(mentions.map((entry) => entry.message.startsWith("first run:"))).toEqual([true]);
  });

  test("every refusal of the sign-in pages carries its own reason", async () => {
    const w = await world();
    const hub = await boot(w);
    const code = firstRunCode(w);
    const password = "doğru-at-pil-zımba";
    const reason = async (path: string, body: object, extra: { origin?: string; cookie?: string } = {}) =>
      (await call(hub, "POST", `/api/auth/${path}`, { body, ...extra })).body.err?.detail;
    const person = { code, username: "ayse", password };
    expect(await reason("first-run", { ...person, code: "AAAA-AAAA" })).toEqual({
      problem: "wrong_setup_code",
    });
    expect(await reason("first-run", { ...person, username: "Ayşe" })).toEqual({ problem: "bad_username" });
    expect(await reason("first-run", { ...person, username: "a".repeat(80) })).toEqual({
      problem: "bad_username",
    });
    expect(await reason("first-run", { ...person, password: "kısa" })).toEqual({
      problem: "password_short",
      params: { min: 8 },
    });
    expect((await call(hub, "POST", "/api/auth/first-run", { body: person })).status).toBe(200);
    expect(await reason("first-run", person)).toEqual({ problem: "already_set_up" });
    expect(await reason("link/info", { token: "short" })).toEqual({ problem: "link_unknown" });
    expect(await reason("link/use", { token: "x".repeat(43), password })).toEqual({
      problem: "link_unknown",
    });
    expect(await reason("password", { current: password, next: password })).toEqual({
      problem: "signed_out",
    });
    const wrong = { username: "ayse", password: "yanlış-parola" };
    expect(await reason("login", wrong)).toEqual({ problem: "wrong_sign_in" });
    const last: unknown[] = [];
    for (let tries = 0; tries < 12; tries++) {
      last.push(await reason("login", wrong));
    }
    expect(last.at(-1)).toEqual({ problem: "too_many_tries", params: { seconds: expect.any(Number) } });
  });

  test("a person sets a password through a one-time link, signs in and out, and is throttled", async () => {
    const w = await world();
    const hub = await boot(w);
    const ayse = hub.service(USERS).create({ username: "ayse", displayName: "Ayşe" });
    const link = hub.service(AUTH).issueLink(ayse.id, "setup");
    const answers: unknown[] = [];
    const info = await call(hub, "POST", "/api/auth/link/info", { body: { token: link } });
    expect(info.body.data).toEqual({
      username: "ayse",
      displayName: "Ayşe",
      purpose: "setup",
      language: "system",
    });
    hub.service(SETTINGS).change(ayse.id, { language: "tr" });
    const picked = await call(hub, "POST", "/api/auth/link/info", { body: { token: link } });
    expect(picked.body.data).toMatchObject({ username: "ayse", language: "tr" });
    const password = "uzun-bir-parola-42";
    const used = await call(hub, "POST", "/api/auth/link/use", { body: { token: link, password } });
    answers.push(used.body);
    expect(used.status).toBe(200);
    expect(used.cookie).toStartWith("__Host-apex_u=");
    const again = await call(hub, "POST", "/api/auth/link/use", { body: { token: link, password } });
    expect(again.body.err?.code).toBe("not_found");

    const cookie = used.cookie ?? "";
    const listed = await call(hub, "POST", "/api/op/sessions.list", { cookie, body: { args: {} } });
    expect(listed.status).toBe(200);
    const bare = await call(hub, "POST", "/api/op/sessions.list", {
      cookie,
      body: { args: {} },
      origin: null,
    });
    expect(bare.status).toBe(401);
    const asAdmin = await call(hub, "POST", "/api/op/admin.overview", { cookie, body: { args: {} } });
    expect(asAdmin.status).toBe(403);
    const state = await call(hub, "GET", "/api/auth/state", { cookie });
    expect(state.body.data).toEqual({
      user: {
        id: ayse.id,
        username: "ayse",
        displayName: "Ayşe",
        locale: "en",
        admin: false,
        settings: {
          chatWidth: "normal",
          sendKey: "ctrlEnter",
          theme: "system",
          language: "tr",
          fileMode: "folder",
          ideas: "on",
        },
      },
      firstRun: true,
    });

    for (let index = 0; index < 5; index++) {
      const bad = await call(hub, "POST", "/api/auth/login", {
        body: { username: "ayse", password: "yanlış-parola-1" },
      });
      expect(bad.body.err?.code).toBe("unauthorized");
    }
    const blocked = await call(hub, "POST", "/api/auth/login", { body: { username: "ayse", password } });
    expect([blocked.status, blocked.body.err?.code]).toEqual([429, "throttled"]);
    const nobody = await call(hub, "POST", "/api/auth/login", { body: { username: "kimse", password } });
    expect(nobody.body.err?.code).toBe("unauthorized");

    const out = await call(hub, "POST", "/api/auth/logout", { cookie });
    expect(out.cookie).toBe("__Host-apex_u=");
    expect((await call(hub, "POST", "/api/op/sessions.list", { cookie, body: { args: {} } })).status).toBe(
      401,
    );
    const text = await everything(w, hub, answers);
    expect(text).not.toContain(password);
    expect(text).not.toContain(link);
  });

  test("changing the password keeps this sign-in, ends the others and closes their sockets", async () => {
    const w = await world();
    const hub = await boot(w);
    const ayse = hub.service(USERS).create({ username: "ayse" });
    const used = await call(hub, "POST", "/api/auth/link/use", {
      body: { token: hub.service(AUTH).issueLink(ayse.id, "setup"), password: "ilk-parola-uzun" },
    });
    const here = used.cookie ?? "";
    const there =
      (
        await call(hub, "POST", "/api/auth/login", {
          body: { username: "ayse", password: "ilk-parola-uzun" },
        })
      ).cookie ?? "";
    const closed: string[] = [];
    hub.service(REALTIME).open({
      data: { principal: { realm: "user", id: ayse.id }, socketId: 99 },
      send: () => 0,
      getBufferedAmount: () => 0,
      close: (code) => closed.push(String(code)),
    });
    const wrong = await call(hub, "POST", "/api/auth/password", {
      cookie: here,
      body: { current: "yanlış-parola-9", next: "ikinci-parola-uzun" },
    });
    expect(wrong.body.err?.code).toBe("unauthorized");
    const changed = await call(hub, "POST", "/api/auth/password", {
      cookie: here,
      body: { current: "ilk-parola-uzun", next: "ikinci-parola-uzun" },
    });
    expect(changed.status).toBe(200);
    expect((await call(hub, "GET", "/api/auth/state", { cookie: here })).body.data).toMatchObject({
      user: { id: ayse.id },
    });
    expect((await call(hub, "GET", "/api/auth/state", { cookie: there })).body.data).toMatchObject({
      user: null,
    });
    expect(closed).toEqual(["4001"]);
    const reset = hub.service(AUTH).issueLink(ayse.id, "reset");
    await call(hub, "POST", "/api/auth/link/use", { body: { token: reset, password: "üçüncü-parola-uzun" } });
    expect((await call(hub, "GET", "/api/auth/state", { cookie: here })).body.data).toMatchObject({
      user: null,
    });
  });

  test("strangers' wrong tries stop only their own address, and never a signed-in password change", async () => {
    const w = await world();
    const hub = await boot(w);
    const ayse = hub.service(USERS).create({ username: "ayse" });
    const password = "ayşenin-parolası";
    const used = await call(hub, "POST", "/api/auth/link/use", {
      body: { token: hub.service(AUTH).issueLink(ayse.id, "setup"), password },
    });
    const tries = await Promise.all(
      Array.from({ length: 12 }, () =>
        call(hub, "POST", "/api/auth/login", {
          body: { username: "ayse", password: "yanlış-parola-1" },
          client: "203.0.113.5",
        }),
      ),
    );
    expect(tries.map((reply) => reply.status).sort()).toEqual([
      ...Array.from({ length: 5 }, () => 401),
      ...Array.from({ length: 7 }, () => 429),
    ]);
    const own = await call(hub, "POST", "/api/auth/login", {
      body: { username: "ayse", password },
      client: "198.51.100.7",
    });
    expect(own.status).toBe(200);
    const changed = await call(hub, "POST", "/api/auth/password", {
      cookie: used.cookie ?? "",
      body: { current: password, next: "ikinci-parola-uzun" },
      client: "203.0.113.5",
    });
    expect(changed.status).toBe(200);
    const large = await call(hub, "POST", "/api/auth/login", {
      body: { username: "ayse", password: "x".repeat(20_000) },
    });
    expect([large.status, large.body.err?.message]).toEqual([400, "the request is too large"]);
  });

  test("one address cannot go on by trying a new name each time, and a proxy's shared address is not counted so", async () => {
    const w = await world();
    const hub = await boot(w);
    const attempt = async (index: number, client: string): Promise<number> =>
      (
        await call(hub, "POST", "/api/auth/login", {
          body: { username: `kimse-${index}`, password: "yanlış-parola-1" },
          client,
        })
      ).status;
    const statuses = async (client: string): Promise<number[]> => {
      const seen: number[] = [];
      for (let start = 0; start < 32; start += 8) {
        seen.push(...(await Promise.all(Array.from({ length: 8 }, (_, i) => attempt(start + i, client)))));
      }
      return seen;
    };
    const direct = await statuses("203.0.113.5");
    expect(direct.filter((status) => status === 401)).toHaveLength(30);
    expect(direct.slice(30)).toEqual([429, 429]);
    expect((await statuses("proxy:172.17.0.1")).every((status) => status === 401)).toBe(true);
  }, 20_000);

  test("many addresses together hold up a name only for browsers that never signed in with it", async () => {
    const w = await world();
    const hub = await boot(w);
    const users = hub.service(USERS);
    const auth = hub.service(AUTH);
    const password = "ayşenin-parolası";
    const join = async (username: string) =>
      call(hub, "POST", "/api/auth/link/use", {
        body: { token: auth.issueLink(users.create({ username }).id, "setup"), password },
      });
    const login = (client: string, cookie?: string, given = password) =>
      call(hub, "POST", "/api/auth/login", {
        body: { username: "ayse", password: given },
        client,
        ...(cookie === undefined ? {} : { cookie }),
      });
    const used = await join("ayse");
    const setCookie = used.browser ?? "";
    expect(setCookie).toMatch(
      /^__Host-apex_d=[\w-]{65}; Path=\/; Secure; HttpOnly; SameSite=Lax; Max-Age=15552000$/,
    );
    const known = setCookie.split(";")[0] ?? "";
    const foreign = (await join("mert")).browser?.split(";")[0] ?? "";
    const out = await call(hub, "POST", "/api/auth/logout", { cookie: `${used.cookie}; ${known}` });
    expect([out.cookie, out.browser]).toEqual(["__Host-apex_u=", null]);

    const wrong = await Promise.all(
      Array.from({ length: 60 }, (_, index) => login(`203.0.113.${index}`, undefined, "yanlış-parola-1")),
    );
    expect(wrong.map((reply) => reply.status).sort()).toEqual([
      ...Array.from({ length: 50 }, () => 401),
      ...Array.from({ length: 10 }, () => 429),
    ]);
    const changed = `${known.slice(0, -4)}${known.endsWith("AAAA") ? "BBBB" : "AAAA"}`;
    const other = `__Host-apex_d=B${known.slice("__Host-apex_d=".length + 1)}x`;
    for (const cookie of [undefined, foreign, changed, other, "__Host-apex_d=", "__Host-apex_d=short"]) {
      expect([cookie, (await login("198.51.100.7", cookie)).status]).toEqual([cookie, 429]);
    }
    const inside = await login("198.51.100.7", known);
    expect(inside.status).toBe(200);
    expect(inside.browser).not.toBe(setCookie);
    expect((await login("198.51.100.8", known)).status).toBe(200);

    const next = await call(hub, "POST", "/api/auth/password", {
      cookie: inside.cookie ?? "",
      body: { current: password, next: "ikinci-parola-uzun" },
    });
    expect([next.status, next.cookie?.startsWith("__Host-apex_d=")]).toEqual([200, true]);
    expect((await login("198.51.100.9", known, "ikinci-parola-uzun")).status).toBe(429);
    const renewed = next.browser?.split(";")[0] ?? "";
    expect((await login("198.51.100.9", renewed, "ikinci-parola-uzun")).status).toBe(200);
  }, 30_000);

  test("a known browser that guesses is slowed by its own count, then by its address, and its luck clears nobody else's", async () => {
    const w = await world();
    const clock = { at: 1_800_000_000_000 };
    const hub = await boot(w, {}, { now: () => clock.at });
    const ayse = hub.service(USERS).create({ username: "ayse" });
    const auth = hub.service(AUTH);
    const password = "ayşenin-parolası";
    const browsers = [(await auth.useLink(auth.issueLink(ayse.id, "setup"), password, null)).browser];
    while (browsers.length < 8) {
      browsers.push((await auth.signIn("ayse", password, null)).browser);
    }
    const statuses = async (browser: string | undefined, client: string, times: number, given: string) =>
      (
        await Promise.all(
          Array.from({ length: times }, () =>
            call(hub, "POST", "/api/auth/login", {
              body: { username: "ayse", password: given },
              cookie: `__Host-apex_d=${browser}`,
              client,
            }),
          ),
        )
      )
        .map((reply) => reply.status)
        .sort();
    const five = Array.from({ length: 5 }, () => 401);
    expect(await statuses(browsers[0], "203.0.113.5", 7, "yanlış-parola-1")).toEqual([...five, 429, 429]);
    expect(await statuses(browsers[0], "198.51.100.7", 1, password)).toEqual([429]);
    expect(await statuses(browsers[1], "203.0.113.5", 1, password)).toEqual([200]);
    clock.at += 31_000;
    expect(await statuses(browsers[0], "198.51.100.7", 1, password)).toEqual([200]);
    clock.at += 60 * 60_000;
    for (const browser of browsers.slice(2)) {
      expect(await statuses(browser, "203.0.113.5", 5, "yanlış-parola-1")).toEqual(five);
    }
    expect(await statuses(browsers[1], "203.0.113.5", 1, password)).toEqual([429]);
    expect(await statuses(browsers[1], "198.51.100.7", 1, password)).toEqual([200]);
  }, 30_000);

  test("a browser cookie does not tell whether a name exists", async () => {
    const w = await world();
    const hub = await boot(w);
    const auth = hub.service(AUTH);
    const users = hub.service(USERS);
    const [ayse, mert] = [users.create({ username: "ayse" }), users.create({ username: "mert" })];
    const password = "uzun-bir-parola-1";
    await auth.useLink(auth.issueLink(ayse.id, "setup"), password, null);
    const { browser } = await auth.useLink(auth.issueLink(mert.id, "setup"), password, null);
    const yeni = users.create({ username: "yeni" });
    const answers = async (
      username: string,
      client: string,
      cookie: () => string = () => browser,
    ): Promise<unknown[]> => {
      const seen: unknown[] = [];
      for (let index = 0; index < 7; index += 1) {
        const reply = await call(hub, "POST", "/api/auth/login", {
          body: { username, password: "yanlış-parola-1" },
          cookie: `__Host-apex_d=${cookie()}`,
          client,
        });
        seen.push([reply.status, reply.body, reply.cookie, reply.browser]);
      }
      return seen;
    };
    const nobody = await answers("kimse", "203.0.113.1");
    expect(nobody.map((entry) => JSON.stringify(entry).slice(0, 4))).toEqual([
      ...Array.from({ length: 5 }, () => "[401"),
      "[429",
      "[429",
    ]);
    expect(await answers("ayse", "203.0.113.2")).toEqual(nobody);
    expect(await answers("yeni", "203.0.113.3")).toEqual(nobody);
    const madeUp = (userId: string) => (): string => {
      const id = randomBytes(16).toString("base64url");
      return `${id}${createHmac("sha256", `known-browser:${userId}:`).update(id).digest("base64url")}`;
    };
    expect(await answers("hiçkimse", "203.0.113.4", madeUp(""))).toEqual(nobody);
    expect(await answers("yeni", "203.0.113.5", madeUp(yeni.id))).toEqual(nobody);
  }, 20_000);

  test("a sign-in or password change in flight does not survive a password reset", async () => {
    const w = await world();
    const hub = await boot(w);
    const users = hub.service(USERS);
    const auth = hub.service(AUTH);
    const ayse = users.create({ username: "ayse" });
    const password = "ayşenin-parolası";
    const first = await auth.useLink(auth.issueLink(ayse.id, "setup"), password, null);
    const signIn = auth.signIn("ayse", password, null);
    const change = auth.changePassword(ayse.id, password, "ikinci-parola-uzun", first.token);
    users.clearPassword(ayse.id);
    auth.revokeAll(ayse.id);
    const link = auth.issueLink(ayse.id, "reset");
    const settled = await Promise.allSettled([signIn, change]);
    expect(settled.map((result) => result.status)).toEqual(["rejected", "rejected"]);
    expect(users.hasPassword(ayse.id)).toBe(false);
    expect(hub.db.query("SELECT count(*) AS n FROM login_sessions").get()).toEqual({ n: 0 });
    await auth.useLink(link, "üçüncü-parola-uzun", null);
    expect((await auth.signIn("ayse", "üçüncü-parola-uzun", null)).principal.id).toBe(ayse.id);
  });

  test("a used or an old link costs no password check, and a known browser does not wait behind strangers", async () => {
    const w = await world();
    const clock = { at: 1_800_000_000_000 };
    const hub = await boot(w, {}, { now: () => clock.at });
    const auth = hub.service(AUTH);
    const ayse = hub.service(USERS).create({ username: "ayse" });
    const password = "ayşenin-parolası";
    const used = auth.issueLink(ayse.id, "setup");
    const { browser } = await auth.useLink(used, password, null);
    const old = auth.issueLink(ayse.id, "reset");
    clock.at += 4 * 24 * 60 * 60_000;
    const hashing = performance.now();
    await expect(auth.signIn("ayse", "yanlış-parola-1", null, "192.0.2.9")).rejects.toThrow();
    const oneHash = performance.now() - hashing;
    const started = performance.now();
    for (let at = 0; at < 100; at++) {
      await expect(auth.useLink(at % 2 === 0 ? used : old, password, null)).rejects.toMatchObject({
        detail: { problem: "link_used" },
      });
    }
    expect(performance.now() - started).toBeLessThan(oneHash * 30);
    const strangers = Array.from({ length: 240 }, (_, at) =>
      auth.signIn(`nobody${at}`, password, null, `203.0.113.${Math.floor(at / 8)}`).then(
        () => "in",
        (error: { readonly detail?: { readonly problem?: string } }) => error.detail?.problem,
      ),
    );
    expect((await auth.signIn("ayse", password, null, "198.51.100.7", browser)).principal.id).toBe(ayse.id);
    const answers = await Promise.all(strangers);
    expect(answers.filter((answer) => answer === "sign_ins_busy").length).toBeGreaterThan(30);
  }, 60_000);

  test("a request that is still on its way when the person is signed out everywhere does nothing", async () => {
    const w = await world();
    const hub = await boot(w);
    const auth = hub.service(AUTH);
    const ayse = hub.service(USERS).create({ username: "ayse" });
    const { token } = await auth.useLink(auth.issueLink(ayse.id, "setup"), "uzun-bir-parola-1", null);
    const slow = (until: Promise<void>): Promise<Response> =>
      hub.fetch(
        new Request("https://hub.test/api/op/spaces.createTeam", {
          method: "POST",
          headers: {
            host: "hub.test",
            origin: "https://hub.test",
            "content-type": "application/json",
            cookie: `__Host-apex_u=${token}`,
          },
          body: new ReadableStream<Uint8Array>({
            async start(controller) {
              const text = JSON.stringify({ args: { name: "Late" }, opId: crypto.randomUUID() });
              controller.enqueue(Buffer.from(text.slice(0, 5)));
              await until;
              controller.enqueue(Buffer.from(text.slice(5)));
              controller.close();
            },
          }),
        }),
      );
    expect((await slow(Promise.resolve())).status).toBe(200);
    const answer = slow(
      Bun.sleep(30).then(() => {
        auth.revokeAll(ayse.id);
      }),
    );
    expect((await answer).status).toBe(401);
    expect(hub.db.query("SELECT count(*) AS n FROM spaces WHERE name = 'Late'").get()).toEqual({ n: 1 });
  });

  test("locking a person out takes their password, admin rights and unused links, and nobody else's", async () => {
    const w = await world();
    const hub = await boot(w);
    const users = hub.service(USERS);
    const auth = hub.service(AUTH);
    const password = "uzun-bir-parola-1";
    const [ayse, mert] = [users.create({ username: "ayse" }), users.create({ username: "mert" })];
    for (const { id } of [ayse, mert]) {
      await auth.useLink(auth.issueLink(id, "setup"), password, null);
      users.setAdmin(id, true);
    }
    const [mine, other] = [auth.issueLink(ayse.id, "reset"), auth.issueLink(mert.id, "reset")];
    users.lockOut(ayse.id);
    auth.dropLinks(ayse.id);
    expect([users.hasPassword(ayse.id), users.get(ayse.id)?.admin]).toEqual([false, false]);
    expect([users.hasPassword(mert.id), users.get(mert.id)?.admin]).toEqual([true, true]);
    expect([auth.linkInfo(mine), auth.linkInfo(other)?.username]).toEqual([null, "mert"]);
    await expect(auth.signIn("ayse", password, null)).rejects.toMatchObject({ code: "unauthorized" });
    await expect(auth.useLink(mine, password, null)).rejects.toMatchObject({ code: "not_found" });
  });

  test("signing out closes the person's sockets, and a demoted admin loses admin ops at once", async () => {
    const w = await world();
    const hub = await boot(w);
    const code = firstRunCode(w);
    const admin = await call(hub, "POST", "/api/auth/first-run", {
      body: { code, username: "kurucu", password: "kurucu-parolası-1" },
    });
    const ayse = hub.service(USERS).create({ username: "ayse" });
    const used = await call(hub, "POST", "/api/auth/link/use", {
      body: { token: hub.service(AUTH).issueLink(ayse.id, "setup"), password: "ayşenin-parolası" },
    });
    const adminCookie = admin.cookie ?? "";
    const promote = await call(hub, "POST", "/api/op/admin.people.setAdmin", {
      cookie: adminCookie,
      body: { args: { userId: ayse.id, admin: true }, opId: "op-promote" },
    });
    expect(promote.status).toBe(200);
    const asAyse = () =>
      call(hub, "POST", "/api/op/admin.overview", { cookie: used.cookie ?? "", body: { args: {} } });
    expect((await asAyse()).status).toBe(200);
    await call(hub, "POST", "/api/op/admin.people.setAdmin", {
      cookie: adminCookie,
      body: { args: { userId: ayse.id, admin: false }, opId: "op-demote" },
    });
    expect((await asAyse()).status).toBe(403);
    const closed: string[] = [];
    hub.service(REALTIME).open({
      data: { principal: { realm: "user", id: ayse.id }, socketId: 7 },
      send: () => 0,
      getBufferedAmount: () => 0,
      close: (closeCode) => closed.push(String(closeCode)),
    });
    await call(hub, "POST", "/api/auth/logout", { cookie: used.cookie ?? "" });
    expect(closed).toEqual(["4001"]);
  });
});
