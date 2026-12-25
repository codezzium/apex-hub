import { type ClassifiedLine, idText } from "./classify";
import { isTrouble, type McpTrouble, mcpTroubles, sameTroubles } from "./mcp";

export interface BackgroundTask {
  readonly taskId: string;
  readonly runId: string | null;
  readonly type: string;
  readonly description: string;
  readonly toolUseId: string | null;
  readonly parentTaskId: string | null;
  readonly owned: boolean;
  readonly subagentType: string | null;
  readonly startedAt: number | null;
  readonly waiting: boolean;
}

export interface OpenCommand {
  readonly uuid: string;
  readonly state: string;
}

export interface Expectation {
  readonly firm: boolean;
  readonly until: number;
}

export interface Report {
  readonly taskId: string;
  readonly runId: string | null;
}

export interface Activity {
  readonly turn: boolean;
  readonly compacting: boolean;
  readonly commands: readonly OpenCommand[];
  readonly tasks: readonly BackgroundTask[];
  readonly expect: Expectation | null;
  readonly recent: readonly BackgroundTask[];
  readonly vanished: readonly string[];
  readonly reports: readonly Report[];
  readonly opening: boolean;
  readonly mcp: readonly McpTrouble[];
}

export type ActivityPhase = "busy" | "background" | "quiet";

export const QUIET_ACTIVITY: Activity = {
  turn: false,
  compacting: false,
  commands: [],
  tasks: [],
  expect: null,
  recent: [],
  vanished: [],
  reports: [],
  opening: false,
  mcp: [],
};

export const FIRM_EXPECT_MS = 30_000;
export const SOFT_EXPECT_MS = 3000;
const RECENT_LIMIT = 32;
export const TASK_LIMIT = 128;
export const COMMAND_LIMIT = 64;
const LABEL_CHARS = 100;
const DESCRIPTION_CHARS = 500;
const OPEN_STATES: ReadonlySet<string> = new Set(["queued", "started"]);
const RUNNING_STATES: ReadonlySet<string> = new Set(["running", "pending"]);
const REPORTED_STATES: ReadonlySet<string> = new Set(["completed", "failed", "error"]);

type Json = Readonly<Record<string, unknown>>;

const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const text = (value: unknown): string | null => (typeof value === "string" && value !== "" ? value : null);

const short = (value: unknown, limit: number): string | null => text(value)?.slice(0, limit) ?? null;

const numberOf = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;

export function activityPhase(activity: Activity): ActivityPhase {
  if (
    activity.turn ||
    activity.compacting ||
    activity.commands.length > 0 ||
    activity.expect?.firm === true
  ) {
    return "busy";
  }
  return activity.tasks.length > 0 || activity.expect !== null ? "background" : "quiet";
}

export function activityDeadline(activity: Activity): number | null {
  return activity.expect?.until ?? null;
}

export function expireActivity(activity: Activity, now: number): Activity {
  if (activity.expect === null || now < activity.expect.until) {
    return activity;
  }
  return { ...activity, expect: null, commands: activity.turn ? activity.commands : [], reports: [] };
}

export function endActivity(activity: Activity): Activity {
  return { ...QUIET_ACTIVITY, recent: activity.recent };
}

export function parseActivity(raw: string | null): Activity {
  if (raw === null || raw === "") {
    return QUIET_ACTIVITY;
  }
  try {
    const value: unknown = JSON.parse(raw);
    if (!isObject(value)) {
      return QUIET_ACTIVITY;
    }
    return {
      turn: value.turn === true,
      compacting: value.compacting === true,
      commands: Array.isArray(value.commands) ? value.commands.filter(isCommand) : [],
      tasks: Array.isArray(value.tasks) ? value.tasks.filter(isTask) : [],
      expect: isExpectation(value.expect) ? value.expect : null,
      recent: Array.isArray(value.recent) ? value.recent.filter(isTask) : [],
      vanished: Array.isArray(value.vanished)
        ? value.vanished.filter((id): id is string => typeof id === "string")
        : [],
      reports: Array.isArray(value.reports) ? value.reports.filter(isReport) : [],
      opening: value.opening === true,
      mcp: Array.isArray(value.mcp) ? value.mcp.filter(isTrouble) : [],
    };
  } catch {
    return QUIET_ACTIVITY;
  }
}

function isCommand(value: unknown): value is OpenCommand {
  return isObject(value) && typeof value.uuid === "string" && typeof value.state === "string";
}

function isTask(value: unknown): value is BackgroundTask {
  return isObject(value) && typeof value.taskId === "string" && typeof value.description === "string";
}

function isReport(value: unknown): value is Report {
  return (
    isObject(value) &&
    typeof value.taskId === "string" &&
    (value.runId === null || typeof value.runId === "string")
  );
}

