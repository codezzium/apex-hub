import { FORM_TOOL, type SentFile, sentFilesOf } from "@apex-hub/protocol";
import { withoutEscapes, withoutLoginAdvice } from "./escapes";
import { sentFiles, toolFile } from "./file-refs";
import { IDEA_KIND } from "./idea";
import { heldMessageIn, MAIL_TOOL, type Mail, mailNewsIn, mailOf, peerMessageIn, sentIn } from "./mail";
import { offersOf, type PermissionOffer, suggestedUpdates } from "./offers";
import { answersOf } from "./questions";
import { readableResult } from "./results";
import { withVisibleSigns } from "./signs";

export interface ItemLike {
  readonly seq: number;
  readonly ts: number;
  readonly kind: string;
  readonly subtype: string | null;
  readonly lane: "main" | "sub";
  readonly visible: boolean;
  readonly payload: string;
  readonly opId?: string | null;
}

const PRESENTED_SYSTEM: ReadonlySet<string> = new Set([
  "task_started",
  "task_progress",
  "task_updated",
  "task_notification",
  "background_tasks_changed",
  "compact_boundary",
  "permission_denied",
  "api_retry",
  "informational",
  "model_refusal_fallback",
  "peer_message_hold",
]);

const PRESENTED_NOTICES: ReadonlySet<string> = new Set([
  "permission_answer",
  "delivery_dropped",
  "run_ended",
  "anthropic_back",
]);

export function presentsItem(item: Pick<ItemLike, "kind" | "subtype" | "visible">): boolean {
  return (
    item.visible ||
    item.kind === "command_lifecycle" ||
    item.kind === "control_cancel_request" ||
    item.kind === IDEA_KIND ||
    (item.kind === "notice" && item.subtype !== null && PRESENTED_NOTICES.has(item.subtype)) ||
    (item.kind === "system" && item.subtype !== null && PRESENTED_SYSTEM.has(item.subtype))
  );
}

const USER_KEY = "u:";

export function userKey(opId: string): string {
  return `${USER_KEY}${opId}`;
}

export function opOfKey(key: string): string | null {
  return key.startsWith(USER_KEY) ? key.slice(USER_KEY.length) : null;
}

export type MessageState = "queued" | "unread";

export interface Picture {
  readonly mediaType: string;
  readonly data: string;
}

export interface ToolResult {
  readonly text: string;
  readonly isError: boolean;
  readonly detail?: unknown;
  readonly pictures?: readonly Picture[];
}

export interface Denial {
  readonly by: string | null;
  readonly reason: string | null;
}

export type TaskStatus = "running" | "completed" | "failed" | "stopped";

export interface TaskInfo {
  readonly taskId: string;
  readonly background: boolean;
  readonly status: TaskStatus;
  readonly activity: string | null;
  readonly tokens: number | null;
  readonly tools: number | null;
  readonly durationMs: number | null;
  readonly summary: string | null;
  readonly subagentType: string | null;
  readonly prompt: string | null;
  readonly startedAt: number | null;
  readonly waiting: boolean;
}

export type PermissionOutcome = "allowed" | "denied" | "withdrawn";

export interface AgentStep {
  readonly key: string;
  readonly toolUseId: string;
  readonly name: string;
  readonly summary: string;
  readonly file?: string;
  readonly done: boolean;
  readonly failed: boolean;
  readonly text?: string;
}

export type Row =
  | {
      readonly type: "user";
      readonly key: string;
      readonly seq: number;
      readonly at?: number;
      readonly text: string;
      readonly files?: readonly SentFile[];
      readonly unsent?: boolean;
      readonly waiting?: boolean;
      readonly state?: MessageState;
      readonly untaken?: boolean;
      readonly late?: boolean;
    }
  | {
      readonly type: "assistant";
      readonly key: string;
      readonly seq: number;
      readonly text: string;
      readonly draft?: boolean;
    }
  | { readonly type: "signin"; readonly key: string; readonly seq: number; readonly text: string }
  | { readonly type: "thinking"; readonly key: string; readonly seq: number; readonly text: string }
  | {
      readonly type: "tool";
      readonly key: string;
      readonly seq: number;
      readonly toolUseId: string;
      readonly name: string;
      readonly summary: string;
      readonly input: unknown;
      readonly result: ToolResult | null;
      readonly denied?: Denial;
      readonly since?: number;
      readonly tookMs?: number;
      readonly cut?: boolean;
      readonly steps: number;
      readonly task?: TaskInfo;
      readonly trail?: readonly AgentStep[];
      readonly earlier?: number;
      readonly mail?: Mail;
    }
  | {
      readonly type: "peer";
      readonly key: string;
      readonly seq: number;
      readonly at: number;
      readonly from: string | null;
      readonly text: string;
    }
  | {
      readonly type: "permission";
      readonly key: string;
      readonly seq: number;
      readonly requestId: string;
      readonly toolName: string;
      readonly summary: string;
      readonly input: unknown;
      readonly agent: string | null;
      readonly reason: string | null;
      readonly offers: readonly PermissionOffer[];
      readonly outcome: PermissionOutcome | null;
      readonly kept: boolean;
      readonly answers: Readonly<Record<string, string>> | null;
      readonly note: string | null;
      readonly auto?: boolean;
      readonly mode?: string;
    }
  | {
      readonly type: "result";
      readonly key: string;
      readonly seq: number;
      readonly ok: boolean;
      readonly durationMs: number | null;
      readonly costUsd: number | null;
      readonly reason: string | null;
      readonly at?: number;
      readonly answer?: string;
      readonly why?: string;
    }
  | {
      readonly type: "notice";
      readonly key: string;
      readonly seq: number;
      readonly subtype: string;
      readonly data: unknown;
    }
  | {
      readonly type: "compact";
      readonly key: string;
      readonly seq: number;
      readonly trigger: string | null;
      readonly before: number | null;
      readonly after: number | null;
    }
  | { readonly type: "summary"; readonly key: string; readonly seq: number; readonly text: string }
  | { readonly type: "stderr"; readonly key: string; readonly seq: number; readonly text: string }
  | {
      readonly type: "raw";
      readonly key: string;
      readonly seq: number;
      readonly kind: string;
      readonly text: string;
    };

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function parse(payload: string): Json | null {
  try {
    const value: unknown = JSON.parse(payload);
    return isObject(value) ? value : null;
  } catch {
    return null;
  }
}

