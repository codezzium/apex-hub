import {
  type ClassifiedLine,
  classifyLine,
  idText,
  isEcho,
  type LimitHit,
  type PermissionUpdate,
} from "@apex-hub/core-transcript";
import {
  type AttachEnd,
  type Attachment,
  type HistorySpec,
  LOOP_GUARD,
  RunError,
  type RunHost,
  type RunInfo,
  type RunLine,
  type RunOffsets,
  type RunWriter,
} from "@apex-hub/machine-runs";
import {
  type ContextUsage,
  type ModelChoice,
  PERMISSION_MODES,
  type PermissionMode,
  type PlanMode,
  type QuestionAnswers,
  type SentFile,
  type SlashCommand,
  slashCommandsOf,
} from "@apex-hub/protocol";
import type { Toolbox } from "./toolbox";

export { PERMISSION_MODES, type PermissionMode };

export function toPermissionMode(value: string | null | undefined): PermissionMode {
  return PERMISSION_MODES.find((mode) => mode === value) ?? "default";
}

export const PICKABLE_MODES = ["default", "acceptEdits", "plan", "auto"] as const;
export type PickableMode = (typeof PICKABLE_MODES)[number];

export const EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
export type Effort = (typeof EFFORTS)[number];

export const MODEL_PATTERN = /^[A-Za-z0-9._:[\]-]{1,100}$/;

export interface RunOptions {
  readonly permissionMode?: PermissionMode;
  readonly model?: string | null;
  readonly effort?: string | null;
  readonly ultracode?: boolean;
}

export const COMPETING_CREDENTIALS = [
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_AUTH_TOKEN",
  "CLAUDE_CODE_OAUTH_TOKEN",
] as const;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const EFFORT_PATTERN = /^[a-z]{1,16}$/;
const EFFORT = EFFORT_PATTERN;
const QUIET = "apex-q-";
const COMMANDS_QUIET = "apex-c-";
const ASKED_QUIET = "apex-a-";
const CUT_ANSWER = /"request_id"\s*:\s*"apex-[acq]-/;

export function readRule(cwd: string): string | null {
  const known = cwd === "~" || cwd.startsWith("/") || cwd.startsWith("~/");
  if (!known || /[\\()\p{Cc}]|\/\.{1,2}(?:\/|$)/u.test(cwd)) {
    return null;
  }
  const folder = cwd
    .replaceAll(/\/{2,}/g, "/")
    .replace(/\/$/, "")
    .replaceAll(/[[\]*?]/g, "\\$&");
  return `Read(${folder.startsWith("~") ? "" : "/"}${folder}/.tmp/apex-hub/**)`;
}

function startSettings(cwd: string, rules: readonly string[] = []): string {
  const allow = [readRule(cwd), ...rules].filter((rule) => rule !== null);
  return JSON.stringify({
    showThinkingSummaries: true,
    ...(allow.length === 0 ? {} : { permissions: { allow } }),
  });
}

export interface ClaudeSettings {
  readonly models?: readonly ModelChoice[];
  readonly model?: string;
  readonly effort?: string;
  readonly ultracode?: boolean;
  readonly ultracodeAvailable?: boolean;
  readonly context?: ContextUsage;
}

function objectOf(value: unknown): object | null {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value : null;
}

const MODEL_LIMIT = 100;

function modelsOf(raw: unknown): ModelChoice[] | undefined {
  if (!Array.isArray(raw)) {
    return undefined;
  }
  const models: ModelChoice[] = [];
  for (const item of raw.slice(0, MODEL_LIMIT)) {
    const entry = objectOf(item);
    const value: unknown = entry === null ? null : Reflect.get(entry, "value");
    const label: unknown = entry === null ? null : Reflect.get(entry, "displayName");
    if (
      entry === null ||
      typeof value !== "string" ||
      !MODEL_PATTERN.test(value) ||
      typeof label !== "string"
    ) {
      continue;
    }
    const resolved: unknown = Reflect.get(entry, "resolvedModel");
    const levels: unknown = Reflect.get(entry, "supportedEffortLevels");
    models.push({
      value,
      resolved: typeof resolved === "string" && MODEL_PATTERN.test(resolved) ? resolved : null,
      label: label.slice(0, 80),
      efforts:
        Reflect.get(entry, "supportsEffort") === true && Array.isArray(levels)
          ? levels
              .slice(0, 20)
              .filter((level): level is string => typeof level === "string" && EFFORT.test(level))
          : [],
    });
  }
  return models;
}

const MEMORY_FILES = 20;
const MEMORY_PATH_CHARS = 200;

function memoryOf(raw: unknown): NonNullable<ContextUsage["memory"]> {
  return (Array.isArray(raw) ? raw.slice(0, 100) : [])
    .flatMap((item) => {
      const entry = objectOf(item);
      const path: unknown = entry === null ? null : Reflect.get(entry, "path");
      const tokens: unknown = entry === null ? null : Reflect.get(entry, "tokens");
      return typeof path === "string" && typeof tokens === "number"
        ? [{ path: path.length > MEMORY_PATH_CHARS ? `…${path.slice(1 - MEMORY_PATH_CHARS)}` : path, tokens }]
        : [];
    })
    .slice(0, MEMORY_FILES);
}

