import { describe, expect, test } from "bun:test";
import type { ChangedFile, ChangeState } from "@apex-hub/protocol";
import { fileIcon, folderIcon, loadIcons } from "./file-icons";
import icons from "./file-icons.json";
import { treeRows } from "./file-tree";

await loadIcons();

const file = (path: string, state: ChangeState = "modified"): ChangedFile => ({
  path,
  from: null,
  state,
  part: "work",
  added: 1,
  removed: 0,
});
const drawn = (files: readonly ChangedFile[], closed: readonly string[] = []) =>
  treeRows(files, (folder) => closed.includes(folder)).map((row) =>
    row.kind === "file"
      ? `${"  ".repeat(row.depth)}${row.file.path.split("/").at(-1)}`
      : `${"  ".repeat(row.depth)}${row.open ? "v" : ">"} ${row.name} (${row.state})`,
  );

describe("changed files in their folders", () => {
  test("folders come first, and one that holds only a folder shares its line", () => {
    const files = [
      file("z.md"),
      file("packages/web/chat/src/rows.tsx"),
      file("packages/web/chat/src/chat10.ts"),
      file("packages/web/chat/src/chat9.ts"),
      file("packages/core/transcript/src/present.ts"),
      file("apps/web/a.ts"),
      file("apps/b.ts"),
    ];
    expect(drawn(files)).toEqual([
      "v apps (modified)",
      "  v web (modified)",
      "    a.ts",
      "  b.ts",
      "v packages (modified)",
      "  v core/transcript/src (modified)",
      "    present.ts",
      "  v web/chat/src (modified)",
      "    chat9.ts",
      "    chat10.ts",
      "    rows.tsx",
      "z.md",
    ]);
    expect(drawn(files, ["packages", "apps/web"])).toEqual([
      "v apps (modified)",
      "  > web (modified)",
      "  b.ts",
      "> packages (modified)",
      "z.md",
    ]);
    expect(drawn([])).toEqual([]);
  });

  test("a folder shows the state that needs the most care below it", () => {
    const files = [
      file("a/x/one.ts", "added"),
      file("a/x/two.ts", "untracked"),
      file("a/y/three.ts", "deleted"),
      file("a/z/four.ts", "conflict"),
    ];
    expect(drawn(files).filter((row) => row.includes("("))).toEqual([
      "v a (conflict)",
      "  v x (untracked)",
      "  v y (modified)",
      "  v z (conflict)",
    ]);
  });

  test("files and folders named like a part of an object are only names", () => {
    expect(drawn([file("__proto__/constructor/toString"), file("__proto__/a")])).toEqual([
      "v __proto__ (modified)",
      "  v constructor (modified)",
      "    toString",
      "  a",
    ]);
    expect([fileIcon("constructor"), fileIcon("x.toString"), folderIcon("__proto__", false)]).toEqual([
      "file",
      "file",
      "folder",
    ]);
  });
});

describe("the icons of files", () => {
  test("follow the name, then the ending, the longer one first", () => {
    const wanted = {
      "a/b.py": "python",
      "x.test.ts": "test-ts",
      "x.ts": "typescript",
      "x.d.ts": "typescript-def",
      "Main.TSX": "react_ts",
      "docker-compose.yml": "docker",
      "docker-compose.shared.yml": "docker",
      "compose.prod.yaml": "docker",
      "Dockerfile.dev": "docker",
      ".env.local": "tune",
      "package.json": "nodejs",
      "tsconfig.base.json": "json",
      "Oyun.cs": "csharp",
      "no-ending": "file",
      "strange.zzz": "file",
    };
    expect(Object.keys(wanted).map((name) => fileIcon(name))).toEqual(Object.values(wanted));
    expect([
      folderIcon("web/chat/src", true),
      folderIcon("web/chat/src", false),
      folderIcon("abc", true),
    ]).toEqual(["folder-src-open", "folder-src", "folder-open"]);
  });

  test("every name in the table has its drawing, and the drawings hold nothing that runs or loads", () => {
    const drawings = new Set([...icons.sprite.matchAll(/<symbol id="fi-([^"]+)"/g)].map(([, name]) => name));
    const folders = Object.values(icons.folders).flatMap((name) => [name, `${name}-open`]);
    const named = [...Object.values(icons.files), ...Object.values(icons.endings), ...folders];
    expect([...named, "file", "folder", "folder-open"].filter((name) => !drawings.has(name))).toEqual([]);
    expect(icons.sprite).not.toMatch(/<script|<style|<image|<foreignObject|\son\w+=|(?:href|src)="(?!#)/i);
  });
});
