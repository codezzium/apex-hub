import { presentMore, presentsItem } from "@apex-hub/core-transcript";
import type {
  AccountList,
  GrantSummary,
  SessionItem,
  SessionStateWire,
  SessionStatus,
  SessionSummary,
} from "@apex-hub/protocol";
import type { ChatAccount, ChatModel, ChatSession, ChatTask } from "@apex-hub/web-chat";
import { isDone, type SidebarSession, type SidebarStatus } from "@apex-hub/web-sidebar";
import type { Feed, HubSnapshot, Thinking } from "@apex-hub/web-store";

const SIDEBAR_STATUS: Readonly<Record<SessionStatus, SidebarStatus>> = {
  starting: "busy",
  ready: "ready",
  busy: "busy",
  background: "background",
  waiting_answer: "waiting",
  limited: "limited",
  stopped: "stopped",
  failed: "failed",
  offline: "offline",
  message_waiting: "held",
};

const ON_IT: ReadonlySet<SessionStatus> = new Set(["starting", "busy", "background", "message_waiting"]);

export const isUnread = (state: SessionStateWire): boolean =>
  state.marked || state.contentSeq > state.readSeq;

export function gistOf(state: SessionStateWire | null, title: string): string {
  if (state === null) {
    return "";
  }
  const [first] = state.pending;
  const gist = first !== undefined ? (first.about ?? "") : ON_IT.has(state.status) ? state.asked : state.said;
  return gist === title ? "" : gist;
}

export function sidebarStatus(session: SessionSummary): SidebarStatus {
  return session.state === null ? "stopped" : SIDEBAR_STATUS[session.state.status];
}

export function doneIds(sessions: Iterable<SessionSummary>, here: ReadonlySet<string>): string[] {
  return [...sessions]
    .filter(
      (session) =>
        !session.archived &&
        !here.has(session.id) &&
        session.state !== null &&
        isDone({ status: sidebarStatus(session), unread: isUnread(session.state) }),
    )
    .map((session) => session.id);
}

export function callingBack(
  sessions: Iterable<SessionSummary>,
  here: ReadonlySet<string>,
  settling: ReadonlySet<string>,
): readonly SessionSummary[] {
  const list = [...sessions];
  const done = new Set(doneIds(list, here));
  return list.filter(
    (session) =>
      (done.has(session.id) && !settling.has(session.id)) ||
      (!session.archived && sidebarStatus(session) === "waiting"),
  );
}

const NONE: ReadonlySet<string> = new Set();

export function sideRows(
  sessions: Iterable<SessionSummary>,
  untitled: string,
  settling: ReadonlySet<string> = NONE,
): readonly SidebarSession[] {
  return [...sessions].map((session) => {
    const { state } = session;
    const [request] = state?.pending ?? [];
    const quick = session.readOnly ? undefined : request?.quick;
    return {
      id: session.id,
      title: session.title === "" ? untitled : session.title,
      gist: session.archived ? "" : gistOf(state, session.title),
      status: sidebarStatus(session),
      unread: state !== null && isUnread(state),
      ...(settling.has(session.id) ? { settling: true } : {}),
      looping: state?.looping ?? false,
      updatedAt: session.updatedAt,
      createdAt: session.createdAt,
      archived: session.archived,
      pin: session.pinnedAt === null ? null : session.pinnedInFolder ? "folder" : "all",
      machine: session.machineName,
      cwd: session.cwd,
      grantId: session.readOnly ? null : session.grantId,
      ...(quick === undefined || request === undefined
        ? {}
        : { ask: { ...quick, requestId: request.requestId } }),
    };
  });
}

export function accountNames(list: AccountList | null): ReadonlyMap<string, string> {
  return new Map((list?.accounts ?? []).map((account) => [account.id, account.label]));
}

export interface AccountUse {
  readonly grantId: string;
  readonly mode: string;
  readonly active: string | null;
}

export function chatAccount(
  use: AccountUse,
  list: AccountList | null,
  names: ReadonlyMap<string, string>,
  now: number,
): ChatAccount | null {
  const { mode, active } = use;
  if (list === null || (list.accounts.length === 0 && mode === "auto")) {
    return null;
  }
  return {
    mode,
    activeLabel: active === null ? null : (names.get(active) ?? null),
    choices: list.accounts
      .filter((account) =>
        account.copies.some((copy) => copy.grantId === use.grantId && copy.state === "written"),
      )
      .map((account) => ({
        id: account.id,
        label: account.label,
        limited: account.limitedUntil !== null && account.limitedUntil > now,
      })),
    machineSignIn: list.soleGrants.includes(use.grantId),
    names,
  };
}