function contextOf(body: object): ContextUsage | undefined {
  const used: unknown = Reflect.get(body, "totalTokens");
  const max: unknown = Reflect.get(body, "maxTokens");
  if (typeof used !== "number" || typeof max !== "number" || max <= 0) {
    return undefined;
  }
  const raw: unknown = Reflect.get(body, "categories");
  const categories: ContextUsage["categories"] = [];
  for (const item of Array.isArray(raw) ? raw.slice(0, 100) : []) {
    const entry = objectOf(item);
    const id: unknown = entry === null ? null : Reflect.get(entry, "id");
    const name: unknown = entry === null ? null : Reflect.get(entry, "name");
    const tokens: unknown = entry === null ? null : Reflect.get(entry, "tokens");
    const kind: unknown = entry === null ? null : Reflect.get(entry, "kind");
    if (typeof id === "string" && typeof name === "string" && typeof tokens === "number") {
      categories.push({
        id: id.slice(0, 60),
        name: name.slice(0, 80),
        tokens,
        kind: typeof kind === "string" ? kind.slice(0, 20) : "used",
      });
    }
  }
  const percent: unknown = Reflect.get(body, "percentage");
  const model: unknown = Reflect.get(body, "model");
  const memory = memoryOf(Reflect.get(body, "memoryFiles"));
  return {
    used,
    max,
    percent: typeof percent === "number" ? percent : Math.round((used / max) * 100),
    categories: categories.slice(0, 20),
    ...(typeof model === "string" && MODEL_PATTERN.test(model) ? { model } : {}),
    ...(memory.length === 0 ? {} : { memory }),
  };
}

export function commandsOf(json: object | null): SlashCommand[] | null {
  if (json === null) {
    return null;
  }
  if (Reflect.get(json, "type") === "system") {
    return slashCommandsOf(Reflect.get(json, "commands"));
  }
  const response = objectOf(Reflect.get(json, "response"));
  if (response === null || Reflect.get(response, "subtype") !== "success") {
    return null;
  }
  const body = objectOf(Reflect.get(response, "response"));
  return body === null ? null : slashCommandsOf(Reflect.get(body, "commands"));
}

export function settingsOf(json: object | null): ClaudeSettings | null {
  const response = objectOf(json === null ? null : Reflect.get(json, "response"));
  if (response === null || Reflect.get(response, "subtype") !== "success") {
    return null;
  }
  const body = objectOf(Reflect.get(response, "response"));
  if (body === null) {
    return null;
  }
  const models = modelsOf(Reflect.get(body, "models"));
  const applied = objectOf(Reflect.get(body, "applied"));
  const model: unknown = applied === null ? null : Reflect.get(applied, "model");
  const effort: unknown = applied === null ? null : Reflect.get(applied, "effort");
  const ultracode: unknown = applied === null ? null : Reflect.get(applied, "ultracode");
  const available: unknown = applied === null ? null : Reflect.get(applied, "ultracodeAvailable");
  const context = contextOf(body);
  return {
    ...(context === undefined ? {} : { context }),
    ...(models === undefined ? {} : { models }),
    ...(typeof model === "string" && MODEL_PATTERN.test(model) ? { model } : {}),
    ...(typeof effort === "string" && EFFORT.test(effort) ? { effort } : {}),
    ...(typeof ultracode === "boolean" ? { ultracode } : {}),
    ...(typeof available === "boolean" ? { ultracodeAvailable: available } : {}),
  };
}

export interface ClaudeLaunch {
  readonly runId: string;
  readonly claudeSessionId: string;
  readonly resume: boolean;
  readonly cwd: string;
  readonly permissionMode: PermissionMode;
  readonly model?: string;
  readonly effort?: string;
  readonly extraArgs?: readonly string[];
  readonly env?: Readonly<Record<string, string>>;
  readonly tokenFile?: string;
  readonly command?: readonly string[];
  readonly ultracode?: boolean;
  readonly looping?: boolean;
  readonly ideas?: boolean;
  readonly history?: HistorySpec;
  readonly toolbox?: Toolbox;
}

function sessionArgs({ claudeSessionId, resume, history }: ClaudeLaunch): string[] {
  if (resume) {
    return ["--resume", claudeSessionId];
  }
  return [...(history === undefined ? [] : ["--fork-session"]), "--session-id", claudeSessionId];
}

export function claudeArgv(launch: ClaudeLaunch): string[] {
  if (!UUID.test(launch.claudeSessionId)) {
    throw new RunError("invalid", "the claude session id must be a lower-case UUID");
  }
  if (!PERMISSION_MODES.includes(launch.permissionMode)) {
    throw new RunError("invalid", `unknown permission mode ${launch.permissionMode}`);
  }
  if (launch.model !== undefined && !MODEL_PATTERN.test(launch.model)) {
    throw new RunError("invalid", "invalid model name");
  }
  if (launch.effort !== undefined && !EFFORT.test(launch.effort)) {
    throw new RunError("invalid", "invalid effort");
  }
  const argv = [
    ...(launch.command ?? ["claude"]),
    "-p",
    "--input-format",
    "stream-json",
    "--output-format",
    "stream-json",
    "--verbose",
    "--include-partial-messages",
    "--replay-user-messages",
    "--permission-prompt-tool",
    "stdio",
    "--permission-mode",
    launch.permissionMode,
    "--settings",
    startSettings(launch.cwd, launch.toolbox?.rules),
  ];
  if (launch.model !== undefined) {
    argv.push("--model", launch.model);
  }
  if (launch.effort !== undefined) {
    argv.push("--effort", launch.effort);
  }
  argv.push(...sessionArgs(launch), ...(launch.extraArgs ?? []));
  return argv;
}

