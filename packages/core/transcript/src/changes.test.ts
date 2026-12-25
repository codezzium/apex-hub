import { describe, expect, test } from "bun:test";
import { type Changes, changesOf } from "./changes";
import { type ItemLike, presentItems, presentMore } from "./present";

const drawn = (changes: Changes | null): string[] =>
  (changes?.runs ?? []).flatMap((run) => {
    const texts = run.text.split("\n");
    return run.margin.split("\n").map((margin, index) => `${margin}|${texts[index]}`);
  });

const hunk = (oldStart: unknown, newStart: unknown, lines: unknown) => ({ oldStart, newStart, lines });
const edit = (before: string, after: string) => ({
  file_path: "/p/a.ts",
  old_string: before,
  new_string: after,
});
const lines = (count: number, name = "line") =>
  Array.from({ length: count }, (_, index) => `${name} ${index}`);

describe("changesOf", () => {
  test("Claude's own patch gives signs, line numbers and a gap between two places", () => {
    const changes = changesOf("Edit", edit("x", "y"), {
      structuredPatch: [
        hunk(9, 9, [" a", "-b", "+c", "+d", " e"]),
        hunk(120, 121, [" f", "-g", "\\ No newline at end of file"]),
      ],
    });
    expect(drawn(changes)).toEqual([
      "  9  |a",
      " 10 -|b",
      " 10 +|c",
      " 11 +|d",
      " 12  |e",
      "  …  |",
      "121  |f",
      "121 -|g",
    ]);
    expect(changes).toMatchObject({ added: 2, removed: 2, hidden: 0, cut: false, short: true });
  });

  test("lines that follow each other with the same sign are one run", () => {
    const changes = changesOf("Write", { content: "a\nb\n\nc\n" }, { type: "create", structuredPatch: [] });
    expect(changes?.runs).toEqual([{ at: 0, sign: "+", margin: "1 +\n2 +\n3 +\n4 +", text: "a\nb\n\nc" }]);
  });

  test("a patch that is not in order is not used, the tool's input is", () => {
    const broken: unknown[] = [
      "no list",
      [],
      [null],
      ["x"],
      [hunk("1", 1, ["+z"])],
      [hunk(1, -1, ["+z"])],
      [hunk(1, 1.5, ["+z"])],
      [hunk(1, Number.NaN, ["+z"])],
      [hunk(1, 1, "+z")],
      [hunk(1, 1, ["+z", 7])],
      [hunk(1, 1, ["+z", ""])],
      [hunk(1, 1, ["+z", "z"])],
      [hunk(1, 1, ["+z"]), hunk(5, 5, null)],
    ];
    for (const structuredPatch of broken) {
      expect(drawn(changesOf("Edit", edit("a", "b"), { structuredPatch }))).toEqual([" -|a", " +|b"]);
    }
    for (const detail of [undefined, null, "Error: x", 7, []]) {
      expect(drawn(changesOf("Edit", edit("a", "b"), detail))).toEqual([" -|a", " +|b"]);
    }
  });

  test("without a patch an edit is compared line by line, with three lines around a change", () => {
    const before = ["a", "b", "c", "d", "old", "e", "f", "g", "h", "i", "j", "k", "gone", "l"];
    const after = ["a", "b", "c", "d", "new", "e", "f", "g", "h", "i", "j", "k", "l", "more"];
    expect(drawn(changesOf("Edit", edit(before.join("\n"), after.join("\n"))))).toEqual([
      "   |b",
      "   |c",
      "   |d",
      "  -|old",
      "  +|new",
      "   |e",
      "   |f",
      "   |g",
      "…  |",
      "   |i",
      "   |j",
      "   |k",
      "  -|gone",
      "   |l",
      "  +|more",
    ]);
  });

  test("the comparison gives both sides back, whatever the lines are", () => {
    let seed = 7;
    const random = (below: number): number => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed % below;
    };
    let compared = 0;
    for (let round = 0; round < 2000; round++) {
      const some = () => Array.from({ length: random(7) }, () => "abc"[random(3)] ?? "a");
      const before = some();
      const after = some();
      const changes = changesOf("Edit", edit(before.join("\n"), after.join("\n")));
      if (changes === null) {
        expect(before).toEqual(after);
        continue;
      }
      const shown = drawn(changes);
      expect(before.length - changes.removed).toBe(after.length - changes.added);
      if (shown.filter((line) => /^\s+\|/.test(line)).length < before.length - changes.removed) {
        continue;
      }
      compared += 1;
      const side = (without: string) =>
        shown.filter((line) => line.split("|")[0]?.at(-1) !== without).map((line) => line.split("|")[1]);
      expect(side("+")).toEqual(before);
      expect(side("-")).toEqual(after);
    }
    expect(compared).toBeGreaterThan(1000);
  });

  test("two long texts with nothing in common are not compared cell by cell", () => {
    const before = lines(1500, "old").join("\n");
    const after = lines(1500, "new").join("\n");
    const started = performance.now();
    const changes = changesOf("Edit", edit(before, after));
    expect(performance.now() - started).toBeLessThan(200);
    expect(changes).toMatchObject({ added: 1500, removed: 1500, hidden: 2600, cut: true, short: false });
    expect(changes?.runs.map((run) => run.sign)).toEqual(["-"]);
  });

  test("24 lines are short, 25 are not, and lines after the 400th are only counted", () => {
    const written = (count: number) => changesOf("Write", { content: lines(count).join("\n") });
    expect(written(24)?.short).toBe(true);
    expect(written(25)?.short).toBe(false);
    expect(written(400)).toMatchObject({ added: 400, hidden: 0, cut: false });
    expect(written(403)).toMatchObject({ added: 403, hidden: 3, cut: true });
    expect(drawn(written(403))).toHaveLength(400);
  });

  test("a file of 2 MB costs little, and one endless line is cut", () => {
    const long = `${"x".repeat(99)}\n`.repeat(20_000);
    const started = performance.now();
    const many = changesOf("Write", { content: long });
    expect(performance.now() - started).toBeLessThan(200);
    expect(many).toMatchObject({ added: 20_000, hidden: 19_600 });
    const endless = changesOf("Write", { content: "y".repeat(2_000_000) });
    expect(endless).toMatchObject({ added: 1, hidden: 0, cut: true, short: true });
    expect(endless?.runs[0]?.text).toBe(`${"y".repeat(2000)}… (+1998000)`);
  });

  test("a million empty places in a patch draw nothing", () => {
    const structuredPatch = [
      ...Array.from({ length: 100_000 }, () => hunk(1, 1, [])),
      hunk(1, 1, ["+a"]),
      ...Array.from({ length: 100_000 }, () => hunk(1, 1, [])),
    ];
    expect(drawn(changesOf("Edit", edit("a", "b"), { structuredPatch }))).toEqual(["1 +|a"]);
  });

  test("nothing is drawn when nothing changed, or when it is not known what changed", () => {
    expect(changesOf("Edit", edit("a\nb", "a\nb"))).toBeNull();
    expect(changesOf("Write", { content: "" }, { type: "create", structuredPatch: [] })).toBeNull();
    expect(changesOf("Write", { content: "a" }, { type: "update", structuredPatch: [] })).toBeNull();
    expect(changesOf("Edit", { old_string: "a", new_string: 7 })).toBeNull();
    expect(changesOf("Write", { content: ["a"] })).toBeNull();
    expect(changesOf("Write", null)).toBeNull();
    expect(changesOf("Bash", { content: "a" }, { structuredPatch: [hunk(1, 1, ["+a"])] })).toBeNull();
  });

  test("a line of a patch that holds a line end stays one line", () => {
    const structuredPatch = [hunk(1, 1, ["+a\nb", " c"])];
    expect(drawn(changesOf("Edit", edit("a", "b"), { structuredPatch }))).toEqual(["1 +|ab", "2  |c"]);
  });

  test("line ends of Windows leave no mark, also when the last line has no end", () => {
    expect(drawn(changesOf("Edit", edit("a\r\nb\r\n", "a\r\nc\r\n")))).toEqual(["  |a", " -|b", " +|c"]);
    expect(drawn(changesOf("Edit", edit("a\r\nb", "a\r\nc")))).toEqual(["  |a", " -|b", " +|c"]);
    expect(drawn(changesOf("Write", { content: "a\r\nb" }))).toEqual(["1 +|a", "2 +|b"]);
    const mark = "\\ No newline at end of file";
    const patch = (lines: string[]) =>
      drawn(changesOf("Edit", edit("x", "y"), { structuredPatch: [hunk(1, 1, lines)] }));
    expect(patch([" a\r", "-b", mark, "+c", mark])).toEqual(["1  |a", "2 -|b", "2 +|c"]);
    expect(patch([" a\r", "-b", "+c"])).toEqual(["1  |a␍", "2 -|b", "2 +|c"]);
    expect(drawn(changesOf("Write", { content: "a\r" }))).toEqual(["1 +|a␍"]);
  });

  test("an edit that takes the last line end away or adds one shows it, because the next line moves", () => {
    expect(drawn(changesOf("Edit", edit("// check the user\n", "// check it")))).toEqual([
      " -|// check the user",
      " -|",
      " +|// check it",
    ]);
    expect(drawn(changesOf("Edit", edit("x = 1", "x = 1\n")))).toEqual(["  |x = 1", " +|"]);
    expect(changesOf("Edit", edit("a\n", "b\n"))).toMatchObject({ added: 1, removed: 1 });
  });

  test("a whole line that goes or comes with its line end counts as one line", () => {
    expect(drawn(changesOf("Edit", edit("  debugger;\n", "")))).toEqual([" -|  debugger;"]);
    expect(changesOf("Edit", edit("a\nb\n", ""))).toMatchObject({ added: 0, removed: 2 });
    expect(changesOf("Edit", edit("", "x\n"))).toMatchObject({ added: 1, removed: 0 });
    expect(changesOf("Edit", edit("\n", ""))).toMatchObject({ added: 0, removed: 1 });
    expect(changesOf("Edit", edit("x", ""))).toMatchObject({ added: 0, removed: 1 });
  });

  test("an edit that only changes how lines end shows the difference, and a stray return is never swallowed", () => {
    expect(drawn(changesOf("Edit", edit("a = 1;\r\nb = 2;\r\n", "a = 1;\nb = 2;\n")))).toEqual([
      " -|a = 1;␍",
      " -|b = 2;␍",
      " +|a = 1;",
      " +|b = 2;",
    ]);
    expect(drawn(changesOf("Edit", edit("a\r\nb\r\n", "a\r\nc\r\n")))).toEqual(["  |a", " -|b", " +|c"]);
    expect(drawn(changesOf("Edit", edit("a", "a // ok\rrm -rf /")))).toEqual([" -|a", " +|a // ok␍rm -rf /"]);
    expect(drawn(changesOf("Edit", edit("a\r\nb\n", "a\nb\r\n")))).toEqual([
      " -|a␍",
      " -|b",
      " +|a",
      " +|b␍",
    ]);
    expect(drawn(changesOf("Write", { content: "#!/bin/sh\r\necho hi\n" }))).toEqual([
      "1 +|#!/bin/sh␍",
      "2 +|echo hi",
    ]);
  });

  test("removed lines keep the number they had before the edit", () => {
    const patch = { structuredPatch: [hunk(10, 10, ["+new", " keep", "-gone"])] };
    expect(drawn(changesOf("Edit", edit("x", "y"), patch))).toEqual(["10 +|new", "11  |keep", "11 -|gone"]);
  });

  test("a few changes far apart in a long text are the only ones shown", () => {
    for (const count of [100, 330, 1500]) {
      const before = lines(count);
      const after = before.with(0, "first").with(count - 1, "last");
      const changes = changesOf("Edit", edit(before.join("\n"), after.join("\n")));
      expect([count, changes?.added, changes?.removed, changes?.hidden]).toEqual([count, 2, 2, 0]);
    }
    const shorter = changesOf("Edit", edit(lines(1500).join("\n"), lines(1400, "other").join("\n")));
    expect([shorter?.added, shorter?.removed]).toEqual([1400, 1500]);
  });

  test("the gap between two places counts towards the lines that open by themselves", () => {
    const patch = (second: number) => ({
      structuredPatch: [
        hunk(
          1,
          1,
          lines(12).map((line) => `+${line}`),
        ),
        hunk(
          90,
          102,
          lines(second).map((line) => `+${line}`),
        ),
      ],
    });
    expect(changesOf("Edit", edit("x", "y"), patch(11))?.short).toBe(true);
    expect(changesOf("Edit", edit("x", "y"), patch(12))?.short).toBe(false);
  });

  test("a change is read once, also when more rows arrive", () => {
    let reads = 0;
    const detail = {
      get structuredPatch() {
        reads += 1;
        return [hunk(1, 1, ["+a"])];
      },
    };
    const input = edit("a", "b");
    const first = changesOf("Edit", input, detail);
    expect(changesOf("Edit", input, detail)).toBe(first);
    expect(reads).toBe(1);
    const nothing = {
      get structuredPatch() {
        reads += 1;
        return [];
      },
      type: "update",
    };
    expect(changesOf("Write", { content: "a" }, nothing)).toBeNull();
    expect(changesOf("Write", { content: "a" }, nothing)).toBeNull();
    expect(reads).toBe(2);
  });
});

