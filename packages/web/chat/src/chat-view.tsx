import {
  type ApiRetry,
  agentSteps,
  type ItemLike,
  ideaOf,
  type Presented,
  presentMore,
  type Row,
  retryOf,
  shownRows,
  stepOutput,
  type ToolRow,
  taskCard,
  userKey,
} from "@apex-hub/core-transcript";
import { type ContextUsage, FILE_LIMITS, type FileMode, type UploadedFile } from "@apex-hub/protocol";
import {
  CopyLine,
  focusGently,
  folderName,
  type I18n,
  Menu,
  type MenuItem,
  type MenuSection,
  type ProblemReason,
  problemLine,
  problemText,
  reasonText,
  Tip,
  TitleEditor,
  toast,
  useLater,
  useNarrow,
} from "@apex-hub/web-kit";
import {
  Archive,
  ArchiveRestore,
  ArrowDown,
  ArrowUp,
  Bot,
  Brain,
  ChevronUp,
  CircleStop,
  CloudAlert,
  Ellipsis,
  Eye,
  FileDiff,
  Folder,
  GitBranch,
  Hourglass,
  Import,
  KeyRound,
  Layers,
  LoaderCircle,
  LockKeyhole,
  Mail,
  MessageSquare,
  Minimize2,
  PanelLeft,
  Pencil,
  Plug,
  Plus,
  Power,
  Repeat,
  Server,
  Settings,
  Sparkles,
  Square,
  SquareTerminal,
  Trash2,
  Unplug,
} from "lucide-react";
import {
  type ComponentType,
  type DragEvent,
  type KeyboardEvent,
  memo,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";
import type { AskedProps } from "./asked";
import type { ContextPanelProps } from "./context-panel";
import { type DraftPort, memoryDrafts, restoreDraft, sameDraft } from "./drafts";
import { type FileActions, FileClicks, type FileMenuProps } from "./file-links";
import { FileTray } from "./file-tray";
import {
  countIn,
  droppedFiles,
  type FilePort,
  type FilesReady,
  type FileTrouble,
  goneFiles,
  readyOf,
  sentAs,
  troubleOf,
  useFiles,
  whyFailed,
} from "./files";
import { markWords, wordsIn } from "./found-words";
import { CopyLabelsContext } from "./markdown";
import { closeMentions, MentionMenu, type MentionPort, mentionAt, putMention, useMentions } from "./mentions";
import type { ForkFrom } from "./message-menu";
import { type ModePanelProps, ModePill, useWanted } from "./mode-pill";
import {
  coversStanding,
  droppedOutOfReach,
  type Fix,
  isMachineClosed,
  openNotice,
  StandingProblem,
  settleNotices,
} from "./notices";
import {
  type ChatModel,
  type ChatOptions,
  currentModel,
  effortLabel,
  hasModelName,
  modelName,
  nextMode,
} from "./options";
import type { PictureViewProps } from "./picture-view";
import type { FarPrompts, PinnedPromptProps } from "./pinned-prompt";
import { type Recalled, recall } from "./recall";
import { type Anchor, anchoredTop, type RowWindow, rowWindow, sameWindow } from "./row-window";
import {
  type AnswerRequest,
  ChatRow,
  cardOf,
  countLabel,
  formatElapsed,
  formatMoment,
  type RowGap,
  STEP_ROWS,
  useNow,
  withoutAskingTools,
} from "./rows";
import {
  closest,
  type HubSlashCommand,
  hubCommandOf,
  type SlashCommandsPort,
  type SlashEntry,
  SlashMenu,
  slashEntries,
  slashQuery,
  useClaudeCommands,
} from "./slash-menu";
import type { TaskOutputPort, TaskOutputProps } from "./task-output";
import { type ChatLimits, ContextCard, LimitsCard, levelOfShare } from "./use-cards";

export type ChatStatus =
  | "starting"
  | "ready"
  | "busy"
  | "background"
  | "waiting_answer"
  | "limited"
  | "stopped"
  | "failed"
  | "offline"
  | "message_waiting";

export interface ChatSession {
  readonly id: string;
  readonly title: string;
  readonly machine: string;
  readonly cwd: string;
  readonly status: ChatStatus;
  readonly model: string | null;
  readonly effort: string | null;
  readonly appliedModel: string | null;
  readonly appliedEffort: string | null;
  readonly models: readonly ChatModel[];
  readonly named?: readonly ChatModel[];
  readonly ultracode: boolean;
  readonly ultracodeAvailable: boolean | null;
  readonly permissionMode: string;
  readonly fileMode: FileMode | null;
  readonly archived: boolean;
  readonly readOnly?: boolean;
  readonly problem?: ProblemReason | null;
  readonly member?: boolean;
  readonly checkedAt?: number | null;
  readonly account: ChatAccount | null;
  readonly pending: ReadonlySet<string>;
  readonly thinking: { readonly tokens: number; readonly seconds: number } | null;
  readonly tasks: readonly ChatTask[];
  readonly compacting: boolean;
  readonly looping?: boolean;
  readonly servers?: readonly ServerTrouble[];
  readonly context: ChatContext | null;
  readonly limits: ChatLimits | null;
}

export interface ServerTrouble {
  readonly name: string;
  readonly state: "failed" | "needs-auth";
}

export interface ChatTask {
  readonly taskId: string;
  readonly type: string;
  readonly description: string;
  readonly owned: boolean;
  readonly waiting: boolean;
  readonly startedAt: number | null;
  readonly parentTaskId?: string | null;
}

export interface ChatContext {
  readonly percent: number;
  readonly used: number;
  readonly max: number;
  readonly categories?: ContextUsage["categories"];
  readonly model?: string;
  readonly memory?: NonNullable<ContextUsage["memory"]>;
}

export type OlderState = "none" | "more" | "loading";

export interface ChatTarget {
  readonly seq: number;
  readonly words?: readonly string[];
}

export interface ChatAccountChoice {
  readonly id: string;
  readonly label: string;
  readonly limited: boolean;
}

export interface ChatAccount {
  readonly mode: string;
  readonly activeLabel: string | null;
  readonly choices: readonly ChatAccountChoice[];
  readonly machineSignIn: boolean;
  readonly names: ReadonlyMap<string, string>;
}

export interface OutgoingMessage {
  readonly opId: string;
  readonly text: string;
  readonly files?: readonly UploadedFile[];
  readonly accepted: boolean;
}

export type ChatWidth = "normal" | "wide" | "full";

export type SendKey = "ctrlEnter" | "enter";

export interface ChatViewProps {
  readonly i18n: I18n;
  readonly session: ChatSession;
  readonly items: readonly ItemLike[];
  readonly drafts?: ReadonlyMap<string, string>;
  readonly composerDrafts?: DraftPort;
  readonly maxText?: number;
  readonly outgoing?: readonly OutgoingMessage[];
  readonly offline?: boolean;
  readonly away?: boolean;
  readonly loaded: boolean;
  readonly older: OlderState;
  readonly newer?: OlderState;
  readonly place?: number;
  readonly target?: ChatTarget;
  readonly places?: ChatPlaces;
  readonly onLoadNewer?: () => void;
  readonly onLeavePast?: () => void;
  readonly onLoadOlder: () => void;
  readonly files?: FilePort;
  readonly fileDefault?: FileMode;
  readonly onSend: (text: string, files: readonly UploadedFile[]) => void | Promise<void>;
  readonly onInterrupt: () => void;
  readonly onStopTask?: (taskId: string) => void | Promise<void>;
  readonly onBackground?: (toolUseId: string) => void | Promise<void>;
  readonly onStop: () => void;
  readonly onTakeBack?: (messageId?: string, drop?: boolean) => void | Promise<void>;
  readonly onSendNow?: (messageId: string) => void | Promise<void>;
  readonly onUntold?: (sessionId: string, refusal: unknown) => void;
  readonly onAnswer: AnswerRequest;
  readonly onToggleSidebar: () => void;
  readonly onOptions: (options: ChatOptions) => void;
  readonly onRename: (title: string) => void;
  readonly onArchive: (archived: boolean) => void;
  readonly onUnread?: () => void;
  readonly onOutside?: () => void;
  readonly outside?: ReactNode;
  readonly links?: ReactNode;
  readonly onFork?: (from?: ForkFrom) => void | Promise<void>;
  readonly onRewind?: (messageId: string, text: string) => void;
  readonly onFollow?: (atBottom: boolean) => void;
  readonly onDelete: () => void;
  readonly onAccount: (mode: string) => void;
  readonly chatWidth?: ChatWidth;
  readonly sendKey?: SendKey;
  readonly ideas?: boolean;
  readonly contextPanel?: ComponentType<ContextPanelProps>;
  readonly formCard?: ComponentType<AskedProps>;
  readonly modePanel?: ComponentType<ModePanelProps>;
  readonly accountsLoaded?: boolean;
  readonly onSettings?: () => void;
  readonly onFix?: (fix: Fix) => void;
  readonly slashCommands?: SlashCommandsPort;
  readonly mentions?: MentionPort;
  readonly outputs?: TaskOutputPort;
  readonly outputView?: ComponentType<TaskOutputProps>;
  readonly pictureView?: ComponentType<PictureViewProps>;
  readonly pinnedPrompt?: ComponentType<PinnedPromptProps>;
  readonly farPrompts?: FarPrompts;
  readonly fileActions?: FileActions;
  readonly fileMenu?: ComponentType<FileMenuProps>;
  readonly onServers?: () => void;
  readonly onChanges?: () => void;
  readonly changesOpen?: boolean;
  readonly onTerminal?: () => void;
  readonly onHubCommand?: (name: HubSlashCommand, args: string) => void;
}

const isAgentTask = (task: ChatTask): boolean => task.type === "local_agent";

export function backgroundLabel(i18n: I18n, tasks: readonly ChatTask[]): string {
  const agents = tasks.filter((task) => isAgentTask(task) && !task.owned).length;
  const commands = tasks.filter((task) => !isAgentTask(task)).length;
  const parts: string[] = [];
  if (agents > 0) {
    parts.push(
      i18n.t(agents === 1 ? "chat.background.agent.one" : "chat.background.agent.other", { n: agents }),
    );
  }
  if (commands > 0) {
    parts.push(
      i18n.t(commands === 1 ? "chat.background.command.one" : "chat.background.command.other", {
        n: commands,
      }),
    );
  }
  return parts.join(", ");
}

function StatusLabel({
  i18n,
  session,
  away,
}: {
  readonly i18n: I18n;
  readonly session: ChatSession;
  readonly away: boolean;
}) {
  const closed = session.status !== "message_waiting" && isMachineClosed(session.problem ?? null);
  const status = away || closed ? "offline" : session.status;
  const mute = status === "offline" && session.problem?.problem === "claude_unwritable";
  const work = status === "background" ? backgroundLabel(i18n, session.tasks) : "";
  const first = useRef<string | null>(status);
  if (first.current !== status) {
    first.current = null;
  }
  return (
    <Tip label={session.tasks.map((task) => task.description).join("\n")}>
      <span className="state" data-status={status}>
        <span className="sdot" />
        <span className="state-text" key={status} data-still={first.current !== null || undefined}>
          {i18n.t(away ? "chat.status.away" : mute ? "chat.status.mute" : `chat.status.${status}`)}
        </span>
        {work === "" ? null : <span className="state-work">· {work}</span>}
      </span>
    </Tip>
  );
}

function sameKeys(a: object, b: object, skip: string): boolean {
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) {
    return false;
  }
  return keys.every((key) => key === skip || Reflect.get(a, key) === Reflect.get(b, key));
}

function sameApartFromThinking(
  a: { readonly session: ChatSession },
  b: { readonly session: ChatSession },
): boolean {
  return sameKeys(a, b, "session") && sameKeys(a.session, b.session, "thinking");
}