export interface OutboxEntry {
  readonly uuid: string;
  readonly line: string;
  readonly hidden?: boolean;
  readonly withFiles?: boolean;
}

export interface PartialText {
  readonly message: string;
  readonly index: number;
  readonly text: string;
}

export interface RecordedLine {
  readonly line: RunLine;
  readonly classified: ClassifiedLine;
}

export interface ClaudeRunStore {
  offsets(): RunOffsets;
  record(lines: readonly RecordedLine[]): void;
  passed?(line: RunLine): void;
  partial?(delta: PartialText): void;
  enqueue(entry: OutboxEntry): boolean;
  sent(uuid: string): void;
  acknowledge(uuids: readonly string[]): void;
  pending(): readonly OutboxEntry[];
  finished?(entry: OutboxEntry): Promise<string | null>;
  postpone?(uuids: readonly string[]): void;
  halted?(): boolean;
  modeAsked?(): { readonly mode: PermissionMode; readonly requestId: string } | null;
}

export function userLine(
  text: string,
  uuid: string,
  claudeSessionId: string,
  files: readonly SentFile[] = [],
): string {
  if (!UUID.test(uuid)) {
    throw new RunError("invalid", "a message id must be a lower-case UUID");
  }
  return JSON.stringify({
    type: "user",
    message: { role: "user", content: [{ type: "text", text }] },
    parent_tool_use_id: null,
    session_id: claudeSessionId,
    uuid,
    ...(files.length === 0 ? {} : { files }),
  });
}

const replyLine = (requestId: string, response: object | null): string =>
  JSON.stringify({
    type: "control_response",
    response: { subtype: "success", request_id: requestId, response },
  });

export interface RunHostPort
  extends Pick<RunHost, "start" | "attach" | "writer" | "stop" | "inspect" | "forget" | "clear"> {
  reach?(): Promise<void>;
}

export interface ClaudeRunEvents {
  readonly onLine?: (line: RunLine, classified: ClassifiedLine) => void;
  readonly onAttachEnd?: (end: AttachEnd) => void;
  readonly onWriterEnd?: () => void;
  readonly onFault?: (error: unknown) => void;
  readonly onLimited?: (limit: LimitHit) => void;
  readonly onRateInfo?: (info: object) => void;
  readonly onTurnEnd?: (ok: boolean) => void;
  readonly onSignedOut?: (text: string) => void;
  readonly onUnread?: (uuid: string) => void;
  readonly onAnswered?: () => void;
  readonly onSettings?: (settings: ClaudeSettings) => void;
  readonly onCommands?: (commands: readonly SlashCommand[]) => void;
}

export function turnEndLimit(classified: ClassifiedLine, seen: LimitHit | null): LimitHit | null {
  const reason = classified.json?.terminal_reason;
  const aborted = typeof reason === "string" && reason.startsWith("aborted");
  return classified.isResult && classified.isError && !aborted ? seen : null;
}

export function mergeLimits(a: LimitHit | null, b: LimitHit | null): LimitHit | null {
  if (a === null || b === null) {
    return a ?? b;
  }
  return {
    window: a.window ?? b.window,
    resetsAt:
      a.resetsAt === null ? b.resetsAt : b.resetsAt === null ? a.resetsAt : Math.max(a.resetsAt, b.resetsAt),
  };
}

export type PermissionAnswer =
  | {
      readonly allow: true;
      readonly updatedInput: unknown;
      readonly answers?: QuestionAnswers;
      readonly updates?: readonly PermissionUpdate[];
      readonly mode?: PlanMode;
      readonly elicited?: object;
    }
  | {
      readonly allow: false;
      readonly message: string;
      readonly typed?: string;
      readonly elicited?: object;
    };

function spokenText(json: ClassifiedLine["json"]): string {
  const result = json?.result;
  if (typeof result === "string" && result !== "") {
    return result;
  }
  const message = json?.message;
  const content = typeof message === "object" && message !== null ? Reflect.get(message, "content") : null;
  const first: unknown = Array.isArray(content) ? content[0] : null;
  const text = typeof first === "object" && first !== null ? Reflect.get(first, "text") : null;
  return typeof text === "string" ? text : "";
}

function replyOf(json: ClassifiedLine["json"]): object | null {
  const response = objectOf(json?.response);
  return response === null || Reflect.get(response, "subtype") !== "success"
    ? null
    : (objectOf(Reflect.get(response, "response")) ?? {});
}

export type QuietReply =
  | { readonly kind: "answer"; readonly body: object }
  | { readonly kind: "refused"; readonly text: string; readonly unknown: boolean }
  | { readonly kind: "silent" };

