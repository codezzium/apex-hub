import { expect, test } from "bun:test";
import type { ModelChoice } from "@apex-hub/protocol";
import { takenOver, typedOption } from "./typed-options";

const choice = (value: string, resolved: string): ModelChoice => ({
  value,
  resolved,
  label: value,
  efforts: ["low", "high"],
});
const models = [
  choice("default", "claude-opus-5-6"),
  choice("opus", "claude-opus-5-6"),
  choice("haiku", "claude-haiku-5-5"),
];

test("only a whole command with one word is an option that a person typed", () => {
  expect(typedOption("/model haiku")).toEqual({ name: "model", value: "haiku" });
  expect(typedOption("  /effort high \n")).toEqual({ name: "effort", value: "high" });
  for (const text of [
    "/model",
    "/effort ",
    "/models haiku",
    "bak /model haiku",
    "/model a b",
    "model haiku",
  ]) {
    expect(typedOption(text)).toBeNull();
  }
});

test("a typed model is taken over once Claude works with it, by the name that the list has", () => {
  const typed = (value: string, model: string) => takenOver({ name: "model", value }, { model }, models);
  expect(typed("haiku", "claude-haiku-5-5")).toEqual({ model: "haiku" });
  expect(typed("claude-haiku-5-5", "claude-haiku-5-5")).toEqual({ model: "haiku" });
  expect(typed("default", "claude-opus-5-6")).toEqual({ model: null });
  expect(typed("claude-opus-5-6", "claude-opus-5-6")).toEqual({ model: "opus" });
  expect(typed("claude-other-1", "claude-other-1")).toEqual({ model: "claude-other-1" });
  expect(typed("haiku", "claude-opus-5-6")).toBeNull();
  expect(typed("nonsense", "claude-opus-5-6")).toBeNull();
  expect(takenOver({ name: "model", value: "haiku" }, { effort: "low" }, models)).toBeNull();
});

test("a typed effort is taken over once Claude works with it, and auto gives the choice back", () => {
  expect(takenOver({ name: "effort", value: "high" }, { effort: "high" }, models)).toEqual({
    effort: "high",
  });
  expect(takenOver({ name: "effort", value: "high" }, { effort: "low" }, models)).toBeNull();
  expect(takenOver({ name: "effort", value: "auto" }, { effort: "low" }, models)).toEqual({ effort: null });
});