const TopBar = memo(function TopBar({
  i18n,
  session,
  away = false,
  onStop,
  onToggleSidebar,
  onRename,
  onArchive,
  onUnread,
  onOutside,
  onFork,
  onServers,
  onChanges,
  changesOpen,
  onTerminal,
  links,
  onDelete,
  onSettings,
}: Pick<
  ChatViewProps,
  | "i18n"
  | "session"
  | "away"
  | "onStop"
  | "onToggleSidebar"
  | "onRename"
  | "onArchive"
  | "onUnread"
  | "onOutside"
  | "onFork"
  | "onServers"
  | "onChanges"
  | "changesOpen"
  | "onTerminal"
  | "links"
  | "onDelete"
  | "onSettings"
>) {
  const narrow = useNarrow();
  const [editing, setEditing] = useState(false);
  const [about, setAbout] = useState(session.id);
  if (about !== session.id) {
    setAbout(session.id);
    setEditing(false);
  }
  const running = session.status !== "stopped" && session.status !== "failed";
  const claude: MenuItem[] = [
    ...(onTerminal === undefined || !narrow || session.readOnly === true
      ? []
      : [
          {
            key: "terminal",
            label: i18n.t("chat.session.terminal"),
            icon: <SquareTerminal className="icon-sm" />,
            onSelect: onTerminal,
          },
        ]),
    ...(onChanges === undefined || changesOpen !== undefined || session.readOnly === true
      ? []
      : [
          {
            key: "changes",
            label: i18n.t("chat.session.changes"),
            icon: <FileDiff className="icon-sm" />,
            onSelect: onChanges,
          },
        ]),
    ...(onOutside === undefined || session.readOnly === true
      ? []
      : [
          {
            key: "outside",
            label: i18n.t("chat.session.outside"),
            icon: <Import className="icon-sm" />,
            onSelect: onOutside,
          },
        ]),
    ...(onServers === undefined || session.readOnly === true
      ? []
      : [
          {
            key: "servers",
            label: i18n.t("chat.session.servers"),
            icon: <Plug className="icon-sm" />,
            onSelect: onServers,
          },
        ]),
    ...(narrow && running
      ? [
          {
            key: "stop",
            label: i18n.t("chat.session.stop"),
            icon: <Power className="icon-sm" />,
            onSelect: onStop,
          },
        ]
      : []),
  ];
  const sections: MenuSection[] = [
    {
      key: "session",
      items: [
        {
          key: "rename",
          label: i18n.t("chat.session.rename"),
          icon: <Pencil className="icon-sm" />,
          onSelect: () => setEditing(true),
        },
        session.archived
          ? {
              key: "unarchive",
              label: i18n.t("chat.session.unarchive"),
              icon: <ArchiveRestore className="icon-sm" />,
              onSelect: () => onArchive(false),
            }
          : {
              key: "archive",
              label: i18n.t("chat.session.archive"),
              icon: <Archive className="icon-sm" />,
              onSelect: () => onArchive(true),
            },
        ...(onFork === undefined || session.readOnly === true
          ? []
          : [
              {
                key: "fork",
                label: i18n.t("chat.session.fork"),
                icon: <GitBranch className="icon-sm" />,
                onSelect: () => void onFork(),
              },
            ]),
        ...(onUnread === undefined || session.archived
          ? []
          : [
              {
                key: "unread",
                label: i18n.t("chat.session.unread"),
                icon: <Mail className="icon-sm" />,
                onSelect: onUnread,
              },
            ]),
      ],
    },
    ...(claude.length === 0 ? [] : [{ key: "claude", items: claude }]),
    ...(narrow && onSettings !== undefined
      ? [
          {
            key: "hub",
            items: [
              {
                key: "settings",
                label: i18n.t("chat.settings"),
                icon: <Settings className="icon-sm" />,
                onSelect: onSettings,
              },
            ],
          },
        ]
      : []),
    {
      key: "danger",
      items: [
        {
          key: "delete",
          label: i18n.t("chat.session.delete"),
          icon: <Trash2 className="icon-sm" />,
          danger: true,
          onSelect: onDelete,
        },
      ],
    },
  ];
  return (
    <header className="topbar">
      <Tip label={i18n.t("chat.menu")}>
        <button
          aria-label={i18n.t("chat.menu")}
          type="button"
          className="btn btn-ghost btn-icon"
          onClick={onToggleSidebar}
        >
          <PanelLeft className="icon" />
        </button>
      </Tip>
      <span className="topbar-sep" />
      <div className="topbar-main">
        {editing ? (
          <TitleEditor
            className="topbar-title-input"
            value={session.title}
            label={i18n.t("chat.session.title")}
            onDone={(title) => {
              setEditing(false);
              if (title !== null && title !== "" && title !== session.title) {
                onRename(title);
              }
            }}
          />
        ) : (
          <h1 className="topbar-title" onDoubleClick={() => setEditing(true)}>
            {session.title}
          </h1>
        )}
        <p className="topbar-meta">
          <StatusLabel i18n={i18n} session={session} away={away} />
          {session.looping === true ? (
            <Tip label={i18n.t("chat.loop")}>
              <span role="img" aria-label={i18n.t("chat.loop")}>
                <Repeat className="icon-sm" />
              </span>
            </Tip>
          ) : null}
          <span>
            <Server className="icon-sm" />
            {session.machine}
          </span>
          <span className="mono">
            <Folder className="icon-sm" />
            <span className="topbar-path">{narrow ? folderName(session.cwd) : session.cwd}</span>
          </span>
        </p>
      </div>
      {links}
      <div className="topbar-actions">
        {narrow || onSettings === undefined ? null : (
          <Tip label={i18n.t("chat.settings")}>
            <button
              aria-label={i18n.t("chat.settings")}
              type="button"
              className="btn btn-ghost btn-icon"
              onClick={onSettings}
            >
              <Settings className="icon" />
            </button>
          </Tip>
        )}
        {narrow || onTerminal === undefined || session.readOnly === true ? null : (
          <Tip label={i18n.t("chat.session.terminal.key")}>
            <button
              aria-label={i18n.t("chat.session.terminal")}
              type="button"
              className="btn btn-ghost btn-icon"
              onClick={onTerminal}
            >
              <SquareTerminal className="icon" />
            </button>
          </Tip>
        )}
        <Menu
          key={session.id}
          className="btn btn-ghost btn-icon"
          title={i18n.t("chat.more")}
          sections={sections}
          align="end"
        >
          <Ellipsis className="icon" />
        </Menu>
        {running && !narrow ? (
          <button type="button" className="btn btn-destructive" onClick={onStop}>
            <Power className="icon-sm" />
            {i18n.t("chat.stop")}
          </button>
        ) : null}
        {changesOpen === undefined ? null : (
          <Tip label={i18n.t("chat.session.changes")}>
            <button
              aria-label={i18n.t("chat.session.changes")}
              aria-expanded={changesOpen}
              type="button"
              className="btn btn-ghost btn-icon topbar-changes"
              onClick={onChanges}
            >
              <PanelLeft className="icon" />
            </button>
          </Tip>
        )}
      </div>
    </header>
  );
}, sameApartFromThinking);

function ContextRing({ percent }: { readonly percent: number }) {
  const radius = 6;
  const length = 2 * Math.PI * radius;
  const level = levelOfShare(percent);
  return (
    <svg className="cring" data-level={level} viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
      <circle cx="8" cy="8" r={radius} className="cring-track" />
      <circle
        cx="8"
        cy="8"
        r={radius}
        className="cring-fill"
        strokeDasharray={length}
        style={{ strokeDashoffset: length * (1 - Math.min(100, Math.max(0, percent)) / 100) }}
      />
    </svg>
  );
}

const MEMORY_DRAFTS = memoryDrafts();
const NO_SLASH: readonly SlashEntry[] = [];
const RELOADS_COMMANDS = /^\/reload-(skills|plugins)(\s|$)/;

function treeOrder(tasks: readonly ChatTask[]): { readonly task: ChatTask; readonly depth: number }[] {
  const ids = new Set(tasks.map((task) => task.taskId));
  const out: { task: ChatTask; depth: number }[] = [];
  const visit = (parent: string | null, depth: number): void => {
    for (const task of tasks) {
      const owner = task.parentTaskId != null && ids.has(task.parentTaskId) ? task.parentTaskId : null;
      if (owner === parent && !out.some((item) => item.task === task)) {
        out.push({ task, depth });
        visit(task.taskId, depth + 1);
      }
    }
  };
  visit(null, 0);
  for (const task of tasks) {
    if (!out.some((item) => item.task === task)) {
      out.push({ task, depth: 0 });
    }
  }
  return out;
}

const nameOfTask = (task: ChatTask): string => (task.description === "" ? task.taskId : task.description);

function taskIcon(task: ChatTask) {
  if (isAgentTask(task)) {
    return Bot;
  }
  return task.type === "monitor" ? Eye : SquareTerminal;
}

const SEEKING_MS = 500;

const BackgroundTray = memo(function BackgroundTray({
  i18n,
  tasks,
  seeking,
  onJump,
  onStopTask,
}: {
  readonly i18n: I18n;
  readonly tasks: readonly ChatTask[];
  readonly seeking: string | null;
  readonly onJump: (task: ChatTask) => void;
  readonly onStopTask?: ((taskId: string) => void | Promise<void>) | undefined;
}) {
  const [open, setOpen] = useState(false);
  const [stopping, setStopping] = useState<ReadonlySet<string>>(() => new Set());
  const searching = useLater(seeking !== null, SEEKING_MS, SEEKING_MS);
  const now = useNow(true);
  const ordered = treeOrder(tasks);
  const starts = tasks
    .filter((task) => !task.waiting && task.startedAt !== null)
    .map((task) => task.startedAt ?? now);
  const since = starts.length === 0 ? null : Math.min(...starts);
  const stop = (taskId: string): void => {
    setStopping((current) => new Set([...current, taskId]));
    Promise.resolve(onStopTask?.(taskId)).catch(() =>
      setStopping((current) => new Set([...current].filter((id) => id !== taskId))),
    );
  };
  return (
    <div className="tray-wrap">
      <div
        className="tray"
        data-open={open || undefined}
        role="status"
        aria-label={i18n.t("chat.background.title")}
      >
        <Tip label={i18n.t("chat.background.show")}>
          <button
            type="button"
            className="tray-head"
            aria-expanded={open}
            onClick={() => setOpen((value) => !value)}
          >
            <Layers className="icon-sm tray-ic" />
            <span className="tray-label">
              {i18n.t("chat.background.head", { work: backgroundLabel(i18n, tasks) })}
            </span>
            {since === null ? null : (
              <time className="tray-time" dateTime={`PT${Math.max(0, Math.floor((now - since) / 1000))}S`}>
                {formatElapsed(i18n, now - since)}
              </time>
            )}
            <ChevronUp className="icon-sm tray-chev" />
          </button>
        </Tip>
        {open ? (
          <ul className="tray-list">
            {ordered.map(({ task, depth }) => {
              const Icon = taskIcon(task);
              const busy = stopping.has(task.taskId);
              return (
                <li
                  key={task.taskId}
                  className="tray-item"
                  data-depth={depth > 0 ? 1 : undefined}
                  data-waiting={task.waiting || undefined}
                >
                  {searching && seeking === task.taskId ? (
                    <LoaderCircle className="icon-sm tray-item-ic spin" />
                  ) : (
                    <Icon className="icon-sm tray-item-ic" />
                  )}
                  <Tip label={i18n.t("chat.background.jump")}>
                    <button
                      type="button"
                      className="tray-name"
                      aria-busy={seeking === task.taskId || undefined}
                      onClick={() => onJump(task)}
                    >
                      {nameOfTask(task)}
                    </button>
                  </Tip>
                  <span className="tray-meta">
                    {task.waiting ? (
                      <>
                        <Hourglass className="icon-sm tray-wait-ic" />
                        {i18n.t("chat.background.waiting")}
                      </>
                    ) : task.startedAt === null ? null : (
                      formatElapsed(i18n, now - task.startedAt)
                    )}
                  </span>
                  {onStopTask === undefined ? null : (
                    <Tip label={i18n.t("chat.background.stop")}>
                      <button
                        type="button"
                        className="btn btn-ghost btn-icon tray-stop"
                        aria-label={i18n.t("chat.background.stop")}
                        disabled={busy}
                        onClick={() => stop(task.taskId)}
                      >
                        {busy ? <LoaderCircle className="icon-sm" /> : <CircleStop className="icon-sm" />}
                      </button>
                    </Tip>
                  )}
                </li>
              );
            })}
          </ul>
        ) : null}
      </div>
    </div>
  );
});