const SILENT: QuietReply = { kind: "silent" };

function quietReplyOf(json: ClassifiedLine["json"]): QuietReply {
  const response = objectOf(json?.response);
  if (response === null) {
    return SILENT;
  }
  if (Reflect.get(response, "subtype") === "success") {
    return { kind: "answer", body: objectOf(Reflect.get(response, "response")) ?? {} };
  }
  const text: unknown = Reflect.get(response, "error");
  return {
    kind: "refused",
    text: typeof text === "string" ? text : "",
    unknown: Reflect.get(response, "error_code") === "unsupported_request",
  };
}

const STOP_ALL = { subtype: "interrupt", cancel_queued: true };
const SAVE_FILES = { CLAUDE_CODE_ENABLE_SDK_FILE_CHECKPOINTING: "1" };
const UNREAD_STATES: ReadonlySet<string> = new Set(["cancelled", "discarded"]);
const WAITS = { catchUpMs: 30_000, writeMs: 60_000, replyMs: 5000 };
const RESULT_WAIT_MS = 5000;
const END_WAIT_MS = 5000;
const LOST_END_WAIT_MS = 1500;
const STEPS_AT_ONCE = 16;
const TELLS_AT_ONCE = 32;
const MOST_IN_LINE = 1000;
const CALLS_AT_ONCE = 50;
const REFUSED_STARTS: ReadonlySet<string> = new Set(["invalid", "missing_tools", "setup_failed"]);

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function settlesWithin(done: Promise<unknown>, waitMs: number): Promise<boolean> {
  const { promise: late, resolve } = Promise.withResolvers<false>();
  const timer = setTimeout(() => resolve(false), waitMs);
  try {
    return await Promise.race([done.then(() => true), late]);
  } finally {
    clearTimeout(timer);
  }
}

export class ClaudeRun {
  private attachment: Attachment | null = null;
  private writer: RunWriter | null = null;
  private writerOver = false;
  private refusedLink = false;
  private turnOpen = false;
  private refused = false;
  private refusal: string | null = null;
  private asking = false;
  private askAgain = false;
  private readonly resultWaiters = new Set<() => void>();
  private ended: AttachEnd | null = null;
  private generation = 0;
  private turnLimit: LimitHit | null = null;
  private message: string | null = null;
  private readonly written = new Set<string>();
  private readonly awaiting = new Set<string>();
  private flushing: Promise<unknown> = Promise.resolve();
  private ultracode: boolean;
  private deferred: RunOptions | null = null;
  private launched = false;
  private readonly unsure = new Set<string>();
  private readonly replies = new Map<string, (answer: object | null) => void>();
  private readonly questions = new Map<string, (reply: QuietReply) => void>();
  private readonly inLine = new Set<string>();
  private readonly unread = new Set<string>();
  private paused = false;
  private tells = 0;
  private calls = 0;
  private readonly owed = new Map<string, string>();
  private readonly served = new Set<string>();

  constructor(
    private readonly host: RunHostPort,
    readonly launch: ClaudeLaunch,
    private readonly store: ClaudeRunStore,
    private readonly events: ClaudeRunEvents = {},
    private readonly waits: Readonly<typeof WAITS> = WAITS,
  ) {
    this.ultracode = launch.ultracode === true;
  }

  get busy(): boolean {
    return this.turnOpen || this.awaiting.size > 0;
  }

  get signedOut(): boolean {
    return this.refused;
  }

  get writing(): boolean {
    return this.awaiting.size > 0;
  }

  get maybeWritten(): ReadonlySet<string> {
    return this.unsure;
  }

  doubt(uuids: readonly string[]): void {
    for (const uuid of uuids) {
      this.unsure.add(uuid);
    }
  }

  get attached(): boolean {
    return this.attachment !== null && this.ended === null;
  }

  get unwritable(): boolean {
    return this.attached && this.refusedLink && (this.writer === null || this.writerOver);
  }

  standInLine(uuids: readonly string[]): void {
    for (const uuid of uuids) {
      this.inLine.add(uuid);
    }
  }

  takeUnread(over = false): string[] {
    const uuids = [...this.unread, ...(over ? this.inLine : [])];
    this.unread.clear();
    if (over) {
      this.inLine.clear();
    }
    return uuids;
  }

  get mayRun(): boolean {
    return this.launched;
  }

  async start(): Promise<RunInfo> {
    const launch = this.launch;
    const argv = claudeArgv(launch);
    await this.host.reach?.();
    this.launched = true;
    try {
      await this.host.start({
        runId: launch.runId,
        argv,
        cwd: launch.cwd,
        unsetEnv: [...COMPETING_CREDENTIALS],
        env: { ...SAVE_FILES, ...launch.env },
        ...(launch.tokenFile === undefined
          ? {}
          : { secretEnv: { CLAUDE_CODE_OAUTH_TOKEN: launch.tokenFile } }),
        ...(launch.history === undefined || launch.resume ? {} : { history: launch.history }),
        ...(launch.looping === true ? { guard: LOOP_GUARD } : {}),
      });
    } catch (error) {
      this.launched = !(error instanceof RunError && REFUSED_STARTS.has(error.code));
      throw error;
    }
    return this.connect();
  }

