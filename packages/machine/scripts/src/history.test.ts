import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CommitLogSchema, CommitViewSchema } from "../../../protocol/src/explorer";
import {
  COMMIT_PATCH_SCRIPT,
  COMMIT_SCRIPT,
  type Commit,
  commitHash,
  LOG_SCRIPT,
  parseCommit,
  parseLog,
} from "./history";
import { parsePatch, worktreeRefusal } from "./worktree";

const shell = Bun.which("sh");
const git = Bun.which("git");
const SLOW = 60_000;
const made: string[] = [];

afterAll(() => {
  for (const dir of made) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function temporary(): string {
  const dir = mkdtempSync(join(tmpdir(), "apex-history-"));
  made.push(dir);
  return dir;
}

const HASH = "0123456789abcdef0123456789abcdef01234567";
const line = (...some: readonly string[]): string =>
  [HASH, HASH, "Ayşe", "1767000000", "", "Add ğ", ...some].slice(-6).join("\0");
const log = (branch: string, counts: string, commits: readonly string[], code = "0"): string =>
  `hi\n\0/apex-log\0${branch}\0${counts}\0${commits.map((one) => `${one}\0`).join("")}\0/${code}\0/end\0`;

describe("the commits a machine sends", () => {
  test("say who, when and which branches and tags stand there", () => {
    const refs =
      "HEAD -> refs/heads/main, tag: refs/tags/v1, refs/remotes/origin/main, refs/remotes/origin/HEAD, refs/stash";
    const first = [HASH, `${HASH} ${HASH}`, "Ayşe", "1767000000", refs, "Merge it"].join("\0");
    const found = parseLog(log("main", "2\t1", [first, line()]));
    expect(CommitLogSchema.parse(found)).toEqual(found as never);
    expect(found).toEqual({
      branch: "main",
      ahead: 2,
      behind: 1,
      more: false,
      commits: [
        {
          hash: HASH,
          parents: 2,
          author: "Ayşe",
          at: 1_767_000_000_000,
          subject: "Merge it",
          refs: [
            { kind: "head", name: "main" },
            { kind: "tag", name: "v1" },
            { kind: "remote", name: "origin/main" },
          ],
        },
        { hash: HASH, parents: 1, author: "Ayşe", at: 1_767_000_000_000, subject: "Add ğ", refs: [] },
      ],
    });
  });

  test("a branch without a place to push to has no counts, and a full page says there is more", () => {
    const found = parseLog(
      log(
        "",
        "",
        Array.from({ length: 51 }, () => line()),
      ),
    );
    expect([found?.branch, found?.ahead, found?.behind, found?.more, found?.commits.length]).toEqual([
      null,
      null,
      null,
      true,
      50,
    ]);
    expect(parseLog(log("main", "", []))?.commits).toEqual([]);
  });

  test("an answer that is not whole or failed counts as none", () => {
    expect(parseLog(log("main", "", [line()], "128"))).toBeNull();
    expect(parseLog(log("main", "", [line()]).replace("/end", ""))).toBeNull();
    expect(parseLog(log("main", "", [line().replace("1767000000", "soon")]))).toBeNull();
    expect(parseCommit("\0/apex-commit\0text\0/--raw\0")).toBeNull();
  });

  test("only a whole hash names a commit", () => {
    expect([HASH, HASH + HASH.slice(0, 24)].map(commitHash)).toEqual([true, true]);
    expect(["HEAD", HASH.slice(1), `${HASH}^`, HASH.toUpperCase(), "", `--${HASH}`].map(commitHash)).toEqual(
      Array.from({ length: 6 }, () => false),
    );
  });
});

test("the scripts stay POSIX and take what they work on as arguments", () => {
  for (const script of [LOG_SCRIPT, COMMIT_SCRIPT, COMMIT_PATCH_SCRIPT]) {
    expect(script.startsWith("p=$1 ")).toBe(true);
    expect(script).not.toMatch(/\r|\[\[|[\s=(]\$'|<<<|<\(|\bfunction\b|(^|[;{\s])local\s/);
    expect(script.length).toBeLessThan(8192);
  }
});

describe.skipIf(shell === null || git === null)("with a real git", () => {
  const home = temporary();
  writeFileSync(
    join(home, ".gitconfig"),
    "[user]\n\tname = Ayşe\n\temail = dev@example.com\n[core]\n\tautocrlf = false\n[init]\n\tdefaultBranch = main\n",
  );
  const inherited = Object.entries(process.env).filter(([name]) => !/^GIT_/i.test(name));
  const env = { ...Object.fromEntries(inherited), HOME: home, XDG_CONFIG_HOME: home };
  const run = (cwd: string, ...args: readonly string[]): string => {
    const done = Bun.spawnSync([git ?? "git", ...args], { cwd, env });
    if (done.exitCode !== 0) {
      throw new Error(`git ${args.join(" ")}: ${done.stderr.toString()}`);
    }
    return done.stdout.toString().trim();
  };
  const shellPath = (native: string): string =>
    native
      .replaceAll("\\", "/")
      .replace(/^([A-Za-z]):\//, (_all, drive: string) => `/${drive.toLowerCase()}/`);
  const ask = (script: string, cwd: string, ...args: readonly string[]): string =>
    Bun.spawnSync([shell ?? "sh", "-c", script, "apex", shellPath(cwd), ...args], { env }).stdout.toString();
  const write = (repo: string, files: Readonly<Record<string, string>>): void => {
    for (const [name, text] of Object.entries(files)) {
      mkdirSync(join(repo, name, ".."), { recursive: true });
      writeFileSync(join(repo, name), text);
    }
  };
  const commit = (repo: string, message: string): string => {
    run(repo, "add", "-A");
    run(repo, "commit", "-q", "-m", message);
    return run(repo, "rev-parse", "HEAD");
  };
  const viewOf = (repo: string, hash: string) => {
    const view = parseCommit(ask(COMMIT_SCRIPT, repo, "", "", "", hash));
    expect(CommitViewSchema.parse(view)).toEqual(view as never);
    return [
      view?.message,
      view?.files.map(({ state, path, from, added, removed }) => [state, path, from, added, removed]),
    ];
  };

  test(
    "the history, one commit with its files and one change of it are read, and nothing the repository names is run",
    () => {
      const top = temporary();
      const remote = join(top, "remote.git");
      const repo = join(top, "shop");
      mkdirSync(repo);
      run(top, "init", "-q", "--bare", remote);
      run(repo, "init", "-q");
      expect(parseLog(ask(LOG_SCRIPT, repo, "0"))).toEqual({
        branch: "main",
        ahead: null,
        behind: null,
        commits: [],
        more: false,
      });
      const lines = Array.from({ length: 20 }, (_, at) => `line ${at}`).join("\n");
      write(repo, { "src/a.ts": `${lines}\n`, "ödeme planı.md": "x\n" });
      const first = commit(repo, "First\n\nWith a body, ş");
      run(repo, "remote", "add", "origin", shellPath(remote));
      run(repo, "push", "-q", "-u", "origin", "main");
      run(repo, "mv", "src/a.ts", "src/b.ts");
      write(repo, { "src/b.ts": `${lines}\nlast\n`, "docs/new.md": "1\n2\n" });
      rmSync(join(repo, "ödeme planı.md"));
      const second = commit(repo, "Second");

      const marker = join(top, "ran");
      const evil = join(top, "evil.sh");
      writeFileSync(evil, `#!/bin/sh\n: >"${shellPath(marker)}"\n`, { mode: 0o755 });
      writeFileSync(join(repo, ".gitattributes"), "*.ts diff=evil filter=evil\n");
      for (const [name, value] of [
        ["log.showSignature", "true"],
        ["gpg.program", shellPath(evil)],
        ["diff.external", shellPath(evil)],
        ["diff.evil.textconv", shellPath(evil)],
        ["filter.evil.smudge", shellPath(evil)],
        ["core.pager", shellPath(evil)],
        ["core.fsmonitor", shellPath(evil)],
        ["format.pretty", "oneline"],
      ] as const) {
        run(repo, "config", name, value);
      }

      const found = parseLog(ask(LOG_SCRIPT, repo, "0"));
      expect([found?.branch, found?.ahead, found?.behind, found?.more]).toEqual(["main", 1, 0, false]);
      expect(
        found?.commits.map(({ hash, parents, author, refs, subject }: Commit) => [
          hash,
          parents,
          author,
          refs.map(({ kind, name }) => `${kind} ${name}`),
          subject,
        ]),
      ).toEqual([
        [second, 1, "Ayşe", ["head main"], "Second"],
        [first, 0, "Ayşe", ["remote origin/main"], "First"],
      ]);
      expect(parseLog(ask(LOG_SCRIPT, repo, "1"))?.commits.map(({ hash }) => hash)).toEqual([first]);
      expect(parseLog(ask(LOG_SCRIPT, join(repo, "docs"), "0"))?.commits.map(({ hash }) => hash)).toEqual([
        second,
      ]);

      expect(viewOf(repo, second)).toEqual([
        "Second",
        [
          ["added", "docs/new.md", null, 2, 0],
          ["deleted", "ödeme planı.md", null, 0, 1],
          ["renamed", "src/b.ts", "src/a.ts", 1, 0],
        ],
      ]);
      expect(viewOf(repo, first)).toEqual([
        "First\n\nWith a body, ş",
        [
          ["added", "ödeme planı.md", null, 1, 0],
          ["added", "src/a.ts", null, 20, 0],
        ],
      ]);
      const patch = parsePatch(
        ask(COMMIT_PATCH_SCRIPT, repo, "src/b.ts", "src/a.ts", "", second),
        "src/b.ts",
      );
      expect(patch?.patch).toContain("rename from src/a.ts");
      expect(patch?.patch).toContain("\n+last\n");
      expect(patch?.patch).not.toContain("line 3\n");
      const whole = ask(COMMIT_PATCH_SCRIPT, repo, "src/b.ts", "src/a.ts", "1000000", second);
      expect(parsePatch(whole, "src/b.ts")?.patch).toContain(" line 3\n");
      expect(existsSync(marker)).toBe(false);
    },
    SLOW,
  );

  test(
    "a merge shows what it brought to its branch, and a commit or a folder that is not there says so",
    () => {
      const repo = temporary();
      run(repo, "init", "-q");
      write(repo, { "a.txt": "a\n" });
      commit(repo, "Base");
      run(repo, "switch", "-q", "-c", "side");
      write(repo, { "side.txt": "s\n" });
      commit(repo, "Side");
      run(repo, "switch", "-q", "main");
      write(repo, { "main.txt": "m\n" });
      commit(repo, "Main");
      run(repo, "merge", "-q", "--no-ff", "-m", "Merge side", "side");
      const merge = run(repo, "rev-parse", "HEAD");
      expect(parseLog(ask(LOG_SCRIPT, repo, "0"))?.commits[0]?.parents).toBe(2);
      expect(viewOf(repo, merge)).toEqual(["Merge side", [["added", "side.txt", null, 1, 0]]]);
      expect(worktreeRefusal(ask(COMMIT_SCRIPT, repo, "", "", "", HASH))).toBe("gone");
      expect(worktreeRefusal(ask(COMMIT_PATCH_SCRIPT, repo, "a.txt", "", "", HASH))).toBe("gone");
      expect(worktreeRefusal(ask(LOG_SCRIPT, join(repo, "nope"), "0"))).toBe("missing");
      expect(worktreeRefusal(ask(LOG_SCRIPT, home, "0"))).toBe("none");
    },
    SLOW,
  );
});
