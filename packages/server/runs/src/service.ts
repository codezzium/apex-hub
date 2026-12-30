import {
  activityDeadline,
  activityPhase,
  type ClassifiedLine,
  classifyLine,
  expireActivity,
  IDEA_KIND,
  type LimitHit,
  type PermissionUpdate,
  suggestedUpdates,
  troublesIn,
  withoutEscapes,
  withTroubles,
} from "@apex-hub/core-transcript";
import {
  type AttachEnd,
  type HeldBytes,
  type HistorySpec,
  linesOfOwner,
  MAX_LINE_BYTES,
  RunError,
  RunHost,
  type RunLine,
  type RunOffsets,
} from "@apex-hub/machine-runs";
import {
  type AccountSwitchNotice,
  type ClaudeCommands,
  type DroppedNotice,
  type ErrorDetail,
  FileError,
  HubError,
  type ModelChoice,
  ModelChoiceSchema,
  type ProblemNotice,
  reasonDetail,
  refuse,
  type SentFile,
  type SlashCommand,
  SlashCommandSchema,
  type StopResult,
  sentFilesOf,
  type TakenBack,
} from "@apex-hub/protocol";
import { type Fleet, type MachineUser, machineRefusal } from "@apex-hub/server-fleet";
import type { EventInput, Journal, SeqRange } from "@apex-hub/server-journal";
import {
  type HookMap,
  type LaunchContext,
  type LaunchPlan,
  type Logger,
  newId,
  type ServiceKey,
  serviceKey,
} from "@apex-hub/server-kernel";
import {
  type ModeTrack,
  type Projections,
  refusedControl,
  type StoredStatus,
} from "@apex-hub/server-projections";
import type { Database } from "@apex-hub/server-store";
import {
  type ClaudeLaunch,
  ClaudeRun,
  type ClaudeRunStore,
  type ClaudeSettings,
  type OutboxEntry,
  type PartialText,
  type PermissionAnswer,
  type PermissionMode,
  type RecordedLine,
  type RunHostPort,
  type RunOptions,
  toPermissionMode,
  userLine,
} from "./claude";
import { createLeftovers } from "./leftovers";
import { withoutTokens } from "./tokens";
import { choiceOf, handedOverTo, renamedTo, titleTold } from "./told";
import { createToolbox, type HubTool, type ToolPlace } from "./toolbox";
import { type TypedOption, takenOver, typedOption } from "./typed-options";

export interface StartInput {
  readonly sessionId: string;
  readonly grantId: string;
  readonly cwd: string;
  readonly claudeSessionId: string;
  readonly resume: boolean;
  readonly permissionMode: PermissionMode;
  readonly model: string | null;
  readonly effort: string | null;
  readonly ultracode: boolean;
  readonly looping?: boolean;
  readonly ideas?: boolean;
  readonly history?: HistorySpec;
}

export interface RunCredentials {
  readonly accountId: string | null;
  readonly tokenFile: string | null;
}

export type CredentialProvider = (input: {
  readonly sessionId: string;
  readonly grantId: string;
}) => RunCredentials | Promise<RunCredentials>;

export const MACHINE_SIGN_IN: RunCredentials = { accountId: null, tokenFile: null };

export interface RunContext {
  readonly sessionId: string;
  readonly runId: string;
  readonly grantId: string;
  readonly accountId: string | null;
}

export interface RunWatcher {
  limited(context: RunContext, limit: LimitHit): void;
  rateInfo(context: RunContext, info: object): void;
  turnEnded(context: RunContext, ok: boolean): void;
  signedOut?(context: RunContext, text: string): boolean;
}

export interface EnsureOptions {
  readonly force?: boolean;
  readonly announced?: string;
}

export interface AdoptedRun {
  readonly id: string;
  readonly sessionId: string;
  readonly grantId: string;
  readonly cwd: string;
  readonly claudeSessionId: string;
}

export interface AcceptInput {
  readonly sessionId: string;
  readonly claudeSessionId: string;
  readonly text: string;
  readonly uuid: string;
  readonly files?: readonly SentFile[];
  readonly within?: () => void;
}

export interface LineToWrite {
  readonly sessionId: string;
  readonly grantId: string;
  readonly cwd: string;
  readonly uuid: string;
  readonly line: string;
}

export type LineWriter = (message: LineToWrite, signal: AbortSignal) => Promise<string>;

export interface Accepted {
  readonly seq: number;
  readonly fresh: boolean;
}

export type StartInputProvider = (sessionId: string) => StartInput | null;

export interface ClaudeDefaults {
  readonly models: readonly ModelChoice[];
  readonly model: string | null;
  readonly effort: string | null;
  readonly ultracodeAvailable: boolean | null;
}

export interface Runs {
  setHostFactory(factory: (grantId: string, purpose?: "cleanup") => RunHostPort): void;
  setCommand(command: readonly string[] | null): void;
  setCredentials(provider: CredentialProvider): void;
  setWatcher(watcher: RunWatcher): void;
  setModeWatcher(watcher: (sessionId: string, mode: PermissionMode) => void): void;
  setStartInput(provider: StartInputProvider): void;
  setRenewer(renewer: (sessionId: string) => void): void;
  setLineWriter(writer: LineWriter | null): void;
  setAccountName(provider: (accountId: string) => string | null): void;
  setIdleGuard(guard: (sessionId: string) => boolean): void;
  setRetryDelays(delays: readonly number[]): void;
  setReattachDeadline(ms: number): void;
  offerTool(tool: HubTool): void;
  expireDue(): void;
  command(): readonly string[];
  accountOf(sessionId: string): string | null | undefined;
  isLive(sessionId: string): boolean;
  isLinked(sessionId: string): boolean;
  refresh(sessionId: string): void;
  claudeKnows(sessionId: string): boolean;
  adopt(run: AdoptedRun): void;
  ensure(input: StartInput, options?: EnsureOptions): Promise<string>;
  accept(message: AcceptInput): Accepted;
  deliver(sessionId: string): void;
  catalog(sessionId: string, options?: { readonly probe?: boolean }): Promise<ClaudeDefaults | null>;
  storedCatalog(sessionId: string): ClaudeDefaults | null;
  commands(grantId: string, cwd: string): ClaudeCommands;
  probe(sessionId: string): Promise<void>;
  send(sessionId: string, text: string, uuid: string, hidden?: boolean): Promise<number>;
  requestInput(sessionId: string, requestId: string): object;
  offeredUpdates(sessionId: string, requestId: string): readonly PermissionUpdate[];
  answer(sessionId: string, requestId: string, answer: PermissionAnswer): Promise<void>;
  takeBack(sessionId: string): TakenBack;
  takeOneBack(sessionId: string, opId: string): Promise<TakenBack>;
  sendNow(sessionId: string, opId: string): Promise<void>;
  interrupt(sessionId: string): Promise<StopResult>;
  stopTask(sessionId: string, taskId: string): Promise<void>;
  question(sessionId: string, request: object, waitMs?: number): Promise<object>;
  note(sessionId: string, subtype: string, payload: object): void;
  sawServers(sessionId: string, servers: readonly { readonly name: string; readonly state: string }[]): void;
  configure(sessionId: string, options: RunOptions): Promise<ErrorDetail | null>;
  stop(sessionId: string, reason: "stopped" | "idle"): Promise<StopResult>;
  forget(sessionId: string): Promise<void>;
  retire(sessionId: string, waitMs: number): Promise<"stopped" | "abandoned" | "none">;
  settleGrant(grantId: string, waitMs: number): Promise<boolean>;
  stopCount(sessionId: string): number;
  liveSessions(): readonly string[];
  wake(grantId: string): void;
  closeIdle(untouchedMs: number): Promise<void>;
  letRest(sessionId: string): Promise<boolean>;
  leaveAccount(accountId: string, grantIds?: ReadonlySet<string>): Promise<number>;
  clearLeftovers(): Promise<void>;
  reattachAll(): Promise<void>;
  closeAll(): Promise<void>;
}

export const RUNS: ServiceKey<Runs> = serviceKey<Runs>("runs", "api");

type QuietEnd = "idle" | "account_removed" | "outside";
const UNTOLD_ENDS: ReadonlySet<string | null> = new Set(["account_removed", "outside"]);

const HIDDEN_KINDS: ReadonlySet<string> = new Set([
  "system",
  "command_lifecycle",
  "rate_limit_event",
  "control_response",
  "control_cancel_request",
  "stream_event",
  "keep_alive",
  IDEA_KIND,
]);

const REATTACH_MS = 45_000;
const RETRY_DELAYS_MS: readonly number[] = [
  2000, 4000, 8000, 15_000, 30_000, 60_000, 60_000, 60_000, 60_000, 60_000, 60_000, 60_000, 60_000, 60_000,
];
const TRANSIENT: ReadonlySet<string> = new Set(["machine_offline", "delivery_failed", "internal"]);
const CLAUDE_PROBLEMS: ReadonlySet<string> = new Set(["claude_missing", "claude_too_old"]);
const WAITS_FOR_CLAUDE = "claude_missing";
const NEEDS_A_PERSON: ReadonlySet<string> = new Set([
  "claude_missing",
  "claude_unwritable",
  "container_away",
  "container_host_away",
  "machine_config",
  "machine_handshake",
  "machine_key_changed",
  "machine_key_unknown",
  "machine_refused_key",
]);
const REASON_TO_KEEP: ReadonlySet<string> = new Set([
  "machine_config",
  "machine_handshake",
  "machine_key_changed",
  "machine_key_unknown",
  "machine_refused_key",
]);
const KEPT_ENDING: ReadonlySet<string> = new Set(["claude_ended", "claude_start_failed"]);
const NEVER_STARTED: ReadonlySet<string | null> = new Set(["secret", "history"]);
const FILE_TROUBLES: ReadonlySet<string> = new Set(["file_not_saved", "machine_stalled"]);
const MACHINE_GONE: ReadonlySet<string> = new Set(["machine_away", "machine_lost"]);
const LONGEST_WAIT_MS = 24 * 60 * 60 * 1000;
const UNREAD_KEPT = 100;
const END_WAIT_MS = 3000;
const LOST_WAIT_MS = 300;
const STDERR_CHARS = 300;
const ID_IN_USE = /^(?:Error: )?Session ID \S+ is already in use/;
const NO_CONVERSATION = /^(?:Error: )?No conversation found with session ID/;
const PAGE = 500;
const LINK_GONE = /\(exit lost\)|did not catch up in time/;
const LINK_PROBLEMS: ReadonlySet<string> = new Set(["claude_ended", "machine_away", "message_lost"]);
const PROBE_MS = 20_000;
const ANSWER_WAIT_MS = 15_000;
const CATALOG_FRESH_MS = 6 * 60 * 60 * 1000;

const NOTHING: ReadonlySet<string> = new Set();

const quietStore = (): ClaudeRunStore => ({
  offsets: () => ({ out: 0, err: 0 }),
  record: () => undefined,
  enqueue: () => false,
  sent: () => undefined,
  acknowledge: () => undefined,
  pending: () => [],
});

function parseModels(text: string | null): ModelChoice[] {
  if (text === null) {
    return [];
  }
  try {
    const parsed = ModelChoiceSchema.array().safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : [];
  } catch {
    return [];
  }
}

function masked({ line, classified }: RecordedLine): RecordedLine {
  const text = classified.controlRequest === null ? withoutTokens(line.text) : line.text;
  return text === line.text
    ? { line, classified }
    : { line: { ...line, text }, classified: line.stream === "out" ? classifyLine(text) : classified };
}

function begins({ kind, lane, json, lifecycle }: ClassifiedLine): boolean {
  return (
    lifecycle?.state === "started" ||
    (lane === "main" && (kind === "assistant" || kind === "user") && typeof json?.uuid === "string")
  );
}

type IdTrouble = "in_use" | "unknown";

function idTrouble({ line, classified }: RecordedLine): IdTrouble | null {
  if (line.stream === "err") {
    return ID_IN_USE.test(line.text) ? "in_use" : NO_CONVERSATION.test(line.text) ? "unknown" : null;
  }
  const errors = classified.kind === "result" ? classified.json?.errors : null;
  const said = Array.isArray(errors) ? errors : [];
  return said.some((text) => typeof text === "string" && NO_CONVERSATION.test(text)) ? "unknown" : null;
}

function carriesFiles(line: string): boolean {
  return line.includes(',"files":[') && sentFilesOf(JSON.parse(line)).length > 0;
}

const isMissing = (error: unknown): boolean => error instanceof RunError && error.code === "run_missing";

function machineWords(message: string): string {
  const said = /^[\w-]+ failed \((exit \S+)\)(?:: (.*))?$/s.exec(message);
  return said === null ? message : (said[2] ?? said[1] ?? "");
}

function untilAborted(signal: AbortSignal): Promise<never> {
  return new Promise((_resolve, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  });
}

interface Pump {
  again: boolean;
  timer: ReturnType<typeof setTimeout> | null;
  attempt: number;
  waits: number;
  told: string | null;
  cancelled: boolean;
}

export function isVisible(stream: RunLine["stream"], { kind, subtype, json }: ClassifiedLine): boolean {
  if (stream === "err") {
    return true;
  }
  return kind === "system" && subtype === "status"
    ? json?.compact_result === "failed"
    : !HIDDEN_KINDS.has(kind);
}

interface RunRow {
  readonly id: string;
  readonly session_id: string;
  readonly grant_id: string;
  readonly claude_session_id: string;
  readonly cwd: string;
  readonly account_id: string | null;
  readonly out_offset: number;
  readonly err_offset: number;
  readonly ended_at: number | null;
}

interface Live {
  readonly runId: string;
  readonly grantId: string;
  readonly accountId: string | null;
  readonly run: ClaudeRun;
  closing: boolean;
  halted: boolean;
  over: Promise<void>;
  readonly gone: Promise<void>;
  readonly leave: () => void;
  cut: boolean;
  refusal: HubError | null;
  mended: boolean;
  quietEnd: QuietEnd | null;
  unheard: readonly string[];
  readonly back: string[];
}

