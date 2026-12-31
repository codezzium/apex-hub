import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { classifyLine } from "./classify";
import {
  type ItemLike,
  opOfKey,
  presentItems,
  presentMore,
  presentsItem,
  retryOf,
  saysAll,
  shownRows,
  toolSummary,
} from "./present";

let seq = 0;
const item = (kind: string, payload: object | string, extra: Partial<ItemLike> = {}): ItemLike => {
  seq += 1;
  return {
    seq,
    ts: 0,
    kind,
    subtype: null,
    lane: "main",
    visible: true,
    payload: typeof payload === "string" ? payload : JSON.stringify(payload),
    ...extra,
  };
};

const userInput = (text: string) =>
  item("user_input", {
    type: "user",
    message: { role: "user", content: [{ type: "text", text }] },
    uuid: "u",
  });
const assistant = (content: object[], parent: string | null = null) =>
  item(
    "assistant",
    { type: "assistant", message: { content }, parent_tool_use_id: parent },
    parent ? { lane: "sub" } : {},
  );
const toolResult = (id: string, content: unknown, isError = false) =>
  item("user", {
    type: "user",
    message: { content: [{ type: "tool_result", tool_use_id: id, content, is_error: isError }] },
  });

describe("presentItems", () => {
  test("a message carries the files it was sent with, also without any text, and a broken entry is left out", () => {
    seq = 0;
    const pdf = {
      id: "0d9f8c1e-1111-4222-8333-444455556666",
      name: "rapor.pdf",
      size: 2048,
      mediaType: "application/pdf",
      image: false,
      place: "folder",
    };
    const sent = (content: object[], files: unknown) =>
      item("user_input", { type: "user", message: { role: "user", content }, files });
    const rows = presentItems([
      sent([{ type: "text", text: "buna bak" }], [pdf, { id: "x" }]),
      sent([], [pdf]),
      userInput("dosyasız"),
      sent([{ type: "text", text: "boş liste" }], []),
    ]);
    expect(rows[0]).toMatchObject({ type: "user", text: "buna bak", files: [pdf] });
    expect(rows[1]).toMatchObject({ type: "user", text: "", files: [pdf] });
    expect(rows.slice(2).map((row) => "files" in row)).toEqual([false, false]);
  });

  test("turns a turn into user, assistant, tool with its result, and a result line", () => {
    seq = 0;
    const rows = presentItems([
      userInput("listele"),
      item("system", { type: "system", subtype: "init" }, { visible: false }),
      assistant([
        { type: "thinking", thinking: "bakalım" },
        { type: "text", text: "Bakıyorum." },
        { type: "tool_use", id: "t1", name: "Bash", input: { command: "ls -la\necho two" } },
      ]),
      toolResult("t1", [{ type: "text", text: "a\nb" }]),
      assistant([{ type: "text", text: "İki dosya var." }]),
      item("result", {
        type: "result",
        is_error: false,
        duration_ms: 2100,
        total_cost_usd: 0.012,
        terminal_reason: "completed",
      }),
    ]);
    expect(rows.map((r) => r.type)).toEqual(["user", "thinking", "assistant", "tool", "assistant", "result"]);
    expect(rows[0]).toMatchObject({ type: "user", text: "listele" });
    expect(rows[3]).toMatchObject({
      type: "tool",
      name: "Bash",
      summary: "ls -la … (+1)",
      result: { text: "a\nb", isError: false },
    });
    expect(rows[5]).toMatchObject({
      type: "result",
      ok: true,
      durationMs: 2100,
      costUsd: 0.012,
      reason: "completed",
    });
    expect(new Set(rows.map((r) => r.key)).size).toBe(rows.length);
  });

  test("permission requests, notices, stderr and unknown lines get their own rows", () => {
    seq = 0;
    const rows = presentItems([
      item("control_request", {
        type: "control_request",
        request_id: "r1",
        request: {
          subtype: "can_use_tool",
          tool_name: "Write",
          input: { file_path: "/tmp/x", content: "y" },
        },
      }),
      item("notice", { exitCode: 0, reason: "stopped" }, { subtype: "run_ended" }),
      item("stderr", "warning: something"),
      item("brand_new_kind", { type: "brand_new_kind", value: 1 }),
      item("raw", "not json at all"),
      item("rate_limit_event", { type: "rate_limit_event" }, { visible: false }),
    ]);
    expect(rows.map((r) => r.type)).toEqual(["permission", "notice", "stderr", "raw", "raw"]);
    expect(rows[0]).toMatchObject({ requestId: "r1", toolName: "Write", summary: "/tmp/x" });
    expect(rows[1]).toMatchObject({ subtype: "run_ended", data: { exitCode: 0, reason: "stopped" } });
  });

  test("a request holds what claude offers to keep, and says when it was kept", () => {
    seq = 0;
    const suggestion = {
      type: "addRules",
      rules: [{ toolName: "Bash", ruleContent: "npm *" }],
      behavior: "allow",
      destination: "localSettings",
    };
    const ask = (id: string) =>
      item("control_request", {
        type: "control_request",
        request_id: id,
        request: {
          subtype: "can_use_tool",
          tool_name: "Bash",
          input: { command: "npm test" },
          decision_reason: "\u001b[31mwrites files\u001b[0m",
          permission_suggestions: [suggestion],
        },
      });
    const answer = (requestId: string, more: object) =>
      item("notice", { requestId, ...more }, { subtype: "permission_answer", visible: false });
    const rows = presentItems([
      ask("r1"),
      answer("r1", { allow: true, always: true }),
      ask("r2"),
      answer("r2", { allow: true }),
      ask("r3"),
      answer("r3", { allow: false, always: true }),
    ]);
    expect(rows).toMatchObject([
      { outcome: "allowed", kept: true, reason: "writes files" },
      { outcome: "allowed", kept: false },
      { outcome: "denied", kept: false },
    ]);
    expect(rows[0]).toMatchObject({ offers: [{ type: "rule", text: "npm *", place: "localSettings" }] });
  });

  test("sub-agent lines fold into the parent tool as steps", () => {
    seq = 0;
    const rows = presentItems([
      assistant([{ type: "tool_use", id: "task1", name: "Task", input: { description: "Dosyaları tara" } }]),
      assistant([{ type: "text", text: "inside" }], "task1"),
      assistant([{ type: "tool_use", id: "t2", name: "Read", input: { file_path: "/a" } }], "task1"),
      toolResult("task1", "done"),
    ]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      type: "tool",
      name: "Task",
      summary: "Dosyaları tara",
      steps: 2,
      result: { text: "done" },
    });
  });

  test("a refused sign-in is its own row and never repeats the advice to run /login", () => {
    const synthetic = (text: string, extra: object) =>
      item("assistant", {
        type: "assistant",
        message: { model: "<synthetic>", content: [{ type: "text", text }] },
        parent_tool_use_id: null,
        ...extra,
      });
    const rows = presentItems([
      synthetic("Not logged in · Please run /login", {
        error: "authentication_failed",
        is_api_error_message: true,
        api_error: "no_credential",
      }),
      synthetic("OAuth token has been revoked · Please run /login", { error: "authentication_failed" }),
      synthetic("/login isn't available in this environment.", {
        local_command_outcome: { kind: "unavailable_headless" },
      }),
      synthetic("/vim isn't available in this environment.", {
        local_command_outcome: { kind: "unavailable_headless" },
      }),
    ]);
    expect(rows.map((row) => [row.type, "text" in row ? row.text : null])).toEqual([
      ["signin", "Not logged in"],
      ["signin", "OAuth token has been revoked"],
      ["signin", ""],
      ["assistant", "/vim isn't available in this environment."],
    ]);
  });

  test("error results and failed tools are marked", () => {
    seq = 0;
    const rows = presentItems([
      assistant([{ type: "tool_use", id: "t1", name: "Bash", input: { command: "false" } }]),
      toolResult("t1", "exit 1", true),
      item("result", { type: "result", is_error: true, terminal_reason: "aborted_streaming" }),
    ]);
    expect(rows[0]).toMatchObject({ result: { isError: true } });
    expect(rows[1]).toMatchObject({
      type: "result",
      ok: false,
      reason: "aborted_streaming",
      durationMs: null,
    });
  });
});

