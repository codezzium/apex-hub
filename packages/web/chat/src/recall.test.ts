import { expect, test } from "bun:test";
import { type Recalled, recall } from "./recall";

const SAID = ["bir", "iki", "iki", "", "üç"];

test("the arrows walk through what was said, twice the same counts once, and end at the empty box", () => {
  let last: Recalled | null = null;
  const seen: string[] = [];
  for (const step of [-1, -1, -1, -1, 1, 1, 1] as const) {
    const next = recall(SAID, last?.text ?? "", last, step);
    seen.push(next?.text ?? "stays");
    last = next ?? last;
  }
  expect(seen).toEqual(["üç", "iki", "bir", "stays", "iki", "üç", ""]);
});

test("words of the person's own are never replaced", () => {
  const last = recall(SAID, "", null, -1);
  expect(recall(SAID, "üç ama", last, -1)).toBeNull();
  expect(recall(SAID, "yeni", null, -1)).toBeNull();
  expect(recall(SAID, "", null, 1)).toBeNull();
  expect(recall([], "", null, -1)).toBeNull();
});
