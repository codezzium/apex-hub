import {
  type Activity,
  activityPhase,
  type BackgroundTask,
  type ClassifiedLine,
  type ControlRequest,
  carrySchedules,
  closeSchedules,
  endActivity,
  gistLine,
  hasSchedules,
  liveSchedules,
  type McpTrouble,
  parseActivity,
  parseSchedules,
  quickQuestion,
  reduceActivity,
  reduceSchedules,
  requestGist,
  type Schedules,
  schedulesText,
  spokenIn,
  UNLISTED_SCHEDULES,
} from "@apex-hub/core-transcript";
import {
  type ContextUsage,
  ContextUsageSchema,
  type ErrorDetail,
  type FileMode,
  type OutsideSeen,
  PERMISSION_MODES,
  type QuickQuestion,
  SESSION_STATUSES,
  type SessionStatus,
} from "@apex-hub/protocol";
import { type ServiceKey, serviceKey } from "@apex-hub/server-kernel";
import type { Database } from "@apex-hub/server-store";

export { type ContextUsage, SESSION_STATUSES, type SessionStatus };

export type StoredStatus = Exclude<SessionStatus, "message_waiting">;

export interface PendingRequest {
  readonly requestId: string;
  readonly subtype: string;
  readonly toolName: string | null;
  readonly input: unknown;
  readonly agentId?: string | null;
  readonly about?: string;
  readonly quick?: QuickQuestion;
}

export interface SessionState {
  readonly sessionId: string;
  readonly status: SessionStatus;
  readonly looping: boolean;
  readonly background: boolean;
  readonly model: string | null;
  readonly permissionMode: string;
  readonly effort: string | null;
  readonly appliedModel: string | null;
  readonly appliedEffort: string | null;
  readonly ultracode: boolean;
  readonly ultracodeAvailable: boolean | null;
  readonly accountMode: string;
  readonly fileMode: FileMode | null;
  readonly activeAccountId: string | null;
  readonly modelsAt: number | null;
  readonly headSeq: number;
  readonly pending: readonly PendingRequest[];
  readonly tasks: readonly BackgroundTask[];
  readonly compacting: boolean;
  readonly mcp: readonly McpTrouble[];
  readonly context: ContextUsage | null;
  readonly lastActivityAt: number;
  readonly contentSeq: number;
  readonly readSeq: number;
  readonly marked: boolean;
  readonly asked: string;
  readonly said: string;
  readonly problem?: ErrorDetail;
  readonly outside?: OutsideSeen;
}

export interface StatePatch {
  readonly status?: StoredStatus;
  readonly model?: string | null;
  readonly permissionMode?: string;
  readonly modeRequest?: string | null;
  readonly modeBefore?: string | null;
  readonly effort?: string | null;
  readonly appliedModel?: string | null;
  readonly appliedEffort?: string | null;
  readonly ultracode?: boolean;
  readonly ultracodeAvailable?: boolean | null;
  readonly accountMode?: string;
  readonly fileMode?: FileMode | null;
  readonly activeAccountId?: string | null;
  readonly modelsAt?: number | null;
  readonly looping?: boolean;
  readonly schedules?: Schedules;
  readonly headSeq?: number;
  readonly pending?: readonly PendingRequest[];
  readonly activity?: Activity;
  readonly context?: ContextUsage | null;
  readonly lastActivityAt?: number;
  readonly contentSeq?: number;
  readonly readSeq?: number;
  readonly marked?: boolean;
  readonly asked?: string;
  readonly said?: string;
}

export interface ModeTrack {
  readonly permissionMode: string;
  readonly modeRequest: string | null;
  readonly modeBefore: string | null;
}

