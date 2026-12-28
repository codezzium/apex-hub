import { describe, expect, test } from "bun:test";
import { FileMatchesSchema } from "@apex-hub/protocol";
import { fileMatchesOf, mentionQuery } from "./mentions";

const answerOf = (...paths: unknown[]): object => ({
  suggestions: paths.map((path) => ({ path })),
  cwd: "/home/dev/projects/shop",
});

describe("the files Claude suggests", () => {
  test("come as Claude ordered them, folders with their slash", () => {
    const paths = [
      "src/",
      "README.md",
      "docs/opening hours.md",
      "docs/iade-koşulları.md",
      "app/[id]/page.tsx",
    ];
    expect(fileMatchesOf(answerOf(...paths))).toEqual(paths);
    expect(fileMatchesOf(answerOf())).toEqual([]);
  });

  test("an entry that is no plain path is left out whole, the others stay", () => {
    const hidden = ["\u0000", "\u0007", "\t", "\n", "\u001b[31m", "\u007f", "\u009b", "\u2028", "\u2029"];
    const turned = ["\u061c", "\u200e", "\u200f", "\u202a", "\u202e", "\u2066", "\u2069"];
    const broken = [...hidden, ...turned, "\ud83d"].map((sign) => `src/${sign}total.ts`);
    expect(
      fileMatchesOf(answerOf("a.ts", ...broken, "", null, 7, ["b.ts"], { path: "b.ts" }, "z.ts")),
    ).toEqual(["a.ts", "z.ts"]);
    const odd = { suggestions: ["a.ts", null, 3, [], {}, { name: "a.ts" }, { path: "b.ts", secret: "x" }] };
    expect(fileMatchesOf(odd)).toEqual(["b.ts"]);
  });

  test("a name with an emoji or a joined letter is a plain path", () => {
    const paths = [
      "notes/\u{1f469}\u200d\u{1f4bb} plan.md",
      "notes/نامه\u200cها.txt",
      "a\\b.txt",
      'say "hi".md',
    ];
    expect(fileMatchesOf(answerOf(...paths))).toEqual(paths);
  });

  test("a path of 1024 characters is taken, a longer one is not", () => {
    const longest = "a".repeat(1024);
    expect(fileMatchesOf(answerOf(`${longest}b`, longest, "z.ts"))).toEqual([longest, "z.ts"]);
  });

  test("the same path comes once, and the first 50 that can be shown are enough", () => {
    const many = Array.from({ length: 80 }, (_, index) => `src/part-${index}.ts`);
    const found = fileMatchesOf(answerOf("src/", "", "src/", ...many, "src/"));
    expect(found).toEqual(["src/", ...many.slice(0, 49)]);
    expect(FileMatchesSchema.parse({ paths: found }).paths).toHaveLength(50);
  });

  test("an answer of another shape gives no files", () => {
    const shapes = [
      {},
      [],
      { suggestions: null },
      { suggestions: "src/" },
      { suggestions: { path: "a.ts" } },
    ];
    expect(shapes.map(fileMatchesOf)).toEqual(shapes.map(() => []));
  });
});

describe("what the browser asks for", () => {
  test("goes on as it was typed, without a leading ./", () => {
    const typed = ["", "src/in", "./src/in", "./", ".", ".git", "../shop", "docs/my file", "ödeme", "a./b"];
    expect(typed.map(mentionQuery)).toEqual([
      "",
      "src/in",
      "src/in",
      "",
      ".",
      ".git",
      "../shop",
      "docs/my file",
      "ödeme",
      "a./b",
    ]);
  });

  test("is not asked when it is too long or holds a control character", () => {
    expect(mentionQuery("a".repeat(200))).toBe("a".repeat(200));
    expect(mentionQuery("a".repeat(201))).toBeNull();
    expect(["a\nb", "\u0000", "src/\u001b[A", "a\tb", "\u0085"].map(mentionQuery)).toEqual([
      null,
      null,
      null,
      null,
      null,
    ]);
  });
});

test("names from Windows get the slashes every other name has", () => {
  const suggestions = ["src\\", "src\\in.ts", "kod.ts"].map((path) => ({ path }));
  expect(fileMatchesOf({ suggestions })).toEqual(["src/", "src/in.ts", "kod.ts"]);
  expect(fileMatchesOf({ suggestions: [{ path: "src/" }, { path: "odd\\name" }] })).toEqual([
    "src/",
    "odd\\name",
  ]);
});