const NAME_WAIT_MS = 1000;

function OptionMenus({
  i18n,
  session,
  fileDefault,
  modePanel,
  onOptions,
  onAccount,
  onFix,
}: Pick<
  ChatViewProps,
  "i18n" | "session" | "fileDefault" | "modePanel" | "onOptions" | "onAccount" | "onFix"
>) {
  const listed = session.models.filter((model) => model.value !== "default");
  const current = currentModel(session);
  const models = listed.length === 0 && current !== null ? [current] : listed;
  const effort = session.effort ?? session.appliedEffort;
  const nameless = session.models.length === 0 && current !== null && !hasModelName(current);
  const late = useLater(nameless, NAME_WAIT_MS, 0);
  const unnamed = current === null || (nameless && !late);
  const [roomy] = useState(unnamed);
  const modelSections: MenuSection[] = [
    ...(session.models.length > 0
      ? []
      : [{ key: "later", title: i18n.t("chat.options.modelsLater"), items: [] }]),
    {
      key: "model",
      title: i18n.t("chat.options.model"),
      items: models.map((model) => ({
        key: model.value,
        label: modelName(model),
        checked: model.value === current?.value,
        onSelect: () => {
          if (model.value !== current?.value) {
            onOptions({ model: model.value });
          }
        },
      })),
    },
  ];
  return (
    <>
      <Menu className="pill" sections={modelSections} side="top">
        <Brain className="icon-sm" />
        <span className="pill-model" data-roomy={roomy || undefined}>
          <span className="pill-words">
            {unnamed ? null : <span className="pill-name">{modelName(current)}</span>}
            {effort === null || (nameless && !late) ? null : (
              <span className="pill-suffix">{effortLabel(i18n, effort)}</span>
            )}
          </span>
        </span>
      </Menu>
      {session.account === null ? null : (
        <AccountMenu
          i18n={i18n}
          account={session.account}
          onAccount={onAccount}
          {...(onFix === undefined ? {} : { onFix })}
        />
      )}
      <span className="pill-end">
        <ModePill
          i18n={i18n}
          session={session}
          fileDefault={fileDefault}
          onOptions={onOptions}
          Panel={modePanel}
        />
      </span>
    </>
  );
}

function AccountMenu({
  i18n,
  account,
  onAccount,
  onFix,
}: {
  readonly i18n: I18n;
  readonly account: ChatAccount;
  readonly onAccount: (mode: string) => void;
  readonly onFix?: (fix: Fix) => void;
}) {
  const pick = (mode: string) => () => {
    if (mode !== account.mode) {
      onAccount(mode);
    }
  };
  const sections: MenuSection[] = [
    {
      key: "account",
      title: i18n.t("chat.account.title"),
      items: [
        {
          key: "auto",
          label: i18n.t("chat.account.auto"),
          checked: account.mode === "auto",
          onSelect: pick("auto"),
        },
        ...account.choices.map((choice) => ({
          key: choice.id,
          label: choice.limited ? i18n.t("chat.account.limited", { name: choice.label }) : choice.label,
          checked: account.mode === choice.id,
          onSelect: pick(choice.id),
        })),
        ...(account.machineSignIn || account.mode === "machine"
          ? [
              {
                key: "machine",
                label: i18n.t(account.machineSignIn ? "chat.account.machine" : "chat.account.machineShared"),
                checked: account.mode === "machine",
                disabled: !account.machineSignIn,
                onSelect: pick("machine"),
              },
            ]
          : []),
      ],
    },
    ...(onFix === undefined
      ? []
      : [
          {
            key: "manage",
            items: [
              {
                key: "accounts",
                label: i18n.t("chat.account.manage"),
                onSelect: () => onFix("accounts"),
              },
            ],
          },
        ]),
  ];
  const label =
    account.mode === "machine"
      ? i18n.t("chat.account.machine")
      : account.mode === "auto"
        ? account.activeLabel === null
          ? i18n.t("chat.account.auto")
          : i18n.t("chat.account.autoActive", { name: account.activeLabel })
        : (account.names.get(account.mode) ?? i18n.t("chat.account.unknown"));
  return (
    <Menu className="pill" sections={sections} side="top">
      <KeyRound className="icon-sm" />
      <span className="pill-label">{label}</span>
    </Menu>
  );
}

function useKeptText(drafts: DraftPort, sessionId: string): string {
  const [text, setText] = useState(() => drafts.read(sessionId));
  useEffect(() => {
    setText(drafts.read(sessionId));
    return drafts.watch((id) => {
      if (id === sessionId) {
        setText(drafts.read(sessionId));
      }
    });
  }, [drafts, sessionId]);
  return text.trim();
}

function ReadOnlyBar({
  i18n,
  session,
  onFix,
  composerDrafts = MEMORY_DRAFTS,
}: Pick<ChatViewProps, "i18n" | "session" | "onFix" | "composerDrafts">) {
  const kept = useKeptText(composerDrafts, session.id);
  return (
    <div className="composer">
      {kept === "" ? null : (
        <div className="kept-text">
          <span>{i18n.t("chat.kept")}</span>
          <CopyLine text={kept} label={i18n.t("chat.copyLine")} copiedLabel={i18n.t("chat.copied")} />
        </div>
      )}
      <div className="archived-bar">
        <LockKeyhole className="icon-sm" />
        <span>{i18n.t("chat.readOnly", { machine: session.machine })}</span>
        {onFix === undefined ? null : (
          <button type="button" className="btn btn-outline" onClick={() => onFix("newSession")}>
            {i18n.t("chat.fix.newSession")}
          </button>
        )}
      </div>
    </div>
  );
}

function ArchivedBar({
  i18n,
  session,
  onArchive,
  composerDrafts = MEMORY_DRAFTS,
}: Pick<ChatViewProps, "i18n" | "session" | "onArchive" | "composerDrafts">) {
  const kept = useKeptText(composerDrafts, session.id) !== "";
  return (
    <div className="composer">
      <div className="archived-bar">
        <Archive className="icon-sm" />
        <span>{i18n.t(kept ? "chat.archivedKept" : "chat.archived")}</span>
        <button type="button" className="btn btn-outline" onClick={() => onArchive(false)}>
          <ArchiveRestore className="icon-sm" />
          {i18n.t("chat.session.unarchive")}
        </button>
      </div>
    </div>
  );
}

function isTouchOnly(): boolean {
  return (
    typeof matchMedia === "function" &&
    matchMedia("(pointer: coarse)").matches &&
    !matchMedia("(any-pointer: fine)").matches
  );
}

function serverSign(i18n: I18n, servers: readonly ServerTrouble[]): string {
  const [first, ...others] = servers;
  return first === undefined || others.length > 0
    ? i18n.t("chat.servers.many", { n: servers.length })
    : i18n.t(`chat.servers.${first.state}`, { name: first.name });
}

const NO_UPLOADS: readonly UploadedFile[] = [];
const NO_PATHS: readonly string[] = [];
const COMPOSING = 229;
const NO_READY: FilesReady = "none";
const TROUBLE_NOTES: Readonly<Record<FileTrouble, string>> = {
  lost: "chat.files.anyLost",
  gone: "chat.files.anyGone",
  failed: "chat.files.anyFailed",
  tooLarge: "chat.files.anyLarge",
};