export interface Projections {
  create(
    sessionId: string,
    init: {
      permissionMode: string;
      model: string | null;
      effort: string | null;
      appliedModel?: string | null;
      appliedEffort?: string | null;
      ultracodeAvailable?: boolean | null;
    },
  ): SessionState;
  get(sessionId: string): SessionState | null;
  statusOf(sessionId: string): StoredStatus | null;
  setProblem(sessionId: string, problem: ErrorDetail | null): boolean;
  setOutside(sessionId: string, seen: OutsideSeen | null): boolean;
  setWaiting(sessionId: string, waiting: boolean): boolean;
  isWaiting(sessionId: string): boolean;
  patch(sessionId: string, patch: StatePatch): SessionState;
  read(sessionId: string, seq?: number): boolean;
  unread(sessionId: string): boolean;
  loopsOnResume(sessionId: string): boolean;
  activityOf(sessionId: string): Activity;
  modeOf(sessionId: string): ModeTrack | null;
  applyLines(sessionId: string, lines: readonly AppliedLine[]): SessionState;
  refresh(sessionId: string, awaiting: boolean, activity?: Activity): SessionState;
  endActivity(sessionId: string): SessionState;
  resolveRequest(sessionId: string, requestId: string, awaiting: boolean): SessionState;
  remove(sessionId: string): void;
}

export interface AppliedLine {
  readonly classified: ClassifiedLine;
  readonly seq: number;
  readonly awaiting: boolean;
}

export const PROJECTIONS: ServiceKey<Projections> = serviceKey<Projections>("projections", "state");

interface Row {
  readonly session_id: string;
  readonly status: StoredStatus;
  readonly looping: number;
  readonly background: number;
  readonly model: string | null;
  readonly permission_mode: string;
  readonly mode_request: string | null;
  readonly mode_before: string | null;
  readonly effort: string | null;
  readonly applied_model: string | null;
  readonly applied_effort: string | null;
  readonly ultracode: number;
  readonly ultracode_available: number | null;
  readonly account_mode: string;
  readonly file_mode: FileMode | null;
  readonly active_account_id: string | null;
  readonly models_at: number | null;
  readonly head_seq: number;
  readonly pending: string;
  readonly activity: string;
  readonly context: string | null;
  readonly last_activity_at: number;
  readonly content_seq: number;
  readonly read_seq: number;
  readonly marked: number;
  readonly asked: string;
  readonly said: string;
  readonly schedules: string;
}

function parsePending(text: string): PendingRequest[] {
  try {
    const value: unknown = JSON.parse(text);
    return Array.isArray(value)
      ? value.filter((item): item is PendingRequest => typeof item?.requestId === "string")
      : [];
  } catch {
    return [];
  }
}

