import { describe, expect, test } from "bun:test";
import { agentSteps, stepOutput, type ToolRow, taskCard } from "./agent-steps";
import { type ItemLike, presentItems, presentMore } from "./present";

const recording = () => {
  let seq = 0;
  const items: ItemLike[] = [];
  const add = (kind: string, payload: object, subtype: string | null, parent: string | null): void => {
    seq += 1;
    items.push({
      seq,
      ts: seq * 1000,
      kind,
      subtype,
      lane: parent === null ? "main" : "sub",
      visible: kind !== "system",
      payload: JSON.stringify({ type: kind, parent_tool_use_id: parent, ...payload }),
    });
  };
  return {
    items,
    say: (blocks: object[], parent: string | null = null) =>
      add("assistant", { message: { content: blocks } }, null, parent),
    prompt: (text: string, parent: string) =>
      add("user", { message: { content: [{ type: "text", text }] } }, null, parent),
    answer: (id: string, content: unknown, parent: string | null = null, extra: object = {}, bad = false) =>
      add(
        "user",
        {
          message: { content: [{ type: "tool_result", tool_use_id: id, content, is_error: bad }] },
          ...extra,
        },
        null,
        parent,
      ),
    task: (subtype: string, extra: object) => add("system", { subtype, ...extra }, subtype, null),
  };
};

const use = (id: string, name: string, input: object = {}) => ({ type: "tool_use", id, name, input });
const words = (text: string) => ({ type: "text", text });

const cardIn = (items: readonly ItemLike[], id: string): ToolRow => {
  const row = presentItems(items).find((entry) => entry.type === "tool" && entry.toolUseId === id);
  if (row?.type !== "tool") {
    throw new Error(`no card for ${id}`);
  }
  return row;
};

const busyAgent = (count: number) => {
  const log = recording();
  log.say([use("agent-1", "Agent", { description: "Count files" })]);
  for (let index = 0; index < count; index++) {
    log.say([use(`step-${index}`, "Read", { file_path: `f${index}.ts` })], "agent-1");
    log.answer(`step-${index}`, `content ${index}`, "agent-1");
  }
  return log;
};

describe("agent steps", () => {
  test("the row keeps the last forty steps and counts the rest, the full list is built from the items", () => {
    const { items } = busyAgent(55);
    const card = cardIn(items, "agent-1");
    expect(card.trail).toHaveLength(40);
    expect(card.earlier).toBe(15);
    const all = agentSteps(items, card);
    expect(all).toHaveLength(55);
    expect(all.slice(15)).toEqual([...(card.trail ?? [])]);
    expect(all.every((step) => step.done)).toBe(true);
  });

  test("a card with few steps has no count of earlier ones", () => {
    const { items } = busyAgent(3);
    expect(cardIn(items, "agent-1").earlier).toBeUndefined();
  });

  test("counting goes on the same when the rows are extended item by item", () => {
    const { items } = busyAgent(50);
    let presented = presentMore(null, items.slice(0, 1));
    for (let end = 2; end <= items.length; end++) {
      presented = presentMore(presented, items.slice(0, end));
    }
    expect(presented.rows).toEqual(presentItems(items));
  });

  test("the agent's own words and thoughts stand between its steps, its task text does not", () => {
    const log = recording();
    log.say([use("agent-1", "Agent")]);
    log.prompt("Do the thing", "agent-1");
    log.say([{ type: "thinking", thinking: "Where to start" }, words("I look first")], "agent-1");
    log.say([use("a", "Bash", { command: "ls" })], "agent-1");
    log.say([words("   ")], "agent-1");
    log.answer("a", "no such folder", "agent-1", {}, true);
    log.say([words("Nothing there")], "agent-1");
    const card = cardIn(log.items, "agent-1");
    expect(card.trail?.map((step) => [step.name, step.text ?? step.summary, step.failed])).toEqual([
      ["thinking", "Where to start", false],
      ["text", "I look first", false],
      ["Bash", "ls", true],
      ["text", "Nothing there", false],
    ]);
    expect(new Set(card.trail?.map((step) => step.key)).size).toBe(4);
    expect(agentSteps(log.items, card)).toEqual([...(card.trail ?? [])]);
  });

  test("steps of two agents that work at once do not mix", () => {
    const log = recording();
    log.say([use("one", "Agent")]);
    log.say([use("two", "Agent")]);
    log.say([use("a", "Read")], "one");
    log.say([use("b", "Grep")], "two");
    log.answer("a", "A", "one");
    expect(agentSteps(log.items, cardIn(log.items, "one")).map((step) => step.toolUseId)).toEqual(["a"]);
    expect(
      agentSteps(log.items, cardIn(log.items, "two")).map((step) => [step.toolUseId, step.done]),
    ).toEqual([["b", false]]);
  });

  test("a step gives its input at once and its answer when there is one", () => {
    const log = recording();
    const edit = { file_path: "/p/a.ts", old_string: "x", new_string: "y" };
    log.say([use("agent-1", "Agent")]);
    log.say([use("a", "Edit", edit)], "agent-1");
    const card = cardIn(log.items, "agent-1");
    expect(stepOutput(log.items, card, "a")).toEqual({ name: "Edit", input: edit, result: null });
    log.answer("a", [words("line one"), words("line two")], "agent-1", { tool_use_result: { ok: 1 } });
    expect(stepOutput(log.items, card, "a")).toEqual({
      name: "Edit",
      input: edit,
      result: { text: "line one\nline two", isError: false, detail: { ok: 1 } },
    });
    expect(stepOutput(log.items, card, "missing")).toBeNull();
  });

  test("a full list of a long agent is quick to build", () => {
    const { items } = busyAgent(3000);
    const card = cardIn(items, "agent-1");
    const started = performance.now();
    for (let round = 0; round < 10; round++) {
      agentSteps(items, card);
    }
    expect((performance.now() - started) / 10).toBeLessThan(50);
  });
});