  async connect(): Promise<RunInfo> {
    try {
      const info = await this.link();
      this.refusedLink = false;
      return info;
    } catch (error) {
      this.refusedLink = true;
      throw error;
    }
  }

  private async link(): Promise<RunInfo> {
    const runId = this.launch.runId;
    await this.host.reach?.();
    const info = await this.host.inspect(runId);
    if (info.state === "missing") {
      throw new RunError("run_missing", `run ${runId} does not exist`);
    }
    await this.close();
    this.ended = null;
    this.generation += 1;
    const generation = this.generation;
    const attachment = await this.host.attach(runId, this.store.offsets(), (lines) => {
      if (generation === this.generation) {
        this.onLines(lines);
      }
    });
    this.attachment = attachment;
    void attachment.done.then((end) => this.endReading(attachment, end));
    let seen = attachment.received();
    let movedAt = Date.now();
    while (seen < info.outSize && this.ended === null) {
      if (Date.now() - movedAt > this.waits.catchUpMs) {
        throw new RunError("failed", `run ${runId} did not catch up in time`);
      }
      await delay(20);
      const received = attachment.received();
      if (received !== seen) {
        seen = received;
        movedAt = Date.now();
      }
    }
    if (info.state === "exited") {
      void this.endWithin(attachment, info.outSize);
    }
    if (info.state === "lost" && !(await settlesWithin(attachment.done, LOST_END_WAIT_MS))) {
      throw new RunError("not_writable", `run ${runId} can be read but not written to`);
    }
    if (info.state === "running" || info.state === "starting") {
      const writer = await this.host.writer(runId);
      this.writer = writer;
      this.writerOver = false;
      void writer.done.then(() => {
        if (this.writer === writer) {
          this.writerOver = true;
          this.events.onWriterEnd?.();
        }
      });
      this.written.clear();
      void this.payOwed();
      if (this.ultracode) {
        await this.control({ subtype: "apply_flag_settings", settings: { ultracode: true } }).catch(
          () => undefined,
        );
      }
      const asked = this.store.modeAsked?.() ?? null;
      const deferred = asked === null ? this.deferred : { ...this.deferred, permissionMode: asked.mode };
      this.deferred = null;
      if (deferred !== null) {
        await this.configure(deferred, asked?.requestId).catch(() => undefined);
      }
      await this.askCommands().catch(() => undefined);
      await this.flush(true);
      await this.ask(["list_models", "get_settings"]).catch(() => undefined);
    }
    return info;
  }

  private endReading(attachment: Attachment, end: AttachEnd): void {
    if (this.attachment === attachment && this.ended === null) {
      this.leaveQuestions();
      this.ended = end;
      this.events.onAttachEnd?.(end);
    }
  }

  private async endWithin(attachment: Attachment, outSize: number): Promise<void> {
    if ((await settlesWithin(attachment.done, END_WAIT_MS)) || attachment.received() < outSize) {
      return;
    }
    this.endReading(attachment, { kind: "ended", offsets: attachment.offsets() });
    await attachment.detach().catch(() => undefined);
  }

  private guarded(work: () => void): void {
    try {
      work();
    } catch (error) {
      this.events.onFault?.(error);
    }
  }

  private mayTell(): boolean {
    this.tells += 1;
    return this.tells <= TELLS_AT_ONCE;
  }

  private onLines(lines: readonly RunLine[]): void {
    this.tells = 0;
    let batch: RecordedLine[] = [];
    let quiet: RunLine | null = null;
    let steps = 0;
    let told = 0;
    const stepAfter = (): void => {
      if (batch.length > 0 && ++steps <= STEPS_AT_ONCE) {
        settle();
      }
    };
    const settle = (): void => {
      const ready = batch;
      batch = [];
      if (ready.length > 0) {
        this.store.record(ready);
      }
      for (const { line, classified } of ready) {
        this.guarded(() => this.onRecorded(line, classified));
      }
    };
    for (const line of lines) {
      const classified = line.stream === "out" ? classifyLine(line.text) : classifyLine("");
      if (classified.json === null && CUT_ANSWER.test(line.text)) {
        quiet = line;
        continue;
      }
      if (classified.kind === "stream_event") {
        stepAfter();
        this.guarded(() => this.onPartial(classified));
      } else if (this.launch.toolbox?.takes(classified) === true) {
        quiet = line;
        void this.serve(this.launch.toolbox, classified);
      } else if (this.served.delete(classified.controlResponseFor ?? "")) {
        quiet = line;
      } else if (this.isQuiet(classified)) {
        quiet = line;
        if (++told <= STEPS_AT_ONCE) {
          this.guarded(() => this.onQuiet(classified));
        }
      } else {
        quiet = null;
        batch.push({ line, classified });
        if (classified.isResult) {
          stepAfter();
        }
      }
    }
    settle();
    if (quiet !== null && !this.turnOpen) {
      this.store.passed?.(quiet);
    }
  }

