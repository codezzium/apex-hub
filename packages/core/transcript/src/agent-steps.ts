import {
  type AgentStep,
  blocks,
  growSteps,
  type ItemLike,
  parsedOf,
  picturesOf,
  type Row,
  stringOf,
  type ToolResult,
} from "./present";
import { readableResult } from "./results";

type Payload = NonNullable<ReturnType<typeof parsedOf>>;

export type ToolRow = Extract<Row, { type: "tool" }>;

export interface StepOutput {
  readonly name: string;
  readonly input: unknown;
  readonly result: ToolResult | null;
}

const PARENT_HOPS = 16;

const idOf = (value: unknown): string | null => (typeof value === "string" && value !== "" ? value : null);

function firstAfter(items: readonly ItemLike[], seq: number): number {
  let low = 0;
  let high = items.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if ((items[middle]?.seq ?? 0) <= seq) {
      low = middle + 1;
    } else {
      high = middle;
    }
  }
  return low;
}

function* spokenBy(
  items: readonly ItemLike[],
  agent: string,
  after: number,
): Generator<{ readonly seq: number; readonly json: Payload }> {
  for (let index = firstAfter(items, after); index < items.length; index++) {
    const item = items[index];
    if (item === undefined || (item.kind !== "assistant" && item.kind !== "user")) {
      continue;
    }
    const json = parsedOf(item);
    if (json?.parent_tool_use_id === agent) {
      yield { seq: item.seq, json };
    }
  }
}

export function agentSteps(
  items: readonly ItemLike[],
  card: Pick<ToolRow, "toolUseId" | "seq">,
): readonly AgentStep[] {
  const steps: AgentStep[] = [];
  for (const { seq, json } of spokenBy(items, card.toolUseId, card.seq)) {
    growSteps(steps, json, seq);
  }
  return steps;
}

export function stepOutput(
  items: readonly ItemLike[],
  card: Pick<ToolRow, "toolUseId" | "seq">,
  stepId: string,
): StepOutput | null {
  let call: StepOutput | null = null;
  for (const { json } of spokenBy(items, card.toolUseId, card.seq)) {
    const parts = blocks(json.message);
    for (const block of parts) {
      if (block.type === "tool_use" && block.id === stepId) {
        call = {
          name: typeof block.name === "string" ? block.name : "tool",
          input: block.input ?? null,
          result: null,
        };
      } else if (call !== null && block.type === "tool_result" && block.tool_use_id === stepId) {
        return {
          ...call,
          result: {
            text: readableResult(call.name, stringOf(block.content)),
            isError: block.is_error === true,
            ...picturesOf(block.content),
            ...(parts.length === 1 ? { detail: json.tool_use_result } : {}),
          },
        };
      }
    }
  }
  return call;
}

function originsOf(items: readonly ItemLike[]) {
  const tasks = new Map<string, { readonly parent: string | null; readonly tool: string | null }>();
  const callers = new Map<string, string>();
  for (const item of items) {
    if (item.kind === "system" && item.subtype === "task_started") {
      const json = parsedOf(item);
      const id = idOf(json?.task_id);
      if (id !== null) {
        tasks.set(id, { parent: idOf(json?.parent_task_id), tool: idOf(json?.tool_use_id) });
      }
    } else if (item.kind === "assistant" && item.lane === "sub") {
      const json = parsedOf(item);
      const caller = idOf(json?.parent_tool_use_id);
      for (const block of caller === null ? [] : blocks(json?.message)) {
        if (caller !== null && block.type === "tool_use" && typeof block.id === "string") {
          callers.set(block.id, caller);
        }
      }
    }
  }
  return { tasks, callers };
}

export function taskCard(
  rows: readonly Row[],
  items: readonly ItemLike[],
  task: { readonly taskId: string; readonly parentTaskId?: string | null },
): ToolRow | null {
  const find = (matches: (row: ToolRow) => boolean): ToolRow | null => {
    for (let index = rows.length - 1; index >= 0; index--) {
      const row = rows[index];
      if (row?.type === "tool" && matches(row)) {
        return row;
      }
    }
    return null;
  };
  const own = find((row) => row.task?.taskId === task.taskId);
  if (own !== null) {
    return own;
  }
  const { tasks, callers } = originsOf(items);
  let parent = task.parentTaskId ?? tasks.get(task.taskId)?.parent ?? null;
  let caller = callers.get(tasks.get(task.taskId)?.tool ?? "") ?? null;
  for (let hop = 0; hop < PARENT_HOPS && (parent !== null || caller !== null); hop++) {
    const card = find(
      (row) =>
        (parent !== null && row.task?.taskId === parent) || (caller !== null && row.toolUseId === caller),
    );
    if (card !== null) {
      return card;
    }
    const origin = parent === null ? undefined : tasks.get(parent);
    caller = callers.get(caller ?? origin?.tool ?? "") ?? null;
    parent = origin?.parent ?? null;
  }
  return null;
}
