import { describe, expect, test } from "bun:test";
import { outsideOf, type RecordLine, recordLine } from "./outside";
import { type ItemLike, presentItems, type Row } from "./present";

const id = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const at = (n: number): string => new Date(1_800_000_000_000 + n * 1000).toISOString();

interface Extra {
  readonly parent?: number | null;
  readonly [key: string]: unknown;
}

const line = (n: number, type: string, { parent = n - 1, ...more }: Extra = {}): RecordLine => {
  const parsed = recordLine(
    JSON.stringify({
      parentUuid: parent === null ? null : id(parent),
      isSidechain: false,
      type,
      uuid: id(n),
      timestamp: at(n),
      entrypoint: "cli",
      ...more,
    }),
  );
  if (parsed === null) {
    throw new Error("not a line");
  }
  return parsed;
};
const asks = (n: number, content: unknown, more: Extra = {}): RecordLine =>
  line(n, "user", { message: { role: "user", content }, ...more });
const says = (n: number, text: string, more: Extra = {}): RecordLine =>
  line(n, "assistant", {
    message: { id: `m${n}`, role: "assistant", content: [{ type: "text", text }], stop_reason: "end_turn" },
    ...more,
  });
const uses = (n: number, tool: string, more: Extra = {}, message = `m${n}`): RecordLine =>
  line(n, "assistant", {
    message: {
      id: message,
      role: "assistant",
      content: [{ type: "tool_use", id: tool, name: "Bash", input: { command: "ls" } }],
      stop_reason: "tool_use",
    },
    ...more,
  });
const answers = (n: number, tool: string, content: unknown, more: Extra = {}): RecordLine =>
  asks(n, [{ type: "tool_result", tool_use_id: tool, content }], more);

const upTo = (last: number) => (name: string) => Number(name.slice(-12)) <= last;
const rowsOf = (lines: readonly RecordLine[], last: number): Row[] =>
  presentItems(
    outsideOf(lines, upTo(last)).events.map(
      ({ payload, ...event }, index): ItemLike => ({
        ...event,
        seq: index + 1,
        lane: "main",
        payload: JSON.stringify(payload),
      }),
    ),
  );
const brief = (rows: readonly Row[]): string[] =>
  rows.map((row) =>
    row.type === "user" || row.type === "assistant" || row.type === "thinking"
      ? `${row.type}: ${row.text}`
      : row.type === "tool"
        ? `tool ${row.toolUseId}: ${row.result?.text ?? "none"}`
        : row.type === "result"
          ? `${row.ok ? "done" : "cut"}: ${row.answer ?? "-"}`
          : row.type,
  );

const HUB = [asks(1, "one", { parent: null }), says(2, "first answer")];