  private async serve(toolbox: Toolbox, classified: ClassifiedLine): Promise<void> {
    const requestId = classified.controlRequest?.requestId;
    if (requestId === undefined || this.calls + this.owed.size >= CALLS_AT_ONCE) {
      return;
    }
    this.calls += 1;
    try {
      this.owed.set(requestId, replyLine(requestId, await toolbox.answer(classified)));
      if (this.served.size < MOST_IN_LINE) {
        this.served.add(requestId);
      }
      await this.payOwed();
    } catch (error) {
      this.events.onFault?.(error);
    } finally {
      this.calls -= 1;
    }
  }

  private async payOwed(): Promise<void> {
    for (const [requestId, line] of [...this.owed]) {
      const writer = this.writer;
      if (writer === null) {
        return;
      }
      this.owed.delete(requestId);
      try {
        await writer.send(line);
      } catch {
        this.owed.set(requestId, line);
        return;
      }
    }
  }

  private isQuiet(classified: ClassifiedLine): boolean {
    return (
      classified.controlResponseFor?.startsWith(QUIET) === true ||
      classified.controlResponseFor?.startsWith(COMMANDS_QUIET) === true ||
      classified.controlResponseFor?.startsWith(ASKED_QUIET) === true ||
      (classified.kind === "system" && classified.subtype === "commands_changed") ||
      isEcho(classified.json)
    );
  }

  private onQuiet(classified: ClassifiedLine): void {
    if (classified.kind === "user") {
      return;
    }
    if (classified.controlResponseFor?.startsWith(ASKED_QUIET) === true) {
      this.questions.get(classified.controlResponseFor)?.(quietReplyOf(classified.json));
      return;
    }
    if (
      classified.controlResponseFor?.startsWith(COMMANDS_QUIET) === true ||
      classified.subtype === "commands_changed"
    ) {
      const commands = commandsOf(classified.json);
      if (commands !== null) {
        this.events.onCommands?.(commands);
      }
      return;
    }
    const settings = settingsOf(classified.json);
    if (settings !== null) {
      this.events.onSettings?.(settings);
    }
  }

  private askAfterTurn(subtypes: readonly string[]): void {
    if (this.asking) {
      this.askAgain = true;
      return;
    }
    this.asking = true;
    void this.ask(subtypes)
      .catch(() => undefined)
      .then(() => {
        this.asking = false;
        if (this.askAgain && this.writer !== null) {
          this.askAgain = false;
          this.askAfterTurn(["get_context_usage", "get_settings"]);
        }
      });
  }

  private moveInLine({ uuid, state }: { readonly uuid: string; readonly state: string }): void {
    if (state === "queued") {
      if (this.inLine.size < MOST_IN_LINE) {
        this.inLine.add(uuid);
      }
    } else if (this.inLine.delete(uuid) && UNREAD_STATES.has(state) && this.unread.size < MOST_IN_LINE) {
      this.unread.add(uuid);
      this.events.onUnread?.(uuid);
    }
  }

  private onRecorded(line: RunLine, classified: ClassifiedLine): void {
    if (classified.lifecycle !== null) {
      this.moveInLine(classified.lifecycle);
    }
    if (classified.kind === "system" && classified.subtype === "api_retry") {
      this.paused = true;
    }
    if (classified.controlResponseFor !== null) {
      this.replies.get(classified.controlResponseFor)?.(replyOf(classified.json));
    }
    if (classified.acks.length > 0) {
      this.store.acknowledge(classified.acks);
      for (const uuid of classified.acks) {
        this.awaiting.delete(uuid);
      }
    }
    if (classified.lifecycle?.state === "started") {
      this.turnLimit = null;
    }
    if (
      classified.lifecycle?.state === "started" ||
      (classified.kind === "system" && classified.subtype === "init")
    ) {
      this.turnOpen = true;
    }
    if (classified.kind === "rate_limit_event") {
      const info = classified.json?.rate_limit_info;
      if (typeof info === "object" && info !== null && !Array.isArray(info) && this.mayTell()) {
        this.events.onRateInfo?.(info);
      }
    }
    this.turnLimit = mergeLimits(this.turnLimit, classified.limit);
    if (classified.signedOut) {
      this.refused = true;
      this.refusal ??= spokenText(classified.json);
    } else if (classified.isResult && !classified.isError && classified.json?.num_turns !== 0) {
      this.refused = false;
    }
    if (classified.isResult) {
      const limit = turnEndLimit(classified, this.turnLimit);
      this.turnLimit = null;
      this.turnOpen = false;
      for (const waiter of this.resultWaiters) {
        waiter();
      }
      this.resultWaiters.clear();
      this.events.onLine?.(line, classified);
      const refusal = this.refusal;
      this.refusal = null;
      if (!this.mayTell()) {
        return;
      }
      if (refusal !== null) {
        this.events.onSignedOut?.(refusal);
      }
      if (this.writer !== null) {
        this.askAfterTurn(
          typeof classified.json?.local_command === "string"
            ? ["get_context_usage", "get_settings"]
            : ["get_context_usage"],
        );
      }
      if (limit !== null) {
        this.events.onLimited?.(limit);
      } else {
        this.events.onTurnEnd?.(!classified.isError && refusal === null);
      }
      return;
    }
    this.events.onLine?.(line, classified);
  }