const Composer = memo(function Composer({
  i18n,
  session,
  files,
  fileDefault,
  onSend,
  onInterrupt,
  onOptions,
  onAccount,
  composerDrafts = MEMORY_DRAFTS,
  maxText,
  sendKey = "ctrlEnter",
  idea,
  contextPanel,
  modePanel,
  slashCommands,
  mentions,
  onServers,
  onHubCommand,
  onFix,
  onUntold,
  saidBefore,
}: Pick<
  ChatViewProps,
  | "i18n"
  | "session"
  | "files"
  | "fileDefault"
  | "onSend"
  | "onInterrupt"
  | "onOptions"
  | "onAccount"
  | "composerDrafts"
  | "maxText"
  | "sendKey"
  | "slashCommands"
  | "mentions"
  | "onServers"
  | "onHubCommand"
  | "onFix"
  | "onUntold"
  | "contextPanel"
  | "modePanel"
> & { readonly idea: string | null; readonly saidBefore: () => readonly string[] }) {
  const sessionId = session.id;
  const store = composerDrafts;
  const [text, setTextState] = useState(() => store.read(sessionId));
  const [failure, setFailure] = useState<"failed" | "tooLong" | "waiting" | null>(null);
  const [refusal, setRefusal] = useState("");
  const ready = useFiles(files, (port) => readyOf(port.list(sessionId)), NO_READY);
  const trouble = useFiles(files, (port) => troubleOf(port.list(sessionId)), null);
  const refused = useFiles(files, (port) => whyFailed(port.list(sessionId)), null);
  const troubled = useFiles(files, (port) => countIn(port.list(sessionId), trouble), 0);
  const problem = useFiles(files, (port) => port.problem(sessionId), null);
  const [asked, setAsked] = useState(0);
  if (failure === "waiting" && ready !== "waiting") {
    setFailure(null);
  }
  const picker = useRef<HTMLInputElement>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  const synced = useRef(text);
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);
  const busy = INTERRUPTIBLE.has(session.status);
  const [touchOnly] = useState(isTouchOnly);
  const recalled = useRef<Recalled | null>(null);
  const enterSends = sendKey === "enter" && !touchOnly;
  const empty = text.trim() === "" && ready === "none";
  const offered = text === "" && ready === "none" ? idea : null;
  const interrupting = busy && text.trim() === "" && ready !== "ready";
  const [firstButton] = useState(interrupting);
  const [swapped, setSwapped] = useState(false);
  if (!swapped && interrupting !== firstButton) {
    setSwapped(true);
  }
  const setText = (value: string): void => {
    synced.current = value;
    store.write(sessionId, value);
    setTextState(value);
  };
  useEffect(
    () =>
      store.watch((id, value) => {
        if (id === sessionId && !sameDraft(value, synced.current)) {
          synced.current = value;
          flushSync(() => {
            setTextState(value);
            setCaret(null);
          });
        }
      }),
    [store, sessionId],
  );
  const fitted = useRef<string | null>(null);
  useEffect(() => {
    const element = area.current;
    if (element === null || fitted.current === text) {
      return;
    }
    fitted.current = text;
    element.style.height = "auto";
    element.style.height = `${Math.min(element.scrollHeight, 192)}px`;
  }, [text]);
  const menuId = useId();
  const query = slashQuery(text);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const [typed, setTyped] = useState(false);
  const claude = useClaudeCommands(slashCommands, sessionId);
  const menuOpen =
    typed &&
    query !== null &&
    text !== dismissed &&
    (slashCommands !== undefined || onHubCommand !== undefined);
  const entries =
    menuOpen && query !== null
      ? slashEntries(i18n, query, claude.commands)
      : { hub: NO_SLASH, claude: NO_SLASH };
  const options = [...entries.hub, ...entries.claude];
  const [caret, setCaret] = useState<number | null>(null);
  const [closedAt, setClosedAt] = useState<number | null>(null);
  if (closedAt !== null && text.charAt(closedAt) !== "@") {
    setClosedAt(null);
  }
  const caretAfter = useRef<number | null>(null);
  const word = mentions === undefined || caret === null || menuOpen ? null : mentionAt(text, caret);
  const mention = word === null || word.from === closedAt ? null : word;
  const offers = useMentions(mentions, sessionId, mention?.query ?? null);
  const paths = offers.paths ?? NO_PATHS;
  const mentionOpen = mention !== null && paths.some((path) => path !== mention.query);
  const listed = mentionOpen ? `@${mention.query}` : query;
  const [activeFor, setActiveFor] = useState(listed);
  const [active, setActive] = useState<number | null>(null);
  const [marked, setMarked] = useState<string | null>(null);
  const [moved, setMoved] = useState(false);
  if (activeFor !== listed) {
    setActiveFor(listed);
    setActive(null);
    setMarked(null);
    setMoved(false);
  }
  const markedAt = marked === null ? -1 : paths.indexOf(marked);
  const count = mentionOpen ? paths.length : options.length;
  const current = mentionOpen ? Math.max(0, markedAt) : Math.min(active ?? closest(options), count - 1);
  useLayoutEffect(() => {
    if (caretAfter.current !== null) {
      area.current?.setSelectionRange(caretAfter.current, caretAfter.current);
      caretAfter.current = null;
    }
  });
  const pickPath = (path: string): void => {
    if (mention !== null) {
      const put = putMention(text, mention, path);
      caretAfter.current = put.caret;
      setCaret(put.caret);
      setText(put.text);
      area.current?.focus();
    }
  };
  const pick = (entry: SlashEntry): void => {
    if (entry.pick.kind === "hub") {
      setText("");
      onHubCommand?.(entry.pick.name, "");
    } else {
      setText(`/${entry.pick.name} `);
    }
    area.current?.focus();
  };
  const send = (): void => {
    const value = closeMentions(text.trim());
    if (empty) {
      return;
    }
    if (ready === "waiting") {
      setFailure("waiting");
      return;
    }
    if (ready === "stuck") {
      setAsked(asked + 1);
      return;
    }
    if (RELOADS_COMMANDS.test(value)) {
      claude.refresh();
    }
    const hub = onHubCommand === undefined ? null : hubCommandOf(value);
    if (hub !== null) {
      setFailure(null);
      setText("");
      onHubCommand?.(hub.name, hub.args);
      return;
    }
    if (maxText !== undefined && value.length > maxText) {
      setFailure("tooLong");
      return;
    }
    setFailure(null);
    const sent = files?.take(sessionId) ?? NO_UPLOADS;
    setText("");
    let sending: Promise<void>;
    try {
      sending = Promise.resolve(onSend(value, sent));
    } catch (error) {
      sending = Promise.reject(error);
    }
    sending.then(
      () => files?.accepted(sent),
      (error: unknown) => {
        restoreDraft(store, sessionId, value);
        files?.giveBack(sessionId, sent, error);
        if (!here.current) {
          onUntold?.(sessionId, error);
          return;
        }
        setRefusal(problemText(i18n, error).why);
        setFailure(goneFiles(sent, error).length > 0 ? null : "failed");
      },
    );
  };
  const onCompact = (): void => {
    setFailure(null);
    new Promise<void>((done) => done(onSend("/compact", NO_UPLOADS))).catch((error: unknown) => {
      if (here.current) {
        setRefusal(problemText(i18n, error).why);
        setFailure("failed");
      } else {
        onUntold?.(sessionId, error);
      }
    });
  };
  const back = useCallback((): void => {
    if (!touchOnly) {
      area.current?.focus();
    }
  }, [touchOnly]);
  const fileLine = (key: string): string => i18n.t(`chat.files.${key}`, { limit: FILE_LIMITS.perMessage });
  const holding =
    problem === "full" || problem === "hubFull"
      ? fileLine(problem)
      : trouble === "failed" && refused !== null
        ? `${i18n.t("chat.files.refused")} ${problemLine(reasonText(i18n, refused))}`
        : trouble !== null
          ? countLabel(i18n, TROUBLE_NOTES[trouble], troubled)
          : ready === "stuck"
            ? fileLine("tooMany")
            : failure === "waiting"
              ? fileLine("waiting")
              : null;
  const tooLong =
    failure === "tooLong" && maxText !== undefined && text.trim().length > maxText
      ? i18n.t("chat.tooLong", { limit: new Intl.NumberFormat(i18n.locale).format(maxText) })
      : null;
  const fileNote = holding ?? (tooLong === null && problem !== null ? fileLine(problem) : null);
  const note =
    fileNote ?? tooLong ?? (failure === "failed" ? i18n.t("chat.sendFailed", { why: refusal }) : null);
  const mode = useWanted(session.permissionMode, sessionId);
  const takeIdea = (): void => {
    if (offered !== null) {
      setText(offered);
      area.current?.focus();
    }
  };
  const onKey = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (event.nativeEvent.isComposing || event.keyCode === COMPOSING) {
      return;
    }
    if (
      offered !== null &&
      event.key === "Tab" &&
      !(event.shiftKey || event.ctrlKey || event.altKey || event.metaKey)
    ) {
      event.preventDefault();
      takeIdea();
      return;
    }
    if (mentionOpen) {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        setClosedAt(mention.from);
        return;
      }
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        setMarked(paths[(current + (event.key === "ArrowDown" ? 1 : -1) + count) % count] ?? null);
        setMoved(true);
        return;
      }
      const path = paths[current];
      const plain = !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey;
      const meant = offers.fresh || (moved && markedAt >= 0);
      if (plain && (event.key === "Tab" || (event.key === "Enter" && (meant || enterSends)))) {
        event.preventDefault();
        if (path !== undefined && meant) {
          pickPath(path);
        }
        return;
      }
    }
    if (menuOpen) {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        setDismissed(text);
        return;
      }
      const chosen = current < 0 ? undefined : options[current];
      if (chosen !== undefined) {
        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          event.preventDefault();
          const step = event.key === "ArrowDown" ? 1 : -1;
          setActive((current + step + options.length) % options.length);
          return;
        }
        if ((event.key === "Enter" && !event.shiftKey) || (event.key === "Tab" && !event.shiftKey)) {
          event.preventDefault();
          pick(chosen);
          return;
        }
      }
    }
    const { selectionStart, selectionEnd } = event.currentTarget;
    const upwards = event.key === "ArrowUp";
    const edge = upwards ? text.slice(0, selectionStart) : text.slice(selectionEnd);
    const older =
      (upwards || event.key === "ArrowDown") &&
      !(event.shiftKey || event.ctrlKey || event.altKey || event.metaKey) &&
      ready === "none" &&
      selectionStart === selectionEnd &&
      !edge.includes("\n")
        ? recall(saidBefore(), text, recalled.current, upwards ? -1 : 1)
        : null;
    if (older !== null) {
      event.preventDefault();
      recalled.current = older;
      setText(older.text);
      setCaret(null);
      return;
    }
    if (
      event.key === "ArrowUp" &&
      ready !== "none" &&
      event.currentTarget.selectionStart === 0 &&
      event.currentTarget.selectionEnd === 0
    ) {
      event.preventDefault();
      event.currentTarget.form?.querySelector<HTMLElement>(".file:last-child .file-x")?.focus();
    } else if (
      event.key === "Enter" &&
      (event.ctrlKey || event.metaKey || (enterSends && !event.shiftKey && !event.altKey))
    ) {
      event.preventDefault();
      send();
    } else if (event.key === "Tab" && event.shiftKey && !event.ctrlKey && !event.altKey && !event.metaKey) {
      event.preventDefault();
      const next = nextMode(mode.get() ?? session.permissionMode);
      mode.set(next);
      onOptions({ permissionMode: next });
    }
  };
  return (
    <form
      className="composer"
      onSubmit={(event) => {
        event.preventDefault();
        send();
      }}
    >
      <div className="prompt">
        {menuOpen ? (
          <SlashMenu
            i18n={i18n}
            id={menuId}
            hub={entries.hub}
            claude={entries.claude}
            claudeKnown={claude.commands !== null}
            active={current}
            onActive={setActive}
            onPick={pick}
          />
        ) : null}
        {mentionOpen ? (
          <MentionMenu
            i18n={i18n}
            id={menuId}
            paths={paths}
            active={current}
            onActive={(index) => setMarked(paths[index] ?? null)}
            onPick={pickPath}
          />
        ) : null}
        {files === undefined ? null : (
          <FileTray
            i18n={i18n}
            files={files}
            sessionId={sessionId}
            note={note}
            asked={asked}
            onEmpty={back}
          />
        )}
        <textarea
          ref={area}
          rows={1}
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={menuOpen || mentionOpen}
          aria-controls={menuOpen || mentionOpen ? menuId : undefined}
          aria-activedescendant={
            (menuOpen || mentionOpen) && current >= 0 ? `${menuId}-${current}` : undefined
          }
          value={text}
          aria-label={i18n.t("chat.placeholder.touch")}
          placeholder={
            offered ??
            i18n.t(
              touchOnly
                ? "chat.placeholder.touch"
                : enterSends
                  ? "chat.placeholder.enter"
                  : "chat.placeholder",
            )
          }
          data-idea={offered === null ? undefined : touchOnly ? "touch" : "key"}
          onChange={({ target: { value, selectionEnd } }) => {
            setTyped(true);
            setCaret(selectionEnd);
            setText(value);
          }}
          onBlur={() => setCaret(null)}
          onSelect={({ currentTarget: { selectionStart, selectionEnd } }) => {
            if (selectionStart !== caret || selectionEnd !== caret) {
              setCaret(null);
            }
          }}
          onKeyDown={onKey}
          onPaste={(event) => {
            const pasted = [...event.clipboardData.files];
            if (
              files !== undefined &&
              pasted.length > 0 &&
              event.clipboardData.getData("text/plain") === ""
            ) {
              event.preventDefault();
              files.add(sessionId, pasted);
            }
          }}
        />
        {offered === null ? null : touchOnly ? (
          <button
            type="button"
            className="btn btn-outline idea-use"
            aria-label={i18n.t("chat.idea.takeNamed", { text: offered })}
            onClick={takeIdea}
          >
            <Sparkles className="icon-sm" />
            {i18n.t("chat.idea.touch")}
          </button>
        ) : (
          <Tip label={i18n.t("chat.idea.take")}>
            <button
              type="button"
              className="idea-take"
              aria-label={i18n.t("chat.idea.takeNamed", { text: offered })}
              onClick={takeIdea}
            >
              {i18n.t("chat.idea.key")}
            </button>
          </Tip>
        )}
        <div className="prompt-bar">
          {files === undefined ? null : (
            <>
              <Tip label={i18n.t("chat.files.add")}>
                <button
                  type="button"
                  className="btn btn-ghost btn-icon btn-round"
                  aria-label={i18n.t("chat.files.add")}
                  onClick={() => picker.current?.click()}
                >
                  <Plus className="icon" />
                </button>
              </Tip>
              <input
                ref={picker}
                type="file"
                multiple
                hidden
                onChange={(event) => {
                  files.add(sessionId, [...(event.target.files ?? [])]);
                  event.target.value = "";
                  back();
                }}
              />
            </>
          )}
          <OptionMenus
            i18n={i18n}
            session={session}
            onOptions={onOptions}
            onAccount={onAccount}
            {...(onFix === undefined ? {} : { onFix })}
            {...(fileDefault === undefined ? {} : { fileDefault })}
            {...(modePanel === undefined ? {} : { modePanel })}
          />
          {busy ? (
            <Tip label={i18n.t("chat.interrupt")}>
              <button
                aria-label={i18n.t("chat.interrupt")}
                key="interrupt"
                type="button"
                className="btn btn-outline btn-icon btn-round"
                data-swap={swapped ? "" : undefined}
                onClick={onInterrupt}
              >
                <Square className="icon-sm" />
              </button>
            </Tip>
          ) : null}
          {interrupting ? null : (
            <Tip label={i18n.t("chat.send")}>
              <button
                aria-label={i18n.t("chat.send")}
                key="send"
                type="submit"
                className="btn btn-primary btn-icon btn-round"
                data-swap={swapped ? "" : undefined}
                disabled={empty || ready === "waiting" || ready === "stuck"}
              >
                <ArrowUp className="icon" />
              </button>
            </Tip>
          )}
        </div>
      </div>
      <div className="cstatus">
        {note === null ? null : (
          <span className="cstatus-err" data-line={fileNote === null ? undefined : ""}>
            {note}
          </span>
        )}
        {onServers === undefined || session.servers === undefined || session.servers.length === 0 ? null : (
          <button type="button" className="cstatus-servers" onClick={onServers}>
            <Unplug className="icon-sm" />
            {serverSign(i18n, session.servers)}
          </button>
        )}
        {session.limits === null ? null : <LimitsCard i18n={i18n} limits={session.limits} />}
        {session.context === null ? null : (
          <ContextCard
            i18n={i18n}
            context={{ categories: [], ...session.context }}
            folder={session.cwd}
            Panel={contextPanel}
            onCompact={session.compacting ? undefined : onCompact}
          >
            <ContextRing percent={session.context.percent} />
            {i18n.t("chat.context", { percent: session.context.percent })}
          </ContextCard>
        )}
      </div>
    </form>
  );
}, sameApartFromThinking);