describe("the result of an edit", () => {
  let seq = 0;
  const item = (kind: string, payload: object): ItemLike => {
    seq += 1;
    return {
      seq,
      ts: 0,
      kind,
      subtype: null,
      lane: "main",
      visible: true,
      payload: JSON.stringify(payload),
    };
  };
  const call = (id: string) =>
    item("assistant", {
      type: "assistant",
      message: { content: [{ type: "tool_use", id, name: "Edit", input: edit("a", "b") }] },
    });
  const answer = (ids: string[], tool_use_result: unknown) =>
    item("user", {
      type: "user",
      message: { content: ids.map((id) => ({ type: "tool_result", tool_use_id: id, content: "ok" })) },
      tool_use_result,
    });
  const patch = { structuredPatch: [hunk(40, 40, ["+z"])] };
  const shownIn = (rows: ReturnType<typeof presentItems>) =>
    rows.map((row) => (row.type === "tool" ? drawn(changesOf(row.name, row.input, row.result?.detail)) : []));

  test("carries what Claude wrote about it", () => {
    seq = 0;
    expect(shownIn(presentItems([call("t1"), answer(["t1"], patch)]))).toEqual([["40 +|z"]]);
  });

  test("leaves it out when one line answers two tools", () => {
    seq = 0;
    const rows = presentItems([call("t1"), call("t2"), answer(["t1", "t2"], patch)]);
    expect(shownIn(rows)).toEqual([
      [" -|a", " +|b"],
      [" -|a", " +|b"],
    ]);
  });

  test("gives the same changes when more items arrive and when older ones are put in front", () => {
    seq = 10;
    const items = [call("t1"), answer(["t1"], patch)];
    const changes = (rows: readonly ReturnType<typeof presentItems>[number][]) => {
      const row = rows.find((one) => one.type === "tool");
      return row?.type === "tool" ? changesOf(row.name, row.input, row.result?.detail) : null;
    };
    const first = presentMore(null, items);
    const made = changes(first.rows);
    expect(made).not.toBeNull();
    expect(changes(presentMore(first, [...items, call("t2")]).rows)).toBe(made);
    expect(changes(presentItems([call("t0"), ...items].slice(1)))).toBe(made);
  });
});
