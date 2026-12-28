import { describe, expect, test } from "bun:test";
import { RewindSchema } from "@apex-hub/protocol";
import { type RewindAnswer, rewindOf } from "./rewind";

const CWD = "/home/dev/projects/shop";
const ESC = "\u001b";
const TOKEN = `sk-ant-oat01-${"Ab3_".repeat(24)}`;

const can = (filesChanged: unknown, more: object = {}) => ({ canRewind: true, filesChanged, ...more });
const refused = (error?: unknown) => rewindOf({ canRewind: false, error }, CWD);

function viewOf(body: object, cwd = CWD) {
  const answer = rewindOf(body, cwd);
  if (answer.kind !== "can") {
    throw new Error(`no view, but ${answer.kind}`);
  }
  return RewindSchema.parse(answer.view);
}

function bare(body: object) {
  const { mark, ...view } = viewOf(body);
  expect(mark).not.toBe("");
  return view;
}

describe("what claude would take back", () => {
  test("the numbers are what the restore does: a file made since the message loses its line, none comes", () => {
    const made = can([`${CWD}/notes.txt`], { insertions: 0, deletions: 1 });
    expect(bare(made)).toEqual({ files: ["notes.txt"], more: 0, added: 0, removed: 1 });
  });

  test("the mark stands for exactly this change: every file, also one that is not named, and both numbers", () => {
    const paths = Array.from({ length: 245 }, (_, index) => `${CWD}/src/part-${index}.ts`);
    const numbers = { insertions: 3, deletions: 4 };
    const { mark } = viewOf(can(paths, numbers));
    expect(viewOf(can(paths.toReversed(), numbers)).mark).toBe(mark);
    const others = [
      can(paths.slice(1), numbers),
      can([...paths, `${CWD}/one-more.ts`], numbers),
      can([...paths.slice(0, 244), `${CWD}/another.ts`], numbers),
      can(paths, { ...numbers, insertions: 4 }),
      can(paths, { ...numbers, deletions: 5 }),
    ];
    expect(new Set(others.map((body) => viewOf(body).mark).concat(mark)).size).toBe(6);
  });

  test("a path is short only inside the folder of the session", () => {
    const shown = (path: string, cwd = CWD) => viewOf(can([path]), cwd).files[0];
    expect(shown(`${CWD}/src/cart/total.ts`)).toBe("src/cart/total.ts");
    expect(shown(`${CWD}-old/total.ts`)).toBe(`${CWD}-old/total.ts`);
    expect(shown("/etc/hosts")).toBe("/etc/hosts");
    expect(shown(`${CWD}/`)).toBe(`${CWD}/`);
    expect(shown(CWD)).toBe(CWD);
    expect(shown(`${CWD}/a.ts`, "/home/dev//projects/shop/")).toBe("a.ts");
    expect(shown(`${CWD}/a.ts`, "~/projects/shop")).toBe(`${CWD}/a.ts`);
    expect(shown("/home/dev/a.ts", "~")).toBe("/home/dev/a.ts");
    expect(shown("/etc/hosts", "/")).toBe("etc/hosts");
  });

  test("at most 200 files are named, and every other one is counted, also one that cannot be named", () => {
    const paths = Array.from({ length: 245 }, (_, index) => `${CWD}/src/part-${index}.ts`);
    const many = viewOf(can(paths, { insertions: 12, deletions: 3400 }));
    expect([many.files.length, many.files[199], many.more]).toEqual([200, "src/part-199.ts", 45]);
    expect([many.added, many.removed]).toEqual([12, 3400]);
    const odd = [7, null, "", { path: "a.ts" }, `${ESC}[31m`, `/${"a".repeat(1024)}`, `${CWD}/a.ts`];
    expect(bare(can(odd))).toEqual({ files: ["a.ts"], more: 6, added: 0, removed: 0 });
  });

  test("a name loses its colours, hidden signs and line breaks, and keeps its spaces and letters", () => {
    const names = [
      `${CWD}/${ESC}[31mred${ESC}[0m.ts`,
      `${CWD}/invoice\u202etxt.exe`,
      `${CWD}/two\nlines\u0000.ts`,
      `${CWD}/ek  belge/ölçü ığşç.md`,
      `${CWD}/<b>bold</b>.html`,
    ];
    expect(viewOf(can(names)).files).toEqual([
      "red.ts",
      "invoicetxt.exe",
      "two lines.ts",
      "ek  belge/ölçü ığşç.md",
      "<b>bold</b>.html",
    ]);
  });

  test("a number that is not a whole count is no number", () => {
    const odd = [1.5, -3, "4", null, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 60];
    for (const insertions of odd) {
      const { added, removed } = viewOf(can(["/a"], { insertions, deletions: 2 }));
      expect([added, removed]).toEqual([0, 2]);
    }
  });

  test("only what the contract names goes on", () => {
    const body = can(["/a"], { insertions: 1, deletions: 1, skippedForFailedBackup: 2, secret: TOKEN });
    expect(bare(body)).toEqual({ files: ["/a"], more: 0, added: 1, removed: 1 });
    expect(rewindOf(body, CWD)).toEqual({ kind: "can", view: viewOf(body) });
  });

  test("nothing to take back is told apart from files", () => {
    for (const body of [can([]), can(undefined), can("a.ts"), { canRewind: true, skippedLinks: 0 }]) {
      expect(rewindOf(body, CWD)).toEqual({ kind: "nothing" });
    }
  });
});

