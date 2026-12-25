import { describe, expect, test } from "bun:test";
import { classifyLine } from "./classify";
import { type ItemLike, presentItems, presentMore, type Row, shownRows } from "./present";
import { spokenIn } from "./words";

let seq = 0;

const line = (json: Record<string, unknown>, visible = json.type !== "system"): ItemLike => {
  seq += 1;
  const classified = classifyLine(JSON.stringify(json));
  return {
    seq,
    ts: seq * 1000,
    kind: classified.kind,
    subtype: classified.subtype,
    lane: classified.lane,
    visible,
    payload: JSON.stringify(json),
  };
};

const sent = (text: string, opId: string): ItemLike => ({
  ...line({ type: "user_input", message: { role: "user", content: [{ type: "text", text }] } }),
  kind: "user_input",
  opId,
});

const says = (text: string, more: Record<string, unknown> = {}): ItemLike =>
  line({ type: "assistant", message: { role: "assistant", content: [{ type: "text", text }] }, ...more });

const result = (more: Record<string, unknown> = {}): ItemLike =>
  line({
    type: "result",
    subtype: "success",
    is_error: false,
    num_turns: 1,
    duration_ms: 900,
    result: "ok",
    ...more,
  });

const kinds = (rows: readonly Row[]): string[] =>
  rows.map((row) => (row.type === "notice" ? `notice:${row.subtype}` : row.type));

const dataOf = (rows: readonly Row[], subtype: string): unknown => {
  const row = rows.find((entry) => entry.type === "notice" && entry.subtype === subtype);
  return row?.type === "notice" ? row.data : undefined;
};

const BLOCKED = {
  type: "system",
  subtype: "informational",
  content:
    "UserPromptSubmit operation blocked by hook:\n[bash guard.sh]: Prompt names a customer: remove it first\n\n\nOriginal prompt: hello Ada",
  level: "warning",
  prevent_continuation: true,
};

const step = (items: readonly ItemLike[]): Row[] => {
  let presented = presentMore(null, items.slice(0, 1), true);
  for (let count = 2; count <= items.length; count++) {
    presented = presentMore(presented, items.slice(0, count), true);
  }
  return [...shownRows(presented)];
};

describe("a message a rule on the machine stops", () => {
  test("says why and does not end with a finished turn", () => {
    const rows = presentItems([
      sent("hello Ada", "u1"),
      line({
        ...BLOCKED,
        prompt_submit_outcome: {
          kind: "blocked_by_hook",
          prompt_kept: false,
          reason: "Prompt names a customer: remove it first",
        },
      }),
      result({ num_turns: 0, result: BLOCKED.content, duration_ms: 4000 }),
    ]);
    expect(kinds(rows)).toEqual(["user", "notice:prompt_blocked"]);
    expect(dataOf(rows, "prompt_blocked")).toEqual({
      reason: "Prompt names a customer: remove it first",
      kept: false,
    });
  });

  test("is told from the text alone when Claude does not name the reason, and never repeats the message", () => {
    const rows = presentItems([sent("hello Ada", "u1"), line(BLOCKED)]);
    expect(dataOf(rows, "prompt_blocked")).toEqual({
      reason: "[bash guard.sh]: Prompt names a customer: remove it first",
      kept: false,
    });
  });

  test("a message that is stopped but kept is told apart", () => {
    const rows = presentItems([
      sent("hello", "u1"),
      line({
        ...BLOCKED,
        content: "Operation stopped by hook: Work is paused until Monday",
        prompt_submit_outcome: {
          kind: "stopped_by_hook",
          prompt_kept: true,
          reason: "Work is paused until Monday",
        },
      }),
    ]);
    expect(dataOf(rows, "prompt_blocked")).toEqual({ reason: "Work is paused until Monday", kept: true });
  });

  test("the turn after it ends as always", () => {
    const rows = presentItems([
      sent("one", "u1"),
      line(BLOCKED),
      result({ num_turns: 0, result: BLOCKED.content }),
      sent("two", "u2"),
      says("OK"),
      result(),
    ]);
    expect(kinds(rows)).toEqual(["user", "notice:prompt_blocked", "user", "assistant", "result"]);
  });

  test("the side bar shows the reason as the last words", () => {
    const spoken = spokenIn(classifyLine(JSON.stringify(BLOCKED)));
    expect(spoken).toEqual({
      content: true,
      said: "[bash guard.sh]: Prompt names a customer: remove it first",
    });
  });

  test("a word from a hook is shown, a detail for the transcript and progress of a tool are not", () => {
    const word = { type: "system", subtype: "informational", content: "A word of warning", level: "notice" };
    const rows = presentItems([
      line(word),
      line({ ...word, level: "info" }),
      line({ ...word, tool_use_id: "t1" }),
      line({ ...word, content: "  " }),
    ]);
    expect(rows.map((row) => (row.type === "notice" ? [row.subtype, row.data] : row.type))).toEqual([
      ["claude_says", { text: "A word of warning" }],
    ]);
    expect(spokenIn(classifyLine(JSON.stringify(word)))).toEqual({ content: false, said: null });
  });
});