function carriesFiles(event: DragEvent<HTMLElement>): boolean {
  return (
    event.target instanceof Node &&
    event.currentTarget.contains(event.target) &&
    event.dataTransfer.types.includes("Files")
  );
}

function lastSeq(rows: readonly Row[]): number {
  return rows.reduce((max, row) => Math.max(max, row.seq), 0);
}

const BURST_MS = 400;
const ENTER_MS = 1000;

function useEnterBaseline(sessionId: string, loaded: boolean, rows: readonly Row[]): number {
  const seqNow = (): number => (loaded ? lastSeq(rows) : Number.POSITIVE_INFINITY);
  const [baseline, setBaseline] = useState(() => ({ sessionId, loaded, seq: seqNow() }));
  const burst = useRef({
    sessionId,
    last: seqNow(),
    at: Number.NEGATIVE_INFINITY,
    floor: Number.NEGATIVE_INFINITY,
  });
  if (baseline.sessionId !== sessionId || baseline.loaded !== loaded) {
    const next = { sessionId, loaded, seq: seqNow() };
    setBaseline(next);
    burst.current = {
      sessionId,
      last: next.seq,
      at: Number.NEGATIVE_INFINITY,
      floor: Number.NEGATIVE_INFINITY,
    };
    return next.seq;
  }
  const last = lastSeq(rows);
  const state = burst.current;
  if (loaded && last > state.last) {
    const at = performance.now();
    if (at - state.at < BURST_MS) {
      state.floor = last;
    }
    state.at = at;
    state.last = last;
  }
  return Math.max(baseline.seq, state.floor);
}

function sameRow(a: Row, b: Row): boolean {
  if (a.type !== b.type || a.key !== b.key || a.seq !== b.seq) {
    return false;
  }
  if (a.type === "tool" && b.type === "tool") {
    return (
      a.steps === b.steps &&
      a.toolUseId === b.toolUseId &&
      a.result?.text === b.result?.text &&
      a.result?.isError === b.result?.isError &&
      a.result?.pictures?.length === b.result?.pictures?.length &&
      a.denied?.reason === b.denied?.reason &&
      a.tookMs === b.tookMs &&
      a.cut === b.cut
    );
  }
  if (a.type === "user" && b.type === "user") {
    return a.state === b.state && a.untaken === b.untaken && a.late === b.late;
  }
  if (a.type === "notice" && b.type === "notice" && a.subtype === "peer_held") {
    return a.data === b.data;
  }
  if (a.type === "result" && b.type === "result") {
    return a.costUsd === b.costUsd;
  }
  if (a.type === "permission" && b.type === "permission") {
    return a.outcome === b.outcome;
  }
  return true;
}

export function stabilizeRows(
  previous: ReadonlyMap<string, Row>,
  rows: readonly Row[],
): { readonly rows: Row[]; readonly byKey: Map<string, Row> } {
  const byKey = new Map<string, Row>();
  const stable = rows.map((row) => {
    const before = previous.get(row.key);
    const kept = before !== undefined && sameRow(before, row) ? before : row;
    byKey.set(row.key, kept);
    return kept;
  });
  return { rows: stable, byKey };
}

const LOOK_BACK = 30;
const STILL_MS = 2500;

export function movesInSight(rows: readonly Row[]): boolean {
  return rows
    .slice(-LOOK_BACK)
    .some(
      (row) =>
        (row.type === "tool" && row.result === null && row.cut !== true) ||
        (row.type === "assistant" && row.draft === true),
    );
}

const betweenTurns = (last: Row | undefined): boolean => last?.type === "user" || last?.type === "result";

const THOUGHT_HOLD_MS = 300;
const SENT_NOW_MS = 3000;

function ThinkingSign({
  i18n,
  thinking,
  goesOn,
}: {
  readonly i18n: I18n;
  readonly thinking: ChatSession["thinking"];
  readonly goesOn: boolean;
}) {
  const last = useRef(thinking);
  last.current = thinking ?? last.current;
  const over = useLater(thinking === null, THOUGHT_HOLD_MS, 0);
  const shown = thinking ?? (over || !goesOn ? null : last.current);
  return shown === null ? null : (
    <p className="log-thinking">
      <Brain className="icon-sm" />
      <span>
        {i18n.t("chat.thinking", {
          tokens: new Intl.NumberFormat(i18n.locale, { notation: "compact" }).format(shown.tokens),
          time: `${shown.seconds} ${i18n.locale === "tr" ? "sn" : "s"}`,
        })}
      </span>
    </p>
  );
}

function WorkingSign({ i18n, on }: { readonly i18n: I18n; readonly on: boolean }) {
  return useLater(on, STILL_MS, 0) ? (
    <p className="log-thinking log-still" role="status">
      <LoaderCircle className="icon-sm spin" />
      <span>{i18n.t("chat.still")}</span>
    </p>
  ) : null;
}

interface Shown {
  readonly rows: Row[];
  readonly blocks: Presented["blocks"];
  readonly open: boolean;
}

function useStableRows(sessionId: string, items: readonly ItemLike[], whole: boolean): Shown {
  const cache = useRef<{ sessionId: string; presented: Presented | null }>({ sessionId, presented: null });
  return useMemo(() => {
    const previous = cache.current.sessionId === sessionId ? cache.current.presented : null;
    const presented = presentMore(previous, items, whole);
    cache.current = { sessionId, presented };
    const { blocks, open } = presented;
    if (presented.resumed || previous === null) {
      return { rows: [...shownRows(presented)], blocks, open };
    }
    return {
      rows: stabilizeRows(new Map(previous.rows.map((row) => [row.key, row])), shownRows(presented)).rows,
      blocks,
      open,
    };
  }, [sessionId, items, whole]);
}

const NEAR_TOP = 600;
const NEAR_END = 48;
const OPENING_MS = 2000;
const OUTGOING_REACH = 40;
const ROW_ESTIMATE = 96;
const MIN_OVERSCAN = 600;
const FALLBACK_ROWS = 40;

export interface ChatPlace {
  readonly opened: Map<string, boolean>;
  readonly sizes: Sizes;
  readonly anchor: Anchor | null;
  readonly seq: number;
  readonly target: ChatTarget | null;
}

export type ChatPlaces = Map<string, ChatPlace>;

const PLACES_KEPT = 40;

interface PendingOlder {
  readonly sessionId: string;
  readonly height: number;
  readonly top: number;
}

function anchorOf(log: HTMLElement, list: HTMLElement | null): Anchor | null {
  const box = log.getBoundingClientRect();
  if (list === null || box.height === 0) {
    return null;
  }
  for (const child of list.children) {
    const rect = child.getBoundingClientRect();
    if (rect.top >= box.bottom) {
      return null;
    }
    if (child instanceof HTMLElement && child.dataset.key !== undefined && rect.bottom > box.top) {
      return { key: child.dataset.key, offset: rect.top - box.top };
    }
  }
  return null;
}

function rowElement(list: HTMLElement | null, key: string): HTMLElement | null {
  for (const child of list?.children ?? []) {
    if (child instanceof HTMLElement && child.dataset.key === key) {
      return child;
    }
  }
  return null;
}

const nearEnd = (log: HTMLElement, reach = NEAR_END): boolean =>
  log.scrollHeight - log.scrollTop - log.clientHeight < reach;

function inSight(log: HTMLElement, row: HTMLElement | null): boolean {
  const box = log.getBoundingClientRect();
  const rect = row?.getBoundingClientRect();
  return rect !== undefined && rect.bottom > box.top && rect.top < box.bottom;
}

function holdAnchor(log: HTMLElement, list: HTMLElement | null, anchor: Anchor): boolean {
  const child = rowElement(list, anchor.key);
  if (child === null) {
    return false;
  }
  const delta = child.getBoundingClientRect().top - log.getBoundingClientRect().top - anchor.offset;
  if (Math.abs(delta) >= 0.5) {
    log.scrollTop += delta;
  }
  return true;
}

const JUMP_PAGES = 40;
const JUMP_OFFSET = 12;
const FOUND_OFFSET = 180;

const SPOKEN: ReadonlySet<Row["type"]> = new Set(["user", "assistant", "signin"]);

interface Jump {
  sessionId: string | null;
  readonly task: ChatTask;
  pages: number;
  asked: number | null;
}

function openCard(element: HTMLElement): void {
  const details = element.querySelector("details");
  if (details !== null) {
    details.open = true;
  }
}

function showFound(element: HTMLElement): void {
  delete element.dataset.found;
  element.getBoundingClientRect();
  element.dataset.found = "";
  if (!(document.activeElement instanceof HTMLTextAreaElement)) {
    focusGently(element.querySelector("summary"));
  }
}

const WORKING: ReadonlySet<ChatStatus> = new Set(["starting", "busy", "background"]);
const INTERRUPTIBLE: ReadonlySet<ChatStatus> = new Set(["starting", "busy", "waiting_answer"]);
const TOOK_IT: ReadonlySet<ChatStatus> = new Set([
  "ready",
  "busy",
  "background",
  "waiting_answer",
  "limited",
  "failed",
]);

const isLate = (row: Row | undefined): boolean => row?.type === "user" && row.late === true;

const endOfTalk = (rows: readonly Row[], open: boolean): number =>
  rows.findLastIndex((row) => !isLate(row) && !(open && row.type === "user" && row.unsent === true)) + 1;

function lastTalk(rows: readonly Row[]): number {
  let index = rows.length - 1;
  for (let row = rows[index]; row?.type === "permission" || isLate(row); row = rows[index]) {
    index -= 1;
  }
  return index;
}

function gapOf(rows: readonly Row[], index: number): RowGap {
  const previous = rows[index - 1];
  const row = rows[index];
  return previous !== undefined &&
    row !== undefined &&
    STEP_ROWS.has(previous.type) &&
    STEP_ROWS.has(row.type)
    ? "step"
    : "row";
}

interface Sizes {
  sessionId: string;
  readonly byKey: Map<string, number>;
  total: number;
  estimate: number | null;
}

const ESTIMATE_FROM = 30;

function freshSizes(sessionId: string): Sizes {
  return { sessionId, byKey: new Map(), total: 0, estimate: null };
}

