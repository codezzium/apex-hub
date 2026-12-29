import {
  type AgentStep,
  type Changes,
  changesOf,
  type Denial,
  type FormValue,
  MAIL_TOOL,
  opOfKey,
  type Picture,
  questionsOf,
  type Row,
  type StepOutput,
  saysAll,
  sentFiles,
  type TaskInfo,
  type ToolRow,
  toolFile,
  toolLabel,
  withVisibleSigns,
} from "@apex-hub/core-transcript";
import {
  FILE_PROBLEMS,
  FORM_TOOL,
  filePath,
  PLAN_TOOL,
  type PlanMode,
  QUESTION_TOOL,
  type SentFile,
} from "@apex-hub/protocol";
import { type I18n, problemLine, problemText, reasonText, Tip } from "@apex-hub/web-kit";
import {
  ArrowUp,
  Bot,
  Brain,
  Check,
  CheckCheck,
  CircleCheck,
  CircleDot,
  CircleStop,
  CircleX,
  Eye,
  FileText,
  FolderSearch,
  Globe,
  Hourglass,
  Lightbulb,
  ListTodo,
  LoaderCircle,
  type LucideIcon,
  Mail,
  Minimize2,
  Pencil,
  Search,
  ShieldAlert,
  ShieldCheck,
  ShieldMinus,
  ShieldX,
  Square,
  SquareTerminal,
  Wrench,
  X,
} from "lucide-react";
import {
  type ComponentType,
  memo,
  type ReactNode,
  type SyntheticEvent,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { type AskedProps, PlanCard, QuestionCard } from "./asked";
import { ChangeCount, ChangedLines } from "./changed-lines";
import { fileSize } from "./files";
import { KeepLines } from "./keep-line";
import { LinkedText } from "./linked-text";
import { MailCard, SentMail } from "./mail-card";
import { DraftMarkdown, Markdown } from "./markdown";
import { AnswerActs, type MessageActions, MessageBar, MessageMenu } from "./message-menu";
import {
  type Fix,
  fixOf,
  gaveUpNext,
  type NoticeActions,
  NoticeCard,
  noticeReason,
  noticeText,
  reasonCard,
  sendAgain,
  unreachedOf,
} from "./notices";
import { modelName } from "./options";
import { SentFilesRow } from "./sent-files";
import type { TaskOutputProps } from "./task-output";
import { canMove, MoveButton, type ToBackground } from "./to-background";

const TOOL_ICONS: Readonly<Record<string, LucideIcon>> = {
  Bash: SquareTerminal,
  BashOutput: SquareTerminal,
  KillShell: SquareTerminal,
  Read: FileText,
  Write: Pencil,
  Edit: Pencil,
  MultiEdit: Pencil,
  NotebookEdit: Pencil,
  Grep: Search,
  Glob: FolderSearch,
  LS: FolderSearch,
  WebFetch: Globe,
  WebSearch: Globe,
  Task: Bot,
  Agent: Bot,
  Monitor: Eye,
  TodoWrite: ListTodo,
  Send: ArrowUp,
  [MAIL_TOOL]: Mail,
};

const iconOf = (tool: string): LucideIcon =>
  (Object.hasOwn(TOOL_ICONS, tool) ? TOOL_ICONS[tool] : undefined) ?? Wrench;

const AGENT_TOOLS: ReadonlySet<string> = new Set(["Agent", "Task"]);

function compactNumber(i18n: I18n, value: number): string {
  return new Intl.NumberFormat(i18n.locale, { notation: "compact", maximumFractionDigits: 1 }).format(value);
}

export function countLabel(i18n: I18n, key: string, n: number): string {
  return i18n.t(n === 1 ? `${key}.one` : `${key}.other`, { n });
}

function taskMeta(i18n: I18n, task: TaskInfo): string {
  const parts: string[] = [];
  if (task.tools !== null && task.tools > 0) {
    parts.push(countLabel(i18n, "chat.agent.tools", task.tools));
  }
  if (task.tokens !== null && task.tokens > 0) {
    parts.push(i18n.t("chat.agent.tokens", { n: compactNumber(i18n, task.tokens) }));
  }
  if (task.durationMs !== null && task.durationMs > 0) {
    parts.push(formatDuration(i18n, task.durationMs));
  }
  return parts.join(" · ");
}

interface ToolParts {
  readonly input: unknown;
  readonly summary: string;
  readonly changes: Changes | null;
  readonly result: ToolRow["result"];
  readonly denied?: Denial;
}

const toolChanges = (name: string, input: unknown, result: ToolRow["result"]): Changes | null =>
  result === null || result.isError ? null : changesOf(name, input, result.detail);

function ToolBody({ i18n, parts }: { readonly i18n: I18n; readonly parts: ToolParts }) {
  const { changes, result, denied } = parts;
  if (changes !== null) {
    return <ChangedLines i18n={i18n} path={subjectOf(parts, changes)} changes={changes} />;
  }
  const asked = askedText(parts.input);
  return (
    <div className="fold-body tool-body">
      {denied?.reason == null ? null : <p className="fold-note">{denied.reason}</p>}
      {asked === "" ? null : <pre className="code-block tool-asked">{asked}</pre>}
      {result === null ? null : result.text.trim() !== "" ? (
        <pre className="code-block tool-result">
          {result.text.length > LINKED_CHARS ? result.text : <LinkedText text={result.text} />}
        </pre>
      ) : result.pictures === undefined ? (
        <p className="fold-note">{i18n.t("chat.tool.empty")}</p>
      ) : null}
      {result?.pictures === undefined ? null : <Pictures i18n={i18n} pictures={result.pictures} />}
    </div>
  );
}

const TROUBLE_CHARS = 300;

export function firstTrouble(text: string): string {
  const lines = text
    .slice(0, 4000)
    .replace(/<\/?tool_use_error>/g, "")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");
  const [first = "", second] = lines;
  const shown = /^Exit code \d+$/.test(first) && second !== undefined ? `${first} · ${second}` : first;
  return shown.slice(0, TROUBLE_CHARS);
}

const LINKED_CHARS = 100_000;

interface StepLineProps {
  readonly step: AgentStep;
  readonly card: ToolRow;
  readonly i18n: I18n;
  readonly actions: RowActions;
}

const stepKey = (step: AgentStep): string => `step:${step.key}`;

const sameStep = (a: StepLineProps, b: StepLineProps): boolean =>
  a.step.key === b.step.key &&
  a.step.done === b.step.done &&
  a.step.failed === b.step.failed &&
  a.card.toolUseId === b.card.toolUseId &&
  a.i18n === b.i18n &&
  a.actions === b.actions;

const StepLine = memo(function StepLine({ step, card, i18n, actions }: StepLineProps) {
  const [open, setOpen] = useState(() => actions.isOpen?.(stepKey(step)) ?? false);
  const name = toolLabel(step.name);
  const Icon = iconOf(name);
  const toggle = (): void => {
    actions.setOpen?.(stepKey(step), !open);
    setOpen(!open);
  };
  const output =
    open && step.text === undefined ? (actions.stepOutput?.(card, step.toolUseId) ?? null) : null;
  if (step.text !== undefined && step.name === "text") {
    return (
      <li className="agent-said">
        <Markdown text={step.text} />
      </li>
    );
  }
  return (
    <li className="agent-step" data-done={step.done || undefined} data-failed={step.failed || undefined}>
      <div className="fold">
        <button type="button" className="fold-line" aria-expanded={open} onClick={toggle}>
          {step.text === undefined ? (
            <Icon className="icon-sm agent-step-ic" />
          ) : (
            <Brain className="icon-sm agent-step-ic" />
          )}
          <b>{step.text === undefined ? name : i18n.t("chat.thought")}</b>
          {step.summary === "" ? null : (
            <code className="agent-step-sum" data-path={step.file} title={step.file}>
              {step.summary}
            </code>
          )}
          {step.failed ? <CircleX className="icon-sm tone-bad" /> : null}
        </button>
        {open && step.text !== undefined ? <div className="fold-body thinking-body">{step.text}</div> : null}
        {output === null ? null : (
          <ToolBody
            i18n={i18n}
            parts={{
              ...output,
              summary: step.summary,
              changes: toolChanges(output.name, output.input, output.result),
            }}
          />
        )}
      </div>
    </li>
  );
}, sameStep);

const NO_STEPS: readonly AgentStep[] = [];

const REPORT_TOOL = "SubagentHandback";

function withoutReport(steps: readonly AgentStep[], report: string | null): readonly AgentStep[] {
  if (report === null) {
    return steps;
  }
  let end = steps.length;
  while (steps[end - 1]?.name === REPORT_TOOL) {
    end -= 1;
  }
  const last = steps[end - 1];
  if (last?.name === "text" && last.text?.trim() === report.trim()) {
    end -= 1;
  }
  return end === steps.length ? steps : steps.slice(0, end);
}

const ALL_STEPS = ":all";
const allStepsKey = (row: ToolRow): string => `${row.key}${ALL_STEPS}`;
export const cardOf = (key: string): string =>
  key.endsWith(ALL_STEPS) ? key.slice(0, -ALL_STEPS.length) : key;

function AgentSteps({
  row,
  i18n,
  actions,
  open,
}: {
  readonly row: ToolRow;
  readonly i18n: I18n;
  readonly actions: RowActions;
  readonly open: boolean;
}) {
  const allKey = allStepsKey(row);
  const earlier = row.earlier ?? 0;
  const [all, setAll] = useState(() => open && actions.isOpen?.(allKey) === true);
  const [first, setFirst] = useState(() => (open ? earlier : null));
  if (open !== (first !== null)) {
    setFirst(open ? earlier : null);
    setAll(false);
  }
  const start = all ? 0 : Math.min(first ?? earlier, earlier);
  const steps = useMemo(() => {
    const shown = start < earlier ? actions.agentSteps?.(row).slice(start) : undefined;
    return withoutReport(shown ?? row.trail ?? NO_STEPS, row.task?.summary ?? null);
  }, [row, actions, start, earlier]);
  if (steps.length === 0) {
    return null;
  }
  const toggle = (): void => {
    actions.onStay?.(allKey, !all);
    actions.setOpen?.(allKey, !all);
    setAll(!all);
    setFirst(earlier);
  };
  return (
    <>
      {actions.agentSteps !== undefined && (start > 0 || all) ? (
        <button type="button" className="agent-earlier" aria-expanded={all} onClick={toggle}>
          {all ? i18n.t("chat.agent.fewer") : countLabel(i18n, "chat.agent.earlier", start)}
        </button>
      ) : null}
      <ol className="agent-list" aria-label={i18n.t("chat.agent.steps")}>
        {steps.map((step) => (
          <StepLine key={step.key} step={step} card={row} i18n={i18n} actions={actions} />
        ))}
      </ol>
    </>
  );
}

export interface FoldProps {
  readonly open: boolean;
  readonly onToggle: (event: SyntheticEvent<HTMLDetailsElement>) => void;
}

type CardState = "running" | "waiting" | "completed" | "failed" | "stopped";

const CARD_ICONS: Readonly<Record<CardState, LucideIcon>> = {
  running: CircleDot,
  waiting: Hourglass,
  completed: CircleCheck,
  failed: CircleX,
  stopped: CircleStop,
};

export function formatElapsed(i18n: I18n, ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const tr = i18n.locale === "tr";
  if (seconds < 60) {
    return `${seconds} ${tr ? "sn" : "s"}`;
  }
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) {
    return tr ? `${minutes} dk ${seconds % 60} sn` : `${minutes}m ${seconds % 60}s`;
  }
  return tr
    ? `${Math.floor(minutes / 60)} sa ${minutes % 60} dk`
    : `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

export function useNow(on: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) {
      return;
    }
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [on]);
  return now;
}

function Ticker({ i18n, since }: { readonly i18n: I18n; readonly since: number }) {
  const passed = useNow(true) - since;
  return <time dateTime={`PT${Math.max(0, Math.floor(passed / 1000))}S`}>{formatElapsed(i18n, passed)}</time>;
}

function cardState(
  task: TaskInfo | undefined,
  result: { readonly isError: boolean } | null,
  live: boolean,
): CardState {
  const base: CardState =
    task?.status ?? (result === null ? "running" : result.isError ? "failed" : "completed");
  if (task?.waiting === true && (base === "running" || base === "completed")) {
    return live ? "waiting" : "stopped";
  }
  return base === "running" && !live ? "stopped" : base;
}

function inputField(input: unknown, name: string): string | null {
  const value = field(input, name);
  return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
}

const NOTICED_AFTER_MS = 3000;

function CommandTime({ row, i18n }: { readonly row: ToolRow; readonly i18n: I18n }) {
  const startedAt = row.task?.startedAt ?? null;
  const since = startedAt === null ? null : startedAt - NOTICED_AFTER_MS;
  const running = row.result === null;
  if (running) {
    return since === null || row.cut === true ? null : (
      <span className="fold-meta tool-time" data-running>
        <Ticker i18n={i18n} since={since} />
      </span>
    );
  }
  const took = row.task?.durationMs ?? null;
  return since === null || took === null || took <= 0 ? null : (
    <span className="fold-meta tool-time">{formatDuration(i18n, took)}</span>
  );
}

function hasCard(row: ToolRow): boolean {
  return (
    AGENT_TOOLS.has(row.name) ||
    row.task?.background === true ||
    typeof field(row.result?.detail, "backgroundTaskId") === "string" ||
    (field(row.input, "run_in_background") === true && (row.result === null || row.result.isError))
  );
}

function TaskCard({
  row,
  i18n,
  actions,
  slot,
  fold,
}: {
  readonly row: ToolRow;
  readonly i18n: I18n;
  readonly actions: RowActions;
  readonly slot: Readonly<Record<string, unknown>>;
  readonly fold: (key: string) => FoldProps;
}) {
  const agent = AGENT_TOOLS.has(row.name);
  const task = row.task;
  const state = cardState(task, row.result, actions.live !== false && row.cut !== true);
  const head = fold(row.key);
  const [open, setOpen] = useState(head.open);
  const onToggle = (event: SyntheticEvent<HTMLDetailsElement>): void => {
    head.onToggle(event);
    const now = event.currentTarget.open;
    if (now !== open && !(now && agent)) {
      actions.onStay?.(row.key, now);
    }
    setOpen(now);
    if (!now) {
      actions.setOpen?.(allStepsKey(row), false);
      actions.onStay?.(allStepsKey(row), false);
    }
  };
  const Icon = iconOf(row.name);
  const StateIcon = CARD_ICONS[state];
  const title = agent
    ? row.summary === ""
      ? (task?.subagentType ?? row.name)
      : row.summary
    : (inputField(row.input, "description") ?? row.summary);
  const sub: string[] = [];
  if (agent) {
    sub.push(task?.subagentType ?? i18n.t("chat.agent.kind"));
  } else if (row.summary !== "" && row.summary !== title) {
    sub.push(row.summary);
  }
  if (task?.background === true) {
    sub.push(i18n.t("chat.agent.background"));
  }
  if (row.denied !== undefined) {
    sub.push(deniedText(i18n, row.denied));
  } else if (state === "running" && task?.activity != null) {
    sub.push(task.activity);
  } else if (task !== undefined && state !== "running") {
    const meta = taskMeta(i18n, { ...task, durationMs: null });
    if (meta !== "") {
      sub.push(meta);
    }
  }
  const since = task?.startedAt ?? null;
  const asked = !agent && task === undefined && row.result === null;
  const failure = agent && row.result?.isError === true && task?.summary == null ? row.result.text : "";
  const onMove = canMove(row, actions.live) ? actions.onBackground : undefined;
  return (
    <li
      className={agent ? "ev ev-step ev-agent" : "ev ev-step ev-task"}
      {...slot}
      data-task={state}
      data-failed={state === "failed" || undefined}
      data-movable={onMove !== undefined || undefined}
    >
      <details className="fold agent" open={head.open} onToggle={onToggle}>
        <summary className="fold-line agent-head">
          <span className="agent-badge">
            <Icon className="icon-sm" />
          </span>
          <span className="agent-titles">
            <span className="agent-title">{title}</span>
            {sub.length === 0 ? null : <span className="agent-sub">{sub.join(" · ")}</span>}
          </span>
          <span className="agent-state">
            {asked ? null : (
              <>
                <StateIcon className="icon-sm agent-state-ic" />
                <span>{i18n.t(`chat.agent.${state}`)}</span>
              </>
            )}
            {state === "running" && since !== null ? (
              <span className="agent-time">
                <Ticker i18n={i18n} since={since} />
              </span>
            ) : state !== "running" &&
              state !== "waiting" &&
              task?.durationMs != null &&
              task.durationMs > 0 ? (
              <span className="agent-time">{formatDuration(i18n, task.durationMs)}</span>
            ) : null}
          </span>
        </summary>
        <div className="fold-body agent-body">
          {task?.prompt != null ? (
            <details className="agent-task">
              <summary>{i18n.t("chat.agent.task")}</summary>
              <p className="agent-prompt">{task.prompt}</p>
            </details>
          ) : null}
          <AgentSteps row={row} i18n={i18n} actions={actions} open={open} />
          {agent ? null : <ToolBody i18n={i18n} parts={{ ...row, changes: null }} />}
          {agent ||
          !open ||
          actions.outputs === undefined ||
          task === undefined ||
          task.taskId === "" ? null : (
            <actions.outputs.View
              port={actions.outputs.port}
              sessionId={actions.outputs.sessionId}
              i18n={i18n}
              taskId={task.taskId}
              running={state === "running"}
            />
          )}
          {!agent || row.denied?.reason == null ? null : <p className="fold-note">{row.denied.reason}</p>}
          {failure.trim() === "" ? null : <pre className="code-block tool-result">{failure}</pre>}
          {task?.summary != null && task.summary !== title ? (
            <div className="agent-report">
              <p className="agent-report-t">{i18n.t(agent ? "chat.agent.report" : "chat.task.report")}</p>
              {agent ? <Markdown text={task.summary} /> : <p>{task.summary}</p>}
            </div>
          ) : null}
        </div>
      </details>
      {onMove === undefined ? null : <MoveButton i18n={i18n} toolUseId={row.toolUseId} onMove={onMove} />}
    </li>
  );
}

export interface OutputPlace extends Pick<TaskOutputProps, "port" | "sessionId"> {
  readonly View: ComponentType<TaskOutputProps>;
}

const OUTCOME_ICONS = { allowed: ShieldCheck, denied: ShieldX, withdrawn: ShieldMinus } as const;

function RequestCard(props: AskedProps) {
  const { row } = props;
  const questions = useMemo(
    () => (row.toolName === QUESTION_TOOL ? questionsOf(row.input) : []),
    [row.toolName, row.input],
  );
  if (questions.length > 0) {
    return <QuestionCard {...props} questions={questions} />;
  }
  if (row.toolName === FORM_TOOL) {
    const Form = props.actions.formCard;
    return Form === undefined ? null : <Form {...props} />;
  }
  return row.toolName === PLAN_TOOL ? <PlanCard {...props} /> : <PermissionCard {...props} />;
}

const LONGEST_PATH = 4096;

function subjectOf(
  row: { readonly input: unknown; readonly summary: string },
  changes: Changes | null,
): string {
  const path = field(row.input, "file_path");
  return changes !== null && typeof path === "string"
    ? withVisibleSigns(path.slice(0, LONGEST_PATH))
    : row.summary;
}

function PermissionCard({ row, i18n, actions, slot, fold, asking }: AskedProps) {
  const [sent, setSent] = useState<"allowed" | "kept" | "denied" | null>(null);
  const keepId = useId();
  const changes = changesOf(row.toolName, row.input);
  const subject = subjectOf(row, changes);
  const everywhere = String(field(row.input, "replace_all")) === "true";
  const open = row.outcome === null && (actions.pending.has(row.requestId) || asking === "open");
  if (!open && row.outcome === null && sent === null && asking === "unknown") {
    return null;
  }
  if (!open) {
    const outcome = row.outcome ?? (sent === null ? "withdrawn" : sent === "kept" ? "allowed" : sent);
    const kept = row.outcome === null ? sent === "kept" : row.kept;
    const OutcomeIcon = OUTCOME_ICONS[outcome];
    return (
      <li className="ev ev-step ev-perm-done" {...slot} data-outcome={outcome}>
        <details className="fold" {...fold(row.key)}>
          <summary className="fold-line">
            <OutcomeIcon className="icon-sm perm-done-ic" />
            <b>{i18n.t(`chat.permission.${kept ? "kept" : outcome}`, { tool: row.toolName })}</b>
            {subject === "" ? null : <code>{subject}</code>}
            {changes === null || everywhere || row.toolName === "Write" ? null : (
              <ChangeCount changes={changes} />
            )}
          </summary>
          {changes === null ? (
            <pre className="code-block fold-body">{inputText(row.input)}</pre>
          ) : (
            <ChangedLines i18n={i18n} path={subject} changes={changes} everywhere={everywhere} />
          )}
          {kept ? (
            <div className="fold-body">
              <KeepLines i18n={i18n} offers={row.offers} folder={actions.folder} />
            </div>
          ) : null}
        </details>
      </li>
    );
  }
  const offers =
    actions.planning === true && row.offers.some(({ type }) => type === "edits") ? [] : row.offers;
  const answer = (choice: "allowed" | "kept" | "denied"): void => {
    setSent(choice);
    Promise.resolve(
      choice === "kept"
        ? actions.onAnswer(row.requestId, true, { always: true })
        : actions.onAnswer(row.requestId, choice === "allowed"),
    ).catch(() => setSent(null));
  };
  return (
    <li className="ev ev-perm" {...slot}>
      <div className="perm" data-open>
        <ShieldAlert className="icon perm-icon" />
        <div className="perm-main">
          <h2>
            {row.agent === null
              ? i18n.t("chat.permission.title", { tool: row.toolName })
              : i18n.t("chat.permission.agentTitle", {
                  tool: row.toolName,
                  agent: row.agent === "" ? i18n.t("chat.agent.kind") : row.agent,
                })}
          </h2>
          {subject === "" ? null : <p className="perm-t">{subject}</p>}
          {row.reason === null ? null : <p className="perm-why">{row.reason}</p>}
          {changes === null ? null : (
            <ChangedLines i18n={i18n} path={subject} changes={changes} everywhere={everywhere} />
          )}
          {changes === null || changes.cut ? (
            <details {...fold(row.key, !saysAll(row.toolName, row.input))}>
              <summary>{i18n.t("chat.permission.details")}</summary>
              <pre className="code-block">{inputText(row.input)}</pre>
            </details>
          ) : null}
          <KeepLines id={keepId} i18n={i18n} offers={offers} folder={actions.folder} />
          <div className="perm-actions">
            {row.toolName === QUESTION_TOOL ? null : (
              <button
                type="button"
                className="btn btn-primary"
                disabled={sent !== null}
                onClick={() => answer("allowed")}
              >
                <Check className="icon-sm" />
                {i18n.t("chat.permission.allow")}
              </button>
            )}
            {offers.length === 0 ? null : (
              <button
                type="button"
                aria-describedby={keepId}
                className="btn btn-outline"
                disabled={sent !== null}
                onClick={() => answer("kept")}
              >
                <CheckCheck className="icon-sm" />
                {i18n.t("chat.permission.allowKeep")}
              </button>
            )}
            <button
              type="button"
              className="btn btn-outline"
              disabled={sent !== null}
              onClick={() => answer("denied")}
            >
              <X className="icon-sm" />
              {i18n.t(row.toolName === QUESTION_TOOL ? "chat.ask.skip" : "chat.permission.deny")}
            </button>
          </div>
        </div>
      </div>
    </li>
  );
}

export function formatDuration(i18n: I18n, ms: number): string {
  const seconds = ms / 1000;
  const format = new Intl.NumberFormat(i18n.locale, { maximumFractionDigits: seconds < 10 ? 1 : 0 });
  if (seconds < 60) {
    return `${format.format(seconds)} ${i18n.locale === "tr" ? "sn" : "s"}`;
  }
  const minutes = Math.floor(seconds / 60);
  const rest = Math.round(seconds % 60);
  return i18n.locale === "tr" ? `${minutes} dk ${rest} sn` : `${minutes}m ${rest}s`;
}

export function formatCost(i18n: I18n, usd: number): string {
  return new Intl.NumberFormat(i18n.locale, {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 2,
    maximumFractionDigits: usd < 1 ? 3 : 2,
  }).format(usd);
}

export interface AnswerDetail {
  readonly message?: string;
  readonly answers?: Readonly<Record<string, string>>;
  readonly always?: boolean;
  readonly mode?: PlanMode;
  readonly form?: Readonly<Record<string, FormValue>>;
}

export type AnswerRequest = (
  requestId: string,
  allow: boolean,
  detail?: AnswerDetail,
) => void | Promise<void>;

export interface RowActions extends NoticeActions, MessageActions {
  readonly pending: ReadonlySet<string>;
  readonly live?: boolean;
  readonly onAnswer: AnswerRequest;
  readonly accountName?: (id: string | null) => string | null;
  readonly folder?: string;
  readonly planning?: boolean;
  readonly outputs?: OutputPlace | undefined;
  readonly isOpen?: (key: string) => boolean | undefined;
  readonly setOpen?: (key: string, open: boolean) => void;
  readonly agentSteps?: (card: ToolRow) => readonly AgentStep[];
  readonly stepOutput?: (card: ToolRow, stepId: string) => StepOutput | null;
  readonly onStay?: (key: string, open: boolean) => void;
  readonly onBackground?: ToBackground | undefined;
  readonly formCard?: ComponentType<AskedProps> | undefined;
}

export type Asking = "open" | "unknown";

export type RowGap = "row" | "step";

export const STEP_ROWS: ReadonlySet<Row["type"]> = new Set(["thinking", "tool", "summary", "stderr", "raw"]);

export function formatMoment(i18n: I18n, at: number, now = Date.now()): string {
  const date = new Date(at);
  const sameDay = new Date(now).toDateString() === date.toDateString();
  return new Intl.DateTimeFormat(
    i18n.locale,
    sameDay
      ? { hour: "2-digit", minute: "2-digit" }
      : { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" },
  ).format(date);
}

function field(data: unknown, name: string): unknown {
  return typeof data === "object" && data !== null ? Reflect.get(data, name) : undefined;
}

function idOrNull(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

function inputText(input: unknown): string {
  if (input === null || input === undefined) {
    return "";
  }
  return withVisibleSigns(typeof input === "string" ? input : JSON.stringify(input, null, 2));
}

const ASKING_TOOLS: ReadonlySet<string> = new Set([QUESTION_TOOL, PLAN_TOOL]);

export function withoutAskingTools(rows: Row[]): Row[] {
  if (!rows.some((row) => row.type === "tool" && ASKING_TOOLS.has(row.name))) {
    return rows;
  }
  const cards = new Map<string, number>();
  const shown: Row[] = [];
  for (const row of [...rows].reverse()) {
    if (row.type === "permission" && row.agent === null) {
      cards.set(row.toolName, (cards.get(row.toolName) ?? 0) + 1);
    }
    if (row.type === "tool" && ASKING_TOOLS.has(row.name)) {
      const left = cards.get(row.name) ?? 0;
      if (left > 0 || row.result === null) {
        cards.set(row.name, Math.max(0, left - 1));
        continue;
      }
    }
    shown.push(row);
  }
  return shown.reverse();
}

type AccountName = (id: string | null) => string;

const timeOf = (i18n: I18n, value: unknown): string =>
  typeof value === "number" ? formatMoment(i18n, value) : "?";

function whyUndelivered(
  i18n: I18n,
  data: unknown,
  member = false,
): { readonly why: string; readonly next: string | undefined; readonly fix: Fix | undefined } {
  const problem = FILE_PROBLEMS.find((known) => known === field(data, "problem"));
  const file = field(data, "file");
  if (problem !== undefined && typeof file === "string") {
    const why = i18n.t(`chat.files.problem.${problem}`, { name: file });
    return { why, next: undefined, fix: fixOf(problem) };
  }
  const reason = noticeReason(data);
  if (reason === null) {
    const { why, next } = problemText(i18n, { code: field(data, "code") });
    return { why, next, fix: undefined };
  }
  const { why, next } = noticeText(i18n, reason, member);
  return { why, next: gaveUpNext(i18n, reason, next), fix: fixOf(reason.problem) };
}

const WAITED: ReadonlySet<string> = new Set([
  "claude_missing",
  "machine_away",
  "machine_lost",
  "machine_refused_key",
  "machine_key_changed",
  "machine_key_unknown",
]);

function waitedText(i18n: I18n, data: unknown): string {
  const reason = noticeReason(data);
  const machine = reason?.params?.machine;
  return reason !== null && machine !== undefined && WAITED.has(reason.problem)
    ? i18n.t(`chat.waited.${reason.problem}`, { machine })
    : i18n.t("chat.waited");
}

function droppedText(i18n: I18n, data: unknown, open: boolean): string {
  const because = field(data, "because");
  if (because !== "stopped" && because !== "taken_back") {
    return i18n.t("chat.notice.deliveryDropped");
  }
  const machine = unreachedOf(data)?.params?.machine;
  const said =
    open && because === "stopped" && machine !== undefined
      ? i18n.t("chat.notice.takenBackAway", { machine })
      : i18n.t("chat.notice.takenBack");
  return field(data, "files") === true ? `${said} ${i18n.t("chat.notice.addFilesAgain")}` : said;
}

function noticeCard(
  i18n: I18n,
  { subtype, data }: Extract<Row, { type: "notice" }>,
  accountName: AccountName,
  actions: NoticeActions,
): ReactNode {
  const { onFix } = actions;
  const reason = noticeReason(data);
  const said = field(data, "said");
  const details = typeof said === "string" ? said : undefined;
  switch (subtype) {
    case "delivery_retry":
      return reason === null ? null : reasonCard(i18n, reason, "waits", actions, details);
    case "sign_in_needed":
      return reason === null ? null : reasonCard(i18n, reason, "resend", actions, details);
    case "delivery_failed": {
      const { why, next, fix } = whyUndelivered(i18n, data, actions.member);
      return (
        <NoticeCard
          i18n={i18n}
          title={i18n.t("chat.notice.undelivered")}
          text={`${why} ${sendAgain(i18n, next)}`}
          fix={fix}
          details={details}
          onFix={onFix}
        />
      );
    }
    case "accounts_exhausted":
      return (
        <NoticeCard
          i18n={i18n}
          title={i18n.t("chat.limit.title")}
          text={i18n.t("chat.limit.goesOn", { time: timeOf(i18n, field(data, "resumeAt")) })}
          fix="addAccount"
          onFix={onFix}
        />
      );
    case "account_limited":
      return (
        <NoticeCard
          i18n={i18n}
          title={
            field(data, "account") === null
              ? i18n.t("chat.limit.machine")
              : i18n.t("chat.limit.one", { name: accountName(idOrNull(field(data, "account"))) })
          }
          text={i18n.t("chat.limit.resend", { time: timeOf(i18n, field(data, "resetsAt")) })}
          fix="addAccount"
          onFix={onFix}
        />
      );
    case "prompt_blocked":
      return (
        <NoticeCard
          i18n={i18n}
          title={i18n.t("chat.notice.blocked")}
          {...reasonGiven(field(data, "reason"))}
          text={i18n.t(field(data, "kept") === true ? "chat.notice.blockedKept" : "chat.notice.blockedNext")}
        />
      );
    case "compact_failed":
      return (
        <NoticeCard
          i18n={i18n}
          title={i18n.t("chat.compact.failed")}
          {...reasonGiven(field(data, "reason"))}
          text={i18n.t("chat.compact.failedNext")}
        />
      );
    case "peer_held": {
      const state = field(data, "state");
      return state === "released" ? null : (
        <NoticeCard
          i18n={i18n}
          title={i18n.t(state === "dropped" ? "chat.mail.dropped" : "chat.mail.held", {
            name: idOrNull(field(data, "from")) ?? i18n.t("chat.mail.someone"),
          })}
          text={i18n.t(field(data, "modes") === true ? "chat.mail.heldNext" : "chat.mail.heldRule")}
        />
      );
    }
    case "model_changed": {
      const from = modelOf(field(data, "from"));
      const to = modelOf(field(data, "to"));
      const once = field(data, "once") === true;
      return (
        <NoticeCard
          i18n={i18n}
          title={i18n.t(once ? "chat.model.once" : "chat.model.changed", { to })}
          {...reasonGiven(field(data, "why"))}
          text={i18n.t(once ? "chat.model.onceNext" : "chat.model.changedNext", { from, to })}
        />
      );
    }
    default:
      return null;
  }
}

const STANDING: ReadonlySet<string> = new Set([
  "prompt_blocked",
  "compact_failed",
  "model_changed",
  "peer_held",
]);
const REASON_CHARS = 400;

function reasonGiven(value: unknown): { readonly said: string; readonly details?: string } {
  const reason = typeof value === "string" ? value.trim() : "";
  return reason.length <= REASON_CHARS
    ? { said: reason }
    : { said: `${reason.slice(0, REASON_CHARS).trimEnd()}…`, details: reason };
}

function modelOf(value: unknown): string {
  return typeof value === "string"
    ? modelName({ value, resolved: value, label: value, efforts: [] })
    : "Claude";
}

const INTERRUPT_MARK = /^\[Request interrupted by user/;

export function noticeLabel(
  i18n: I18n,
  subtype: string,
  data: unknown,
  accountName: AccountName = () => i18n.t("chat.account.unknown"),
  open = false,
): string | null {
  if (subtype === "run_ended") {
    const reason = field(data, "reason");
    return i18n.t(
      reason === "secret" ? "chat.notice.noToken" : reason === "idle" ? "chat.run.idle" : "chat.run.ended",
    );
  }
  if (subtype === "account_limited") {
    const window = field(data, "window");
    const resetsAt = field(data, "resetsAt");
    const own = field(data, "account") === null;
    return i18n.t(own ? "chat.notice.limitedMachine" : "chat.notice.limited", {
      name: accountName(idOrNull(field(data, "account"))),
      window: window === "five_hour" || window === "seven_day" ? i18n.t(`chat.window.${window}`) : "",
      time: typeof resetsAt === "number" ? formatMoment(i18n, resetsAt) : "?",
    });
  }
  if (subtype === "account_switch") {
    const reason = field(data, "reason");
    const name = accountName(idOrNull(field(data, "to")));
    if (reason === "refused") {
      return i18n.t("chat.notice.switchRefused", { bad: accountName(idOrNull(field(data, "from"))), name });
    }
    return i18n.t(reason === "limit" ? "chat.notice.switchLimit" : "chat.notice.switchOrder", { name });
  }
  if (subtype === "accounts_exhausted") {
    const resumeAt = field(data, "resumeAt");
    return i18n.t("chat.notice.exhausted", {
      time: typeof resumeAt === "number" ? formatMoment(i18n, resumeAt) : "?",
    });
  }
  if (subtype === "limit_resume") {
    return i18n.t("chat.notice.resumed");
  }
  if (subtype === "limit_resume_failed") {
    const reason = noticeReason(data);
    const { why } =
      reason === null ? problemText(i18n, { code: field(data, "code") }) : reasonText(i18n, reason);
    return i18n.t(
      field(data, "refused") === true ? "chat.notice.takeoverFailed" : "chat.notice.resumeFailed",
      { why },
    );
  }
  if (subtype === "delivery_dropped") {
    return droppedText(i18n, data, open);
  }
  if (subtype === "mode_refused") {
    const nameOf = (mode: unknown): string =>
      typeof mode === "string" && i18n.has(`chat.mode.${mode}`) ? i18n.t(`chat.mode.${mode}`) : "?";
    return i18n.t("chat.notice.modeRefused", {
      mode: nameOf(field(data, "mode")),
      now: nameOf(field(data, "now")),
    });
  }
  if (subtype === "delivery_retry") {
    return field(data, "gone") === true ? waitedText(i18n, data) : null;
  }
  if (subtype === "delivery_failed") {
    const { why, next } = whyUndelivered(i18n, data);
    return `${i18n.t("chat.notice.undelivered")} ${why} ${sendAgain(i18n, next)}`;
  }
  if (subtype === "sign_in_needed" || subtype === "work_cut") {
    const reason = noticeReason(data);
    return reason === null
      ? null
      : subtype === "work_cut"
        ? reasonText(i18n, reason).why
        : problemLine(reasonText(i18n, reason));
  }
  if (subtype === "task_done") {
    const status = field(data, "status");
    const name = field(data, "description");
    return i18n.t(
      status === "failed"
        ? "chat.notice.taskFailed"
        : status === "stopped"
          ? "chat.notice.taskStopped"
          : status === "waiting"
            ? "chat.notice.taskWaiting"
            : "chat.notice.taskDone",
      { name: typeof name === "string" && name !== "" ? name : "?" },
    );
  }
  if (subtype === "outside" || subtype === "brought") {
    const [n, from, to] = [field(data, "messages"), field(data, "from"), field(data, "to")];
    const count = typeof n === "number" ? n : 0;
    const said = i18n.t(`chat.notice.${subtype}.${count === 1 ? "one" : "other"}`, { n: count });
    if (typeof from !== "number" || typeof to !== "number") {
      return said;
    }
    const [first, last] = [formatMoment(i18n, from), formatMoment(i18n, to)];
    const line = `${said} · ${first === last ? first : `${first} – ${last}`}`;
    return field(data, "older") === true ? `${line} · ${i18n.t("chat.notice.brought.older")}` : line;
  }
  if (subtype === "forked") {
    const title = field(data, "title");
    const from =
      typeof title === "string" && title !== ""
        ? i18n.t("chat.notice.forkedFrom", { title })
        : i18n.t("chat.notice.forked");
    return field(data, "files") === true ? `${from} ${i18n.t("chat.notice.addFilesAgain")}` : from;
  }
  if (subtype === "rewound") {
    const count = (name: string): number => {
      const value: unknown = typeof data === "object" && data !== null ? Reflect.get(data, name) : null;
      return typeof value === "number" ? value : 0;
    };
    const n = count("files");
    const left = count("left");
    const back = i18n.t(n === 1 ? "chat.notice.rewound.one" : "chat.notice.rewound.other", { n });
    return left === 0 ? back : `${back} ${i18n.t("chat.notice.rewound.left", { n: left })}`;
  }
  if (subtype === "wakeup") {
    return i18n.t(field(data, "source") === "loop_wakeup" ? "chat.notice.loopWakeup" : "chat.notice.wakeup");
  }
  if (subtype === "mail_news") {
    const name = idOrNull(field(data, "to")) ?? i18n.t("chat.mail.someone");
    return i18n.t(`chat.mail.news.${idOrNull(field(data, "state"))}`, { name });
  }
  if (subtype === "claude_says") {
    return reasonGiven(field(data, "text")).said;
  }
  if (subtype === "claude_user_text") {
    const text: unknown = typeof data === "object" && data !== null ? Reflect.get(data, "text") : null;
    return typeof text !== "string" || text.trim() === "" || INTERRUPT_MARK.test(text.trim())
      ? null
      : text.trim();
  }
  return null;
}

const NO_FILES: readonly SentFile[] = [];

function SentFiles({
  i18n,
  files,
  menu = null,
}: {
  readonly i18n: I18n;
  readonly files: readonly SentFile[];
  readonly menu?: ReactNode;
}) {
  if (files.length === 0) {
    return null;
  }
  return (
    <ul className="files files-sent" aria-label={i18n.t("chat.files.sent")}>
      {files.map((file, index) => (
        <li key={file.id}>
          {index === 0 ? menu : null}
          {file.image ? (
            <Tip label={file.name}>
              <a
                className="file-tile"
                data-key={file.id}
                data-picture={file.name}
                href={filePath(file.id)}
                target="_blank"
                rel="noreferrer"
                draggable={false}
              >
                <img src={filePath(file.id)} alt={file.name} draggable={false} />
              </a>
            </Tip>
          ) : (
            <Tip label={file.name}>
              <a className="file" data-key={file.id} href={filePath(file.id)} download={file.name}>
                <span className="file-pic">
                  <FileText className="icon-sm" />
                </span>
                <span className="file-text">
                  <span className="file-name">{file.name}</span>
                  <small className="file-note">{fileSize(i18n, file.size)}</small>
                </span>
              </a>
            </Tip>
          )}
        </li>
      ))}
    </ul>
  );
}

const GOING_MS = 3000;

function LineMark({
  row,
  i18n,
  onTakeBack,
  onSendNow,
}: Pick<NoticeActions, "onTakeBack" | "onSendNow"> & {
  readonly row: Extract<Row, { type: "user" }>;
  readonly i18n: I18n;
}) {
  const [asked, setAsked] = useState<"now" | "edit" | "drop" | null>(null);
  const [going, setGoing] = useState(false);
  useEffect(() => {
    if (going && asked === null) {
      const timer = setTimeout(() => setGoing(false), GOING_MS);
      return () => clearTimeout(timer);
    }
    return;
  }, [going, asked]);
  const messageId = opOfKey(row.key);
  const queued = row.state === "queued";
  const unread = row.files === undefined ? "chat.line.unread" : "chat.line.unreadFiles";
  const acts =
    !queued || messageId === null
      ? []
      : [
          ...(onSendNow === undefined ? [] : [{ key: "now", run: () => onSendNow(messageId) } as const]),
          ...(onTakeBack === undefined
            ? []
            : ([
                { key: "edit", run: () => onTakeBack(messageId) },
                { key: "drop", run: () => onTakeBack(messageId, true) },
              ] as const)),
        ];
  return going && queued ? null : (
    <div className="ev-line">
      <span title={queued ? i18n.t("chat.line.about") : undefined}>
        {i18n.t(queued ? "chat.line.queued" : unread)}
      </span>
      {acts.map(({ key, run }) => (
        <button
          key={key}
          type="button"
          className="ev-line-act"
          title={i18n.t(`chat.line.${key}.about`)}
          disabled={asked !== null}
          onClick={() => {
            setAsked(key);
            setGoing(key === "now");
            Promise.resolve(run())
              .catch(() => setGoing(false))
              .finally(() => setAsked(null));
          }}
        >
          {i18n.t(`chat.line.${key}`)}
        </button>
      ))}
    </div>
  );
}

export function askedText(input: unknown): string {
  if (typeof input !== "object" || input === null) {
    return typeof input === "string" ? input : "";
  }
  const command = field(input, "command");
  return typeof command === "string"
    ? command
    : Object.entries(input)
        .map(([name, value]) => `${name}: ${typeof value === "string" ? value : JSON.stringify(value)}`)
        .join("\n");
}

function deniedText(i18n: I18n, { by }: Denial): string {
  return i18n.t(
    by === "classifier" ? "chat.denied" : by === "rule" ? "chat.denied.rule" : "chat.denied.other",
  );
}

function Pictures({ i18n, pictures }: { readonly i18n: I18n; readonly pictures: readonly Picture[] }) {
  const box = useRef<HTMLDivElement>(null);
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const details = box.current?.closest("details");
    const look = (): void => setShown(details?.open === true);
    look();
    details?.addEventListener("toggle", look);
    return () => details?.removeEventListener("toggle", look);
  }, []);
  return (
    <div className="tool-pics" ref={box}>
      {shown
        ? pictures.map(({ mediaType, data }) => (
            <button
              key={`${data.length}:${data.slice(-24)}`}
              type="button"
              className="tool-pic"
              data-picture={i18n.t("chat.tool.picture")}
            >
              <img src={`data:${mediaType};base64,${data}`} alt={i18n.t("chat.tool.picture")} />
            </button>
          ))
        : null}
    </div>
  );
}

const ADVISOR = "advisor";

function AdvisorRow({
  row,
  i18n,
  slot,
  fold,
}: {
  readonly row: Extract<Row, { type: "tool" }>;
  readonly i18n: I18n;
  readonly slot: Readonly<Record<string, unknown>>;
  readonly fold: (key: string) => FoldProps;
}) {
  const { result } = row;
  const failed = result?.isError === true;
  const waits = result === null && row.cut !== true;
  const said = waits ? "asking" : result === null ? "cut" : failed ? "failed" : "done";
  return (
    <li className="ev ev-step" {...slot} data-failed={failed || undefined} data-pending={waits || undefined}>
      <details className="fold" {...fold(row.key)}>
        <summary className="fold-line">
          <Lightbulb className="icon-sm" />
          <b>{i18n.t("chat.advisor")}</b>
          <span className="fold-said">{i18n.t(`chat.advisor.${said}`)}</span>
          {waits && row.since !== undefined ? (
            <span className="fold-meta tool-time">
              <Ticker i18n={i18n} since={row.since} />
            </span>
          ) : null}
          {result === null || row.tookMs === undefined ? null : (
            <span className="fold-meta">{formatDuration(i18n, row.tookMs)}</span>
          )}
          {waits ? <LoaderCircle className="icon-sm tool-spin" /> : null}
          {failed ? <CircleX className="icon-sm tone-bad" /> : null}
        </summary>
        <div className="fold-body summary-body">
          {result === null ? (
            <p className="fold-note">{i18n.t(`chat.advisor.${said}`)}</p>
          ) : result.text === "" ? (
            <p className="fold-note">{i18n.t("chat.advisor.sealed")}</p>
          ) : (
            <Markdown text={result.text} />
          )}
        </div>
      </details>
    </li>
  );
}

export const ChatRow = memo(function ChatRow({
  row,
  i18n,
  actions,
  enter,
  gap,
  asking,
  open = false,
}: {
  readonly row: Row;
  readonly i18n: I18n;
  readonly actions: RowActions;
  readonly enter: boolean;
  readonly gap?: RowGap | undefined;
  readonly asking?: Asking | undefined;
  readonly open?: boolean;
}) {
  const slot = {
    "data-key": row.key,
    "data-gap": gap,
    "data-enter": enter || undefined,
  };
  const fold = (key: string, unasked = false) => ({
    open: actions.isOpen?.(key) ?? unasked,
    onToggle: (event: SyntheticEvent<HTMLDetailsElement>) => actions.setOpen?.(key, event.currentTarget.open),
  });
  switch (row.type) {
    case "user": {
      const taken = row.unsent !== true && row.untaken !== true && row.state === undefined;
      const messageId = taken ? opOfKey(row.key) : null;
      const images = row.files?.filter((file) => file.image) ?? NO_FILES;
      const others = row.files?.filter((file) => !file.image) ?? NO_FILES;
      const wordless = row.text === "" && row.files !== undefined;
      const about =
        messageId === null
          ? null
          : {
              i18n,
              messageId,
              text: wordless ? [...images, ...others].map(({ name }) => name).join(", ") : row.text,
              time: row.at === undefined ? null : formatMoment(i18n, row.at),
              onFork: actions.onFork,
              onRewind: actions.onRewind,
            };
      const menu = about === null ? null : <MessageMenu {...about} />;
      return (
        <li className="ev ev-user" {...slot} data-waiting={row.waiting || undefined} data-state={row.state}>
          <SentFiles i18n={i18n} files={images} menu={wordless && others.length === 0 ? menu : null} />
          <SentFiles i18n={i18n} files={others} menu={wordless ? menu : null} />
          {wordless ? null : (
            <div className="bubble">
              <LinkedText text={row.text} />
              {menu}
            </div>
          )}
          {about === null ? null : <MessageBar {...about} />}
          {row.waiting === true ? <div className="ev-wait">{i18n.t("chat.waitingLink")}</div> : null}
          {row.state === undefined ? null : (
            <LineMark
              row={row}
              i18n={i18n}
              onTakeBack={actions.onTakeBack}
              onSendNow={actions.pending.size === 0 ? actions.onSendNow : undefined}
            />
          )}
        </li>
      );
    }
    case "assistant":
      return (
        <li className="ev ev-text" {...slot} data-draft={row.draft || undefined}>
          {row.draft === true ? (
            <DraftMarkdown text={row.text} />
          ) : (
            <>
              <Markdown text={row.text} />
              <div className="msg-bar msg-float">
                <AnswerActs i18n={i18n} text={row.text} seq={row.seq} onFork={actions.onFork} />
              </div>
            </>
          )}
        </li>
      );
    case "signin":
      return (
        <li className="ev ev-signin" {...slot}>
          <NoticeCard
            i18n={i18n}
            title={i18n.t("chat.signin.title")}
            text={i18n.t("chat.signin.about")}
            fix={open ? "addAccount" : undefined}
            onFix={actions.onFix}
          />
        </li>
      );
    case "thinking":
      return (
        <li className="ev ev-step" {...slot}>
          <details className="fold" {...fold(row.key)}>
            <summary className="fold-line">
              <Brain className="icon-sm" />
              <b>{i18n.t("chat.thought")}</b>
            </summary>
            <div className="fold-body thinking-body">{row.text}</div>
          </details>
        </li>
      );
    case "tool": {
      if (row.name === ADVISOR) {
        return <AdvisorRow row={row} i18n={i18n} slot={slot} fold={fold} />;
      }
      if (row.mail !== undefined) {
        const denied = row.denied === undefined ? undefined : deniedText(i18n, row.denied);
        return (
          <SentMail i18n={i18n} row={row} mail={row.mail} denied={denied} slot={slot} fold={fold(row.key)} />
        );
      }
      const sent = sentFiles(row.name, row.input);
      if (sent !== null) {
        const said = row.result?.isError === true ? firstTrouble(row.result.text) : "";
        const trouble = row.denied === undefined ? said : deniedText(i18n, row.denied);
        return <SentFilesRow row={row} sent={sent} trouble={trouble} slot={slot} />;
      }
      const Icon = iconOf(row.name);
      if (hasCard(row)) {
        return <TaskCard row={row} i18n={i18n} actions={actions} slot={slot} fold={fold} />;
      }
      const failed = row.result?.isError === true;
      const changes = toolChanges(row.name, row.input, row.result);
      const subject = subjectOf(row, changes);
      const file = toolFile(row.name, row.input) ?? undefined;
      const about = row.name === "Bash" ? idOrNull(field(row.input, "description")) : null;
      const trouble = failed && row.denied === undefined ? firstTrouble(row.result?.text ?? "") : "";
      const onMove = canMove(row, actions.live) ? actions.onBackground : undefined;
      return (
        <li
          className="ev ev-step"
          {...slot}
          data-movable={onMove !== undefined || undefined}
          data-failed={failed || undefined}
          data-pending={(row.result === null && row.cut !== true) || undefined}
        >
          <details className="fold" {...fold(row.key, changes?.short)}>
            <summary className="fold-line">
              <Icon className="icon-sm" />
              <b>{row.name}</b>
              {about === null ? null : <span className="fold-say">{about}</span>}
              {subject === "" ? null : (
                <code data-path={file} title={file}>
                  {subject}
                </code>
              )}
              {row.steps > 0 ? (
                <span className="fold-meta">{i18n.t("chat.steps", { n: row.steps })}</span>
              ) : null}
              {changes === null ? null : <ChangeCount changes={changes} />}
              {row.denied === undefined ? null : (
                <span className="fold-meta tone-bad">{deniedText(i18n, row.denied)}</span>
              )}
              {row.result === null ? <LoaderCircle className="icon-sm tool-spin" /> : null}
              <CommandTime row={row} i18n={i18n} />
              {row.denied !== undefined ? (
                <ShieldX className="icon-sm tone-bad" />
              ) : failed ? (
                <CircleX className="icon-sm tone-bad" />
              ) : null}
            </summary>
            <ToolBody i18n={i18n} parts={{ ...row, changes }} />
          </details>
          {onMove === undefined ? null : <MoveButton i18n={i18n} toolUseId={row.toolUseId} onMove={onMove} />}
          {trouble === "" ? null : <p className="fold-trouble">{trouble}</p>}
        </li>
      );
    }
    case "peer":
      return (
        <MailCard
          slot={slot}
          fold={fold(row.key)}
          title={i18n.t("chat.mail.from", { name: row.from ?? i18n.t("chat.mail.someone") })}
          text={row.text}
          side={formatMoment(i18n, row.at)}
        />
      );
    case "permission":
      return <RequestCard row={row} i18n={i18n} actions={actions} slot={slot} fold={fold} asking={asking} />;
    case "result": {
      const cut = row.reason?.startsWith("aborted") === true;
      const Icon = row.ok ? CircleCheck : cut ? Square : CircleX;
      const label = row.ok ? "chat.turn.done" : cut ? "chat.turn.stopped" : "chat.turn.failed";
      const parts = [i18n.t(label)];
      if (row.at !== undefined) {
        parts.push(formatMoment(i18n, row.at));
      }
      if (row.durationMs !== null) {
        parts.push(formatDuration(i18n, row.durationMs));
      }
      if (row.costUsd !== null && row.costUsd > 0) {
        parts.push(i18n.t("chat.turn.cost", { cost: formatCost(i18n, row.costUsd) }));
      }
      return (
        <li className="ev ev-turn" {...slot}>
          <span className="marker" role="status">
            <Icon className={`icon-sm ${row.ok ? "tone-ok" : cut ? "muted" : "tone-bad"}`} />
            {parts.join(" · ")}
          </span>
          <span className="msg-acts">
            <AnswerActs i18n={i18n} text={row.answer} seq={row.seq} onFork={actions.onFork} />
          </span>
          {row.why === undefined || cut ? null : <p className="turn-why">{row.why}</p>}
        </li>
      );
    }
    case "notice": {
      let unnamed = false;
      const accountName = (id: string | null): string => {
        const name =
          actions.accountName === undefined ? i18n.t("chat.account.unknown") : actions.accountName(id);
        unnamed ||= name === null;
        return name ?? "";
      };
      const card = open || STANDING.has(row.subtype) ? noticeCard(i18n, row, accountName, actions) : null;
      if (card !== null) {
        return (
          <li className="ev ev-signin" {...slot} data-unnamed={unnamed || undefined}>
            {card}
          </li>
        );
      }
      const label = noticeLabel(i18n, row.subtype, row.data, accountName, open);
      const source = row.subtype === "forked" ? idOrNull(field(row.data, "sessionId")) : null;
      return label === null ? null : (
        <li className="ev ev-notice" {...slot} data-unnamed={unnamed || undefined}>
          <span className="separator">
            {label}
            {source === null ? null : (
              <>
                {" "}
                <a className="fork-source" href={`#/s/${source}`}>
                  {i18n.t("chat.notice.forkedOpen")}
                </a>
              </>
            )}
          </span>
        </li>
      );
    }
    case "compact":
      return (
        <li className="ev ev-notice" {...slot}>
          <span className="separator">
            <Minimize2 className="icon-sm" />
            {row.before !== null && row.after !== null
              ? i18n.t("chat.compact.done", {
                  before: compactNumber(i18n, row.before),
                  after: compactNumber(i18n, row.after),
                })
              : i18n.t("chat.compact.plain")}
            {row.trigger === "auto" ? ` · ${i18n.t("chat.compact.auto")}` : ""}
          </span>
        </li>
      );
    case "summary":
      return (
        <li className="ev ev-step" {...slot}>
          <details className="fold" {...fold(row.key)}>
            <summary className="fold-line">
              <FileText className="icon-sm" />
              <b>{i18n.t("chat.summary")}</b>
            </summary>
            <div className="fold-body summary-body">
              <Markdown text={row.text} />
            </div>
          </details>
        </li>
      );
    case "stderr":
      return (
        <li className="ev ev-step" {...slot}>
          <details className="fold" {...fold(row.key)}>
            <summary className="fold-line">
              <CircleX className="icon-sm tone-bad" />
              <b>{i18n.t("chat.stderr")}</b>
            </summary>
            <pre className="code-block fold-body">{row.text}</pre>
          </details>
        </li>
      );
    case "raw":
      return (
        <li className="ev ev-step" {...slot}>
          <pre className="code-block muted">{row.text}</pre>
        </li>
      );
  }
});