describe("why claude cannot take back", () => {
  test("a message without a checkpoint is known, also in other words", () => {
    const sentences = [
      "No file checkpoint found for this message.",
      "no checkpoint was found for message 4f1c",
      "There are no saved file checkpoints for this message",
      "File checkpoint not found.",
      "Checkpoints for this message could not be found",
      `${ESC}[31mCould not find a file\ncheckpoint for this message${ESC}[0m`,
      "Failed to rewind: The selected snapshot was not found",
    ];
    expect(sentences.map((error) => refused(error))).toEqual(sentences.map(() => ({ kind: "none" })));
  });

  test("another reason stays a reason, with its words", () => {
    const sentences = [
      "File rewinding is not enabled.",
      "No files were restored: a checkpoint is still being copied. Try again in a moment.",
      "Failed to rewind: EACCES: permission denied, open '/home/dev/projects/shop/a.ts'",
      "No space left on device, the checkpoint stays as it is",
    ];
    expect(sentences.map((error) => refused(error))).toEqual(
      sentences.map((text) => ({ kind: "cannot", text })),
    );
  });

  test("the words are one clean line of at most 200 characters", () => {
    expect(refused(`${ESC}]0;title\u0007 Failed:\r\n\t${ESC}[1mdisk\u0000 is  full${ESC}[0m \u200b`)).toEqual(
      {
        kind: "cannot",
        text: "Failed: disk is full",
      },
    );
    const long = refused(`Failed: ${"word ".repeat(100)}`);
    expect(long).toEqual({ kind: "cannot", text: expect.stringMatching(/^Failed: (word )+wo?r?d?…$/) });
    expect(long.kind === "cannot" ? long.text.length : 0).toBeLessThanOrEqual(200);
  });

  test("a token never gets through, not cut in half and not with a hidden sign in it", () => {
    const cut = refused(`${"x".repeat(150)} ${TOKEN}`);
    expect(cut).toEqual({ kind: "cannot", text: `${"x".repeat(150)} sk-ant-***` });
    const split = refused(`token ${TOKEN.slice(0, 30)}\u200b${TOKEN.slice(30)} refused`);
    expect(split).toEqual({ kind: "cannot", text: "token sk-ant-*** refused" });
    expect(viewOf(can([`${CWD}/${TOKEN}.txt`])).files).toEqual(["sk-ant-***.txt"]);
  });

  test("an answer without words, and one that is no answer, is a refusal without words", () => {
    const wordless: RewindAnswer = { kind: "cannot", text: "" };
    expect([refused(), refused(7), refused(" \n ")]).toEqual([wordless, wordless, wordless]);
    for (const body of [{}, [], { canRewind: "true", filesChanged: ["/a"] }]) {
      expect(rewindOf(body, CWD)).toEqual({ kind: "cannot", text: "" });
    }
  });
});

test("files of a Windows machine are named from the folder of the session", () => {
  const answer = rewindOf(
    { canRewind: true, filesChanged: ["D:\\Oyunlar\\game\\src\\a.ts", "C:\\other\\b.ts"] },
    "/d/Oyunlar/game",
  );
  expect(answer).toMatchObject({ kind: "can", view: { files: ["src/a.ts", "/c/other/b.ts"] } });
});
