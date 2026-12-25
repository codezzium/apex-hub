import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  type Activity,
  type ActivityPhase,
  activityPhase,
  endActivity,
  expireActivity,
  parseActivity,
  QUIET_ACTIVITY,
  reduceActivity,
  SOFT_EXPECT_MS,
} from "./activity";
import { classifyLine } from "./classify";

const FIXTURES = join(import.meta.dir, "..", "fixtures", "claude-2.1.346");

interface Step {
  readonly line: string;
  readonly kind: string;
  readonly subtype: string | null;
  readonly lifecycle: boolean;
  readonly at: number;
  readonly phase: ActivityPhase;
  readonly activity: Activity;
}

function replay(name: string): Step[] {
  const lines = readFileSync(join(FIXTURES, `${name}.jsonl`), "utf8")
    .split("\n")
    .filter(Boolean);
  let activity = QUIET_ACTIVITY;
  let at = 0;
  const steps: Step[] = [];
  for (const line of lines) {
    const classified = classifyLine(line);
    const written = classified.json?.written_at;
    if (typeof written === "string") {
      at = Math.max(at, Date.parse(written));
    }
    activity = reduceActivity(expireActivity(activity, at), classified, at);
    steps.push({
      line,
      kind: classified.kind,
      subtype: classified.subtype,
      lifecycle: classified.lifecycle !== null,
      at,
      phase: activityPhase(activity),
      activity,
    });
  }
  return steps;
}

const finalPhase = (steps: readonly Step[]): ActivityPhase => {
  const last = steps.at(-1);
  if (last === undefined) {
    return "quiet";
  }
  return activityPhase(expireActivity(last.activity, last.at + 60_000));
};

function wakeups(steps: readonly Step[]): string[] {
  const bad: string[] = [];
  for (let index = 1; index < steps.length; index++) {
    const before = steps[index - 1];
    const step = steps[index];
    if (before === undefined || step === undefined) {
      continue;
    }
    const settled = activityPhase(expireActivity(before.activity, step.at));
    if (settled === "quiet" && step.phase !== "quiet" && !step.lifecycle) {
      bad.push(`${index}: ${step.kind}/${step.subtype ?? ""} woke a quiet session`);
    }
  }
  return bad;
}

const ALL = [
  "agents",
  "shells",
  "compact",
  "thinking2",
  "queuedafter",
  "midturn",
  "killtask",
  "interrupt",
  "busyint",
  "orphan",
  "monexpiry",
  "failed",
  "loop",
  "stopqueued",
  "stopqueuedkeep",
  "permturn",
  "permint",
  "permstop",
  "ownedstop",
  "waitstop",
  "stuckloop",
];

const phaseAfterResult = (steps: readonly Step[], nth: number): ActivityPhase | undefined =>
  steps.filter((step) => step.kind === "result")[nth]?.phase;

