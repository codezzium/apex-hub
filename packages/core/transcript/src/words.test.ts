import { describe, expect, test } from "bun:test";
import { classifyLine } from "./classify";
import { GIST_CHARS, gistLine, quickQuestion, requestGist, spokenIn } from "./words";

const spoken = (value: object) => spokenIn(classifyLine(JSON.stringify(value)));
const assistant = (content: unknown, extra: object = {}) => ({
  type: "assistant",
  message: { content },
  ...extra,
});
const words = (text: string) => ({ type: "text", text });

test("a refused sign-in is told without the advice to type /login, which the hub answers itself", () => {
  const said = (text: string, error: string | null) =>
    spoken(assistant([words(text)], error === null ? {} : { error })).said;
  expect(said("Not logged in · Please run /login", "authentication_failed")).toBe("Not logged in");
  expect(said("Not logged in · Please run /login", null)).toBe("Not logged in · Please run /login");
});

describe("one line of a text", () => {
  test("is the first line that says something, without its marks", () => {
    const cases: [string, string][] = [
      ["", ""],
      ["\n  \r\n\t\n", ""],
      ["\n\n## The **plan**\nmore", "The plan"],
      ["> - 1. `bun test` passes", "bun test passes"],
      ["- first\n- second", "first"],
      ["2) second step", "second step"],
      ["**\n``\nreal words", "real words"],
      ["#no heading", "#no heading"],
      ["3.14 is a number", "3.14 is a number"],
      ["çığ düştü, İstanbul'da şu an öğle", "çığ düştü, İstanbul'da şu an öğle"],
      ["one\u2028two", "one"],
    ];
    expect(cases.map(([text]) => gistLine(text))).toEqual(cases.map(([, line]) => line));
  });

  test("is never longer than the limit and never ends in half a character", () => {
    expect(gistLine("a".repeat(5000))).toHaveLength(GIST_CHARS);
    const cut = gistLine(`${"a".repeat(GIST_CHARS - 1)}😀 more`);
    expect(cut).toBe("a".repeat(GIST_CHARS - 1));
    expect(gistLine("😀".repeat(500)).isWellFormed()).toBe(true);
  });

  test("a very long text without a word in it is read quickly", () => {
    const started = performance.now();
    expect(gistLine(`${"> ".repeat(200_000)}\n${"\n".repeat(200_000)}${"1. ".repeat(100_000)}end`)).toBe(
      "end",
    );
    expect(performance.now() - started).toBeLessThan(1000);
  });
});

describe("what is worth reading", () => {
  test("a text, an image and an error of Claude are, a tool or a thought is not", () => {
    expect(spoken(assistant([words("first"), words("  "), words("# last\nmore"), words("\n")]))).toEqual({
      content: true,
      said: "last",
    });
    expect(spoken(assistant([{ type: "image" }]))).toEqual({ content: true, said: null });
    expect(spoken(assistant([], { error: "server_error" }))).toEqual({ content: true, said: null });
    expect(spoken(assistant([words("API Error")], { error: "server_error" }))).toEqual({
      content: true,
      said: "API Error",
    });
    for (const content of [
      [{ type: "tool_use", id: "t1", name: "Bash", input: {} }],
      [{ type: "thinking", thinking: "hm" }],
      [words(" \n ")],
      [words(""), null, 3, "text"],
      "text",
      null,
    ]) {
      expect(spoken(assistant(content))).toEqual({ content: false, said: null });
    }
  });

  test("the words of an agent are not", () => {
    expect(spoken(assistant([words("agent")], { parent_tool_use_id: "t1" })).content).toBe(false);
    expect(spoken(assistant([], { parent_tool_use_id: "t1", error: "server_error" })).content).toBe(false);
    expect(spoken(assistant([words("main")], { parent_tool_use_id: null })).content).toBe(true);
  });

  test("the end of a turn is only when it failed and nobody stopped it", () => {
    const result = (extra: object) => spoken({ type: "result", ...extra }).content;
    expect(result({ is_error: false, result: "all good" })).toBe(false);
    expect(result({ is_error: true })).toBe(true);
    expect(result({ is_error: true, terminal_reason: "max_turns" })).toBe(true);
    expect(result({ is_error: true, terminal_reason: "aborted_streaming" })).toBe(false);
    expect(result({ is_error: true, terminal_reason: "aborted_tools" })).toBe(false);
  });

  test("no other line is", () => {
    for (const line of [
      { type: "user", message: { content: [words("hello")] } },
      { type: "system", subtype: "task_notification", summary: "done" },
      { type: "system", subtype: "init" },
      { type: "command_lifecycle", command_uuid: "u", state: "started" },
    ]) {
      expect(spoken(line)).toEqual({ content: false, said: null });
    }
    expect(spokenIn(classifyLine("no json")).content).toBe(false);
  });
});

describe("what Claude waits for, in one line", () => {
  test("is the first question, the plan's first line, or the tool with what it wants to do", () => {
    const options = [
      { label: "Postgres", description: "" },
      { label: "SQLite", description: "" },
    ];
    const questions = [{ question: "Which **database**?", header: "DB", options, multiSelect: false }];
    expect(requestGist("AskUserQuestion", { questions })).toBe("Which database?");
    expect(requestGist("AskUserQuestion", { questions: "broken" })).toBe("");
    expect(requestGist("ExitPlanMode", { plan: "\n# Move the data\n1. Copy" })).toBe("Move the data");
    expect(requestGist("ExitPlanMode", null)).toBe("");
    expect(requestGist("Bash", { command: "git push" })).toBe("Bash: git push");
    expect(requestGist("mcp__x__y", {})).toBe("mcp__x__y");
    expect(requestGist(null, null)).toBe("");
  });
});

describe("a question short enough for the list", () => {
  const asks = (over: object = {}, more: readonly object[] = []) => ({
    questions: [
      { question: "Which colour?", options: [{ label: "Green" }, { label: "Blue" }], ...over },
      ...more,
    ],
  });

  test("is one question with a few short choices", () => {
    expect(quickQuestion("AskUserQuestion", asks())).toEqual({
      question: "Which colour?",
      choices: ["Green", "Blue"],
    });
  });

  test("is nothing else", () => {
    const seven = Array.from({ length: 7 }, (_, at) => ({ label: `${at}` }));
    for (const input of [
      asks({ multiSelect: true }),
      asks({}, [{ question: "And more?", options: [{ label: "Yes" }] }]),
      asks({ options: [] }),
      asks({ options: seven }),
      asks({ options: [{ label: "x".repeat(81) }] }),
      asks({ question: "x".repeat(GIST_CHARS + 1) }),
      { questions: "broken" },
      null,
    ]) {
      expect(quickQuestion("AskUserQuestion", input)).toBeNull();
    }
    expect(quickQuestion("Bash", asks())).toBeNull();
  });
});