function isExpectation(value: unknown): value is Expectation {
  return isObject(value) && typeof value.firm === "boolean" && typeof value.until === "number";
}

function expect(current: Expectation | null, firm: boolean, now: number): Expectation {
  const until = now + (firm ? FIRM_EXPECT_MS : SOFT_EXPECT_MS);
  if (current === null) {
    return { firm, until };
  }
  return { firm: current.firm || firm, until: Math.max(current.until, until) };
}

function remember(recent: readonly BackgroundTask[], task: BackgroundTask): BackgroundTask[] {
  const next = recent.filter((item) => item.taskId !== task.taskId);
  next.push(task);
  return next.length > RECENT_LIMIT ? next.slice(next.length - RECENT_LIMIT) : next;
}

function taskFrom(json: Json, known: BackgroundTask | undefined): BackgroundTask {
  const parentTaskId = idText(json.parent_task_id) ?? known?.parentTaskId ?? null;
  return {
    taskId: idText(json.task_id) ?? known?.taskId ?? "",
    runId: idText(json.run_id) ?? known?.runId ?? null,
    type: short(json.task_type, LABEL_CHARS) ?? known?.type ?? "task",
    description: short(json.description, DESCRIPTION_CHARS) ?? known?.description ?? "",
    toolUseId: idText(json.tool_use_id) ?? known?.toolUseId ?? null,
    parentTaskId,
    owned: json.owned_by_subagent === true || parentTaskId !== null || known?.owned === true,
    subagentType: short(json.subagent_type, LABEL_CHARS) ?? known?.subagentType ?? null,
    startedAt: numberOf(json.start_time) ?? known?.startedAt ?? null,
    waiting: false,
  };
}

function endedRuns(activity: Activity): Set<string> {
  const ended = new Set<string>();
  for (const task of activity.recent) {
    if (
      task.runId !== null &&
      !activity.tasks.some((item) => item.taskId === task.taskId && item.runId === task.runId)
    ) {
      ended.add(task.runId);
    }
  }
  return ended;
}

function knownTask(activity: Activity, taskId: string): BackgroundTask | undefined {
  return (
    activity.tasks.find((task) => task.taskId === taskId) ??
    activity.recent.find((task) => task.taskId === taskId)
  );
}

function snapshot(activity: Activity, json: Json, now: number): Activity {
  const ended = endedRuns(activity);
  const tasks: BackgroundTask[] = [];
  for (const entry of Array.isArray(json.tasks) ? json.tasks.slice(-TASK_LIMIT).filter(isObject) : []) {
    const taskId = idText(entry.task_id);
    const runId = idText(entry.run_id);
    if (taskId === null || (runId !== null && ended.has(runId))) {
      continue;
    }
    tasks.push(taskFrom(entry, knownTask(activity, taskId)));
  }
  const waiting = Array.isArray(json.waiting_task_ids) ? json.waiting_task_ids.slice(-TASK_LIMIT) : [];
  for (const id of waiting.map(idText)) {
    if (id === null || tasks.length >= TASK_LIMIT || tasks.some((task) => task.taskId === id)) {
      continue;
    }
    const known = knownTask(activity, id);
    tasks.push({ ...(known ?? taskFrom({ task_id: id }, undefined)), waiting: true });
  }
  let recent = activity.recent;
  for (const task of tasks) {
    recent = remember(recent, task);
  }
  const gone = activity.tasks
    .filter((task) => !task.owned && !tasks.some((item) => item.taskId === task.taskId))
    .map((task) => task.taskId);
  if (gone.length === 0) {
    return { ...activity, tasks, recent };
  }
  return {
    ...activity,
    tasks,
    recent,
    vanished: [...activity.vanished.filter((id) => !gone.includes(id)), ...gone].slice(-RECENT_LIMIT),
    expect: expect(activity.expect, false, now),
  };
}

function started(activity: Activity, json: Json): Activity {
  const taskId = idText(json.task_id);
  const runId = idText(json.run_id);
  if (
    json.is_backgrounded !== true ||
    taskId === null ||
    (runId !== null && endedRuns(activity).has(runId))
  ) {
    return activity;
  }
  const task = taskFrom(json, knownTask(activity, taskId));
  const tasks = activity.tasks.some((item) => item.taskId === taskId)
    ? activity.tasks.map((item) => (item.taskId === taskId ? task : item))
    : [...activity.tasks, task].slice(-TASK_LIMIT);
  return { ...activity, tasks, recent: remember(activity.recent, task) };
}

