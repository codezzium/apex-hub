import { describe, expect, test } from "bun:test";
import { HubError } from "@apex-hub/protocol";
import { answerFor, type RequestReply } from "./answers";

const stored = {
  questions: [
    { question: "Which colour?", header: "Colour", options: [{ label: "Blue", description: "" }] },
    { question: "Which fruits?", header: "Fruits", options: [], multiSelect: true },
  ],
  extra: { kept: true },
};
const plan = { plan: "# Steps", planFilePath: "/home/dev/.claude/plans/a.md" };
const both = { "Which colour?": "Blue", "Which fruits?": "Apple, my own, with a comma" };

const refusal = (toolName: string, reply: RequestReply, input: object = stored): string => {
  try {
    answerFor(toolName, reply, () => input);
    return "accepted";
  } catch (error) {
    return error instanceof HubError ? error.code : String(error);
  }
};

describe("the answer to a request", () => {
  test("joins the stored question with the answers and ignores what the browser claims was asked", () => {
    const answer = answerFor(
      "AskUserQuestion",
      { allow: true, answers: both, updatedInput: { questions: [{ question: "Delete everything?" }] } },
      () => stored,
    );
    expect(answer).toEqual({ allow: true, updatedInput: { ...stored, answers: both }, answers: both });
  });

  test("needs a real answer for every question, and no answer for another one", () => {
    const wrong: RequestReply[] = [
      { allow: true },
      { allow: true, answers: {} },
      { allow: true, updatedInput: { ...stored, answers: both } },
      { allow: true, answers: { "Which colour?": "Blue" } },
      { allow: true, answers: { ...both, "Which fruits?": " \n" } },
      { allow: true, answers: { ...both, "Which car?": "Red" } },
      { allow: true, answers: { ...both, constructor: "Red" } },
      { allow: false, answers: both },
    ];
    expect(wrong.map((reply) => refusal("AskUserQuestion", reply))).toEqual(wrong.map(() => "invalid"));
    expect(refusal("AskUserQuestion", { allow: true, answers: {} }, { questions: "broken" })).toBe("invalid");
    expect(refusal("Bash", { allow: true, answers: both })).toBe("invalid");
    expect(refusal("ExitPlanMode", { allow: true, answers: both }, plan)).toBe("invalid");
  });

  test("a plan goes back as it was stored, and other tools stay as they were", () => {
    expect(answerFor("ExitPlanMode", { allow: true, updatedInput: { plan: "# Other" } }, () => plan)).toEqual(
      { allow: true, updatedInput: plan },
    );
    const unused = (): object => {
      throw new Error("not needed");
    };
    expect(answerFor("Bash", { allow: true }, unused)).toEqual({ allow: true, updatedInput: {} });
    expect(answerFor(null, { allow: true, updatedInput: { command: "ls" } }, unused)).toEqual({
      allow: true,
      updatedInput: { command: "ls" },
    });
  });

  test("an approved plan can take a mode along, and nothing else can", () => {
    for (const mode of ["auto", "acceptEdits", "default"] as const) {
      expect(answerFor("ExitPlanMode", { allow: true, mode }, () => plan)).toEqual({
        allow: true,
        updatedInput: plan,
        mode,
        updates: [{ type: "setMode", mode, destination: "session" }],
      });
    }
    expect(refusal("ExitPlanMode", { allow: false, mode: "auto" }, plan)).toBe("invalid");
    expect(refusal("Bash", { allow: true, mode: "auto" })).toBe("invalid");
    expect(refusal("AskUserQuestion", { allow: true, answers: both, mode: "auto" })).toBe("invalid");
  });

  test("a rule is kept only when the person asked for it and claude offered it for this request", () => {
    const unused = (): object => {
      throw new Error("not needed");
    };
    const rule = {
      type: "addRules",
      rules: [{ toolName: "Bash", ruleContent: "npm *" }],
      behavior: "allow",
      destination: "localSettings",
    } as const;
    const offered = () => [rule];
    expect(answerFor("Bash", { allow: true, always: true }, unused, offered)).toEqual({
      allow: true,
      updatedInput: {},
      updates: [rule],
    });
    expect(answerFor("Bash", { allow: true, always: false }, unused, offered)).toEqual({
      allow: true,
      updatedInput: {},
    });
    const wrong: readonly (readonly [string, RequestReply, () => readonly (typeof rule)[]])[] = [
      ["Bash", { allow: true, always: true }, () => []],
      ["Bash", { allow: false, always: true }, offered],
      ["ExitPlanMode", { allow: true, always: true }, offered],
      ["AskUserQuestion", { allow: true, answers: both, always: true }, offered],
    ];
    for (const [tool, reply, rules] of wrong) {
      expect(() => answerFor(tool, reply, () => stored, rules)).toThrow("no rule to keep");
    }
  });

  test("a denial says who typed what: the hub's own words are not the person's", () => {
    const unused = (): object => stored;
    expect(answerFor("ExitPlanMode", { allow: false, message: "Call it c.txt" }, unused)).toEqual({
      allow: false,
      message: "Call it c.txt",
      typed: "Call it c.txt",
    });
    expect(answerFor("AskUserQuestion", { allow: false }, unused)).toEqual({
      allow: false,
      message: "The user skipped the questions.",
    });
    expect(answerFor("Bash", { allow: false, message: "  " }, unused)).toEqual({
      allow: false,
      message: "The user denied this.",
    });
  });
});
