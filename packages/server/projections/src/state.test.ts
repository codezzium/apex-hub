import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type Activity, classifyLine, QUIET_ACTIVITY, reduceActivity } from "@apex-hub/core-transcript";
import { deriveStatus, nextState, type StatePatch, type StoredState } from "./state";

const base: StoredState = {
  sessionId: "s1",
  status: "busy",
  looping: false,
  background: false,
  model: null,
  permissionMode: "default",
  effort: null,
  appliedModel: null,
  appliedEffort: null,
  ultracode: false,
  ultracodeAvailable: null,
  accountMode: "auto",
  fileMode: null,
  activeAccountId: null,
  modelsAt: null,
  headSeq: 0,
  pending: [],
  tasks: [],
  compacting: false,
  mcp: [],
  context: null,
  lastActivityAt: 0,
  contentSeq: 0,
  readSeq: 0,
  marked: false,
  asked: "",
  said: "",
};

const turn: Activity = { ...QUIET_ACTIVITY, turn: true };

const step = (
  state: StoredState,
  value: ReturnType<typeof classifyLine>,
  seq: number,
  activity = turn,
): StatePatch => nextState(state, activity, value, seq, false, 1000);

const line = (value: object) => classifyLine(JSON.stringify(value));
const rejected = { status: "rejected", resetsAt: 100, rateLimitType: "five_hour", isUsingOverage: false };