function finished(activity: Activity, json: Json, status: string | null, now: number): Activity {
  const taskId = idText(json.task_id);
  if (taskId === null) {
    return activity;
  }
  const runId = idText(json.run_id);
  const task = activity.tasks.find(
    (item) => item.taskId === taskId && (runId === null || item.runId === null || item.runId === runId),
  );
  if (task === undefined) {
    if (!activity.vanished.includes(taskId)) {
      return activity;
    }
    return {
      ...activity,
      vanished: activity.vanished.filter((id) => id !== taskId),
      expect: expect(activity.expect, status !== null && REPORTED_STATES.has(status), now),
    };
  }
  const done: BackgroundTask = { ...task, runId: runId ?? task.runId, waiting: false };
  const tasks = activity.tasks.filter((item) => item !== task);
  const topLevel = !task.owned && json.owned_by_subagent !== true;
  const reported = topLevel && status !== null && REPORTED_STATES.has(status);
  return {
    ...activity,
    tasks,
    recent: remember(activity.recent, done),
    expect: topLevel ? expect(activity.expect, reported, now) : activity.expect,
    reports: reported
      ? [...activity.reports, { taskId, runId: done.runId }].slice(-RECENT_LIMIT)
      : activity.reports,
  };
}

function untold(reports: readonly Report[], origin: unknown, asked: boolean): readonly Report[] {
  if (!isObject(origin)) {
    return asked ? reports : reports.slice(1);
  }
  return reports.filter(
    ({ taskId, runId }) => taskId !== origin.senderTaskId && (runId === null || runId !== origin.runId),
  );
}

function lifecycle(activity: Activity, uuid: string, state: string, idle: boolean): Activity {
  if (idle) {
    return {
      ...activity,
      turn: false,
      compacting: false,
      commands: [],
      expect: null,
      vanished: [],
      reports: [],
    };
  }
  const rest = activity.commands.filter((command) => command.uuid !== uuid);
  if (!OPEN_STATES.has(state)) {
    return rest.length === activity.commands.length ? activity : { ...activity, commands: rest };
  }
  return {
    ...activity,
    commands: [...rest, { uuid, state }].slice(-COMMAND_LIMIT),
    turn: activity.turn || state === "started",
  };
}

export function withTroubles(activity: Activity, mcp: readonly McpTrouble[]): Activity {
  return sameTroubles(activity.mcp, mcp) ? activity : { ...activity, mcp };
}

function system(activity: Activity, json: Json, subtype: string | null, now: number): Activity {
  switch (subtype) {
    case "init": {
      const known = withTroubles(activity, mcpTroubles(json.mcp_servers));
      if (activity.expect === null && activity.commands.length === 0) {
        return known;
      }
      return { ...known, turn: true, expect: null, vanished: [], opening: true };
    }
    case "status": {
      if (!("status" in json)) {
        return activity;
      }
      const status = json.status;
      if (status === "requesting") {
        return {
          ...activity,
          turn: true,
          expect: null,
          vanished: [],
          reports: activity.opening ? activity.reports : [],
          opening: false,
        };
      }
      if (status === "compacting") {
        return { ...activity, compacting: true };
      }
      return activity.compacting ? { ...activity, compacting: false } : activity;
    }
    case "compact_boundary":
      return activity.compacting ? { ...activity, compacting: false } : activity;
    case "background_tasks_changed":
      return snapshot(activity, json, now);
    case "task_started":
      return started(activity, json);
    case "task_updated": {
      const patch = isObject(json.patch) ? json.patch : {};
      const status = text(patch.status);
      if (status === null || RUNNING_STATES.has(status)) {
        return activity;
      }
      return finished(activity, json, status, now);
    }
    case "task_notification":
      return finished(activity, json, text(json.status), now);
    default:
      return activity;
  }
}

export function reduceActivity(activity: Activity, classified: ClassifiedLine, now: number): Activity {
  const json = classified.json;
  if (json === null) {
    return activity;
  }
  if (classified.lifecycle !== null) {
    return lifecycle(
      activity,
      classified.lifecycle.uuid,
      classified.lifecycle.state,
      classified.lifecycle.state === "cancelled" && json.idle === true,
    );
  }
  if (classified.isResult) {
    const done = new Set(classified.acks);
    const commands = activity.commands.filter(
      (command) => !done.has(command.uuid) && command.state !== "started",
    );
    const reports = untold(activity.reports, json.origin, classified.acks.length > 0);
    return {
      ...activity,
      turn: false,
      compacting: false,
      commands,
      reports,
      expect:
        commands.length + reports.length > 0
          ? expect(activity.expect, commands.length > 0, now)
          : activity.expect,
    };
  }
  if (classified.kind === "system") {
    return system(activity, json, classified.subtype, now);
  }
  return activity;
}