function endOf(): Pick<
  Live,
  "gone" | "leave" | "cut" | "refusal" | "mended" | "quietEnd" | "unheard" | "back"
> {
  let leave: () => void = () => undefined;
  const gone = new Promise<void>((resolve) => {
    leave = resolve;
  });
  return { gone, leave, cut: false, refusal: null, mended: false, quietEnd: null, unheard: [], back: [] };
}

export interface RunsDeps {
  readonly db: Database;
  readonly journal: Journal;
  readonly projections: Projections;
  readonly fleet: Pick<Fleet, "hubId" | "transportFor" | "grant" | "machine" | "cleaning"> &
    Partial<Pick<Fleet, "checkClaude" | "problemOf" | "setAway">>;
  readonly now: () => number;
  readonly log: Logger;
  readonly plan?: (context: LaunchContext) => Pick<LaunchPlan, "args" | "env">;
  readonly emit: <
    K extends "runStarted" | "runEnded" | "runStopAsked" | "runPartial" | "sessionState" | "sessionNamed",
  >(
    name: K,
    payload: HookMap[K],
  ) => void;
}

export function createRuns(deps: RunsDeps): Runs {
  const { db, journal, projections, fleet, log } = deps;
  const live = new Map<string, Live>();
  const ensuring = new Map<string, Promise<string>>();
  const reconnecting = new Map<string, { readonly grantId: string; now: () => void }>();
  const lastWords = new Map<string, string>();
  const idTroubles = new Map<string, IdTrouble>();
  const titlesTold = new Map<string, string>();
  const tools: HubTool[] = [];
  let renew: (sessionId: string) => void = () => undefined;
  const lastEntry = new Map<string, Live>();
  const faulty = new Set<string>();
  const heldBy = new Map<string, HeldBytes>();
  const heldFor = (grantId: string): HeldBytes => {
    const owner = fleet.grant(grantId)?.userId ?? grantId;
    const held = heldBy.get(owner) ?? linesOfOwner();
    heldBy.set(owner, held);
    return held;
  };
  let hostFactory: (grantId: string, purpose?: "cleanup") => RunHostPort = (grantId, purpose) => {
    const link = () => fleet.transportFor(grantId, purpose);
    link();
    const limits = { held: heldFor(grantId), hold: () => journal.pressure() };
    return Object.assign(new RunHost(link, fleet.hubId, limits), {
      reach: async () => link().connect(),
    });
  };
  const queued = new Map<string, RunRow>();
  const picking = new Map<string, Promise<void>>();
  const release = new Map<string, () => void>();
  const working = new Map<string, Set<{ readonly done: Promise<unknown>; readonly abort: () => void }>>();
  const stopCounts = new Map<string, number>();
  let command: readonly string[] | null = null;
  let credentials: CredentialProvider = () => MACHINE_SIGN_IN;
  let watcher: RunWatcher | null = null;
  let accountName: (accountId: string) => string | null = () => null;
  let modeAccepted: (sessionId: string, mode: PermissionMode) => void = () => undefined;
  let startInput: StartInputProvider = () => null;
  let lineWriter: LineWriter | null = null;
  let neededLater: (sessionId: string) => boolean = () => false;
  const handingOver = new Map<string, AbortController>();
  const unreadIds = new Map<string, ReadonlySet<string>>();
  let retryDelays = RETRY_DELAYS_MS;
  let reattachMs = REATTACH_MS;
  const reattaching = new Map<string, Promise<void>>();
  const pumps = new Map<string, Pump>();
  const configuring = new Map<string, Promise<void>>();
  const starting = new Set<string>();
  let shuttingDown = false;

  const whoOf = (grantId: string): MachineUser => {
    const grant = fleet.grant(grantId);
    return { machine: grant?.machineName ?? "?", user: grant?.osUser ?? "?" };
  };

  const trouble = (sessionId: string, problem: ErrorDetail | null): void => {
    if (projections.setProblem(sessionId, problem) && projections.get(sessionId) !== null) {
      deps.emit("sessionState", { sessionId });
    }
  };

  const stateOfRun = db.query<{ state: string }, [string]>("SELECT state FROM runs WHERE id = ?");
  const grantsOf = db.query<{ grant_id: string }, [string]>(
    "SELECT DISTINCT grant_id FROM runs WHERE session_id = ?",
  );
  const leftovers = createLeftovers({
    db,
    now: deps.now,
    log,
    access: (grantId) => {
      const grant = fleet.grant(grantId);
      if (grant === null || fleet.machine(grant.machineId) === null) {
        return "gone";
      }
      return grant.removedAt === null ? "open" : "removed";
    },
    host: (grantId) => hostFactory(grantId, "cleanup"),
    inUse: (runId) => {
      const state = stateOfRun.get(runId)?.state;
      return state === "starting" || state === "live";
    },
    starting: (runId) => starting.has(runId),
    cleaning: (grantId, work) => fleet.cleaning(grantId, work),
  });
  const tidy = (grantId: string): void => {
    if (!shuttingDown) {
      leftovers.mark(grantId);
      void during(grantId, leftovers.clear(grantId));
    }
  };
  const tidyLater = (grantId: string): void => {
    if (!shuttingDown) {
      leftovers.mark(grantId);
    }
  };

  const saveDefaults = db.query<
    unknown,
    [string, string, string | null, string | null, string | null, number | null, number]
  >(
    "INSERT INTO claude_defaults (grant_id, account_key, models, model, effort, ultracode_available, updated_at, models_at) VALUES (?, ?, ?, ?, ?, ?, ?, CASE WHEN ?3 IS NULL THEN NULL ELSE ?7 END) ON CONFLICT (grant_id, account_key) DO UPDATE SET models = coalesce(excluded.models, models), model = coalesce(excluded.model, model), effort = coalesce(excluded.effort, effort), ultracode_available = coalesce(excluded.ultracode_available, ultracode_available), updated_at = excluded.updated_at, models_at = coalesce(excluded.models_at, models_at)",
  );
  const latestDefaults = db.query<
    {
      models: string | null;
      model: string | null;
      effort: string | null;
      ultracode_available: number | null;
      models_at: number | null;
    },
    [string, string]
  >(
    "SELECT models, model, effort, ultracode_available, models_at FROM claude_defaults WHERE grant_id = ? AND account_key = ?",
  );
  const catalogOf = (grantId: string, accountKey: string) => {
    const row = latestDefaults.get(grantId, accountKey);
    return row === null
      ? null
      : {
          defaults: {
            models: parseModels(row.models),
            model: row.model,
            effort: row.effort,
            ultracodeAvailable: row.ultracode_available === null ? null : row.ultracode_available === 1,
          } satisfies ClaudeDefaults,
          modelsAt: row.models_at,
          raw: row.models,
        };
  };

  const saveCommands = db.query<unknown, [string, string, string, number]>(
    "INSERT INTO claude_commands (grant_id, cwd, commands, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT (grant_id, cwd) DO UPDATE SET commands = excluded.commands, updated_at = excluded.updated_at",
  );
  const readCommands = db.query<{ commands: string; updated_at: number }, [string, string]>(
    "SELECT commands, updated_at FROM claude_commands WHERE grant_id = ? AND cwd = ?",
  );
  const learnedCommands = (grantId: string, cwd: string, commands: readonly SlashCommand[]): void => {
    if (!shuttingDown) {
      saveCommands.run(grantId, cwd, JSON.stringify(commands), deps.now());
    }
  };
  const storedCommands = (grantId: string, cwd: string): ClaudeCommands => {
    const row = readCommands.get(grantId, cwd);
    if (row === null) {
      return { commands: null, checkedAt: null };
    }
    let parsed: unknown = null;
    try {
      parsed = JSON.parse(row.commands);
    } catch {
      parsed = null;
    }
    const commands = SlashCommandSchema.array().safeParse(parsed);
    return commands.success
      ? { commands: commands.data, checkedAt: row.updated_at }
      : { commands: null, checkedAt: null };
  };

  const typedOptions = new Map<
    string,
    readonly (TypedOption & { readonly uuid: string; readonly done: boolean })[]
  >();

  const learned = (context: RunContext, settings: ClaudeSettings): void => {
    if (shuttingDown) {
      return;
    }
    const state = projections.get(context.sessionId);
    if (state !== null && settings.context !== undefined) {
      projections.patch(context.sessionId, { context: settings.context });
      deps.emit("sessionState", { sessionId: context.sessionId });
    }
    if (
      state !== null &&
      (settings.model !== undefined ||
        settings.effort !== undefined ||
        settings.ultracode !== undefined ||
        settings.ultracodeAvailable !== undefined)
    ) {
      projections.patch(context.sessionId, {
        ...(settings.model === undefined ? {} : { appliedModel: settings.model }),
        ...(settings.effort === undefined ? {} : { appliedEffort: settings.effort }),
        ...(settings.ultracode === undefined ? {} : { ultracode: settings.ultracode }),
        ...(settings.ultracodeAvailable === undefined
          ? {}
          : { ultracodeAvailable: settings.ultracodeAvailable }),
      });
      deps.emit("sessionState", { sessionId: context.sessionId });
    }
    const typed = typedOptions.get(context.sessionId) ?? [];
    const applies = settings.model !== undefined || settings.effort !== undefined;
    const done = applies ? typed.filter((option) => option.done) : [];
    if (done.length > 0) {
      const known = catalogOf(context.grantId, context.accountId ?? "")?.defaults.models ?? [];
      typedOptions.set(
        context.sessionId,
        typed.filter((option) => !option.done),
      );
      for (const option of done) {
        projections.patch(context.sessionId, takenOver(option, settings, known) ?? {});
      }
      deps.emit("sessionState", { sessionId: context.sessionId });
    }
    const own = done.length === 0 && state?.model === null;
    const model = own ? (settings.model ?? null) : null;
    const effort = own && state.effort === null ? (settings.effort ?? null) : null;
    const available = settings.ultracodeAvailable === undefined ? null : settings.ultracodeAvailable ? 1 : 0;
    const accountKey = context.accountId ?? "";
    const models = settings.models === undefined ? null : JSON.stringify(settings.models);
    if (models !== null && state !== null && catalogOf(context.grantId, accountKey)?.raw !== models) {
      projections.patch(context.sessionId, { modelsAt: deps.now() });
      deps.emit("sessionState", { sessionId: context.sessionId });
    }
    if (models !== null || model !== null || effort !== null || available !== null) {
      saveDefaults.run(context.grantId, accountKey, models, model, effort, available, deps.now());
    }
  };

  const neverRead = (sessionId: string, uuids: readonly string[]): void => {
    const known = [...(unreadIds.get(sessionId) ?? []), ...uuids];
    unreadIds.set(sessionId, new Set(known.slice(-UNREAD_KEPT)));
  };

  const watch = (context: RunContext, cwd: string) => ({
    onFault: (error: unknown) => {
      if (!shuttingDown && !faulty.has(context.runId)) {
        faulty.add(context.runId);
        log.warn("a line of a run could not be handled", { runId: context.runId, error });
      }
    },
    onLimited: (limit: LimitHit) => (shuttingDown ? undefined : watcher?.limited(context, limit)),
    onRateInfo: (info: object) => (shuttingDown ? undefined : watcher?.rateInfo(context, info)),
    onTurnEnd: (ok: boolean) => (shuttingDown ? undefined : watcher?.turnEnded(context, ok)),
    onSignedOut: (text: string) => (shuttingDown ? undefined : signedOut(context, text)),
    onUnread: (uuid: string) => neverRead(context.sessionId, [uuid]),
    onAnswered: () =>
      shuttingDown ? undefined : hubEvent(context.sessionId, context.runId, "anthropic_back", {}, false),
    onSettings: (settings: ClaudeSettings) => learned(context, settings),
    onCommands: (commands: readonly SlashCommand[]) => learnedCommands(context.grantId, cwd, commands),
  });

  const signedOut = (context: RunContext, spoken: string): void => {
    const text = withoutTokens(spoken);
    const { machine, user } = whoOf(context.grantId);
    const account = context.accountId === null ? null : accountName(context.accountId);
    const refusal =
      account === null
        ? refuse("claude_signed_out", { machine, user }, { message: text })
        : refuse("account_refused", { account, machine }, { message: text });
    if (watcher?.signedOut?.(context, text) === true) {
      keepBusy(context.sessionId);
    } else {
      hubEvent(context.sessionId, context.runId, "sign_in_needed", noticeOf(refusal), true);
    }
  };

  const accountKeyOf = async (sessionId: string, grantId: string): Promise<string | null> => {
    const entry = live.get(sessionId);
    if (entry !== undefined) {
      return entry.accountId ?? "";
    }
    try {
      return (await credentials({ sessionId, grantId })).accountId ?? "";
    } catch {
      return null;
    }
  };

  const storedCatalog = (sessionId: string): ClaudeDefaults | null => {
    const input = startInput(sessionId);
    if (input === null) {
      return null;
    }
    const entry = live.get(sessionId);
    let accountKey: string;
    if (entry !== undefined) {
      accountKey = entry.accountId ?? "";
    } else {
      try {
        const creds = credentials({ sessionId, grantId: input.grantId });
        if (creds instanceof Promise) {
          creds.catch(() => undefined);
          return null;
        }
        accountKey = creds.accountId ?? "";
      } catch {
        return null;
      }
    }
    return catalogOf(input.grantId, accountKey)?.defaults ?? null;
  };

  const catalog = async (
    sessionId: string,
    options: { readonly probe?: boolean } = {},
  ): Promise<ClaudeDefaults | null> => {
    const input = startInput(sessionId);
    if (input === null) {
      return null;
    }
    const accountKey = await accountKeyOf(sessionId, input.grantId);
    if (accountKey === null) {
      return null;
    }
    let found = catalogOf(input.grantId, accountKey);
    if (options.probe !== false && !live.has(sessionId)) {
      if (found === null || found.defaults.models.length === 0) {
        await probe(sessionId);
        found = catalogOf(input.grantId, accountKey);
      } else if (found.modelsAt === null || deps.now() - found.modelsAt > CATALOG_FRESH_MS) {
        void probe(sessionId);
      }
    }
    return found?.defaults ?? null;
  };

  const clearAway = (grantId: string, runId: string): Promise<boolean> =>
    fleet.cleaning(
      grantId,
      async () => {
        try {
          const host = hostFactory(grantId, "cleanup");
          await host.stop(runId, "stopped", 2000);
          await host.forget(runId);
          return true;
        } catch (error) {
          const cleared = isMissing(error);
          if (!cleared) {
            log.warn("a run that should end may still be going", { runId, error });
            tidyLater(grantId);
          }
          return cleared;
        }
      },
      false,
    );

  const during = <T>(grantId: string, done: Promise<T>, abort: () => void = () => undefined): Promise<T> => {
    const jobs = working.get(grantId) ?? new Set();
    const job = { done, abort };
    jobs.add(job);
    working.set(grantId, jobs);
    return done.finally(() => {
      jobs.delete(job);
      if (jobs.size === 0 && working.get(grantId) === jobs) {
        working.delete(grantId);
      }
    });
  };

  const settledWithin = async (done: Promise<unknown>, waitMs: number): Promise<boolean> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(false), waitMs);
    });
    const settled = done.then(
      () => true,
      () => true,
    );
    const result = await Promise.race([settled, late]);
    clearTimeout(timer);
    return result;
  };

  const dropQueued = async (sessionId: string, waitMs: number): Promise<boolean> => {
    const row = queued.get(sessionId);
    if (row === undefined) {
      return true;
    }
    queued.delete(sessionId);
    const cleared = clearAway(row.grant_id, row.id);
    const stopped = (await settledWithin(cleared, waitMs)) && (await cleared);
    loseRun.run(stopped ? "exited" : "lost", stopped ? "removed" : "abandoned", deps.now(), row.id);
    if (live.has(sessionId)) {
      return stopped;
    }
    endActivity(sessionId);
    if (projections.get(sessionId) !== null) {
      projections.setProblem(sessionId, null);
      projections.patch(sessionId, { status: "stopped", looping: false });
      deps.emit("sessionState", { sessionId });
    }
    return stopped;
  };

  const probing = new Map<string, Promise<void>>();
  const probe = async (sessionId: string): Promise<void> => {
    const input = startInput(sessionId);
    if (input === null || live.has(sessionId)) {
      return;
    }
    const accountKey = await accountKeyOf(sessionId, input.grantId);
    if (accountKey === null || live.has(sessionId)) {
      return;
    }
    const slot = `${input.grantId}\u0000${accountKey}`;
    const running = probing.get(slot);
    if (running !== undefined) {
      return running;
    }
    let abort: () => void = () => undefined;
    const aborted = new Promise<void>((resolve) => {
      abort = resolve;
    });
    const job = during(input.grantId, probeNow(sessionId, input, aborted), () => abort()).finally(() =>
      probing.delete(slot),
    );
    probing.set(slot, job);
    return job;
  };
  const probeNow = async (sessionId: string, input: StartInput, aborted: Promise<void>): Promise<void> => {
    if (claudeRefusal(input.grantId) !== null) {
      return;
    }
    const runId = newId("p", deps.now());
    const host = hostFactory(input.grantId);
    const unhold = leftovers.hold(input.grantId);
    let cleared = false;
    starting.add(runId);
    let heard = 0;
    let done: () => void = () => undefined;
    const answered = new Promise<void>((resolve) => {
      done = resolve;
    });
    try {
      const creds = await credentials({ sessionId, grantId: input.grantId });
      const context: RunContext = { sessionId, runId, grantId: input.grantId, accountId: creds.accountId };
      const run = new ClaudeRun(
        host,
        {
          runId,
          claudeSessionId: crypto.randomUUID(),
          resume: false,
          cwd: input.cwd,
          permissionMode: input.permissionMode,
          ...(input.model === null ? {} : { model: input.model }),
          ...(input.effort === null ? {} : { effort: input.effort }),
          ...(command === null ? {} : { command }),
          ...(creds.tokenFile === null ? {} : { tokenFile: creds.tokenFile }),
          ...(input.ultracode ? { ultracode: true } : {}),
        },
        quietStore(),
        {
          onCommands: (commands) => learnedCommands(input.grantId, input.cwd, commands),
          onSettings: (settings) => {
            learned(context, settings);
            heard += 1;
            if (heard >= 2) {
              done();
            }
          },
        },
      );
      if (startInput(sessionId) === null) {
        return;
      }
      try {
        await run.start();
        await Promise.race([answered, aborted, new Promise((resolve) => setTimeout(resolve, PROBE_MS))]);
      } finally {
        try {
          await run.stop("idle", 1000);
          cleared = await host.forget(runId);
        } catch {
          cleared = shuttingDown ? false : await clearAway(input.grantId, runId);
        }
      }
    } catch (error) {
      log.warn("cannot read claude's model list", {
        sessionId,
        code: toHubError(error, input.grantId).code,
      });
    } finally {
      starting.delete(runId);
      unhold(cleared);
    }
  };

  const insertRun = db.query<unknown, [string, string, string, string, string, string | null, number]>(
    "INSERT INTO runs (id, session_id, grant_id, claude_session_id, cwd, account_id, state, started_at) VALUES (?, ?, ?, ?, ?, ?, 'starting', ?)",
  );
  const setRunState = db.query<unknown, [string, string]>(
    "UPDATE runs SET state = ? WHERE id = ? AND ended_at IS NULL",
  );
  const endRun = db.query<unknown, [number | null, string | null, number, string]>(
    "UPDATE runs SET state = 'exited', exit_code = ?, reason = ?, ended_at = ? WHERE id = ?",
  );
  const runById = db.query<RunRow, [string]>("SELECT * FROM runs WHERE id = ?");
  const loseRun = db.query<unknown, [string, string, number, string]>(
    "UPDATE runs SET state = ?, reason = ?, ended_at = ? WHERE id = ?",
  );
  const openRuns = db.query<RunRow, []>(
    "SELECT * FROM runs WHERE state IN ('starting', 'live') ORDER BY started_at",
  );
  const endOpen = db.query<unknown, [number, string]>(
    "UPDATE runs SET state = 'exited', reason = 'removed', ended_at = ? WHERE session_id = ? AND state IN ('starting', 'live')",
  );
  const anySpoken = db.query<{ id: string }, [string]>(
    "SELECT id FROM runs WHERE session_id = ? AND spoke = 1 LIMIT 1",
  );
  const claudeKnows = (sessionId: string): boolean => anySpoken.get(sessionId) !== null;
  const markSpoken = db.query<unknown, [string]>("UPDATE runs SET spoke = 1 WHERE id = ? AND spoke = 0");
  const unmarkSpoken = db.query<unknown, [string]>(
    "UPDATE runs SET spoke = 0 WHERE session_id = ? AND spoke = 1",
  );
  const insertAdopted = db.query<unknown, [string, string, string, string, string, number, number]>(
    "INSERT INTO runs (id, session_id, grant_id, claude_session_id, cwd, state, reason, spoke, started_at, ended_at) VALUES (?, ?, ?, ?, ?, 'exited', 'brought', 1, ?, ?)",
  );
  const setOut = db.query<unknown, [number, string]>("UPDATE runs SET out_offset = ? WHERE id = ?");
  const setErr = db.query<unknown, [number, string]>("UPDATE runs SET err_offset = ? WHERE id = ?");
  const insertOutbox = db.query<unknown, [string, string, string | null, number]>(
    "INSERT OR IGNORE INTO outbox (uuid, session_id, run_id, created_at) VALUES (?, ?, ?, ?)",
  );
  const markSent = db.query<unknown, [string, number, string, string]>(
    "UPDATE outbox SET run_id = ?, sent_at = ? WHERE uuid = ? AND session_id = ? AND sent_at IS NULL",
  );
  const countUnsent = db.query<{ n: number }, [string]>(
    "SELECT count(*) AS n FROM outbox WHERE session_id = ? AND sent_at IS NULL AND acked_at IS NULL",
  );
  const unsentSessions = db.query<{ session_id: string }, []>(
    "SELECT DISTINCT session_id FROM outbox WHERE sent_at IS NULL AND acked_at IS NULL",
  );
  const unacked = db.query<{ n: number }, [string]>(
    "SELECT count(*) AS n FROM outbox WHERE session_id = ? AND acked_at IS NULL",
  );
  const awaiting = (sessionId: string): boolean => (unacked.get(sessionId)?.n ?? 0) > 0;
  const unsentIds = db.query<{ uuid: string }, [string]>(
    "SELECT uuid FROM outbox WHERE session_id = ? AND sent_at IS NULL AND acked_at IS NULL ORDER BY created_at, rowid",
  );
  const unackedIds = db.query<{ uuid: string }, [string]>(
    "SELECT uuid FROM outbox WHERE session_id = ? AND acked_at IS NULL ORDER BY created_at, rowid",
  );
  const lastUnsent = db.query<{ at: number | null }, [string]>(
    "SELECT max(created_at) AS at FROM outbox WHERE session_id = ? AND sent_at IS NULL AND acked_at IS NULL",
  );
  const waitedTooLong = (sessionId: string): boolean => {
    const at = lastUnsent.get(sessionId)?.at ?? null;
    return at !== null && deps.now() - at >= LONGEST_WAIT_MS;
  };
  const ackOutbox = db.query<unknown, [number, string, string]>(
    "UPDATE outbox SET acked_at = ? WHERE uuid = ? AND session_id = ? AND acked_at IS NULL",
  );
  const pendingOutbox = db.query<{ uuid: string; payload: string }, [string]>(
    "SELECT o.uuid, e.payload FROM outbox o JOIN events e ON e.session_id = o.session_id AND e.op_id = o.uuid WHERE o.session_id = ? AND o.acked_at IS NULL ORDER BY o.created_at, o.rowid",
  );

  const unsentFiles = db.query<{ payload: string }, [string]>(
    "SELECT e.payload FROM outbox o JOIN events e ON e.session_id = o.session_id AND e.op_id = o.uuid WHERE o.session_id = ? AND o.sent_at IS NULL AND o.acked_at IS NULL",
  );
  const isPending = db.query<{ uuid: string }, [string, string]>(
    "SELECT uuid FROM outbox WHERE uuid = ? AND session_id = ? AND acked_at IS NULL",
  );
  const dropUnacked = db.query<unknown, [string]>(
    "DELETE FROM outbox WHERE session_id = ? AND acked_at IS NULL",
  );
  const unmarkAll = db.query<unknown, [string]>(
    "UPDATE outbox SET sent_at = NULL WHERE session_id = ? AND acked_at IS NULL",
  );
  const unmarkRun = db.query<unknown, [string, string]>(
    "UPDATE outbox SET sent_at = NULL WHERE session_id = ? AND run_id = ? AND acked_at IS NULL",
  );
  const dropPending = db.query<unknown, [string, string]>(
    "DELETE FROM outbox WHERE uuid = ? AND session_id = ? AND acked_at IS NULL",
  );
  const unmarkSent = db.query<unknown, [string, string]>(
    "UPDATE outbox SET sent_at = NULL WHERE uuid = ? AND session_id = ? AND acked_at IS NULL",
  );

  const requestLine = db.query<{ payload: string }, [string, string]>(
    "SELECT payload FROM events WHERE session_id = ? AND visible = 1 AND CASE WHEN kind = 'control_request' AND json_valid(payload) THEN json_extract(payload, '$.request_id') END = ? ORDER BY seq DESC LIMIT 1",
  );

  const giveUp = (sessionId: string, runId: string, uuid: string, failure: HubError): void => {
    if (dropPending.run(uuid, sessionId).changes === 0) {
      return;
    }
    const code = TRANSIENT.has(failure.code) ? "conflict" : failure.code;
    log.warn("the files of a message could not be handed over", { sessionId, code: failure.code });
    const about = failure instanceof FileError ? { problem: failure.problem, file: failure.file } : {};
    hubEvent(sessionId, runId, "delivery_failed", { ...noticeOf(failure), code, uuid, ...about }, true);
    settle(sessionId);
  };

  const storeFor = (
    runId: string,
    { sessionId, grantId, cwd }: Pick<StartInput, "sessionId" | "grantId" | "cwd">,
  ): ClaudeRunStore & { lastSeq: number } => {
    const moveTo = (line: RunLine): void => {
      (line.stream === "out" ? setOut : setErr).run(line.to, runId);
    };
    const eventOf = (line: RunLine, classified: ClassifiedLine | null, hidden = false): EventInput => ({
      runId,
      stream: line.stream,
      offFrom: line.from,
      offTo: line.to,
      kind: line.stream === "err" ? "stderr" : (classified?.kind ?? "raw"),
      subtype: classified?.subtype ?? null,
      lane: classified?.lane ?? "main",
      visible: !hidden && classified !== null && isVisible(line.stream, classified),
      opId: null,
      payload: (classified?.controlRequest ?? null) === null ? withoutTokens(line.text) : line.text,
    });
    const keep = (lines: readonly RecordedLine[]): void => {
      const last = lines.at(-1);
      if (last === undefined) {
        return;
      }
      const leftOut = lines.filter(({ line }) => line.text === "" && line.to - line.from > 2);
      if (leftOut.length > 0) {
        log.warn("a run printed a line that is too long to keep", {
          runId,
          bytes: leftOut.map(({ line }) => line.to - line.from),
        });
      }
      const stored = lines.filter(({ line }) => line.text !== "").map(masked);
      if (stored.length === 0) {
        moveTo(last.line);
        return;
      }
      const asked = projections.modeOf(sessionId);
      const troubles = stored.map(idTrouble);
      const trouble = troubles.find((found) => found !== null) ?? null;
      if (trouble !== null) {
        idTroubles.set(runId, trouble);
      }
      let title: string | null = null;
      let handedOver = false;
      journal.append(
        sessionId,
        stored.map(({ line, classified }, index) => eventOf(line, classified, troubles[index] !== null)),
        (range) => {
          moveTo(last.line);
          const spoken = stored.findLast(({ line }) => line.stream === "err");
          if (spoken !== undefined) {
            lastWords.set(runId, spoken.line.text.slice(-STDERR_CHARS));
          }
          if (last.line.stream === "err") {
            projections.patch(sessionId, { headSeq: range.toSeq });
            return;
          }
          if (stored.some(({ line, classified }) => line.stream === "out" && begins(classified))) {
            markSpoken.run(runId);
          }
          let waiting = awaiting(sessionId);
          const applied = stored.map(({ classified }, index) => {
            const typed = typedOptions.get(sessionId);
            if (typed !== undefined && classified.lifecycle?.state === "completed") {
              const { uuid } = classified.lifecycle;
              typedOptions.set(
                sessionId,
                typed.map((option) => (option.uuid === uuid ? { ...option, done: true } : option)),
              );
            }
            if (classified.acks.length > 0) {
              for (const uuid of classified.acks) {
                ackOutbox.run(deps.now(), uuid, sessionId);
              }
              waiting = awaiting(sessionId);
            }
            const told = titleTold(classified);
            if (classified.lifecycle?.state === "started") {
              titlesTold.delete(runId);
            } else if (told !== null) {
              titlesTold.set(runId, told);
            }
            title = renamedTo(classified, titlesTold.get(runId) ?? null) ?? title;
            const model = handedOverTo(classified);
            if (model !== null) {
              const known = catalogOf(grantId, live.get(sessionId)?.accountId ?? "")?.defaults.models ?? [];
              projections.patch(sessionId, { model: choiceOf(model, known), appliedModel: model });
              handedOver = true;
            }
            return { classified, seq: range.fromSeq + index, awaiting: waiting };
          });
          projections.applyLines(sessionId, applied);
          watchDeadline(sessionId);
        },
      );
      if (title !== null) {
        deps.emit("sessionNamed", { sessionId, title });
      }
      if (handedOver) {
        deps.emit("sessionState", { sessionId });
      }
      const reply =
        asked === null || asked.modeRequest === null
          ? undefined
          : stored.find(({ classified }) => classified.controlResponseFor === asked.modeRequest);
      if (asked !== null && reply !== undefined) {
        modeAnswered(sessionId, runId, asked, refusedControl(reply.classified));
      }
    };
    const keepRaw = (line: RunLine): void => {
      journal.append(sessionId, [eventOf(line, null)], (range) => {
        moveTo(line);
        projections.patch(sessionId, { headSeq: range.toSeq });
      });
    };
    const store = {
      lastSeq: 0,
      offsets(): RunOffsets {
        const row = runById.get(runId);
        return { out: row?.out_offset ?? 0, err: row?.err_offset ?? 0 };
      },
      record(lines: readonly RecordedLine[]): void {
        if (shuttingDown || projections.get(sessionId) === null) {
          return;
        }
        try {
          keep(lines);
        } catch (error) {
          log.warn("lines of a run could not be stored together", { runId, lines: lines.length, error });
          for (const entry of lines) {
            try {
              keep([entry]);
            } catch {
              keepRaw(entry.line);
            }
          }
        }
      },
      passed(line: RunLine): void {
        if (!shuttingDown) {
          moveTo(line);
        }
      },
      partial(delta: PartialText): void {
        deps.emit("runPartial", { sessionId, runId, ...delta });
      },
      enqueue(entry: OutboxEntry): boolean {
        const range = journal.append(
          sessionId,
          [
            {
              runId,
              stream: "hub",
              offFrom: null,
              offTo: null,
              kind: "user_input",
              subtype: entry.hidden === true ? "auto" : null,
              lane: "main",
              visible: entry.hidden !== true,
              opId: entry.uuid,
              payload: entry.line,
            },
          ],
          (seq) => {
            insertOutbox.run(entry.uuid, sessionId, runId, deps.now());
            projections.patch(sessionId, { status: "busy", headSeq: seq.toSeq });
          },
        );
        store.lastSeq = range.toSeq;
        return !range.duplicate;
      },
      sent(uuid: string): void {
        markSent.run(runId, deps.now(), uuid, sessionId);
      },
      acknowledge(uuids: readonly string[]): void {
        if (shuttingDown) {
          return;
        }
        for (const uuid of uuids) {
          ackOutbox.run(deps.now(), uuid, sessionId);
        }
      },
      pending(): readonly OutboxEntry[] {
        return pendingOutbox.all(sessionId).map((row) => ({
          uuid: row.uuid,
          line: row.payload,
          ...(carriesFiles(row.payload) ? { withFiles: true } : {}),
        }));
      },
      async finished({ uuid, line }: OutboxEntry): Promise<string | null> {
        const drop = new AbortController();
        const wanted = (): boolean => !drop.signal.aborted && isPending.get(uuid, sessionId) !== null;
        let ready: string;
        try {
          if (lineWriter === null) {
            throw new HubError("unsupported", "files cannot be sent on this hub");
          }
          handingOver.set(sessionId, drop);
          ready = await Promise.race([
            lineWriter({ sessionId, grantId, cwd, uuid, line }, drop.signal),
            untilAborted(drop.signal),
          ]);
          if (Buffer.byteLength(ready) >= MAX_LINE_BYTES) {
            throw refuse("message_too_large");
          }
        } catch (error) {
          if (!shuttingDown && !wanted()) {
            return null;
          }
          const failure = toHubError(error, grantId);
          if (failure.retry || failure.code === "internal") {
            throw failure;
          }
          if (!shuttingDown) {
            giveUp(sessionId, runId, uuid, failure);
          }
          return null;
        } finally {
          if (handingOver.get(sessionId) === drop) {
            handingOver.delete(sessionId);
          }
        }
        return shuttingDown || !wanted() ? null : ready;
      },
      postpone(uuids: readonly string[]): void {
        if (shuttingDown) {
          return;
        }
        for (const uuid of uuids) {
          unmarkSent.run(uuid, sessionId);
        }
        deliver(sessionId);
      },
      halted(): boolean {
        const entry = live.get(sessionId);
        return entry?.runId !== runId || entry.halted;
      },
      modeAsked() {
        const track = projections.modeOf(sessionId);
        return track === null || track.modeRequest === null
          ? null
          : { mode: toPermissionMode(track.permissionMode), requestId: track.modeRequest };
      },
    };
    return store;
  };

  const hubEvent = (
    sessionId: string,
    runId: string | null,
    subtype: string,
    payload: object,
    visible: boolean,
    within?: (range: SeqRange) => void,
  ): void => {
    journal.append(
      sessionId,
      [
        {
          runId,
          stream: "hub",
          offFrom: null,
          offTo: null,
          kind: "notice",
          subtype,
          lane: "main",
          visible,
          opId: null,
          payload: JSON.stringify(payload),
        },
      ],
      within,
    );
  };

  const dropped = (
    sessionId: string,
    opIds: readonly string[],
    about: Omit<DroppedNotice, "count" | "opIds">,
    visible = true,
  ) => {
    if (opIds.length > 0) {
      const typed = typedOptions.get(sessionId);
      if (typed !== undefined) {
        typedOptions.set(
          sessionId,
          typed.filter(({ uuid }) => !opIds.includes(uuid)),
        );
      }
      const notice: DroppedNotice = { count: opIds.length, opIds: [...opIds], ...about };
      hubEvent(sessionId, null, "delivery_dropped", notice, visible);
    }
  };

  const noticeOf = (failure: HubError): ProblemNotice => ({
    code: failure.code,
    message: failure.message,
    ...(failure.detail === undefined ? {} : { detail: failure.detail }),
  });

  const modeAnswered = (sessionId: string, runId: string, asked: ModeTrack, refused: boolean): void => {
    if (!refused) {
      modeAccepted(sessionId, toPermissionMode(asked.permissionMode));
      return;
    }
    const now = projections.modeOf(sessionId)?.permissionMode ?? null;
    hubEvent(sessionId, runId, "mode_refused", { mode: asked.permissionMode, now }, true);
    deps.emit("sessionState", { sessionId });
  };

  const setStatus = (sessionId: string, status: StoredStatus): void => {
    if (projections.get(sessionId) !== null) {
      if (status === "stopped") {
        projections.setProblem(sessionId, null);
      }
      projections.patch(sessionId, { status });
      deps.emit("sessionState", { sessionId });
    }
  };

  const keepBusy = (sessionId: string): void => {
    if (projections.statusOf(sessionId) === "ready") {
      setStatus(sessionId, "starting");
    }
  };

  const calmDown = (sessionId: string, status: StoredStatus): void => {
    const current = projections.statusOf(sessionId);
    if (current === "busy" || current === "starting") {
      setStatus(sessionId, status);
    }
  };

  const unwritable = (sessionId: string): ErrorDetail | null => {
    const entry = live.get(sessionId);
    return entry === undefined || entry.closing || entry.halted || !entry.run.unwritable
      ? null
      : reasonDetail("claude_unwritable", { machine: whoOf(entry.grantId).machine });
  };

  const tellUnwritable = (sessionId: string): boolean => {
    const problem = unwritable(sessionId);
    if (problem === null || projections.get(sessionId) === null) {
      return false;
    }
    trouble(sessionId, problem);
    if (!isAtWork(sessionId) && projections.statusOf(sessionId) !== "offline") {
      setStatus(sessionId, "offline");
    }
    return true;
  };

  const calmAway = (sessionId: string): void => {
    if (!tellUnwritable(sessionId) && live.get(sessionId)?.run.attached === false) {
      calmDown(sessionId, "offline");
    }
  };

  const deadlines = new Map<string, ReturnType<typeof setTimeout>>();
  const forgetDeadline = (sessionId: string): void => {
    clearTimeout(deadlines.get(sessionId));
    deadlines.delete(sessionId);
  };
  const watchDeadline = (sessionId: string): void => {
    const state = projections.get(sessionId);
    const deadline = state === null ? null : activityDeadline(projections.activityOf(sessionId));
    forgetDeadline(sessionId);
    if (deadline === null) {
      return;
    }
    const timer = setTimeout(
      () => {
        deadlines.delete(sessionId);
        expire(sessionId);
      },
      Math.max(0, deadline - deps.now()) + 25,
    );
    timer.unref?.();
    deadlines.set(sessionId, timer);
  };
  const expire = (sessionId: string): void => {
    if (projections.get(sessionId) === null || live.get(sessionId)?.run.attached !== true) {
      return;
    }
    const before = projections.activityOf(sessionId);
    const after = expireActivity(before, deps.now());
    if (after !== before) {
      if (before.expect?.firm === true) {
        log.warn("claude did not start the turn its last signal announced", {
          sessionId,
          commands: before.commands.length,
        });
      }
      projections.refresh(sessionId, awaiting(sessionId), after);
      tellUnwritable(sessionId);
      deps.emit("sessionState", { sessionId });
    }
    watchDeadline(sessionId);
  };

  const markWaiting = (sessionId: string, on: boolean): void => {
    if (projections.setWaiting(sessionId, on) && projections.get(sessionId) !== null) {
      deps.emit("sessionState", { sessionId });
    }
  };

  const forgetWaiting = (sessionId: string): void => {
    if ((countUnsent.get(sessionId)?.n ?? 0) === 0) {
      markWaiting(sessionId, false);
    }
  };

  const settle = (sessionId: string): void => {
    if (projections.get(sessionId) === null || live.get(sessionId)?.run.attached !== true) {
      return;
    }
    forgetWaiting(sessionId);
    projections.refresh(
      sessionId,
      awaiting(sessionId),
      expireActivity(projections.activityOf(sessionId), deps.now()),
    );
    if (!tellUnwritable(sessionId)) {
      projections.setProblem(sessionId, null);
    }
    deps.emit("sessionState", { sessionId });
    watchDeadline(sessionId);
  };

  const dropUnheard = (sessionId: string, uuids: readonly string[]): string[] => {
    const opIds = uuids.filter((uuid) => dropPending.run(uuid, sessionId).changes > 0);
    dropped(sessionId, opIds, { because: "stopped" });
    return opIds;
  };

  const letGoOf = (sessionId: string, entry: Live): void => {
    live.delete(sessionId);
    entry.back.push(...dropUnheard(sessionId, entry.unheard));
    entry.unheard = [];
  };

  const endActivity = (sessionId: string): void => {
    if (projections.get(sessionId) !== null) {
      projections.endActivity(sessionId);
    }
    watchDeadline(sessionId);
  };

  const ending = (sessionId: string, entry: Live, end: AttachEnd): void => {
    entry.over = onEnded(sessionId, entry, end).catch((error: unknown) => {
      if (!shuttingDown) {
        log.error("the end of a run could not be handled", { runId: entry.runId, error });
      }
    });
    if (end.kind === "ended" || end.kind === "missing") {
      void entry.over.then(() => {
        lastWords.delete(entry.runId);
        idTroubles.delete(entry.runId);
        titlesTold.delete(entry.runId);
        entry.leave();
        forgetEnded(sessionId);
      });
    }
  };

  const forgetEnded = (sessionId: string): void => {
    if (!live.has(sessionId) && !pumps.has(sessionId)) {
      lastEntry.delete(sessionId);
    }
  };

  const answeredHere = async (sessionId: string): Promise<boolean> => {
    for (let seq = 0; ; ) {
      const rows = await journal.after(sessionId, seq, PAGE);
      if (rows.some(({ runId, kind, lane }) => runId !== null && kind === "assistant" && lane === "main")) {
        return true;
      }
      const last = rows.at(-1);
      if (last === undefined) {
        return false;
      }
      seq = last.seq;
    }
  };

  const mend = async (
    sessionId: string,
    { runId }: Live,
    exitCode: number | null,
    reason: string | null,
  ): Promise<boolean> => {
    const trouble = idTroubles.get(runId);
    if (trouble === undefined || exitCode === null || exitCode === 0 || reason !== null) {
      return false;
    }
    const knows = claudeKnows(sessionId);
    if (trouble === "in_use") {
      markSpoken.run(runId);
      return !knows;
    }
    if (!knows || (await answeredHere(sessionId))) {
      return false;
    }
    db.transaction(() => {
      unmarkSpoken.run(sessionId);
      renew(sessionId);
    })();
    return true;
  };

  const whyDead = async (
    entry: Live,
    exitCode: number | null,
    reason: string | null,
  ): Promise<HubError | null> => {
    const row = runById.get(entry.runId);
    const who = whoOf(entry.grantId);
    if (row !== null && idTroubles.get(entry.runId) === "unknown" && claudeKnows(row.session_id)) {
      return refuse("conversation_gone", { machine: who.machine });
    }
    if (exitCode === null || exitCode === 0 || (row?.out_offset ?? 0) > 0) {
      return null;
    }
    if (reason === "cwd") {
      return refuse("folder_gone", { folder: row?.cwd ?? "?", ...who });
    }
    if (reason !== null) {
      return null;
    }
    await fleet.checkClaude?.(entry.grantId, command ?? ["claude"]);
    const known = claudeRefusal(entry.grantId);
    if (known !== null) {
      return known;
    }
    return exitCode === 127
      ? refuse("claude_missing", who)
      : refuse("claude_start_failed", { machine: who.machine, detail: lastWords.get(entry.runId) ?? "" });
  };

  const claudeRefusal = (grantId: string): HubError | null => {
    const known = fleet.problemOf?.(grantId) ?? null;
    if (known === null || !CLAUDE_PROBLEMS.has(known.problem)) {
      return null;
    }
    const { version = "?", least = "?" } = known.params ?? {};
    const who = whoOf(grantId);
    return known.problem === WAITS_FOR_CLAUDE
      ? refuse("claude_missing", who)
      : refuse("claude_too_old", { ...who, version, least });
  };

  const requireClaude = async (grantId: string): Promise<void> => {
    if (claudeRefusal(grantId) === null) {
      return;
    }
    await fleet.checkClaude?.(grantId, command ?? ["claude"]);
    const refusal = claudeRefusal(grantId);
    if (refusal !== null) {
      throw refusal;
    }
  };

  const giveBack = (sessionId: string, refusal: HubError): void => {
    if (refusal.detail?.problem === WAITS_FOR_CLAUDE) {
      unmarkAll.run(sessionId);
      deliver(sessionId);
      return;
    }
    log.warn("claude could not start for a message", { sessionId, code: refusal.code });
    dropUnacked.run(sessionId);
    hubEvent(sessionId, null, "delivery_failed", noticeOf(refusal), true);
    trouble(sessionId, refusal.detail ?? null);
  };

  const isAtWork = (sessionId: string): boolean =>
    activityPhase(expireActivity(projections.activityOf(sessionId), Number.POSITIVE_INFINITY)) !== "quiet";

  const onEnded = async (sessionId: string, entry: Live, end: AttachEnd): Promise<void> => {
    faulty.delete(entry.runId);
    if (live.get(sessionId) !== entry || entry.closing) {
      return;
    }
    if (end.kind === "detached" || end.kind === "replaced") {
      return;
    }
    if (end.kind === "ended" || end.kind === "missing") {
      letGoOf(sessionId, entry);
      const state = projections.get(sessionId);
      const worked = state !== null && isAtWork(sessionId);
      let exitCode: number | null = null;
      let reason: string | null = end.kind === "missing" ? "missing" : null;
      let vanishedRun = end.kind === "missing";
      try {
        const info = await hostFactory(entry.grantId).inspect(entry.runId);
        exitCode = info.exitCode;
        reason = info.reason ?? reason;
        vanishedRun = info.state === "lost" || info.state === "missing";
      } catch (error) {
        log.warn("cannot inspect an ended run", { runId: entry.runId, error });
      }
      const rebooted = vanishedRun && entry.cut;
      const noTrace = end.kind === "ended" && exitCode === null && reason === null;
      const ran = end.kind === "ended" || (runById.get(entry.runId)?.out_offset ?? 0) > 0;
      const mended = end.kind === "ended" && (await mend(sessionId, entry, exitCode, reason));
      const refusal = end.kind === "ended" && !mended ? await whyDead(entry, exitCode, reason) : null;
      entry.refusal = refusal;
      entry.mended = mended;
      projections.setProblem(sessionId, refusal?.detail ?? null);
      const closed = reason === "idle";
      const leftAlone = closed && entry.quietEnd === null && (worked || state?.looping === true);
      if (closed) {
        reason = entry.quietEnd ?? reason;
      }
      if ((closed || mended) && !entry.halted) {
        unmarkRun.run(sessionId, entry.runId);
      }
      endRun.run(exitCode, reason, deps.now(), entry.runId);
      hubEvent(
        sessionId,
        entry.runId,
        "run_ended",
        { exitCode, reason },
        ran && refusal === null && !mended && !leftAlone && !UNTOLD_ENDS.has(reason),
      );
      if (leftAlone || ((rebooted || noTrace) && worked)) {
        const { machine } = whoOf(entry.grantId);
        hubEvent(
          sessionId,
          entry.runId,
          "work_cut",
          noticeOf(
            refuse(leftAlone ? "hub_was_away" : rebooted ? "machine_restarted" : "claude_cut_off", {
              machine,
            }),
          ),
          true,
        );
      }
      const held = (countUnsent.get(sessionId)?.n ?? 0) > 0;
      forgetWaiting(sessionId);
      if (!live.has(sessionId)) {
        endActivity(sessionId);
        if (projections.get(sessionId) !== null) {
          projections.patch(sessionId, {
            status:
              held && refusal === null && !NEVER_STARTED.has(reason)
                ? "starting"
                : NEVER_STARTED.has(reason) ||
                    refusal !== null ||
                    (reason === null && exitCode !== null && exitCode !== 0 && !rebooted && !mended)
                  ? "failed"
                  : "stopped",
            looping: false,
          });
        }
      }
      deps.emit("runEnded", {
        runId: entry.runId,
        sessionId,
        grantId: entry.grantId,
        accountId: entry.accountId,
        exitCode,
        reason,
      });
      if (end.kind === "ended") {
        tidy(entry.grantId);
      }
      if (refusal !== null && !pumps.has(sessionId) && awaiting(sessionId)) {
        giveBack(sessionId, refusal);
      } else if (held && (end.kind === "missing" || closed || rebooted || mended)) {
        deliver(sessionId);
      }
      return;
    }
    linkLost(sessionId, entry);
  };

  const linkLost = (sessionId: string, entry: Live): void => {
    if (live.get(sessionId) === entry) {
      entry.cut = true;
      if (!tellUnwritable(sessionId)) {
        forgetDeadline(sessionId);
        projections.setProblem(
          sessionId,
          reasonDetail("machine_lost", { machine: whoOf(entry.grantId).machine }),
        );
        setStatus(sessionId, "offline");
      }
      scheduleReconnect(sessionId, entry, 0);
    }
  };

  const inputLost = (sessionId: string, entry: Live): void => {
    if (live.get(sessionId) === entry && !entry.closing && entry.run.attached) {
      scheduleReconnect(sessionId, entry, 0);
    }
  };

  const vanished = (sessionId: string, entry: Live): void => {
    if (live.get(sessionId) === entry) {
      ending(sessionId, entry, { kind: "missing", offsets: { out: 0, err: 0 } });
    }
  };

  const scheduleReconnect = (sessionId: string, entry: Live, attempt: number): void => {
    if (reconnecting.has(entry.runId)) {
      return;
    }
    const delay = Math.min(30_000, 2000 * 2 ** attempt);
    let begun = false;
    const connect = async (): Promise<void> => {
      if (begun) {
        return;
      }
      begun = true;
      clearTimeout(timer);
      await (picking.get(sessionId) ?? ensuring.get(sessionId))?.catch(() => undefined);
      reconnecting.delete(entry.runId);
      if (live.get(sessionId) !== entry || entry.closing) {
        return;
      }
      if (entry.halted && entry.run.attached) {
        scheduleReconnect(sessionId, entry, attempt);
        return;
      }
      entry.run
        .connect()
        .then(async (info) => {
          if (live.get(sessionId) !== entry) {
            await entry.run.close();
            return;
          }
          if (info.state === "running" && info.reason === null) {
            entry.quietEnd = null;
          }
          setRunState.run("live", entry.runId);
          fleet.setAway?.(entry.grantId, null);
          settle(sessionId);
        })
        .catch((error: unknown) => {
          if (isMissing(error)) {
            vanished(sessionId, entry);
            return;
          }
          log.warn("reconnect failed", { sessionId, runId: entry.runId, error });
          const failure = toHubError(error, entry.grantId);
          if (!tellUnwritable(sessionId)) {
            noteAway(sessionId, failure);
          }
          scheduleReconnect(sessionId, entry, attempt + 1);
        });
    };
    const timer = setTimeout(connect, delay);
    reconnecting.set(entry.runId, { grantId: entry.grantId, now: () => void connect() });
  };

  const noteAway = (sessionId: string, failure: HubError): void => {
    if (failure.detail !== undefined && failure.detail.problem !== "machine_away") {
      trouble(sessionId, failure.detail);
    }
  };

  const toolboxIn = (place: ToolPlace): Pick<ClaudeLaunch, "toolbox"> =>
    tools.length === 0 ? {} : { toolbox: createToolbox(tools, place) };

  const track = (row: RunRow): Live => {
    const store = storeFor(row.id, {
      sessionId: row.session_id,
      grantId: row.grant_id,
      cwd: row.cwd,
    });
    let entry: Live | null = null;
    const run = new ClaudeRun(
      hostFactory(row.grant_id),
      {
        runId: row.id,
        claudeSessionId: row.claude_session_id,
        resume: false,
        cwd: row.cwd,
        permissionMode: "default",
        ...(command === null ? {} : { command }),
        ...(projections.get(row.session_id)?.ultracode === true ? { ultracode: true } : {}),
        ...toolboxIn({ sessionId: row.session_id, grantId: row.grant_id, cwd: row.cwd }),
      },
      store,
      {
        onAttachEnd: (end) => {
          if (entry !== null) {
            ending(row.session_id, entry, end);
          }
        },
        onWriterEnd: () => {
          if (entry !== null) {
            inputLost(row.session_id, entry);
          }
        },
        ...watch(
          {
            sessionId: row.session_id,
            runId: row.id,
            grantId: row.grant_id,
            accountId: row.account_id,
          },
          row.cwd,
        ),
      },
    );
    entry = {
      runId: row.id,
      grantId: row.grant_id,
      accountId: row.account_id,
      run,
      closing: false,
      halted: false,
      over: Promise.resolve(),
      ...endOf(),
    };
    run.doubt(unsentIds.all(row.session_id).map(({ uuid }) => uuid));
    run.standInLine(
      projections
        .activityOf(row.session_id)
        .commands.flatMap(({ uuid, state }) => (state === "queued" ? [uuid] : [])),
    );
    live.set(row.session_id, entry);
    lastEntry.set(row.session_id, entry);
    return entry;
  };

  const requireLive = (sessionId: string): Live => {
    const entry = live.get(sessionId);
    if (entry === undefined || entry.closing) {
      throw refuse("claude_not_running");
    }
    return entry;
  };

  const toHubError = (error: unknown, grantId: string | null): HubError => {
    if (error instanceof HubError) {
      return error;
    }
    const who = grantId === null ? { machine: "?", user: "?" } : whoOf(grantId);
    if (!(error instanceof RunError)) {
      const refusal = machineRefusal(error, who);
      if (grantId === null || !(error instanceof Error) || error.name !== "SshError") {
        return refusal;
      }
      const known = fleet.problemOf?.(grantId) ?? null;
      if (refusal.detail?.problem === "machine_away" && known !== null && REASON_TO_KEEP.has(known.problem)) {
        return new HubError(refusal.code, refusal.message, refusal.retry, known);
      }
      fleet.setAway?.(grantId, refusal.detail ?? null);
      return refusal;
    }
    const { machine } = who;
    const { message } = error;
    const detail = machineWords(message);
    switch (error.code) {
      case "invalid":
        return new HubError("invalid", message);
      case "write_lost":
        return refuse("message_lost", {}, { message });
      case "not_running":
        return refuse("claude_ended", {}, { message });
      case "not_writable":
        return refuse("claude_unwritable", { machine }, { message });
      case "missing_tools":
        return refuse("machine_lacks_tools", { machine, detail }, { message });
      case "still_running":
        return refuse("claude_still_running", { machine }, { message });
      case "setup_failed":
      case "start_timeout":
        return refuse("machine_setup_failed", { machine, detail }, { message });
      case "failed":
        return LINK_GONE.test(message)
          ? refuse("machine_away", { machine }, { message })
          : refuse("machine_setup_failed", { machine, detail }, { message });
      default:
        return refuse("machine_away", { machine }, { message });
    }
  };

  const grantOf = (sessionId: string): string | null =>
    live.get(sessionId)?.grantId ?? startInput(sessionId)?.grantId ?? null;

  const wrap = async <T>(sessionId: string, work: () => Promise<T>): Promise<T> => {
    try {
      return await work();
    } catch (error) {
      const failure = toHubError(error, grantOf(sessionId));
      throw cutOff(sessionId, failure) ?? failure;
    }
  };

  const refuseWhileClosing = (): void => {
    if (shuttingDown) {
      throw refuse("hub_closing");
    }
  };

  const start = async (input: StartInput, creds: RunCredentials): Promise<string> => {
    refuseWhileClosing();
    await requireClaude(input.grantId);
    refuseWhileClosing();
    startable(input);
    const offered = catalogOf(input.grantId, creds.accountId ?? "")?.defaults.models ?? [];
    const model =
      input.model === null ||
      offered.length === 0 ||
      offered.some((choice) => choice.value === input.model || choice.resolved === input.model)
        ? input.model
        : null;
    if (model !== input.model && projections.get(input.sessionId) !== null) {
      projections.patch(input.sessionId, { model: null });
      deps.emit("sessionState", { sessionId: input.sessionId });
    }
    const runId = newId("r", deps.now());
    const host = hostFactory(input.grantId);
    starting.add(runId);
    try {
      return await launch(input, creds, model, runId, host);
    } finally {
      starting.delete(runId);
      if (typeof runById.get(runId)?.ended_at === "number") {
        tidyLater(input.grantId);
      }
    }
  };

  const launch = async (
    input: StartInput,
    creds: RunCredentials,
    model: string | null,
    runId: string,
    host: RunHostPort,
  ): Promise<string> => {
    insertRun.run(
      runId,
      input.sessionId,
      input.grantId,
      input.claudeSessionId,
      input.cwd,
      creds.accountId,
      deps.now(),
    );
    const store = storeFor(runId, input);
    const { sessionId, grantId, cwd, resume } = input;
    const plan = deps.plan?.({ sessionId, runId, grantId, cwd, resume });
    let entry: Live | null = null;
    const run = new ClaudeRun(
      host,
      {
        runId,
        claudeSessionId: input.claudeSessionId,
        resume: input.resume,
        cwd: input.cwd,
        permissionMode: input.permissionMode,
        ...(model === null ? {} : { model }),
        ...(input.effort === null ? {} : { effort: input.effort }),
        ...(command === null ? {} : { command }),
        ...(creds.tokenFile === null ? {} : { tokenFile: creds.tokenFile }),
        ...(input.ultracode ? { ultracode: true } : {}),
        ...(input.looping === true ? { looping: true } : {}),
        ...(input.ideas === true ? { ideas: true } : {}),
        ...(input.history === undefined ? {} : { history: input.history }),
        ...(plan === undefined ? {} : { extraArgs: plan.args, env: plan.env }),
        ...toolboxIn({ sessionId, grantId, cwd }),
      },
      store,
      {
        onAttachEnd: (end) => {
          if (entry !== null) {
            ending(input.sessionId, entry, end);
          }
        },
        onWriterEnd: () => {
          if (entry !== null) {
            inputLost(input.sessionId, entry);
          }
        },
        ...watch(
          { sessionId: input.sessionId, runId, grantId: input.grantId, accountId: creds.accountId },
          input.cwd,
        ),
      },
    );
    entry = {
      runId,
      grantId: input.grantId,
      accountId: creds.accountId,
      run,
      closing: false,
      halted: false,
      over: Promise.resolve(),
      ...endOf(),
    };
    live.set(input.sessionId, entry);
    lastEntry.set(input.sessionId, entry);
    endActivity(input.sessionId);
    projections.patch(input.sessionId, {
      status: "starting",
      activeAccountId: creds.accountId,
      looping: input.looping === true,
      modeRequest: null,
    });
    deps.emit("sessionState", { sessionId: input.sessionId });
    const removed = async (): Promise<never> => {
      await run.close().catch(() => undefined);
      await clearAway(input.grantId, runId);
      throw refuse("closed_while_starting");
    };
    const retired = (): boolean => entry?.closing === true && !shuttingDown;
    let info: Awaited<ReturnType<ClaudeRun["start"]>>;
    try {
      info = await run.start();
    } catch (error) {
      if (retired()) {
        return removed();
      }
      if (!run.mayRun) {
        letGoOf(input.sessionId, entry);
        endRun.run(null, "start_failed", deps.now(), runId);
        if (projections.get(input.sessionId) !== null) {
          projections.patch(input.sessionId, { looping: false });
        }
        setStatus(input.sessionId, "failed");
      } else {
        linkLost(input.sessionId, entry);
      }
      throw error;
    }
    if (retired()) {
      return removed();
    }
    if (info.state === "exited" && info.reason === "history") {
      throw refuse("history_missing", { machine: whoOf(input.grantId).machine });
    }
    if (info.state === "exited" && info.reason === "secret") {
      throw refuse("token_missing", {
        account: creds.accountId === null ? "?" : (accountName(creds.accountId) ?? "?"),
        machine: whoOf(input.grantId).machine,
      });
    }
    setRunState.run("live", runId);
    fleet.setAway?.(input.grantId, null);
    settle(input.sessionId);
    deps.emit("runStarted", {
      runId,
      sessionId: input.sessionId,
      machineId: fleet.grant(input.grantId)?.machineId ?? "",
    });
    void leftovers.clear(input.grantId);
    return runId;
  };

  const startable = (input: StartInput): StartInput => {
    const current = startInput(input.sessionId);
    if (current === null || current.grantId !== input.grantId) {
      throw refuse("cannot_start");
    }
    return current;
  };

  const ensureNow = (input: StartInput, options: EnsureOptions, stops: number): Promise<string> =>
    wrap(input.sessionId, async () => {
      const goOn = (): void => {
        if ((stopCounts.get(input.sessionId) ?? 0) !== stops) {
          setStatus(input.sessionId, "stopped");
          throw refuse("session_stopped");
        }
      };
      const existing = live.get(input.sessionId);
      if (existing !== undefined) {
        const state = projections.get(input.sessionId);
        const phase = activityPhase(projections.activityOf(input.sessionId));
        const idle =
          !existing.run.writing &&
          existing.run.attached &&
          state !== null &&
          phase !== "busy" &&
          (options.force === true || (!state.looping && phase === "quiet")) &&
          state.status !== "waiting_answer";
        if (!idle) {
          return existing.runId;
        }
        const wanted = await credentials({ sessionId: input.sessionId, grantId: input.grantId });
        const switched = wanted.accountId !== existing.accountId;
        if (!switched && !existing.run.signedOut) {
          return existing.runId;
        }
        existing.closing = true;
        keepBusy(input.sessionId);
        try {
          await existing.run.stop("stopped");
        } catch (error) {
          if (!isMissing(error)) {
            existing.closing = live.get(input.sessionId) !== existing;
            linkLost(input.sessionId, existing);
            throw error;
          }
        }
        if (live.get(input.sessionId) === existing) {
          letGoOf(input.sessionId, existing);
        }
        endRun.run(null, switched ? "account_switch" : "signed_out", deps.now(), existing.runId);
        tidyLater(existing.grantId);
        endActivity(input.sessionId);
        if (switched && wanted.accountId !== options.announced) {
          const notice: AccountSwitchNotice = {
            from: existing.accountId,
            to: wanted.accountId,
            reason:
              existing.run.signedOut || options.announced !== undefined
                ? "refused"
                : options.force === true
                  ? "limit"
                  : "order",
          };
          hubEvent(input.sessionId, existing.runId, "account_switch", notice, true);
        }
        goOn();
        const resume = claudeKnows(input.sessionId);
        const looping = resume && projections.loopsOnResume(input.sessionId);
        return start({ ...startable(input), resume, looping }, wanted);
      }
      const creds = await credentials({ sessionId: input.sessionId, grantId: input.grantId });
      goOn();
      const next = startable(input);
      const looping = next.resume && projections.loopsOnResume(input.sessionId);
      return start({ ...next, looping }, creds);
    });

  const reattachRow = async (row: RunRow): Promise<void> => {
    if (live.has(row.session_id) || queued.get(row.session_id)?.id !== row.id) {
      return;
    }
    let entry: Live;
    try {
      if (
        startInput(row.session_id) === null &&
        fleet.machine(fleet.grant(row.grant_id)?.machineId ?? "") !== null
      ) {
        await dropQueued(row.session_id, reattachMs);
        return;
      }
      queued.delete(row.session_id);
      entry = track(row);
    } catch (error) {
      log.warn("an open run's machine is gone", { runId: row.id, error });
      endRun.run(null, "machine_gone", deps.now(), row.id);
      endActivity(row.session_id);
      setStatus(row.session_id, "stopped");
      return;
    }
    try {
      await entry.run.connect();
      setRunState.run("live", row.id);
      settle(row.session_id);
    } catch (error) {
      if (isMissing(error)) {
        letGoOf(row.session_id, entry);
        endRun.run(null, "missing", deps.now(), row.id);
        endActivity(row.session_id);
        setStatus(row.session_id, "stopped");
        return;
      }
      log.warn("reattach failed", { runId: row.id, error });
      linkLost(row.session_id, entry);
    }
  };

  const letGo = (sessionId: string): void => {
    reattaching.delete(sessionId);
    release.get(sessionId)?.();
    release.delete(sessionId);
  };

  const pickUp = (row: RunRow): Promise<void> => {
    const running = picking.get(row.session_id);
    if (running !== undefined) {
      return running;
    }
    const job = reattachRow(row)
      .catch((error: unknown) => log.error("reattach failed", { runId: row.id, error }))
      .finally(() => {
        picking.delete(row.session_id);
        letGo(row.session_id);
      });
    picking.set(row.session_id, job);
    return job;
  };

  const supersede = async (row: RunRow): Promise<void> => {
    if ((await clearAway(row.grant_id, row.id)) && !shuttingDown) {
      endRun.run(null, "superseded", deps.now(), row.id);
    }
  };

  const reattachOpen = async (): Promise<void> => {
    const open = openRuns.all();
    const newest = new Map(open.map((row) => [row.session_id, row]));
    const rows = [...newest.values()];
    for (const row of open) {
      if (newest.get(row.session_id) !== row) {
        void supersede(row);
      }
    }
    for (const row of rows) {
      queued.set(row.session_id, row);
      if (!reattaching.has(row.session_id)) {
        reattaching.set(
          row.session_id,
          new Promise<void>((resolve) => {
            release.set(row.session_id, resolve);
          }),
        );
      }
    }
    const lanes = Map.groupBy(rows, (row) => row.grant_id);
    await Promise.all(
      [...lanes.values()].map(async (lane) => {
        for (const row of lane) {
          let timer: ReturnType<typeof setTimeout> | undefined;
          const deadline = new Promise<void>((resolve) => {
            timer = setTimeout(() => {
              setStatus(row.session_id, "offline");
              resolve();
            }, reattachMs);
          });
          await Promise.race([pickUp(row), deadline]);
          clearTimeout(timer);
          if (queued.get(row.session_id)?.id === row.id) {
            queued.delete(row.session_id);
          }
          letGo(row.session_id);
        }
      }),
    );
  };

  const ensure = async (input: StartInput, options: EnsureOptions = {}): Promise<string> => {
    const stops = stopCounts.get(input.sessionId) ?? 0;
    await reattaching.get(input.sessionId);
    for (
      let pending = ensuring.get(input.sessionId);
      pending !== undefined;
      pending = ensuring.get(input.sessionId)
    ) {
      await pending.catch(() => undefined);
    }
    const job = during(input.grantId, ensureNow(input, options, stops));
    ensuring.set(input.sessionId, job);
    try {
      return await job;
    } finally {
      if (ensuring.get(input.sessionId) === job) {
        ensuring.delete(input.sessionId);
      }
    }
  };

  const nothingGoesOn = (sessionId: string, entry: Live): boolean => {
    const state = projections.get(sessionId);
    return (
      !shuttingDown &&
      live.get(sessionId) === entry &&
      entry.run.attached &&
      !entry.run.writing &&
      !entry.closing &&
      !entry.halted &&
      state !== null &&
      (state.status === "ready" || state.status === "limited") &&
      !state.looping &&
      state.pending.length === 0 &&
      activityPhase(projections.activityOf(sessionId)) === "quiet" &&
      !awaiting(sessionId) &&
      !reconnecting.has(entry.runId) &&
      ![ensuring, pumps, handingOver, configuring, queued, picking, reattaching].some((jobs) =>
        jobs.has(sessionId),
      )
    );
  };

  const lastSeenAt = async (sessionId: string): Promise<number> => {
    const { items } = await journal.window(sessionId, { limit: 1 });
    return (items.find((item) => item.visible) ?? items[0])?.ts ?? deps.now();
  };

  const endQuiet = async (sessionId: string, entry: Live, reason: QuietEnd): Promise<string> => {
    const place = projections.get(sessionId)?.lastActivityAt;
    let exitCode: number | null = null;
    try {
      exitCode = (await entry.run.stop("idle")).exitCode;
    } catch (error) {
      if (!isMissing(error)) {
        entry.closing = live.get(sessionId) !== entry;
        linkLost(sessionId, entry);
        throw error;
      }
    }
    if (live.get(sessionId) !== entry) {
      return entry.runId;
    }
    letGoOf(sessionId, entry);
    endRun.run(exitCode, reason, deps.now(), entry.runId);
    tidy(entry.grantId);
    hubEvent(sessionId, entry.runId, "run_ended", { exitCode, reason }, reason === "idle");
    endActivity(sessionId);
    if (place !== undefined && projections.get(sessionId) !== null && !awaiting(sessionId)) {
      projections.patch(sessionId, { status: "stopped", lastActivityAt: place });
      deps.emit("sessionState", { sessionId });
    }
    deps.emit("runEnded", {
      runId: entry.runId,
      sessionId,
      grantId: entry.grantId,
      accountId: entry.accountId,
      exitCode,
      reason,
    });
    return entry.runId;
  };

  const closeQuiet = async (sessionId: string, entry: Live, reason: QuietEnd): Promise<void> => {
    if (!nothingGoesOn(sessionId, entry)) {
      return;
    }
    entry.closing = true;
    entry.quietEnd = reason;
    const job = during(entry.grantId, endQuiet(sessionId, entry, reason));
    ensuring.set(sessionId, job);
    try {
      await job;
    } catch (error) {
      log.warn("a quiet claude could not be closed", { sessionId, runId: entry.runId, reason, error });
    } finally {
      if (ensuring.get(sessionId) === job) {
        ensuring.delete(sessionId);
      }
    }
  };

  const closeUntouched = async (sessionId: string, entry: Live, untouchedMs: number): Promise<void> => {
    if (neededLater(sessionId) || !nothingGoesOn(sessionId, entry)) {
      return;
    }
    const head = journal.head(sessionId);
    const seenAt = await lastSeenAt(sessionId);
    if (deps.now() - seenAt >= untouchedMs && journal.head(sessionId) === head && !neededLater(sessionId)) {
      await closeQuiet(sessionId, entry, "idle");
    }
  };

  const dropUnsent = (sessionId: string, except: ReadonlySet<string> = NOTHING): string[] =>
    unsentIds
      .all(sessionId)
      .map(({ uuid }) => uuid)
      .filter((uuid) => !except.has(uuid) && dropPending.run(uuid, sessionId).changes > 0);

  const cancelDelivery = (sessionId: string, except: ReadonlySet<string> = NOTHING): string[] => {
    const pump = pumps.get(sessionId);
    const stays = unsentIds.all(sessionId).some(({ uuid }) => except.has(uuid));
    if (pump !== undefined && !stays) {
      pump.cancelled = true;
      if (pump.timer !== null) {
        clearTimeout(pump.timer);
        pump.timer = null;
      }
      pumps.delete(sessionId);
    }
    if (!stays) {
      handingOver.get(sessionId)?.abort();
    }
    const opIds = dropUnsent(sessionId, except);
    if (!stays) {
      markWaiting(sessionId, false);
    }
    return opIds;
  };

  const outOfReach = (sessionId: string): ErrorDetail | null => {
    const entry = live.get(sessionId);
    if (entry === undefined || !entry.cut || entry.run.attached) {
      return null;
    }
    const known = fleet.problemOf?.(entry.grantId) ?? null;
    return known !== null && REASON_TO_KEEP.has(known.problem)
      ? known
      : reasonDetail("machine_lost", { machine: whoOf(entry.grantId).machine });
  };

  const maybeWritten = (sessionId: string): ReadonlySet<string> =>
    outOfReach(sessionId) === null && unwritable(sessionId) === null
      ? (live.get(sessionId)?.run.maybeWritten ?? NOTHING)
      : NOTHING;

  const rest = (sessionId: string): void => {
    if (live.has(sessionId)) {
      settle(sessionId);
      if (outOfReach(sessionId) !== null) {
        calmDown(sessionId, "offline");
      }
    } else if (!pumps.has(sessionId)) {
      setStatus(sessionId, "stopped");
    }
  };

  const takeBack = (sessionId: string, because: DroppedNotice["because"]): StopResult => {
    if (queued.has(sessionId) || !projections.isWaiting(sessionId)) {
      return { opIds: [] };
    }
    const unreached = outOfReach(sessionId);
    const opIds = cancelDelivery(sessionId, maybeWritten(sessionId));
    const about = unreached === null ? {} : { unreached };
    dropped(sessionId, opIds, { because, ...about });
    if (opIds.length > 0) {
      rest(sessionId);
    }
    return { opIds, ...about };
  };

  const takeHeldBack = (sessionId: string, opId: string): TakenBack | null => {
    const unreached = outOfReach(sessionId);
    const held = unsentIds.all(sessionId).map(({ uuid }) => uuid);
    if (!held.includes(opId) || maybeWritten(sessionId).has(opId)) {
      return null;
    }
    const others = new Set(held.filter((uuid) => uuid !== opId));
    const told = others.size === 0 && (unreached !== null || projections.isWaiting(sessionId));
    const opIds = cancelDelivery(sessionId, others);
    const about = unreached === null ? {} : { unreached };
    dropped(sessionId, opIds, { because: "taken_back", ...about }, told);
    neverRead(sessionId, opIds);
    if (others.size === 0) {
      rest(sessionId);
    }
    return { opIds, ...about };
  };

  const caughtUp = async (sessionId: string): Promise<void> => {
    const waiting = queued.get(sessionId);
    const underway = waiting === undefined ? picking.get(sessionId) : pickUp(waiting);
    if (underway !== undefined) {
      await settledWithin(underway, Math.min(reattachMs, ANSWER_WAIT_MS));
    }
  };

  const cutOff = (sessionId: string, failure: HubError): HubError | null => {
    const entry = live.get(sessionId);
    const problem = failure.detail?.problem;
    if (entry === undefined || problem === undefined || !LINK_PROBLEMS.has(problem)) {
      return null;
    }
    const why =
      entry.cut && !entry.run.attached
        ? reasonDetail("machine_lost", { machine: whoOf(entry.grantId).machine })
        : unwritable(sessionId);
    return why === null ? null : new HubError(failure.code, failure.message, failure.retry, why);
  };

  const explain = async (sessionId: string, failure: HubError): Promise<HubError> => {
    const cut = cutOff(sessionId, failure);
    const entry = lastEntry.get(sessionId);
    const problem = failure.detail?.problem;
    if (cut !== null || entry === undefined || (problem !== "claude_ended" && problem !== "message_lost")) {
      return cut ?? failure;
    }
    await settledWithin(entry.gone, problem === "claude_ended" ? END_WAIT_MS : LOST_WAIT_MS);
    return entry.refusal ?? cutOff(sessionId, failure) ?? failure;
  };

  const givenUp = (failure: HubError, grantId: string): HubError => {
    const problem = failure.detail?.problem ?? "";
    if (NEEDS_A_PERSON.has(problem)) {
      return failure;
    }
    const about = { machine: whoOf(grantId).machine };
    const why = FILE_TROUBLES.has(problem)
      ? reasonDetail("file_given_up", about)
      : KEPT_ENDING.has(problem)
        ? reasonDetail("claude_kept_ending", about)
        : reasonDetail("message_given_up", about);
    return new HubError(failure.code, failure.message, failure.retry, why);
  };

  const runPump = async (sessionId: string, pump: Pump): Promise<void> => {
    while (pump.again && !pump.cancelled) {
      pump.again = false;
      if ((countUnsent.get(sessionId)?.n ?? 0) === 0) {
        continue;
      }
      const input = startInput(sessionId);
      if (input === null) {
        dropped(sessionId, dropUnsent(sessionId), { because: "closed" });
        markWaiting(sessionId, false);
        if (!live.has(sessionId)) {
          setStatus(sessionId, "stopped");
        }
        break;
      }
      try {
        await ensure(input);
        if (pump.cancelled) {
          break;
        }
        const entry = live.get(sessionId);
        if (entry === undefined) {
          throw refuse("claude_ended");
        }
        await wrap(sessionId, () => entry.run.flush());
        if (entry.refusal !== null) {
          throw entry.refusal;
        }
        markWaiting(sessionId, false);
        settle(sessionId);
        pump.attempt = 0;
        pump.waits = 0;
        pump.told = null;
      } catch (error) {
        const failure = await explain(sessionId, toHubError(error, input.grantId));
        if (pump.cancelled) {
          break;
        }
        const over = lastEntry.get(sessionId);
        if (over?.mended === true) {
          over.mended = false;
          pump.again = true;
          continue;
        }
        const problem = failure.detail?.problem ?? failure.code;
        const forClaude = problem === WAITS_FOR_CLAUDE;
        const waits =
          NEEDS_A_PERSON.has(problem) ||
          (MACHINE_GONE.has(problem) && fleet.problemOf?.(input.grantId) !== null);
        const delay = !waits
          ? retryDelays[pump.attempt]
          : pump.waits >= retryDelays.length && waitedTooLong(sessionId)
            ? undefined
            : (retryDelays[pump.waits] ?? retryDelays.at(-1));
        if (forClaude) {
          unmarkAll.run(sessionId);
        }
        if (TRANSIENT.has(failure.code) && (countUnsent.get(sessionId)?.n ?? 0) === 0) {
          markWaiting(sessionId, false);
          calmAway(sessionId);
          break;
        }
        if ((TRANSIENT.has(failure.code) || waits) && delay !== undefined) {
          markWaiting(sessionId, true);
          if (pump.told === null || (pump.told !== problem && NEEDS_A_PERSON.has(problem))) {
            pump.told = problem;
            hubEvent(sessionId, null, "delivery_retry", noticeOf(failure), true);
          }
          if (waits) {
            pump.waits += 1;
          } else {
            pump.attempt += 1;
          }
          if (!live.has(sessionId)) {
            trouble(sessionId, failure.detail ?? null);
            setStatus(sessionId, forClaude ? "starting" : "offline");
          } else {
            calmAway(sessionId);
          }
          pump.timer = setTimeout(() => {
            pump.timer = null;
            pump.again = true;
            void runPump(sessionId, pump);
          }, delay);
          return;
        }
        log.warn("a message could not be delivered", { sessionId, code: failure.code });
        if (failure === lastEntry.get(sessionId)?.refusal) {
          dropUnacked.run(sessionId);
        } else {
          dropUnsent(sessionId);
        }
        markWaiting(sessionId, false);
        const gaveUp = TRANSIENT.has(failure.code) || waits;
        hubEvent(
          sessionId,
          null,
          "delivery_failed",
          gaveUp ? { ...noticeOf(givenUp(failure, input.grantId)), gaveUp } : noticeOf(failure),
          true,
        );
        trouble(sessionId, failure.detail ?? null);
        settle(sessionId);
        calmAway(sessionId);
        if (!live.has(sessionId)) {
          setStatus(sessionId, "failed");
        }
        break;
      }
    }
    if (pumps.get(sessionId) === pump && pump.timer === null) {
      pumps.delete(sessionId);
      forgetEnded(sessionId);
      if (!live.has(sessionId) && !ensuring.has(sessionId) && !awaiting(sessionId)) {
        calmDown(sessionId, "stopped");
      }
    }
  };

  const deliver = (sessionId: string): void => {
    const pump = pumps.get(sessionId);
    if (pump === undefined) {
      const fresh: Pump = { again: true, timer: null, attempt: 0, waits: 0, told: null, cancelled: false };
      pumps.set(sessionId, fresh);
      void runPump(sessionId, fresh);
      return;
    }
    pump.again = true;
    if (pump.timer !== null) {
      clearTimeout(pump.timer);
      pump.timer = null;
      void runPump(sessionId, pump);
    }
  };

  return {
    setHostFactory(factory) {
      hostFactory = factory;
    },
    setCommand(value) {
      command = value;
    },
    offerTool(tool) {
      tools.push(tool);
    },
    setCredentials(provider) {
      credentials = provider;
    },
    setWatcher(value) {
      watcher = value;
    },
    setModeWatcher(value) {
      modeAccepted = value;
    },
    setStartInput(provider) {
      startInput = provider;
    },
    setRenewer(renewer) {
      renew = renewer;
    },
    setLineWriter(writer) {
      lineWriter = writer;
    },
    setAccountName(provider) {
      accountName = provider;
    },
    setIdleGuard(guard) {
      neededLater = guard;
    },
    setRetryDelays(delays) {
      retryDelays = delays;
    },
    setReattachDeadline(ms) {
      reattachMs = ms;
    },
    expireDue() {
      for (const sessionId of [...deadlines.keys()]) {
        expire(sessionId);
      }
    },
    command() {
      return command ?? ["claude"];
    },
    accountOf(sessionId) {
      return live.get(sessionId)?.accountId;
    },
    isLive(sessionId) {
      return live.get(sessionId)?.closing === false || queued.has(sessionId);
    },
    isLinked(sessionId) {
      return live.get(sessionId)?.run.attached === true;
    },
    refresh: settle,
    stopCount(sessionId) {
      return stopCounts.get(sessionId) ?? 0;
    },
    async settleGrant(grantId, waitMs) {
      const jobs = [...(working.get(grantId) ?? [])];
      for (const job of jobs) {
        job.abort();
      }
      return settledWithin(Promise.allSettled(jobs.map((job) => job.done)), waitMs);
    },
    claudeKnows,
    adopt({ id, sessionId, grantId, claudeSessionId, cwd }) {
      insertAdopted.run(id, sessionId, grantId, claudeSessionId, cwd, deps.now(), deps.now());
    },
    ensure,
    accept(message) {
      let line: string;
      try {
        line = userLine(message.text, message.uuid, message.claudeSessionId, message.files);
      } catch (error) {
        throw toHubError(error, grantOf(message.sessionId));
      }
      const typed = typedOption(message.text);
      if (typed !== null) {
        typedOptions.set(message.sessionId, [
          ...(typedOptions.get(message.sessionId) ?? []),
          { ...typed, uuid: message.uuid, done: false },
        ]);
      }
      const runId = live.get(message.sessionId)?.runId ?? null;
      const range = journal.append(
        message.sessionId,
        [
          {
            runId,
            stream: "hub",
            offFrom: null,
            offTo: null,
            kind: "user_input",
            subtype: null,
            lane: "main",
            visible: true,
            opId: message.uuid,
            payload: line,
          },
        ],
        (seq) => {
          message.within?.();
          if (insertOutbox.run(message.uuid, message.sessionId, runId, deps.now()).changes === 0) {
            throw new HubError("conflict", "this opId already belongs to another message");
          }
          const current = projections.get(message.sessionId);
          const stored = projections.statusOf(message.sessionId);
          const starting = runId === null || stored === "starting";
          projections.patch(message.sessionId, {
            status:
              stored === "offline"
                ? "offline"
                : starting
                  ? "starting"
                  : (current?.pending.length ?? 0) > 0
                    ? "waiting_answer"
                    : "busy",
            headSeq: seq.toSeq,
          });
        },
      );
      return { seq: range.toSeq, fresh: !range.duplicate };
    },
    deliver,
    catalog,
    storedCatalog,
    commands: storedCommands,
    probe,
    send(sessionId, text, uuid, hidden = false) {
      return wrap(sessionId, async () => {
        const entry = requireLive(sessionId);
        await entry.run.send(text, uuid, hidden);
        return journal.head(sessionId);
      });
    },
    requestInput(sessionId, requestId) {
      const payload = requestLine.get(sessionId, requestId)?.payload;
      const input = payload === undefined ? null : classifyLine(payload).controlRequest?.input;
      if (typeof input !== "object" || input === null) {
        throw refuse("question_gone");
      }
      return input;
    },
    offeredUpdates(sessionId, requestId) {
      const payload = requestLine.get(sessionId, requestId)?.payload;
      return payload === undefined ? [] : suggestedUpdates(classifyLine(payload).json?.request);
    },
    answer(sessionId, requestId, answer) {
      return wrap(sessionId, async () => {
        await caughtUp(sessionId);
        const entry = requireLive(sessionId);
        await entry.run.answer(requestId, answer);
        hubEvent(
          sessionId,
          entry.runId,
          "permission_answer",
          answer.allow
            ? {
                requestId,
                allow: true,
                ...(answer.answers === undefined ? {} : { answers: answer.answers }),
                ...(answer.mode === undefined
                  ? answer.updates === undefined
                    ? {}
                    : { always: true }
                  : { mode: answer.mode }),
              }
            : { requestId, allow: false, ...(answer.typed === undefined ? {} : { message: answer.typed }) },
          false,
        );
        projections.resolveRequest(sessionId, requestId, awaiting(sessionId));
        deps.emit("sessionState", { sessionId });
      });
    },
    takeBack(sessionId) {
      return takeBack(sessionId, "taken_back");
    },
    takeOneBack(sessionId, opId) {
      return wrap(sessionId, async () => {
        await caughtUp(sessionId);
        const held = takeHeldBack(sessionId, opId);
        if (held !== null) {
          return held;
        }
        const taken = await requireLive(sessionId).run.withdraw(opId);
        if (taken === false && unreadIds.get(sessionId)?.has(opId) === true) {
          return { opIds: [] };
        }
        if (taken !== true) {
          throw refuse(taken === null ? "claude_no_answer" : "message_taken");
        }
        return { opIds: [opId] };
      });
    },
    sendNow(sessionId, opId) {
      return wrap(sessionId, async () => {
        await caughtUp(sessionId);
        if (unsentIds.all(sessionId).some(({ uuid }) => uuid === opId)) {
          return;
        }
        if (!(await requireLive(sessionId).run.sendNow(opId))) {
          throw refuse("claude_no_answer");
        }
      });
    },
    interrupt(sessionId) {
      return wrap(sessionId, async () => {
        const failed = unwritable(sessionId);
        if (
          projections.isWaiting(sessionId) &&
          (failed !== null || live.get(sessionId)?.run.attached !== true)
        ) {
          const taken = takeBack(sessionId, "stopped");
          return failed !== null && isAtWork(sessionId) ? { ...taken, failed } : taken;
        }
        const entry = requireLive(sessionId);
        const waits =
          (pumps.get(sessionId)?.timer ?? null) !== null &&
          unsentFiles.all(sessionId).some(({ payload }) => carriesFiles(payload));
        const opIds = waits || handingOver.has(sessionId) ? cancelDelivery(sessionId) : [];
        if (opIds.length > 0) {
          dropped(sessionId, opIds, { because: "stopped" });
          rest(sessionId);
        }
        try {
          await entry.run.interrupt();
        } catch (error) {
          const failure = toHubError(error, entry.grantId);
          if (opIds.length === 0) {
            throw failure;
          }
          const { detail, code } = await explain(sessionId, failure);
          return { opIds, failed: detail ?? { problem: code } };
        }
        return { opIds: [...opIds, ...entry.run.takeUnread()] };
      });
    },
    stopTask(sessionId, taskId) {
      return wrap(sessionId, async () => {
        await requireLive(sessionId).run.stopTask(taskId);
      });
    },
    sawServers(sessionId, servers) {
      const activity = projections.activityOf(sessionId);
      const known = withTroubles(activity, troublesIn(servers));
      if (known !== activity) {
        projections.patch(sessionId, { activity: known });
        deps.emit("sessionState", { sessionId });
      }
    },
    note(sessionId, subtype, payload) {
      hubEvent(sessionId, live.get(sessionId)?.runId ?? null, subtype, payload, true, (range) => {
        projections.patch(sessionId, { headSeq: range.toSeq });
      });
    },
    question(sessionId, request, waitMs) {
      const requireReach = (): void => {
        const away = outOfReach(sessionId) ?? unwritable(sessionId);
        if (away !== null) {
          throw new HubError("machine_offline", "the hub cannot reach the machine", false, away);
        }
      };
      return wrap(sessionId, async () => {
        await caughtUp(sessionId);
        const starting = ensuring.get(sessionId);
        if (starting !== undefined) {
          await settledWithin(starting, ANSWER_WAIT_MS);
        }
        const entry = live.get(sessionId);
        if (entry === undefined || entry.closing) {
          throw refuse("claude_at_rest");
        }
        requireReach();
        const { run, grantId } = entry;
        const reply = await run.question(request, waitMs);
        if (reply.kind === "answer") {
          return reply.body;
        }
        if (reply.kind === "silent") {
          requireReach();
          throw refuse("claude_no_answer");
        }
        throw reply.unknown
          ? refuse("claude_lacks_this", { machine: whoOf(grantId).machine })
          : refuse("claude_said_no", { detail: withoutTokens(withoutEscapes(reply.text)) });
      });
    },
    configure(sessionId, options) {
      const job = (configuring.get(sessionId) ?? Promise.resolve()).then(() =>
        wrap(sessionId, async () => {
          const entry = live.get(sessionId);
          const modeRequest = crypto.randomUUID();
          hubEvent(sessionId, entry?.runId ?? null, "options", options, false, (range) => {
            projections.patch(sessionId, {
              ...options,
              ...(options.permissionMode === undefined ? {} : { modeRequest }),
              headSeq: range.toSeq,
            });
          });
          if (entry !== undefined) {
            try {
              await entry.run.configure(options, modeRequest);
            } catch (error) {
              const failure = toHubError(error, entry.grantId);
              if (!failure.retry) {
                throw failure;
              }
              entry.run.later(options);
              linkLost(sessionId, entry);
              return failure.detail === undefined || LINK_PROBLEMS.has(failure.detail.problem)
                ? (unwritable(sessionId) ??
                    reasonDetail("machine_lost", { machine: whoOf(entry.grantId).machine }))
                : failure.detail;
            }
            return outOfReach(sessionId) ?? unwritable(sessionId);
          }
          return null;
        }),
      );
      const settled = job.then(
        () => undefined,
        () => undefined,
      );
      configuring.set(sessionId, settled);
      void settled.then(() => {
        if (configuring.get(sessionId) === settled) {
          configuring.delete(sessionId);
        }
      });
      return job;
    },
    stop(sessionId, reason) {
      return wrap(sessionId, async () => {
        refuseWhileClosing();
        if (reason === "stopped") {
          stopCounts.set(sessionId, (stopCounts.get(sessionId) ?? 0) + 1);
          deps.emit("runStopAsked", { sessionId });
        }
        const unreached = outOfReach(sessionId);
        const opIds = reason === "stopped" ? cancelDelivery(sessionId) : [];
        dropped(sessionId, opIds, { because: "stopped", ...(unreached === null ? {} : { unreached }) });
        const row = queued.get(sessionId);
        const underway =
          row === undefined ? (picking.get(sessionId) ?? ensuring.get(sessionId)) : pickUp(row);
        const entry = live.get(sessionId);
        const unheard = reason === "stopped" ? unackedIds.all(sessionId).map(({ uuid }) => uuid) : [];
        if (entry !== undefined && reason === "stopped") {
          entry.halted = true;
          entry.unheard = unheard;
        }
        const settled = underway === undefined || (await settledWithin(underway, reattachMs));
        refuseWhileClosing();
        if (entry === undefined || live.get(sessionId) !== entry) {
          opIds.push(...(entry?.back ?? []));
          if (live.has(sessionId) || pumps.has(sessionId)) {
            return { opIds };
          }
          if (entry === undefined) {
            opIds.push(...dropUnheard(sessionId, unheard));
          }
          if (opIds.length > 0) {
            setStatus(sessionId, "stopped");
          }
          calmDown(sessionId, "stopped");
          return { opIds };
        }
        try {
          await entry.run.stop(reason);
        } catch (error) {
          if (!settled || !isMissing(error)) {
            const failure = toHubError(error, entry.grantId);
            entry.halted = false;
            entry.unheard = [];
            linkLost(sessionId, entry);
            if (failure.detail?.problem === "claude_still_running") {
              reconnecting.get(entry.runId)?.now();
            } else if (unreached !== null && opIds.length > 0 && failure.retry) {
              return { opIds, unreached };
            }
            throw failure;
          }
          vanished(sessionId, entry);
        }
        const switching = entry.closing ? ensuring.get(sessionId) : undefined;
        await settledWithin(switching ?? entry.over, reattachMs);
        if (live.get(sessionId) === entry) {
          calmDown(sessionId, "offline");
        }
        const unread = entry.run.takeUnread(live.get(sessionId) !== entry);
        return { opIds: [...new Set([...opIds, ...entry.back, ...unread])] };
      });
    },
    async retire(sessionId, waitMs) {
      if (queued.has(sessionId)) {
        return (await dropQueued(sessionId, waitMs)) ? "stopped" : "abandoned";
      }
      const entry = live.get(sessionId);
      if (entry === undefined) {
        return "none";
      }
      entry.closing = true;
      live.delete(sessionId);
      const stopped = await Promise.race([
        entry.run.stop("stopped").then(
          () => true,
          (error: unknown) => isMissing(error) && !ensuring.has(sessionId),
        ),
        new Promise<boolean>((resolve) => setTimeout(() => resolve(false), waitMs)),
      ]);
      if (!stopped) {
        void entry.run.close().catch(() => undefined);
      }
      loseRun.run(stopped ? "exited" : "lost", stopped ? "removed" : "abandoned", deps.now(), entry.runId);
      if (stopped) {
        tidy(entry.grantId);
      } else {
        tidyLater(entry.grantId);
      }
      endActivity(sessionId);
      if (projections.get(sessionId) !== null) {
        projections.setProblem(sessionId, null);
        projections.patch(sessionId, { status: "stopped", looping: false });
        deps.emit("sessionState", { sessionId });
      }
      return stopped ? "stopped" : "abandoned";
    },
    async closeIdle(untouchedMs) {
      const lanes = Map.groupBy([...live], ([, entry]) => entry.grantId);
      await Promise.all(
        [...lanes.values()].map(async (lane) => {
          for (const [sessionId, entry] of lane) {
            await closeUntouched(sessionId, entry, untouchedMs).catch((error: unknown) =>
              log.warn("cannot tell how long a session was quiet", { sessionId, error }),
            );
          }
        }),
      );
    },
    async letRest(sessionId) {
      const entry = live.get(sessionId);
      if (entry !== undefined) {
        await closeQuiet(sessionId, entry, "outside");
      }
      return !live.has(sessionId);
    },
    async leaveAccount(accountId, grantIds) {
      const using = () =>
        [...live].filter(
          ([, entry]) =>
            entry.accountId === accountId && (grantIds === undefined || grantIds.has(entry.grantId)),
        );
      await Promise.all(using().map(([sessionId, entry]) => closeQuiet(sessionId, entry, "account_removed")));
      return using().length;
    },
    clearLeftovers() {
      return leftovers.clearAll();
    },
    liveSessions() {
      return [...live.keys()];
    },
    wake(grantId) {
      for (const waiting of [...reconnecting.values()]) {
        if (waiting.grantId === grantId) {
          waiting.now();
        }
      }
      for (const [sessionId, pump] of [...pumps]) {
        if (pump.timer !== null && startInput(sessionId)?.grantId === grantId) {
          deliver(sessionId);
        }
      }
    },
    async forget(sessionId) {
      unreadIds.delete(sessionId);
      typedOptions.delete(sessionId);
      cancelDelivery(sessionId);
      lastEntry.delete(sessionId);
      stopCounts.delete(sessionId);
      if (queued.has(sessionId)) {
        await dropQueued(sessionId, reattachMs);
      }
      const entry = live.get(sessionId);
      if (entry !== undefined) {
        entry.closing = true;
        live.delete(sessionId);
        await entry.run.stop("stopped").catch(() => undefined);
      }
      endOpen.run(deps.now(), sessionId);
      for (const { grant_id } of grantsOf.all(sessionId)) {
        tidy(grant_id);
      }
    },
    async reattachAll() {
      const attached = reattachOpen();
      for (const row of unsentSessions.all()) {
        deliver(row.session_id);
      }
      await attached;
    },
    async closeAll() {
      shuttingDown = true;
      leftovers.stop();
      for (const timer of deadlines.values()) {
        clearTimeout(timer);
      }
      deadlines.clear();
      for (const pump of pumps.values()) {
        pump.cancelled = true;
        if (pump.timer !== null) {
          clearTimeout(pump.timer);
          pump.timer = null;
        }
      }
      pumps.clear();
      const entries = [...live.values()];
      live.clear();
      for (const entry of entries) {
        entry.closing = true;
      }
      await Promise.all(entries.map((entry) => entry.run.close().catch(() => undefined)));
    },
  };
}