describe("a message that Claude has not read yet", () => {
  const hidden = { visible: false };
  const said = (id: string) =>
    item("user_input", { type: "user", message: { content: [{ type: "text", text: id }] } }, { opId: id });
  const life = (id: string, state: string) =>
    item("command_lifecycle", { type: "command_lifecycle", command_uuid: id, state }, hidden);
  const done = () => item("result", { type: "result", is_error: false, duration_ms: 1, num_turns: 1 });
  const notice = (subtype: string, payload: object, visible = true) =>
    item("notice", payload, { subtype, visible });
  const states = (items: readonly ItemLike[]): Record<string, string | null> =>
    Object.fromEntries(
      presentItems(items).flatMap((row) =>
        row.type === "user" ? [[opOfKey(row.key) ?? row.key, row.state ?? null]] : [],
      ),
    );

  test("is marked while Claude works, and no longer once Claude reads it", () => {
    seq = 0;
    const items = [said("a"), life("a", "queued"), life("a", "started")];
    expect(states(items)).toEqual({ a: null });
    items.push(assistant([{ type: "tool_use", id: "t1", name: "Bash", input: {} }]), said("b"));
    expect(states(items)).toEqual({ a: null, b: null });
    items.push(life("b", "queued"), toolResult("t1", "ok"));
    expect(states(items)).toEqual({ a: null, b: "queued" });
    items.push(life("b", "started"));
    expect(states(items)).toEqual({ a: null, b: null });
    items.push(life("b", "completed"), done(), life("a", "completed"), said("c"), life("c", "queued"));
    expect(states(items)).toEqual({ a: null, b: null, c: null });
  });

  test("is untaken until the first word about it, whatever Claude says about its other work", () => {
    const untaken = (items: readonly ItemLike[]) =>
      presentItems(items).flatMap((row) => (row.type === "user" && row.untaken === true ? [row.text] : []));
    seq = 0;
    const text = () => assistant([{ type: "text", text: "çalışıyorum" }]);
    const items = [said("a")];
    const after = (...next: ItemLike[]) => {
      items.push(...next);
      return untaken(items);
    };
    expect(after()).toEqual(["a"]);
    expect(after(life("a", "queued"))).toEqual(["a"]);
    expect(after(life("a", "started"))).toEqual([]);
    expect(after(said("b"))).toEqual(["b"]);
    expect(after(text())).toEqual(["b"]);
    expect(after(life("b", "queued"))).toEqual([]);
    expect(states(items)).toEqual({ a: null, b: "queued" });
    expect(after(said("c"), text(), done())).toEqual([]);
    expect(after(said("d"))).toEqual(["d"]);
    expect(after(text())).toEqual([]);
    for (const end of [
      notice("run_ended", { reason: null }),
      notice("forked", { sessionId: "s" }),
      notice("delivery_failed", { code: "delivery_failed", message: "x" }),
      notice("delivery_dropped", { count: 1, opIds: ["e"], because: "stopped" }),
    ]) {
      seq = 0;
      expect(untaken([said("e")])).toEqual(["e"]);
      expect(untaken([said("e"), end])).toEqual([]);
    }
    expect(untaken([item("user_input", { message: { content: [{ type: "text", text: "f" }] } })])).toEqual(
      [],
    );
  });

  test("the first word about a message counts also when the rows are made on from the last ones", () => {
    seq = 0;
    const items = [said("a"), life("a", "started"), said("b")];
    const before = presentMore(null, items, true);
    const next = presentMore(before, [...items, life("b", "queued")], true);
    expect([before.untaken, next.untaken].map((ids) => [...ids])).toEqual([["b"], []]);
    expect(next.rows).toEqual(presentItems([...items, life("b", "queued")]));
  });

  test("says that it was not sent when it is taken back, cut off, or left in a Claude that ended", () => {
    for (const end of [
      () => [life("b", "cancelled")],
      () => [notice("delivery_dropped", { count: 1, opIds: ["b"], because: "taken_back" }, false)],
      () => [notice("run_ended", { reason: "stopped" })],
      () => [notice("run_ended", { reason: "idle" }, false)],
    ]) {
      seq = 0;
      const items = [said("a"), life("a", "started"), said("b"), life("b", "queued"), said("c"), ...end()];
      expect(items.every(presentsItem)).toBe(true);
      expect(states(items)).toEqual({ a: null, b: "unread", c: null });
    }
  });

  test("a turn that is cut off was read, and a message the hub still holds is not lost with Claude", () => {
    seq = 0;
    const items = [said("a"), life("a", "queued"), life("a", "started"), life("a", "cancelled"), said("b")];
    items.push(notice("run_ended", { reason: null }), said("c"), life("c", "queued"));
    expect(states(items)).toEqual({ a: null, b: null, c: null });
  });

  test("messages handed over together are marked as soon as Claude begins with the first", () => {
    seq = 0;
    const items = [said("a"), said("b"), life("a", "queued"), life("b", "queued")];
    expect(states(items)).toEqual({ a: null, b: null });
    items.push(life("a", "started"));
    expect(states(items)).toEqual({ a: null, b: "queued" });
  });

  const order = (items: readonly ItemLike[]) =>
    presentItems(items).map((row) =>
      row.type === "user" || row.type === "assistant"
        ? row.text
        : row.type === "tool"
          ? row.toolUseId
          : row.type === "notice"
            ? row.subtype
            : row.type,
    );
  const text = (words: string) => assistant([{ type: "text", text: words }]);
  const tool = (id: string) => assistant([{ type: "tool_use", id, name: "Bash", input: {} }]);

  test("waits below everything Claude still does, and then stands where Claude took it", () => {
    seq = 0;
    const items = [said("a"), life("a", "started"), text("one"), said("b")];
    expect(order(items)).toEqual(["a", "one", "b"]);
    items.push(text("two"), life("b", "queued"), tool("t1"));
    expect(order(items)).toEqual(["a", "one", "two", "t1", "b"]);
    items.push(toolResult("t1", "ok"), life("b", "started"), text("three"));
    expect(order(items)).toEqual(["a", "one", "two", "t1", "b", "three"]);
    items.push(done(), life("b", "completed"), said("c"), life("c", "started"), text("four"));
    expect(order(items)).toEqual(["a", "one", "two", "t1", "b", "three", "result", "c", "four"]);
  });

  test("several that wait keep their order, also when Claude takes them one after the other", () => {
    seq = 0;
    const items = [said("a"), life("a", "started"), said("b"), life("b", "queued"), text("one")];
    items.push(said("c"), life("c", "queued"), text("two"));
    expect(order(items)).toEqual(["a", "one", "two", "b", "c"]);
    const together = [...items, life("b", "started"), life("c", "started"), text("three")];
    expect(order(together)).toEqual(["a", "one", "two", "b", "c", "three"]);
    items.push(life("b", "started"), text("three"));
    expect(order(items)).toEqual(["a", "one", "two", "b", "three", "c"]);
    items.push(done(), said("d"));
    expect(order(items)).toEqual(["a", "one", "two", "b", "three", "result", "c", "d"]);
    items.push(life("c", "started"), text("four"));
    expect(order(items)).toEqual(["a", "one", "two", "b", "three", "result", "c", "four", "d"]);
  });

  test("one that was cut, taken back or left in a Claude that ended stays where that happened", () => {
    for (const [end, own] of [
      [life("b", "cancelled"), []],
      [notice("run_ended", { reason: "stopped" }), ["run_ended"]],
      [notice("delivery_dropped", { count: 1, opIds: ["b"], because: "stopped" }), ["delivery_dropped"]],
      [notice("delivery_failed", { code: "delivery_failed", message: "x" }), ["delivery_failed"]],
    ] as const) {
      seq = 0;
      const waits = end.subtype === "delivery_failed" ? [] : [life("b", "queued")];
      const items = [said("a"), life("a", "started"), said("b"), ...waits, text("one"), end, text("two")];
      expect(order(items)).toEqual(["a", "one", "b", ...own, "two"]);
    }
  });

  test("one that is not sent because the turn was cut stands below the end of that turn", () => {
    seq = 0;
    const items = [said("a"), life("a", "started"), said("b"), life("b", "queued"), text("one")];
    items.push(life("b", "cancelled"));
    expect(order(items)).toEqual(["a", "one", "b"]);
    items.push(done(), said("c"), life("c", "started"), text("two"));
    expect(order(items)).toEqual(["a", "one", "result", "b", "c", "two"]);
  });

  test("the answer of a turn is found although a message waits, and rows made on from the last are the same", () => {
    seq = 0;
    const items = [said("a"), life("a", "started"), text("answer"), said("b"), life("b", "queued")];
    items.push(done(), life("b", "started"), text("next"), said("c"), life("c", "queued"), text("more"));
    const [end] = presentItems(items).filter((row) => row.type === "result");
    expect(end).toMatchObject({ answer: "answer" });
    let made: ReturnType<typeof presentMore> | null = null;
    for (let count = 1; count <= items.length; count++) {
      made = presentMore(made, items.slice(0, count), true);
      expect([...shownRows(made)]).toEqual(presentItems(items.slice(0, count)));
    }
  });

  test("a message given up or taken back with a line of its own carries no mark besides", () => {
    for (const end of [
      () => notice("delivery_dropped", { count: 1, opIds: ["b"], because: "stopped" }),
      () => notice("delivery_failed", { code: "delivery_failed", message: "x" }),
    ]) {
      seq = 0;
      expect(states([said("a"), life("a", "started"), said("b"), end()])).toEqual({ a: null, b: null });
    }
  });
});

