import { FAKE_FORM, FAKE_LONG_FORM, FAKE_PAGE, FAKE_PLAN, FAKE_PLAN_FILE, FAKE_QUESTIONS } from "./asks";
import { changeOf, FakeCheckpoints } from "./checkpoints";
import { type FakeEdit, fakeEdit } from "./edits";
import { FakeMcp } from "./mcp";
import { fakeFileSuggestions } from "./mentions";
import { fakeTaskOutput } from "./task-output";

export { FAKE_MCP_SECRET } from "./mcp";

export interface FakeOptions {
  readonly sessionId: string;
  readonly model: string;
  readonly permissionMode: string;
  readonly history: readonly string[];
  readonly now: () => number;
  readonly newId: () => string;
  readonly tickMs: number;
  readonly partial?: boolean;
  readonly replay?: boolean;
  readonly rateInfo?: object;
  readonly refusal?: string;
  readonly models?: readonly Json[];
}

export interface FakeIo {
  emit(line: object): void;
  remember(text: string): void;
  fail(message: string): void;
}

type Json = Record<string, unknown>;

interface Pending {
  readonly uuid: string | null;
  readonly text: string;
  readonly received?: string;
  readonly content?: unknown;
  readonly peer?: Json;
}

interface FakeTask {
  readonly taskId: string;
  runId: string;
  readonly type: "local_agent" | "local_bash";
  readonly description: string;
  readonly toolUseId: string;
  readonly startedAt: number;
  readonly parent: FakeTask | null;
  waiting: boolean;
  timer: ReturnType<typeof setTimeout> | null;
}

const isObject = (value: unknown): value is Json => typeof value === "object" && value !== null;

const OWN_CARD: Json = { requires_user_interaction: true };

interface FakeShell {
  readonly description: string;
  readonly startedAt: number;
  endedAt: number | null;
}

const SAVED_FILES = "Attached files, saved on this machine by apex-hub.";

const isFileList = (part: Json): boolean =>
  typeof part.text === "string" && part.text.startsWith(SAVED_FILES);

function sizeOf(source: Json): string {
  const data = typeof source.data === "string" ? source.data : "";
  const bytes = source.type === "base64" ? Buffer.byteLength(data, "base64") : Buffer.byteLength(data);
  return bytes < 1024 ? `${bytes} B` : `${Math.round(bytes / 1024)} KB`;
}

function describePart(part: Json): string {
  if (typeof part.text === "string") {
    const [first = "", ...rest] = part.text.split("\n");
    return [`- **text** ${first}`, ...rest.map((line) => `  ${line}`)].join("\n");
  }
  const source = isObject(part.source) ? part.source : {};
  const title = typeof part.title === "string" ? ` ${part.title}` : "";
  return `- **${String(part.type)}**${title} (${String(source.media_type)}, ${sizeOf(source)})`;
}

function readContent(content: unknown): Omit<Pending, "uuid"> {
  if (typeof content === "string") {
    return { text: content };
  }
  const parts = Array.isArray(content) ? content.filter(isObject) : [];
  const last = parts.at(-1);
  const text = last === undefined || typeof last.text !== "string" || isFileList(last) ? "" : last.text;
  return parts.length === (text === "" ? 0 : 1)
    ? { text }
    : {
        text,
        received: ["Claude got these parts, in this order:", "", ...parts.map(describePart)].join("\n"),
      };
}

const FAKE_SOCKET = "uds:/run/user/1000/cc-socks/4242.sock";
const HELD_TICKS = 100;

const peerOrigin = (from: string, body: string, more: Json = {}): Json => ({
  kind: "peer",
  from: FAKE_SOCKET,
  name: from,
  fromMode: "prompting",
  body,
  ...more,
});

const FILLER = [
  "The **change** keeps the reader's place and moves the `scrollTop` only when the list grows above it.",
  "- one item with `code`\n- another item with a [link](https://example.com)\n- a third, longer item that wraps",
  "A plain paragraph that explains the result in a few short sentences. It mentions a file path such as `src/main.ts:42`.",
];

const TABLE_AND_CODE = [
  "| file | lines | state |\n| --- | ---: | --- |\n| src/main.ts | 120 | changed |\n| src/view.tsx | 48 | new |",
  "```ts\nexport function total(items: readonly number[]): number {\n  return items.reduce((sum, item) => sum + item, 0);\n}\n```",
];

function mixText(head: string, bytes: number, rich: boolean): string {
  let text = rich ? `${head}\n\n${TABLE_AND_CODE.join("\n\n")}` : head;
  for (let index = 0; text.length < bytes; index++) {
    text += `\n\n${FILLER[index % FILLER.length]}`;
  }
  return text;
}

function outputText(bytes: number): string {
  const line = "drwxr-xr-x  2 dev dev 4096 Dec 13 21:43 some-directory-name-with-a-long-tail\n";
  return line.repeat(Math.ceil(bytes / line.length)).slice(0, bytes);
}

function streamText(head: string, bytes: number): string {
  let text = head;
  for (let index = 0; text.length < bytes; index++) {
    text += `\n\n${FILLER[index % FILLER.length]}`;
  }
  return text;
}

export const FAKE_VERSION = "fake-2.1.337";
export const FAKE_DEFAULT_MODEL = "claude-sonnet-5-5";
export const FAKE_DEFAULT_EFFORT = "medium";
export const FAKE_SETTINGS_SECRET = "fake-settings-secret-value";

export function fakeUsageInfo(now: number): Record<string, unknown> {
  const seconds = Math.floor(now / 1000);
  const fiveReset = seconds + 3 * 3600;
  const weekReset = seconds + 5 * 86_400;
  return {
    status: "allowed",
    resetsAt: fiveReset,
    rateLimitType: "five_hour",
    overageStatus: "rejected",
    isUsingOverage: false,
    unifiedWindows: {
      five_hour: { utilization: 0.12, resetsAt: fiveReset, status: "allowed" },
      seven_day: { utilization: 0.04, resetsAt: weekReset, status: "allowed" },
    },
  };
}

const FAKE_EFFORTS = ["low", "medium", "high", "xhigh", "max"];

export const FAKE_COMMANDS = [
  {
    name: "compact",
    description: "Free up context by summarizing the conversation so far",
    argumentHint: "<optional custom summarization instructions>",
    builtin: true,
  },
  { name: "context", description: "Show current context usage", argumentHint: "", builtin: true },
  {
    name: "usage",
    description: "Show session cost, plan usage, and what's contributing to your limits",
    argumentHint: "",
    aliases: ["cost", "stats"],
    builtin: true,
  },
  {
    name: "clear",
    description: "Start a new session with empty context",
    argumentHint: "[name]",
    aliases: ["reset", "new"],
    builtin: true,
  },
  { name: "model", description: "Set the AI model for Claude Code", argumentHint: "<model>", builtin: true },
  {
    name: "deploy",
    description: "Deploy the app to an environment (project)",
    argumentHint: "[env]",
    source: "project",
  },
] as const;

export const FAKE_MODELS: readonly Json[] = [
  {
    value: "default",
    resolvedModel: FAKE_DEFAULT_MODEL,
    displayName: "Default (recommended)",
    description: "Use the default model (currently Sonnet 5.5)",
    supportsEffort: true,
    supportedEffortLevels: FAKE_EFFORTS,
  },
  {
    value: "opus",
    resolvedModel: "claude-opus-5-5",
    displayName: "Opus",
    description: "Opus 5.5 · For complex work and everyday tasks",
    supportsEffort: true,
    supportedEffortLevels: FAKE_EFFORTS,
  },
  {
    value: "sonnet",
    resolvedModel: "claude-sonnet-5-5",
    displayName: "Sonnet",
    description: "Sonnet 5.5 · Most efficient for simpler tasks",
    supportsEffort: true,
    supportedEffortLevels: FAKE_EFFORTS,
  },
  {
    value: "haiku",
    resolvedModel: "claude-haiku-5-5",
    displayName: "Haiku",
    description: "Haiku 5.5 · Fastest for quick answers",
    supportsEffort: true,
    supportedEffortLevels: FAKE_EFFORTS,
  },
];