describe("session state", () => {
  test("a rejected rate event alone does not mark the session limited", () => {
    expect(step(base, line({ type: "rate_limit_event", rate_limit_info: rejected }), 1).status).toBe("busy");
    expect(step(base, line({ type: "result", subtype: "success", is_error: false }), 2).status).toBe("ready");
  });

  test("an errored turn end with a usage limit marks it limited", () => {
    const end = line({
      type: "result",
      is_error: true,
      api_error: "usage_limit_reached",
      api_error_params: { rate_limit_info: rejected },
    });
    expect(step(base, end, 3).status).toBe("limited");
    expect(step({ ...base, status: "limited" }, line({ type: "result", is_error: false }), 4).status).toBe(
      "ready",
    );
  });

  test("only the words of Claude itself move the place to read from", () => {
    const said = (text: string, extra: object = {}) =>
      line({ type: "assistant", message: { content: [{ type: "text", text }] }, ...extra });
    const first = step(base, said("**Done**, all green.\nMore"), 5);
    expect([first.contentSeq, first.said, first.headSeq]).toEqual([5, "Done, all green.", 5]);
    const after: StoredState = { ...base, contentSeq: 5, said: "Done, all green." };
    for (const other of [
      said("inside", { parent_tool_use_id: "t1" }),
      line({ type: "assistant", message: { content: [{ type: "tool_use", id: "t2", name: "Bash" }] } }),
      line({ type: "result", subtype: "success", is_error: false }),
      line({ type: "result", is_error: true, terminal_reason: "aborted_streaming" }),
    ]) {
      const next = step(after, other, 9);
      expect([next.contentSeq, next.said, next.headSeq]).toEqual([5, "Done, all green.", 9]);
    }
    const failed = step(after, line({ type: "result", is_error: true }), 9);
    expect([failed.contentSeq, failed.said]).toEqual([9, "Done, all green."]);
  });

  test("a turn end with a background task running leaves the session in the background", () => {
    const listed = line({
      type: "system",
      subtype: "background_tasks_changed",
      tasks: [{ task_id: "t1", run_id: "r1", task_type: "local_bash", description: "loop" }],
    });
    const running = reduceActivity(turn, listed, 0);
    const end = step(base, line({ type: "result", subtype: "success" }), 7, running);
    expect(end.status).toBe("background");
    expect(end.activity?.tasks.map((task) => task.taskId)).toEqual(["t1"]);
  });

  test("a waiting message or a permission question wins over the background", () => {
    const running = reduceActivity(
      QUIET_ACTIVITY,
      line({
        type: "system",
        subtype: "background_tasks_changed",
        tasks: [{ task_id: "t1", description: "x" }],
      }),
      0,
    );
    expect(deriveStatus("ready", running, 0, false)).toBe("background");
    expect(deriveStatus("ready", running, 0, true)).toBe("busy");
    expect(deriveStatus("ready", running, 1, false)).toBe("waiting_answer");
    expect(deriveStatus("limited", QUIET_ACTIVITY, 0, false)).toBe("limited");
  });

  test("a sub-agent's permission question outlives later turns and goes when Claude withdraws it", () => {
    const replay = (name: string) => {
      const lines = readFileSync(
        join(
          import.meta.dir,
          "..",
          "..",
          "..",
          "core",
          "transcript",
          "fixtures",
          "claude-2.1.346",
          `${name}.jsonl`,
        ),
        "utf8",
      )
        .split("\n")
        .filter(Boolean);
      let state: StoredState = { ...base, status: "ready" };
      let activity: Activity = QUIET_ACTIVITY;
      const seen: { kind: string; status: string; pending: number }[] = [];
      lines.forEach((text, index) => {
        const classified = classifyLine(text);
        const patch = nextState(state, activity, classified, index + 1, false, 1000);
        activity = patch.activity ?? activity;
        state = { ...state, status: patch.status ?? state.status, pending: patch.pending ?? state.pending };
        seen.push({ kind: classified.kind, status: state.status, pending: state.pending.length });
      });
      return seen;
    };
    const kept = replay("permturn");
    const asked = kept.findIndex((entry) => entry.kind === "control_request");
    const results = kept.flatMap((entry, index) => (entry.kind === "result" && index > asked ? [entry] : []));
    expect(asked).toBeGreaterThan(0);
    expect(results[0]).toEqual({ kind: "result", status: "waiting_answer", pending: 1 });
    const withdrawn = replay("permint");
    const cancel = withdrawn.find((entry) => entry.kind === "control_cancel_request");
    expect(cancel?.pending).toBe(0);
    expect(withdrawn.at(-1)?.status).not.toBe("waiting_answer");
  });

  test("a flood of requests, messages and tasks leaves the stored state small", () => {
    let state = base;
    let activity = turn;
    const apply = (value: object, seq: number): void => {
      const patch = step(state, line(value), seq, activity);
      state = { ...state, pending: patch.pending ?? state.pending };
      activity = patch.activity ?? activity;
    };
    const large = "x".repeat(20_000);
    for (let index = 0; index < 2000; index += 1) {
      apply(
        {
          type: "control_request",
          request_id: `r${index}`,
          request: { subtype: "can_use_tool", tool_name: `T${large}`, input: { content: large } },
        },
        index,
      );
      apply({ type: "command_lifecycle", command_uuid: `c${index}`, state: "queued" }, index);
      apply(
        {
          type: "system",
          subtype: "task_started",
          task_id: `t${index}`,
          is_backgrounded: true,
          description: large,
        },
        index,
      );
    }
    apply({ type: "control_request", request_id: large, request: { subtype: "can_use_tool" } }, 2001);
    expect([state.pending.length, activity.commands.length, activity.tasks.length]).toEqual([64, 64, 128]);
    expect([state.pending.at(-1)?.requestId, activity.tasks.at(-1)?.taskId]).toEqual(["r1999", "t1999"]);
    expect(state.pending.at(-1)?.input).toBeNull();
    expect(JSON.stringify([state.pending, activity]).length).toBeLessThan(200_000);
    const snapshot = {
      type: "system",
      subtype: "background_tasks_changed",
      tasks: Array.from({ length: 5000 }, (_, index) => ({ task_id: `s${index}`, description: large })),
      waiting_task_ids: Array.from({ length: 5000 }, (_, index) => `w${index}`),
    };
    apply(snapshot, 2002);
    expect([activity.tasks.length, activity.tasks.at(-1)?.taskId]).toEqual([128, "s4999"]);
  });
});