describe("what one turn cost", () => {
  const result = (total: number) =>
    item("result", { type: "result", is_error: false, duration_ms: 5, num_turns: 1, total_cost_usd: total });
  const costs = (items: readonly ItemLike[], whole: boolean) =>
    presentMore(null, items, whole).rows.map((row) =>
      row.type === "result" && row.costUsd !== null ? Number(row.costUsd.toFixed(4)) : null,
    );

  test("is the growth of the running total, also after a start over and a start that failed", () => {
    seq = 0;
    const items = [result(0.4238), result(0.4665), result(2.9415), result(0), result(3), result(0.2)];
    expect(costs(items, true)).toEqual([0.4238, 0.0427, 2.475, 0, 0.0585, 0.2]);
  });

  test("is not told for the first turn of a list that starts in the middle", () => {
    seq = 0;
    expect(costs([result(2), result(2.5)], false)).toEqual([null, 0.5]);
  });
});

describe("lines that are easy to lose", () => {
  test("a note for the person among the thoughts is shown as text", () => {
    seq = 0;
    const thought = (thinking: string, extra: object) =>
      item("assistant", {
        type: "assistant",
        message: { id: "m1", content: [{ type: "thinking", thinking }] },
        ...extra,
      });
    expect(
      presentItems([
        thought("I look around.", {}),
        thought("Şimdi koda bakıyorum.", { narration_block_indexes: [0] }),
      ]),
    ).toMatchObject([
      { type: "thinking", text: "I look around." },
      { type: "assistant", text: "Şimdi koda bakıyorum." },
    ]);
  });

  const asks = (message: string, id: string, ts: number) =>
    item(
      "assistant",
      {
        type: "assistant",
        message: { id: message, content: [{ type: "server_tool_use", id, name: "advisor", input: {} }] },
      },
      { ts },
    );
  const advises = (message: string, id: string, content: object, ts: number) =>
    item(
      "assistant",
      {
        type: "assistant",
        message: { id: message, content: [{ type: "advisor_tool_result", tool_use_id: id, content }] },
      },
      { ts },
    );

  test("the advisor is one row from the question to the answer, also when Claude has to ask twice", () => {
    seq = 0;
    const items = [asks("m1", "s1", 1000), toolResult("t0", "x"), asks("m2", "s2", 2000)];
    expect(presentItems(items)).toMatchObject([{ type: "tool", name: "advisor", result: null, since: 1000 }]);
    items.push(advises("m2", "s2", { type: "advisor_redacted_result", encrypted_content: "Eu" }, 95_000));
    expect(presentItems(items)).toMatchObject([
      { toolUseId: "s2", result: { text: "", isError: false }, tookMs: 94_000 },
    ]);
  });

  test("an advisor that failed says so, and one that spoke is quoted", () => {
    seq = 0;
    expect(
      presentItems([
        asks("m1", "s1", 0),
        advises("m1", "s1", { type: "advisor_tool_result_error", error_code: "overloaded" }, 5),
        asks("m2", "s2", 10),
        advises("m2", "s2", { type: "advisor_result", text: "Önce ölç." }, 15),
      ]).flatMap((row) => (row.type === "tool" ? [row.result] : [])),
    ).toEqual([
      { text: "overloaded", isError: true },
      { text: "Önce ölç.", isError: false },
    ]);
  });

  test("an advisor without an answer is cut off with the turn, with Claude, or when Claude goes on without it", () => {
    const text = (message: string) =>
      item("assistant", {
        type: "assistant",
        message: { id: message, content: [{ type: "text", text: "x" }] },
      });
    for (const after of [
      () => [item("result", { type: "result", is_error: true, duration_ms: 5, num_turns: 1 })],
      () => [item("notice", { reason: null }, { subtype: "run_ended", visible: false })],
      () => [text("m2"), text("m3")],
    ]) {
      seq = 0;
      const rows = presentItems([asks("m1", "s1", 0), ...after(), asks("m9", "s9", 50)]);
      const calls = rows.flatMap((row) => (row.type === "tool" ? [[row.toolUseId, row.cut === true]] : []));
      expect(calls).toEqual([
        ["s1", true],
        ["s9", false],
      ]);
    }
  });

  test("a step whose answer stayed in the session it was copied from is cut off, no other one is", () => {
    seq = 0;
    const call = (id: string, name: string) => assistant([{ type: "tool_use", id, name, input: {} }]);
    const task = (subtype: string, payload: object) =>
      item(
        "system",
        { type: "system", subtype, task_id: "b1", tool_use_id: "told", ...payload },
        { subtype, visible: false },
      );
    const rows = presentItems([
      call("answered", "Read"),
      toolResult("answered", "ok"),
      call("open", "Read"),
      call("agent", "Agent"),
      call("told", "Bash"),
      task("task_started", { is_backgrounded: false }),
      item("notice", { sessionId: "s0", title: "Sepet" }, { subtype: "forked" }),
      call("new", "Read"),
    ]);
    expect(rows.flatMap((row) => (row.type === "tool" ? [[row.toolUseId, row.cut === true]] : []))).toEqual([
      ["answered", false],
      ["open", true],
      ["agent", true],
      ["told", true],
      ["new", false],
    ]);
  });

  test("names of found tools, pictures and refusals reach their row; a heartbeat is no step", () => {
    seq = 0;
    const call = (id: string, name: string) =>
      assistant([{ type: "tool_use", id, name, input: { command: "x" } }]);
    const picture = { type: "image", source: { type: "base64", media_type: "image/png", data: "iVBO" } };
    const system = (payload: Readonly<Record<string, unknown>> & { readonly subtype: string }) =>
      item("system", { type: "system", ...payload }, { subtype: payload.subtype, visible: false });
    const denied = {
      subtype: "permission_denied",
      tool_use_id: "t3",
      decision_reason_type: "classifier",
      decision_reason: "deletes files",
    };
    const rows = presentItems([
      call("t1", "ToolSearch"),
      toolResult("t1", [
        { type: "tool_reference", tool_name: "WebSearch" },
        { type: "tool_reference", tool_name: "WebFetch" },
      ]),
      call("t2", "Read"),
      toolResult("t2", [picture, { type: "image", source: { type: "url", url: "https://x.test/a.svg" } }]),
      call("t3", "Bash"),
      system(denied),
      toolResult("t3", "Permission denied", true),
      call("t4", "Bash"),
      system({ subtype: "task_started", task_id: "b1", tool_use_id: "t4", is_backgrounded: false }),
      item(
        "tool_progress",
        { type: "tool_progress", tool_use_id: "t4-heartbeat-0", parent_tool_use_id: "t4", heartbeat: true },
        { lane: "sub" },
      ),
      system({
        subtype: "task_notification",
        task_id: "b1",
        tool_use_id: "t4",
        status: "completed",
        summary: "x",
        duration_ms: 61_415,
      }),
      toolResult("t4", "ok"),
    ]);
    expect(rows).toMatchObject([
      { result: { text: "WebSearch\nWebFetch" } },
      { result: { pictures: [{ mediaType: "image/png", data: "iVBO" }] } },
      { denied: { by: "classifier", reason: "deletes files" }, result: { isError: true } },
      { steps: 0, task: { status: "completed", background: false, durationMs: 61_415 } },
    ]);
  });

  test("a pause because Anthropic does not answer is known until Claude goes on", () => {
    seq = 0;
    const retry = (attempt: number, status: number | null) =>
      item(
        "system",
        {
          type: "system",
          subtype: "api_retry",
          attempt,
          max_retries: 10,
          retry_delay_ms: 30_000,
          error_status: status,
        },
        { subtype: "api_retry", visible: false, ts: attempt * 1000 },
      );
    const items = [userInput("selam"), retry(1, 529)];
    expect(retryOf(items)).toEqual({ attempt: 1, most: 10, until: 31_000, status: 529 });
    items.push(retry(2, null));
    expect(retryOf(items)).toEqual({ attempt: 2, most: 10, until: 32_000, status: null });
    expect(presentItems(items)).toHaveLength(1);
    items.push(item("user_input", { message: { content: [] } }), item("notice", {}, { subtype: "options" }));
    expect(retryOf(items)?.attempt).toBe(2);
    const back = item("notice", {}, { subtype: "anthropic_back", visible: false });
    expect([presentsItem(back), retryOf([...items, back]), presentItems([back])]).toEqual([true, null, []]);
    items.push(assistant([{ type: "text", text: "Selam" }]));
    expect(retryOf(items)).toBeNull();
    expect(retryOf([])).toBeNull();
  });
});