const parsedItems = new WeakMap<ItemLike, Json | null>();

export function parsedOf(item: ItemLike): Json | null {
  const cached = parsedItems.get(item);
  if (cached !== undefined) {
    return cached;
  }
  const value = parse(item.payload);
  parsedItems.set(item, value);
  return value;
}

function signInText(json: Json, text: string): string | null {
  if (json.error === "authentication_failed") {
    return withoutLoginAdvice(text);
  }
  const outcome = json.local_command_outcome;
  return isObject(outcome) && outcome.kind === "unavailable_headless" && text.startsWith("/login ")
    ? ""
    : null;
}

export function blocks(message: unknown): Json[] {
  if (!isObject(message)) {
    return [];
  }
  const content = message.content;
  if (typeof content === "string") {
    return [{ type: "text", text: content }];
  }
  return Array.isArray(content) ? content.filter(isObject) : [];
}

export function stringOf(value: unknown): string {
  if (typeof value === "string") {
    return value;
  }
  if (Array.isArray(value)) {
    return value.filter(isObject).map(partText).join("\n");
  }
  return value === undefined || value === null ? "" : JSON.stringify(value);
}

function partText(part: Json): string {
  if (typeof part.text === "string") {
    return part.text;
  }
  return part.type === "tool_reference" && typeof part.tool_name === "string" ? part.tool_name : "";
}

const PICTURE_TYPES: ReadonlySet<unknown> = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

export function picturesOf(content: unknown): Pick<ToolResult, "pictures"> {
  const pictures = (Array.isArray(content) ? content : []).flatMap((part): Picture[] => {
    const source = isObject(part) && part.type === "image" ? part.source : null;
    return isObject(source) &&
      source.type === "base64" &&
      typeof source.data === "string" &&
      typeof source.media_type === "string" &&
      PICTURE_TYPES.has(source.media_type)
      ? [{ mediaType: source.media_type, data: source.data }]
      : [];
  });
  return pictures.length === 0 ? {} : { pictures };
}

function serverResult(content: unknown): ToolResult {
  if (Array.isArray(content)) {
    const found = content
      .filter(isObject)
      .map((part) => [textOf(part.title), textOf(part.url), textOf(part.text)].filter(Boolean).join("\n"));
    return { text: found.filter((text) => text !== "").join("\n\n"), isError: false };
  }
  const code = isObject(content) ? textOf(content.error_code) : null;
  const text = isObject(content) ? textOf(content.text) : textOf(content);
  return { text: code ?? text ?? "", isError: code !== null };
}

const SUMMARY_FIELDS: Readonly<Record<string, readonly string[]>> = {
  Bash: ["command"],
  Read: ["file_path"],
  Write: ["file_path"],
  Edit: ["file_path"],
  MultiEdit: ["file_path"],
  NotebookEdit: ["notebook_path"],
  Glob: ["pattern"],
  Grep: ["pattern"],
  WebFetch: ["url"],
  WebSearch: ["query"],
  Task: ["description"],
  Agent: ["description"],
  [MAIL_TOOL]: ["summary", "message", "to"],
  TodoWrite: [],
};

const PLAIN_FIELDS: Readonly<Record<string, readonly string[]>> = {
  Bash: ["command", "description", "timeout", "run_in_background"],
  Read: ["file_path", "offset", "limit", "pages"],
  Write: ["file_path", "content"],
  Edit: ["file_path", "old_string", "new_string", "replace_all"],
  MultiEdit: ["file_path", "edits"],
  Glob: ["pattern", "path"],
  WebFetch: ["url", "prompt"],
  WebSearch: ["query", "allowed_domains", "blocked_domains"],
};

export function saysAll(name: string, input: unknown): boolean {
  if (!isObject(input)) {
    return true;
  }
  const given = Object.keys(input);
  const plain = Object.hasOwn(PLAIN_FIELDS, name) ? PLAIN_FIELDS[name] : undefined;
  return plain === undefined ? given.length < 2 : given.every((field) => plain.includes(field));
}

export function toolSummary(name: string, input: unknown): string {
  if (!isObject(input)) {
    return "";
  }
  if ((name === "Grep" || name === "Glob") && typeof input.pattern === "string") {
    const place = textOf(input.path) ?? textOf(input.glob);
    return withVisibleSigns(`${input.pattern}${place === null ? "" : ` · ${place}`}`.slice(0, 160));
  }
  const sent = sentFiles(name, input);
  if (sent !== null) {
    return withVisibleSigns(sent.files.map((file) => file.name).join(", ")).slice(0, 160);
  }
  const fields = (Object.hasOwn(SUMMARY_FIELDS, name) ? SUMMARY_FIELDS[name] : null) ?? Object.keys(input);
  for (const field of fields) {
    const value = input[field];
    if (typeof value === "string" && value.trim() !== "") {
      const lines = value.trim().split("\n");
      const line = lines[0] ?? "";
      const shown = withVisibleSigns(line.length > 160 ? `${line.slice(0, 159)}…` : line);
      return lines.length === 1 ? shown : `${shown} … (+${lines.length - 1})`;
    }
  }
  return "";
}

const numberOf = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;

const WHY_CHARS = 1000;