function sizesOf(sizes: Sizes, rows: readonly Row[]): number[] {
  const estimate = sizes.estimate ?? (sizes.byKey.size === 0 ? ROW_ESTIMATE : sizes.total / sizes.byKey.size);
  return rows.map((row) => sizes.byKey.get(row.key) ?? estimate);
}

interface Head {
  readonly key: string;
  readonly offset: number;
}

const HEADS = 12;

function headsOf(rows: readonly Row[], sizes: readonly number[]): Head[] {
  const heads: Head[] = [];
  let offset = 0;
  for (let index = 0; index < Math.min(HEADS, rows.length); index++) {
    heads.push({ key: rows[index]?.key ?? "", offset });
    offset += sizes[index] ?? 0;
  }
  return heads;
}

function prependedBy(rows: readonly Row[], heads: readonly Head[], sizes: readonly number[]): number {
  if (heads.length === 0 || rows[0]?.key === heads[0]?.key) {
    return 0;
  }
  const wanted = new Map(heads.map((head) => [head.key, head.offset]));
  let offset = 0;
  for (let index = 0; index < rows.length; index++) {
    const before = wanted.get(rows[index]?.key ?? "");
    if (before !== undefined) {
      return offset - before;
    }
    offset += sizes[index] ?? 0;
  }
  return 0;
}

const DRAFT_KEY = /^m:(.+):(\d+)$/;

function isWritten(key: string, blocks: Presented["blocks"]): boolean {
  const [, message = "", index = ""] = DRAFT_KEY.exec(key) ?? [];
  return (blocks.get(message) ?? 0) > Number(index);
}

function withDrafts(
  rows: Row[],
  drafts: ReadonlyMap<string, string> | undefined,
  blocks: Presented["blocks"],
): Row[] {
  if (drafts === undefined || drafts.size === 0) {
    return rows;
  }
  const seq = lastSeq(rows);
  const extra: Row[] = [];
  for (const [key, text] of drafts) {
    if (!isWritten(key, blocks) && text.trim() !== "") {
      extra.push({ type: "assistant", key, seq, text, draft: true });
    }
  }
  return extra.length === 0 ? rows : rows.toSpliced(endOfTalk(rows, false), 0, ...extra);
}

function withOutgoing(
  rows: Row[],
  outgoing: readonly OutgoingMessage[] | undefined,
  offline: boolean,
): Row[] {
  if (outgoing === undefined || outgoing.length === 0) {
    return rows;
  }
  const recent = new Set(rows.slice(-OUTGOING_REACH).map((row) => row.key));
  const seq = lastSeq(rows);
  const extra: Row[] = [];
  for (const message of outgoing) {
    const key = userKey(message.opId);
    if (!recent.has(key)) {
      extra.push({
        type: "user",
        key,
        seq,
        text: message.text,
        unsent: true,
        ...(message.files === undefined ? {} : { files: sentAs(message.files) }),
        ...(offline && !message.accepted ? { waiting: true } : {}),
      });
    }
  }
  return extra.length === 0 ? rows : [...rows, ...extra];
}

const BUSY_STATUSES: ReadonlySet<number | null> = new Set([503, 529]);
const TOO_MANY = 429;

function RetrySign({ i18n, retry }: { readonly i18n: I18n; readonly retry: ApiRetry }) {
  const now = useNow(true);
  const why = i18n.t(
    retry.status === null
      ? "chat.retry.away"
      : retry.status === TOO_MANY
        ? "chat.retry.limited"
        : BUSY_STATUSES.has(retry.status)
          ? "chat.retry.busy"
          : "chat.retry.other",
    { status: retry.status ?? "" },
  );
  const left = retry.until - now;
  return (
    <p className="log-thinking">
      <CloudAlert className="icon-sm" />
      <span>
        {i18n.t(left > 0 ? "chat.retry.in" : "chat.retry.now", {
          why,
          time: formatElapsed(i18n, left + 999),
          attempt: retry.attempt,
          most: retry.most,
        })}
      </span>
    </p>
  );
}