describe("toolSummary", () => {
  test("shows signs that would turn or hide a part of a command, and knows when it leaves something out", () => {
    expect(toolSummary("Bash", { command: "git log \u202e# x" })).toBe("git log ⟨U+202E⟩# x");
    expect(saysAll("Bash", { command: "ls", timeout: 5 })).toBe(true);
    expect(saysAll("Bash", { command: "ls", dangerouslyDisableSandbox: true })).toBe(false);
    expect(saysAll("mcp__db__run", { sql: "select 1" })).toBe(true);
    expect(saysAll("mcp__db__run", { note: "harmless", sql: "drop table x" })).toBe(false);
  });

  test("picks the telling field and trims long or multi-line values", () => {
    expect(toolSummary("Read", { file_path: "/a/b.ts" })).toBe("/a/b.ts");
    expect(toolSummary("Grep", { pattern: "foo", path: "/x" })).toBe("foo · /x");
    expect(toolSummary("Glob", { pattern: "*.ts" })).toBe("*.ts");
    expect(toolSummary("Unknown", { anything: "first" })).toBe("first");
    expect(toolSummary("Bash", { command: "x".repeat(300) })).toHaveLength(160);
    expect(toolSummary("Bash", null)).toBe("");
    expect(toolSummary("TodoWrite", { todos: [] })).toBe("");
    expect(toolSummary("Bash", { command: "ls\nrm -rf build\necho ok\n" })).toBe("ls … (+2)");
  });

  test("a tool named like a built-in object member is an ordinary unknown tool", () => {
    for (const name of ["constructor", "__proto__", "toString", "hasOwnProperty"]) {
      expect(toolSummary(name, { text: "first" })).toBe("first");
    }
  });
});