  private onPartial(classified: ClassifiedLine): void {
    const json = classified.json;
    if (json === null || (json.parent_tool_use_id !== null && json.parent_tool_use_id !== undefined)) {
      return;
    }
    const event = json.event;
    if (typeof event !== "object" || event === null || Array.isArray(event)) {
      return;
    }
    const type = Reflect.get(event, "type");
    if (type === "message_start") {
      const message = Reflect.get(event, "message");
      const id = typeof message === "object" && message !== null ? Reflect.get(message, "id") : null;
      this.message = idText(id);
      if (this.paused) {
        this.paused = false;
        if (this.mayTell()) {
          this.events.onAnswered?.();
        }
      }
      return;
    }
    if (type === "message_stop") {
      this.message = null;
      return;
    }
    if (type !== "content_block_delta" || this.message === null) {
      return;
    }
    const index = Reflect.get(event, "index");
    const delta = Reflect.get(event, "delta");
    const text = typeof delta === "object" && delta !== null ? Reflect.get(delta, "text") : null;
    if (
      Number.isSafeInteger(index) &&
      typeof index === "number" &&
      typeof delta === "object" &&
      delta !== null &&
      Reflect.get(delta, "type") === "text_delta" &&
      typeof text === "string" &&
      text !== ""
    ) {
      this.store.partial?.({ message: this.message, index, text });
    }
  }

  private requireWriter(): RunWriter {
    if (this.writer === null) {
      throw new RunError("not_running", `run ${this.launch.runId} has no writer`);
    }
    return this.writer;
  }

  async send(text: string, uuid: string, hidden = false): Promise<void> {
    const line = userLine(text, uuid, this.launch.claudeSessionId);
    this.requireWriter();
    this.store.enqueue({ uuid, line, hidden });
    await this.flush();
  }

  flush(connecting = false): Promise<number> {
    const next = this.flushing.then(
      () => this.flushNow(connecting),
      () => this.flushNow(connecting),
    );
    this.flushing = next.catch(() => undefined);
    return next;
  }

  private async flushNow(connecting: boolean): Promise<number> {
    const writer = this.requireWriter();
    const seen = new Set<string>();
    let queue = [...this.store.pending()];
    let count = 0;
    for (let entry = queue.shift(); entry !== undefined; entry = queue.shift()) {
      if (this.written.has(entry.uuid) || seen.has(entry.uuid)) {
        continue;
      }
      if (this.store.halted?.() === true) {
        if (connecting) {
          break;
        }
        throw new RunError("not_running", `run ${this.launch.runId} is being stopped`);
      }
      if (entry.withFiles === true && connecting) {
        const later = [entry, ...queue].filter(({ uuid }) => !this.written.has(uuid));
        this.store.postpone?.(later.map(({ uuid }) => uuid));
        break;
      }
      seen.add(entry.uuid);
      this.written.add(entry.uuid);
      this.awaiting.add(entry.uuid);
      let sent = false;
      try {
        const line = entry.withFiles === true ? ((await this.store.finished?.(entry)) ?? null) : entry.line;
        if (line !== null) {
          this.unsure.add(entry.uuid);
          await writer.send(line);
          this.unsure.delete(entry.uuid);
          sent = true;
        }
      } finally {
        if (!sent) {
          this.written.delete(entry.uuid);
          this.awaiting.delete(entry.uuid);
        }
      }
      if (sent) {
        this.store.sent(entry.uuid);
        count += 1;
      }
      queue = [...this.store.pending()];
    }
    return count;
  }

  async answer(requestId: string, answer: PermissionAnswer): Promise<void> {
    const response =
      answer.elicited ??
      (answer.allow
        ? {
            behavior: "allow",
            updatedInput: answer.updatedInput,
            ...(answer.updates === undefined ? {} : { updatedPermissions: answer.updates }),
          }
        : { behavior: "deny", message: answer.message });
    await this.requireWriter().send(replyLine(requestId, response));
  }

  async configure(options: RunOptions, modeRequest: string = crypto.randomUUID()): Promise<void> {
    if (options.model !== undefined && options.model !== null && !MODEL_PATTERN.test(options.model)) {
      throw new RunError("invalid", "invalid model name");
    }
    if (options.effort !== undefined && options.effort !== null && !EFFORT.test(options.effort)) {
      throw new RunError("invalid", "invalid effort");
    }
    const writer = this.writer;
    if (writer === null) {
      this.later(options);
      return;
    }
    if (options.permissionMode !== undefined) {
      await this.control({ subtype: "set_permission_mode", mode: options.permissionMode }, modeRequest);
    }
    const requests: object[] = [];
    if (options.model !== undefined) {
      requests.push(
        options.model === null ? { subtype: "set_model" } : { subtype: "set_model", model: options.model },
      );
    }
    if (options.ultracode !== undefined) {
      this.ultracode = options.ultracode;
    }
    if (options.effort !== undefined || options.ultracode !== undefined) {
      requests.push({
        subtype: "apply_flag_settings",
        settings: {
          ...(options.effort === undefined ? {} : { effortLevel: options.effort }),
          ...(this.ultracode || options.ultracode !== undefined
            ? { ultracode: this.ultracode ? true : null }
            : {}),
        },
      });
    }
    for (const request of requests) {
      await writer.send(
        JSON.stringify({ type: "control_request", request_id: crypto.randomUUID(), request }),
      );
    }
    if (requests.length > 0 || options.permissionMode !== undefined) {
      await this.ask(["get_settings"]);
    }
  }

