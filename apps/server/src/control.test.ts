import { afterEach, describe, expect, test } from "bun:test";
import { appendFile, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AUTH, USERS } from "@apex-hub/server-identity";
import { memoryLogger } from "@apex-hub/server-kernel";
import { linkTo, testPostgres } from "@apex-hub/server-store/testing";
import type { Hub } from "./compose";
import { askRecover, type ControlHandler, type ControlSocket, controlPath, openControl } from "./control";
import { recoverAdmin, startHub } from "./start";
import { boot, cleanup, data, op, people, world } from "./test-support";

const target = testPostgres();
const machineEnv = process.env.APEX_SSH_TEST_ENV;
const OLD = "eski-parola-uzun";
const folders: string[] = [];

afterEach(async () => {
  await cleanup();
  for (const folder of folders.splice(0)) {
    await rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

interface Answer {
  readonly status: number;
  readonly body: {
    ok: boolean;
    data?: { username: string; link: string };
    err?: { code: string; message?: string };
  };
}

async function control(hub: Hub, body: unknown, path = "/admin/recover", method = "POST"): Promise<Answer> {
  const response = await hub.control(
    new Request(`http://hub${path}`, {
      method,
      ...(method === "GET" ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }),
    }),
  );
  return { status: response.status, body: (await response.json()) as Answer["body"] };
}

async function admin(hub: Hub, username: string): Promise<string> {
  const { id } = hub.service(USERS).create({ username });
  await hub.service(AUTH).useLink(hub.service(AUTH).issueLink(id, "setup"), OLD, null);
  hub.service(USERS).setAdmin(id, true);
  return id;
}

describe("admin recover", () => {
  test("makes a one-time link for the only admin and changes nothing until it is used", async () => {
    const w = await world();
    const hub = await boot(w);
    const auth = hub.service(AUTH);
    const id = await admin(hub, "ayse");
    const { token } = await auth.signIn("ayse", OLD, null);
    const first = await control(hub, {});
    expect(first.body.data?.username).toBe("ayse");
    const { status, body } = await control(hub, { username: "ayse" });
    const link = body.data?.link ?? "";
    expect(status).toBe(200);
    expect(auth.linkInfo(first.body.data?.link ?? "")).toBeNull();
    expect(auth.linkInfo(link)).toMatchObject({ username: "ayse", purpose: "reset" });
    expect(auth.principal(token)?.id).toBe(id);
    expect((await auth.signIn("ayse", OLD, null)).principal.id).toBe(id);

    await auth.useLink(link, "yeni-parola-uzun", null);
    expect(auth.principal(token)).toBeNull();
    await expect(auth.signIn("ayse", OLD, null)).rejects.toMatchObject({ code: "unauthorized" });
    await expect(auth.useLink(link, "başka-parola-uzun", null)).rejects.toMatchObject({ code: "not_found" });
    expect((await auth.signIn("ayse", "yeni-parola-uzun", null)).principal.id).toBe(id);

    const log = await data<object[]>(hub, id, "admin.log.list", {});
    expect(log).toHaveLength(2);
    expect(log[0]).toMatchObject({
      adminId: "shell",
      action: "person.recover",
      targetId: id,
      detail: { username: "ayse" },
    });
    expect(JSON.stringify([log, w.log.entries])).not.toContain(link);
  });

  test("says why it makes no link: no admin yet, several admins, a wrong name or a person who is no admin", async () => {
    const hub = await boot(await world());
    const refused = async (body: unknown): Promise<string> => {
      const answer = await control(hub, body);
      expect(answer.body.ok).toBe(false);
      return answer.body.err?.message ?? "";
    };
    expect(await refused({})).toContain("the hub is not set up yet");
    expect(await refused({ username: "ayse" })).toContain("the hub is not set up yet");
    const { ayse, mert } = await people(hub);
    hub.service(USERS).setAdmin(ayse.id, true);
    expect(await refused({ username: "mert" })).toContain('"mert" is not an admin');
    expect(await refused({ username: "kimse" })).toBe('nobody here is called "kimse"');
    hub.service(USERS).setAdmin(mert.id, true);
    expect(await refused({})).toBe("the hub has several admins, so name one of them: ayse, mert");
    expect((await control(hub, { username: "mert" })).body.data?.username).toBe("mert");
    expect(await data<object[]>(hub, ayse.id, "admin.log.list", {})).toHaveLength(1);
  });

  test("answers one small request only, and the public server does not know it", async () => {
    const hub = await boot(await world());
    const id = await admin(hub, "ayse");
    const seen = [
      await control(hub, {}, "/admin/recover", "GET"),
      await control(hub, {}, "/admin/recover/x"),
      await control(hub, {}, "/api/op/admin.overview"),
      await control(hub, "x"),
      await control(hub, { username: "ayse", admin: true }),
      await control(hub, { username: "x".repeat(5000) }),
    ];
    expect(seen.map((answer) => answer.status)).toEqual([404, 404, 404, 400, 400, 413]);
    const outside = await hub.fetch(
      new Request("https://hub.test/admin/recover", {
        method: "POST",
        headers: { host: "hub.test", "x-test-user": id },
        body: "{}",
      }),
    );
    expect(outside.status).toBe(404);
    expect((await op(hub, id, "admin.recover", {})).status).toBe(404);
    expect(hub.db.query("SELECT count(*) AS n FROM setup_links WHERE used_at IS NULL").get()).toEqual({
      n: 0,
    });
  });
});

describe.skipIf(target === null)("admin recover on Postgres", () => {
  test("answers only when Postgres has the link", async () => {
    if (target === null) {
      throw new Error("no Postgres for the test");
    }
    const link = linkTo(target);
    try {
      const hub = await boot({ ...(await world()), postgres: link.settings });
      await admin(hub, "ayse");
      link.hold();
      let answered = false;
      const asking = control(hub, {}).then((answer) => {
        answered = true;
        return answer;
      });
      await Bun.sleep(300);
      expect(answered).toBe(false);
      link.release();
      expect((await asking).body.ok).toBe(true);
    } finally {
      link.release();
      await cleanup();
      link.close();
    }
  }, 30_000);
});

test.skipIf(process.platform !== "win32")(
  "on Windows the hub runs without it and the command says so",
  async () => {
    const log = memoryLogger();
    expect(await openControl(tmpdir(), async () => new Response(), log)).toBeNull();
    expect(log.entries).toEqual([]);
    expect(await askRecover(tmpdir(), undefined)).toMatchObject({ ok: false, reason: "unsupported" });
  },
);

describe.skipIf(process.platform === "win32")("the control socket", () => {
  const folder = async (): Promise<string> => {
    const made = await mkdtemp(join(tmpdir(), "apex-control-"));
    folders.push(made);
    return made;
  };
  const named =
    (username: string): ControlHandler =>
    async () =>
      Response.json({ ok: true, data: { username, link: "x" } });
  const open = async (dir: string, username: string): Promise<ControlSocket> => {
    const socket = await openControl(dir, named(username), memoryLogger());
    if (socket === null) {
      throw new Error("the socket did not open");
    }
    return socket;
  };

  test("a running hub answers the command over a private file that goes away with it", async () => {
    if (machineEnv !== undefined) {
      const { marker }: { marker: string } = JSON.parse(await readFile(machineEnv, "utf8"));
      await appendFile(marker, "server-control\n");
    }
    const dir = await folder();
    const log = memoryLogger();
    const env = {
      APEX_HUB_DATA: dir,
      APEX_HUB_HOST: "127.0.0.1",
      APEX_HUB_PORT: "0",
      APEX_HUB_CLAUDE_UPDATES: "0",
    };
    expect(await recoverAdmin(env, undefined)).toMatchObject({ ok: false, reason: "no-hub" });
    const hub = await startHub(env, log);
    try {
      expect((await stat(controlPath(dir))).mode & 0o777).toBe(0o600);
      expect(await recoverAdmin(env, undefined)).toMatchObject({
        ok: false,
        reason: "refused",
        message: expect.stringContaining("not set up yet"),
      });
      const { origin } = new URL(hub.url);
      const post = (path: string, body: object) =>
        fetch(`${origin}/api/auth/${path}`, {
          method: "POST",
          headers: { "content-type": "application/json", origin },
          body: JSON.stringify(body),
        });
      const said = log.entries.find((entry) => entry.message.startsWith("first run:"))?.message ?? "";
      await post("first-run", { code: said.slice(-9), username: "ayse", password: OLD });
      const made = await recoverAdmin(env, undefined);
      const link = made.ok ? made.link : "";
      expect(made).toMatchObject({ ok: true, username: "ayse" });
      expect((await post("link/use", { token: link, password: "yeni-parola-uzun" })).status).toBe(200);
      expect((await post("login", { username: "ayse", password: OLD })).status).toBe(401);
      expect(JSON.stringify(log.entries)).not.toContain(link);
    } finally {
      await hub.stop();
    }
    expect(await Bun.file(controlPath(dir)).exists()).toBe(false);
    expect(await recoverAdmin(env, undefined)).toMatchObject({ ok: false, reason: "no-hub" });
  });

  test("a file left over by a crash is replaced", async () => {
    const dir = await folder();
    const path = controlPath(dir);
    const crashed = Bun.spawn(
      [
        process.execPath,
        "-e",
        `Bun.serve({ unix: ${JSON.stringify(path)}, fetch: () => new Response() }); console.log("up")`,
      ],
      { stdout: "pipe" },
    );
    await crashed.stdout.getReader().read();
    crashed.kill("SIGKILL");
    await crashed.exited;
    expect((await stat(path)).isSocket()).toBe(true);
    expect(await askRecover(dir, undefined)).toMatchObject({ ok: false, reason: "no-hub" });
    const socket = await open(dir, "ayse");
    expect(await askRecover(dir, undefined)).toMatchObject({ ok: true, username: "ayse" });
    await socket.stop();
  });

  test("a second hub on the folder leaves the first one's socket alone and says so", async () => {
    const dir = await folder();
    const log = memoryLogger();
    const first = await open(dir, "ayse");
    expect(await openControl(dir, named("mert"), log)).toBeNull();
    expect(log.entries.map((entry) => entry.message)).toEqual([
      "another hub runs on this data folder, so admin recover reaches that one",
    ]);
    expect(await askRecover(dir, undefined)).toMatchObject({ ok: true, username: "ayse" });
    await first.stop();
  });

  test("a data folder with a long path works too", async () => {
    const dir = join(await folder(), "x".repeat(120));
    await mkdir(dir);
    const log = memoryLogger();
    const socket = await open(dir, "ayse");
    expect(await askRecover(dir, undefined)).toMatchObject({ ok: true, username: "ayse" });
    expect(await openControl(dir, named("mert"), log)).toBeNull();
    expect(log.entries.map((entry) => entry.message)).toEqual([
      "another hub runs on this data folder, so admin recover reaches that one",
    ]);
    await socket.stop();
  });

  test("a socket that cannot be opened is only a warning", async () => {
    const log = memoryLogger();
    const missing = join(await folder(), "missing");
    expect(await openControl(missing, named("ayse"), log)).toBeNull();
    expect(log.entries.map((entry) => [entry.level, entry.message])).toEqual([
      ["warn", "admin recover will not work: its socket could not be opened"],
    ]);
  });

  test("the command names a broken config.json as the hub would", async () => {
    const dir = await folder();
    await writeFile(join(dir, "config.json"), "{");
    expect(await recoverAdmin({ APEX_HUB_DATA: dir }, undefined)).toMatchObject({
      ok: false,
      reason: "refused",
      message: expect.stringContaining("is not valid JSON"),
    });
  });
});