function parseContext(text: string | null): ContextUsage | null {
  if (text === null) {
    return null;
  }
  try {
    const parsed = ContextUsageSchema.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

const PENDING_LIMIT = 64;
const TOOL_NAME_CHARS = 200;
const CACHED_SESSIONS = 1000;

const parsedActivity = new Map<string, { readonly text: string; readonly activity: Activity }>();

const keepActivity = (sessionId: string, text: string, activity: Activity): void => {
  parsedActivity.delete(sessionId);
  parsedActivity.set(sessionId, { text, activity });
  const oldest = parsedActivity.size > CACHED_SESSIONS ? parsedActivity.keys().next().value : undefined;
  if (oldest !== undefined) {
    parsedActivity.delete(oldest);
  }
};

const activityOfRow = (row: Row): Activity => {
  const cached = parsedActivity.get(row.session_id);
  if (cached !== undefined && cached.text === row.activity) {
    return cached.activity;
  }
  const activity = parseActivity(row.activity);
  keepActivity(row.session_id, row.activity, activity);
  return activity;
};

const schedulesOf = (row: Row): Schedules =>
  row.looping === 1 && row.schedules === ""
    ? UNLISTED_SCHEDULES
    : parseSchedules(row.schedules, row.last_activity_at);

const loopsNow = (row: Row, now: number): boolean => row.looping === 1 && hasSchedules(schedulesOf(row), now);

function schedulesAfter(row: Row, change: StatePatch, now: number): Schedules {
  const schedules = change.schedules ?? schedulesOf(row);
  if (change.looping === true) {
    return carrySchedules(schedules, now);
  }
  return change.looping === false || change.status === "stopped"
    ? closeSchedules(schedules, now)
    : liveSchedules(schedules, now);
}

const ASKS_PERSON: ReadonlySet<string> = new Set(["can_use_tool", "elicitation"]);

function shownRequest(request: ControlRequest): PendingRequest {
  const quick = request.agentId == null ? quickQuestion(request.toolName, request.input) : null;
  return {
    ...request,
    subtype: request.subtype.slice(0, TOOL_NAME_CHARS),
    toolName: request.toolName?.slice(0, TOOL_NAME_CHARS) ?? null,
    input: null,
    about: requestGist(request.toolName, request.input),
    ...(quick === null ? {} : { quick }),
  };
}

export interface StoredState extends SessionState {
  readonly status: StoredStatus;
}

const WAITS_IN: ReadonlySet<StoredStatus> = new Set(["starting", "stopped", "failed", "offline"]);

const toState = (row: Row, now: number): StoredState => ({
  sessionId: row.session_id,
  status: row.status,
  looping: loopsNow(row, now),
  background: row.background === 1,
  model: row.model,
  permissionMode: row.permission_mode,
  effort: row.effort,
  appliedModel: row.applied_model,
  appliedEffort: row.applied_effort,
  ultracode: row.ultracode === 1,
  ultracodeAvailable: row.ultracode_available === null ? null : row.ultracode_available === 1,
  accountMode: row.account_mode,
  fileMode: row.file_mode,
  activeAccountId: row.active_account_id,
  modelsAt: row.models_at,
  headSeq: row.head_seq,
  pending: parsePending(row.pending),
  tasks: activityOfRow(row).tasks,
  compacting: activityOfRow(row).compacting,
  mcp: activityOfRow(row).mcp,
  context: parseContext(row.context),
  lastActivityAt: row.last_activity_at,
  contentSeq: row.content_seq,
  readSeq: row.read_seq,
  marked: row.marked === 1,
  asked: row.asked,
  said: row.said,
});

export function deriveStatus(
  current: StoredStatus,
  activity: Activity,
  pending: number,
  awaiting: boolean,
): StoredStatus {
  if (pending > 0) {
    return "waiting_answer";
  }
  const phase = activityPhase(activity);
  if (phase === "busy" || awaiting) {
    return "busy";
  }
  if (current === "limited") {
    return "limited";
  }
  return phase === "background" ? "background" : "ready";
}

export function nextState(
  current: StoredState,
  activity: Activity,
  classified: ClassifiedLine,
  seq: number,
  awaiting: boolean,
  now: number,
): StatePatch {
  let pending = current.pending;
  const request = classified.controlRequest;
  if (request !== null && ASKS_PERSON.has(request.subtype)) {
    pending = [...pending.filter((p) => p.requestId !== request.requestId), shownRequest(request)].slice(
      -PENDING_LIMIT,
    );
  }
  if (classified.isResult) {
    pending = pending.filter((p) => typeof p.agentId === "string");
  }
  const json = classified.json;
  if (classified.kind === "control_cancel_request" && typeof json?.request_id === "string") {
    const cancelled = json.request_id;
    pending = pending.filter((p) => p.requestId !== cancelled);
  }
  if (classified.kind === "system" && classified.subtype === "task_notification") {
    const finished = json?.task_id;
    pending = pending.filter((p) => p.agentId !== finished);
  }
  const next = reduceActivity(activity, classified, now);
  const spoken = spokenIn(classified);
  const status =
    classified.isResult && classified.isError && classified.limit !== null
      ? "limited"
      : deriveStatus(
          classified.isResult || next.turn ? "busy" : current.status,
          next,
          pending.length,
          awaiting,
        );
  return {
    status,
    pending,
    activity: next,
    headSeq: Math.max(current.headSeq, seq),
    contentSeq: spoken.content ? Math.max(current.contentSeq, seq) : current.contentSeq,
    said: spoken.said ?? current.said,
  };
}

export function refusedControl(classified: ClassifiedLine): boolean {
  const response = classified.json?.response;
  return typeof response === "object" && response !== null && Reflect.get(response, "subtype") === "error";
}

export function followMode(track: ModeTrack, classified: ClassifiedLine): ModeTrack {
  if (track.modeRequest !== null && classified.controlResponseFor === track.modeRequest) {
    return {
      permissionMode: refusedControl(classified)
        ? (track.modeBefore ?? track.permissionMode)
        : track.permissionMode,
      modeRequest: null,
      modeBefore: null,
    };
  }
  if (classified.kind !== "system" || classified.lane !== "main") {
    return track;
  }
  const reported = classified.json?.permissionMode;
  const mode = PERMISSION_MODES.find((known) => known === reported);
  if (mode === undefined) {
    return track;
  }
  return track.modeRequest === null ? { ...track, permissionMode: mode } : { ...track, modeBefore: mode };
}

const trackOf = (row: Row): ModeTrack => ({
  permissionMode: row.permission_mode,
  modeRequest: row.mode_request,
  modeBefore: row.mode_before,
});

function modeBeforeOf(row: Row, change: StatePatch): string | null {
  if (change.modeBefore !== undefined) {
    return change.modeBefore;
  }
  if (change.modeRequest === undefined) {
    return row.mode_before;
  }
  if (change.modeRequest === null) {
    return null;
  }
  return row.mode_request === null ? row.permission_mode : row.mode_before;
}

export function createProjections(db: Database, now: () => number): Projections {
  const select = db.query<Row, [string]>("SELECT * FROM session_state WHERE session_id = ?");
  const insert = db.query<
    unknown,
    [string, string, string | null, string | null, string | null, string | null, number | null, number]
  >(
    "INSERT INTO session_state (session_id, status, permission_mode, model, effort, applied_model, applied_effort, ultracode_available, last_activity_at) VALUES (?, 'ready', ?, ?, ?, ?, ?, ?, ?)",
  );
  const update = db.query<
    unknown,
    [
      string,
      string | null,
      string,
      string | null,
      string | null,
      string | null,
      number,
      number | null,
      string,
      string | null,
      string | null,
      number | null,
      number,
      number,
      string,
      number,
      string,
      string | null,
      number,
      string | null,
      string | null,
      number,
      number,
      number,
      string,
      string,
      string,
      string,
    ]
  >(
    "UPDATE session_state SET status = ?, model = ?, permission_mode = ?, effort = ?, applied_model = ?, applied_effort = ?, ultracode = ?, ultracode_available = ?, account_mode = ?, file_mode = ?, active_account_id = ?, models_at = ?, looping = ?, head_seq = ?, pending = ?, last_activity_at = ?, activity = ?, context = ?, background = ?, mode_request = ?, mode_before = ?, content_seq = ?, read_seq = ?, marked = ?, asked = ?, said = ?, schedules = ? WHERE session_id = ?",
  );
  const markRead = db.query<unknown, [number, string, number]>(
    "UPDATE session_state SET read_seq = max(read_seq, min(?, head_seq)), marked = 0 WHERE session_id = ? AND (marked = 1 OR read_seq < min(?, head_seq, content_seq))",
  );
  const markUnread = db.query<unknown, [string]>(
    "UPDATE session_state SET marked = 1 WHERE session_id = ? AND marked = 0",
  );
  const remove = db.query<unknown, [string]>("DELETE FROM session_state WHERE session_id = ?");

  const rowOf = (sessionId: string): Row => {
    const row = select.get(sessionId);
    if (row === null) {
      throw new Error(`no state for session ${sessionId}`);
    }
    return row;
  };
  const problems = new Map<string, ErrorDetail>();
  const outsides = new Map<string, OutsideSeen>();
  const waits = new Set<string>();
  const shown = (row: Row): SessionState => {
    const problem = problems.get(row.session_id);
    const outside = outsides.get(row.session_id);
    const state = toState(row, now());
    return {
      ...state,
      ...(waits.has(row.session_id) && WAITS_IN.has(row.status) ? { status: "message_waiting" } : {}),
      ...(problem === undefined ? {} : { problem }),
      ...(outside === undefined ? {} : { outside }),
    };
  };
  const get = (sessionId: string): SessionState | null => {
    const row = select.get(sessionId);
    return row === null ? null : shown(row);
  };
  const required = (sessionId: string): SessionState => shown(rowOf(sessionId));
  const write = (sessionId: string, row: Row, change: StatePatch): SessionState => {
    const at = now();
    const current = toState(row, at);
    const activity = change.activity ?? activityOfRow(row);
    const context = change.context === undefined ? current.context : change.context;
    const schedules = schedulesAfter(row, change, at);
    const next: StoredState = {
      ...current,
      status: change.status ?? current.status,
      model: change.model === undefined ? current.model : change.model,
      permissionMode: change.permissionMode ?? current.permissionMode,
      effort: change.effort === undefined ? current.effort : change.effort,
      appliedModel: change.appliedModel === undefined ? current.appliedModel : change.appliedModel,
      appliedEffort: change.appliedEffort === undefined ? current.appliedEffort : change.appliedEffort,
      ultracode: change.ultracode ?? current.ultracode,
      ultracodeAvailable:
        change.ultracodeAvailable === undefined ? current.ultracodeAvailable : change.ultracodeAvailable,
      accountMode: change.accountMode ?? current.accountMode,
      fileMode: change.fileMode === undefined ? current.fileMode : change.fileMode,
      activeAccountId:
        change.activeAccountId === undefined ? current.activeAccountId : change.activeAccountId,
      modelsAt: change.modelsAt === undefined ? current.modelsAt : change.modelsAt,
      looping: hasSchedules(schedules, at),
      headSeq: change.headSeq ?? current.headSeq,
      pending: change.pending ?? current.pending,
      background: activity.tasks.length > 0,
      tasks: activity.tasks,
      compacting: activity.compacting,
      context,
      lastActivityAt: change.lastActivityAt ?? at,
      contentSeq: change.contentSeq ?? current.contentSeq,
      readSeq: change.readSeq ?? current.readSeq,
      marked: change.marked ?? current.marked,
      asked: change.asked === undefined ? current.asked : gistLine(change.asked),
      said: change.said ?? current.said,
    };
    const activityText = activity === activityOfRow(row) ? row.activity : JSON.stringify(activity);
    keepActivity(sessionId, activityText, activity);
    update.run(
      next.status,
      next.model,
      next.permissionMode,
      next.effort,
      next.appliedModel,
      next.appliedEffort,
      next.ultracode ? 1 : 0,
      next.ultracodeAvailable === null ? null : next.ultracodeAvailable ? 1 : 0,
      next.accountMode,
      next.fileMode,
      next.activeAccountId,
      next.modelsAt,
      next.looping ? 1 : 0,
      next.headSeq,
      next.pending === current.pending ? row.pending : JSON.stringify(next.pending),
      next.lastActivityAt,
      activityText,
      context === null ? null : JSON.stringify(context),
      next.background ? 1 : 0,
      change.modeRequest === undefined ? row.mode_request : change.modeRequest,
      modeBeforeOf(row, change),
      next.contentSeq,
      next.readSeq,
      next.marked ? 1 : 0,
      next.asked,
      next.said,
      schedulesText(schedules),
      sessionId,
    );
    return next;
  };
  const patch = (sessionId: string, change: StatePatch): SessionState =>
    write(sessionId, rowOf(sessionId), change);
  return {
    create(sessionId, init) {
      insert.run(
        sessionId,
        init.permissionMode,
        init.model,
        init.effort,
        init.appliedModel ?? null,
        init.appliedEffort ?? null,
        init.ultracodeAvailable === undefined || init.ultracodeAvailable === null
          ? null
          : init.ultracodeAvailable
            ? 1
            : 0,
        now(),
      );
      return required(sessionId);
    },
    get,
    statusOf(sessionId) {
      return select.get(sessionId)?.status ?? null;
    },
    isWaiting(sessionId) {
      return waits.has(sessionId);
    },
    setWaiting(sessionId, waiting) {
      if (waits.has(sessionId) === waiting) {
        return false;
      }
      if (waiting) {
        waits.add(sessionId);
      } else {
        waits.delete(sessionId);
      }
      return true;
    },
    setOutside(sessionId, seen) {
      const before = outsides.get(sessionId);
      if (seen === null) {
        return outsides.delete(sessionId);
      }
      outsides.set(sessionId, seen);
      return before?.messages !== seen.messages || before.working !== seen.working;
    },
    setProblem(sessionId, problem) {
      const before = problems.get(sessionId);
      if (problem === null) {
        return problems.delete(sessionId);
      }
      problems.set(sessionId, problem);
      return JSON.stringify(before) !== JSON.stringify(problem);
    },
    patch,
    read(sessionId, seq = Number.MAX_SAFE_INTEGER) {
      return markRead.run(seq, sessionId, seq).changes > 0;
    },
    unread(sessionId) {
      return markUnread.run(sessionId).changes > 0;
    },
    loopsOnResume(sessionId) {
      const row = select.get(sessionId);
      const at = now();
      return row !== null && hasSchedules(carrySchedules(schedulesOf(row), at), at);
    },
    activityOf(sessionId) {
      return activityOfRow(rowOf(sessionId));
    },
    modeOf(sessionId) {
      const row = select.get(sessionId);
      return row === null ? null : trackOf(row);
    },
    applyLines(sessionId, lines) {
      const row = rowOf(sessionId);
      const at = now();
      let state = toState(row, at);
      let activity = activityOfRow(row);
      let mode = trackOf(row);
      let schedules = schedulesOf(row);
      for (const line of lines) {
        mode = followMode(mode, line.classified);
        const next = nextState(state, activity, line.classified, line.seq, line.awaiting, at);
        state = {
          ...state,
          status: next.status ?? state.status,
          pending: next.pending ?? state.pending,
          headSeq: next.headSeq ?? state.headSeq,
          contentSeq: next.contentSeq ?? state.contentSeq,
          said: next.said ?? state.said,
        };
        schedules = reduceSchedules(schedules, line.classified, at);
        activity = next.activity ?? activity;
      }
      const { status, pending, headSeq, contentSeq, said } = state;
      const change = { status, pending, headSeq, contentSeq, said, activity, schedules, ...mode };
      return write(sessionId, row, change);
    },
    refresh(sessionId, awaiting, activity) {
      const row = rowOf(sessionId);
      const current = toState(row, now());
      const next = activity ?? activityOfRow(row);
      return write(sessionId, row, {
        activity: next,
        status: deriveStatus(current.status, next, current.pending.length, awaiting),
      });
    },
    endActivity(sessionId) {
      const row = rowOf(sessionId);
      return write(sessionId, row, { activity: endActivity(activityOfRow(row)), pending: [] });
    },
    resolveRequest(sessionId, requestId, awaiting) {
      const row = rowOf(sessionId);
      const current = toState(row, now());
      const pending = current.pending.filter((p) => p.requestId !== requestId);
      return write(sessionId, row, {
        pending,
        status:
          current.status === "waiting_answer"
            ? deriveStatus("busy", activityOfRow(row), pending.length, awaiting)
            : current.status,
      });
    },
    remove(sessionId) {
      parsedActivity.delete(sessionId);
      problems.delete(sessionId);
      outsides.delete(sessionId);
      waits.delete(sessionId);
      remove.run(sessionId);
    },
  };
}