  later(options: RunOptions): void {
    this.deferred = { ...this.deferred, ...options };
    if (options.ultracode !== undefined) {
      this.ultracode = options.ultracode;
    }
  }

  private async control(request: object, requestId: string = crypto.randomUUID()): Promise<void> {
    await this.requireWriter().send(
      JSON.stringify({ type: "control_request", request_id: requestId, request }),
    );
  }

  private async inquire(request: object): Promise<object | null> {
    const requestId = crypto.randomUUID();
    const { promise, resolve, reject } = Promise.withResolvers<object | null>();
    const late = (): void =>
      reject(new RunError("write_lost", "the request did not reach the machine in time"));
    let timer = setTimeout(late, this.waits.writeMs);
    this.replies.set(requestId, resolve);
    this.control(request, requestId).then(() => {
      clearTimeout(timer);
      if (this.replies.has(requestId)) {
        timer = setTimeout(() => resolve(null), this.waits.replyMs);
      }
    }, reject);
    try {
      return await promise;
    } finally {
      clearTimeout(timer);
      this.replies.delete(requestId);
    }
  }

  private leaveQuestions(): void {
    for (const settle of this.questions.values()) {
      settle(SILENT);
    }
  }

  async question(request: object, waitMs: number = WAITS.replyMs): Promise<QuietReply> {
    const requestId = `${ASKED_QUIET}${crypto.randomUUID()}`;
    const { promise, resolve } = Promise.withResolvers<QuietReply>();
    const timer = setTimeout(() => resolve(SILENT), waitMs);
    this.questions.set(requestId, resolve);
    try {
      return await Promise.race([this.control(request, requestId).then(() => promise), promise]);
    } catch (error) {
      if (error instanceof RunError) {
        return SILENT;
      }
      throw error;
    } finally {
      clearTimeout(timer);
      this.questions.delete(requestId);
    }
  }

  private async askCommands(): Promise<void> {
    await this.requireWriter().send(
      JSON.stringify({
        type: "control_request",
        request_id: `${COMMANDS_QUIET}${crypto.randomUUID()}`,
        request: {
          subtype: "initialize",
          perTaskStopAffordance: true,
          ...(this.launch.ideas === true ? { promptSuggestions: true } : {}),
          ...this.launch.toolbox?.greeting,
        },
      }),
    );
  }

  private async ask(subtypes: readonly string[]): Promise<void> {
    const writer = this.requireWriter();
    for (const subtype of subtypes) {
      await writer.send(
        JSON.stringify({
          type: "control_request",
          request_id: `${QUIET}${crypto.randomUUID()}`,
          request: { subtype },
        }),
      );
    }
  }

  async stopTask(taskId: string): Promise<void> {
    await this.control({ subtype: "stop_task", task_id: taskId });
  }

  async interrupt(): Promise<void> {
    this.unread.clear();
    await this.inquire(STOP_ALL);
  }

  async sendNow(uuid: string): Promise<boolean> {
    return (await this.inquire({ subtype: "interrupt", send_now: true, message_uuid: uuid })) !== null;
  }

  async withdraw(uuid: string): Promise<boolean | null> {
    const answer = await this.inquire({ subtype: "cancel_async_message", message_uuid: uuid });
    const cancelled: unknown = answer === null ? null : Reflect.get(answer, "cancelled");
    if (cancelled === true) {
      this.inLine.delete(uuid);
      this.unread.delete(uuid);
    }
    return typeof cancelled === "boolean" ? cancelled : null;
  }

  private waitForResult(ms: number): Promise<boolean> {
    if (!this.turnOpen) {
      return Promise.resolve(true);
    }
    return new Promise((resolve) => {
      const done = (): void => {
        clearTimeout(timer);
        resolve(true);
      };
      const timer = setTimeout(() => {
        this.resultWaiters.delete(done);
        resolve(false);
      }, ms);
      this.resultWaiters.add(done);
    });
  }

  async stop(reason: "stopped" | "idle" = "stopped", graceMs = 5000): Promise<RunInfo> {
    this.unread.clear();
    if (this.writer !== null && this.turnOpen && this.attached) {
      try {
        await this.control(STOP_ALL);
        await this.waitForResult(RESULT_WAIT_MS);
      } catch {}
    }
    const writer = this.writer;
    this.writer = null;
    await writer?.close().catch(() => undefined);
    const info = await this.host.stop(this.launch.runId, reason, graceMs);
    const attachment = this.attachment;
    if (attachment !== null) {
      await (info.state === "exited"
        ? this.endWithin(attachment, info.outSize)
        : settlesWithin(attachment.done, END_WAIT_MS));
    }
    return info;
  }

  async close(): Promise<void> {
    this.leaveQuestions();
    const attachment = this.attachment;
    this.attachment = null;
    this.generation += 1;
    await this.writer?.close().catch(() => undefined);
    this.writer = null;
    if (attachment !== null) {
      await attachment.detach().catch(() => undefined);
    }
  }
}
