import { afterEach, describe, expect, test } from "bun:test";
import { SshError } from "@apex-hub/machine-ssh";
import { stubTransport } from "@apex-hub/machine-ssh/testing";
import type {
  FileMatches,
  FilePatch,
  McpList,
  McpSignIn,
  Repo,
  Rewind,
  SessionStateWire,
  TaskOutput,
  Workspace,
} from "@apex-hub/protocol";
import { FLEET } from "@apex-hub/server-fleet";
import { FAKE_MCP_SECRET } from "@apex-hub/server-runs/testing";
import { boot, cleanup, data, op, people, until, uuid, window, world } from "./test-support";

const LONG = 20_000;

afterEach(cleanup);

const start = async (cwd = "/home/dev/projects/shop") => {
  const w = await world();
  const hub = await boot(w);
  const { ayse, mert, ayseGrant } = await people(hub);
  const { id: sessionId } = await data<{ id: string }>(
    hub,
    ayse.id,
    "sessions.create",
    { grantId: ayseGrant.id, cwd },
    uuid(),
  );
  const ask = <T>(name: string, args: object = {}): Promise<T> =>
    data<T>(hub, ayse.id, `sessions.${name}`, { sessionId, ...args }, uuid());
  const refused = async (name: string, args: object = {}, userId = ayse.id): Promise<string | undefined> => {
    const { body } = await op(hub, userId, `sessions.${name}`, { sessionId, ...args }, uuid());
    return body.ok ? "accepted" : (body.err?.detail?.problem ?? body.err?.code);
  };
  const state = async (): Promise<SessionStateWire> => (await ask<{ state: SessionStateWire }>("get")).state;
  const items = async () => (await window(hub, ayse.id, sessionId, 500)).items;
  const say = async (text: string): Promise<string> => {
    const messageId = uuid();
    const ended = async () => (await items()).filter(({ kind }) => kind === "result").length;
    const before = await ended();
    await data(hub, ayse.id, "sessions.send", { sessionId, text }, messageId);
    await until(async () => (await ended()) > before, `the end of ${text}`);
    return messageId;
  };
  return { w, hub, other: mert.id, sessionId, ask, refused, state, items, say };
};

const named = ({ servers }: McpList) => servers.map(({ name, state }) => `${name}: ${state}`);

