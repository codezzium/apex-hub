import { describe, expect, test } from "bun:test";
import { sidePort } from "@apex-hub/web-chat/panels";
import type { RequestOptions } from "@apex-hub/web-sync";
import { claudeAsks } from "./claude-asks";

const REWIND = { files: [], more: 0, added: 0, removed: 0, mark: "one" };
const FILE = { id: "11111111-2222-4333-8444-555555555555", path: "/a", name: "a", size: 0 };
const TREE = { folder: "shop", repos: [], more: 0 };

describe("what the page asks about a running Claude", () => {
  test("a question is asked again after a dropped connection, an action never is", async () => {
    const asked: (readonly [string, RequestOptions | undefined])[] = [];
    const answers: Readonly<Record<string, unknown>> = {
      files: { paths: [] },
      taskOutput: { text: "", cut: false },
      mcp: { servers: [] },
      mcpReconnect: { servers: [] },
      mcpToggle: { servers: [] },
      mcpSignIn: { url: "https://sign-in.example.com/", paste: false },
      mcpSignInDone: { servers: [] },
      rewindPreview: REWIND,
      rewind: REWIND,
      worktree: TREE,
      patch: { path: "a", patch: "", cut: false, binary: false },
      listing: { folders: [{ folder: "", state: "ok", entries: [], more: 0 }] },
      commits: { branch: "main", ahead: null, behind: null, commits: [], more: false },
      commit: { message: "First", files: [], more: 0 },
      promptAbove: { prompt: { seq: 1, text: "a" } },
      "files.look": { ...FILE, kind: "empty", text: "", cut: false },
      "files.offer": FILE,
    };
    const asks = claudeAsks(
      {
        request: async (op, _args, options) => {
          const name = op.replace("sessions.", "");
          asked.push([name, options]);
          return answers[name];
        },
      },
      () => "op",
    );
    const servers = asks.mcp("s");
    const files = asks.rewind("s", "m");
    const tree = sidePort(asks.beside("s"));
    await asks.files("s", "");
    await asks.output("s", "t");
    await servers.list();
    await files.preview();
    await tree.list();
    await tree.patch({ repo: "api", path: "a", from: null, whole: true });
    expect((await tree.listing([""])).map(({ folder }) => folder)).toEqual([""]);
    expect((await tree.commits("api", 0)).branch).toBe("main");
    expect((await tree.commit("api", "a")).message).toBe("First");
    await tree.look("~/shop/a");
    await tree.offer("~/shop/a");
    expect(await asks.promptAbove("s", 9)).toEqual({ seq: 1, text: "a" });
    await asks.look("s", "a");
    await asks.offer("s", "a");
    const questions = asked.splice(0);
    expect(questions.map(([name]) => name)).toEqual([
      "files",
      "taskOutput",
      "mcp",
      "rewindPreview",
      "worktree",
      "patch",
      "listing",
      "commits",
      "commit",
      "files.look",
      "files.offer",
      "promptAbove",
      "files.look",
      "files.offer",
    ]);
    expect(questions.every(([, options]) => options?.resend === true && options.opId === undefined)).toBe(
      true,
    );
    await servers.reconnect("x");
    await servers.toggle("x", true);
    await servers.signIn("x");
    await servers.signInDone("x", "http://localhost:1/");
    await files.rewind("one");
    expect(asked).toHaveLength(5);
    expect(asked.every(([, options]) => options?.opId === "op" && options.resend !== true)).toBe(true);
  });

  test("a bare name goes with the place beside the file that was named with it", async () => {
    const asked: unknown[] = [];
    const asks = claudeAsks(
      {
        request: async (op, args) => {
          asked.push([op, args]);
          return { ...FILE, kind: "empty", text: "", cut: false };
        },
      },
      () => "op",
    );
    await asks.look("s", "b.mp4", "/out/b.mp4");
    await asks.offer("s", "b.mp4", "/out/b.mp4");
    const args = { sessionId: "s", path: "b.mp4", beside: "/out/b.mp4" };
    expect(asked).toEqual([
      ["files.look", args],
      ["files.offer", args],
    ]);
  });
});
