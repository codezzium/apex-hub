import { describe, expect, test } from "bun:test";
import { changeOf, FakeCheckpoints, type FakeRewind } from "./checkpoints";
import { fakeEdit } from "./edits";

const NOTES = "/home/dev/projects/shop/notes.txt";
const TOTAL = "/home/dev/projects/shop/src/cart/total.ts";
const nothing: FakeRewind = { canRewind: true, filesChanged: [], insertions: 0, deletions: 0 };
const back = (filesChanged: readonly string[], insertions: number, deletions: number): FakeRewind => ({
  canRewind: true,
  filesChanged,
  insertions,
  deletions,
});

function madeThenEdited(): FakeCheckpoints {
  const checkpoints = new FakeCheckpoints();
  checkpoints.before("first");
  checkpoints.changed(NOTES, 1, 0);
  checkpoints.before("second");
  checkpoints.changed(NOTES, 1, 1);
  return checkpoints;
}

describe("the fake's checkpoints", () => {
  test("a file that was made and then edited gives the two answers the real claude gave", () => {
    const checkpoints = madeThenEdited();
    expect(checkpoints.rewind("second", true)).toEqual(back([NOTES], 1, 1));
    expect(checkpoints.rewind("first", true)).toEqual(back([NOTES], 0, 1));
  });

  test("looking changes nothing, the real one answers without files, and then nothing is left", () => {
    const checkpoints = madeThenEdited();
    checkpoints.rewind("second", true);
    expect(checkpoints.rewind("second", true)).toEqual(back([NOTES], 1, 1));
    expect(checkpoints.rewind("second", false)).toEqual({ canRewind: true, skippedLinks: 0 });
    expect(checkpoints.rewind("second", true)).toEqual(nothing);
    expect(checkpoints.rewind("first", true)).toEqual(back([NOTES], 0, 1));
  });

  test("a later message can bring back what going to an earlier one took away", () => {
    const checkpoints = madeThenEdited();
    checkpoints.before("third");
    checkpoints.rewind("first", false);
    expect(checkpoints.rewind("first", true)).toEqual(nothing);
    expect(checkpoints.rewind("second", true)).toEqual(back([NOTES], 1, 0));
    expect(checkpoints.rewind("third", true)).toEqual(back([NOTES], 1, 0));
    checkpoints.changed(TOTAL, 5, 2);
    expect(checkpoints.rewind("second", true)).toEqual(back([NOTES, TOTAL], 3, 5));
    checkpoints.rewind("second", false);
    expect(checkpoints.rewind("first", true)).toEqual(back([NOTES], 0, 1));
  });

  test("a message knows only what came after it, and a file that is as before is left out", () => {
    const checkpoints = new FakeCheckpoints();
    checkpoints.changed(NOTES, 9, 9);
    checkpoints.before("first");
    expect(checkpoints.rewind("first", true)).toEqual(nothing);
    checkpoints.changed(TOTAL, 4, 0);
    checkpoints.changed(NOTES, 3, 0);
    checkpoints.changed(NOTES, 0, 3);
    expect(checkpoints.rewind("first", true)).toEqual(back([TOTAL], 0, 4));
  });

  test("a message it never saw has no checkpoint, whether it looks or takes back", () => {
    const missing: FakeRewind = { canRewind: false, error: "No file checkpoint found for this message." };
    const checkpoints = madeThenEdited();
    expect(checkpoints.rewind("unknown", true)).toEqual(missing);
    expect(checkpoints.rewind("unknown", false)).toEqual(missing);
    expect(checkpoints.rewind("second", true)).toEqual(back([NOTES], 1, 1));
  });

  test("the edits of the fake are read as changes, and one that failed is none", () => {
    const read = (command: string, argument = "") => {
      const edit = fakeEdit(command, argument);
      return edit === null ? undefined : changeOf(edit);
    };
    expect(read("edit", "5")).toEqual({ path: TOTAL, added: 5, removed: 1 });
    expect(read("newfile", "30")).toEqual({
      path: "/home/dev/projects/shop/src/cart/names.ts",
      added: 30,
      removed: 0,
    });
    expect(read("rewrite")).toEqual({ path: "/home/dev/projects/shop/README.md", added: 4, removed: 2 });
    expect(read("badedit")).toBeNull();
  });
});