function endOfTurn(
  rows: readonly Row[],
  json: Json,
  retracted: ReadonlySet<number>,
): { readonly answer?: string; readonly why?: string } {
  let answer: string | undefined;
  for (let index = rows.length - 1; index >= 0 && answer === undefined; index--) {
    const row = rows[index];
    if ((row?.type === "user" && row.late !== true) || row?.type === "result") {
      break;
    }
    answer = row?.type === "assistant" && !retracted.has(row.seq) ? row.text : undefined;
  }
  const errors = Array.isArray(json.errors) ? json.errors.filter((text) => typeof text === "string") : [];
  const said = json.is_error === true ? withoutEscapes(textOf(json.result) ?? errors.join("\n")).trim() : "";
  const why = said === "" || said === answer?.trim() ? undefined : said.slice(0, WHY_CHARS);
  return { ...(answer === undefined ? {} : { answer }), ...(why === undefined ? {} : { why }) };
}

function brief({ result, local_command: command }: Json): boolean {
  return (
    typeof result !== "string" ||
    result === "" ||
    (typeof command === "string" && !result.trim().includes("\n"))
  );
}

const INTERRUPT_MARK = /^\[Request interrupted by user/;
const PROMPT_BLOCKED = /^UserPromptSubmit operation blocked by hook:\s*/;
const PROMPT_AGAIN = "\n\nOriginal prompt: ";
const COMPACT_SKIPPED = /^skipped:\s*/;

export interface InformedLine {
  readonly blocked: boolean;
  readonly kept: boolean;
  readonly text: string;
}

export function informedIn(json: Json): InformedLine | null {
  const content = withoutEscapes(textOf(json.content) ?? "").trim();
  if (content === "" || json.level === "info" || textOf(json.tool_use_id) !== null) {
    return null;
  }
  const outcome = isObject(json.prompt_submit_outcome) ? json.prompt_submit_outcome : null;
  if (json.prevent_continuation !== true || (outcome === null && !PROMPT_BLOCKED.test(content))) {
    return { blocked: false, kept: true, text: content };
  }
  const again = content.indexOf(PROMPT_AGAIN);
  const said = (again === -1 ? content : content.slice(0, again)).replace(PROMPT_BLOCKED, "");
  return {
    blocked: true,
    kept: outcome?.prompt_kept === true,
    text: withoutEscapes(textOf(outcome?.reason) ?? said).trim(),
  };
}

export interface Presented {
  readonly rows: readonly Row[];
  readonly resumed: boolean;
  readonly count: number;
  readonly first: ItemLike | undefined;
  readonly last: ItemLike | undefined;
  readonly tools: ReadonlyMap<string, number>;
  readonly blocks: ReadonlyMap<string, number>;
  readonly tasks: ReadonlyMap<string, string>;
  readonly requests: ReadonlyMap<string, number>;
  readonly waiting: ReadonlySet<string>;
  readonly sent: ReadonlyMap<string, number>;
  readonly inLine: ReadonlySet<string>;
  readonly untaken: ReadonlySet<string>;
  readonly late: ReadonlyMap<string, number>;
  readonly placed: ReadonlyMap<number, readonly number[]>;
  readonly server: ReadonlyMap<string, ServerCall>;
  readonly peers: ReadonlyMap<string, string>;
  readonly held: ReadonlyMap<string, number>;
  readonly said: readonly [string | null, string | null];
  readonly open: boolean;
  readonly spent: number | null;
  readonly retracted: ReadonlySet<number>;
}

function inReadingOrder({ rows, late, placed }: Pick<Presented, "rows" | "late" | "placed">): readonly Row[] {
  if (late.size + placed.size === 0) {
    return rows;
  }
  const below = [...late.values()].sort((a, b) => a - b);
  const away = new Set([...below, ...[...placed.values()].flat()]);
  const order: number[] = [];
  for (let index = 0; index <= rows.length; index++) {
    order.push(...(placed.get(index) ?? []), ...(away.has(index) ? [] : [index]));
  }
  return [...order, ...below].flatMap((index) => rows[index] ?? []);
}

export function shownRows(
  presented: Pick<Presented, "rows" | "retracted" | "late" | "placed">,
): readonly Row[] {
  const { retracted } = presented;
  const rows = inReadingOrder(presented);
  return retracted.size === 0 ? rows : rows.filter(({ seq }) => !retracted.has(seq));
}

interface ServerCall {
  readonly index: number;
  readonly name: string;
  readonly message: string | null;
}

const TRAIL_LIMIT = 40;
const STOPPED: ReadonlySet<string> = new Set(["stopped", "killed", "cancelled"]);
const FAILED: ReadonlySet<string> = new Set(["failed", "error"]);

function taskStatus(value: unknown): TaskStatus | null {
  if (typeof value !== "string") {
    return null;
  }
  if (value === "completed") {
    return "completed";
  }
  if (FAILED.has(value)) {
    return "failed";
  }
  if (STOPPED.has(value)) {
    return "stopped";
  }
  return value === "running" || value === "pending" ? "running" : null;
}

const textOf = (value: unknown): string | null =>
  typeof value === "string" && value.trim() !== "" ? value : null;

function reportOf(json: Json): string | null {
  const report = isObject(json.handback_report) ? textOf(json.handback_report.text) : null;
  return report !== null || json.handback === "send" || json.summary_ends_in_waiting_note === true
    ? report
    : textOf(json.summary);
}

function usageOf(value: unknown): Pick<TaskInfo, "tokens" | "tools" | "durationMs"> | null {
  if (!isObject(value)) {
    return null;
  }
  return {
    tokens: numberOf(value.total_tokens),
    tools: numberOf(value.tool_uses),
    durationMs: numberOf(value.duration_ms),
  };
}

const NEW_TASK: Omit<TaskInfo, "taskId"> = {
  background: false,
  status: "running",
  activity: null,
  tokens: null,
  tools: null,
  durationMs: null,
  summary: null,
  subagentType: null,
  prompt: null,
  startedAt: null,
  waiting: false,
};

export function growSteps(steps: AgentStep[], json: Json, seq: number): void {
  for (const [part, block] of blocks(json.message).entries()) {
    if (block.type === "tool_use" && typeof block.id === "string") {
      const name = typeof block.name === "string" ? block.name : "tool";
      const file = toolFile(name, block.input);
      steps.push({
        key: block.id,
        toolUseId: block.id,
        name,
        summary: toolSummary(name, block.input),
        ...(file === null ? {} : { file }),
        done: false,
        failed: false,
      });
    } else if (block.type === "tool_result" && typeof block.tool_use_id === "string") {
      const index = steps.findLastIndex((step) => step.toolUseId === block.tool_use_id);
      const step = steps[index];
      if (step !== undefined) {
        steps[index] = { ...step, done: true, failed: block.is_error === true };
      }
    } else if (json.type === "assistant" && (block.type === "text" || block.type === "thinking")) {
      const text = textOf(block[block.type]);
      if (text !== null) {
        steps.push({
          key: `${seq}.${part}`,
          toolUseId: "",
          name: block.type,
          summary: "",
          done: true,
          failed: false,
          text,
        });
      }
    }
  }
}

function continues(previous: Presented | null, items: readonly ItemLike[]): previous is Presented {
  return (
    previous !== null &&
    previous.count > 0 &&
    previous.count <= items.length &&
    items[0] === previous.first &&
    items[previous.count - 1] === previous.last
  );
}

export function presentMore(
  previous: Presented | null,
  items: readonly ItemLike[],
  whole = false,
): Presented {
  const resume = continues(previous, items);
  const rows: Row[] = resume ? previous.rows.slice() : [];
  const tools = resume ? new Map(previous.tools) : new Map<string, number>();
  const perMessage = resume ? new Map(previous.blocks) : new Map<string, number>();
  const tasks = resume ? new Map(previous.tasks) : new Map<string, string>();
  const requests = resume ? new Map(previous.requests) : new Map<string, number>();
  let waiting: ReadonlySet<string> = resume ? previous.waiting : new Set<string>();
  const sent = resume ? new Map(previous.sent) : new Map<string, number>();
  const inLine = resume ? new Set(previous.inLine) : new Set<string>();
  const untaken = resume ? new Set(previous.untaken) : new Set<string>();
  const late = resume ? new Map(previous.late) : new Map<string, number>();
  const placed = resume ? new Map(previous.placed) : new Map<number, readonly number[]>();
  const server = resume ? new Map(previous.server) : new Map<string, ServerCall>();
  const peers = resume ? new Map(previous.peers) : new Map<string, string>();
  const held = resume ? new Map(previous.held) : new Map<string, number>();
  let said: Presented["said"] = resume ? previous.said : [null, null];
  let open = resume ? previous.open : false;
  let spent = resume ? previous.spent : whole ? 0 : null;
  const retracted = resume ? new Set(previous.retracted) : new Set<number>();
  const retract = (uuids: unknown, before: number): void => {
    const wanted = new Set(Array.isArray(uuids) ? uuids : []);
    for (let index = before - 1; index >= 0 && wanted.size > 0; index--) {
      const past = items[index];
      if (past === undefined || past.kind === "result") {
        return;
      }
      if ((past.kind === "assistant" || past.kind === "user") && wanted.delete(parsedOf(past)?.uuid)) {
        retracted.add(past.seq);
      }
    }
  };
  const turnHas = (subtype: string): boolean => {
    for (let index = rows.length - 1; index >= 0; index--) {
      const row = rows[index];
      if (row === undefined || (row.type === "user" && row.late !== true) || row.type === "result") {
        return false;
      }
      if (row.type === "notice" && row.subtype === subtype) {
        return true;
      }
    }
    return false;
  };
  const stand = (uuid: string, state: MessageState | null): void => {
    const index = sent.get(uuid);
    const row = index === undefined ? undefined : rows[index];
    const first = untaken.delete(uuid);
    if (index !== undefined && row?.type === "user" && (first || (row.state ?? null) !== state)) {
      const { state: _before, untaken: _untaken, ...rest } = row;
      rows[index] = state === null ? rest : { ...rest, state };
    }
  };
  const takeAll = (): void => {
    for (const uuid of [...untaken]) {
      stand(uuid, null);
    }
  };
  const goBelow = (uuid: string): void => {
    const index = sent.get(uuid);
    const row = index === undefined ? undefined : rows[index];
    if (index !== undefined && row?.type === "user" && !late.has(uuid)) {
      late.set(uuid, index);
      rows[index] = { ...row, late: true };
    }
  };
  const settle = (uuid: string): void => {
    const index = late.get(uuid);
    const row = index === undefined ? undefined : rows[index];
    if (index !== undefined && row?.type === "user") {
      const { late: _late, ...rest } = row;
      late.delete(uuid);
      rows[index] = rest;
      if (index + 1 < rows.length) {
        placed.set(rows.length, [...(placed.get(rows.length) ?? []), index]);
      }
    }
  };
  const settleWhere = (over: (uuid: string, row: Row | undefined) => boolean): void => {
    for (const [uuid, index] of [...late]) {
      if (over(uuid, rows[index])) {
        settle(uuid);
      }
    }
  };
  const settleUnread = (): void =>
    settleWhere((_uuid, row) => row?.type === "user" && row.state === "unread");
  const settleSent = (): void => settleWhere((uuid) => !inLine.has(uuid));
  const openTurn = (): void => {
    if (!open) {
      open = true;
      for (const uuid of inLine) {
        stand(uuid, "queued");
        goBelow(uuid);
      }
    }
  };
  const moveInLine = (uuid: string | null, state: unknown): void => {
    if (uuid !== null && state === "started") {
      inLine.delete(uuid);
    }
    if (state === "started") {
      openTurn();
    }
    if (uuid === null) {
      return;
    }
    if (state === "queued") {
      inLine.add(uuid);
      if (open) {
        stand(uuid, "queued");
        goBelow(uuid);
      }
      return;
    }
    const unread = inLine.delete(uuid) && (state === "cancelled" || state === "discarded");
    stand(uuid, unread ? "unread" : null);
    if (!unread || !open) {
      settle(uuid);
    }
  };
  const lineNotice = (subtype: string | null, visible: boolean, data: Json | null): void => {
    if (subtype === "delivery_dropped") {
      for (const opId of Array.isArray(data?.opIds) ? data.opIds : []) {
        if (typeof opId === "string") {
          stand(opId, visible ? null : "unread");
          settle(opId);
        }
      }
    } else if (subtype === "delivery_failed") {
      takeAll();
      settleSent();
    } else if (subtype === "run_ended" || subtype === "forked") {
      takeAll();
      for (const uuid of inLine) {
        stand(uuid, "unread");
      }
      settleWhere(() => true);
      inLine.clear();
      open = false;
      cutServer();
      if (subtype === "forked") {
        leaveTasks();
      }
    }
  };
  const leaveTasks = (): void => {
    for (const [index, row] of rows.entries()) {
      if (row.type !== "tool") {
        continue;
      }
      const cut = row.result === null ? { cut: true } : {};
      if (row.task?.status === "running") {
        rows[index] = { ...row, ...cut, task: { ...row.task, status: "stopped", waiting: false } };
      } else if (row.result === null) {
        rows[index] = { ...row, ...cut };
      }
    }
  };
  const cutTurn = (): void => {
    for (let index = rows.length - 1; index >= 0; index--) {
      const row = rows[index];
      if (row === undefined || row.type === "result") {
        return;
      }
      if (row.type === "tool" && row.result === null && row.task?.background !== true) {
        const { task } = row;
        const over = task?.status === "running" ? { task: { ...task, status: "stopped" as const } } : {};
        rows[index] = { ...row, cut: true, ...over };
      }
    }
  };
  const cutServer = (isOver: (message: string | null) => boolean = () => true): void => {
    for (const [id, { index, message }] of [...server]) {
      if (isOver(message)) {
        server.delete(id);
        update(index, (row) => ({ ...row, cut: true }));
      }
    }
  };
  const askServer = (id: string, name: string, input: unknown, message: string | null, row: Row): void => {
    const [before, left] =
      [...server].find(
        ([, call]) => call.name === name && call.message !== message && call.message === said[0],
      ) ?? [];
    const index = left?.index ?? rows.length;
    if (before !== undefined && left !== undefined) {
      server.delete(before);
      tools.delete(before);
      update(index, (old) => ({ ...old, toolUseId: id, input }));
    } else {
      rows.push(row);
    }
    tools.set(id, index);
    server.set(id, { index, name, message });
  };
  const answerServer = (id: string, result: ToolResult, at: number): void => {
    const call = server.get(id);
    if (call !== undefined) {
      server.delete(id);
      update(call.index, (row) => ({
        ...row,
        result,
        ...(row.since === undefined ? {} : { tookMs: Math.max(0, at - row.since) }),
      }));
    }
  };
  const decide = (
    requestId: string | null,
    outcome: PermissionOutcome,
    said: Pick<Extract<Row, { type: "permission" }>, "answers" | "note" | "kept" | "mode"> = {
      answers: null,
      note: null,
      kept: false,
    },
  ): void => {
    const index = requestId === null ? undefined : requests.get(requestId);
    const row = index === undefined ? undefined : rows[index];
    if (index !== undefined && row?.type === "permission" && row.outcome === null) {
      rows[index] = { ...row, outcome, ...said };
    }
  };
  const agentLabel = (agentId: string | null): string | null => {
    if (agentId === null) {
      return null;
    }
    const toolUseId = tasks.get(agentId);
    const index = toolUseId === undefined ? undefined : tools.get(toolUseId);
    const row = index === undefined ? undefined : rows[index];
    return row?.type === "tool" && row.summary !== "" ? row.summary : "";
  };
  const agentCalled = (to: string): string | null => {
    if (tasks.has(to)) {
      return agentLabel(to);
    }
    const named = rows.some(
      (row) =>
        row.type === "tool" &&
        (row.name === "Agent" || row.name === "Task") &&
        isObject(row.input) &&
        row.input.name === to,
    );
    return named ? to : null;
  };
  const from = resume ? previous.count : 0;
  const update = (index: number, change: (row: Extract<Row, { type: "tool" }>) => Row): void => {
    const row = rows[index];
    if (row !== undefined && row.type === "tool") {
      rows[index] = change(row);
    }
  };
  const withTask = (
    toolUseId: string | null,
    taskId: string | null,
    change: (task: TaskInfo) => TaskInfo,
  ): boolean => {
    const id = toolUseId ?? (taskId === null ? undefined : tasks.get(taskId));
    const index = id === undefined ? undefined : tools.get(id);
    const row = index === undefined ? undefined : rows[index];
    if (index === undefined || row === undefined || row.type !== "tool") {
      return false;
    }
    const current = row.task ?? { ...NEW_TASK, taskId: taskId ?? "" };
    rows[index] = { ...row, task: change(current) };
    return true;
  };
  const taskEvent = (json: Json, subtype: string | null, item: ItemLike, key: string): void => {
    const taskId = textOf(json.task_id);
    const toolUseId = textOf(json.tool_use_id);
    if (subtype === "task_started") {
      if (taskId !== null && toolUseId !== null) {
        tasks.set(taskId, toolUseId);
      }
      withTask(toolUseId, taskId, (task) => ({
        ...task,
        taskId: taskId ?? task.taskId,
        background: json.is_backgrounded === true || task.background,
        status: "running",
        summary: null,
        subagentType: textOf(json.subagent_type) ?? task.subagentType,
        prompt: textOf(json.prompt) ?? task.prompt,
        startedAt: task.startedAt ?? item.ts,
        waiting: false,
      }));
      return;
    }
    if (subtype === "background_tasks_changed") {
      const next = new Set<string>();
      for (const id of Array.isArray(json.waiting_task_ids) ? json.waiting_task_ids : []) {
        if (typeof id === "string" && id !== "") {
          next.add(id);
        }
      }
      for (const id of new Set([...waiting, ...next])) {
        const now = next.has(id);
        if (waiting.has(id) !== now) {
          withTask(null, id, (task) => ({ ...task, waiting: now }));
        }
        if (now && !waiting.has(id)) {
          markWaiting(id);
        }
      }
      waiting = next;
      return;
    }
    if (subtype === "task_progress") {
      withTask(toolUseId, taskId, (task) => ({
        ...task,
        activity: textOf(json.description) ?? textOf(json.last_tool_name) ?? task.activity,
        ...(usageOf(json.usage) ?? {}),
      }));
      return;
    }
    if (subtype === "task_updated") {
      const patch = isObject(json.patch) ? json.patch : {};
      const status = taskStatus(patch.status);
      const moved = patch.is_backgrounded === true;
      if (status !== null || moved) {
        withTask(toolUseId, taskId, (task) => ({
          ...task,
          status: status ?? task.status,
          background: moved || task.background,
        }));
      }
      return;
    }
    if (subtype !== "task_notification") {
      return;
    }
    const status = taskStatus(json.status) ?? "completed";
    const summary = reportOf(json);
    const usage = usageOf(json.usage);
    let background = false;
    let description = "";
    const found = withTask(toolUseId, taskId, (task) => {
      background = task.background;
      return {
        ...task,
        status,
        activity: null,
        summary: summary ?? task.summary,
        ...(usage ?? {}),
        durationMs: usage?.durationMs ?? numberOf(json.duration_ms) ?? task.durationMs,
      };
    });
    if (found) {
      const index = tools.get(toolUseId ?? (taskId === null ? "" : (tasks.get(taskId) ?? "")));
      const row = index === undefined ? undefined : rows[index];
      description = row?.type === "tool" ? row.summary : "";
    }
    if (background && json.owned_by_subagent !== true) {
      rows.push({
        type: "notice",
        key,
        seq: item.seq,
        subtype: "task_done",
        data: { status, description, taskId },
      });
    }
  };
  const markWaiting = (taskId: string): void => {
    for (let index = rows.length - 1; index >= Math.max(0, rows.length - 40); index--) {
      const row = rows[index];
      if (
        row?.type === "notice" &&
        row.subtype === "task_done" &&
        isObject(row.data) &&
        row.data.taskId === taskId
      ) {
        rows[index] = { ...row, data: { ...row.data, status: "waiting" } };
        return;
      }
    }
  };
  const subStep = (parent: string, json: Json, seq: number): void => {
    const index = tools.get(parent);
    const row = index === undefined ? undefined : rows[index];
    if (index === undefined || row === undefined || row.type !== "tool") {
      return;
    }
    const trail = [...(row.trail ?? [])];
    growSteps(trail, json, seq);
    const over = trail.splice(0, Math.max(0, trail.length - TRAIL_LIMIT)).length;
    const earlier = (row.earlier ?? 0) + over;
    rows[index] = { ...row, steps: row.steps + 1, trail, ...(earlier === 0 ? {} : { earlier }) };
  };
  for (let at = from; at < items.length; at++) {
    const item = items[at];
    if (item === undefined) {
      continue;
    }
    const key = String(item.seq);
    if (item.kind === "user_input") {
      const json = parsedOf(item);
      const text = blocks(json?.message)
        .map((block) => (typeof block.text === "string" ? block.text : ""))
        .join("\n");
      const files = sentFilesOf(json);
      const id = typeof item.opId === "string" ? item.opId : null;
      if (id !== null) {
        sent.set(id, rows.length);
        untaken.add(id);
      }
      rows.push({
        type: "user",
        key: id === null ? key : userKey(id),
        seq: item.seq,
        at: item.ts,
        text,
        ...(files.length === 0 ? {} : { files }),
        ...(id === null ? {} : { untaken: true }),
      });
      if (id !== null && (open || late.size > 0)) {
        goBelow(id);
      }
      continue;
    }
    if (item.kind === "stderr") {
      rows.push({ type: "stderr", key, seq: item.seq, text: item.payload });
      continue;
    }
    if (item.kind === "notice") {
      lineNotice(item.subtype, item.visible, parsedOf(item));
    }
    if (item.kind === "notice" && !item.visible) {
      if (item.subtype === "permission_answer") {
        const data = parsedOf(item);
        const allowed = data?.allow === true;
        const mode = allowed ? textOf(data?.mode) : null;
        decide(textOf(data?.requestId), allowed ? "allowed" : "denied", {
          answers: allowed ? answersOf(data?.answers) : null,
          note: allowed ? null : textOf(data?.message),
          kept: allowed && data?.always === true,
          ...(mode === null ? {} : { mode }),
        });
      }
      continue;
    }
    if (item.kind === "notice") {
      rows.push({
        type: "notice",
        key,
        seq: item.seq,
        subtype: item.subtype ?? "",
        data: parsedOf(item),
      });
      continue;
    }
    const json = parsedOf(item);
    if (json === null) {
      rows.push({ type: "raw", key, seq: item.seq, kind: item.kind, text: item.payload });
      continue;
    }
    if (item.kind === "tool_progress") {
      continue;
    }
    const parent = typeof json.parent_tool_use_id === "string" ? json.parent_tool_use_id : null;
    if (item.lane === "sub" || parent !== null) {
      if (parent !== null) {
        subStep(parent, json, item.seq);
      }
      continue;
    }
    if (item.kind === "system") {
      const subtype = typeof json.subtype === "string" ? json.subtype : null;
      if (subtype?.startsWith("task_") === true || subtype === "background_tasks_changed") {
        taskEvent(json, subtype, item, key);
      } else if (subtype === "permission_denied") {
        const index = tools.get(textOf(json.tool_use_id) ?? "");
        if (index !== undefined) {
          const denied = { by: textOf(json.decision_reason_type), reason: textOf(json.decision_reason) };
          update(index, (row) => ({ ...row, denied }));
        }
      } else if (subtype === "compact_boundary") {
        const meta = isObject(json.compact_metadata) ? json.compact_metadata : {};
        rows.push({
          type: "compact",
          key,
          seq: item.seq,
          trigger: textOf(meta.trigger),
          before: numberOf(meta.pre_tokens),
          after: numberOf(meta.post_tokens),
        });
      } else if (subtype === "status" && json.compact_result === "failed") {
        const reason = withoutEscapes(textOf(json.compact_error) ?? "").replace(COMPACT_SKIPPED, "");
        rows.push({
          type: "notice",
          key,
          seq: item.seq,
          subtype: "compact_failed",
          data: { reason: reason.trim() },
        });
      } else if (subtype === "informational") {
        const informed = informedIn(json);
        if (informed !== null) {
          const { blocked, kept, text } = informed;
          const news = blocked ? null : mailNewsIn(text);
          rows.push({
            type: "notice",
            key,
            seq: item.seq,
            subtype: blocked ? "prompt_blocked" : news === null ? "claude_says" : "mail_news",
            data: blocked ? { reason: text, kept } : (news ?? { text }),
          });
        }
      } else if (subtype === "peer_message_hold") {
        const message = heldMessageIn(json);
        const index = message === null ? undefined : held.get(message.id);
        const row = index === undefined ? undefined : rows[index];
        if (index !== undefined && row?.type === "notice" && isObject(row.data)) {
          rows[index] = { ...row, data: { ...row.data, state: message?.state } };
        } else if (message !== null && message.state !== "released") {
          const { id, ...data } = message;
          held.set(id, rows.length);
          rows.push({ type: "notice", key, seq: item.seq, subtype: "peer_held", data });
        }
      } else if (subtype === "model_refusal_fallback" && json.direction === "retry") {
        retract(json.retracted_message_uuids, at);
        rows.push({
          type: "notice",
          key,
          seq: item.seq,
          subtype: "model_changed",
          data: {
            from: textOf(json.original_model),
            to: textOf(json.fallback_model),
            once: json.scope === "local",
            why: textOf(json.api_refusal_explanation),
          },
        });
      }
      continue;
    }
    if (item.kind === "command_lifecycle") {
      moveInLine(textOf(json.command_uuid), json.state);
      const source = textOf(json.wakeup_source);
      if (json.state === "started" && source !== null) {
        rows.push({ type: "notice", key, seq: item.seq, subtype: "wakeup", data: { source } });
      }
      continue;
    }
    if (item.kind === "assistant") {
      if (!open) {
        takeAll();
        settleSent();
      }
      settleUnread();
      openTurn();
      retract(json.supersedes, at);
      if (
        isObject(json.local_command_run) &&
        json.local_command_run.command === "compact" &&
        turnHas("compact_failed")
      ) {
        continue;
      }
      const message = isObject(json.message) && typeof json.message.id === "string" ? json.message.id : null;
      const first = message === null ? 0 : (perMessage.get(message) ?? 0);
      const content = blocks(json.message);
      const notes = Array.isArray(json.narration_block_indexes) ? json.narration_block_indexes : [];
      if (message !== null) {
        perMessage.set(message, first + content.length);
        said = message === said[1] ? said : [said[1], message];
        cutServer((asking) => !said.includes(asking));
      }
      content.forEach((block, part) => {
        const partKey = message === null ? `${key}.${part}` : `m:${message}:${first + part}`;
        if (block.type === "text" && typeof block.text === "string" && block.text.trim() !== "") {
          const signIn = signInText(json, block.text);
          rows.push(
            signIn === null
              ? { type: "assistant", key: partKey, seq: item.seq, text: block.text }
              : { type: "signin", key: partKey, seq: item.seq, text: signIn },
          );
        } else if (
          block.type === "thinking" &&
          typeof block.thinking === "string" &&
          block.thinking.trim() !== ""
        ) {
          rows.push({
            type: notes.includes(part) ? "assistant" : "thinking",
            key: partKey,
            seq: item.seq,
            text: block.thinking,
          });
        } else if (block.type === "tool_use" && typeof block.id === "string") {
          const name = typeof block.name === "string" ? block.name : "tool";
          tools.set(block.id, rows.length);
          rows.push({
            type: "tool",
            key: partKey,
            seq: item.seq,
            toolUseId: block.id,
            name,
            summary: toolSummary(name, block.input),
            input: block.input ?? null,
            result: null,
            steps: 0,
            ...(name === MAIL_TOOL ? { mail: mailOf(block.input, peers, agentCalled) } : {}),
          });
        } else if (block.type === "server_tool_use" && typeof block.id === "string") {
          const name = typeof block.name === "string" ? block.name : "tool";
          const input = block.input ?? null;
          askServer(block.id, name, input, message, {
            type: "tool",
            key: partKey,
            seq: item.seq,
            toolUseId: block.id,
            name,
            summary: toolSummary(name, input),
            input,
            result: null,
            since: item.ts,
            steps: 0,
          });
        } else if (typeof block.tool_use_id === "string") {
          answerServer(block.tool_use_id, serverResult(block.content), item.ts);
        }
      });
      continue;
    }
    if (item.kind === "user") {
      const peer = peerMessageIn(json);
      if (peer !== null) {
        const { address, from: sender, text } = peer;
        if (address !== null && sender !== null) {
          peers.set(address, sender);
        }
        rows.push({ type: "peer", key, seq: item.seq, at: item.ts, from: sender, text });
        continue;
      }
      if (json.isReplay === true || isObject(json.local_command_run)) {
        continue;
      }
      if (json.isSynthetic === true) {
        const text = blocks(json.message)
          .map((block) => (typeof block.text === "string" ? block.text : ""))
          .join("\n")
          .trim();
        if (text !== "") {
          rows.push({ type: "summary", key, seq: item.seq, text });
        }
        continue;
      }
      const parts = blocks(json.message);
      for (const block of parts) {
        if (block.type === "tool_result" && typeof block.tool_use_id === "string") {
          const index = tools.get(block.tool_use_id);
          if (index !== undefined) {
            update(index, (row) => {
              const text = stringOf(block.content);
              const mailed = row.mail === undefined ? null : sentIn(text);
              return {
                ...row,
                result: {
                  text: mailed?.said ?? readableResult(row.name, text),
                  isError: block.is_error === true || mailed?.ok === false,
                  ...picturesOf(block.content),
                  ...(parts.length === 1 ? { detail: json.tool_use_result } : {}),
                },
              };
            });
          }
        } else if (
          block.type === "text" &&
          typeof block.text === "string" &&
          block.text.trim() !== "" &&
          !INTERRUPT_MARK.test(block.text.trim())
        ) {
          rows.push({
            type: "notice",
            key,
            seq: item.seq,
            subtype: "claude_user_text",
            data: { text: block.text },
          });
        }
      }
      continue;
    }
    if (
      item.kind === "control_request" &&
      isObject(json.request) &&
      (json.request.subtype === "can_use_tool" || json.request.subtype === "elicitation")
    ) {
      const form = json.request.subtype === "elicitation";
      const toolName = form
        ? FORM_TOOL
        : typeof json.request.tool_name === "string"
          ? json.request.tool_name
          : "tool";
      const requestId = typeof json.request_id === "string" ? json.request_id : "";
      const reason = textOf(json.request.decision_reason);
      requests.set(requestId, rows.length);
      rows.push({
        type: "permission",
        key,
        seq: item.seq,
        requestId,
        toolName,
        summary: toolSummary(toolName, json.request.input),
        input: form ? json.request : (json.request.input ?? null),
        agent: agentLabel(textOf(json.request.agent_id)),
        reason: reason === null ? null : withVisibleSigns(withoutEscapes(reason)),
        offers: offersOf(suggestedUpdates(json.request)),
        outcome: null,
        kept: false,
        answers: null,
        note: null,
        ...(json.request.auto_mode_offered === true ? { auto: true } : {}),
      });
      continue;
    }
    if (item.kind === "control_cancel_request") {
      decide(textOf(json.request_id), "withdrawn");
      continue;
    }
    if (item.kind === "result") {
      open = false;
      takeAll();
      cutServer();
      cutTurn();
      const total = numberOf(json.total_cost_usd);
      const cost = total === null || spent === null ? null : total < spent ? total : total - spent;
      spent = total === null || total === 0 ? spent : total;
      const duration = numberOf(json.duration_ms);
      if (
        json.num_turns === 0 &&
        json.is_error !== true &&
        (turnHas("prompt_blocked") || turnHas("compact_failed") || (brief(json) && (duration ?? 0) < 1000))
      ) {
        settleUnread();
        continue;
      }
      rows.push({
        type: "result",
        key,
        seq: item.seq,
        ok: json.is_error !== true,
        durationMs: numberOf(json.duration_ms),
        costUsd: cost,
        reason: typeof json.terminal_reason === "string" ? json.terminal_reason : null,
        at: item.ts,
        ...endOfTurn(rows, json, retracted),
      });
      settleUnread();
      continue;
    }
    if (item.visible) {
      rows.push({ type: "raw", key, seq: item.seq, kind: item.kind, text: item.payload });
    }
  }
  return {
    rows,
    resumed: resume,
    count: items.length,
    first: items[0],
    last: items.at(-1),
    tools,
    blocks: perMessage,
    tasks,
    requests,
    waiting,
    sent,
    inLine,
    untaken,
    late,
    placed,
    server,
    peers,
    held,
    said,
    open,
    spent,
    retracted,
  };
}

export interface ApiRetry {
  readonly attempt: number;
  readonly most: number;
  readonly until: number;
  readonly status: number | null;
}

const GOES_ON: ReadonlySet<string> = new Set([
  "assistant",
  "user",
  "result",
  "notice/run_ended",
  "notice/anthropic_back",
]);

export function retryOf(items: readonly ItemLike[]): ApiRetry | null {
  const last = items.findLast(
    ({ kind, subtype }) =>
      GOES_ON.has(kind) ||
      GOES_ON.has(`${kind}/${subtype}`) ||
      (kind === "system" && subtype === "api_retry"),
  );
  const json = last?.subtype === "api_retry" && last.kind === "system" ? parsedOf(last) : null;
  const attempt = numberOf(json?.attempt);
  const most = numberOf(json?.max_retries);
  return last === undefined || attempt === null || most === null
    ? null
    : {
        attempt,
        most,
        until: last.ts + (numberOf(json?.retry_delay_ms) ?? 0),
        status: numberOf(json?.error_status),
      };
}

export function presentItems(items: readonly ItemLike[]): Row[] {
  return [...shownRows(presentMore(null, items, true))];
}
