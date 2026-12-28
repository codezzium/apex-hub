import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FOLDER_LIMIT, FOLDERS_SCRIPT, isFolderRequest, parseFolders } from "./folders";

const shell = Bun.which("sh");
const made: string[] = [];

afterAll(() => {
  for (const dir of made) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function run(home: string, path: string): string {
  const result = Bun.spawnSync([shell ?? "sh", "-c", FOLDERS_SCRIPT, "apex", path], {
    env: { ...process.env, HOME: home },
  });
  return result.stdout.toString();
}

function shellPath(native: string): string {
  const unix = native.replaceAll("\\", "/");
  const drive = /^([A-Za-z]):\//.exec(unix);
  return drive?.[1] === undefined ? unix : `/${drive[1].toLowerCase()}/${unix.slice(3)}`;
}

describe("folder listing script", () => {
  test("stays POSIX and only takes the path as an argument", () => {
    expect(FOLDERS_SCRIPT).not.toContain("\r");
    expect(FOLDERS_SCRIPT).not.toContain("[[");
    expect(FOLDERS_SCRIPT).not.toContain("$'");
    expect(FOLDERS_SCRIPT.startsWith("p=$1\n")).toBe(true);
  });

  test("only absolute or home paths are asked for", () => {
    expect(["~", "~/x", "/", "/srv/a b"].map(isFolderRequest)).toEqual([true, true, true, true]);
    expect(["", "x", "./x", "~x", "/a\0b", `/${"a".repeat(4096)}`].map(isFolderRequest)).toEqual([
      false,
      false,
      false,
      false,
      false,
      false,
    ]);
  });

  test.skipIf(process.platform !== "win32")("the root of a Windows machine offers its drives", () => {
    const listing = parseFolders(run(tmpdir(), "/"));
    expect(listing?.folders).toContain("c");
    expect(listing?.folders.some((name) => name.includes("."))).toBe(false);
  });

  test("parses folders, sorts them without case and ignores anything after the end", () => {
    const listing = parseFolders(
      [
        "noise",
        "/apex-folders",
        "/home/dev",
        "ok",
        "/home/dev",
        "b",
        "A",
        ".git",
        "a/b",
        "/end",
        "4",
        "",
      ].join("\0"),
    );
    expect(listing).toEqual({
      home: "/home/dev",
      status: "ok",
      path: "/home/dev",
      folders: [".git", "A", "b"],
      total: 4,
    });
    const many = Array.from({ length: 5000 }, (_, index) => `folder-${index}`);
    const flood = parseFolders(["/apex-folders", "/h", "ok", "/h", ...many, "/end", "5000", ""].join("\0"));
    expect(flood?.folders).toHaveLength(500);
    expect(flood?.total).toBe(5000);
    expect(parseFolders("nothing here")).toBeNull();
    expect(parseFolders(["/apex-folders", "/h", "weird", "/h", "/end", "0"].join("\0"))).toBeNull();
  });

  test.skipIf(shell === null)(
    "lists real folders, falls back to the nearest parent and caps the list",
    () => {
      const home = mkdtempSync(join(tmpdir(), "apex-folders-"));
      made.push(home);
      for (const name of ["shop", "Api", ".hidden", "with space"]) {
        mkdirSync(join(home, name));
      }
      writeFileSync(join(home, "file.txt"), "x");
      const top = parseFolders(run(shellPath(home), "~"));
      expect(top?.status).toBe("ok");
      expect(top?.folders).toEqual([".hidden", "Api", "shop", "with space"]);
      expect(top?.path).toBe(top?.home);

      const moved = parseFolders(run(shellPath(home), "~/shop/not/there"));
      expect(moved?.status).toBe("moved");
      expect(moved?.path.endsWith("/shop")).toBe(true);
      expect(moved?.folders).toEqual([]);

      const many = join(home, "many");
      mkdirSync(many);
      for (let index = 0; index < FOLDER_LIMIT + 3; index++) {
        mkdirSync(join(many, `d${index}`));
      }
      const capped = parseFolders(run(shellPath(home), "~/many"));
      expect(capped?.folders).toHaveLength(FOLDER_LIMIT);
      expect(capped?.total).toBe(FOLDER_LIMIT + 3);
    },
  );
});