describe("activity from real Claude streams", () => {
  for (const name of ALL) {
    test(`${name}: only a message or a scheduled fire wakes a quiet session, and it ends quiet`, () => {
      const steps = replay(name);
      expect(wakeups(steps)).toEqual([]);
      expect(finalPhase(steps)).toBe("quiet");
    });
  }

  test("a background agent keeps the session in the background until its report turn ends", () => {
    const steps = replay("agents");
    expect(phaseAfterResult(steps, 0)).toBe("background");
    const firstResult = steps.findIndex((step) => step.kind === "result");
    const lastResult = steps.findLastIndex((step) => step.kind === "result");
    const between = steps.slice(firstResult, lastResult).map((step) => step.phase);
    expect(between).not.toContain("quiet");
    const report = steps.findIndex(
      (step, index) =>
        index > firstResult &&
        step.subtype === "task_notification" &&
        !step.line.includes('"owned_by_subagent":true'),
    );
    expect(steps[report]?.phase).toBe("busy");
  });

  test("a message queued behind a text-only turn keeps the session busy across that turn's result", () => {
    const steps = replay("queuedafter");
    expect(phaseAfterResult(steps, 0)).toBe("busy");
  });

  test("a shell started by a finished agent and the agent's resume stay in the background", () => {
    const steps = replay("orphan");
    const waiting = steps.find((step) => step.line.includes('"tasks":[],"waiting_task_ids"'));
    expect(waiting?.phase).toBe("background");
    expect(waiting?.activity.tasks.map((task) => task.waiting)).toEqual([true]);
  });

  test("stopping the turn leaves a background shell running and its report turn follows", () => {
    const steps = replay("busyint");
    expect(phaseAfterResult(steps, 0)).toBe("background");
    expect(steps.filter((step) => step.kind === "result").length).toBe(2);
  });

  test("a stopped task with no report turn settles to quiet after a short wait", () => {
    const steps = replay("killtask");
    const stop = steps.find((step) => step.subtype === "task_notification");
    expect(stop?.phase).toBe("background");
    const later = expireActivity(stop?.activity ?? QUIET_ACTIVITY, (stop?.at ?? 0) + SOFT_EXPECT_MS);
    expect(activityPhase(later)).toBe("quiet");
  });

  test("compaction is busy and marked until the boundary", () => {
    const steps = replay("compact");
    const compacting = steps.find((step) => step.line.includes('"status":"compacting"'));
    expect(compacting?.activity.compacting).toBe(true);
    const boundary = steps.find((step) => step.subtype === "compact_boundary");
    expect(boundary?.activity.compacting).toBe(false);
    expect(boundary?.phase).toBe("busy");
  });

  test("an agent's endless command keeps the session in the background until the agent reports again", () => {
    const steps = replay("stuckloop");
    const first = steps.findIndex((step) => step.kind === "result");
    const killed = steps.findIndex(
      (step) => step.line.includes('"status":"killed"') || step.line.includes('"status":"stopped"'),
    );
    const reports = steps.flatMap((step, index) => (step.kind === "result" ? [index] : []));
    const lastReport = reports.findLast((index) => !steps[index]?.line.includes('"num_turns":0')) ?? -1;
    expect(lastReport).toBeGreaterThan(killed);
    expect(killed).toBeGreaterThan(first);
    expect(steps.slice(first, lastReport).map((step) => step.phase)).not.toContain("quiet");
    expect(steps[killed - 1]?.activity.tasks.map((task) => [task.type, task.owned, task.waiting])).toEqual([
      ["local_bash", true, false],
      ["local_agent", false, true],
    ]);
    expect(steps.slice(lastReport + 1).map((step) => step.phase)).not.toContain("busy");
  });

  test("stopping a command an agent left running lets the agent resume and report", () => {
    const steps = replay("ownedstop");
    const stopped = steps.findIndex((step) => step.line.includes('"status":"killed"'));
    const last = steps.findLastIndex((step) => step.kind === "result");
    expect(stopped).toBeGreaterThan(0);
    expect(steps.slice(stopped, last).map((step) => step.phase)).not.toContain("quiet");
    expect(steps.filter((step) => step.kind === "result").length).toBe(3);
  });

  test("stopping a waiting agent takes its command with it and settles without a report", () => {
    const steps = replay("waitstop");
    const killed = steps.findLast((step) => step.subtype === "background_tasks_changed");
    expect(killed?.activity.tasks).toEqual([]);
    const later = expireActivity(killed?.activity ?? QUIET_ACTIVITY, (killed?.at ?? 0) + SOFT_EXPECT_MS);
    expect(activityPhase(later)).toBe("quiet");
  });

  test("tasks keep the tool use that started them", () => {
    const steps = replay("shells");
    const running = steps.find((step) => step.subtype === "task_started" && step.activity.tasks.length > 0);
    expect(running?.activity.tasks[0]).toMatchObject({
      type: "local_bash",
      description: "Run tick loop in background",
      toolUseId: expect.stringMatching(/^toolu_/),
      owned: false,
    });
  });
});