describe("a conversation that could not be shortened", () => {
  const failed = (error?: string): ItemLike =>
    line(
      {
        type: "system",
        subtype: "status",
        status: null,
        compact_result: "failed",
        ...(error === undefined ? {} : { compact_error: error }),
      },
      true,
    );

  test("says why in the middle of a turn, and the turn goes on", () => {
    const rows = presentItems([
      sent("go on", "u1"),
      failed("skipped: Compaction blocked by PreCompact hook: not allowed here"),
      says("OK"),
      result(),
    ]);
    expect(kinds(rows)).toEqual(["user", "notice:compact_failed", "assistant", "result"]);
    expect(dataOf(rows, "compact_failed")).toEqual({
      reason: "Compaction blocked by PreCompact hook: not allowed here",
    });
  });

  test("is told once when the person asked for it", () => {
    const rows = presentItems([
      sent("/compact", "u1"),
      failed("skipped: not allowed here"),
      says("not allowed here", { local_command_run: { command: "compact", args: "" } }),
      result({ num_turns: 0, result: "not allowed here", local_command: "compact", duration_ms: 6000 }),
    ]);
    expect(kinds(rows)).toEqual(["user", "notice:compact_failed"]);
  });

  test("keeps Claude's own answer when nothing was tried", () => {
    const rows = presentItems([
      sent("/compact", "u1"),
      says("Error: No messages to compact", { local_command_run: { command: "compact", args: "" } }),
    ]);
    expect(kinds(rows)).toEqual(["user", "assistant"]);
  });

  test("works without a reason, and a success stays silent", () => {
    expect(dataOf(presentItems([failed()]), "compact_failed")).toEqual({ reason: "" });
    expect(
      presentItems([
        line({ type: "system", subtype: "status", status: null, compact_result: "success" }, true),
      ]),
    ).toEqual([]);
  });
});

describe("a model that refuses and hands over", () => {
  const change = (more: Record<string, unknown> = {}): ItemLike =>
    line({
      type: "system",
      subtype: "model_refusal_fallback",
      trigger: "refusal",
      direction: "retry",
      scope: "session",
      original_model: "claude-fable-5-2",
      fallback_model: "claude-opus-5-6",
      content: "English words",
      retracted_message_uuids: ["a1", "a2"],
      ...more,
    });
  const tool = (id: string, uuid: string): ItemLike =>
    line({
      type: "assistant",
      uuid,
      message: {
        role: "assistant",
        content: [{ type: "tool_use", id, name: "Bash", input: { command: "ls" } }],
      },
    });
  const answer = (id: string, uuid: string): ItemLike =>
    line({
      type: "user",
      uuid,
      message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: "done" }] },
    });
  const turn = (): ItemLike[] => [
    sent("before", "u0"),
    says("an old answer", { uuid: "a1" }),
    result(),
    sent("question", "u1"),
    says("half an ans", { uuid: "a1" }),
    tool("t1", "a2"),
    change(),
    tool("t2", "a3"),
    answer("t2", "a4"),
    says("the whole answer", { uuid: "a5" }),
    result(),
  ];

  test("the half answer goes, the rows after it stay right, and the end carries the real answer", () => {
    for (const rows of [presentItems(turn()), step(turn())]) {
      expect(kinds(rows)).toEqual([
        "user",
        "assistant",
        "result",
        "user",
        "notice:model_changed",
        "tool",
        "assistant",
        "result",
      ]);
      expect(rows.find((row) => row.type === "tool")).toMatchObject({
        toolUseId: "t2",
        result: { text: "done" },
      });
      expect(rows.at(-1)).toMatchObject({ type: "result", answer: "the whole answer" });
    }
  });

  test("names both models, whether it lasts, and Claude's own explanation", () => {
    expect(dataOf(presentItems([change({ api_refusal_explanation: "Why" })]), "model_changed")).toEqual({
      from: "claude-fable-5-2",
      to: "claude-opus-5-6",
      once: false,
      why: "Why",
    });
    expect(dataOf(presentItems([change({ scope: "local" })]), "model_changed")).toMatchObject({ once: true });
    expect(presentItems([change({ direction: "revert" })])).toEqual([]);
  });

  test("a message that replaces another takes its place without a word", () => {
    const rows = presentItems([
      sent("question", "u1"),
      says("cut off", { uuid: "b1" }),
      says("whole", { uuid: "b2", supersedes: ["b1"] }),
      result(),
    ]);
    expect(rows.flatMap((row) => (row.type === "assistant" ? [row.text] : []))).toEqual(["whole"]);
  });

  test("a turn without an answer of its own does not offer the withdrawn one", () => {
    const rows = presentItems([sent("q", "u1"), says("half", { uuid: "a1" }), change(), result()]);
    expect(rows.at(-1)).not.toHaveProperty("answer");
  });
});