describe("what the hub asks a running claude", () => {
  test(
    "servers are shown with their trouble, connected again, signed in to and switched off, and no secret comes along",
    async () => {
      const { w, ask, refused, state, items, say, other } = await start();
      expect(await refused("mcp")).toBe("claude_at_rest");
      await say("say hello");
      expect(await ask<McpList>("mcp")).toEqual({ servers: [] });
      await say("mcp");
      expect((await state()).mcp).toEqual([
        { name: "broken", state: "failed" },
        { name: "tracker", state: "needs-auth" },
      ]);
      const list = await ask<McpList>("mcp");
      expect(named(list)).toEqual(["broken: failed", "tracker: needs-auth", "docs: connected"]);
      expect(list.servers[0]?.error).toContain("no-such-command");
      expect(list.servers[2]?.tools).toBe(4);
      expect(named(await ask<McpList>("mcpReconnect", { server: "broken" }))[0]).toBe("broken: failed");
      const { url, paste } = await ask<McpSignIn>("mcpSignIn", { server: "tracker" });
      expect(paste).toBe(true);
      expect(await refused("mcpSignIn", { server: "docs" })).toBe("claude_said_no");
      const page = new URL(url);
      const back = `${page.searchParams.get("redirect_uri")}?code=one-time-code&state=${page.searchParams.get("state")}`;
      for (const address of ["https://evil.example.com/?code=a&state=b", "localhost:41999", page.href]) {
        expect(await refused("mcpSignInDone", { server: "tracker", address })).toBe("mcp_bad_address");
      }
      expect(
        named(await ask<McpList>("mcpSignInDone", { server: "tracker", address: ` ${back}\n` })),
      ).toEqual(["broken: failed", "docs: connected", "tracker: connected"]);
      expect((await state()).mcp).toEqual([{ name: "broken", state: "failed" }]);
      expect(named(await ask<McpList>("mcpToggle", { server: "broken", on: false }))).toContain(
        "broken: disabled",
      );
      expect((await state()).mcp).toEqual([]);
      expect(await refused("mcpReconnect", { server: "docs" }, other)).toBe("session_gone");
      const everything = JSON.stringify([list, await items(), w.log.entries]);
      for (const secret of [
        FAKE_MCP_SECRET,
        "one-time-code",
        page.searchParams.get("state") ?? "?",
        "mcp_status",
      ]) {
        expect(everything.includes(secret)).toBe(false);
      }
    },
    LONG,
  );

  test(
    "files come from claude while it runs, and from the machine itself before its first message",
    async () => {
      const { hub, ask, refused, say, other } = await start("/srv/shop");
      const commands: string[] = [];
      let listed = ["/apex-entries", "dcart", "fcard.ts", "fmain.ts", "/end", ""];
      hub.service(FLEET).setConnector(() =>
        stubTransport({
          exec: async (command) => {
            commands.push(command);
            return { code: 0, signal: null, lost: false, stdout: listed.join("\0"), stderr: "" };
          },
        }),
      );
      expect(await ask<FileMatches>("files", { query: "src/car" })).toEqual({
        paths: ["src/cart/", "src/card.ts"],
      });
      expect(commands).toHaveLength(1);
      expect(commands[0]?.endsWith(" apex '/srv/shop' 'src/'")).toBe(true);
      const unclean = ["dcart", "fcard\u202egnp.exe", "fcart\u001b[31mred", "fcars\nd.ts", "fcarts.ts"];
      listed = ["/apex-entries", ...unclean, "/end", ""];
      expect(await ask<FileMatches>("files", { query: "src/car" })).toEqual({
        paths: ["src/cart/", "src/carts.ts"],
      });
      commands.pop();
      expect(await ask<FileMatches>("files", { query: "../../etc/" })).toEqual({ paths: [] });
      expect(await ask<FileMatches>("files", { query: "a\nb" })).toEqual({ paths: [] });
      expect(commands).toHaveLength(1);
      await say("say hello");
      const { paths } = await ask<FileMatches>("files", { query: "money" });
      expect(paths).toContain("src/money.ts");
      expect(commands).toHaveLength(1);
      expect(await refused("files", { query: "" }, other)).toBe("session_gone");
    },
    LONG,
  );

  test(
    "changed files are read from the machine without claude, and only inside the session's folder",
    async () => {
      const { hub, ask, refused, other } = await start("/srv/it's a shop");
      const commands: string[] = [];
      let stdout = "";
      let below: string[] = [];
      let lost: "before" | "after" | "answer" | null = null;
      const waits: (number | undefined)[] = [];
      hub.service(FLEET).setConnector(() =>
        stubTransport({
          exec: async (command, options) => {
            if (command.includes("/apex-repos") && lost === null) {
              const found = ["", "/apex-repos", "ok", ...below, "/0", "/end", ""].join("\0");
              return { code: 0, signal: null, lost: false, stdout: found, stderr: "" };
            }
            commands.push(command);
            waits.push(options?.timeoutMs);
            if (lost !== "before") {
              options?.onStart?.();
            }
            if (lost === "answer") {
              return { code: null, signal: null, lost: true, stdout: "", stderr: "" };
            }
            if (lost !== null) {
              throw new SshError("timeout", "it took too long");
            }
            return { code: 0, signal: null, lost: false, stdout, stderr: "" };
          },
        }),
      );
      stdout = [
        "",
        "/apex-worktree",
        "ok",
        "",
        "main",
        "? notes.txt",
        "/0/0",
        "/0/0",
        "./notes.txt",
        "2\n",
        "/end",
        "",
      ].join("\0");
      const notes: Omit<Repo, "name"> = {
        branch: "main",
        files: [{ path: "notes.txt", from: null, state: "untracked", part: "work", added: 2, removed: 0 }],
        more: 0,
        inner: [],
        problem: null,
      };
      expect(await ask<Workspace>("worktree")).toEqual({
        folder: "it's a shop",
        repos: [{ name: "", ...notes }],
        more: 0,
      });
      below = ["api"];
      expect((await ask<Workspace>("worktree")).repos).toEqual([
        { name: "", ...notes },
        { name: "api", ...notes },
      ]);
      below = [];
      expect(commands.splice(0).map((command) => command.slice(command.lastIndexOf(" apex ")))).toEqual([
        ` apex '/srv/it'\\''s a shop'`,
        ` apex '/srv/it'\\''s a shop'`,
        ` apex '/srv/it'\\''s a shop/api'`,
      ]);
      stdout = "/apex-patch\0@@ -0,0 +1 @@\n+hello\n\u00000\0/end\0";
      const patch = await ask<FilePatch>("patch", { path: "notes.txt", from: null });
      expect([patch.path, patch.patch, patch.cut, patch.binary]).toEqual([
        "notes.txt",
        "@@ -0,0 +1 @@\n+hello\n",
        false,
        false,
      ]);
      expect(commands[0]?.endsWith(" 'notes.txt' '' ''")).toBe(true);
      expect(await refused("patch", { repo: "../api", path: "notes.txt" })).toBe("path_bad");
      for (const path of ["../secret", "/etc/passwd", "a/../../b", "a\nb"]) {
        expect(await refused("patch", { path })).toBe("path_bad");
        expect(await refused("patch", { path: "notes.txt", from: path })).toBe("path_bad");
      }
      expect(commands).toHaveLength(1);
      const hash = "0123456789abcdef0123456789abcdef01234567";
      await ask<FilePatch>("patch", { path: "notes.txt", from: null, commit: hash });
      expect(commands.pop()?.endsWith(` 'notes.txt' '' '' '${hash}'`)).toBe(true);
      stdout = "\0/apex-listing\0ok\0/in\0\0ok\0d:src\0f:a.ts\0/more\0\u0030\0./a.ts\0/end\0";
      expect(await ask<unknown>("listing", { folders: ["", "src/cart"] })).toEqual({
        folders: [
          {
            folder: "",
            state: "ok",
            more: 0,
            entries: [
              { name: "src", kind: "folder", link: false, ignored: false },
              { name: "a.ts", kind: "file", link: false, ignored: true },
            ],
          },
        ],
      });
      expect(commands.pop()?.endsWith(" apex '/srv/it'\\''s a shop' '' 'src/cart'")).toBe(true);
      stdout = `\0/apex-log\0main\x001\t0\0${hash}\0\0dev\x001767000000\0\0First\0\0/0\0/end\0`;
      expect(await ask<unknown>("commits", { repo: "api", skip: 50 })).toMatchObject({
        branch: "main",
        ahead: 1,
        commits: [{ hash, subject: "First" }],
      });
      expect(commands.pop()?.endsWith("s a shop/api' '50'")).toBe(true);
      stdout = "\0/apex-commit\0First\0/--raw\0\0/--numstat\0\0/end\0";
      expect(await ask<unknown>("commit", { commit: hash })).toEqual({
        message: "First",
        files: [],
        more: 0,
      });
      expect(commands.pop()?.endsWith(` '' '' '' '${hash}'`)).toBe(true);
      for (const folder of ["..", "/etc", "a/../..", "a\nb"]) {
        expect(await refused("listing", { folders: [folder] })).toBe("path_bad");
      }
      expect(await refused("commits", { repo: "../api" })).toBe("path_bad");
      expect(await refused("commit", { repo: "../api", commit: hash })).toBe("path_bad");
      for (const commit of ["HEAD", "--all", `${hash}^`]) {
        expect(await refused("commit", { commit })).toBe("commit_gone");
        expect(await refused("patch", { path: "a", commit })).toBe("commit_gone");
      }
      stdout = "\0/apex-listing\0missing\0/end\0";
      expect(await refused("listing", { folders: [""] })).toBe("folder_gone");
      stdout = "odd";
      expect(await refused("listing", { folders: [""] })).toBe("no_listing");
      stdout = "\0/apex-worktree\0gone\0/end\0";
      expect(await refused("commit", { commit: hash })).toBe("commit_gone");
      expect(await refused("listing", { folders: [""] }, other)).toBe("session_gone");
      commands.splice(1);
      const reasons = { missing: "folder_gone", owner: "git_owner", slow: "git_slow", odd: "no_worktree" };
      for (const [word, reason] of Object.entries(reasons)) {
        stdout = `\0/apex-worktree\0${word}\0/end\0`;
        expect([word, await refused("worktree"), await refused("patch", { path: "a" })]).toEqual([
          word,
          reason,
          reason,
        ]);
      }
      stdout = "something else";
      expect(await refused("worktree")).toBe("no_worktree");
      expect(await refused("worktree", {}, other)).toBe("session_gone");
      const both = async () => [await refused("worktree"), await refused("patch", { path: "a" })];
      lost = "answer";
      expect(await both()).toEqual(["machine_lost", "machine_lost"]);
      const [listing = 0, finding, reading] = waits.slice(-3);
      expect([listing > 59_000, finding, reading]).toEqual([true, 20_000, 45_000]);
      lost = "after";
      expect(await both()).toEqual(["git_slow", "git_slow"]);
      lost = "before";
      expect(await both()).toEqual(["machine_away", "machine_away"]);
    },
    LONG,
  );

  test(
    "the output of a command in the background is read while it runs and once after it",
    async () => {
      const { ask, refused, state, say } = await start();
      await say("bgrun 400");
      const [task] = (await state()).tasks;
      const taskId = task?.taskId ?? "";
      const output = await ask<TaskOutput>("taskOutput", { taskId });
      expect(output.cut).toBe(false);
      expect(await refused("taskOutput", { taskId: "b-unknown" })).toBe("claude_said_no");
      await ask("stopTask", { taskId });
      await until(async () => (await state()).tasks.length === 0, "the end of the task");
      expect((await ask<TaskOutput>("taskOutput", { taskId })).text).toContain("exited with code 0");
    },
    LONG,
  );

  test(
    "file changes since a message are shown first and then taken back, never in the middle of a turn",
    async () => {
      const { ask, refused, items, say, w, other } = await start();
      const plain = await say("say hello");
      const changing = await say("edit 5");
      const env = [...w.machine.specs.values()].at(-1)?.env;
      expect(env?.CLAUDE_CODE_ENABLE_SDK_FILE_CHECKPOINTING).toBe("1");
      const wanted = { files: ["src/cart/total.ts"], more: 0, added: 1, removed: 5 };
      const shown = await ask<Rewind>("rewindPreview", { messageId: changing });
      expect(shown).toMatchObject(wanted);
      expect(await ask<Rewind>("rewindPreview", { messageId: plain })).toMatchObject(wanted);
      expect(await refused("rewindPreview", { messageId: uuid() })).toBe("rewind_none");
      await say("edit 2");
      expect(await refused("rewind", { messageId: changing, mark: shown.mark })).toBe("rewind_changed");
      const later = await ask<Rewind>("rewindPreview", { messageId: changing });
      expect(later).toMatchObject({ files: wanted.files, added: 1, removed: 6 });
      const { mark } = later;
      expect(await refused("rewind", { messageId: changing, mark }, other)).toBe("session_gone");
      expect(await ask<Rewind>("rewind", { messageId: changing, mark })).toEqual(later);
      const last = (await items()).at(-1);
      expect([last?.kind, last?.subtype, last?.visible, JSON.parse(last?.payload ?? "{}")]).toEqual([
        "notice",
        "rewound",
        true,
        { messageId: changing, files: 1 },
      ]);
      expect(await refused("rewindPreview", { messageId: changing })).toBe("rewind_nothing");
      await ask("send", { text: "slow 200" });
      await until(
        async () => (await refused("rewindPreview", { messageId: changing })) === "rewind_busy",
        "the turn",
      );
      await ask("interrupt");
      await ask("stop");
      expect(await refused("rewindPreview", { messageId: changing })).toBe("claude_at_rest");
    },
    LONG,
  );
});