describe("what Claude's own record holds beyond the hub", () => {
  test("turns made outside read like turns made in the hub", () => {
    const lines = [
      ...HUB,
      asks(3, "from the terminal"),
      uses(4, "t1"),
      answers(5, "t1", "a file"),
      says(6, "second answer"),
      asks(7, [{ type: "text", text: "and one more" }]),
      says(8, "third answer"),
    ];
    const outside = outsideOf(lines, upTo(2));
    expect(outside).toMatchObject({
      messages: 4,
      newest: true,
      whole: true,
      working: false,
      apart: 0,
      asked: "and one more",
      said: "third answer",
      from: Date.parse(at(3)),
      to: Date.parse(at(8)),
    });
    expect(brief(rowsOf(lines, 2))).toEqual([
      "user: from the terminal",
      "tool t1: a file",
      "assistant: second answer",
      "done: second answer",
      "user: and one more",
      "assistant: third answer",
      "done: third answer",
    ]);
    expect(rowsOf(lines, 2).some((row) => row.type === "user" && (row.state ?? row.untaken))).toBe(false);
  });

  test("nothing is found when the hub knows the whole conversation", () => {
    expect(outsideOf(HUB, upTo(2))).toMatchObject({ events: [], messages: 0, newest: false, apart: 0 });
    expect(outsideOf([], upTo(2))).toMatchObject({ events: [], messages: 0, newest: false });
  });

  test("a gap between known turns is found, and it is not the newest part", () => {
    const lines = [...HUB, asks(3, "gap"), says(4, "gap answer"), asks(5, "hub"), says(6, "hub answer")];
    const outside = outsideOf(lines, (name) => ![id(3), id(4)].includes(name));
    expect(outside).toMatchObject({ messages: 2, newest: false, whole: true });
  });

  test("a branch that Claude left is only counted", () => {
    const lines = [
      ...HUB,
      asks(3, "lost in the terminal"),
      says(4, "lost answer"),
      asks(5, "the hub went on", { parent: 2 }),
      says(6, "hub answer"),
    ];
    const outside = outsideOf(lines, (name) => ![id(3), id(4)].includes(name));
    expect(outside).toMatchObject({ messages: 0, events: [], apart: 1 });
  });

  test("parallel tools keep all their answers", () => {
    const lines = [
      ...HUB,
      asks(3, "two tools"),
      uses(4, "t1", {}, "same"),
      uses(5, "t2", {}, "same"),
      answers(6, "t1", "one", { parent: 4 }),
      answers(7, "t2", "two", { parent: 5 }),
      says(8, "both"),
    ];
    expect(brief(rowsOf(lines, 2))).toEqual([
      "user: two tools",
      "tool t1: one",
      "tool t2: two",
      "assistant: both",
      "done: both",
    ]);
  });

  test("a turn that still runs outside waits, and is taken once it was left", () => {
    const lines = [...HUB, asks(3, "done one"), says(4, "yes"), asks(5, "long one"), uses(6, "t1")];
    expect(outsideOf(lines, upTo(2))).toMatchObject({ messages: 2, working: true });
    expect(outsideOf(lines, upTo(4))).toMatchObject({ messages: 0, working: true, events: [] });
    const left = outsideOf(lines, upTo(4), { abandoned: true });
    expect(left).toMatchObject({ messages: 1, working: false });
    expect(left.events.at(-2)?.kind).toBe("result");
  });

  test("an interrupted turn ends as one", () => {
    const lines = [
      ...HUB,
      asks(3, "stop this"),
      says(4, "half", {
        message: {
          id: "m4",
          role: "assistant",
          content: [{ type: "text", text: "half" }],
          stop_reason: null,
        },
      }),
      asks(5, [{ type: "text", text: "[Request interrupted by user]" }]),
    ];
    expect(outsideOf(lines, upTo(2)).working).toBe(false);
    expect(brief(rowsOf(lines, 2))).toEqual(["user: stop this", "assistant: half", "cut: half"]);
  });

  test("a message sent while Claude worked goes by the name the hub knows", () => {
    const queued = line(3, "attachment", {
      attachment: {
        type: "queued_command",
        prompt: [{ type: "text", text: "while you work" }],
        source_uuid: id(900),
        commandMode: "prompt",
        origin: { kind: "human" },
      },
    });
    const lines = [...HUB, queued, says(4, "seen")];
    expect(outsideOf(lines, (name) => name === id(900) || upTo(2)(name)).messages).toBe(1);
    expect(outsideOf(lines, upTo(2)).events[0]).toMatchObject({ kind: "user_input", opId: id(900) });
  });

  test("commands are shown as they were typed, with what they printed", () => {
    const lines = [
      ...HUB,
      asks(3, "<command-name>/model</command-name>\n<command-args>haiku</command-args>"),
      line(4, "system", {
        subtype: "local_command",
        content: "<local-command-stdout>Set model to \u001b[1mhaiku\u001b[22m</local-command-stdout>",
      }),
      line(20, "system", {
        parent: 4,
        subtype: "local_command",
        content: "<command-name>/cost</command-name>\n<command-args></command-args>",
      }),
      line(21, "system", {
        parent: 20,
        subtype: "local_command",
        content: "<local-command-stdout>Total cost: $0</local-command-stdout>",
      }),
      asks(5, "<bash-input>git status</bash-input>", { parent: 21 }),
      asks(6, "<bash-stdout>clean</bash-stdout>"),
      asks(7, "ok"),
      says(8, "fine"),
    ];
    expect(brief(rowsOf(lines, 2))).toEqual([
      "user: /model haiku",
      "assistant: Set model to haiku",
      "done: Set model to haiku",
      "user: /cost",
      "assistant: Total cost: $0",
      "done: Total cost: $0",
      "user: ! git status",
      "user: ok",
      "assistant: fine",
      "done: fine",
    ]);
  });

  test("Claude's own notes, other agents and summaries are not the person's words", () => {
    const lines = [
      ...HUB,
      asks(3, "a note", { isMeta: true }),
      asks(4, "a task ended", { origin: { kind: "task-notification" } }),
      asks(5, "a peer", { origin: { kind: "peer" } }),
      asks(6, "<system-reminder>be good</system-reminder>"),
      line(7, "system", {
        subtype: "compact_boundary",
        parent: null,
        logicalParentUuid: id(6),
        compactMetadata: { trigger: "auto", preTokens: 100, postTokens: 10, secret: "no" },
      }),
      asks(8, "the summary", { isCompactSummary: true }),
      says(9, "after it"),
      line(10, "user", { isSidechain: true, message: { role: "user", content: "an agent" } }),
    ];
    expect(brief(rowsOf(lines, 2))).toEqual(["compact", "assistant: after it", "done: after it"]);
    expect(JSON.stringify(outsideOf(lines, upTo(2)).events)).not.toContain("secret");
  });

  test("only known kinds of text come through, however the record looks", () => {
    const lines = [
      ...HUB,
      asks(3, "x".repeat(300_000)),
      line(4, "assistant", {
        extra: "no",
        message: {
          id: "m4",
          role: "assistant",
          stop_reason: "end_turn",
          content: [
            { type: "text", text: "fine", extra: "no" },
            { type: "control_request", text: "no" },
            { type: "tool_use", id: 5, name: "no" },
            null,
          ],
        },
      }),
      line(5, "control_request", { request: { subtype: "can_use_tool" } }),
    ];
    const { events } = outsideOf(lines, upTo(2));
    expect(events.map(({ kind }) => kind)).toEqual([
      "user_input",
      "command_lifecycle",
      "assistant",
      "result",
      "command_lifecycle",
    ]);
    const text = JSON.stringify(events);
    expect(text.length).toBeLessThan(210_000);
    expect(text).not.toContain("no");
    for (const broken of ["", "{", "null", "[]", '{"uuid":"x"}', '{"uuid":5}']) {
      expect(recordLine(broken)).toBeNull();
    }
  });

  test("a line that is its own parent does not hang", () => {
    expect(outsideOf([asks(1, "loop", { parent: 1 })], () => false, { abandoned: true }).messages).toBe(1);
  });

  const peer = (body: string, more: Record<string, unknown> = {}) => ({
    kind: "peer",
    from: "uds:/tmp/1.sock",
    name: "docs",
    body,
    ...more,
  });
  const heard = (n: number, body: string, more: Extra = {}): RecordLine =>
    asks(n, `Another Claude session sent a message:\n${body}`, {
      isMeta: true,
      origin: peer(body),
      ...more,
    });

  test("a turn that another session began outside carries that message", () => {
    const lines = [...HUB, asks(3, "two"), says(4, "second"), heard(5, "Is it green?"), says(6, "Yes.")];
    const rows = rowsOf(lines, 2);
    expect(brief(rows)).toEqual([
      "user: two",
      "assistant: second",
      "done: second",
      "peer",
      "assistant: Yes.",
      "done: Yes.",
    ]);
    expect(rows[3]).toMatchObject({ from: "docs", text: "Is it green?" });
    expect(outsideOf(lines, upTo(2)).messages).toBe(4);
  });

  test("a message that came while Claude worked stands inside its turn", () => {
    const lines = [
      ...HUB,
      asks(3, "two"),
      uses(4, "t1"),
      answers(5, "t1", "ok"),
      line(6, "attachment", {
        attachment: { type: "queued_command", prompt: "x", isMeta: true, origin: peer("By the way") },
      }),
      says(7, "both done"),
    ];
    expect(brief(rowsOf(lines, 2))).toEqual([
      "user: two",
      "tool t1: ok",
      "peer",
      "assistant: both done",
      "done: both done",
    ]);
  });

  test("messages whose answer the hub already has are not added, nor the reports of own agents", () => {
    const known = [...HUB, heard(3, "Is it green?"), says(4, "Yes.")];
    const holds = (name: string): boolean => name !== id(3);
    expect(outsideOf(known, holds)).toMatchObject({ messages: 0, events: [] });
    const report = heard(5, "[Subagent hand-back]", { origin: peer("x", { senderTaskId: "a1" }) });
    expect(brief(rowsOf([...known, report, says(6, "The agent is done.")], 4))).toEqual([
      "assistant: The agent is done.",
      "done: The agent is done.",
    ]);
  });
});
