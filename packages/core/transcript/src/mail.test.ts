import { describe, expect, test } from "bun:test";
import { classifyLine } from "./classify";
import { isEcho } from "./mail";
import { type ItemLike, presentItems, presentMore, presentsItem, type Row, toolSummary } from "./present";

const SOCKET = "uds:/run/user/1000/cc-socks/3840.sock";
let seq = 0;

const item = (json: Record<string, unknown>): ItemLike => {
  seq += 1;
  return {
    seq,
    ts: seq * 1000,
    kind: String(json.type),
    subtype: typeof json.subtype === "string" ? json.subtype : null,
    lane: "main",
    visible: json.type !== "system",
    payload: JSON.stringify(json),
  };
};

const heard = (body: string, more: Record<string, unknown> = {}, wrapped = true) => ({
  type: "user",
  message: {
    role: "user",
    content: `${wrapped ? "Another Claude session sent a message:\n" : ""}<cross-session-message from="${SOCKET}" from-name="docs">\n${body}\n</cross-session-message>${wrapped ? "\n\nThis came from another Claude session." : ""}`,
  },
  isReplay: true,
  isSynthetic: true,
  origin: { kind: "peer", from: SOCKET, name: "docs", fromMode: "prompting", body, ...more },
  uuid: "p1",
});
const sends = (id: string, input: Record<string, unknown>) =>
  item({
    type: "assistant",
    message: { content: [{ type: "tool_use", id, name: "SendMessage", input }] },
    parent_tool_use_id: null,
  });
const answers = (id: string, outcome: object | string, isError = false) =>
  item({
    type: "user",
    message: {
      content: [
        {
          type: "tool_result",
          tool_use_id: id,
          is_error: isError,
          content: [{ type: "text", text: typeof outcome === "string" ? outcome : JSON.stringify(outcome) }],
        },
      ],
    },
  });
const hold = (state: string, more: Record<string, unknown> = {}) =>
  item({
    type: "system",
    subtype: "peer_message_hold",
    state,
    message_uuid: "p1",
    from: SOCKET,
    from_name: "docs",
    ...(state === "held" ? { cause: "mode-mismatch" } : {}),
    ...more,
  });
const mailIn = (rows: readonly Row[]) => rows.flatMap((row) => (row.type === "tool" ? [row.mail] : []));

