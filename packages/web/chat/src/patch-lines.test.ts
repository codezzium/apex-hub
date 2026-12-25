import { describe, expect, test } from "bun:test";
import { parseUnifiedPatch } from "./patch-lines";

const HEAD = "diff --git a/a.ts b/a.ts\nindex 1111111..2222222 100644\n--- a/a.ts\n+++ b/a.ts\n";

const drawn = (patch: string): readonly (readonly string[])[] | undefined =>
  parseUnifiedPatch(patch)?.runs.map(({ sign, margin, text }) => [sign, margin, text]);

describe("a patch as it is drawn", () => {
  test("numbers every line on its own side and joins neighbours of one kind", () => {
    const patch = `${HEAD}@@ -8,4 +8,5 @@ function a() {\n one\n-two\n-three\n+zwei\n+drei\n+vier\n five\n`;
    expect(drawn(patch)).toEqual([
      [" ", " 8  ", "one"],
      ["-", " 9 -\n10 -", "two\nthree"],
      ["+", " 9 +\n10 +\n11 +", "zwei\ndrei\nvier"],
      [" ", "12  ", "five"],
    ]);
    expect(parseUnifiedPatch(patch)).toMatchObject({
      added: 3,
      removed: 2,
      hidden: 0,
      cut: false,
      short: true,
    });
  });

  test("shows a gap between two places, also when they are in two files", () => {
    const next = HEAD.replaceAll("a.ts", "b.ts");
    const patch = `${HEAD}@@ -1 +1 @@\n-a\n+b\n@@ -90,2 +90 @@ x\n c\n-d\n${next}@@ -0,0 +1 @@\n+e\n`;
    expect(drawn(patch)).toEqual([
      ["-", " 1 -", "a"],
      ["+", " 1 +", "b"],
      [" ", " …  \n90  ", "\nc"],
      ["-", "91 -", "d"],
      [" ", " …  ", ""],
      ["+", " 1 +", "e"],
    ]);
    const runs = parseUnifiedPatch(patch)?.runs ?? [];
    expect(new Set(runs.map(({ at }) => at)).size).toBe(runs.length);
  });

  test("lines that look like the head of a patch stay lines of the file", () => {
    const patch = `${HEAD}@@ -1,3 +1,4 @@\n--- a/x\n-@@ -1 +1 @@\n-diff --git a/a b/a\n+++ b/x\n+\\ x\n+\n+<b>x</b>\n`;
    expect(drawn(patch)).toEqual([
      ["-", "1 -\n2 -\n3 -", "-- a/x\n@@ -1 +1 @@\ndiff --git a/a b/a"],
      ["+", "1 +\n2 +\n3 +\n4 +", "++ b/x\n\\ x\n\n<b>x</b>"],
    ]);
  });

  test("an empty line without its blank is a line both sides have", () => {
    expect(drawn(`${HEAD}@@ -1,3 +1,3 @@\n a\n\n-b\n+c\n`)).toEqual([
      [" ", "1  \n2  ", "a\n"],
      ["-", "3 -", "b"],
      ["+", "3 +", "c"],
    ]);
  });

  test("line ends of Windows show only when they are not the same everywhere", () => {
    const end = "\\ No newline at end of file";
    expect(drawn(`${HEAD}@@ -1,2 +1,2 @@\n a\r\n-b\r\n+c\n${end}\n`)).toEqual([
      [" ", "1  ", "a"],
      ["-", "2 -", "b"],
      ["+", "2 +", "c"],
    ]);
    expect(drawn(`${HEAD}@@ -1,2 +1,2 @@\n-a\r\n-b\n${end}\n+a\n+b\r\n${end}\n`)).toEqual([
      ["-", "1 -\n2 -", "a␍\nb"],
      ["+", "1 +\n2 +", "a\nb␍"],
    ]);
  });

  test("signs that hide or turn text around are made visible", () => {
    expect(drawn(`${HEAD}@@ -1 +1 @@\n-a\tb\n+\u001b[31m\0\u007f\u0085\u202eab\u2069\n`)).toEqual([
      ["-", "1 -", "a\tb"],
      ["+", "1 +", "␛[31m␀␡\ufffd\ufffdab\ufffd"],
    ]);
  });

  test("draws 2000 lines and counts the rest", () => {
    const body = Array.from({ length: 2500 }, (_, index) => `+${index}`).join("\n");
    const changes = parseUnifiedPatch(`${HEAD}@@ -0,0 +1,2500 @@\n${body}\n`);
    expect(changes).toMatchObject({ added: 2500, removed: 0, hidden: 500, cut: true, short: false });
    expect(changes?.runs).toHaveLength(1);
    expect(changes?.runs[0]?.text.split("\n")).toHaveLength(2000);
    expect(changes?.runs[0]?.margin.split("\n").at(-1)).toBe("2000 +");
    expect(parseUnifiedPatch(`${HEAD}@@ -0,0 +1,2000 @@\n${body}`)).toMatchObject({ hidden: 0, cut: false });
    const long = parseUnifiedPatch(`${HEAD}@@ -0,0 +1 @@\n+${"x".repeat(2345)}\n`);
    expect(long?.runs[0]?.text).toBe(`${"x".repeat(2000)}… (+345)`);
    expect(long?.cut).toBe(true);
  });

  test("a patch that ends early is drawn as far as it goes", () => {
    expect(drawn(`${HEAD}@@ -1,9 +1,9 @@\n a\n-b\n`)).toEqual([
      [" ", "1  ", "a"],
      ["-", "2 -", "b"],
    ]);
    expect(drawn(`${HEAD}@@ -1,9 +1,9 @@\n-b\ndiff --git a/b b/b\n@@ -5 +5 @@\n+c\n`)).toEqual([
      ["-", "1 -", "b"],
      [" ", "…  ", ""],
      ["+", "5 +", "c"],
    ]);
  });

  test("a patch without a changed line draws nothing", () => {
    for (const patch of [
      "",
      HEAD,
      "diff --git a/a b/b\nsimilarity index 100%\nrename from a\nrename to b\n",
      "diff --git a/run b/run\nold mode 100644\nnew mode 100755\n",
      "diff --git a/p.png b/p.png\nBinary files a/p.png and b/p.png differ\n",
      `${HEAD}@@ -1 +1 @@\n a\n`,
      "+a\n-b\n",
    ]) {
      expect([patch, parseUnifiedPatch(patch)]).toEqual([patch, null]);
    }
  });
});