const OPTION_COMMANDS: ReadonlySet<string | undefined> = new Set(["/model", "/effort", "/rename"]);

function resolveModel(model: string): string {
  const known = FAKE_MODELS.find((entry) => entry.value === model)?.resolvedModel;
  return typeof known === "string" ? known : model;
}

export const FAKE_HELP = [
  "**Fake Claude.** Nothing runs on a real machine here. Try:",
  "",
  "- `say <markdown>` replies with your text",
  "- `run <command>` shows a tool row that runs for a moment",
  "- `slow 20` shows the thinking line for a few seconds",
  "- `wait 20` works for a few seconds without a sign",
  "- `tool <command>` asks for permission",
  "- `ask` asks two questions, one of them with several choices",
  "- `plan` shows a plan and waits for approval",
  "- `form` shows the form of an MCP server, `page` asks to open one of its pages",
  "- `edit 5`, `newfile 30`, `rewrite` and `badedit` change files; `askedit 5` or `asknewfile` ask first",
  "- `idea run the tests` ends with a suggestion for the next message",
  "- `mcp` sets up three MCP servers, two of them with a problem",
  "- `limit` answers with a usage limit",
  "- `logout` acts like a machine where Claude is not signed in",
  "- `loop <prompt>` schedules a repeating job",
  "- `agent 3` runs a sub-agent with three steps",
  "- `bg 20` starts a background agent that reports later",
  "- `bgrun 20` starts a background command",
  "- `bgask` starts a background agent that asks to run a command",
  "- `bgwait 20` starts a background agent that leaves its own command running",
  "- `monitor 3` watches a command that prints three lines",
  "- `think` shows a thought before the answer",
  "- `long 20` runs a command that can be moved to the background, `longagent 20` an agent",
  "- `blocked <why>` and `halted <why>` act like a rule on the machine that stops a message",
  "- `handover` starts an answer that another model takes over",
  "- `/compact` compacts the conversation, `/compact fail` and `nocompact` cannot",
  "- `/rename <name>` gives the session a name",
  "- `peer <text>` brings a message from another session, `peernow <text>` while Claude works",
  "- `held` brings one that waits until the mode changes, `held drop` one that is thrown away",
  "- `send <session> <text>` writes to another session, `sendfail <session> <text>` cannot",
  "- `outside` lets the conversation go on outside the hub; open the session again to see it",
  "- a message with files is answered with the parts Claude got",
  "- anything else is echoed back",
].join("\n");

export class FakeClaude {
  private readonly queue: Pending[] = [];
  private readonly completed = new Set<string>();
  private readonly history: string[];
  private busy = false;
  private interruptRequest: string | null = null;
  private interruptCancelled: string[] = [];
  private interruptForNext = false;
  private signedOut = false;
  private permission: { id: string; resolve: (answer: Json) => void } | null = null;
  private resultIndex = 0;
  private model: string;
  private permissionMode: string;
  private modeBeforePlan = "default";
  private effort: string | null = null;
  private ultracode = false;
  private readonly tasks = new Map<string, FakeTask>();
  private readonly asks = new Map<string, { task: FakeTask; resolve: (answer: Json) => void }>();
  private readonly allowed = new Set<string>();
  private readonly foreground = new Map<string, () => void>();
  private ideas = false;
  private idea: string | null = null;
  private mcp: FakeMcp | null = null;
  private readonly checkpoints = new FakeCheckpoints();
  private readonly shells = new Map<string, FakeShell>();
  private held: { readonly id: string; readonly timer: ReturnType<typeof setTimeout> } | null = null;
  honoursUltracode = true;

  constructor(
    private readonly options: FakeOptions,
    private readonly io: FakeIo,
  ) {
    this.history = [...options.history];
    this.model = options.model;
    this.permissionMode = options.permissionMode;
  }

  get settings(): {
    readonly model: string;
    readonly permissionMode: string;
    readonly effort: string | null;
  } {
    return { model: this.model, permissionMode: this.permissionMode, effort: this.effort };
  }

  get ultracodeOn(): boolean {
    return this.ultracode;
  }

  input(raw: string): void {
    let message: unknown;
    try {
      message = JSON.parse(raw);
    } catch {
      this.io.fail(`Error parsing streaming input line (type=unknown, ${raw.length} chars): SyntaxError`);
      return;
    }
    if (!isObject(message)) {
      this.io.fail("Error parsing streaming input line: not an object");
      return;
    }
    if (message.type === "user") {
      this.user(message);
    } else if (message.type === "control_request") {
      this.control(message);
    } else if (message.type === "control_response") {
      this.answer(message);
    }
  }

  private base(): Json {
    return { session_id: this.options.sessionId, uuid: this.options.newId() };
  }

  private lifecycle(uuid: string | null, state: string): void {
    if (uuid !== null) {
      this.io.emit({ type: "command_lifecycle", command_uuid: uuid, state, ...this.base() });
    }
  }

  private user(message: Json): void {
    const uuid = typeof message.uuid === "string" ? message.uuid : null;
    if (uuid !== null && this.completed.has(uuid)) {
      this.lifecycle(uuid, "completed");
      return;
    }
    if (uuid !== null && this.queue.some((item) => item.uuid === uuid)) {
      return;
    }
    const inner = isObject(message.message) ? message.message : {};
    this.queue.push({ uuid, ...readContent(inner.content), content: inner.content });
    this.lifecycle(uuid, "queued");
    if (!this.busy) {
      void this.drain();
    }
  }

  private control(message: Json): void {
    const id = typeof message.request_id === "string" ? message.request_id : "";
    const request = isObject(message.request) ? message.request : {};
    if (request.subtype === "interrupt" && request.send_now === true) {
      const waits = this.queue.some(({ uuid }) => uuid !== null && uuid === request.message_uuid);
      if (!waits || !this.busy) {
        this.respond(id, { still_queued: this.queued(), send_now: "nothing_waiting" });
        return;
      }
      this.interruptRequest = id;
      this.interruptForNext = true;
      this.permission?.resolve({ behavior: "deny", message: "interrupted" });
    } else if (request.subtype === "interrupt") {
      const cancelled = request.cancel_queued === true ? this.dropQueue() : [];
      if (this.busy) {
        this.interruptRequest = id;
        this.interruptCancelled = cancelled;
      } else {
        for (const task of [...this.tasks.values()]) {
          if (task.parent === null) {
            this.endTask(task, "killed");
          }
        }
        this.respond(id, { still_queued: [], cancelled });
      }
      if (this.permission !== null) {
        this.permission.resolve({ behavior: "deny", message: "interrupted" });
      }
    } else if (request.subtype === "cancel_async_message") {
      const at = this.queue.findIndex((item) => item.uuid !== null && item.uuid === request.message_uuid);
      const taken = at === -1 ? undefined : this.queue.splice(at, 1)[0];
      if (taken === undefined) {
        this.respond(id, { cancelled: false });
      } else {
        this.lifecycle(taken.uuid, "cancelled");
        this.respond(id, { cancelled: true, message_uuid: taken.uuid });
      }
    } else if (request.subtype === "set_permission_mode") {
      const mode = typeof request.mode === "string" ? request.mode : this.permissionMode;
      this.respond(id, { mode });
      this.enterMode(mode);
    } else if (request.subtype === "set_model") {
      this.model = typeof request.model === "string" ? request.model : FAKE_DEFAULT_MODEL;
      this.respond(id, {});
    } else if (request.subtype === "apply_flag_settings") {
      const settings = isObject(request.settings) ? request.settings : {};
      if ("effortLevel" in settings) {
        this.effort = typeof settings.effortLevel === "string" ? settings.effortLevel : null;
      }
      if ("ultracode" in settings && this.honoursUltracode) {
        this.ultracode = settings.ultracode === true;
      }
      this.respond(id, {});
    } else if (request.subtype === "background_tasks") {
      const move =
        typeof request.tool_use_id === "string" ? this.foreground.get(request.tool_use_id) : undefined;
      move?.();
      this.respond(id, { backgrounded: move !== undefined });
    } else if (request.subtype === "stop_task") {
      const task = typeof request.task_id === "string" ? this.tasks.get(request.task_id) : undefined;
      if (task !== undefined) {
        this.endTask(task, "killed");
      }
      this.respond(id, {});
    } else if (request.subtype === "get_context_usage") {
      const used = 12_000 + this.history.length * 1500;
      this.respond(id, {
        totalTokens: used,
        maxTokens: 200_000,
        percentage: Math.round((used / 200_000) * 100),
        model: resolveModel(this.model),
        categories: [
          { id: "system_prompt", name: "System prompt", tokens: 3000, kind: "used" },
          { id: "mcp_tools_deferred", name: "MCP tools (deferred)", tokens: 9000, kind: "deferred" },
          { id: "memory_files", name: "Memory files", tokens: 2500, kind: "used" },
          { id: "messages", name: "Messages", tokens: used - 5500, kind: "used" },
          { id: "autocompact_buffer", name: "Autocompact buffer", tokens: 33_000, kind: "buffer" },
          { id: "free_space", name: "Free space", tokens: 167_000 - used, kind: "free" },
        ],
        memoryFiles: [
          { path: "/home/dev/.claude/CLAUDE.md", type: "User", tokens: 1900 },
          { path: "/home/dev/app/CLAUDE.md", type: "Project", tokens: 600 },
        ],
      });
    } else if (request.subtype === "initialize") {
      this.ideas ||= request.promptSuggestions === true;
      this.respond(id, { commands: [...FAKE_COMMANDS], models: [...(this.options.models ?? FAKE_MODELS)] });
    } else if (request.subtype === "list_models") {
      this.respond(id, { models: [...(this.options.models ?? FAKE_MODELS)] });
    } else if (request.subtype === "get_settings") {
      this.respond(id, {
        applied: {
          model: resolveModel(this.model),
          effort: this.effort ?? FAKE_DEFAULT_EFFORT,
          ultracode: this.ultracode,
          ultracodeAvailable: true,
        },
        effective: { env: { FAKE_SECRET: FAKE_SETTINGS_SECRET } },
        sources: [],
      });
    } else if (request.subtype === "file_suggestions") {
      this.respond(id, fakeFileSuggestions(String(request.query ?? "")));
    } else if (request.subtype === "get_task_output") {
      this.output(id, String(request.task_id));
    } else if (request.subtype === "rewind_files") {
      const answer = this.checkpoints.rewind(String(request.user_message_id), request.dry_run === true);
      this.respond(id, { ...answer });
    } else {
      this.other(id, request);
    }
  }

