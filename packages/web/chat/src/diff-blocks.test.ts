import { describe, expect, test } from "bun:test";
import { type Diff, diffOf } from "./diff-blocks";

const shape = (diff: Diff | null) =>
  diff?.blocks.map((block) =>
    block.kind === "gap"
      ? `gap ${block.count}`
      : block.kind === "change"
        ? `-${block.gone.map(({ place }) => place)} +${block.come.map(({ place }) => place)}`
        : `${block.kind} ${block.lines[0]?.before}/${block.lines[0]?.after} x${block.lines.length}`,
  );
const marked = (gone: string, come: string) => {
  const block = diffOf(`@@ -1 +1 @@\n-${gone}\n+${come}\n`)?.blocks[0];
  return block?.kind !== "change"
    ? null
    : [...block.gone, ...block.come].map(({ text, mark }) => (mark === null ? null : text.slice(...mark)));
};

describe("the blocks of a change", () => {
  test("lines keep their numbers on both sides, and what is not in the answer is counted", () => {
    const diff = diffOf(
      "diff --git a/a b/a\n@@ -3,3 +3,4 @@ x\n three\n-four\n+4\n+4b\n five\n@@ -20,2 +21,1 @@\n-twenty\n end\n",
    );
    expect(shape(diff)).toEqual([
      "gap 2",
      "same 3/3 x1",
      "-4 +4,5",
      "same 5/6 x1",
      "gap 14",
      "-20 +",
      "same 21/21 x1",
    ]);
    expect([diff?.added, diff?.removed, diff?.left, diff?.digits]).toEqual([2, 2, 0, 2]);
  });

  test("a new and a deleted file have one side", () => {
    expect(shape(diffOf("@@ -0,0 +1,2 @@\n+a\n+b\n"))).toEqual(["- +1,2"]);
    expect(shape(diffOf("@@ -1,2 +0,0 @@\n-a\n-b\n"))).toEqual(["-1,2 +"]);
    expect([diffOf(""), diffOf("old mode 100644\nnew mode 100755\n")]).toEqual([null, null]);
  });

  test("what differs inside a line is marked when most of the line is the same", () => {
    expect(marked("const total = 1;", "const total = 25;")).toEqual(["1", "25"]);
    expect(marked("return sum;", "return sum + 1;")).toEqual(["", " + 1"]);
    expect(marked("apple", "completely different")).toEqual([null, null]);
    expect(marked("say 😀 now", "say 😁 now")).toEqual(["😀", "😁"]);
    expect(marked("        x", "        y")).toEqual([null, null]);
    const uneven = diffOf("@@ -1 +1,2 @@\n-one two\n+one 2\n+three\n")?.blocks[0];
    expect(uneven?.kind === "change" && uneven.come.map(({ mark }) => mark)).toEqual([null, null]);
  });

  test("a very long file folds the lines far from a change, and stops drawing when it is too much", () => {
    const same = (count: number) => Array.from({ length: count }, (_, at) => ` l${at}`).join("\n");
    const long = diffOf(`@@ -1,4002 +1,4002 @@\n${same(2000)}\n-a\n+b\n${same(2001)}\n`);
    expect(shape(long)).toEqual([
      "fold 1/1 x1940",
      "same 1941/1941 x60",
      "-2001 +2001",
      "same 2002/2002 x60",
      "fold 2062/2062 x1941",
    ]);
    expect(shape(diffOf(`@@ -1,2002 +1,2002 @@\n${same(2000)}\n-a\n+b\n${same(1)}\n`))?.[0]).toBe(
      "same 1/1 x2000",
    );
    const added = Array.from({ length: 9000 }, (_, at) => `+n${at}`).join("\n");
    const huge = diffOf(`@@ -0,0 +1,9000 @@\n${added}\n`);
    expect([huge?.added, huge?.left, huge?.blocks.length]).toEqual([9000, 3000, 1]);
  });
});