describe("activity edges", () => {
  const line = (value: object) => classifyLine(JSON.stringify(value));

  test("a late snapshot does not bring back a finished run", () => {
    const listed = { task_id: "t1", run_id: "r1", task_type: "local_bash", description: "loop" };
    let activity = reduceActivity(
      QUIET_ACTIVITY,
      line({ type: "system", subtype: "background_tasks_changed", tasks: [listed] }),
      0,
    );
    activity = reduceActivity(
      activity,
      line({
        type: "system",
        subtype: "task_updated",
        task_id: "t1",
        run_id: "r1",
        patch: { status: "completed" },
      }),
      1,
    );
    expect(activity.tasks).toEqual([]);
    activity = reduceActivity(
      activity,
      line({ type: "system", subtype: "background_tasks_changed", tasks: [listed] }),
      2,
    );
    expect(activity.tasks).toEqual([]);
    activity = reduceActivity(
      activity,
      line({
        type: "system",
        subtype: "task_started",
        task_id: "t1",
        run_id: "r2",
        is_backgrounded: true,
        description: "loop",
      }),
      3,
    );
    expect(activity.tasks.map((task) => task.runId)).toEqual(["r2"]);
  });

  test("a task that leaves the snapshot before its end event still holds the session for its report", () => {
    const listed = { task_id: "t1", run_id: "r1", task_type: "local_bash", description: "loop" };
    let activity = reduceActivity(
      QUIET_ACTIVITY,
      line({ type: "system", subtype: "background_tasks_changed", tasks: [listed] }),
      0,
    );
    activity = reduceActivity(
      activity,
      line({ type: "system", subtype: "background_tasks_changed", tasks: [] }),
      1,
    );
    expect(activityPhase(activity)).toBe("background");
    activity = reduceActivity(
      activity,
      line({
        type: "system",
        subtype: "task_updated",
        task_id: "t1",
        run_id: "r1",
        patch: { status: "completed" },
      }),
      2,
    );
    expect(activityPhase(activity)).toBe("busy");
    activity = reduceActivity(activity, line({ type: "system", subtype: "init" }), 3);
    activity = reduceActivity(activity, line({ type: "result", subtype: "success" }), 4);
    activity = reduceActivity(
      activity,
      line({
        type: "system",
        subtype: "task_notification",
        task_id: "t1",
        run_id: "r1",
        status: "completed",
      }),
      5,
    );
    expect(activityPhase(activity)).toBe("quiet");
  });

  test("a cancel that says Claude is idle ends the turn and the waiting messages but not the background", () => {
    let activity = reduceActivity(
      QUIET_ACTIVITY,
      line({
        type: "system",
        subtype: "background_tasks_changed",
        tasks: [{ task_id: "t1", description: "x" }],
      }),
      0,
    );
    activity = reduceActivity(
      activity,
      line({ type: "command_lifecycle", command_uuid: "u1", state: "started" }),
      1,
    );
    activity = reduceActivity(
      activity,
      line({ type: "command_lifecycle", command_uuid: "u2", state: "queued" }),
      2,
    );
    activity = reduceActivity(
      activity,
      line({ type: "command_lifecycle", command_uuid: "u1", state: "cancelled", idle: true }),
      3,
    );
    expect(activityPhase(activity)).toBe("background");
    expect(activity.commands).toEqual([]);
  });

  test("a report that never comes releases the session after the deadline", () => {
    const listed = { task_id: "t1", run_id: "r1", task_type: "local_agent", description: "agent" };
    let activity = reduceActivity(
      QUIET_ACTIVITY,
      line({ type: "system", subtype: "background_tasks_changed", tasks: [listed] }),
      0,
    );
    activity = reduceActivity(
      activity,
      line({
        type: "system",
        subtype: "task_notification",
        task_id: "t1",
        run_id: "r1",
        status: "completed",
      }),
      10,
    );
    expect(activityPhase(activity)).toBe("busy");
    expect(activityPhase(expireActivity(activity, 10 + 29_000))).toBe("busy");
    expect(activityPhase(expireActivity(activity, 10 + 30_000))).toBe("quiet");
  });

  test("a queued message that never starts is dropped at the deadline", () => {
    let activity = reduceActivity(
      QUIET_ACTIVITY,
      line({ type: "command_lifecycle", command_uuid: "u1", state: "queued" }),
      0,
    );
    activity = reduceActivity(activity, line({ type: "result", subtype: "success" }), 5);
    expect(activityPhase(activity)).toBe("busy");
    expect(activityPhase(expireActivity(activity, 5 + 30_000))).toBe("quiet");
  });

  test("the end of the run clears everything that ran in it", () => {
    let activity = reduceActivity(QUIET_ACTIVITY, line({ type: "system", subtype: "init" }), 0);
    activity = reduceActivity(
      activity,
      line({
        type: "system",
        subtype: "background_tasks_changed",
        tasks: [{ task_id: "t", run_id: "r", description: "x" }],
      }),
      1,
    );
    expect(activityPhase(endActivity(activity))).toBe("quiet");
  });

  test("a stored activity reads back and junk reads as quiet", () => {
    const activity = reduceActivity(
      QUIET_ACTIVITY,
      line({ type: "command_lifecycle", command_uuid: "u1", state: "started" }),
      0,
    );
    expect(parseActivity(JSON.stringify(activity))).toEqual(activity);
    expect(parseActivity("not json")).toEqual(QUIET_ACTIVITY);
    expect(parseActivity(null)).toEqual(QUIET_ACTIVITY);
  });
});