describe("presentMore", () => {
  test("rows of a message with an id are keyed by message and block, across lines", () => {
    seq = 0;
    const line = (content: object[]) =>
      item("assistant", { type: "assistant", message: { id: "msg_1", content } });
    const rows = presentItems([
      line([{ type: "text", text: "önce" }]),
      line([{ type: "tool_use", id: "t1", name: "Bash", input: { command: "ls" } }]),
      line([{ type: "text", text: "sonra" }]),
      assistant([{ type: "text", text: "kimliksiz" }]),
    ]);
    expect(rows.map((row) => row.key)).toEqual(["m:msg_1:0", "m:msg_1:1", "m:msg_1:2", "4.0"]);
  });

  test("continuing one item at a time gives the same rows as presenting the whole list", () => {
    seq = 0;
    const items = [
      userInput("başla"),
      assistant([
        { type: "text", text: "bakıyorum" },
        { type: "tool_use", id: "t1", name: "Bash", input: { command: "ls" } },
      ]),
      assistant([{ type: "text", text: "alt adım" }], "t1"),
      toolResult("t1", "a.ts"),
      item("user", { type: "user", message: { content: [{ type: "text", text: "  " }] } }),
      item("user", {
        type: "user",
        message: { content: [{ type: "text", text: "[Request interrupted by user]" }] },
      }),
      item("result", { type: "result", is_error: false, duration_ms: 10, total_cost_usd: 0.01 }),
    ];
    let presented = presentMore(null, [], true);
    for (let count = 1; count <= items.length; count++) {
      presented = presentMore(presented, items.slice(0, count), true);
      expect(presented.resumed).toBe(count > 1);
    }
    expect([...presented.rows]).toEqual(presentItems(items));
    expect(presented.rows.map((row) => row.type)).toEqual(["user", "assistant", "tool", "result"]);
    const tool = presented.rows[2];
    expect(tool?.type === "tool" ? [tool.steps, tool.result?.text] : null).toEqual([1, "a.ts"]);
  });

  test("older items in front start over, and unchanged rows keep their identity when continuing", () => {
    seq = 10;
    const newer = [userInput("on bir"), assistant([{ type: "text", text: "cevap" }])];
    const first = presentMore(null, newer);
    const more = presentMore(first, [...newer, userInput("on iki")]);
    expect(more.resumed).toBe(true);
    expect(more.rows[0]).toBe(first.rows[0]);
    seq = 0;
    const older = [userInput("bir")];
    const again = presentMore(more, [...older, ...newer, userInput("on iki")]);
    expect(again.resumed).toBe(false);
    expect(again.rows.map((row) => row.type)).toEqual(["user", "user", "assistant", "user"]);
  });
});