export function ChatView(props: ChatViewProps) {
  const { i18n, session, loaded, older, places, onLoadOlder, onLoadNewer, onLeavePast } = props;
  const newer = props.newer ?? "none";
  const inPast = newer !== "none";
  const place = props.place === undefined || props.place === 0 ? session.id : `${session.id}@${props.place}`;
  const outgoing = inPast ? undefined : props.outgoing;
  const { rows: stable, blocks, open } = useStableRows(place, props.items, older === "none");
  const offline = props.offline === true;
  const working = !inPast && (session.status === "busy" || session.status === "starting");
  const problem = inPast ? null : (session.problem ?? null);
  const waits = !inPast && session.status === "message_waiting";
  const held = useRef({ sessionId: place, seq: 0 });
  if (held.current.sessionId !== place) {
    held.current = { sessionId: place, seq: 0 };
  }
  if (loaded && !inPast && (waits || problem !== null || session.status === "failed")) {
    held.current.seq = lastSeq(stable);
  }
  const sentUpTo = !waits && problem === null && TOOK_IT.has(session.status) ? held.current.seq : 0;
  const said = useMemo(
    () => settleNotices(withoutAskingTools(stable), working, sentUpTo),
    [stable, working, sentUpTo],
  );
  const droppedKey = useMemo(() => (problem === null ? null : droppedOutOfReach(said)), [said, problem]);
  const openKey = useMemo(
    () => droppedKey ?? openNotice(said, problem?.problem),
    [droppedKey, said, problem],
  );
  const openRow = useMemo(
    () => (openKey === null ? undefined : said.findLast((entry) => entry.key === openKey)),
    [said, openKey],
  );
  const covered = problem !== null && (droppedKey !== null || coversStanding(openRow, problem));
  const standing = covered ? null : problem;
  const rows = useMemo(
    () => withOutgoing(inPast ? said : withDrafts(said, props.drafts, blocks), outgoing, offline),
    [said, inPast, props.drafts, blocks, outgoing, offline],
  );
  const retry = useMemo(() => (working ? retryOf(props.items) : null), [working, props.items]);
  const sending = outgoing !== undefined && outgoing.length > 0;
  const resting = !inPast && session.status === "ready" && props.ideas === true && !sending;
  const idea = useMemo(() => (resting ? ideaOf(props.items) : null), [resting, props.items]);
  const baseline = useEnterBaseline(place, loaded, rows);
  const log = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLOListElement>(null);
  const frame = useRef<HTMLElement>(null);
  const stuck = useRef(true);
  const shown = useRef(place);
  const paging = useRef({ older, newer, onLoadOlder, onLoadNewer });
  const pendingOlder = useRef<PendingOlder | null>(null);
  const lastFirst = useRef<string | null>(null);
  const observed = useRef(false);
  const scroll = useRef({ top: 0, viewport: 0, seen: 0 });
  const sizes = useRef<Sizes>(places?.get(place)?.sizes ?? freshSizes(place));
  const anchor = useRef<Anchor | null>(null);
  const opened = useRef<{ sessionId: string; keys: Map<string, boolean> }>({
    sessionId: place,
    keys: places?.get(place)?.opened ?? new Map(),
  });
  const firstShown = useRef<{ sessionId: string; at: Map<string, number> } | null>(null);
  const committed = useRef<{
    sessionId: string;
    heads: readonly Head[];
    window: RowWindow | null;
    seq: number;
    opened: Map<string, boolean>;
    sizes: Sizes;
  }>({
    sessionId: place,
    heads: [],
    window: null,
    seq: 0,
    opened: opened.current.keys,
    sizes: sizes.current,
  });
  const [, redraw] = useReducer((count: number) => count + 1, 0);
  const itemsRef = useRef(props.items);
  itemsRef.current = props.items;
  const jump = useRef<Jump | null>(null);
  const landing = useRef<(Anchor & Pick<ChatTarget, "words">) | null>(null);
  const reached = useRef<ChatTarget | null>(places?.get(place)?.target ?? null);
  const settled = useRef<string | null>(null);
  const pinned = useRef(false);
  const stayed = useRef(false);
  const reading = useRef(new Set<string>());
  const settling = useRef({ sessionId: "", until: 0 });
  const [seeking, setSeeking] = useState<string | null>(null);
  const sizer = useRef<ResizeObserver | null>(null);
  const watched = useRef(new Set<Element>());
  const measuredIn = useRef(place);
  const firstKey = rows[0]?.key ?? null;
  const names = session.account?.names;
  if (sizes.current.sessionId !== place) {
    sizes.current = places?.get(place)?.sizes ?? freshSizes(place);
  }
  if (opened.current.sessionId !== place) {
    opened.current = { sessionId: place, keys: places?.get(place)?.opened ?? new Map() };
  }
  const sameSession = committed.current.sessionId === place;
  const rowSizes = sizesOf(sizes.current, rows);
  const shift = sameSession ? prependedBy(rows, committed.current.heads, rowSizes) : 0;
  const moved = committed.current.heads[0]?.key !== firstKey;
  const viewport = scroll.current.viewport;
  const overscan = Math.max(MIN_OVERSCAN, viewport);
  const following = !sameSession || stuck.current || shown.current !== place;
  const range = rowWindow(
    {
      sizes: rowSizes,
      top: (following ? null : anchoredTop(rows, rowSizes, anchor.current)) ?? scroll.current.top + shift,
      viewport,
      stuck: following,
      overscan,
      fallback: FALLBACK_ROWS,
    },
    sameSession && !moved ? committed.current.window : null,
  );
  const live = session.status !== "stopped" && session.status !== "failed";
  const asking = inPast ? undefined : !loaded ? "open" : WORKING.has(session.status) ? "unknown" : undefined;
  const lastSaid = asking === undefined ? -1 : lastTalk(said);
  const { onFix, onTakeBack } = props;
  const sentNow = useRef(Number.NEGATIVE_INFINITY);
  const passNow = props.onSendNow;
  const onSendNow = useMemo(
    () =>
      passNow === undefined
        ? undefined
        : (messageId: string) => {
            sentNow.current = performance.now();
            return passNow(messageId);
          },
    [passNow],
  );
  const planning = session.permissionMode === "plan";
  const onFork = session.readOnly === true ? undefined : props.onFork;
  const onRewind = live && session.readOnly !== true ? props.onRewind : undefined;
  const onBackground = session.readOnly === true ? undefined : props.onBackground;
  const member = session.member === true;
  const accountsLoaded = props.accountsLoaded !== false;
  const stay = useRef<(key: string, open: boolean) => void>(() => undefined);
  const actions = useMemo(
    () => ({
      pending: session.pending,
      live,
      folder: session.cwd,
      planning,
      onAnswer: props.onAnswer,
      accountName: (id: string | null) =>
        id === null
          ? i18n.t("chat.account.machine")
          : (names?.get(id) ?? (accountsLoaded ? i18n.t("chat.account.unknown") : null)),
      isOpen: (key: string) => opened.current.keys.get(key),
      setOpen: (key: string, open: boolean) => {
        opened.current.keys.set(key, open);
      },
      onFix,
      onTakeBack,
      onSendNow,
      onFork,
      onRewind,
      onBackground,
      outputs:
        props.outputs === undefined || props.outputView === undefined
          ? undefined
          : { port: props.outputs, sessionId: session.id, View: props.outputView },
      member,
      formCard: props.formCard,
      agentSteps: (card: ToolRow) => agentSteps(itemsRef.current, card),
      stepOutput: (card: ToolRow, stepId: string) => stepOutput(itemsRef.current, card, stepId),
      onStay: (key: string, open: boolean) => stay.current(key, open),
    }),
    [
      session.pending,
      live,
      session.cwd,
      planning,
      props.onAnswer,
      onFix,
      onTakeBack,
      onSendNow,
      onFork,
      onRewind,
      onBackground,
      props.outputs,
      props.outputView,
      props.formCard,
      session.id,
      member,
      names,
      accountsLoaded,
      i18n,
    ],
  );
  const { onSend } = props;
  const send = useCallback(
    (text: string, files: readonly UploadedFile[]) => {
      onLeavePast?.();
      stuck.current = true;
      jump.current = null;
      setSeeking(null);
      return onSend(text, files);
    },
    [onSend, onLeavePast],
  );
  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  const saidBefore = useCallback(
    () => rowsRef.current.flatMap((row) => (row.type === "user" ? [row.text] : [])),
    [],
  );
  const hold = useCallback((): boolean => {
    const element = log.current;
    const saved = anchor.current;
    if (element === null || saved === null || stuck.current) {
      return false;
    }
    const held = holdAnchor(element, list.current, saved);
    scroll.current.top = element.scrollTop;
    scroll.current.seen = element.scrollTop;
    return held;
  }, []);
  const { onFollow } = props;
  const capture = useCallback((): void => {
    const element = log.current;
    onFollow?.(!inPast && (stuck.current || (element !== null && nearEnd(element))));
    anchor.current = element === null || stuck.current ? null : anchorOf(element, list.current);
  }, [onFollow, inPast]);
  stay.current = (key, open) => {
    const cards = reading.current;
    if (open) {
      if (stuck.current) {
        cards.clear();
        stayed.current = true;
      }
      cards.add(key);
      stuck.current = false;
      pinned.current = true;
      capture();
      return;
    }
    cards.delete(key);
    const element = log.current;
    if (element === null || stuck.current) {
      return;
    }
    for (const card of [...cards]) {
      if (!inSight(element, rowElement(list.current, cardOf(card)))) {
        cards.delete(card);
      }
    }
    if (inPast || cards.size > 0 || !(stayed.current || nearEnd(element))) {
      return;
    }
    stayed.current = false;
    pinned.current = false;
    stuck.current = true;
    element.scrollTop = element.scrollHeight;
    scroll.current.top = element.scrollTop;
    scroll.current.seen = element.scrollTop;
    capture();
    redraw();
  };
  const refit = useCallback((force = false, atOnce = false) => {
    const current = committed.current;
    if (current.window === null || current.sessionId !== sizes.current.sessionId) {
      return;
    }
    if (log.current !== null) {
      scroll.current.top = log.current.scrollTop;
    }
    const following = stuck.current || shown.current !== current.sessionId;
    const nextSizes = sizesOf(sizes.current, rowsRef.current);
    const next = rowWindow(
      {
        sizes: nextSizes,
        top:
          (following ? null : anchoredTop(rowsRef.current, nextSizes, anchor.current)) ?? scroll.current.top,
        viewport: scroll.current.viewport,
        stuck: following,
        overscan: Math.max(MIN_OVERSCAN, scroll.current.viewport),
        fallback: FALLBACK_ROWS,
      },
      current.window,
    );
    const short = next.start < current.window.start || next.end > current.window.end;
    if (atOnce && following && short) {
      flushSync(redraw);
    } else if (following && !force ? short : !sameWindow(next, current.window)) {
      redraw();
    }
  }, []);
  const leavePlace = useCallback((): void => {
    const { sessionId, opened: keys, sizes: known, seq } = committed.current;
    if (places === undefined || settled.current !== sessionId || shown.current !== sessionId) {
      return;
    }
    places.delete(sessionId);
    places.set(sessionId, {
      opened: keys,
      sizes: known,
      anchor: stuck.current ? null : anchor.current,
      seq,
      target: reached.current,
    });
    const [oldest] = places.keys();
    if (places.size > PLACES_KEPT && oldest !== undefined) {
      places.delete(oldest);
    }
  }, [places]);
  useLayoutEffect(() => leavePlace, [leavePlace]);
  useLayoutEffect(() => {
    if (committed.current.sessionId !== place) {
      leavePlace();
      settled.current = null;
    }
    paging.current = { older, newer, onLoadOlder, onLoadNewer };
    const element = log.current;
    const pending = pendingOlder.current;
    if (shown.current !== place || committed.current.sessionId !== place) {
      anchor.current = null;
      scroll.current.seen = Number.NEGATIVE_INFINITY;
    }
    const held = hold();
    if (element !== null && pending !== null && pending.sessionId === place) {
      if (firstKey !== lastFirst.current) {
        pendingOlder.current = null;
        if (!held) {
          element.scrollTop = pending.top + element.scrollHeight - pending.height;
          scroll.current.top = element.scrollTop;
          scroll.current.seen = element.scrollTop;
        }
      } else {
        pendingOlder.current = {
          sessionId: place,
          height: element.scrollHeight,
          top: element.scrollTop,
        };
      }
    }
    if (settling.current.sessionId !== place) {
      settling.current = { sessionId: place, until: performance.now() + OPENING_MS };
    }
    const following = stuck.current || shown.current !== place;
    if (element !== null && following && performance.now() < settling.current.until) {
      element.scrollTop = element.scrollHeight;
      scroll.current.top = element.scrollTop;
    }
    capture();
    lastFirst.current = firstKey;
    committed.current = {
      sessionId: place,
      heads: headsOf(rows, rowSizes),
      window: range,
      seq: lastSeq(rows),
      opened: opened.current.keys,
      sizes: sizes.current,
    };
  });
  useLayoutEffect(() => {
    if (typeof ResizeObserver !== "function") {
      return;
    }
    const observer = new ResizeObserver((entries) => {
      const current = sizes.current;
      let changed = false;
      for (const entry of entries) {
        const target = entry.target;
        const key = target instanceof HTMLElement ? target.dataset.key : undefined;
        if (key === undefined || !target.isConnected) {
          continue;
        }
        const size = entry.borderBoxSize?.[0]?.blockSize ?? target.getBoundingClientRect().height;
        const before = current.byKey.get(key);
        if (before === undefined || Math.abs(before - size) > 0.5) {
          current.total += size - (before ?? 0);
          current.byKey.set(key, size);
          if (current.estimate === null && current.byKey.size >= ESTIMATE_FROM) {
            current.estimate = current.total / current.byKey.size;
          }
          changed = true;
        }
      }
      if (changed) {
        hold();
        capture();
        refit(false, true);
      }
    });
    sizer.current = observer;
    return () => {
      observer.disconnect();
      sizer.current = null;
      watched.current.clear();
    };
  }, [refit, hold, capture]);
  useLayoutEffect(() => {
    const element = list.current;
    const observer = sizer.current;
    if (element === null || observer === null) {
      return;
    }
    if (measuredIn.current !== place) {
      measuredIn.current = place;
      for (const child of watched.current) {
        observer.unobserve(child);
      }
      watched.current.clear();
    }
    for (const child of element.children) {
      if (!watched.current.has(child)) {
        watched.current.add(child);
        observer.observe(child);
      }
    }
    for (const child of watched.current) {
      if (!child.isConnected) {
        watched.current.delete(child);
        observer.unobserve(child);
      }
    }
  });
  const askOlder = useCallback((element: HTMLElement, sessionId: string) => {
    pendingOlder.current = { sessionId, height: element.scrollHeight, top: element.scrollTop };
    paging.current.onLoadOlder();
  }, []);
  const onJump = useCallback(
    (task: ChatTask) => {
      jump.current = { sessionId: inPast ? null : shown.current, task, pages: JUMP_PAGES, asked: null };
      onLeavePast?.();
      setSeeking(task.taskId);
      redraw();
    },
    [inPast, onLeavePast],
  );
  const goToRow = useCallback((key: string, offset: number, words?: readonly string[]) => {
    stuck.current = false;
    pinned.current = true;
    anchor.current = { key, offset };
    landing.current = { key, offset, ...(words === undefined ? {} : { words }) };
    redraw();
  }, []);
  const onGoTo = useCallback((key: string) => goToRow(key, JUMP_OFFSET), [goToRow]);
  useLayoutEffect(() => {
    const goal = landing.current;
    const landed = goal === null ? null : rowElement(list.current, goal.key);
    landing.current = null;
    if (landed !== null) {
      openCard(landed);
      const offset = goal?.offset ?? JUMP_OFFSET;
      anchor.current = { key: landed.dataset.key ?? "", offset };
      hold();
      const found = wordsIn(landed, goal?.words ?? []);
      const [first] = found;
      const below =
        first === undefined ? 0 : first.getBoundingClientRect().top - landed.getBoundingClientRect().top;
      if (below > (log.current?.clientHeight ?? 0) / 2) {
        anchor.current = { ...anchor.current, offset: offset - below };
        hold();
      }
      markWords(found);
      capture();
      showFound(landed);
    }
    const wanted = jump.current;
    if (wanted === null) {
      return;
    }
    const finish = (): void => {
      jump.current = null;
      setSeeking(null);
    };
    if (wanted.sessionId === null) {
      if (inPast) {
        return;
      }
      wanted.sessionId = place;
    }
    if (wanted.sessionId !== place) {
      finish();
      return;
    }
    const card = taskCard(rowsRef.current, itemsRef.current, wanted.task);
    if (card !== null) {
      finish();
      stay.current(card.key, true);
      opened.current.keys.set(card.key, true);
      anchor.current = { key: card.key, offset: JUMP_OFFSET };
      landing.current = { key: card.key, offset: JUMP_OFFSET };
      redraw();
      return;
    }
    if (!loaded || older === "loading") {
      return;
    }
    const first = itemsRef.current[0]?.seq ?? null;
    if (older === "none" || wanted.pages === 0 || wanted.asked === first || log.current === null) {
      finish();
      toast.info(i18n.t("chat.background.lost", { name: nameOfTask(wanted.task) }));
      return;
    }
    wanted.pages -= 1;
    wanted.asked = first;
    askOlder(log.current, place);
  });
  useLayoutEffect(() => {
    const { target } = props;
    if (target === undefined || target === reached.current || !loaded || rowsRef.current.length === 0) {
      return;
    }
    reached.current = target;
    const found = rowsRef.current.find((row) => row.seq === target.seq && SPOKEN.has(row.type));
    if (found === undefined) {
      toast.info(i18n.t("chat.found.gone"));
    }
    const at = found ?? rowsRef.current.findLast((row) => row.seq <= target.seq) ?? rowsRef.current[0];
    if (at !== undefined) {
      shown.current = place;
      stayed.current = false;
      reading.current.clear();
      jump.current = null;
      const quarter = (log.current?.clientHeight ?? 0) / 4;
      goToRow(at.key, Math.max(JUMP_OFFSET, Math.min(FOUND_OFFSET, quarter)), found && target.words);
    }
  });
  useLayoutEffect(() => {
    if (settled.current === place || !loaded || rows.length === 0) {
      return;
    }
    settled.current = place;
    const before = places?.get(place);
    const wentOn = lastSeq(rows) > (before?.seq ?? 0) && !WORKING.has(session.status);
    if (
      before?.anchor == null ||
      wentOn ||
      landing.current !== null ||
      !rows.some((row) => row.key === before.anchor?.key)
    ) {
      return;
    }
    shown.current = place;
    stuck.current = false;
    pinned.current = true;
    stayed.current = false;
    reading.current.clear();
    anchor.current = before.anchor;
    redraw();
  });
  useEffect(() => {
    if (shown.current !== place) {
      shown.current = place;
      stuck.current = !inPast;
      stayed.current = false;
      reading.current.clear();
      onFollow?.(!inPast);
    }
    const element = log.current;
    if (element === null || rows.length === 0 || !stuck.current || observed.current) {
      return;
    }
    element.scrollTop = element.scrollHeight;
    scroll.current.seen = element.scrollTop;
  }, [place, rows.length, onFollow, inPast]);
  useEffect(() => {
    const element = log.current;
    if (
      element !== null &&
      loaded &&
      older === "more" &&
      element.scrollHeight - element.clientHeight < NEAR_TOP
    ) {
      askOlder(element, place);
    }
  }, [place, loaded, older, askOlder]);
  useEffect(() => {
    const element = log.current;
    if (element !== null && rows.length > 0 && newer === "more" && nearEnd(element, NEAR_TOP)) {
      onLoadNewer?.();
    }
  }, [newer, rows.length, onLoadNewer]);
  useEffect(() => {
    const element = log.current;
    const inner = element?.firstElementChild;
    if (element == null || inner == null) {
      return;
    }
    const measure = (): void => {
      scroll.current.top = element.scrollTop;
      scroll.current.viewport = element.clientHeight;
    };
    measure();
    scroll.current.seen = element.scrollTop;
    const onScroll = (): void => {
      if (stuck.current && element.scrollTop === scroll.current.seen) {
        return;
      }
      const viewportBefore = scroll.current.viewport;
      measure();
      const up = element.scrollTop < scroll.current.seen - 1;
      pinned.current &&= element.scrollTop === scroll.current.seen;
      scroll.current.seen = element.scrollTop;
      if ((!stuck.current || up) && !pinned.current) {
        stuck.current = paging.current.newer === "none" && nearEnd(element);
        stayed.current = false;
      }
      capture();
      if (paging.current.newer === "more" && nearEnd(element, NEAR_TOP)) {
        paging.current.onLoadNewer?.();
      }
      if (element.scrollTop < NEAR_TOP && paging.current.older === "more") {
        askOlder(element, shown.current);
      } else if (pendingOlder.current?.sessionId === shown.current) {
        pendingOlder.current = {
          sessionId: shown.current,
          height: element.scrollHeight,
          top: element.scrollTop,
        };
      }
      refit(scroll.current.viewport !== viewportBefore);
    };
    element.addEventListener("scroll", onScroll, { passive: true });
    if (typeof ResizeObserver !== "function") {
      return () => element.removeEventListener("scroll", onScroll);
    }
    const observer = new ResizeObserver(() => {
      observed.current = true;
      const viewportBefore = scroll.current.viewport;
      measure();
      if (stuck.current) {
        const bottom = element.scrollHeight - element.clientHeight;
        if (Math.abs(element.scrollTop - bottom) > 1) {
          element.scrollTop = bottom;
        }
        scroll.current.top = element.scrollTop;
        scroll.current.seen = element.scrollTop;
      } else if (hold()) {
        capture();
      }
      if (scroll.current.viewport !== viewportBefore) {
        refit(true);
      }
    });
    observer.observe(inner);
    observer.observe(element);
    return () => {
      element.removeEventListener("scroll", onScroll);
      observer.disconnect();
    };
  }, [askOlder, refit, hold, capture]);
  const talkEnd = endOfTalk(rows, open);
  const mounted = rows.slice(range.start, range.end);
  const waitsBelow = talkEnd < rows.length;
  const signs = (
    <>
      {session.compacting && !inPast ? (
        <p className="log-thinking log-compacting">
          <Minimize2 className="icon-sm compact-ic" />
          <span>{i18n.t("chat.compacting")}</span>
        </p>
      ) : null}
      {retry === null ? null : <RetrySign i18n={i18n} retry={retry} />}
      {retry === null && !inPast ? (
        <ThinkingSign
          key={session.id}
          i18n={i18n}
          thinking={session.thinking}
          goesOn={
            session.status === "busy" &&
            betweenTurns(rows[talkEnd - 1]) &&
            performance.now() - sentNow.current < SENT_NOW_MS
          }
        />
      ) : null}
    </>
  );
  const opening = !loaded || firstShown.current?.sessionId !== place;
  if (firstShown.current?.sessionId !== place) {
    firstShown.current = { sessionId: place, at: new Map() };
  }
  const entered = firstShown.current.at;
  const now = performance.now();
  const copyLabels = useMemo(
    () => ({
      copy: i18n.t("chat.copyCode"),
      copied: i18n.t("chat.copied"),
      failed: i18n.t("chat.copyFailed"),
    }),
    [i18n],
  );
  const unsent = new Set(outgoing?.map((message) => userKey(message.opId)));
  const entering = (row: Row): boolean => {
    const known = entered.get(row.key);
    if (known !== undefined) {
      return now - known < ENTER_MS;
    }
    const enters = unsent.has(row.key) ? !opening : row.seq > baseline;
    entered.set(row.key, enters ? now : Number.NEGATIVE_INFINITY);
    return enters;
  };
  const { files } = props;
  const [dropping, setDropping] = useState(false);
  const drop =
    files === undefined || session.archived || session.readOnly === true
      ? {}
      : {
          onDragOver: (event: DragEvent<HTMLElement>) => {
            if (carriesFiles(event)) {
              event.preventDefault();
              event.dataTransfer.dropEffect = "copy";
              setDropping(true);
            }
          },
          onDragLeave: (event: DragEvent<HTMLElement>) => {
            const to = event.relatedTarget;
            if (!(to instanceof Node && event.currentTarget.contains(to))) {
              setDropping(false);
            }
          },
          onDrop: (event: DragEvent<HTMLElement>) => {
            setDropping(false);
            if (carriesFiles(event)) {
              event.preventDefault();
              const dropped = droppedFiles(event.dataTransfer);
              files.add(session.id, dropped.files, dropped.folders);
              event.currentTarget.querySelector<HTMLElement>(".prompt textarea")?.focus();
            }
          },
        };
  return (
    <CopyLabelsContext.Provider value={copyLabels}>
      <section
        ref={frame}
        className="chat"
        data-status={session.status}
        data-width={props.chatWidth ?? "normal"}
        data-drop={dropping || undefined}
        {...drop}
      >
        <TopBar
          i18n={i18n}
          session={session}
          away={props.away === true}
          onStop={props.onStop}
          onToggleSidebar={props.onToggleSidebar}
          onRename={props.onRename}
          onArchive={props.onArchive}
          {...(props.onUnread === undefined ? {} : { onUnread: props.onUnread })}
          {...(props.onOutside === undefined ? {} : { onOutside: props.onOutside })}
          {...(props.onFork === undefined ? {} : { onFork: props.onFork })}
          {...(props.onServers === undefined || !live ? {} : { onServers: props.onServers })}
          {...(props.onChanges === undefined ? {} : { onChanges: props.onChanges })}
          {...(props.changesOpen === undefined ? {} : { changesOpen: props.changesOpen })}
          {...(props.onTerminal === undefined ? {} : { onTerminal: props.onTerminal })}
          links={props.links}
          onDelete={props.onDelete}
          {...(props.onSettings === undefined ? {} : { onSettings: props.onSettings })}
        />
        {props.fileActions === undefined ? null : (
          <FileClicks i18n={i18n} box={log} actions={props.fileActions} menu={props.fileMenu} />
        )}
        {props.pictureView === undefined ? null : <props.pictureView i18n={i18n} box={frame} />}
        {props.pinnedPrompt === undefined ? null : (
          <props.pinnedPrompt
            i18n={i18n}
            sessionId={session.id}
            log={log}
            list={list}
            rows={rows}
            older={older !== "none"}
            onGo={onGoTo}
            {...(props.farPrompts === undefined ? {} : { far: props.farPrompts })}
          />
        )}
        {inPast || !loaded || working ? null : props.outside}
        <div className="log" ref={log} aria-busy={!loaded || undefined}>
          <div className="log-in">
            {older === "loading" ? (
              <div className="log-older">
                <LoaderCircle className="icon-sm spin" />
              </div>
            ) : null}
            {rows.length === 0 ? (
              loaded && standing === null && session.readOnly !== true ? (
                <div className="log-empty">
                  <MessageSquare className="icon" />
                  <strong>{i18n.t("chat.empty.title")}</strong>
                  {session.archived ? null : <span>{i18n.t("chat.empty.body")}</span>}
                </div>
              ) : null
            ) : (
              <>
                {range.before > 0 ? <div className="log-gap" style={{ height: range.before }} /> : null}
                <ol className="chat-list" ref={list}>
                  {mounted
                    .map((row, offset) => {
                      const index = range.start + offset;
                      return (
                        <ChatRow
                          key={row.key}
                          row={row}
                          i18n={i18n}
                          actions={actions}
                          enter={entering(row)}
                          gap={gapOf(rows, index)}
                          asking={row.type === "permission" && index > lastSaid ? asking : undefined}
                          open={row.key === openKey}
                        />
                      );
                    })
                    .toSpliced(
                      Math.max(0, talkEnd - range.start),
                      0,
                      ...(waitsBelow
                        ? [
                            <li key="signs" className="log-signs">
                              {signs}
                            </li>,
                          ]
                        : []),
                    )}
                </ol>
                {range.after > 0 ? <div className="log-gap" style={{ height: range.after }} /> : null}
              </>
            )}
            {newer === "loading" ? (
              <div className="log-older">
                <LoaderCircle className="icon-sm spin" />
              </div>
            ) : null}
            <StandingProblem
              i18n={i18n}
              reason={loaded ? standing : null}
              covered={covered}
              waits={waits}
              onFix={onFix}
              onTakeBack={onTakeBack}
              member={member}
              seenAt={session.checkedAt == null ? undefined : formatMoment(i18n, session.checkedAt)}
            />
            {waitsBelow ? null : signs}
            <WorkingSign
              i18n={i18n}
              on={
                working &&
                session.status === "busy" &&
                session.thinking === null &&
                session.pending.size === 0 &&
                !session.compacting &&
                retry === null &&
                !movesInSight(rows)
              }
            />
          </div>
        </div>
        {inPast ? (
          <div className="past-place">
            <button type="button" className="btn btn-outline" onClick={onLeavePast}>
              <ArrowDown className="icon-sm" />
              {i18n.t("chat.past.leave")}
            </button>
          </div>
        ) : null}
        {session.tasks.length > 0 && !session.archived ? (
          <BackgroundTray
            i18n={i18n}
            tasks={session.tasks}
            seeking={seeking}
            onJump={onJump}
            onStopTask={props.onStopTask}
          />
        ) : null}
        {session.readOnly === true ? (
          <ReadOnlyBar
            i18n={i18n}
            session={session}
            {...(onFix === undefined ? {} : { onFix })}
            {...(props.composerDrafts === undefined ? {} : { composerDrafts: props.composerDrafts })}
          />
        ) : session.archived ? (
          <ArchivedBar
            i18n={i18n}
            session={session}
            onArchive={props.onArchive}
            {...(props.composerDrafts === undefined ? {} : { composerDrafts: props.composerDrafts })}
          />
        ) : (
          <Composer
            key={session.id}
            i18n={i18n}
            session={session}
            idea={idea}
            {...(props.contextPanel === undefined ? {} : { contextPanel: props.contextPanel })}
            {...(props.modePanel === undefined ? {} : { modePanel: props.modePanel })}
            saidBefore={saidBefore}
            onSend={send}
            onInterrupt={props.onInterrupt}
            onOptions={props.onOptions}
            onAccount={props.onAccount}
            {...(files === undefined ? {} : { files })}
            {...(props.fileDefault === undefined ? {} : { fileDefault: props.fileDefault })}
            {...(props.composerDrafts === undefined ? {} : { composerDrafts: props.composerDrafts })}
            {...(props.maxText === undefined ? {} : { maxText: props.maxText })}
            {...(props.sendKey === undefined ? {} : { sendKey: props.sendKey })}
            {...(props.slashCommands === undefined ? {} : { slashCommands: props.slashCommands })}
            {...(props.mentions === undefined ? {} : { mentions: props.mentions })}
            {...(props.onServers === undefined || !live ? {} : { onServers: props.onServers })}
            {...(props.onHubCommand === undefined ? {} : { onHubCommand: props.onHubCommand })}
            {...(onFix === undefined ? {} : { onFix })}
            {...(props.onUntold === undefined ? {} : { onUntold: props.onUntold })}
          />
        )}
      </section>
    </CopyLabelsContext.Provider>
  );
}