  private output(id: string, taskId: string): void {
    const shell = this.shells.get(taskId);
    if (shell === undefined) {
      this.respondError(id, "get_task_output: no shell or Monitor task with that task_id in this session");
      return;
    }
    const { description, startedAt, endedAt } = shell;
    this.respond(id, fakeTaskOutput(description, startedAt, endedAt ?? this.options.now(), endedAt !== null));
    if (endedAt !== null) {
      this.shells.delete(taskId);
    }
  }

  private other(id: string, request: Json): void {
    const reply =
      this.mcp?.control(request) ?? (request.subtype === "mcp_status" ? { body: { mcpServers: [] } } : null);
    if (reply === null) {
      this.respondError(id, `Unsupported control request subtype: ${String(request.subtype)}`, {
        error_code: "unsupported_request",
      });
    } else if ("error" in reply) {
      this.respondError(id, reply.error);
    } else {
      this.io.emit({
        type: "control_response",
        response: {
          subtype: "success",
          request_id: id,
          ...(reply.body === undefined ? {} : { response: reply.body }),
        },
        ...this.base(),
      });
    }
  }

  private answer(message: Json): void {
    const response = isObject(message.response) ? message.response : {};
    const id = typeof response.request_id === "string" ? response.request_id : "";
    if (this.permission !== null && this.permission.id === id) {
      const resolve = this.permission.resolve;
      this.permission = null;
      resolve(isObject(response.response) ? response.response : {});
    }
    const ask = this.asks.get(id);
    if (ask !== undefined) {
      this.asks.delete(id);
      ask.resolve(isObject(response.response) ? response.response : {});
    }
  }

  private withdrawAsks(task: FakeTask): void {
    for (const [requestId, ask] of [...this.asks]) {
      if (ask.task === task) {
        this.asks.delete(requestId);
        this.io.emit({ type: "control_cancel_request", request_id: requestId });
      }
    }
  }

  private respond(requestId: string, response: Json): void {
    this.io.emit({
      type: "control_response",
      response: { subtype: "success", request_id: requestId, response },
    });
  }

  private assistant(text: string, extra: Json = {}): void {
    this.io.emit({
      type: "assistant",
      message: { role: "assistant", model: this.model, content: [{ type: "text", text }] },
      parent_tool_use_id: null,
      ...this.base(),
      ...extra,
    });
  }