describe("the card of a task", () => {
  const nested = () => {
    const log = recording();
    log.say([use("agent-1", "Agent")]);
    log.task("task_started", { task_id: "t-agent", tool_use_id: "agent-1", is_backgrounded: true });
    log.say([use("inner", "Agent")], "agent-1");
    log.task("task_started", {
      task_id: "t-inner",
      tool_use_id: "inner",
      parent_task_id: "t-agent",
      owned_by_subagent: true,
      is_backgrounded: true,
    });
    log.say([use("shell", "Bash")], "inner");
    log.task("task_started", {
      task_id: "t-shell",
      tool_use_id: "shell",
      parent_task_id: "t-inner",
      owned_by_subagent: true,
      is_backgrounded: true,
    });
    return log.items;
  };
  const cardOf = (items: readonly ItemLike[], taskId: string, parentTaskId?: string | null) =>
    taskCard(presentItems(items), items, {
      taskId,
      ...(parentTaskId === undefined ? {} : { parentTaskId }),
    })?.toolUseId ?? null;

  test("is its own row when it has one", () => {
    expect(cardOf(nested(), "t-agent")).toBe("agent-1");
  });

  test("is the nearest agent above it that has a row", () => {
    const items = nested();
    expect(cardOf(items, "t-inner", "t-agent")).toBe("agent-1");
    expect(cardOf(items, "t-shell", "t-inner")).toBe("agent-1");
    expect(cardOf(items, "t-shell")).toBe("agent-1");
  });

  test("is found over the tool calls when no parent task is named", () => {
    const items = nested().map((item) => ({
      ...item,
      payload: item.payload.replace(/"parent_task_id"/, '"x"'),
    }));
    expect(cardOf(items, "t-shell")).toBe("agent-1");
  });

  test("is nothing while the page that holds it is not loaded", () => {
    const items = nested();
    expect(cardOf(items.slice(1), "t-agent")).toBeNull();
    expect(cardOf(items.slice(1), "t-shell", "t-inner")).toBeNull();
    expect(cardOf(items, "unknown", "unknown-too")).toBeNull();
  });
});

describe("the report on a card", () => {
  const summaryOf = (note: object): string | null | undefined => {
    const log = recording();
    log.say([use("agent-1", "Agent")]);
    log.task("task_started", { task_id: "t1", tool_use_id: "agent-1", is_backgrounded: true });
    log.task("task_notification", { task_id: "t1", tool_use_id: "agent-1", status: "completed", ...note });
    return cardIn(log.items, "agent-1").task?.summary;
  };

  test("is what the agent handed back, not Claude's note about where to read it", () => {
    const summary = "This agent's report was delivered to you as a message.";
    expect(summaryOf({ summary, handback: "send", handback_report: { text: "Two files." } })).toBe(
      "Two files.",
    );
    expect(summaryOf({ summary, handback: "send" })).toBeNull();
    expect(summaryOf({ summary: "Not reported yet.", summary_ends_in_waiting_note: true })).toBeNull();
    expect(summaryOf({ summary: "Three files." })).toBe("Three files.");
  });
});