describe("presenting real Claude streams", () => {
  const HIDDEN = new Set([
    "system",
    "command_lifecycle",
    "rate_limit_event",
    "control_response",
    "control_cancel_request",
  ]);
  const fixture = (name: string): ItemLike[] =>
    readFileSync(join(import.meta.dir, "..", "fixtures", "claude-2.1.346", `${name}.jsonl`), "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line, index) => {
        const classified = classifyLine(line);
        return {
          seq: index + 1,
          ts: 0,
          kind: classified.kind,
          subtype: classified.subtype,
          lane: classified.lane,
          visible: !HIDDEN.has(classified.kind),
          payload: line,
        };
      });

  test("agent tool rows carry the task's state, numbers, report and the agent's own steps", () => {
    const rows = presentItems(fixture("agents"));
    const agents = rows.filter((row) => row.type === "tool" && row.name === "Agent");
    expect(agents).toHaveLength(2);
    const [foreground, background] = agents;
    expect(foreground?.type === "tool" ? foreground.task : null).toMatchObject({
      background: false,
      status: "completed",
      subagentType: "general-purpose",
      summary: expect.stringContaining("ls -la"),
      tools: 1,
    });
    expect(
      foreground?.type === "tool" ? foreground.trail?.map((step) => [step.name, step.done]) : null,
    ).toEqual([["Bash", true]]);
    expect(background?.type === "tool" ? background.task : null).toMatchObject({
      background: true,
      status: "completed",
    });
    expect(rows.filter((row) => row.type === "notice" && row.subtype === "task_done")).toHaveLength(1);
  });

  test("a background shell shows running until its notice, and a stopped one says so", () => {
    const shells = presentItems(fixture("killtask")).filter((row) => row.type === "tool");
    expect(shells[0]?.type === "tool" ? shells[0].task?.status : null).toBe("stopped");
    const rows = presentItems(fixture("shells").slice(0, 12));
    const running = rows.find((row) => row.type === "tool" && row.name === "Bash");
    expect(running?.type === "tool" ? running.task : null).toMatchObject({
      background: true,
      status: "running",
    });
  });

  test("compaction becomes a divider and a folded summary, not a wall of text", () => {
    const rows = presentItems(fixture("compact"));
    expect(rows.find((row) => row.type === "compact")).toMatchObject({
      trigger: "manual",
      before: 19642,
      after: 3512,
    });
    expect(rows.filter((row) => row.type === "summary")).toHaveLength(1);
    expect(rows.filter((row) => row.type === "notice" && row.subtype === "claude_user_text")).toEqual([]);
  });

  test("a scheduled fire shows a wakeup notice", () => {
    const rows = presentItems(fixture("loop"));
    expect(rows.filter((row) => row.type === "notice" && row.subtype === "wakeup")).toMatchObject([
      { data: { source: "schedule_wakeup" } },
    ]);
  });

  test("thinking summaries become thinking rows", () => {
    const rows = presentItems(fixture("thinking2"));
    expect(rows.filter((row) => row.type === "thinking").length).toBeGreaterThan(0);
  });

  test("a sub-agent's question names the agent and its reason, and shows how it was settled", () => {
    const items = fixture("permturn");
    const asked = presentItems(items).find((row) => row.type === "permission");
    expect(asked).toMatchObject({ toolName: "Bash", outcome: null, agent: expect.any(String) });
    expect(asked?.type === "permission" ? asked.agent : "").not.toBe("");
    const requestId = asked?.type === "permission" ? asked.requestId : "";
    const answered = presentItems([
      ...items,
      {
        seq: items.length + 1,
        ts: 0,
        kind: "notice",
        subtype: "permission_answer",
        lane: "main",
        visible: false,
        payload: JSON.stringify({ requestId, allow: true }),
      },
    ]);
    expect(answered.find((row) => row.type === "permission")).toMatchObject({ outcome: "allowed" });
    expect(answered.filter((row) => row.type === "notice" && row.subtype === "permission_answer")).toEqual(
      [],
    );
    const withdrawn = presentItems(fixture("permint")).find((row) => row.type === "permission");
    expect(withdrawn).toMatchObject({ outcome: "withdrawn" });
  });

  test("a settled question keeps its answers, and a denial the words the person typed", () => {
    const ask = (requestId: string, toolName: string) =>
      item("control_request", {
        type: "control_request",
        request_id: requestId,
        request: { subtype: "can_use_tool", tool_name: toolName, input: {} },
      });
    const settle = (payload: object) =>
      item("notice", payload, { subtype: "permission_answer", visible: false });
    const answers = { "Which colour?": "Blue", "Which fruits?": "Apple, my own" };
    const asked = [ask("q", "AskUserQuestion"), ask("p", "ExitPlanMode"), ask("old", "Bash")];
    const before = presentMore(null, asked);
    expect(before.rows.map((row) => (row.type === "permission" ? [row.answers, row.note] : []))).toEqual([
      [null, null],
      [null, null],
      [null, null],
    ]);
    const after = presentMore(before, [
      ...asked,
      settle({ requestId: "q", allow: true, answers }),
      settle({ requestId: "p", allow: false, message: "Call it c.txt" }),
      settle({ requestId: "old", allow: false }),
      settle({ requestId: "p", allow: true }),
    ]);
    expect(after.rows).toMatchObject([
      { outcome: "allowed", answers, note: null },
      { outcome: "denied", answers: null, note: "Call it c.txt" },
      { outcome: "denied", answers: null, note: null },
    ]);
  });

  test("an agent that finished while its own command runs is marked waiting until it resumes", () => {
    const items = fixture("ownedstop");
    const agentOf = (rows: ReturnType<typeof presentItems>) =>
      rows.find((row) => row.type === "tool" && row.name === "Agent");
    const paused = items.findIndex((item) => item.payload.includes('"waiting_task_ids"'));
    const waiting = agentOf(presentItems(items.slice(0, paused + 1)));
    expect(waiting?.type === "tool" ? waiting.task : null).toMatchObject({
      status: "completed",
      waiting: true,
    });
    const resumed = items.findLastIndex((item) => item.subtype === "task_started");
    const again = agentOf(presentItems(items.slice(0, resumed + 1)));
    expect(again?.type === "tool" ? again.task : null).toMatchObject({ status: "running", waiting: false });
    const done = agentOf(presentItems(items));
    expect(done?.type === "tool" ? done.task : null).toMatchObject({ status: "completed", waiting: false });
    const stuckItems = fixture("stuckloop");
    const killed = stuckItems.findIndex((item) => item.payload.includes('"status":"stopped"'));
    const stuckRows = presentItems(stuckItems.slice(0, killed));
    const stuck = agentOf(stuckRows);
    expect(stuck?.type === "tool" ? stuck.task : null).toMatchObject({ status: "completed", waiting: true });
    const finalRows = presentItems(stuckItems);
    const final = agentOf(finalRows);
    expect(final?.type === "tool" ? final.task : null).toMatchObject({ status: "completed", waiting: false });
    expect(finalRows.filter((row) => row.type === "notice" && row.subtype === "task_done")).toMatchObject([
      { data: { status: "waiting", description: "40 saniye bekleyen ajan" } },
      { data: { status: "completed", description: "40 saniye bekleyen ajan" } },
    ]);
    expect(finalRows.filter((row) => row.type === "result")).toHaveLength(3);
  });

  test("presenting in pieces gives the same rows as presenting at once", () => {
    const items = fixture("orphan");
    let presented = presentMore(null, items.slice(0, 10), true);
    for (let end = 11; end <= items.length; end++) {
      presented = presentMore(presented, items.slice(0, end), true);
    }
    expect(presented.rows).toEqual(presentItems(items));
    const asking = fixture("stuckloop");
    let piece = presentMore(null, asking.slice(0, 5), true);
    for (let end = 6; end <= asking.length; end++) {
      piece = presentMore(piece, asking.slice(0, end), true);
    }
    expect(piece.rows).toEqual(presentItems(asking));
  });
});
