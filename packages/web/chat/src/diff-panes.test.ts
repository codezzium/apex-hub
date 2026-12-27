import { describe, expect, test } from "bun:test";
import { createI18n } from "@apex-hub/web-kit";
import { CHANGES_PANEL_STRINGS } from "./changes-panel-strings";
import { diffOf } from "./diff-blocks";
import { guidesOf, indentOf, type Pane, panesOf, stretchesOf } from "./diff-panes";

const i18n = createI18n("en");
i18n.add("chat", "en", CHANGES_PANEL_STRINGS.en);

function panes(patch: string, sides: readonly Pane["side"][], opened: readonly number[] = []) {
  const diff = diffOf(patch);
  if (diff === null) {
    throw new Error("no change");
  }
  return panesOf(i18n, diff.blocks, new Set(opened), sides, diff.digits, { old: [], now: [] });
}
const drawn = (pane: Pane | undefined) =>
  pane?.sections.flatMap(({ parts }) =>
    parts.flatMap((part) =>
      part.kind === "lines"
        ? part.lines.map(({ numbers, text }) => `${numbers}|${text}`)
        : [part.kind === "void" ? `void ${part.count}` : part.text],
    ),
  );
const PATCH = "@@ -9,4 +9,5 @@\n a\n-b\n+B\n+C\n d\n-e\n";

describe("the two sides of a change", () => {
  test("stay level: what one side lacks is empty room on it", () => {
    const [old, now] = panes(PATCH, ["old", "now"]);
    expect(drawn(old)).toEqual(["8 unchanged lines", " 9 |a", "10−|b", "void 1", "11 |d", "12−|e"]);
    expect(drawn(now)).toEqual(["8 unchanged lines", " 9 |a", "10+|B", "11+|C", "12 |d", "void 1"]);
  });

  test("in one column both numbers stand before the line", () => {
    expect(drawn(panes(PATCH, ["both"])[0])).toEqual([
      "8 unchanged lines",
      " 9  9 |a",
      "10   −|b",
      "   10+|B",
      "   11+|C",
      "11 12 |d",
      "12   −|e",
    ]);
  });

  test("a new and a deleted file have one side with its own numbers", () => {
    expect(drawn(panes("@@ -0,0 +1,2 @@\n+a\n+b\n", ["now"])[0])).toEqual(["1+|a", "2+|b"]);
    expect(drawn(panes("@@ -1 +0,0 @@\n-a\n", ["old"])[0])).toEqual(["1−|a"]);
  });

  test("the marks beside the scroll bar stand where their lines are", () => {
    const { lines, stretches } = stretchesOf(panes(PATCH, ["old", "now"]));
    expect(lines).toBe(6.5);
    expect(stretches.map(({ tone, from, to }) => [tone, from, to])).toEqual([
      ["-", 2.5, 3.5],
      ["-", 5.5, 6.5],
      ["+", 2.5, 4.5],
    ]);
  });
});

describe("the lines that show how deep code is", () => {
  test("the step is the one the file uses most", () => {
    expect(indentOf(["a", "  b", "    c", "  d", "a"])).toBe(2);
    expect(indentOf(["def a():", "    if b:", "        c", "", "    d"])).toBe(4);
    expect(indentOf(["a", "\tb"])).toBe(4);
    expect(indentOf([])).toBe(4);
  });

  test("an empty line keeps the depth both its neighbours have", () => {
    expect(guidesOf(["a", "    b", "", "        c", "", "    d", "", "e"], 4)).toEqual([
      0, 1, 1, 2, 1, 1, 0, 0,
    ]);
    expect(guidesOf(["\t\ta", "   b", " ".repeat(400)], 4)).toEqual([2, 1, 0]);
  });
});
