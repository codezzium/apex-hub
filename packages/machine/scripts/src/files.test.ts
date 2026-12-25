import { afterAll, describe, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  cleanName,
  FILE_EXIT,
  FILE_NAME_BYTES,
  fileFailure,
  parseRemovedFiles,
  parseSavedFile,
  REMOVE_FILES_SCRIPT,
  removeFilesCommand,
  SAVE_FILE_SCRIPT,
  saveFileCommand,
  storedName,
} from "./files";

const shell = Bun.which("sh");
const linux = process.platform === "linux";
const root = process.getuid?.() === 0;
const made: string[] = [];
const ID = "0a1b2c3d-1111-4111-8111-000000000001";
const SESSION = "s_ayse1";

afterAll(() => {
  for (const dir of made) {
    if (linux) {
      Bun.spawnSync(["chmod", "-R", "u+rwX", dir]);
    }
    rmSync(dir, { recursive: true, force: true });
  }
});

function project(name = "project"): string {
  const dir = mkdtempSync(join(tmpdir(), "apex-files-"));
  made.push(dir);
  mkdirSync(join(dir, name));
  return join(dir, name);
}

function shellPath(native: string): string {
  const unix = native.replaceAll("\\", "/");
  const drive = /^([A-Za-z]):\//.exec(unix);
  return drive?.[1] === undefined ? unix : `/${drive[1].toLowerCase()}/${unix.slice(3)}`;
}

interface Answer {
  readonly code: number;
  readonly stdout: string;
}

async function run(
  script: string,
  args: readonly string[],
  input: Uint8Array | string = "",
  env: Record<string, string> = {},
): Promise<Answer> {
  const child = Bun.spawn([shell ?? "sh", "-c", script, "apex", ...args], {
    env: { ...process.env, ...env },
    stdin: typeof input === "string" ? Buffer.from(input) : input,
    stdout: "pipe",
    stderr: "ignore",
  });
  const [stdout, code] = await Promise.all([new Response(child.stdout).text(), child.exited]);
  return { code, stdout };
}

const save = (
  cwd: string,
  name: string,
  content: Uint8Array | string,
  size = Buffer.byteLength(content),
  sessionId = SESSION,
): Promise<Answer> => run(SAVE_FILE_SCRIPT, [shellPath(cwd), sessionId, name, String(size)], content);

const remove = (cwd: string, sessionId = SESSION): Promise<Answer> =>
  run(REMOVE_FILES_SCRIPT, [shellPath(cwd), sessionId]);

const folderOf = (cwd: string, sessionId = SESSION): string => join(cwd, ".tmp", "apex-hub", sessionId);

const modeOf = (path: string): string => (statSync(path).mode & 0o7777).toString(8);

describe("clean names", () => {
  test("keep letters, digits, dots, dashes and the extension, whatever the language", () => {
    expect(
      [
        "report.pdf",
        "Çalışma Raporu (son).pdf",
        "C:\\Users\\selin\\Şube ğüıöç.docx",
        "/etc/../passwd",
        "folder/",
        "a\nb\u0000c.txt",
        "$(rm -rf ~).sh",
        "resume\u0301.pdf",
        "写真 1.png",
        "..",
        ".env",
        "-rf",
        "---",
        "",
        "🙂.png",
        "tar.gz",
        "\ud800.txt",
        " - .pdf",
        "a.",
        "🙂.p n\u0000g",
      ].map(cleanName),
    ).toEqual([
      "report.pdf",
      "Çalışma-Raporu-son-.pdf",
      "Şube-ğüıöç.docx",
      "passwd",
      "folder",
      "a-b-c.txt",
      "rm--rf-.sh",
      "resum\u00e9.pdf",
      "写真-1.png",
      "file",
      "env",
      "rf",
      "file",
      "file",
      "file.png",
      "tar.gz",
      "file.txt",
      "file.pdf",
      "a.",
      "file.p-n-g",
    ]);
  });

  test("have at most 100 bytes, are never cut inside a letter, and keep their extension", () => {
    const long = cleanName(`${"ğ".repeat(300)}.pdf`);
    expect(long).toBe(`${"ğ".repeat(48)}.pdf`);
    expect(cleanName(`x${"ğ".repeat(300)}.pdf`)).toBe(`x${"ğ".repeat(47)}.pdf`);
    const wide = cleanName(`${"𠮷".repeat(80)}.txt`);
    expect(wide).toBe(`${"𠮷".repeat(24)}.txt`);
    for (const name of [long, wide, cleanName("a".repeat(500)), cleanName(`a.${"b".repeat(500)}`)]) {
      expect(Buffer.byteLength(name)).toBeLessThanOrEqual(FILE_NAME_BYTES);
      expect(name.isWellFormed()).toBe(true);
    }
  });

  test("a stored name starts with the id, so it is never an instruction file", () => {
    expect(storedName(ID, "CLAUDE.md")).toBe("0a1b2c3d-CLAUDE.md");
    expect(storedName(ID, "../.claude/settings.json")).toBe("0a1b2c3d-settings.json");
    expect(() => storedName("x", "a.pdf")).toThrow("invalid file id");
  });
});

