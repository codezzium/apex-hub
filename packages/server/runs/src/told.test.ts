import { expect, test } from "bun:test";
import { classifyLine } from "@apex-hub/core-transcript";
import type { ModelChoice } from "@apex-hub/protocol";
import { isVisible } from "./service";
import { choiceOf, handedOverTo, renamedTo, titleTold } from "./told";

const line = (json: object) => classifyLine(JSON.stringify(json));
const renamed = (more: object = {}) =>
  line({
    type: "result",
    subtype: "success",
    is_error: false,
    local_command: "rename",
    result: "Session renamed to: Elma work",
    ...more,
  });
const handover = (more: object = {}) =>
  line({
    type: "system",
    subtype: "model_refusal_fallback",
    direction: "retry",
    original_model: "claude-fable-5-2",
    fallback_model: "claude-opus-5-6",
    ...more,
  });

test("the title is Claude's own word for it, and only a rename command makes it the session's", () => {
  const told = titleTold(line({ type: "system", subtype: "session_title_changed", title: " Elma work " }));
  expect(told).toBe("Elma work");
  expect(renamedTo(renamed(), told)).toBe("Elma work");
  expect(renamedTo(renamed({ result: "Something else" }), "Told")).toBe("Told");
  expect(renamedTo(renamed({ local_command: "model" }), told)).toBeNull();
  expect(renamedTo(line({ type: "result", result: "Session renamed to: X" }), told)).toBeNull();
  expect(renamedTo(renamed({ is_error: true }), told)).toBeNull();
});

test("a Claude that does not tell the title by itself is read from its answer", () => {
  expect(renamedTo(renamed(), null)).toBe("Elma work");
  expect(renamedTo(renamed({ result: "Could not rename" }), null)).toBeNull();
  expect(titleTold(line({ type: "system", subtype: "session_title_changed", title: " " }))).toBeNull();
  expect(titleTold(line({ type: "system", subtype: "init", title: "No" }))).toBeNull();
});

test("a handover counts when it lasts for the session", () => {
  expect(handedOverTo(handover())).toBe("claude-opus-5-6");
  expect(handedOverTo(handover({ scope: "session" }))).toBe("claude-opus-5-6");
  expect(handedOverTo(handover({ scope: "local" }))).toBeNull();
  expect(handedOverTo(handover({ direction: "revert" }))).toBeNull();
  expect(handedOverTo(handover({ parent_tool_use_id: "t1" }))).toBeNull();
  expect(handedOverTo(handover({ fallback_model: 5 }))).toBeNull();
});

test("the model is kept by the name the person can choose it by", () => {
  const choice = (value: string, resolved: string): ModelChoice => ({
    value,
    resolved,
    label: value,
    efforts: [],
  });
  const models = [choice("default", "claude-opus-5-6"), choice("opus", "claude-opus-5-6")];
  expect(choiceOf("claude-opus-5-6", models)).toBe("opus");
  expect(choiceOf("claude-haiku-5-5", models)).toBe("claude-haiku-5-5");
});

test("of all status lines only a failed compaction is part of the conversation", () => {
  const status = (more: object) => isVisible("out", line({ type: "system", subtype: "status", ...more }));
  expect(status({ status: null, compact_result: "failed" })).toBe(true);
  expect(status({ status: null, compact_result: "success" })).toBe(false);
  expect(status({ status: "requesting" })).toBe(false);
  expect(isVisible("out", line({ type: "system", subtype: "init", compact_result: "failed" }))).toBe(false);
  expect(isVisible("out", line({ type: "assistant" }))).toBe(true);
});