const NO_MODELS: readonly ChatModel[] = [];
const NO_TASKS: readonly ChatTask[] = [];
const NO_SERVERS: ChatSession["servers"] = [];

export function chatSession(
  summary: SessionSummary,
  live: Feed["state"] | undefined,
  pending: ReadonlySet<string>,
  thinking: Thinking | null,
  untitled: string,
  account: ChatAccount | null = null,
  models: readonly ChatModel[] = NO_MODELS,
  named: readonly ChatModel[] | undefined = undefined,
  grant: Pick<GrantSummary, "problem" | "checkedAt"> | undefined = undefined,
  member = false,
  limits: ChatSession["limits"] = null,
): ChatSession {
  const state = live ?? summary.state;
  const unstarted = (state?.headSeq ?? 0) === 0 ? grant?.problem : undefined;
  return {
    id: summary.id,
    title: summary.title === "" ? untitled : summary.title,
    machine: summary.machineName,
    cwd: summary.cwd,
    status: state?.status ?? "stopped",
    model: state?.model ?? null,
    effort: state?.effort ?? null,
    appliedModel: state?.appliedModel ?? null,
    appliedEffort: state?.appliedEffort ?? null,
    models,
    ...(named === undefined ? {} : { named }),
    ultracode: state?.ultracode ?? false,
    ultracodeAvailable: state?.ultracodeAvailable ?? null,
    permissionMode: state?.permissionMode ?? "default",
    fileMode: state?.fileMode ?? null,
    archived: summary.archived,
    readOnly: summary.readOnly,
    problem: summary.readOnly || summary.archived ? null : (state?.problem ?? unstarted ?? null),
    member,
    checkedAt: grant?.checkedAt ?? null,
    account,
    pending,
    thinking,
    tasks: state?.tasks ?? NO_TASKS,
    compacting: state?.compacting ?? false,
    looping: state?.looping ?? false,
    servers: state?.mcp ?? NO_SERVERS,
    context: state?.context ?? null,
    limits,
  };
}

export function modelNames(
  hub: Pick<HubSnapshot, "catalogs" | "sessions" | "archived">,
  grantId: string,
): readonly ChatModel[] | undefined {
  let names: readonly ChatModel[] | undefined;
  for (const [sessionId, models] of hub.catalogs) {
    const session = hub.sessions.get(sessionId) ?? hub.archived.get(sessionId);
    if (session?.grantId === grantId && models.length > 0) {
      names = models;
    }
  }
  return names;
}

export function textOfOps(items: readonly SessionItem[], opIds: readonly string[]): string {
  const wanted = new Set(opIds);
  const sent = items.filter(
    (item) => item.kind === "user_input" && item.opId !== null && wanted.has(item.opId),
  );
  return presentMore(null, sent)
    .rows.flatMap((row) => (row.type === "user" && row.text.trim() !== "" ? [row.text] : []))
    .join("\n\n");
}

export function sameItems(a: readonly SessionItem[], b: readonly SessionItem[]): boolean {
  return a.length === b.length && a.every((item, index) => item === b[index]);
}

export function lastCwd(sessions: Iterable<SessionSummary>, machineName: string): string {
  let best: SessionSummary | null = null;
  for (const session of sessions) {
    if (session.machineName === machineName && (best === null || session.updatedAt > best.updatedAt)) {
      best = session;
    }
  }
  return best?.cwd ?? "";
}

export function keepIds(previous: ReadonlySet<string>, ids: readonly string[]): ReadonlySet<string> {
  return ids.length === previous.size && ids.every((id) => previous.has(id)) ? previous : new Set(ids);
}

export interface VisibleItems {
  readonly source: readonly SessionItem[];
  readonly visible: readonly SessionItem[];
}

export function visibleFrom(previous: VisibleItems, items: readonly SessionItem[]): VisibleItems {
  const before = previous.source;
  const continues =
    before.length > 0 &&
    before.length <= items.length &&
    items[0] === before[0] &&
    items[before.length - 1] === before[before.length - 1];
  if (!continues) {
    const visible = items.filter(presentsItem);
    return { source: items, visible: sameItems(visible, previous.visible) ? previous.visible : visible };
  }
  const added = items.slice(before.length).filter(presentsItem);
  return { source: items, visible: added.length === 0 ? previous.visible : [...previous.visible, ...added] };
}
