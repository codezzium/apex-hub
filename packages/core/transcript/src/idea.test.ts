import { expect, test } from "bun:test";
import { ideaOf } from "./idea";
import { type ItemLike, presentItems, presentsItem } from "./present";

let seq = 0;
const item = (kind: string, payload: object | string = {}): ItemLike => {
  seq += 1;
  return {
    seq,
    ts: seq,
    kind,
    subtype: null,
    lane: "main",
    visible: kind !== "prompt_suggestion",
    payload: typeof payload === "string" ? payload : JSON.stringify({ type: kind, ...payload }),
  };
};
const idea = (suggestion: unknown) => item("prompt_suggestion", { suggestion });

test("an idea holds until the next word of anybody", () => {
  const ended = [item("user_input"), item("assistant"), item("result")];
  expect(ideaOf([...ended, idea("run the tests")])).toBe("run the tests");
  expect(ideaOf([...ended, idea("run the tests"), item("command_lifecycle")])).toBe("run the tests");
  expect(ideaOf([...ended, idea("one"), idea("two")])).toBe("two");
  expect(ideaOf(ended)).toBeNull();
  for (const kind of ["user_input", "assistant", "user", "control_request", "result"]) {
    expect(ideaOf([...ended, idea("run the tests"), item(kind)])).toBeNull();
  }
});

test("only a plain, short text is an idea", () => {
  expect(ideaOf([idea("  first line\n\tsecond \u202eline ")])).toBe("first line second line");
  for (const wrong of [
    idea(""),
    idea(7),
    idea(null),
    idea("x".repeat(501)),
    item("prompt_suggestion", "not json"),
  ]) {
    expect(ideaOf([wrong])).toBeNull();
  }
});

test("an idea reaches the page, but it is no row of the chat", () => {
  const line = idea("run the tests");
  expect(presentsItem(line)).toBe(true);
  expect(presentItems([line])).toEqual([]);
});