describe("a running command that is moved to the background", () => {
  const task = { task_id: "b1", tool_use_id: "t1" };
  const items = (): ItemLike[] => [
    line({
      type: "assistant",
      message: {
        role: "assistant",
        content: [
          { type: "tool_use", id: "t1", name: "Bash", input: { command: "make", description: "Build" } },
        ],
      },
    }),
    line({ type: "system", subtype: "task_started", ...task, is_backgrounded: false }),
    line({ type: "system", subtype: "task_updated", task_id: "b1", patch: { is_backgrounded: true } }),
    line({
      type: "user",
      message: {
        role: "user",
        content: [{ type: "tool_result", tool_use_id: "t1", content: "Command was manually backgrounded" }],
      },
    }),
    result(),
    line({ type: "system", subtype: "task_updated", task_id: "b1", patch: { status: "completed" } }),
    line({ type: "system", subtype: "task_notification", ...task, status: "completed" }),
  ];

  test("goes on as a background task and its end is told", () => {
    const moved = presentItems(items().slice(0, 5));
    expect(moved[0]).toMatchObject({ type: "tool", task: { background: true, status: "running" } });
    const over = presentItems(items());
    expect(over[0]).toMatchObject({ task: { background: true, status: "completed" } });
    expect(dataOf(over, "task_done")).toMatchObject({ description: "make", taskId: "b1" });
  });
});

test("work without an answer is over when its turn is, and work in the background is not", () => {
  const call = (id: string): ItemLike =>
    line({
      type: "assistant",
      message: {
        role: "assistant",
        content: [{ type: "tool_use", id, name: "Bash", input: { command: "ls" } }],
      },
    });
  const started = (id: string, background: boolean): ItemLike =>
    line({
      type: "system",
      subtype: "task_started",
      task_id: `b-${id}`,
      tool_use_id: id,
      is_backgrounded: background,
    });
  const rows = presentItems([
    call("t1"),
    started("t1", false),
    call("t2"),
    started("t2", true),
    result({ is_error: true, terminal_reason: "aborted_tools" }),
    call("t3"),
    started("t3", false),
  ]);
  const tools = rows.flatMap((row) => (row.type === "tool" ? [[row.cut === true, row.task?.status]] : []));
  expect(tools).toEqual([
    [true, "stopped"],
    [false, "running"],
    [false, "running"],
  ]);
});

test("a command Claude answers by itself leaves no line about the turn, also with words in the result", () => {
  const rows = presentItems([
    sent("/rename Elma", "u1"),
    says("Session renamed to: Elma", { local_command_run: { command: "rename", args: "Elma" } }),
    result({ num_turns: 0, result: "Session renamed to: Elma", local_command: "rename", duration_ms: 58 }),
  ]);
  expect(kinds(rows)).toEqual(["user", "assistant"]);
});

test("a long answer of a command keeps the line that copies it", () => {
  const table = "## Context usage\n\n| part | tokens |\n|---|---|\n| tools | 12k |";
  const rows = presentItems([
    sent("/context", "u1"),
    says(table, { local_command_run: { command: "context", args: "" } }),
    result({ num_turns: 0, result: table, local_command: "context", duration_ms: 300 }),
  ]);
  expect(kinds(rows)).toEqual(["user", "assistant", "result"]);
  expect(rows.at(-1)).toMatchObject({ answer: table });
});