  private async streamed(text: string, chunk = 24, pause = this.options.tickMs): Promise<void> {
    if (this.options.partial !== true) {
      this.assistant(text);
      return;
    }
    const id = `msg_${this.options.newId().replaceAll("-", "")}`;
    const event = (body: Json) =>
      this.io.emit({ type: "stream_event", event: body, parent_tool_use_id: null, ...this.base() });
    event({
      type: "message_start",
      message: { id, type: "message", role: "assistant", model: this.model, content: [] },
    });
    event({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } });
    for (let at = 0; at < text.length; at += chunk) {
      event({
        type: "content_block_delta",
        index: 0,
        delta: { type: "text_delta", text: text.slice(at, at + chunk) },
      });
      if (pause > 0) {
        await new Promise((resolve) => setTimeout(resolve, pause));
      }
    }
    event({ type: "content_block_stop", index: 0 });
    this.io.emit({
      type: "assistant",
      message: { id, role: "assistant", model: this.model, content: [{ type: "text", text }] },
      parent_tool_use_id: null,
      ...this.base(),
    });
    event({ type: "message_delta", delta: { stop_reason: "end_turn" } });
    event({ type: "message_stop" });
  }

  private result(uuid: string | null, fields: Json): void {
    this.resultIndex += 1;
    this.io.emit({
      type: "result",
      subtype: "success",
      is_error: false,
      terminal_reason: "completed",
      num_turns: 1,
      total_cost_usd: 0,
      result_index: this.resultIndex,
      user_message_uuids: uuid === null ? [] : [uuid],
      ...fields,
      ...this.base(),
    });
  }

  private respondError(requestId: string, error: string, more: Json = {}): void {
    this.io.emit({
      type: "control_response",
      response: { subtype: "error", request_id: requestId, error, ...more },
      ...this.base(),
    });
  }

  private system(subtype: string, fields: Json): void {
    this.io.emit({ type: "system", subtype, ...fields, ...this.base() });
  }

  private enterMode(mode: string): void {
    if (mode === this.permissionMode) {
      return;
    }
    if (mode === "plan") {
      this.modeBeforePlan = this.permissionMode;
    }
    this.permissionMode = mode;
    this.system("status", { status: null, permissionMode: mode });
    this.release("released");
  }

  private hold(ticks: number): void {
    this.release("dropped");
    const id = this.options.newId();
    const timer = setTimeout(() => this.release("dropped"), ticks * this.options.tickMs);
    this.held = { id, timer };
    this.system("peer_message_hold", {
      state: "held",
      message_uuid: id,
      from: FAKE_SOCKET,
      from_name: "release notes",
      cause: "mode-mismatch",
      hold_id: id,
      can_deliver: true,
    });
  }

  private release(state: "released" | "dropped"): void {
    if (this.held === null) {
      return;
    }
    const { id, timer } = this.held;
    this.held = null;
    clearTimeout(timer);
    this.system("peer_message_hold", {
      state,
      message_uuid: id,
      from: FAKE_SOCKET,
      from_name: "release notes",
      hold_id: id,
      ...(state === "dropped" ? { outcome: "discarded" } : {}),
    });
    if (state === "released") {
      this.hear("release notes", "Is the build green now?");
    }
  }

  private hear(from: string, body: string): void {
    this.queue.push({ uuid: null, text: `__peer ${body}`, peer: peerOrigin(from, body) });
    if (!this.busy) {
      void this.drain();
    }
  }

  private echo({ uuid, text, content, peer }: Pending): void {
    if (this.options.replay !== true || (uuid === null && peer === undefined)) {
      return;
    }
    const tag = `<cross-session-message from="${FAKE_SOCKET}" from-name="${String(peer?.name)}">`;
    this.io.emit({
      type: "user",
      message: {
        role: "user",
        content:
          peer !== undefined
            ? `Another Claude session sent a message:\n${tag}\n${String(peer.body)}\n</cross-session-message>\n\nThis came from another Claude session.`
            : text.startsWith("/")
              ? `<command-name>${text.split(" ")[0]}</command-name>`
              : content,
      },
      parent_tool_use_id: null,
      isReplay: true,
      ...(peer === undefined ? {} : { isSynthetic: true, origin: peer }),
      ...this.base(),
      ...(uuid === null ? {} : { uuid }),
    });
  }

  private handBack(report: string): void {
    if (this.options.replay === true) {
      const body = `[Subagent hand-back] The report follows:\n  ${report}`;
      this.io.emit({
        type: "user",
        message: { role: "user", content: `<agent-message from="a1">\n${body}\n</agent-message>` },
        parent_tool_use_id: null,
        isReplay: true,
        isSynthetic: true,
        origin: peerOrigin("agent", body, { from: "a1", senderTaskId: "a1" }),
        ...this.base(),
      });
    }
  }

  private async mail(to: string, message: string, fails: boolean): Promise<void> {
    const toolUseId = this.toolUse("SendMessage", {
      to,
      message,
      summary: "Ask the other session",
      type: "message",
      recipient: to,
      recipient_kind: "name",
      content: message.slice(0, 50),
    });
    for (let step = 0; step < 3 && this.interruptRequest === null; step++) {
      await this.sleep();
    }
    const outcome = fails
      ? { success: false, message: `No agent named '${to}' is reachable.` }
      : { success: true, message: `“Ask the other session” → ${to} (another Claude session)` };
    this.toolResult(toolUseId, [{ type: "text", text: JSON.stringify(outcome) }], null, outcome);
  }

  private takeUpdates(answer: Json): void {
    const updates = answer.behavior === "allow" ? answer.updatedPermissions : null;
    for (const update of Array.isArray(updates) ? updates.filter(isObject) : []) {
      if (update.type === "setMode" && typeof update.mode === "string") {
        this.enterMode(update.mode);
      }
      for (const rule of Array.isArray(update.rules) ? update.rules.filter(isObject) : []) {
        this.allowed.add(String(rule.ruleContent));
      }
    }
  }

  private async askPerson(name: string, input: Json, extra: Json = OWN_CARD): Promise<[string, Json]> {
    const toolUseId = this.toolUse(name, input);
    const requestId = this.options.newId();
    const answer = await new Promise<Json>((resolve) => {
      this.permission = { id: requestId, resolve };
      this.io.emit({
        type: "control_request",
        request_id: requestId,
        request: {
          subtype: "can_use_tool",
          tool_name: name,
          display_name: name,
          input,
          tool_use_id: toolUseId,
          ...extra,
        },
      });
    });
    this.takeUpdates(answer);
    return [toolUseId, answer];
  }

  private askResult(toolUseId: string, content: string, outcome: unknown, denied: boolean): void {
    this.io.emit({
      type: "user",
      message: {
        role: "user",
        content: [
          {
            type: "tool_result",
            content,
            ...(denied ? { is_error: true } : {}),
            tool_use_id: toolUseId,
          },
        ],
      },
      parent_tool_use_id: null,
      ...this.base(),
      timestamp: new Date(this.options.now()).toISOString(),
      tool_use_result: outcome,
    });
  }

  private async askForServer(request: Json): Promise<void> {
    const toolUseId = this.toolUse("mcp__bookings__book", {});
    const requestId = this.options.newId();
    const answer = await new Promise<Json>((resolve) => {
      this.permission = { id: requestId, resolve };
      this.io.emit({
        type: "control_request",
        request_id: requestId,
        request: { subtype: "elicitation", ...request },
      });
    });
    if (this.interruptRequest !== null) {
      return;
    }
    const said = `the person said ${JSON.stringify(answer)}`;
    this.askResult(toolUseId, said, { content: [{ type: "text", text: said }] }, false);
    this.assistant(answer.action === "accept" ? "The server has its answer." : "The server got no answer.");
  }

  private async askQuestions(questions: readonly object[] = FAKE_QUESTIONS): Promise<void> {
    const [toolUseId, answer] = await this.askPerson("AskUserQuestion", { questions });
    if (this.interruptRequest !== null) {
      return;
    }
    if (answer.behavior !== "allow") {
      const message = String(answer.message ?? "");
      this.askResult(toolUseId, message, `Error: ${message}`, true);
      this.assistant(`No answers: ${message}`);
      return;
    }
    const input = isObject(answer.updatedInput) ? answer.updatedInput : {};
    const answers = isObject(input.answers) ? input.answers : {};
    const pairs = Object.entries(answers);
    const said = pairs.map(([question, text]) => `"${question}"="${String(text)}"`).join(", ");
    this.askResult(
      toolUseId,
      pairs.length === 0
        ? "The user did not answer the questions."
        : `The user answered: ${said}. Read the answers carefully — they may request clarification, changes, or that you not proceed — and follow what they actually say.`,
      { questions: input.questions ?? questions, answers },
      false,
    );
    this.assistant(
      pairs.length === 0
        ? "The questions were not answered."
        : [
            "Got your answers:",
            "",
            ...pairs.map(([question, text]) => `- ${question} **${String(text)}**`),
          ].join("\n"),
    );
  }

  private async change(edit: FakeEdit, asking: boolean): Promise<void> {
    const refused = "The user doesn't want to proceed with this tool use.";
    let toolUseId: string;
    let allowed = true;
    if (asking && this.permissionMode !== "acceptEdits") {
      const [id, answer] = await this.askPerson(edit.tool, edit.input, {
        permission_suggestions: [{ type: "setMode", mode: "acceptEdits", destination: "session" }],
      });
      toolUseId = id;
      allowed = answer.behavior === "allow";
    } else {
      toolUseId = this.toolUse(edit.tool, edit.input);
      for (let step = 0; step < 3 && this.interruptRequest === null; step++) {
        await this.sleep();
      }
    }
    if (this.interruptRequest !== null) {
      return;
    }
    const change = allowed ? changeOf(edit) : null;
    if (change !== null) {
      this.checkpoints.changed(change.path, change.added, change.removed);
    }
    this.askResult(
      toolUseId,
      allowed ? edit.content : refused,
      allowed ? edit.outcome : `Error: ${refused}`,
      !allowed || typeof edit.outcome === "string",
    );
    this.assistant(
      typeof edit.outcome === "string"
        ? "The change did not work."
        : allowed
          ? "The change is through."
          : "The change was refused.",
    );
  }

  private async askPlan(): Promise<void> {
    this.enterMode("plan");
    const [toolUseId, answer] = await this.askPerson(
      "ExitPlanMode",
      { plan: FAKE_PLAN, planFilePath: FAKE_PLAN_FILE },
      { ...OWN_CARD, auto_mode_offered: true },
    );
    if (this.interruptRequest !== null) {
      return;
    }
    if (answer.behavior !== "allow") {
      const message = String(answer.message ?? "");
      this.askResult(toolUseId, message, `Error: ${message}`, true);
      this.assistant(`The plan needs a change: ${message}`);
      return;
    }
    if (this.permissionMode === "plan") {
      this.enterMode(this.modeBeforePlan);
    }
    this.askResult(
      toolUseId,
      `User has approved your plan. You can now start coding. Start with updating your todo list if applicable\n\nYour plan has been saved to: ${FAKE_PLAN_FILE}\nYou can refer back to it if needed during implementation.\n\n## Approved Plan:\n${FAKE_PLAN}`,
      { plan: FAKE_PLAN, isAgent: false, filePath: FAKE_PLAN_FILE },
      false,
    );
    this.assistant("The plan is approved. Starting with step 1.");
  }

  private toolUse(name: string, input: Json, parent: string | null = null): string {
    const id = `toolu_${this.options.newId().replaceAll("-", "")}`;
    this.io.emit({
      type: "assistant",
      message: { role: "assistant", model: this.model, content: [{ type: "tool_use", id, name, input }] },
      parent_tool_use_id: parent,
      ...this.base(),
    });
    return id;
  }

  private toolResult(
    toolUseId: string,
    content: unknown,
    parent: string | null = null,
    outcome?: Json,
  ): void {
    this.io.emit({
      type: "user",
      message: {
        role: "user",
        content: [{ type: "tool_result", tool_use_id: toolUseId, content, is_error: false }],
      },
      parent_tool_use_id: parent,
      ...this.base(),
      ...(outcome === undefined ? {} : { tool_use_result: outcome }),
    });
  }

  private snapshot(): void {
    const all = [...this.tasks.values()];
    const waiting = all.filter((task) => task.waiting).map((task) => task.taskId);
    this.system("background_tasks_changed", {
      tasks: all
        .filter((task) => !task.waiting)
        .map((task) => ({
          task_id: task.taskId,
          run_id: task.runId,
          task_type: task.type,
          ...(task.type === "local_agent" ? { subagent_type: "general-purpose" } : {}),
          description: task.description,
          start_time: task.startedAt,
          ...(task.parent === null ? {} : { parent_task_id: task.parent.taskId }),
        })),
      ...(waiting.length > 0 ? { waiting_task_ids: waiting } : {}),
    });
  }

  private taskStarted(task: FakeTask): void {
    this.system("task_started", {
      task_id: task.taskId,
      run_id: task.runId,
      tool_use_id: task.toolUseId,
      description: task.description,
      is_backgrounded: true,
      task_type: task.type,
      ...(task.type === "local_agent" ? { subagent_type: "general-purpose" } : {}),
      ...(task.parent === null ? {} : { owned_by_subagent: true, parent_task_id: task.parent.taskId }),
    });
  }

  private startTask(
    type: FakeTask["type"],
    description: string,
    toolUseId: string,
    parent: FakeTask | null = null,
    known: { readonly task_id: string; readonly run_id: string } | null = null,
  ): FakeTask {
    const short = this.options.newId().replaceAll("-", "").slice(-9);
    const task: FakeTask = {
      taskId: known?.task_id ?? (type === "local_agent" ? `a${short}` : `b${short}`),
      runId: known?.run_id ?? `run-${short}`,
      type,
      description,
      toolUseId,
      startedAt: this.options.now(),
      parent,
      waiting: false,
      timer: null,
    };
    this.tasks.set(task.taskId, task);
    if (type === "local_bash") {
      this.shells.set(task.taskId, { description, startedAt: task.startedAt, endedAt: null });
    }
    this.snapshot();
    if (known === null) {
      this.taskStarted(task);
    } else {
      this.system("task_updated", { ...known, patch: { is_backgrounded: true } });
    }
    return task;
  }

  private async longWork(item: Pending, ticks: number, agent: boolean): Promise<boolean> {
    const description = agent ? "Read the whole project" : "Build the project";
    const toolUseId = agent
      ? this.toolUse("Agent", {
          description,
          subagent_type: "general-purpose",
          prompt: "Read it, then report.",
        })
      : this.toolUse("Bash", { command: "make all --jobs 4 --keep-going && make check", description });
    await this.sleep();
    const short = this.options.newId().replaceAll("-", "").slice(-9);
    const type = agent ? "local_agent" : "local_bash";
    const known = { task_id: `${agent ? "a" : "b"}${short}`, run_id: `run-${short}` };
    this.system("task_started", {
      ...known,
      tool_use_id: toolUseId,
      description,
      is_backgrounded: false,
      task_type: type,
      ...(agent ? { subagent_type: "general-purpose" } : {}),
    });
    let moved = false;
    this.foreground.set(toolUseId, () => {
      moved = true;
      this.foreground.delete(toolUseId);
    });
    let left = ticks;
    for (; left > 0 && !moved && this.interruptRequest === null; left--) {
      await this.sleep();
    }
    this.foreground.delete(toolUseId);
    if (moved) {
      const task = this.startTask(type, description, toolUseId, null, known);
      this.toolResult(toolUseId, `Command was manually backgrounded by user with ID: ${task.taskId}.`);
      this.finishLater(task, Math.max(1, left));
      this.assistant("I go on while it runs.");
      return true;
    }
    if (this.interruptRequest !== null) {
      this.finishInterrupted(item);
      return false;
    }
    this.system("task_updated", { ...known, patch: { status: "completed" } });
    this.system("task_notification", {
      ...known,
      tool_use_id: toolUseId,
      status: "completed",
      summary: `${description} finished`,
      duration_ms: ticks * this.options.tickMs,
    });
    this.toolResult(toolUseId, "all done");
    this.assistant("It is built.");
    return true;
  }

  private answeredItself(item: Pending, fields: Json): void {
    this.result(item.uuid, { num_turns: 0, duration_ms: 20, ...fields });
    this.lifecycle(item.uuid, "completed");
    if (item.uuid !== null) {
      this.completed.add(item.uuid);
    }
  }

  private stoppedByRule(item: Pending, why: string, kept: boolean): void {
    const content = kept
      ? `Operation stopped by hook: ${why}`
      : `UserPromptSubmit operation blocked by hook:\n[bash guard.sh]: ${why}\n\n\nOriginal prompt: ${item.text}`;
    this.system("informational", {
      content,
      level: "warning",
      prevent_continuation: true,
      prompt_submit_outcome: {
        kind: kept ? "stopped_by_hook" : "blocked_by_hook",
        prompt_kept: kept,
        reason: why,
      },
    });
    this.answeredItself(item, { result: content });
  }

  private compactFails(): string {
    const why = "Compaction blocked by PreCompact hook: [bash guard.sh]: not allowed here";
    this.system("status", { status: null, compact_result: "failed", compact_error: `skipped: ${why}` });
    return why;
  }

  private children(task: FakeTask): FakeTask[] {
    return [...this.tasks.values()].filter((item) => item.parent === task);
  }

  private notify(task: FakeTask, status: "completed" | "killed"): void {
    const shell = this.shells.get(task.taskId);
    if (shell !== undefined) {
      shell.endedAt = this.options.now();
    }
    this.system("task_updated", { task_id: task.taskId, run_id: task.runId, patch: { status } });
    this.system("task_notification", {
      task_id: task.taskId,
      run_id: task.runId,
      tool_use_id: task.toolUseId,
      status: status === "completed" ? "completed" : "stopped",
      summary: status === "completed" ? `${task.description} finished` : `${task.description} stopped`,
      usage: { total_tokens: 900, tool_uses: 1, duration_ms: this.options.now() - task.startedAt },
      ...(task.parent === null ? {} : { owned_by_subagent: true }),
    });
  }

  private endTask(task: FakeTask, status: "completed" | "killed"): void {
    if (this.tasks.get(task.taskId) !== task) {
      return;
    }
    if (task.timer !== null) {
      clearTimeout(task.timer);
      task.timer = null;
    }
    this.withdrawAsks(task);
    const running = this.children(task);
    if (status === "completed" && running.length > 0) {
      this.notify(task, status);
      task.waiting = true;
      this.snapshot();
      setTimeout(() => this.wake(`__report ${task.description}`), this.options.tickMs);
      return;
    }
    this.tasks.delete(task.taskId);
    this.notify(task, status);
    for (const child of running) {
      if (child.timer !== null) {
        clearTimeout(child.timer);
      }
      this.tasks.delete(child.taskId);
      this.notify(child, "killed");
    }
    this.snapshot();
    const parent = task.parent;
    if (parent?.waiting && this.tasks.get(parent.taskId) === parent) {
      if (this.children(parent).length === 0) {
        parent.waiting = false;
        parent.runId = `run-${this.options.newId().replaceAll("-", "").slice(-9)}`;
        this.snapshot();
        this.taskStarted(parent);
        parent.timer = setTimeout(() => this.endTask(parent, "completed"), this.options.tickMs);
      }
      return;
    }
    if (status === "completed" && parent === null) {
      setTimeout(() => this.wake(`__report ${task.description}`), this.options.tickMs);
    }
  }

  private askFromAgent(task: FakeTask, ticks: number): void {
    if (this.tasks.get(task.taskId) !== task) {
      return;
    }
    const input = { command: "echo hello > note.txt", description: "Write the note" };
    const inner = this.toolUse("Bash", input, task.toolUseId);
    this.system("task_progress", {
      task_id: task.taskId,
      run_id: task.runId,
      tool_use_id: task.toolUseId,
      description: "Running Write the note",
      usage: { total_tokens: 500, tool_uses: 1, duration_ms: 200 },
    });
    const requestId = this.options.newId();
    this.asks.set(requestId, {
      task,
      resolve: (answer) => {
        if (this.tasks.get(task.taskId) !== task) {
          return;
        }
        const allowed = answer.behavior === "allow";
        this.toolResult(
          inner,
          allowed ? "" : "The user doesn't want to proceed with this tool use.",
          task.toolUseId,
        );
        task.timer = setTimeout(
          () => this.endTask(task, "completed"),
          Math.max(1, ticks) * this.options.tickMs,
        );
      },
    });
    this.io.emit({
      type: "control_request",
      request_id: requestId,
      request: {
        subtype: "can_use_tool",
        tool_name: "Bash",
        display_name: "Bash",
        input,
        description: input.description,
        decision_reason: "Output redirection could write files",
        tool_use_id: inner,
        agent_id: task.taskId,
      },
    });
  }

  private leaveCommand(task: FakeTask, ticks: number): void {
    if (this.tasks.get(task.taskId) !== task) {
      return;
    }
    const inner = this.toolUse(
      "Bash",
      { command: `sleep ${ticks}`, description: "Long command", run_in_background: true },
      task.toolUseId,
    );
    const child = this.startTask("local_bash", "Long command", inner, task);
    this.toolResult(inner, `Command running in background with ID: ${child.taskId}.`, task.toolUseId);
    child.timer = setTimeout(
      () => this.endTask(child, "completed"),
      Math.max(1, ticks) * this.options.tickMs,
    );
    task.timer = setTimeout(() => this.endTask(task, "completed"), this.options.tickMs);
  }

  private wake(text: string): void {
    this.queue.push({ uuid: null, text });
    if (!this.busy) {
      void this.drain();
    }
  }

  private finishLater(task: FakeTask, ticks: number): void {
    task.timer = setTimeout(() => this.endTask(task, "completed"), Math.max(1, ticks) * this.options.tickMs);
  }

  private sleep(): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, this.options.tickMs));
  }

  private queued(): string[] {
    return this.queue.flatMap(({ uuid }) => (uuid === null ? [] : [uuid]));
  }

  private dropQueue(): string[] {
    const dropped = this.queue.splice(0).flatMap(({ uuid }) => (uuid === null ? [] : [uuid]));
    for (const uuid of dropped) {
      this.lifecycle(uuid, "cancelled");
    }
    return dropped;
  }

  private async drain(): Promise<void> {
    this.busy = true;
    try {
      for (let next = this.queue.shift(); next !== undefined; next = this.queue.shift()) {
        await this.turn(next);
      }
    } finally {
      this.busy = false;
    }
  }

  private finishInterrupted(item: Pending): void {
    const requestId = this.interruptRequest ?? "";
    this.interruptRequest = null;
    this.respond(
      requestId,
      this.interruptForNext
        ? { still_queued: this.queued(), send_now: "stopped" }
        : { still_queued: [], cancelled: this.interruptCancelled },
    );
    this.interruptForNext = false;
    this.interruptCancelled = [];
    this.io.emit({
      type: "user",
      message: { role: "user", content: [{ type: "text", text: "[Request interrupted by user]" }] },
      ...this.base(),
    });
    this.result(item.uuid, {
      subtype: "error_during_execution",
      is_error: true,
      terminal_reason: "aborted_streaming",
    });
    this.lifecycle(item.uuid, "cancelled");
  }

  private refuse(item: Pending, text: string): void {
    this.assistant(text, { error: "authentication_failed" });
    this.result(item.uuid, { is_error: true, result: text });
    this.lifecycle(item.uuid, "completed");
    if (item.uuid !== null) {
      this.completed.add(item.uuid);
    }
  }

  private async turn(item: Pending): Promise<void> {
    this.lifecycle(item.uuid, "started");
    if (item.uuid !== null) {
      this.checkpoints.before(item.uuid);
    }
    if (item.text.trim() === "mcp") {
      this.mcp ??= new FakeMcp();
    }
    this.io.emit({
      type: "system",
      subtype: "init",
      mcp_servers: this.mcp?.servers() ?? [],
      cwd: process.cwd(),
      model: this.model,
      permissionMode: this.permissionMode,
      claude_code_version: FAKE_VERSION,
      apiKeySource: "none",
      ...this.base(),
    });
    this.echo(item);
    if (item.text.trim() === "logout") {
      this.signedOut = true;
    }
    const refusal = this.signedOut ? "Not logged in · Please run /login" : this.options.refusal;
    if (refusal !== undefined) {
      this.refuse(item, refusal);
      return;
    }
    const weekReset = Math.floor(this.options.now() / 1000) + 5 * 86_400;
    this.io.emit({
      type: "rate_limit_event",
      rate_limit_info: this.options.rateInfo ?? {
        status: "allowed",
        resetsAt: weekReset,
        rateLimitType: "seven_day",
        overageStatus: "rejected",
        isUsingOverage: false,
        unifiedWindows: { seven_day: { utilization: 0.04, resetsAt: weekReset, status: "allowed" } },
      },
      ...this.base(),
    });
    const [command = "", ...rest] = item.text.trim().split(" ");
    const argument = rest.join(" ");
    const edit = fakeEdit(command.replace(/^ask/, ""), argument);
    if (edit !== null) {
      await this.change(edit, command.startsWith("ask"));
      if (this.interruptRequest !== null) {
        this.finishInterrupted(item);
        return;
      }
    } else if (command === "slow" || command === "wait") {
      const steps = Number(argument) || 10;
      for (let i = 0; i < steps; i++) {
        if (this.interruptRequest !== null) {
          this.finishInterrupted(item);
          return;
        }
        if (command === "slow") {
          this.system("thinking_tokens", { estimated_tokens: i * 10 });
        }
        await this.sleep();
      }
      if (this.interruptRequest !== null) {
        this.finishInterrupted(item);
        return;
      }
      this.assistant(`${command} done ${steps}`);
    } else if (command === "tool") {
      const requestId = this.options.newId();
      const shell = argument || "echo apex";
      const rule = `${shell.split(" ")[0]} *`;
      const answer = this.allowed.has(rule)
        ? { behavior: "allow" }
        : await new Promise<Json>((resolve) => {
            this.permission = { id: requestId, resolve };
            this.io.emit({
              type: "control_request",
              request_id: requestId,
              request: {
                subtype: "can_use_tool",
                tool_name: "Bash",
                display_name: "Bash",
                input: { command: shell, description: "Run a command" },
                permission_suggestions: [
                  {
                    type: "addRules",
                    rules: [{ toolName: "Bash", ruleContent: rule }],
                    behavior: "allow",
                    destination: "localSettings",
                  },
                ],
                tool_use_id: `toolu_${requestId}`,
              },
            });
          });
      this.takeUpdates(answer);
      if (this.interruptRequest !== null) {
        this.finishInterrupted(item);
        return;
      }
      this.assistant(
        answer.behavior === "allow" ? `tool ran: ${shell}` : `tool denied: ${String(answer.message ?? "")}`,
      );
    } else if ((command === "ask" || command === "askone" || command === "plan") && argument === "") {
      await (command === "plan"
        ? this.askPlan()
        : this.askQuestions(command === "ask" ? FAKE_QUESTIONS : FAKE_QUESTIONS.slice(0, 1)));
      if (this.interruptRequest !== null) {
        this.finishInterrupted(item);
        return;
      }
    } else if (
      (command === "form" && (argument === "" || argument === "long")) ||
      (command === "page" && argument === "")
    ) {
      await this.askForServer(
        command === "page" ? FAKE_PAGE : argument === "long" ? FAKE_LONG_FORM : FAKE_FORM,
      );
      if (this.interruptRequest !== null) {
        this.finishInterrupted(item);
        return;
      }
    } else if (command === "run") {
      const shell = argument || "ls";
      const toolUseId = `toolu_${this.options.newId()}`;
      this.io.emit({
        type: "assistant",
        message: {
          role: "assistant",
          model: this.model,
          content: [
            {
              type: "tool_use",
              id: toolUseId,
              name: "Bash",
              input: { command: shell, description: "Run a command" },
            },
          ],
        },
        parent_tool_use_id: null,
        ...this.base(),
      });
      for (let step = 0; step < 3; step++) {
        if (this.interruptRequest !== null) {
          this.finishInterrupted(item);
          return;
        }
        await this.sleep();
      }
      this.io.emit({
        type: "user",
        message: {
          role: "user",
          content: [
            {
              type: "tool_result",
              tool_use_id: toolUseId,
              content: `fake output of ${shell}`,
              is_error: false,
            },
          ],
        },
        parent_tool_use_id: null,
        ...this.base(),
      });
      this.assistant(`ran: ${shell}`);
    } else if (command === "stream") {
      const [count = "100", gap = "20", size = "0"] = rest;
      const total = Math.min(20_000, Number(count) || 100);
      const pause = Math.max(0, Number(gap) || 0);
      const bytes = Math.min(65_536, Math.max(0, Number(size) || 0));
      for (let index = 0; index < total; index++) {
        if (this.interruptRequest !== null) {
          this.finishInterrupted(item);
          return;
        }
        this.assistant(streamText(`gate-${index}-${this.options.now()}`, bytes));
        if (pause > 0) {
          await new Promise((resolve) => setTimeout(resolve, pause));
        }
      }
    } else if (command === "mix") {
      const [count = "100", gap = "50"] = rest;
      const total = Math.min(20_000, Number(count) || 100);
      const pause = Math.max(0, Number(gap) || 0);
      let toolUseId = "";
      for (let index = 0; index < total; index++) {
        if (this.interruptRequest !== null) {
          this.finishInterrupted(item);
          return;
        }
        const slot = index % 4;
        const marker = `gate-${index}-${this.options.now()}`;
        if (slot === 0) {
          this.io.emit({
            type: "system",
            subtype: "thinking_tokens",
            estimated_tokens: index * 10,
            ...this.base(),
          });
        } else if (slot === 1) {
          const size = [1024, 2048, 3072][index % 3] ?? 1024;
          this.assistant(mixText(marker, size, index % 12 === 1));
        } else if (slot === 2) {
          toolUseId = `toolu_${this.options.newId()}`;
          this.io.emit({
            type: "assistant",
            message: {
              role: "assistant",
              model: this.model,
              content: [
                {
                  type: "tool_use",
                  id: toolUseId,
                  name: "Bash",
                  input: { command: `ls -la ${marker}`, description: "List files" },
                },
              ],
            },
            parent_tool_use_id: null,
            ...this.base(),
          });
        } else {
          const size = index === 103 ? 1_150_000 : index % 50 === 3 ? 131_072 : 4096;
          this.io.emit({
            type: "user",
            message: {
              role: "user",
              content: [
                { type: "tool_result", tool_use_id: toolUseId, content: outputText(size), is_error: false },
              ],
            },
            parent_tool_use_id: null,
            ...this.base(),
          });
        }
        if (pause > 0) {
          await new Promise((resolve) => setTimeout(resolve, pause));
        }
      }
    } else if (command === "loop") {
      const toolUseId = this.toolUse("CronCreate", {
        cron: "*/5 * * * *",
        prompt: argument || "check",
        recurring: true,
      });
      this.toolResult(toolUseId, "Scheduled.", null, {
        id: this.options.newId().replaceAll("-", "").slice(-8),
        humanSchedule: "Every 5 minutes",
        recurring: true,
        durable: false,
        nextFireAt: this.options.now() + 300_000,
      });
      this.assistant("loop scheduled");
    } else if (command === "__report") {
      this.handBack(argument);
      await this.sleep();
      this.assistant(`The background task finished: ${argument}`);
    } else if (command === "__event") {
      await this.sleep();
      this.assistant(`Monitor event: ${argument}`);
    } else if (command === "think") {
      for (let i = 1; i <= 3; i++) {
        this.system("thinking_tokens", { estimated_tokens: i * 40, estimated_tokens_delta: 40 });
        await this.sleep();
      }
      this.io.emit({
        type: "assistant",
        message: {
          role: "assistant",
          model: this.model,
          content: [{ type: "thinking", thinking: argument || "Weighing the two options before answering." }],
        },
        parent_tool_use_id: null,
        ...this.base(),
      });
      this.assistant("thought it through");
    } else if (command === "agent") {
      const steps = Math.min(20, Number(argument) || 2);
      const toolUseId = this.toolUse("Agent", {
        description: "Look around",
        subagent_type: "general-purpose",
        prompt: "List the files and report.",
      });
      const short = this.options.newId().replaceAll("-", "").slice(-9);
      this.system("task_started", {
        task_id: `a${short}`,
        run_id: `run-${short}`,
        tool_use_id: toolUseId,
        description: "Look around",
        subagent_type: "general-purpose",
        is_backgrounded: false,
        task_type: "local_agent",
        prompt: "List the files and report.",
      });
      for (let step = 0; step < steps; step++) {
        if (this.interruptRequest !== null) {
          this.finishInterrupted(item);
          return;
        }
        const inner = this.toolUse(
          "Bash",
          { command: `ls step-${step}`, description: "List files" },
          toolUseId,
        );
        this.system("task_progress", {
          task_id: `a${short}`,
          run_id: `run-${short}`,
          tool_use_id: toolUseId,
          description: `Running ls step-${step}`,
          usage: { total_tokens: 1000 * (step + 1), tool_uses: step + 1, duration_ms: 100 * (step + 1) },
        });
        await this.sleep();
        this.toolResult(inner, `file-${step}`, toolUseId);
      }
      this.system("task_updated", {
        task_id: `a${short}`,
        run_id: `run-${short}`,
        patch: { status: "completed" },
      });
      this.system("task_notification", {
        task_id: `a${short}`,
        run_id: `run-${short}`,
        tool_use_id: toolUseId,
        status: "completed",
        summary: `Saw ${steps} files.`,
        usage: { total_tokens: 1000 * steps, tool_uses: steps, duration_ms: 100 * steps },
      });
      this.toolResult(toolUseId, [{ type: "text", text: `Saw ${steps} files.` }]);
      this.assistant(`the agent saw ${steps} files`);
    } else if (command === "bg" || command === "bgrun") {
      const ticks = Number(argument) || 10;
      const agent = command === "bg";
      const toolUseId = agent
        ? this.toolUse("Agent", {
            description: "Wait in the background",
            subagent_type: "general-purpose",
            prompt: "Wait, then report.",
            run_in_background: true,
          })
        : this.toolUse("Bash", {
            command: `sleep ${ticks}`,
            description: "Wait in the background",
            run_in_background: true,
          });
      const task = this.startTask(agent ? "local_agent" : "local_bash", "Wait in the background", toolUseId);
      this.toolResult(
        toolUseId,
        agent
          ? "Async agent launched successfully."
          : `Command running in background with ID: ${task.taskId}.`,
      );
      this.finishLater(task, ticks);
      this.assistant("LAUNCHED");
    } else if (command === "bgask" || command === "bgwait") {
      const ticks = Number(argument) || 10;
      const asking = command === "bgask";
      const description = asking ? "Write a note" : "Start a long command";
      const toolUseId = this.toolUse("Agent", {
        description,
        subagent_type: "general-purpose",
        prompt: asking ? "Write hello into note.txt, then report." : "Start a long command and report.",
        run_in_background: true,
      });
      const task = this.startTask("local_agent", description, toolUseId);
      this.toolResult(toolUseId, "Async agent launched successfully.");
      task.timer = setTimeout(() => {
        task.timer = null;
        if (asking) {
          this.askFromAgent(task, Number(argument) || 1);
        } else {
          this.leaveCommand(task, ticks);
        }
      }, this.options.tickMs);
      this.assistant("LAUNCHED");
    } else if (command === "monitor") {
      const events = Math.min(10, Number(argument) || 2);
      const toolUseId = this.toolUse("Monitor", {
        command: "tail -f log",
        description: "Watch the log",
        timeout_ms: 60_000,
      });
      const task = this.startTask("local_bash", "Watch the log", toolUseId);
      this.toolResult(toolUseId, `Monitor started (task ${task.taskId}).`);
      let fired = 0;
      const tick = (): void => {
        if (this.tasks.get(task.taskId) !== task) {
          return;
        }
        fired += 1;
        if (fired > events) {
          this.endTask(task, "completed");
          return;
        }
        this.wake(`__event line ${fired}`);
        task.timer = setTimeout(tick, 3 * this.options.tickMs);
      };
      task.timer = setTimeout(tick, 3 * this.options.tickMs);
      this.assistant("WATCHING");
    } else if (command === "/model" && argument !== "") {
      const known = [...(this.options.models ?? FAKE_MODELS)].some(
        ({ value, resolvedModel }) => value === argument || resolvedModel === argument,
      );
      this.model = known ? (argument === "default" ? FAKE_DEFAULT_MODEL : argument) : this.model;
      this.assistant(
        known ? `Set model to \`${argument}\` for this session only` : `Model '${argument}' not found`,
      );
    } else if (command === "/effort" && argument !== "") {
      this.effort = argument === "auto" ? null : argument;
      this.assistant(`Set effort level to ${argument} (this session only)`);
    } else if (command === "peer") {
      this.assistant("I wait for the other session.");
      setTimeout(
        () => this.hear("release notes", argument || "Is the build green?"),
        3 * this.options.tickMs,
      );
    } else if (command === "peernow") {
      const toolUseId = this.toolUse("Bash", { command: "bun test", description: "Run the tests" });
      await this.sleep();
      await this.sleep();
      this.toolResult(toolUseId, "12 pass");
      this.echo({
        uuid: null,
        text: "",
        peer: peerOrigin("release notes", argument || "Is the build green?"),
      });
      await this.sleep();
      this.assistant("The tests pass, and I read the message of the other session.");
    } else if (command === "__peer") {
      await this.sleep();
      this.assistant(`The other session says: ${argument}`);
    } else if (command === "held") {
      this.assistant("I wait for the other session.");
      setTimeout(() => this.hold(argument === "drop" ? 3 : HELD_TICKS), 2 * this.options.tickMs);
    } else if (command === "send" || command === "sendfail") {
      const [to = "release notes", ...words] = rest;
      await this.mail(to.replaceAll("_", " "), words.join(" ") || "Is the build green?", command !== "send");
      if (this.interruptRequest !== null) {
        this.finishInterrupted(item);
        return;
      }
      this.assistant(command === "send" ? "The message is on its way." : "The message did not get through.");
    } else if (command === "/rename") {
      await this.sleep();
      const title = argument === "" ? "named-by-claude" : argument;
      this.system("session_title_changed", { title });
      this.assistant(`Session renamed to: ${title}`);
    } else if (command === "blocked" || command === "halted") {
      await this.sleep();
      this.stoppedByRule(item, argument || "Prompt names a customer: remove it first", command === "halted");
      return;
    } else if (command === "nocompact") {
      this.system("status", { status: "compacting" });
      await this.sleep();
      this.compactFails();
      await this.sleep();
      this.assistant("I go on with the whole conversation.");
    } else if (command === "long" || command === "longagent") {
      if (!(await this.longWork(item, Number(argument) || 20, command === "longagent"))) {
        return;
      }
    } else if (command === "handover") {
      const half = this.options.newId();
      const from = resolveModel(this.model);
      this.assistant("I should not have begun this ans", { uuid: half });
      await this.sleep();
      this.model = "claude-haiku-5-5";
      this.system("model_refusal_fallback", {
        trigger: "refusal",
        direction: "retry",
        scope: "session",
        original_model: from,
        fallback_model: this.model,
        request_id: null,
        retracted_message_uuids: [half],
        content: "The model refused; another one goes on.",
      });
      await this.sleep();
      this.assistant("Here is the answer of the other model.");
    } else if (command === "/compact") {
      this.system("status", { status: "compacting" });
      await this.sleep();
      if (argument === "fail") {
        const why = this.compactFails();
        this.assistant(why, {
          local_command_run: { command: "compact", args: argument },
          local_command_outcome: { kind: "failed" },
        });
        this.answeredItself(item, { result: why, local_command: "compact" });
        return;
      }
      this.system("status", { status: null, compact_result: "success" });
      this.system("compact_boundary", {
        compact_metadata: { trigger: "manual", pre_tokens: 19_642, post_tokens: 3512, duration_ms: 5705 },
      });
      this.io.emit({
        type: "user",
        message: {
          role: "user",
          content:
            "This session is being continued from a previous conversation. The summary below covers it.",
        },
        parent_tool_use_id: null,
        isSynthetic: true,
        ...this.base(),
      });
      this.io.emit({
        type: "user",
        message: { role: "user", content: "<local-command-stdout>Compacted </local-command-stdout>" },
        parent_tool_use_id: null,
        isReplay: true,
        local_command_run: { command: "compact", args: "" },
        ...this.base(),
      });
      this.result(item.uuid, { result: "", num_turns: 0 });
      this.lifecycle(item.uuid, "completed");
      if (item.uuid !== null) {
        this.completed.add(item.uuid);
      }
      return;
    } else if (command === "idea") {
      this.idea = argument || "run the tests";
      this.assistant("The change is ready.");
    } else if (command === "mcp") {
      this.assistant("Three servers are set up: one works, one is broken, one needs a sign-in.");
    } else if (command === "help") {
      this.assistant(FAKE_HELP);
    } else if (command === "recall") {
      this.assistant(`you said: ${this.history.at(-1) ?? "nothing"}`);
    } else if (command === "limit") {
      const resetsAt = Math.floor(this.options.now() / 1000) + 3600;
      const info = {
        status: "rejected",
        resetsAt,
        rateLimitType: "five_hour",
        overageStatus: "rejected",
        isUsingOverage: false,
        unifiedWindows: { five_hour: { utilization: 1, resetsAt, status: "rejected" } },
      };
      this.io.emit({ type: "rate_limit_event", rate_limit_info: info, ...this.base() });
      this.assistant("Claude AI usage limit reached", {
        api_error: "usage_limit_reached",
        api_error_params: { rate_limit_info: info },
      });
      this.result(item.uuid, {
        is_error: true,
        api_error: "usage_limit_reached",
        result: "Claude AI usage limit reached",
      });
      this.lifecycle(item.uuid, "completed");
      if (item.uuid !== null) {
        this.completed.add(item.uuid);
      }
      return;
    } else if (command === "crash") {
      this.io.fail("fake crash requested");
      return;
    } else if (command === "typing") {
      const [count = "3", size = "1024", pause = "40"] = rest;
      const total = Math.min(1000, Number(count) || 3);
      for (let index = 0; index < total; index++) {
        if (this.interruptRequest !== null) {
          this.finishInterrupted(item);
          return;
        }
        await this.streamed(
          streamText(`gate-${index}-${this.options.now()}`, Number(size) || 0),
          24,
          Number(pause) || 0,
        );
      }
    } else {
      await this.streamed(command === "say" ? argument : (item.received ?? `echo: ${item.text}`));
    }
    this.history.push(item.text);
    this.io.remember(item.text);
    this.result(
      item.uuid,
      OPTION_COMMANDS.has(command)
        ? { result: "", num_turns: 0, local_command: command.slice(1) }
        : { result: "ok", ...(item.peer === undefined ? {} : { origin: item.peer }) },
    );
    this.lifecycle(item.uuid, "completed");
    if (item.uuid !== null) {
      this.completed.add(item.uuid);
    }
    this.suggest();
  }

  private suggest(): void {
    const suggestion = this.idea;
    this.idea = null;
    if (this.ideas && suggestion !== null) {
      setTimeout(
        () => this.io.emit({ type: "prompt_suggestion", suggestion, ...this.base() }),
        2 * this.options.tickMs,
      );
    }
  }
}