describe("messages between sessions", () => {
  test("a message from another session is a row of its own with the plain words, whatever stands around them", () => {
    for (const wrapped of [true, false]) {
      const rows = presentItems([item(heard("Is the <b>build</b> green?\n\nThanks", {}, wrapped))]);
      expect(rows).toEqual([
        {
          type: "peer",
          key: String(seq),
          seq,
          at: seq * 1000,
          from: "docs",
          text: "Is the <b>build</b> green?\n\nThanks",
        },
      ]);
    }
  });

  test("a message without a name or a text still shows, and signs that hide in a name are made visible", () => {
    const [bare, odd] = presentItems([
      item(heard("", { name: undefined, body: undefined })),
      item(heard("x", { name: "a\u202Eb" })),
    ]);
    expect(bare).toMatchObject({ type: "peer", from: null, text: "" });
    expect(odd?.type === "peer" ? odd.from : "").not.toContain("\u202E");
  });

  test("the report of an own agent and the echo of an own message are no rows", () => {
    const report = heard("[Subagent hand-back]", { senderTaskId: "a1" });
    const own = {
      type: "user",
      message: { role: "user", content: [{ type: "text", text: "hello" }] },
      isReplay: true,
      uuid: "u1",
    };
    expect(presentItems([item(report), item(own)])).toEqual([]);
    expect([report, own, heard("hi")].map((json) => isEcho(json))).toEqual([true, true, false]);
  });

  test("only echoes are echoes: answers of tools, other lines and what a local command printed are not", () => {
    const lines = [
      { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t" }] } },
      { type: "user", isReplay: true, local_command_run: { command: "compact" } },
      { type: "assistant", isReplay: true },
      { type: "user", isSynthetic: true, message: { content: "a summary" } },
    ];
    expect(lines.map((json) => isEcho(classifyLine(JSON.stringify(json)).json))).toEqual([
      false,
      false,
      false,
      false,
    ]);
    expect(isEcho(classifyLine("no json").json)).toBe(false);
  });

  test("a sent message knows its receiver by name, also when Claude answers to an address", () => {
    const rows = presentItems([
      item(heard("hi")),
      sends("t1", { to: SOCKET, message: "Yes, it is green.", recipient_kind: "session" }),
      sends("t2", { to: "uds:/tmp/unknown.sock", message: "who?" }),
      sends("t3", { to: "Release notes [de1954]", message: "hello", summary: "Greet" }),
      sends("t4", { to: "bridge:session_01", message: "far away" }),
    ]);
    expect(mailIn(rows)).toEqual([
      { to: "docs", agent: false, watch: false, text: "Yes, it is green." },
      { to: null, agent: false, watch: false, text: "who?" },
      { to: "Release notes", agent: false, watch: false, text: "hello" },
      { to: null, agent: false, watch: false, text: "far away" },
    ]);
  });

  test("a message to an own agent is told apart and carries the agent's task as its name", () => {
    const rows = presentItems([
      item({
        type: "assistant",
        message: {
          content: [
            { type: "tool_use", id: "a", name: "Agent", input: { description: "Map the code" } },
            { type: "tool_use", id: "b", name: "Agent", input: { description: "Read", name: "reader" } },
          ],
        },
      }),
      item({ type: "system", subtype: "task_started", task_id: "ac39", tool_use_id: "a" }),
      sends("t1", { to: "ac39", message: "go on" }),
      sends("t2", { to: "reader", message: "stop" }),
      sends("t3", { to: "gone", message: "x", recipient_kind: "agent" }),
    ]);
    expect(mailIn(rows).slice(2)).toEqual([
      { to: "Map the code", agent: true, watch: false, text: "go on" },
      { to: "reader", agent: true, watch: false, text: "stop" },
      { to: null, agent: true, watch: false, text: "x" },
    ]);
  });

  test("a message that did not get through is a failure although Claude's tool calls it none", () => {
    const rows = presentItems([
      sends("t1", { to: "docs", message: "a" }),
      answers("t1", { success: true, message: "on its way" }),
      sends("t2", { to: "docs", message: "b" }),
      answers("t2", { success: false, message: "No agent named 'docs' is reachable." }),
      sends("t3", { to: "docs", message: "c" }),
      answers("t3", "not json", true),
    ]);
    expect(
      rows.flatMap((row) => (row.type === "tool" ? [[row.result?.isError, row.result?.text]] : [])),
    ).toEqual([
      [false, "on its way"],
      [true, "No agent named 'docs' is reachable."],
      [true, "not json"],
    ]);
  });

  test("the answer of another tool that looks the same stays as it is", () => {
    const said = JSON.stringify({ success: false, message: "x" });
    const [row] = presentItems([
      item({
        type: "assistant",
        message: { content: [{ type: "tool_use", id: "t", name: "Bash", input: { command: "cat a.json" } }] },
      }),
      answers("t", said),
    ]);
    expect(row).toMatchObject({ result: { text: said, isError: false } });
    expect(row).not.toHaveProperty("mail");
  });

  test("asking to be told when a session rests is no message", () => {
    const rows = presentItems([sends("t1", { to: "docs", notify_when_idle: true })]);
    expect(mailIn(rows)).toEqual([{ to: "docs", agent: false, watch: true, text: "" }]);
  });

  test("a held message has one notice that follows its way, and goes when the message comes", () => {
    const lines = [hold("held")];
    const first = presentMore(null, lines, true);
    expect(first.rows).toMatchObject([
      { type: "notice", subtype: "peer_held", data: { from: "docs", state: "held", modes: true } },
    ]);
    const dropped = presentMore(first, [...lines, hold("dropped")]);
    expect(dropped.resumed).toBe(true);
    expect(dropped.rows).toMatchObject([{ data: { state: "dropped", modes: true } }]);
    const released = presentItems([...lines, hold("released"), item(heard("now?"))]);
    expect(released).toMatchObject([{ data: { state: "released" } }, { type: "peer", text: "now?" }]);
    expect(presentsItem(hold("held"))).toBe(true);
  });

  test("the end of a wait that began before the loaded part shows only when the message was lost", () => {
    expect(presentItems([hold("released")])).toEqual([]);
    expect(presentItems([hold("dropped")])).toMatchObject([{ data: { state: "dropped", modes: false } }]);
    expect(presentItems([hold("other"), hold("held", { message_uuid: 3 })])).toEqual([]);
  });

  test("what became of a sent message is told in few words, and words not known stay as Claude says them", () => {
    const told = (content: string) =>
      presentItems([item({ type: "system", subtype: "informational", level: "warning", content })])[0];
    const words = (what: string) =>
      `Cross-session message ${what} (recipient: @Yeni-Apex-durumu). More words (with brackets).`;
    for (const [what, state] of [
      ["held by the receiving session", "held"],
      ["released after approval", "released"],
      ["expired without approval", "expired"],
    ] as const) {
      expect(told(words(what))).toMatchObject({
        type: "notice",
        subtype: "mail_news",
        data: { state, to: "Yeni-Apex-durumu" },
      });
    }
    expect(told(words("refused by the receiving session"))).toMatchObject({
      subtype: "claude_says",
      data: { text: words("refused by the receiving session") },
    });
  });

  test("names learnt earlier still count when more lines come", () => {
    const lines = [item(heard("hi"))];
    const first = presentMore(null, lines, true);
    const more = presentMore(first, [...lines, sends("t1", { to: SOCKET, message: "yes" })]);
    expect(mailIn(more.rows)).toMatchObject([{ to: "docs" }]);
  });

  test("the line of an agent's step names what the message is about", () => {
    expect(toolSummary("SendMessage", { to: "main", summary: "Half way", message: "Long text" })).toBe(
      "Half way",
    );
    expect(toolSummary("SendMessage", { to: "main", message: "Long text" })).toBe("Long text");
  });
});
