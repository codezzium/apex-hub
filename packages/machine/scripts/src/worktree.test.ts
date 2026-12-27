import { afterAll, describe, expect, test } from "bun:test";
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { FilePatchSchema, WorktreeSchema } from "../../../protocol/src/worktree";
import {
  PATCH_SCRIPT,
  parsePatch,
  parseWorktree,
  WORKTREE_SCRIPT,
  worktreePath,
  worktreeRefusal,
} from "./worktree";

const shell = Bun.which("sh");
const git = Bun.which("git");
const linux = process.platform === "linux";
const SLOW = 60_000;
const made: string[] = [];

afterAll(() => {
  for (const dir of made) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function temporary(): string {
  const dir = mkdtempSync(join(tmpdir(), "apex-worktree-"));
  made.push(dir);
  return dir;
}

const HASH = "0123456789abcdef0123456789abcdef01234567";
const NONE = "0".repeat(40);

const changed = (path: string, before = "100644", now = "100644"): string =>
  `1 .M N... ${before} ${before} ${now} ${HASH} ${HASH} ${path}`;
const created = (path: string): string => `1 A. N... 000000 100644 100644 ${NONE} ${HASH} ${path}`;
const removed = (path: string): string => `1 .D N... 100644 100644 000000 ${HASH} ${HASH} ${path}`;
const clashed = (path: string): string =>
  `u UU N... 100644 100644 100644 100644 ${HASH} ${HASH} ${HASH} ${path}`;

interface Said {
  readonly prefix?: string;
  readonly branch?: string;
  readonly status?: readonly string[];
  readonly statusEnd?: string;
  readonly numbers?: readonly string[];
  readonly numbersEnd?: string;
  readonly texts?: string;
}

function said({
  prefix = "",
  branch = "main",
  status = [],
  statusEnd = "/0/0",
  numbers = [],
  numbersEnd = "/0/0",
  texts = "",
}: Said): string {
  const fields = ["", "/apex-worktree", "ok", prefix, branch, ...status, statusEnd, ...numbers, numbersEnd];
  return [...fields, texts, "/end", ""].join("\0");
}

function rows(stdout: string): readonly (readonly (string | number | null)[])[] | null {
  const tree = parseWorktree(stdout);
  if (tree === null) {
    return null;
  }
  expect(WorktreeSchema.parse(tree)).toEqual(tree);
  return tree.files.map(({ state, path, from, added, removed: gone }) => [state, path, from, added, gone]);
}

describe("the list a machine sends", () => {
  test("says for every file how it differs from the last commit", () => {
    const stdout = `welcome\n${said({
      status: [
        changed("b.ts"),
        changed("run.sh", "100644", "100755"),
        removed("gone.ts"),
        removed("old name.ts"),
        created("new name.ts"),
        created("fresh.ts"),
        `1 AD N... 000000 100644 000000 ${NONE} ${HASH} never.ts`,
        changed("logo.png"),
        clashed("both.ts"),
        "# stash 2",
        "? notes.md",
        "? photo.jpg",
      ],
      numbers: [
        "2\t1\tb.ts",
        "0\t0\trun.sh",
        "0\t9\tgone.ts",
        "3\t2\t",
        "old name.ts",
        "new name.ts",
        "4\t0\tfresh.ts",
        "-\t-\tlogo.png",
        "7\t0\tboth.ts",
      ],
      texts: "./notes.md\0" + "12\n./photo.jpg\0" + "0\n",
    })}bye`;
    expect(rows(stdout)).toEqual([
      ["modified", "b.ts", null, 2, 1],
      ["conflict", "both.ts", null, 7, 0],
      ["added", "fresh.ts", null, 4, 0],
      ["deleted", "gone.ts", null, 0, 9],
      ["modified", "logo.png", null, null, null],
      ["renamed", "new name.ts", "old name.ts", 3, 2],
      ["untracked", "notes.md", null, 12, 0],
      ["untracked", "photo.jpg", null, null, null],
      ["modified", "run.sh", null, 0, 0],
    ]);
    expect(parseWorktree(stdout)).toMatchObject({ git: true, branch: "main", more: 0 });
  });

  test("a file that is back at the last commit is left out, unless a count is missing", () => {
    const status = [changed("back.ts"), changed("same.ts"), changed("real.ts")];
    const numbers = ["0\t0\tsame.ts", "1\t0\treal.ts"];
    expect(rows(said({ status, numbers }))?.map((row) => row[1])).toEqual(["real.ts"]);
    const all = ["back.ts", "real.ts", "same.ts"];
    expect(rows(said({ status, numbers, numbersEnd: "/0/3" }))?.map((row) => row[1])).toEqual(all);
    expect(rows(said({ status, numbers, numbersEnd: "/124/0" }))?.map((row) => row[1])).toEqual(all);
  });

  test("a file git no longer tracks but that is still there is listed once", () => {
    const status = [removed("kept.txt"), "? kept.txt"];
    expect(rows(said({ status, numbers: ["0\t1\tkept.txt"], texts: "./kept.txt\0" + "5\n" }))).toEqual([
      ["deleted", "kept.txt", null, 0, 1],
    ]);
  });

  test("paths are those seen from the folder of the session, with every letter they have", () => {
    const status = [changed("çok iş/ğ\nü/-a \"b\" 'c'\\d.txt"), "? çok iş/ğ\nü/x\ny", "? elsewhere.txt"];
    const numbers = ["1\t1\t-a \"b\" 'c'\\d.txt"];
    const texts = "./x\ny\0" + "3\n";
    expect(rows(said({ prefix: "çok iş/ğ\nü/", status, numbers, texts }))).toEqual([
      ["modified", "-a \"b\" 'c'\\d.txt", null, 1, 1],
      ["untracked", "x\ny", null, 3, 0],
    ]);
  });

  test("never passes on more than the hub takes, and tells how many are left", () => {
    const many = Array.from({ length: 1999 }, (_, index) => `? f${index}`);
    const tree = parseWorktree(
      said({
        branch: `fix\u001b[31m/${"b".repeat(400)}`,
        status: [changed("z.ts"), changed("long/".repeat(1000)), ...many],
        statusEnd: "/0/40",
        numbers: ["1\t1\tz.ts"],
      }),
    );
    expect(tree?.files).toHaveLength(500);
    expect(tree?.files.at(-1)?.path).toBe("z.ts");
    expect(tree?.files.slice(0, 3).map((file) => file.path)).toEqual(["f0", "f1", "f2"]);
    expect(tree?.more).toBe(1500 + 40);
    expect(tree?.branch).toHaveLength(300);
    expect(tree?.branch?.startsWith("fix[31m/b")).toBe(true);
    expect(WorktreeSchema.safeParse(tree).success).toBe(true);
    expect(parseWorktree(said({ branch: "" }))?.branch).toBeNull();
  });

  test("a folder without git says so, an answer that is not whole counts as none", () => {
    expect(parseWorktree("hi\n\0/apex-worktree\0none\0/end\0")).toEqual({
      git: false,
      branch: null,
      files: [],
      more: 0,
      inner: [],
    });
    const whole = said({ status: [changed("a.ts")] });
    for (const broken of [
      "",
      "/end\0/apex-worktree\0",
      "\0/apex-worktree\0missing\0/end\0",
      "\0/apex-worktree\0refused\0/end\0",
      "\0/apex-worktree\0odd\0\0main\0/0/0\0/0/0\0\0/end\0",
      whole.slice(0, -5),
      whole.replace("/apex-worktree", "/apex-other"),
      said({ status: [changed("a.ts")], statusEnd: "/128/0" }),
    ]) {
      expect(parseWorktree(broken)).toBeNull();
    }
    expect(rows(whole.replace("/0/0\0/0/0", "/0/0"))).toEqual([["modified", "a.ts", null, null, null]]);
  });

  test("folders with a repository of their own are named once, from the folder of the session", () => {
    const status = [
      "? app/a.ts",
      "S app/lib/10",
      "S app/lib/9",
      "S app/lib/9",
      "S elsewhere",
      "S app/",
      `S app/${"x".repeat(5000)}`,
    ];
    const tree = parseWorktree(said({ prefix: "app/", status }));
    expect([tree?.files.map((file) => file.path), tree?.inner]).toEqual([["a.ts"], ["lib/9", "lib/10"]]);
    const many = Array.from({ length: 30 }, (_, index) => `S f${index}`);
    const full = parseWorktree(said({ status: many }));
    expect([full?.files, full?.more, full?.inner.length]).toEqual([[], 0, 20]);
    expect(WorktreeSchema.safeParse(full).success).toBe(true);
  });

  test("an answer without a list or a patch tells its reason", () => {
    const words = ["missing", "owner", "slow", "refused", "odd"];
    expect(words.map((word) => worktreeRefusal(`hi\0/apex-worktree\0${word}\0/end\0bye`))).toEqual([
      "missing",
      "owner",
      "slow",
      "refused",
      "refused",
    ]);
    const patches = ["2", "3"].map((code) => `\0/apex-patch\0@@ -1 +1 @@\n\0${code}\0/end\0`);
    expect(["", "nothing", ...patches].map(worktreeRefusal)).toEqual([
      "refused",
      "refused",
      "refused",
      "slow",
    ]);
    expect(patches.map((stdout) => parsePatch(stdout, "a.ts"))).toEqual([null, null]);
  });
});

describe("the patch a machine sends", () => {
  const TEXT = "diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1 +1 @@\n-a\n+b\n";
  const answer = (text: string, code: string): string => `hi\n/apex-patch\0${text}\0${code}\0/end\0bye`;

  test("is passed on as it is, and says when it was cut or is no text", () => {
    expect(parsePatch(answer(TEXT, "0"), "a.ts")).toEqual({
      path: "a.ts",
      patch: TEXT,
      cut: false,
      binary: false,
    });
    expect(parsePatch(answer(TEXT, "1"), "a.ts")?.cut).toBe(true);
    const marks = `${TEXT}+x\0/end\0y\n`;
    expect(parsePatch(answer(marks, "0"), "a.ts")?.patch).toBe(marks);
    const picture = "diff --git a/p.png b/p.png\nBinary files a/p.png and b/p.png differ\n";
    expect(parsePatch(answer(picture, "0"), "p.png")?.binary).toBe(true);
    expect(parsePatch(answer(`${TEXT}+Binary files a and b differ\n`, "0"), "a.ts")?.binary).toBe(false);
    expect(parsePatch(answer(`${TEXT}${picture}`, "0"), "a.ts")?.binary).toBe(false);
  });

  test("an answer that is not whole, failed or is too long counts as none", () => {
    for (const broken of [
      "",
      "\0/apex-worktree\0refused\0/end\0",
      answer(TEXT, "0").slice(0, -8),
      answer(TEXT, "2"),
      answer("x".repeat(400_001), "0"),
    ]) {
      expect(parsePatch(broken, "a.ts")).toBeNull();
    }
  });
});

test("a long answer that never ends its lists is read at once", () => {
  const size = 1024 * 1024;
  const started = performance.now();
  const head = "/apex-worktree\0ok\0\0main\0/0/0\0/0/0\0";
  expect(parseWorktree(`${head}${"./".repeat(size)}\0/end\0`)?.files).toEqual([]);
  expect(parseWorktree(`${head}${"./a\0".repeat(size / 4)}\0/end\0`)?.files).toEqual([]);
  expect(parsePatch("/apex-patch\0".repeat(size / 8), "a.ts")).toBeNull();
  expect(parsePatch(`${"/apex-patch\0".repeat(size / 8)}\u00000\0/end\0`, "a.ts")).toBeNull();
  const inner = Array.from({ length: 300_000 }, (_, at) => `S f${at % 7}${at}`).join("\0");
  expect(parseWorktree(`/apex-worktree\0ok\0\0main\0${inner}\0/0/0\0/0/0\0/end\0`)?.inner).toHaveLength(20);
  expect(performance.now() - started).toBeLessThan(2000);
});

test("a browser may only ask for a path inside the folder", () => {
  for (const path of ["a", "src/a b.ts", "-rf", ".env", "...", "ş/ğ.txt", "a\\b", "x".repeat(4096)]) {
    expect([path, worktreePath(path)]).toEqual([path, true]);
  }
  for (const path of [
    "",
    "/etc/passwd",
    "..",
    "../a",
    "a/../../b",
    "a/..",
    ".",
    "./a",
    "a//b",
    "a/",
    "a\nb",
    "a\0b",
    "a\u007fb",
    "a\u009bb",
    "x".repeat(4097),
  ]) {
    expect([path, worktreePath(path)]).toEqual([path, false]);
  }
});

test("both scripts stay POSIX and take what they work on as arguments", () => {
  for (const script of [WORKTREE_SCRIPT, PATCH_SCRIPT]) {
    expect(script.startsWith("p=$1 ")).toBe(true);
    expect(script).not.toMatch(/\r|\[\[|[\s=(]\$'|<<<|<\(|\bfunction\b|(^|[;{\s])local\s/);
    expect(script.length).toBeLessThan(8192);
  }
});

describe.skipIf(shell === null || git === null)("with a real git", () => {
  const home = temporary();
  const config = "[user]\n\tname = dev\n\temail = dev@example.com\n[core]\n\tautocrlf = false\n";
  writeFileSync(join(home, ".gitconfig"), config);
  const programs = process.env.PATH ?? "";
  const inherited = Object.entries(process.env).filter(([name]) => !/^(?:GIT_.*|PATH)$/i.test(name));
  const env = {
    ...Object.fromEntries(inherited),
    PATH: programs,
    HOME: home,
    XDG_CONFIG_HOME: home,
    GIT_CONFIG_NOSYSTEM: "1",
  };
  type Env = Readonly<Record<string, string>>;

  function gitIn(folder: string, args: readonly string[], more: Env = {}): string {
    const { stdout } = Bun.spawnSync([git ?? "git", "-C", folder, ...args], { env: { ...env, ...more } });
    return stdout.toString();
  }

  function write(folder: string, files: Readonly<Record<string, string>>): void {
    for (const [path, content] of Object.entries(files)) {
      mkdirSync(dirname(join(folder, path)), { recursive: true });
      writeFileSync(join(folder, path), content);
    }
  }

  function emptyRepository(name = "shop"): string {
    const folder = join(temporary(), name);
    mkdirSync(folder);
    gitIn(folder, ["init", "-q"]);
    gitIn(folder, ["symbolic-ref", "HEAD", "refs/heads/main"]);
    return folder;
  }

  function repository(files: Readonly<Record<string, string>>, name?: string): string {
    const folder = emptyRepository(name);
    write(folder, files);
    gitIn(folder, ["add", "-A", "-f"]);
    gitIn(folder, ["commit", "-q", "-m", "first"]);
    return folder;
  }

  function shellPath(native: string): string {
    const unix = native.replaceAll("\\", "/");
    const drive = /^([A-Za-z]):\//.exec(unix);
    return drive?.[1] === undefined ? unix : `/${drive[1].toLowerCase()}/${unix.slice(3)}`;
  }

  async function answer(script: string, args: readonly string[], more: Env = {}): Promise<string> {
    const child = Bun.spawn([shell ?? "sh", "-c", script, "apex", ...args], {
      env: { ...env, ...more },
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    expect([code, stderr]).toEqual([0, ""]);
    return stdout;
  }

  const list = (folder: string, more?: Env): Promise<string> =>
    answer(WORKTREE_SCRIPT, [shellPath(folder)], more);

  async function patchOf(folder: string, path: string, from = "", more?: Env): Promise<string | null> {
    const patch = parsePatch(await answer(PATCH_SCRIPT, [shellPath(folder), path, from], more), path);
    if (patch !== null) {
      expect(FilePatchSchema.parse(patch)).toEqual(patch);
    }
    return patch?.patch ?? null;
  }

  async function linesOf(...asked: Parameters<typeof patchOf>): Promise<readonly string[]> {
    const lines = ((await patchOf(...asked)) ?? "").trimEnd().split("\n");
    const first = lines.findIndex((line) => line.startsWith("@@"));
    return first < 0 ? [] : lines.slice(first);
  }

  test(
    "lists what changed below the folder of the session, and only there",
    async () => {
      const top = repository({
        "top.txt": "1\n2\n3\n4\n",
        "outside.txt": "x\n",
        "app/old.txt": "one\ntwo\nthree\nfour\nfive\n",
        "app/gone.txt": "a\nb\n",
        "app/-rf": "d\n",
        "app/a b [c].txt": "q\n",
        "app/a b c.txt": "q\n",
        "app/çığ üöş İ.txt": "ş\n",
        "app/logo.png": "P\0NG",
        "app/untouched.txt": "same\n",
        "app/kept.txt": "kept\n",
      });
      const app = join(top, "app");
      gitIn(top, ["mv", "app/old.txt", "app/new name.txt"]);
      gitIn(top, ["mv", "top.txt", "app/from-above.txt"]);
      gitIn(top, ["rm", "-q", "--cached", "app/kept.txt"]);
      appendFileSync(join(app, "new name.txt"), "six\n");
      unlinkSync(join(app, "gone.txt"));
      write(top, {
        "outside.txt": "y\n",
        "app/-rf": "D\n",
        "app/a b [c].txt": "Q\n",
        "app/çığ üöş İ.txt": "ş\nğ\n",
        "app/logo.png": "P\0NG!",
        "app/deep/er/fresh.txt": "1\n2\n3",
        "app/deep/data.bin": "\0\n\0\n",
        "app/staged.txt": "s\n",
        "app/came and went.txt": "x\n",
      });
      gitIn(top, ["add", "app/staged.txt", "app/came and went.txt"]);
      unlinkSync(join(app, "came and went.txt"));
      utimesSync(join(app, "untouched.txt"), 1, 1);
      mkdirSync(join(app, "inner"));
      gitIn(join(app, "inner"), ["init", "-q"]);
      write(app, { "inner/own.txt": "x\n" });

      const [below, whole, binary, ...patches] = await Promise.all([
        list(app),
        list(top),
        answer(PATCH_SCRIPT, [shellPath(app), "deep/data.bin", ""]),
        linesOf(app, "new name.txt", "old.txt"),
        linesOf(app, "-rf"),
        linesOf(app, "a b [c].txt"),
        linesOf(app, "çığ üöş İ.txt"),
        linesOf(app, "gone.txt"),
        linesOf(app, "deep/er/fresh.txt"),
      ]);
      expect(rows(below)).toEqual([
        ["modified", "-rf", null, 1, 1],
        ["modified", "a b [c].txt", null, 1, 1],
        ["modified", "çığ üöş İ.txt", null, 1, 0],
        ["untracked", "deep/data.bin", null, null, null],
        ["untracked", "deep/er/fresh.txt", null, 3, 0],
        ["added", "from-above.txt", null, 4, 0],
        ["deleted", "gone.txt", null, 0, 2],
        ["deleted", "kept.txt", null, 0, 1],
        ["modified", "logo.png", null, null, null],
        ["renamed", "new name.txt", "old.txt", 1, 0],
        ["added", "staged.txt", null, 1, 0],
      ]);
      expect(rows(whole)).toContainEqual(["renamed", "app/from-above.txt", "top.txt", 0, 0]);
      expect(rows(whole)).toContainEqual(["modified", "outside.txt", null, 1, 1]);
      expect(patches).toEqual([
        ["@@ -3,3 +3,4 @@ two", " three", " four", " five", "+six"],
        ["@@ -1 +1 @@", "-d", "+D"],
        ["@@ -1 +1 @@", "-q", "+Q"],
        ["@@ -1 +1,2 @@", " ş", "+ğ"],
        ["@@ -1,2 +0,0 @@", "-a", "-b"],
        ["@@ -0,0 +1,3 @@", "+1", "+2", "+3", "\\ No newline at end of file"],
      ]);
      expect(parsePatch(binary, "deep/data.bin")?.binary).toBe(true);
      const nothing = ["untouched.txt", "not there.txt", "deep", "inner/own.txt"];
      expect(await Promise.all(nothing.map((path) => patchOf(app, path)))).toEqual(["", "", "", ""]);
    },
    SLOW,
  );

  test(
    "works before the first commit, in a conflict, without a branch and from the home folder",
    async () => {
      const fresh = emptyRepository();
      write(fresh, { "a.txt": "a\n", "b.txt": "b\n" });
      gitIn(fresh, ["add", "a.txt"]);
      appendFileSync(join(fresh, "a.txt"), "a2\n");

      const split = repository({ "a.txt": "a\n" }, "my shop");
      gitIn(split, ["checkout", "-q", "-b", "other"]);
      write(split, { "a.txt": "theirs\n" });
      gitIn(split, ["commit", "-q", "-a", "-m", "theirs"]);
      gitIn(split, ["checkout", "-q", "main"]);
      write(split, { "a.txt": "ours\n" });
      gitIn(split, ["commit", "-q", "-a", "-m", "ours"]);
      gitIn(split, ["merge", "-q", "other"]);

      const [first, added, clash, sides] = await Promise.all([
        list(fresh),
        linesOf(fresh, "a.txt"),
        list(split),
        linesOf(split, "a.txt"),
      ]);
      expect(rows(first)).toEqual([
        ["added", "a.txt", null, 2, 0],
        ["untracked", "b.txt", null, 1, 0],
      ]);
      expect(added).toEqual(["@@ -0,0 +1,2 @@", "+a", "+a2"]);
      expect(rows(clash)).toEqual([["conflict", "a.txt", null, 4, 0]]);
      expect(sides).toContain("+=======");

      gitIn(split, ["merge", "--abort"]);
      gitIn(split, ["checkout", "-q", "--detach"]);
      const above = { HOME: shellPath(dirname(split)) };
      expect(parseWorktree(await answer(WORKTREE_SCRIPT, ["~/my shop"], above))).toEqual({
        git: true,
        branch: null,
        files: [],
        more: 0,
        inner: [],
      });
    },
    SLOW,
  );

  test(
    "tells what is staged, what is not and what clashes, and reads a file with all its lines",
    async () => {
      const lines = Array.from({ length: 40 }, (_, index) => `line ${index + 1}`);
      const text = `${lines.join("\n")}\n`;
      const top = repository({ "both.txt": text, "clash.txt": "a\n", "gone.txt": "g\n", "work.txt": "w\n" });
      gitIn(top, ["checkout", "-q", "-b", "other"]);
      write(top, { "clash.txt": "b\n" });
      gitIn(top, ["commit", "-qam", "other"]);
      gitIn(top, ["checkout", "-q", "main"]);
      write(top, { "clash.txt": "c\n" });
      gitIn(top, ["commit", "-qam", "main"]);
      gitIn(top, ["merge", "-q", "other"]);
      write(top, { "new.txt": "n\n", "both.txt": text.replace("line 20\n", "line twenty\n") });
      gitIn(top, ["rm", "-q", "gone.txt"]);
      gitIn(top, ["add", "new.txt", "both.txt"]);
      write(top, {
        "both.txt": text.replace("line 20\n", "line twenty\n").replace("line 30\n", "line thirty\n"),
        "work.txt": "W\n",
        "fresh.txt": "f\n",
      });
      const parts = parseWorktree(await list(top))?.files.map(({ path, part }) => [path, part]);
      expect(parts).toEqual([
        ["both.txt", "work"],
        ["clash.txt", "merge"],
        ["fresh.txt", "work"],
        ["gone.txt", "staged"],
        ["new.txt", "staged"],
        ["work.txt", "work"],
      ]);
      const read = async (context: string): Promise<string[]> => {
        const stdout = await answer(PATCH_SCRIPT, [shellPath(top), "both.txt", "", context]);
        return (parsePatch(stdout, "both.txt")?.patch ?? "")
          .split("\n")
          .filter((line) => /^[@ +-]/.test(line));
      };
      expect((await read("")).filter((line) => line.startsWith("@@"))).toHaveLength(2);
      const whole = await read("1000000");
      expect(whole.filter((line) => line.startsWith("@@"))).toEqual(["@@ -1,40 +1,40 @@"]);
      expect(whole.filter((line) => line.startsWith(" "))).toHaveLength(38);
    },
    SLOW,
  );

  test(
    "names the folders with a repository of their own, tracked or not, because git does not look into them",
    async () => {
      const top = repository({ "a.txt": "a\n", "app/b.txt": "b\n", ".gitignore": "gone/\n" });
      const own = (folder: string): string => {
        const path = join(top, folder);
        mkdirSync(path, { recursive: true });
        gitIn(path, ["init", "-q"]);
        write(path, { "x.txt": "x\n" });
        return path;
      };
      const tracked = own("app/çok iş");
      gitIn(tracked, ["add", "-A"]);
      gitIn(tracked, ["commit", "-q", "-m", "own"]);
      gitIn(top, ["add", "app/çok iş"]);
      gitIn(top, ["commit", "-q", "-m", "second"]);
      own("app/deep/new");
      own("out");
      own("gone/quiet");
      write(tracked, { "x.txt": "changed\n" });
      const [whole, app, inside] = await Promise.all([
        list(top),
        list(join(top, "app")),
        list(join(top, "out")),
      ]);
      const seen = (stdout: string) => {
        const tree = parseWorktree(stdout);
        return [tree?.files.map((file) => file.path), tree?.more, tree?.inner];
      };
      expect(seen(whole)).toEqual([[], 0, ["app/çok iş", "app/deep/new", "out"]]);
      expect(seen(app)).toEqual([[], 0, ["çok iş", "deep/new"]]);
      expect(seen(inside)).toEqual([["x.txt"], 0, []]);
    },
    SLOW,
  );

  test(
    "a folder git does not track says so, a folder it cannot read gives no answer",
    async () => {
      const top = repository({ "a.txt": "a\n", ".gitignore": "out/\n", "out/kept/k.txt": "k\n" });
      write(top, { "out/kept/k.txt": "K\n", "out/loose/l.txt": "l\n" });
      const plain = join(temporary(), "plain");
      mkdirSync(plain);
      const untracked = [plain, join(top, ".git"), join(top, "out", "loose")];
      const [kept, ignored, missing, lost, ...answers] = await Promise.all([
        list(join(top, "out", "kept")),
        patchOf(join(top, "out"), "loose/l.txt"),
        list(join(top, "nowhere")),
        patchOf(join(top, "nowhere"), "a.txt"),
        ...untracked.map((folder) => list(folder)),
      ]);
      expect(answers.map((text) => parseWorktree(text ?? "")?.git)).toEqual([false, false, false]);
      expect(rows(kept)).toEqual([["modified", "k.txt", null, 1, 1]]);
      expect(ignored).toBe("");
      expect(missing).toBe("\0/apex-worktree\0missing\0/end\0");
      expect(lost).toBeNull();

      const others = { GIT_TEST_ASSUME_DIFFERENT_OWNER: "1" };
      const foreign = await Promise.all([
        answer(WORKTREE_SCRIPT, [shellPath(top)], others),
        answer(PATCH_SCRIPT, [shellPath(top), "a.txt", ""], others),
      ]);
      expect(foreign.map(worktreeRefusal)).toEqual(["owner", "owner"]);

      writeFileSync(join(top, ".git", "index"), "broken");
      const [broken, unread] = await Promise.all([list(top), patchOf(top, "a.txt")]);
      expect(broken).toBe("\0/apex-worktree\0refused\0/end\0");
      expect(unread).toBeNull();
    },
    SLOW,
  );

  test(
    "starts no program a repository names in its settings",
    async () => {
      const top = repository({ "a.txt": "a\n", "b.txt": "b\n", "c.txt": "c\n", "d.txt": "d\n" });
      const ran = join(temporary(), "ran").replaceAll("\\", "/");
      const more = { RAN: ran };
      const quoted = (value: string): string => `"${value.replace(/["\\]/g, "\\$&")}"`;
      const program = (name: string, then = "true"): string => quoted(`echo ${name} >>"$RAN"; ${then}`);
      const hooks = join(top, ".git", "hooks");
      mkdirSync(hooks, { recursive: true });
      writeFileSync(join(hooks, "post-index-change"), '#!/bin/sh\necho hook >>"$RAN"\n');
      chmodSync(join(hooks, "post-index-change"), 0o755);
      const settings = [
        "[core]",
        `\tfsmonitor = ${program("fsmonitor")}`,
        "[diff]",
        `\texternal = ${program("external")}`,
        '[diff "x"]',
        `\ttextconv = ${program("textconv", "cat")}`,
        '[filter "one"]',
        `\tclean = ${program("clean", "cat")}`,
        '[filter "two"]',
        `\tprocess = ${program("process")}`,
        "\trequired = true",
        "[include]",
        "\tpath = more",
        "",
      ];
      appendFileSync(join(top, ".git", "config"), settings.join("\n"));
      const included = `[filter "Three"]\n\tCLEAN = ${program("included", "cat")}\n\tRequired\n`;
      const attributes = ["a.txt filter=one diff=x", "b.txt filter=two", "c.txt filter=Three"];
      write(top, {
        ".git/more": included,
        ".git/info/attributes": [...attributes, "new.txt filter=one diff=x", ""].join("\n"),
        "a.txt": "A\n",
        "b.txt": "B\n",
        "c.txt": "C\n",
        "new.txt": "n\n",
      });
      utimesSync(join(top, "d.txt"), 1, 1);

      const [listed, ...patches] = await Promise.all([
        list(top, more),
        ...["a.txt", "b.txt", "c.txt", "new.txt"].map((path) => patchOf(top, path, "", more)),
      ]);
      expect(rows(listed ?? "")).toEqual([
        ["modified", "a.txt", null, 1, 1],
        ["modified", "b.txt", null, 1, 1],
        ["modified", "c.txt", null, 1, 1],
        ["untracked", "new.txt", null, 1, 0],
      ]);
      expect(patches.map((patch) => patch?.slice(patch.indexOf("@@")))).toEqual([
        "@@ -1 +1 @@\n-a\n+A\n",
        "@@ -1 +1 @@\n-b\n+B\n",
        "@@ -1 +1 @@\n-c\n+C\n",
        "@@ -0,0 +1 @@\n+n\n",
      ]);
      expect(existsSync(ran)).toBe(false);

      gitIn(top, ["status"], more);
      gitIn(top, ["diff", "--no-ext-diff", "HEAD", "--", "a.txt"], more);
      gitIn(top, ["diff", "HEAD", "--", "a.txt", "c.txt"], more);
      unlinkSync(join(top, "b.txt"));
      gitIn(top, ["diff", "HEAD", "--", "d.txt"], more);
      const started = new Set(readFileSync(ran, "utf8").split("\n"));
      for (const name of ["fsmonitor", "clean", "process", "included", "external", "textconv", "hook"]) {
        expect([name, started.has(name)]).toEqual([name, true]);
      }

      appendFileSync(join(top, ".git", "config"), '[filter "x=y"]\n\tclean = cat\n');
      const [unsafe, unsafePatch] = await Promise.all([list(top, more), patchOf(top, "a.txt", "", more)]);
      expect([parseWorktree(unsafe), unsafePatch]).toEqual([null, null]);
    },
    SLOW,
  );

  test(
    "never fetches a file that is missing in a partial clone",
    async () => {
      const top = repository({ "a.txt": "a\n" });
      const ran = join(temporary(), "ran").replaceAll("\\", "/");
      const more = { RAN: ran };
      const blob = gitIn(top, ["rev-parse", "HEAD:a.txt"]).trim();
      rmSync(join(top, ".git", "objects", blob.slice(0, 2), blob.slice(2)), { force: true });
      const settings = [
        "[core]\n\trepositoryformatversion = 1",
        "[extensions]\n\tpartialClone = origin",
        `[remote "origin"]\n\tpromisor = true\n\turl = "${top.replaceAll("\\", "/")}"`,
        '\tuploadpack = "echo fetched >>\\"$RAN\\"; false"',
        "",
      ];
      appendFileSync(join(top, ".git", "config"), settings.join("\n"));
      write(top, { "a.txt": "b\n" });
      const [listed, patch] = await Promise.all([list(top, more), patchOf(top, "a.txt", "", more)]);
      expect(rows(listed)).toEqual([["modified", "a.txt", null, null, null]]);
      expect(patch).toBeNull();
      expect(existsSync(ran)).toBe(false);
      gitIn(top, ["diff", "HEAD"], more);
      expect(readFileSync(ran, "utf8")).toContain("fetched");
    },
    SLOW,
  );

  test(
    "leaves the repository exactly as it was",
    async () => {
      const top = repository({ "a.txt": "a\n", "b.txt": "b\n" });
      write(top, { "a.txt": "A\n", "new.txt": "n\n" });
      utimesSync(join(top, "b.txt"), 1, 1);
      const inside = (): readonly string[] =>
        readdirSync(join(top, ".git"), { recursive: true, withFileTypes: true })
          .filter((entry) => entry.isFile())
          .map((entry) => {
            const { size, mtimeMs } = statSync(join(entry.parentPath, entry.name));
            return `${entry.parentPath} ${entry.name} ${size} ${mtimeMs}`;
          })
          .sort();
      const untouched = inside();
      const [listed, ...patches] = await Promise.all([
        list(top),
        ...["a.txt", "b.txt", "new.txt"].map((path) => patchOf(top, path)),
      ]);
      expect(rows(listed ?? "")?.map((row) => row[1])).toEqual(["a.txt", "new.txt"]);
      expect(patches.map((patch) => patch?.includes("@@"))).toEqual([true, false, true]);
      expect(inside()).toEqual(untouched);
      gitIn(top, ["status"]);
      expect(inside()).not.toEqual(untouched);
    },
    SLOW,
  );

  test(
    "personal git settings do not change the answer",
    async () => {
      const top = repository({ "app/a.txt": "1\n2\n3\n4\n5\n6\n7\n8\n9\n" });
      write(top, { "app/a.txt": "1\n2\n3\n4\nfive\n6\n7\n8\n9\n", "app/b.txt": "b\n" });
      const own = temporary();
      const settings = [
        "[diff]\n\trelative = true\n\tnoprefix = true\n\tcontext = 0\n\twordRegex = .\n\tsubmodule = log",
        "[color]\n\tui = always\n\tdiff = always\n\tstatus = always",
        "[status]\n\tshowUntrackedFiles = no\n\tshowStash = true\n\tshort = true\n\tbranch = true",
        "[column]\n\tui = always",
        "",
      ];
      writeFileSync(join(own, ".gitconfig"), config + settings.join("\n"));
      const more = { HOME: own, XDG_CONFIG_HOME: own };
      const app = join(top, "app");
      const [listed, near, fresh] = await Promise.all([
        list(app, more),
        linesOf(app, "a.txt", "", more),
        linesOf(app, "b.txt", "", more),
      ]);
      expect(rows(listed)).toEqual([
        ["modified", "a.txt", null, 1, 1],
        ["untracked", "b.txt", null, 1, 0],
      ]);
      expect(near).toEqual(["@@ -2,7 +2,7 @@", " 2", " 3", " 4", "-5", "+five", " 6", " 7", " 8"]);
      expect(fresh).toEqual(["@@ -0,0 +1 @@", "+b"]);
    },
    SLOW,
  );

  test(
    "caps the list and the patch on the machine, and counts installed packages without listing them",
    async () => {
      const lines = Array.from({ length: 40_000 }, (_, index) => `line ${index}`);
      const top = repository({ "a.txt": "a\n", "long.txt": lines.join("\n") });
      const names = Array.from({ length: 2010 }, (_, index) => `gen/f${index}.txt`);
      write(top, {
        ...Object.fromEntries(names.map((name) => [name, "x\n"])),
        "a.txt": "b\n",
        "long.txt": lines.map((line) => `${line}!`).join("\n"),
        "app/node_modules/pkg/index.js": "x\n",
        "app/.venv/lib/site-packages/p.py": "x\n",
      });
      const smaller = PATCH_SCRIPT.replace("bigFileThreshold=16m", "bigFileThreshold=1k");
      const [listed, packages, long, large] = await Promise.all([
        list(top),
        list(join(top, "app", "node_modules", "pkg")),
        answer(PATCH_SCRIPT, [shellPath(top), "long.txt", ""]),
        answer(smaller, [shellPath(top), "long.txt", ""]),
      ]);
      expect(listed.split("\0").filter((field) => field.startsWith("? "))).toHaveLength(1998);
      const tree = parseWorktree(listed);
      expect(tree?.files).toHaveLength(500);
      expect(tree?.files.map((file) => file.path)).toContain("long.txt");
      expect(tree?.files.some((file) => /node_modules|site-packages/.test(file.path))).toBe(false);
      expect(tree?.more).toBe(2 + 2010 + 2 - 500);
      expect(rows(packages)).toEqual([["untracked", "index.js", null, 1, 0]]);

      const cut = parsePatch(long, "long.txt");
      expect(cut?.cut).toBe(true);
      expect(cut?.patch.length).toBeGreaterThan(399_000);
      expect(cut?.patch.length).toBeLessThanOrEqual(400_000);
      expect(cut?.patch.endsWith("\n")).toBe(true);
      expect(parsePatch(large, "long.txt")).toMatchObject({ binary: true, cut: false });
    },
    SLOW,
  );

  test(
    "a git that hangs is stopped, and what it did not say is never made up",
    async () => {
      const top = repository({ "a.txt": "a\n" });
      write(top, { "a.txt": "b\n", "new.txt": "n\n" });
      const bin = temporary();
      const standIn = 'case "$*" in *"$HANGS"*) sleep 30 ;; *) exec "$REAL_GIT" "$@" ;; esac';
      writeFileSync(join(bin, "git"), `#!/bin/sh\n${standIn}\n`);
      chmodSync(join(bin, "git"), 0o755);
      const hanging = (script: string, hangs: string, ...args: readonly string[]): Promise<string> =>
        answer(script.replace("timeout 15", "timeout 4"), [shellPath(top), ...args], {
          HANGS: hangs,
          REAL_GIT: git ?? "git",
          PATH: `${bin}${delimiter}${programs}`,
        });
      const started = performance.now();
      const [status, numbers, head, first, settings, compared, others] = await Promise.all([
        hanging(WORKTREE_SCRIPT, " status "),
        hanging(WORKTREE_SCRIPT, "--numstat"),
        hanging(WORKTREE_SCRIPT, "--verify HEAD"),
        hanging(WORKTREE_SCRIPT, "--is-inside-work-tree"),
        hanging(WORKTREE_SCRIPT, "--get-regexp"),
        hanging(PATCH_SCRIPT, "--quiet", "a.txt", ""),
        hanging(PATCH_SCRIPT, "ls-files", "new.txt", ""),
      ]);
      expect(performance.now() - started).toBeLessThan(25_000);
      const unsaid = [status, head, first, settings];
      expect(unsaid.map(parseWorktree)).toEqual([null, null, null, null]);
      expect([...unsaid, compared, others].map(worktreeRefusal)).toEqual(
        Array.from({ length: 6 }, () => "slow"),
      );
      expect(rows(numbers)).toEqual([
        ["modified", "a.txt", null, null, null],
        ["untracked", "new.txt", null, 1, 0],
      ]);
      expect([parsePatch(compared, "a.txt"), parsePatch(others, "new.txt")]).toEqual([null, null]);
    },
    SLOW,
  );

  test.skipIf(!linux)(
    "names with line breaks and quotes, links and changed rights work on Linux",
    async () => {
      const odd = "new\nline \"q\" 's' \\ \t.txt";
      const top = repository({ [odd]: "a\n", ":(top)*": "a\n", "*.txt": "a\n", "run.sh": "x\n" }, "a\nb 'c'");
      write(top, { [odd]: "b\n", ":(top)*": "b\n", "*.txt": "b\n", "fresh\n1.txt": "1\n2\n" });
      chmodSync(join(top, "run.sh"), 0o755);
      symlinkSync("/etc/hostname", join(top, "file link"));
      symlinkSync("/etc", join(top, "folder link"));
      const paths = [odd, ":(top)*", "*.txt", "fresh\n1.txt", "file link", "folder link", "run.sh"];
      const [listed, ...patches] = await Promise.all([list(top), ...paths.map((path) => patchOf(top, path))]);
      const found = new Map(rows(listed ?? "")?.map((row) => [row[1], row]));
      expect(paths.map((path) => found.get(path))).toEqual([
        ["modified", odd, null, 1, 1],
        ["modified", ":(top)*", null, 1, 1],
        ["modified", "*.txt", null, 1, 1],
        ["untracked", "fresh\n1.txt", null, 2, 0],
        ["untracked", "file link", null, null, null],
        ["untracked", "folder link", null, null, null],
        ["modified", "run.sh", null, 0, 0],
      ]);
      expect(found.size).toBe(paths.length);
      expect(patches.map((patch) => patch?.slice(patch.lastIndexOf("@@") + 3))).toEqual([
        "-a\n+b\n",
        "-a\n+b\n",
        "-a\n+b\n",
        "+1\n+2\n",
        "+/etc/hostname\n",
        "+/etc\n",
        expect.stringContaining("mode 100755\n"),
      ]);
    },
    SLOW,
  );
});