describe("file commands", () => {
  test("take the folder, session, name and size as quoted arguments only", () => {
    const command = saveFileCommand({
      cwd: "~/it's here",
      sessionId: SESSION,
      name: "0a1b2c3d-a.pdf",
      size: 12,
    });
    expect(command.endsWith(` apex '~/it'\\''s here' '${SESSION}' '0a1b2c3d-a.pdf' '12'`)).toBe(true);
    expect(removeFilesCommand("/srv/app", SESSION).endsWith(` apex '/srv/app' '${SESSION}'`)).toBe(true);
    for (const script of [SAVE_FILE_SCRIPT, REMOVE_FILES_SCRIPT]) {
      expect(script).not.toContain("\r");
      expect(script).not.toContain("[[");
      expect(script).not.toContain("$'");
      expect(script).not.toMatch(/(^|[;{\s])local\s+[A-Za-z_]/m);
    }
  });

  test("refuse a folder, session, name or size that cannot be right", () => {
    const file = { cwd: "/srv/app", sessionId: SESSION, name: "0a1b2c3d-a.pdf", size: 1 };
    for (const bad of [
      { ...file, cwd: "app" },
      { ...file, cwd: "~selin/app" },
      { ...file, sessionId: "../x" },
      { ...file, sessionId: "" },
      { ...file, name: "" },
      { ...file, name: "a/b" },
      { ...file, name: ".hidden" },
      { ...file, name: "-rf" },
      { ...file, size: -1 },
      { ...file, size: 1.5 },
    ]) {
      expect(() => saveFileCommand(bad)).toThrow();
    }
    expect(() => removeFilesCommand("/srv/app", "..")).toThrow("invalid session id");
    expect(() => removeFilesCommand("/srv/app", SESSION, ["a.txt", "../b"])).toThrow("invalid file name");
    expect(() => removeFilesCommand("srv", SESSION)).toThrow("must be absolute");
  });

  test("answers are read past any noise, and a path that is not the asked one is refused", () => {
    const file = { sessionId: SESSION, name: "0a1b2c3d-a.pdf" };
    const path = `/srv/a b/.tmp/apex-hub/${SESSION}/0a1b2c3d-a.pdf`;
    const answer = (value: string): string => `welcome\n\0/apex-files\0saved\0${value}\0/end\0`;
    expect(parseSavedFile(`x\0${answer(path)}`, file)).toBe(path);
    for (const bad of [
      "",
      "nothing",
      `/apex-files\0saved\0${path}\0`,
      "/apex-files\0gone\0/end\0",
      answer(`/srv/x/${file.name}`),
      answer(path.slice(1)),
      answer(`/srv/a\nb/.tmp/apex-hub/${SESSION}/${file.name}`),
      answer(path.replace(SESSION, "s_other")),
    ]) {
      expect(parseSavedFile(bad, file)).toBeNull();
    }
    expect(parseRemovedFiles("noise\0/apex-files\0removed\0/end\0")).toBe("removed");
    expect(parseRemovedFiles("/apex-files\0gone\0/end\0")).toBe("gone");
    expect(parseRemovedFiles("/apex-files\0other\0/end\0")).toBeNull();
  });

  test("every way to fail has its own readable reason, and only a cut transfer is worth another try", () => {
    const { badArguments, ...codes } = FILE_EXIT;
    const failures = Object.values(codes).map(fileFailure);
    expect(failures.map((failure) => failure.reason)).toEqual([
      "folder_missing",
      "unsafe",
      "read_only",
      "disk_full",
      "cut",
    ]);
    expect(new Set(failures.map((failure) => failure.message)).size).toBe(5);
    expect(failures.filter((failure) => failure.retry).map((failure) => failure.reason)).toEqual(["cut"]);
    expect([null, 255, badArguments].map((code) => fileFailure(code).reason)).toEqual([
      "no_answer",
      "no_answer",
      "no_answer",
    ]);
  });
});

describe.skipIf(shell === null)("saving a file under sh", () => {
  test("puts the bytes in the session's folder, answers with the path and hides the folder from git", async () => {
    const cwd = project("Müşteri dosyaları ' $(x)");
    const name = storedName(ID, "Çalışma Raporu ğüşıöç.pdf");
    const content = crypto.getRandomValues(new Uint8Array(60_000));
    const answer = await save(cwd, name, content);
    expect(answer.code).toBe(0);
    const path = parseSavedFile(answer.stdout, { sessionId: SESSION, name });
    expect(path?.endsWith(`/Müşteri dosyaları ' $(x)/.tmp/apex-hub/${SESSION}/${name}`)).toBe(true);
    expect(Buffer.compare(readFileSync(join(folderOf(cwd), name)), content)).toBe(0);
    expect(readFileSync(join(cwd, ".tmp", "apex-hub", ".gitignore"), "utf8")).toBe("*\n");
    expect(readdirSync(join(cwd, ".tmp")).sort()).toEqual(["apex-hub"]);
    expect(readdirSync(join(cwd, ".tmp", "apex-hub")).sort()).toEqual([".gitignore", SESSION]);
    expect(readdirSync(folderOf(cwd))).toEqual([name]);
  });

  test("reads ~ as the home folder, and an empty file is a file", async () => {
    const home = project("shop");
    const env = { HOME: shellPath(join(home, "..")) };
    const name = storedName(ID, "empty.txt");
    const answer = await run(SAVE_FILE_SCRIPT, ["~/shop", SESSION, name, "0"], "", env);
    expect(answer.code).toBe(0);
    expect(readFileSync(join(folderOf(home), name))).toHaveLength(0);
    const gone = await run(REMOVE_FILES_SCRIPT, ["~/shop", SESSION], "", env);
    expect(parseRemovedFiles(gone.stdout)).toBe("removed");
  });

  test("takes away only the files it is told, and none outside the session's folder", async () => {
    const cwd = project();
    for (const name of ["0a1b2c3d-a.txt", "0a1b2c3d-b.txt", "0a1b2c3d-c.txt"]) {
      await save(cwd, name, "a");
    }
    writeFileSync(join(cwd, "0a1b2c3d-a.txt"), "mine");
    const names = ["0a1b2c3d-a.txt", "0a1b2c3d-c.txt", "0a1b2c3d-gone.txt"];
    const answer = await run(REMOVE_FILES_SCRIPT, [shellPath(cwd), SESSION, ...names]);
    expect([answer.code, parseRemovedFiles(answer.stdout)]).toEqual([0, "removed"]);
    expect(readdirSync(folderOf(cwd))).toEqual(["0a1b2c3d-b.txt"]);
    expect(readFileSync(join(cwd, "0a1b2c3d-a.txt"), "utf8")).toBe("mine");
    const outside = await run(REMOVE_FILES_SCRIPT, [shellPath(cwd), SESSION, "../../../0a1b2c3d-a.txt"]);
    expect(outside.code).toBe(FILE_EXIT.badArguments);
    expect(readdirSync(folderOf(cwd))).toEqual(["0a1b2c3d-b.txt"]);
  });

  test("leaves what is already in .tmp alone and puts its own ignore file right again", async () => {
    const cwd = project();
    mkdirSync(join(cwd, ".tmp", "apex-hub"), { recursive: true });
    writeFileSync(join(cwd, ".gitignore"), "dist\n");
    writeFileSync(join(cwd, ".tmp", "notes.txt"), "mine");
    writeFileSync(join(cwd, ".tmp", "apex-hub", ".gitignore"), "*\n!*.pdf\n");
    expect((await save(cwd, "0a1b2c3d-a.txt", "a")).code).toBe(0);
    expect(readFileSync(join(cwd, ".gitignore"), "utf8")).toBe("dist\n");
    expect(readFileSync(join(cwd, ".tmp", "notes.txt"), "utf8")).toBe("mine");
    expect(readFileSync(join(cwd, ".tmp", "apex-hub", ".gitignore"), "utf8")).toBe("*\n");
    expect(readdirSync(join(cwd, ".tmp", "apex-hub")).sort()).toEqual([".gitignore", SESSION]);
  });

  test("data that ends early or runs over leaves nothing behind", async () => {
    const cwd = project();
    for (const size of [6, 4]) {
      const answer = await save(cwd, "0a1b2c3d-a.txt", "12345", size);
      expect(answer).toEqual({ code: FILE_EXIT.cut, stdout: "" });
      expect(readdirSync(folderOf(cwd))).toEqual([]);
    }
    expect((await save(cwd, "0a1b2c3d-a.txt", "12345")).code).toBe(0);
    expect((await save(cwd, "0a1b2c3d-a.txt", "123", 9)).code).toBe(FILE_EXIT.cut);
    expect(readFileSync(join(folderOf(cwd), "0a1b2c3d-a.txt"), "utf8")).toBe("12345");
    expect(readdirSync(folderOf(cwd))).toEqual(["0a1b2c3d-a.txt"]);
  });

  test("a second try answers the same, keeps a whole file and replaces one that is not", async () => {
    const cwd = project();
    const name = "0a1b2c3d-a.txt";
    const first = await save(cwd, name, "hello");
    const file = join(folderOf(cwd), name);
    utimesSync(file, 1000, 1000);
    expect(await save(cwd, name, "hello")).toEqual(first);
    expect(statSync(file).mtimeMs).toBe(1_000_000);
    writeFileSync(file, "hel");
    expect(await save(cwd, name, "hello")).toEqual(first);
    expect(readFileSync(file, "utf8")).toBe("hello");
  });

  test("tries in parallel all end well and leave one whole file", async () => {
    const cwd = project();
    const content = crypto.getRandomValues(new Uint8Array(200_000));
    const same = await Promise.all(Array.from({ length: 4 }, () => save(cwd, "0a1b2c3d-a.bin", content)));
    expect(same.map((answer) => answer.code)).toEqual([0, 0, 0, 0]);
    expect(new Set(same.map((answer) => answer.stdout)).size).toBe(1);
    const other = await Promise.all(["b", "c"].map((name) => save(cwd, `0a1b2c3d-${name}.bin`, content)));
    expect(other.map((answer) => answer.code)).toEqual([0, 0]);
    expect(readdirSync(folderOf(cwd)).sort()).toEqual(["0a1b2c3d-a.bin", "0a1b2c3d-b.bin", "0a1b2c3d-c.bin"]);
    expect(Buffer.compare(readFileSync(join(folderOf(cwd), "0a1b2c3d-a.bin")), content)).toBe(0);
  });

  test("old leftovers of a killed transfer are cleared, new ones are not", async () => {
    const cwd = project();
    mkdirSync(folderOf(cwd), { recursive: true });
    for (const name of [".part.old", ".part.new"]) {
      writeFileSync(join(folderOf(cwd), name), "x");
    }
    utimesSync(join(folderOf(cwd), ".part.old"), 1000, 1000);
    expect((await save(cwd, "0a1b2c3d-a.txt", "a")).code).toBe(0);
    expect(readdirSync(folderOf(cwd)).sort()).toEqual([".part.new", "0a1b2c3d-a.txt"]);
  });

  test("a folder that is missing, or a file in its way, is told apart", async () => {
    const cwd = project();
    expect((await save(join(cwd, "nowhere"), "0a1b2c3d-a.txt", "a")).code).toBe(FILE_EXIT.folderMissing);
    writeFileSync(join(cwd, ".tmp"), "a file");
    expect((await save(cwd, "0a1b2c3d-a.txt", "a")).code).toBe(FILE_EXIT.readOnly);
    expect(readFileSync(join(cwd, ".tmp"), "utf8")).toBe("a file");
  });

  test("arguments are checked again on the machine", async () => {
    const cwd = shellPath(project());
    for (const args of [
      [],
      [cwd],
      ["srv", SESSION, "a.txt", "1"],
      [cwd, "..", "a.txt", "1"],
      [cwd, "a/b", "a.txt", "1"],
      [cwd, SESSION, "../a.txt", "1"],
      [cwd, SESSION, ".gitignore", "1"],
      [cwd, SESSION, "-a", "1"],
      [cwd, SESSION, "a.txt", "1 -o 1"],
      [cwd, SESSION, "a.txt"],
    ]) {
      expect((await run(SAVE_FILE_SCRIPT, args, "a")).code).toBe(FILE_EXIT.badArguments);
    }
    for (const args of [[], [cwd], [cwd, ".."], [cwd, "."], [cwd, "a/../.."], ["srv", SESSION]]) {
      expect((await run(REMOVE_FILES_SCRIPT, args)).code).toBe(FILE_EXIT.badArguments);
    }
    expect(existsSync(join(cwd, ".tmp"))).toBe(false);
  });
});

describe.skipIf(shell === null)("removing a session's files under sh", () => {
  test("takes the session's folder and nothing else", async () => {
    const cwd = project("with space ğ");
    await save(cwd, "0a1b2c3d-a.txt", "a");
    await save(cwd, "0a1b2c3d-b.txt", "b", 1, "s_mert1");
    writeFileSync(join(cwd, ".tmp", "notes.txt"), "mine");
    mkdirSync(join(folderOf(cwd), "made", "by claude"), { recursive: true });
    const answer = await remove(cwd);
    expect(answer.code).toBe(0);
    expect(parseRemovedFiles(answer.stdout)).toBe("removed");
    expect(readdirSync(join(cwd, ".tmp", "apex-hub")).sort()).toEqual([".gitignore", "s_mert1"]);
    expect(readdirSync(folderOf(cwd, "s_mert1"))).toEqual(["0a1b2c3d-b.txt"]);
    expect(readFileSync(join(cwd, ".tmp", "notes.txt"), "utf8")).toBe("mine");
    expect(parseRemovedFiles((await remove(cwd)).stdout)).toBe("gone");
  });

  test("a project, .tmp or session folder that is not there counts as gone, and nothing is made", async () => {
    const cwd = project();
    expect(parseRemovedFiles((await remove(join(cwd, "nowhere"))).stdout)).toBe("gone");
    expect(parseRemovedFiles((await remove(cwd)).stdout)).toBe("gone");
    mkdirSync(join(cwd, ".tmp"));
    expect(parseRemovedFiles((await remove(cwd)).stdout)).toBe("gone");
    expect(readdirSync(join(cwd, ".tmp"))).toEqual([]);
  });
});

describe.skipIf(!linux || shell === null)("saving and removing on Linux", () => {
  test("the session's folder and files are private, the folders above have the project's mode", async () => {
    for (const mode of [0o755, 0o775, 0o700]) {
      const cwd = project();
      chmodSync(cwd, mode);
      await save(cwd, "0a1b2c3d-a.txt", "a");
      const own = mode.toString(8);
      expect([
        modeOf(join(cwd, ".tmp")),
        modeOf(join(cwd, ".tmp", "apex-hub")),
        modeOf(join(cwd, ".tmp", "apex-hub", ".gitignore")),
        modeOf(folderOf(cwd)),
        modeOf(join(folderOf(cwd), "0a1b2c3d-a.txt")),
      ]).toEqual([own, own, "644", "700", "600"]);
    }
    const loose = project();
    mkdirSync(folderOf(loose), { recursive: true, mode: 0o777 });
    chmodSync(folderOf(loose), 0o777);
    await save(loose, "0a1b2c3d-a.txt", "a");
    expect(modeOf(folderOf(loose))).toBe("700");
  });

  test("a link planted at any level is refused for saving and for removing, and nothing goes through it", async () => {
    for (const parts of [[".tmp"], [".tmp", "apex-hub"], [".tmp", "apex-hub", SESSION]]) {
      const cwd = project();
      const outside = join(cwd, "..", "outside");
      mkdirSync(join(outside, "apex-hub", SESSION), { recursive: true });
      mkdirSync(join(outside, SESSION), { recursive: true });
      const keep = [
        join(outside, "keep.txt"),
        join(outside, SESSION, "keep.txt"),
        join(outside, "apex-hub", SESSION, "keep.txt"),
      ];
      for (const file of keep) {
        writeFileSync(file, "keep");
      }
      mkdirSync(join(cwd, ...parts.slice(0, -1)), { recursive: true });
      symlinkSync(outside, join(cwd, ...parts));
      expect((await save(cwd, "0a1b2c3d-a.txt", "a")).code).toBe(FILE_EXIT.unsafe);
      expect((await remove(cwd)).code).toBe(FILE_EXIT.unsafe);
      expect(keep.every((file) => existsSync(file))).toBe(true);
      expect(readdirSync(outside).sort()).toEqual(["apex-hub", "keep.txt", SESSION]);
      expect(readdirSync(join(outside, SESSION))).toEqual(["keep.txt"]);
    }
  });

  test("links at the ignore file and at the file's own name are replaced, not followed", async () => {
    const cwd = project();
    const outside = join(cwd, "..", "outside.txt");
    writeFileSync(outside, "*\n");
    mkdirSync(folderOf(cwd), { recursive: true });
    symlinkSync(outside, join(cwd, ".tmp", "apex-hub", ".gitignore"));
    symlinkSync(outside, join(folderOf(cwd), "0a1b2c3d-a.txt"));
    expect((await save(cwd, "0a1b2c3d-a.txt", "ab")).code).toBe(0);
    expect(readFileSync(outside, "utf8")).toBe("*\n");
    expect(statSync(join(folderOf(cwd), "0a1b2c3d-a.txt")).isFile()).toBe(true);
    expect(readFileSync(join(folderOf(cwd), "0a1b2c3d-a.txt"), "utf8")).toBe("ab");
  });

  test("a project reached through a link gets the file, and the answer names the real folder", async () => {
    const cwd = project();
    const link = join(cwd, "..", "link");
    symlinkSync(cwd, link);
    const answer = await save(link, "0a1b2c3d-a.txt", "a");
    expect(parseSavedFile(answer.stdout, { sessionId: SESSION, name: "0a1b2c3d-a.txt" })).toBe(
      join(folderOf(cwd), "0a1b2c3d-a.txt"),
    );
  });

  test("links inside the session's folder are removed without touching what they point to", async () => {
    const cwd = project();
    const outside = join(cwd, "..", "outside");
    mkdirSync(outside);
    writeFileSync(join(outside, "keep.txt"), "keep");
    await save(cwd, "0a1b2c3d-a.txt", "a");
    symlinkSync(outside, join(folderOf(cwd), "there"));
    expect(parseRemovedFiles((await remove(cwd)).stdout)).toBe("removed");
    expect(readFileSync(join(outside, "keep.txt"), "utf8")).toBe("keep");
  });

  test.skipIf(root)("a folder that cannot be written says so, before and after its first use", async () => {
    const cwd = project();
    chmodSync(cwd, 0o555);
    expect((await save(cwd, "0a1b2c3d-a.txt", "a")).code).toBe(FILE_EXIT.readOnly);
    expect(readdirSync(cwd)).toEqual([]);
    chmodSync(cwd, 0o755);
    await save(cwd, "0a1b2c3d-a.txt", "a");
    chmodSync(join(cwd, ".tmp", "apex-hub"), 0o555);
    expect((await remove(cwd)).code).toBe(FILE_EXIT.readOnly);
    expect((await save(cwd, "0a1b2c3d-b.txt", "b", 1, "s_new")).code).toBe(FILE_EXIT.readOnly);
  });
});
