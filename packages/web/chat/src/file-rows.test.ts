import { describe, expect, test } from "bun:test";
import type { ChangeState, Workspace } from "@apex-hub/protocol";
import type { ListedEntry, Listing } from "@apex-hub/protocol/explorer";
import { changeAt, listRows, marksIn, openFolders, pathOf } from "./file-rows";
import { lineMarks, linesOfText, plainDiff } from "./line-marks";

const tree = (files: Readonly<Record<string, ChangeState>>, name = ""): Workspace => ({
  folder: "shop",
  more: 0,
  repos: [
    {
      name,
      branch: "main",
      more: 0,
      inner: [],
      problem: null,
      files: Object.entries(files).map(([path, state]) => ({
        path,
        state,
        from: null,
        part: "work",
        added: 1,
        removed: 0,
      })),
    },
  ],
});
const listing = (folder: string, names: readonly string[], some: Partial<Listing> = {}): Listing => ({
  folder,
  state: "ok",
  more: 0,
  entries: names.map(
    (name): ListedEntry => ({
      name: name.replace(/\/$/, ""),
      kind: name.endsWith("/") ? "folder" : "file",
      link: false,
      ignored: name.startsWith("node_modules"),
    }),
  ),
  ...some,
});
const known = (...all: readonly Listing[]): ReadonlyMap<string, Listing> =>
  new Map(all.map((one) => [one.folder, one]));

describe("the files of the folder", () => {
  const listings = known(
    listing("", ["node_modules/", "src/", "README.md"]),
    listing("src", ["cart/", "app.ts"]),
    listing("src/cart", []),
  );
  const drawn = (open: readonly string[], changes: Workspace | null = null) =>
    listRows(listings, new Set(open), marksIn(changes)).map((row) =>
      "count" in row
        ? `${"  ".repeat(row.depth)}(${row.kind})`
        : `${"  ".repeat(row.depth)}${row.name}${row.open ? " open" : ""}${row.ignored ? " ~" : ""}${row.state === null ? "" : ` ${row.state}`}`,
    );

  test("stand below their folder once it is open and read", () => {
    expect(drawn([])).toEqual(["node_modules ~", "src", "README.md"]);
    expect(drawn(["src", "src/cart", "node_modules", "gone"])).toEqual([
      "node_modules ~",
      "src open",
      "  cart open",
      "    (empty)",
      "  app.ts",
      "README.md",
    ]);
  });

  test("carry the mark git gives them, and a folder the loudest mark inside it", () => {
    const changes = tree({ "src/app.ts": "modified", "src/cart/new.ts": "untracked", "README.md": "added" });
    expect(drawn(["src"], changes)).toEqual([
      "node_modules ~",
      "src open modified",
      "  cart untracked",
      "  app.ts modified",
      "README.md added",
    ]);
    const clash = tree({ "cart/a.ts": "conflict", "app.ts": "modified" }, "src");
    expect(drawn(["src"], clash).slice(1, 4)).toEqual([
      "src open conflict",
      "  cart conflict",
      "  app.ts modified",
    ]);
  });

  test("a folder that may not be opened or is cut says so", () => {
    const odd = known(listing("", ["a/"], { more: 3 }), listing("a", [], { state: "denied" }));
    expect(listRows(odd, new Set(["a"]), marksIn(null)).map(({ kind, depth }) => [kind, depth])).toEqual([
      ["folder", 0],
      ["denied", 1],
      ["more", 0],
    ]);
  });

  test("only what can be seen is read again", () => {
    expect(openFolders(listings, new Set(["src", "src/cart", "lib/deep"]))).toEqual(["", "src", "src/cart"]);
    expect(openFolders(listings, new Set(["src/cart"]))).toEqual([""]);
  });

  test("a changed file is found by its path from the folder of the session", () => {
    const changes = tree({ "app/a.ts": "modified" }, "api");
    const found = changeAt(changes, "api/app/a.ts");
    expect([found?.repo, found?.file.path]).toEqual(["api", "app/a.ts"]);
    expect(found === null ? null : pathOf(found)).toBe("api/app/a.ts");
    expect([changeAt(changes, "app/a.ts"), changeAt(null, "a")]).toEqual([null, null]);
  });
});

describe("the marks beside the lines", () => {
  test("tell new, changed and deleted lines apart, at the lines as they are now", () => {
    const patch = `--- a/a.ts
+++ b/a.ts
@@ -1,3 +1,4 @@
 one
+two
 three
-four
+FOUR
@@ -10,3 +11,2 @@
 ten
-eleven
 twelve
@@ -20,2 +20,3 @@
-twenty
+TWENTY
+more
 last
`;
    expect(lineMarks(patch)).toEqual([
      { tone: "added", from: 2, lines: 1 },
      { tone: "changed", from: 4, lines: 1 },
      { tone: "deleted", from: 12, lines: 0 },
      { tone: "changed", from: 20, lines: 2 },
    ]);
    expect(lineMarks("")).toEqual([]);
  });

  test("a text becomes lines without its last break and without Windows line ends", () => {
    expect(linesOfText("a\r\nb\r\n")).toEqual(["a", "b"]);
    expect(linesOfText("a\nb")).toEqual(["a", "b"]);
    expect(linesOfText("")).toEqual([""]);
    expect(linesOfText("a\n\u0007b\n")).toEqual(["a", "\u2407b"]);
  });

  test("a very long file is drawn up to a limit and says what is left", () => {
    const long = plainDiff(Array.from({ length: 20_010 }, (_, at) => String(at)));
    expect([long.now.length, long.left, long.digits]).toEqual([20_000, 10, 5]);
  });
});
