import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseRepos, REPO_LIMIT, REPOS_SCRIPT, repoName } from "./repos";

const shell = Bun.which("sh");
const linux = process.platform === "linux";
const home = mkdtempSync(join(tmpdir(), "apex-repos-"));

afterAll(() => rmSync(home, { recursive: true, force: true }));

const said = (...fields: string[]): string => ["motd", "/apex-repos", ...fields, "/end", ""].join("\0");

function folder(name: string, repos: readonly string[], plain: readonly string[] = []): string {
  const top = join(home, name);
  for (const repo of repos) {
    mkdirSync(join(top, repo, ".git"), { recursive: true });
  }
  for (const path of plain) {
    mkdirSync(join(top, path), { recursive: true });
  }
  mkdirSync(top, { recursive: true });
  return top;
}

const unix = (path: string): string =>
  path.replaceAll("\\", "/").replace(/^([A-Za-z]):\//, (_, drive: string) => `/${drive.toLowerCase()}/`);

async function found(path: string) {
  const child = Bun.spawn([shell ?? "sh", "-c", REPOS_SCRIPT, "apex", path], {
    env: { ...process.env, HOME: unix(home) },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  expect(stderr).toBe("");
  return parseRepos(stdout);
}

describe("the repositories right below a folder", () => {
  test("only whole answers count, and only names of one folder", () => {
    expect(parseRepos(said("ok", "web", "api10", "api9", "/2"))).toEqual({
      names: ["api9", "api10", "web"],
      more: 2,
    });
    expect(parseRepos(said("ok", "a/b", "..", "x\ny", "", "ok", "/0"))).toEqual({ names: ["ok"], more: 4 });
    expect(parseRepos(said("ok", "/0"))).toEqual({ names: [], more: 0 });
    for (const answer of ["", said("missing"), said("ok", "web"), "\0/apex-repos\0ok\0web\0/0\0"]) {
      expect(parseRepos(answer)).toBeNull();
    }
    expect(["shop", "-rf", "a b", "çığ", "", ".", "..", "a/b", "/a", "a\0b"].filter(repoName)).toEqual([
      "shop",
      "-rf",
      "a b",
      "çığ",
    ]);
  });

  test.skipIf(shell === null)("are found with any name, and nothing else is", async () => {
    const top = folder(
      "mixed",
      ["shop", "-rf", "a b [c]", "çığ", "node_modules", "group/deep"],
      ["plain", "$(touch x)"],
    );
    mkdirSync(join(top, "tree"));
    writeFileSync(join(top, "tree", ".git"), "gitdir: ../shop/.git/worktrees/tree\n");
    writeFileSync(join(top, "file"), "x");
    if (linux) {
      symlinkSync(join(top, "shop"), join(top, "link"));
      mkdirSync(join(top, "li\nne", ".git"), { recursive: true });
    }
    expect(await found(unix(top))).toEqual({
      names: ["-rf", "a b [c]", "çığ", "shop", "tree"],
      more: linux ? 1 : 0,
    });
    expect(await found("~/mixed")).toMatchObject({ names: { length: 5 } });
  });

  test.skipIf(shell === null)("a folder with none, a missing one, and more than the limit", async () => {
    expect(await found(unix(folder("empty", [])))).toEqual({ names: [], more: 0 });
    expect(await found(unix(join(home, "gone")))).toBeNull();
    const many = Array.from({ length: REPO_LIMIT + 3 }, (_, index) => `r${index}`);
    const answer = await found(unix(folder("many", many)));
    expect([answer?.names.length, answer?.more]).toEqual([REPO_LIMIT, 3]);
  });
});
