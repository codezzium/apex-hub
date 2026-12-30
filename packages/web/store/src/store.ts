import {
  ACCOUNTS_TOPIC,
  type Account,
  type AccountList,
  AccountListSchema,
  type AccountLogin,
  AccountLoginSchema,
  type AccountRemoval,
  AccountRemovalSchema,
  AccountSchema,
  type FileMode,
  type FolderListing,
  FolderListingSchema,
  type Forked,
  ForkedSchema,
  type FoundMessages,
  FoundMessagesSchema,
  GrantListSchema,
  type GrantSummary,
  HubError,
  type ManyResult,
  ManyResultSchema,
  ModelCatalogSchema,
  type ModelChoice,
  type OptionsResult,
  OptionsResultSchema,
  type OutsideTaken,
  OutsideTakenSchema,
  type PastConversations,
  PastConversationsSchema,
  SEND_TEXT_LIMIT,
  SessionEventsSchema,
  type SessionItem,
  SessionListSchema,
  SessionPartialSchema,
  SessionStateSchema,
  type SessionStateWire,
  type SessionSummary,
  SessionSummarySchema,
  type SessionWindow,
  SessionWindowSchema,
  SidebarRemoveSchema,
  type StopResult,
  StopResultSchema,
  sessionTopic,
  type TakenBack,
  TakenBackSchema,
  type UploadedFile,
} from "@apex-hub/protocol";
import type { ConnectionStatus, Me, SyncClient, TopicHandler } from "@apex-hub/web-sync";

export interface Past {
  readonly items: readonly SessionItem[];
  readonly olderSeq: number | null;
  readonly loading: { readonly older: boolean; readonly newer: boolean };
}

export interface FeedTarget {
  readonly seq: number;
  readonly words?: readonly string[];
}

export interface Feed {
  readonly sessionId: string;
  readonly past: Past | null;
  readonly place: number;
  readonly target: FeedTarget | null;
  readonly items: readonly SessionItem[];
  readonly olderSeq: number | null;
  readonly loaded: boolean;
  readonly loadingOlder: boolean;
  readonly state: SessionStateWire | null;
  readonly denied: boolean;
  readonly drafts: ReadonlyMap<string, string>;
}

const NO_DRAFTS: ReadonlyMap<string, string> = new Map();
const LIVE_STATUSES: ReadonlySet<string> = new Set(["busy", "starting", "waiting_answer"]);

export function draftKey(message: string, index: number): string {
  return `m:${message}:${index}`;
}

export interface AnswerDetail {
  readonly message?: string;
  readonly answers?: Readonly<Record<string, string>>;
  readonly always?: boolean;
}

export interface Outgoing {
  readonly sessionId: string;
  readonly opId: string;
  readonly text: string;
  readonly files?: readonly UploadedFile[];
  readonly at: number;
}

export interface OutgoingView {
  readonly opId: string;
  readonly text: string;
  readonly files?: readonly UploadedFile[];
  readonly accepted: boolean;
}

export interface SendArgs {
  readonly sessionId: string;
  readonly text: string;
  readonly files?: readonly string[];
}

export function sendArgs({ sessionId, text, files }: Outgoing): SendArgs {
  return { sessionId, text, ...(files === undefined ? {} : { files: files.map((file) => file.id) }) };
}

export interface OutboxPort {
  load(): readonly Outgoing[];
  save(entry: Outgoing): boolean;
  remove(opId: string): void;
}

const NO_OUTGOING: readonly OutgoingView[] = [];
const OUTBOX_KEEP_MS = 24 * 60 * 60 * 1000;
const STALE_BATCH = 100;
const READ_PAUSE_MS = 1000;
const WORKING_PAUSE_MS = 5000;

export interface HubSnapshot {
  readonly status: ConnectionStatus;
  readonly me: Me | null;
  readonly sessions: ReadonlyMap<string, SessionSummary>;
  readonly sidebarLoaded: boolean;
  readonly archived: ReadonlyMap<string, SessionSummary>;
  readonly archivedLoaded: boolean;
  readonly accounts: AccountList | null;
  readonly feeds: ReadonlyMap<string, Feed>;
  readonly outgoing: ReadonlyMap<string, readonly OutgoingView[]>;
  readonly catalogs: ReadonlyMap<string, readonly ModelChoice[]>;
}

export type LoginView = AccountLogin;

export interface AddAccountInput {
  readonly label?: string;
  readonly grantIds?: readonly string[];
}

export interface CreateSessionInput {
  readonly grantId: string;
  readonly cwd: string;
  readonly title?: string;
  readonly accountMode?: string;
}

export interface SessionOptions {
  readonly model?: string | null;
  readonly effort?: string | null;
  readonly permissionMode?: string;
}

export interface StoreOptions {
  readonly sync: SyncClient;
  readonly newId: () => string;
  readonly schedule?: (flush: () => void) => void;
  readonly keep?: number;
  readonly keepBytes?: number;
  readonly draftMs?: number;
  readonly retryMs?: number;
  readonly pageSize?: number;
  readonly onInvalid?: (topic: string, kind: string, error: unknown) => void;
  readonly outbox?: OutboxPort;
  readonly onReturned?: (entry: Outgoing, refusal?: unknown) => void;
  readonly onExpired?: (entry: Outgoing) => void;
  readonly now?: () => number;
}

export interface HubStore {
  getSnapshot(): HubSnapshot;
  subscribe(listener: () => void): () => void;
  open(sessionId: string): void;
  show(sessionIds: readonly string[]): void;
  loadOlder(sessionId: string): Promise<void>;
  loadNewer(sessionId: string): Promise<void>;
  goTo(sessionId: string, to: FeedTarget, wanted?: () => boolean): Promise<void>;
  leavePast(sessionId: string): void;
  search(text: string): Promise<FoundMessages>;
  send(sessionId: string, text: string, files?: readonly UploadedFile[]): Promise<void>;
  unsent(): readonly Outgoing[];
  answer(sessionId: string, requestId: string, allow: boolean, detail?: AnswerDetail): Promise<void>;
  interrupt(sessionId: string): Promise<StopResult>;
  stopTask(sessionId: string, taskId: string): Promise<void>;
  toBackground(sessionId: string, toolUseId: string): Promise<void>;
  takeOutside(sessionId: string): Promise<OutsideTaken>;
  lookOutside(sessionId: string): void;
  stop(sessionId: string): Promise<StopResult>;
  takeBack(sessionId: string, messageId?: string): Promise<TakenBack>;
  sendNow(sessionId: string, messageId: string): Promise<void>;
  create(input: CreateSessionInput): Promise<SessionSummary>;
  past(grantId: string, folder?: string): Promise<PastConversations>;
  bring(input: {
    readonly grantId: string;
    readonly folder: string;
    readonly id: string;
    readonly move?: boolean;
  }): Promise<SessionSummary>;
  setOptions(sessionId: string, options: SessionOptions): Promise<OptionsResult["later"]>;
  setFileMode(sessionId: string, mode: FileMode | null): Promise<void>;
  fork(
    sessionId: string,
    input: { readonly title: string; readonly messageId?: string; readonly after?: number },
  ): Promise<Forked>;
  rename(sessionId: string, title: string): Promise<void>;
  archive(sessionId: string, archived: boolean): Promise<void>;
  archiveMany(sessionIds: readonly string[], archived: boolean): Promise<ManyResult>;
  pin(sessionId: string, pin: "all" | "folder" | null): Promise<void>;
  removeArchived(sessionIds: readonly string[]): Promise<ManyResult>;
  seen(sessionId: string): boolean;
  markUnread(sessionId: string): Promise<void>;
  readAll(sessionIds: readonly string[]): Promise<void>;
  remove(sessionId: string): Promise<void>;
  loadArchived(): Promise<void>;
  lookup(sessionId: string): Promise<boolean>;
  loadAccounts(): Promise<void>;
  addToken(token: string, input: AddAccountInput): Promise<Account>;
  loginStart(grantId: string, input: AddAccountInput): Promise<LoginView>;
  loginState(loginId: string): Promise<LoginView>;
  loginCode(loginId: string, code: string): Promise<LoginView>;
  loginCancel(loginId: string): Promise<LoginView>;
  removeAccount(accountId: string): Promise<AccountRemoval>;
  reorderAccounts(accountIds: readonly string[]): Promise<void>;
  setCopies(accountId: string, grantIds: readonly string[]): Promise<void>;
  chooseAccount(sessionId: string, mode: string): Promise<void>;
  grants(): Promise<readonly GrantSummary[]>;
  folders(grantId: string, path: string): Promise<FolderListing>;
  loadModels(sessionId: string, key?: string): Promise<void>;
  dispose(): void;
}

interface Live {
  cursor: number | null;
  unsubscribe: () => void;
}

const SIDEBAR = "sidebar";
const ACCOUNTS_RELOAD_MS = 250;

const NOTHING_BACK: StopResult = { opIds: [] };

function stopped(reply: unknown): StopResult {
  return StopResultSchema.safeParse(reply).data ?? NOTHING_BACK;
}

const GO_BACK = 60;
const RETRY_MS = 3000;
const AT_REST: Past["loading"] = { older: false, newer: false };

function joined(feed: Feed, past: Past): Feed {
  const last = past.items.at(-1)?.seq ?? 0;
  const first = feed.items[0]?.seq;
  return first === undefined || last + 1 < first
    ? { ...feed, past }
    : {
        ...feed,
        past: null,
        items: [...past.items, ...feed.items.filter(({ seq }) => seq > last)],
        olderSeq: past.olderSeq,
      };
}

const holds = (items: readonly SessionItem[], seq: number): boolean =>
  (items[0]?.seq ?? Number.POSITIVE_INFINITY) <= seq && seq <= (items.at(-1)?.seq ?? 0);

function emptyFeed(sessionId: string): Feed {
  return {
    sessionId,
    past: null,
    place: 0,
    target: null,
    items: [],
    olderSeq: null,
    loaded: false,
    loadingOlder: false,
    state: null,
    denied: false,
    drafts: NO_DRAFTS,
  };
}

export function createHubStore(options: StoreOptions): HubStore {
  const { sync } = options;
  const schedule = options.schedule ?? queueMicrotask;
  const keep = Math.max(1, options.keep ?? 8);
  const keepBytes = options.keepBytes ?? 2_000_000;
  const draftMs = options.draftMs ?? 0;
  const pendingDrafts = new Map<string, Map<string, string>>();
  let draftTimer: ReturnType<typeof setTimeout> | null = null;
  const pageSize = options.pageSize ?? 150;
  const listeners = new Set<() => void>();
  const live = new Map<string, Live>();
  let shown: readonly string[] = [];
  let sessions: ReadonlyMap<string, SessionSummary> = new Map();
  let feeds: ReadonlyMap<string, Feed> = new Map();
  let sidebarLoaded = false;
  let archived: ReadonlyMap<string, SessionSummary> = new Map();
  let archivedLoaded = false;
  let accounts: AccountList | null = null;
  let outgoing: ReadonlyMap<string, readonly OutgoingView[]> = new Map();
  let catalogs: ReadonlyMap<string, readonly ModelChoice[]> = new Map();
  const modelsAsked = new Map<string, string>();
  const unaccepted = new Map<string, Outgoing>();
  const now = options.now ?? Date.now;
  let snapshot: HubSnapshot = {
    status: sync.status,
    me: sync.me,
    sessions,
    sidebarLoaded,
    archived,
    archivedLoaded,
    accounts,
    feeds,
    outgoing,
    catalogs,
  };
  let scheduled = false;
  let disposed = false;

  const flush = (): void => {
    scheduled = false;
    if (disposed) {
      return;
    }
    snapshot = {
      status: sync.status,
      me: sync.me,
      sessions,
      sidebarLoaded,
      archived,
      archivedLoaded,
      accounts,
      feeds,
      outgoing,
      catalogs,
    };
    for (const listener of listeners) {
      listener();
    }
  };

  const changed = (): void => {
    if (!scheduled) {
      scheduled = true;
      schedule(() => {
        if (scheduled) {
          flush();
        }
      });
    }
  };

  const invalid = (topic: string, kind: string, error: unknown): void => {
    options.onInvalid?.(topic, kind, error);
  };

  const setSessions = (update: (next: Map<string, SessionSummary>) => void): void => {
    const next = new Map(sessions);
    update(next);
    sessions = next;
    changed();
  };

  const setArchived = (update: (next: Map<string, SessionSummary>) => void): void => {
    const next = new Map(archived);
    update(next);
    archived = next;
    changed();
  };

  const readUpTo = new Map<string, number>();
  const telling = new Map<string, { seq: number; again: boolean; hurry: () => void }>();
  const keptUnread = new Set<string>();
  const known = (session: SessionSummary): SessionSummary => {
    const { state } = session;
    const floor = readUpTo.get(session.id);
    if (state === null || floor === undefined) {
      return session;
    }
    const marked = state.marked && (!telling.has(session.id) || keptUnread.has(session.id));
    return state.readSeq >= floor && marked === state.marked
      ? session
      : { ...session, state: { ...state, readSeq: Math.max(state.readSeq, floor), marked } };
  };

  const goesOn = (state: SessionStateWire | null | undefined): boolean =>
    state !== null && state !== undefined && LIVE_STATUSES.has(state.status);

  const place = (fresh: SessionSummary): void => {
    const session = known(fresh);
    if (!goesOn(session.state)) {
      telling.get(session.id)?.hurry();
    }
    if (session.archived) {
      if (sessions.has(session.id)) {
        setSessions((next) => next.delete(session.id));
      }
      setArchived((next) => next.set(session.id, session));
    } else {
      if (archived.has(session.id)) {
        setArchived((next) => next.delete(session.id));
      }
      setSessions((next) => next.set(session.id, session));
    }
  };

  const drop = (sessionId: string): void => {
    if (sessions.has(sessionId)) {
      setSessions((next) => next.delete(sessionId));
    }
    if (archived.has(sessionId)) {
      setArchived((next) => next.delete(sessionId));
    }
  };

  const setFeed = (sessionId: string, update: (feed: Feed) => Feed): void => {
    const current = feeds.get(sessionId);
    if (current === undefined) {
      return;
    }
    const next = new Map(feeds);
    next.set(sessionId, update(current));
    feeds = next;
    changed();
  };

  const warmBytes = (current: string): number => {
    let bytes = 0;
    for (const sessionId of live.keys()) {
      if (sessionId !== current && !shown.includes(sessionId)) {
        const feed = feeds.get(sessionId);
        for (const item of [...(feed?.items ?? []), ...(feed?.past?.items ?? [])]) {
          bytes += item.payload.length;
        }
      }
    }
    return bytes;
  };

  const forget = (sessionId: string): void => {
    live.get(sessionId)?.unsubscribe();
    live.delete(sessionId);
    setOutgoing(sessionId, (list) => {
      const left = list.filter((view) => !view.accepted);
      return left.length === list.length ? list : left;
    });
    if (feeds.has(sessionId)) {
      const next = new Map(feeds);
      next.delete(sessionId);
      feeds = next;
      changed();
    }
  };

  const setOutgoing = (
    sessionId: string,
    update: (list: readonly OutgoingView[]) => readonly OutgoingView[],
  ): void => {
    const current = outgoing.get(sessionId) ?? NO_OUTGOING;
    const list = update(current);
    if (list === current) {
      return;
    }
    const next = new Map(outgoing);
    if (list.length === 0) {
      next.delete(sessionId);
    } else {
      next.set(sessionId, list);
    }
    outgoing = next;
    changed();
  };

  const settleOutgoing = (sessionId: string, items: readonly SessionItem[], all: boolean): void => {
    const list = outgoing.get(sessionId);
    if (list === undefined) {
      return;
    }
    const seen = new Set<string>();
    for (const item of items) {
      if (item.opId !== null) {
        seen.add(item.opId);
      }
    }
    setOutgoing(sessionId, (current) => {
      const left = current.filter((entry) => !seen.has(entry.opId) && !(all && entry.accepted));
      return left.length === current.length ? current : left;
    });
  };

  const deliver = async (entry: Outgoing): Promise<void> => {
    let reply: unknown;
    try {
      reply = await sync.request("sessions.send", sendArgs(entry), {
        opId: entry.opId,
        resend: true,
        patient: true,
      });
    } catch (error) {
      if (error instanceof HubError && error.code === "delivery_failed") {
        throw error;
      }
      unaccepted.delete(entry.opId);
      options.outbox?.remove(entry.opId);
      setOutgoing(entry.sessionId, (list) => list.filter((view) => view.opId !== entry.opId));
      flush();
      throw error;
    }
    unaccepted.delete(entry.opId);
    options.outbox?.remove(entry.opId);
    const seq: unknown = typeof reply === "object" && reply !== null ? Reflect.get(reply, "seq") : null;
    const cursor = live.get(entry.sessionId)?.cursor ?? null;
    const shown = cursor !== null && typeof seq === "number" && seq <= cursor;
    setOutgoing(entry.sessionId, (list) =>
      live.has(entry.sessionId) && !shown
        ? list.map((view) => (view.opId === entry.opId ? { ...view, accepted: true } : view))
        : list.filter((view) => view.opId !== entry.opId),
    );
  };

  const queue = (entry: Outgoing): Promise<void> => {
    unaccepted.set(entry.opId, entry);
    setOutgoing(entry.sessionId, (list) => [
      ...list,
      {
        opId: entry.opId,
        text: entry.text,
        ...(entry.files === undefined ? {} : { files: entry.files }),
        accepted: false,
      },
    ]);
    return deliver(entry);
  };

  const applyDrafts = (): void => {
    draftTimer = null;
    for (const [sessionId, adds] of pendingDrafts) {
      setFeed(sessionId, (feed) => {
        const drafts = new Map(feed.drafts);
        for (const [key, text] of adds) {
          drafts.set(key, (drafts.get(key) ?? "") + text);
        }
        return { ...feed, drafts };
      });
    }
    pendingDrafts.clear();
  };

  const feedHandler = (sessionId: string): TopicHandler => {
    const topic = sessionTopic(sessionId);
    const cursorOf = (): Live | undefined => live.get(sessionId);
    return {
      after: () => cursorOf()?.cursor ?? undefined,
      behind: () => {
        const entry = cursorOf();
        if (entry !== undefined) {
          entry.cursor = null;
        }
      },
      head: (head) => {
        const entry = cursorOf();
        if (entry === undefined || entry.cursor === null || entry.cursor <= head) {
          return false;
        }
        entry.cursor = head;
        setFeed(sessionId, (feed) => ({ ...feed, items: feed.items.filter((item) => item.seq <= head) }));
        return true;
      },
      event: (kind, data) => {
        const entry = cursorOf();
        if (entry === undefined) {
          return;
        }
        if (kind === "window") {
          const parsed = SessionWindowSchema.safeParse(data);
          if (!parsed.success) {
            invalid(topic, kind, parsed.error);
            return;
          }
          const { items, olderSeq } = parsed.data;
          entry.cursor = items.at(-1)?.seq ?? entry.cursor ?? 0;
          pendingDrafts.delete(sessionId);
          settleOutgoing(sessionId, items, true);
          setFeed(sessionId, (feed) => ({
            ...feed,
            items,
            olderSeq,
            loadingOlder: false,
            drafts: NO_DRAFTS,
          }));
          return;
        }
        if (kind === "partial") {
          const parsed = SessionPartialSchema.safeParse(data);
          if (!parsed.success) {
            invalid(topic, kind, parsed.error);
            return;
          }
          const adds = pendingDrafts.get(sessionId) ?? new Map<string, string>();
          for (const item of parsed.data.items) {
            const key = draftKey(item.message, item.index);
            adds.set(key, (adds.get(key) ?? "") + item.text);
          }
          pendingDrafts.set(sessionId, adds);
          if (draftMs <= 0) {
            applyDrafts();
          } else {
            draftTimer ??= setTimeout(applyDrafts, draftMs);
          }
          return;
        }
        if (kind === "events") {
          const parsed = SessionEventsSchema.safeParse(data);
          if (!parsed.success) {
            invalid(topic, kind, parsed.error);
            return;
          }
          const from = entry.cursor;
          if (from === null) {
            return;
          }
          const fresh = parsed.data.items.filter((item) => item.seq > from);
          if (fresh.length === 0) {
            return;
          }
          entry.cursor = fresh.reduce((max, item) => Math.max(max, item.seq), from);
          settleOutgoing(sessionId, fresh, false);
          const ended = fresh.some((item) => item.kind === "result");
          if (ended) {
            pendingDrafts.delete(sessionId);
          }
          setFeed(sessionId, (feed) => ({
            ...feed,
            items: [...feed.items, ...fresh],
            drafts: ended ? NO_DRAFTS : feed.drafts,
          }));
          return;
        }
        if (kind === "state") {
          const parsed = SessionStateSchema.safeParse(data);
          if (!parsed.success) {
            invalid(topic, kind, parsed.error);
            return;
          }
          const state = parsed.data;
          if (!LIVE_STATUSES.has(state.status)) {
            pendingDrafts.delete(sessionId);
          }
          setFeed(sessionId, (feed) => ({
            ...feed,
            state,
            loaded: true,
            drafts: LIVE_STATUSES.has(state.status) ? feed.drafts : NO_DRAFTS,
          }));
          const summary = sessions.get(sessionId) ?? archived.get(sessionId);
          if (summary !== undefined && summary.state?.status !== state.status) {
            place({ ...summary, updatedAt: state.updatedAt ?? summary.updatedAt, state });
          }
          return;
        }
        if (kind === "denied") {
          setFeed(sessionId, (feed) => ({ ...feed, denied: true, loaded: true }));
          live.get(sessionId)?.unsubscribe();
          live.delete(sessionId);
          drop(sessionId);
        }
      },
    };
  };

  const sidebarHandler: TopicHandler = {
    after: () => undefined,
    behind: () => undefined,
    head: () => false,
    event: (kind, data) => {
      if (kind === "list") {
        const parsed = SessionListSchema.safeParse(data);
        if (!parsed.success) {
          invalid(SIDEBAR, kind, parsed.error);
          return;
        }
        sessions = new Map(
          parsed.data.filter((session) => !session.archived).map((session) => [session.id, known(session)]),
        );
        sidebarLoaded = true;
        changed();
        return;
      }
      if (kind === "upsert") {
        const parsed = SessionSummarySchema.safeParse(data);
        if (!parsed.success) {
          invalid(SIDEBAR, kind, parsed.error);
          return;
        }
        place(parsed.data);
        return;
      }
      if (kind === "remove") {
        const parsed = SidebarRemoveSchema.safeParse(data);
        if (!parsed.success) {
          invalid(SIDEBAR, kind, parsed.error);
          return;
        }
        drop(parsed.data.sessionId);
      }
    },
  };

  const stopSidebar = sync.subscribe(SIDEBAR, sidebarHandler);
  const stopStatus = sync.onStatus(() => changed());

  const read = (op: string, args: unknown): Promise<unknown> => sync.request(op, args);
  const load = (op: string, args: unknown): Promise<unknown> =>
    sync.request(op, args, { patient: true, resend: true });
  const loadAccounts = async (): Promise<void> => {
    accounts = AccountListSchema.parse(await load("accounts.list", {}));
    changed();
  };
  let accountsTimer: ReturnType<typeof setTimeout> | null = null;
  const accountsHandler: TopicHandler = {
    after: () => undefined,
    behind: () => undefined,
    head: () => false,
    event: (kind) => {
      if (kind !== "changed" || accountsTimer !== null || disposed) {
        return;
      }
      accountsTimer = setTimeout(() => {
        accountsTimer = null;
        if (!disposed) {
          loadAccounts().catch(() => undefined);
        }
      }, ACCOUNTS_RELOAD_MS);
    },
  };
  const stopAccounts = sync.subscribe(ACCOUNTS_TOPIC, accountsHandler);
  const login = (value: unknown): LoginView => AccountLoginSchema.parse(value);
  const mutate = (op: string, args: unknown): Promise<unknown> =>
    sync.request(op, args, { opId: options.newId() });

  const tellRead = (sessionId: string, seq: number): void => {
    const waiting = telling.get(sessionId);
    if (waiting !== undefined) {
      waiting.seq = Math.max(waiting.seq, seq);
      waiting.again = true;
      return;
    }
    const entry = { seq, again: false, hurry: (): void => undefined };
    telling.set(sessionId, entry);
    sync
      .request("sessions.read", { sessionId, seq }, { opId: options.newId(), patient: true, resend: true })
      .then(
        () => undefined,
        () => {
          entry.again = false;
          readUpTo.delete(sessionId);
        },
      )
      .then(() => {
        const working = goesOn((sessions.get(sessionId) ?? archived.get(sessionId))?.state);
        return new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, working ? WORKING_PAUSE_MS : READ_PAUSE_MS);
          entry.hurry = () => {
            if (entry.again) {
              clearTimeout(timer);
              resolve();
            }
          };
        });
      })
      .then(() => {
        telling.delete(sessionId);
        if (entry.again && !disposed) {
          tellRead(sessionId, entry.seq);
        }
      });
  };
  const patchState = (sessionId: string, change: Partial<SessionStateWire>): void => {
    const summary = sessions.get(sessionId) ?? archived.get(sessionId);
    if (summary !== undefined && summary.state !== null) {
      place({ ...summary, state: { ...summary.state, ...change } });
    }
  };

  const settleStale = (sessionId: string, entries: readonly Outgoing[]): void => {
    sync
      .request("sessions.held", { sessionId, opIds: entries.map((entry) => entry.opId) }, { resend: true })
      .then(
        (reply) => {
          const answer = typeof reply === "object" && reply !== null ? reply : {};
          const list: unknown = Reflect.get(answer, "held");
          if (!Array.isArray(list)) {
            return;
          }
          const gone = Reflect.get(answer, "gone") === true;
          const held = new Set(list.filter((opId) => typeof opId === "string"));
          for (const entry of entries) {
            options.outbox?.remove(entry.opId);
            if (!gone && !held.has(entry.opId)) {
              const { files = [], ...left } = entry;
              options.onReturned?.(left);
              if (files.length > 0) {
                options.onExpired?.(entry);
              }
            }
          }
        },
        () => undefined,
      );
  };

  const stale = new Map<string, Outgoing[]>();
  for (const entry of options.outbox?.load() ?? []) {
    if (now() - entry.at > OUTBOX_KEEP_MS) {
      const group = stale.get(entry.sessionId) ?? [];
      group.push(entry);
      stale.set(entry.sessionId, group);
      continue;
    }
    queue(entry).catch((error: unknown) => {
      if (!(error instanceof HubError && error.code === "delivery_failed")) {
        options.onReturned?.(entry, error);
      }
    });
  }
  for (const [sessionId, entries] of stale) {
    for (let start = 0; start < entries.length; start += STALE_BATCH) {
      settleStale(sessionId, entries.slice(start, start + STALE_BATCH));
    }
  }

  const seeking = new Map<string, object>();
  const leavePast = (sessionId: string): void => {
    seeking.delete(sessionId);
    const feed = feeds.get(sessionId);
    if (feed !== undefined && (feed.past !== null || feed.target !== null)) {
      setFeed(sessionId, (current) => ({
        ...current,
        past: null,
        target: null,
        place: current.past === null ? current.place : current.place + 1,
      }));
    }
  };
  const page = async (args: {
    readonly sessionId: string;
    readonly before?: number;
    readonly after?: number;
    readonly limit: number;
  }): Promise<SessionWindow> => SessionWindowSchema.parse(await read("sessions.window", args));
  const loadPast = async (sessionId: string, side: "older" | "newer"): Promise<void> => {
    const feed = feeds.get(sessionId);
    const past = feed?.past ?? null;
    const edge = side === "older" ? past?.items[0] : past?.items.at(-1);
    if (
      feed === undefined ||
      past === null ||
      edge === undefined ||
      past.loading[side] ||
      (side === "older" && past.olderSeq === null)
    ) {
      return;
    }
    const { place } = feed;
    const settle = (change: (feed: Feed, now: Past) => Feed): void =>
      setFeed(sessionId, (current) =>
        current.place !== place || current.past === null
          ? current
          : change(current, {
              ...current.past,
              loading: { ...current.past.loading, [side]: false },
            }),
      );
    setFeed(sessionId, (current) => ({
      ...current,
      past: { ...past, loading: { ...past.loading, [side]: true } },
    }));
    try {
      const { items, olderSeq } = await page({
        sessionId,
        ...(side === "older" ? { before: edge.seq } : { after: edge.seq }),
        limit: pageSize,
      });
      settle((current, now) =>
        side === "older"
          ? { ...current, past: { ...now, items: [...items, ...now.items], olderSeq } }
          : items.length === 0
            ? { ...current, past: null, place: place + 1 }
            : joined(current, { ...now, items: [...now.items, ...items] }),
      );
    } catch {
      later(() => settle((current, now) => ({ ...current, past: now })));
    }
  };
  const later = (then: () => void): void => {
    setTimeout(() => (disposed ? undefined : then()), options.retryMs ?? RETRY_MS);
  };

  const trim = (opened: string): void => {
    while (live.size > keep || (live.size > 1 && warmBytes(opened) > keepBytes)) {
      const oldest = [...live.keys()].find((id) => id !== opened && !shown.includes(id));
      if (oldest === undefined) {
        return;
      }
      forget(oldest);
    }
  };
  const open = (sessionId: string): void => {
    const existing = live.get(sessionId);
    if (existing !== undefined) {
      live.delete(sessionId);
      live.set(sessionId, existing);
      return;
    }
    const next = new Map(feeds);
    next.set(sessionId, emptyFeed(sessionId));
    feeds = next;
    const entry: Live = { cursor: null, unsubscribe: () => undefined };
    live.set(sessionId, entry);
    entry.unsubscribe = sync.subscribe(sessionTopic(sessionId), feedHandler(sessionId));
    trim(sessionId);
    changed();
  };

  return {
    getSnapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    open,
    show(sessionIds) {
      for (const before of shown) {
        if (!sessionIds.includes(before)) {
          leavePast(before);
        }
      }
      shown = sessionIds;
      for (const sessionId of sessionIds) {
        open(sessionId);
      }
      const last = sessionIds.at(-1);
      if (last !== undefined) {
        trim(last);
      }
    },
    loadNewer: (sessionId) => loadPast(sessionId, "newer"),
    leavePast,
    async goTo(sessionId, to, wanted = () => true) {
      const { seq } = to;
      const feed = feeds.get(sessionId);
      if (feed === undefined || !feed.loaded || feed.denied) {
        throw new Error("the messages of the session have not arrived");
      }
      const asked = {};
      seeking.set(sessionId, asked);
      const target = { ...to };
      if (feed.past !== null && holds(feed.past.items, seq)) {
        setFeed(sessionId, (current) => ({ ...current, target }));
      } else if (feed.olderSeq === null || (feed.items[0]?.seq ?? 0) <= seq) {
        leavePast(sessionId);
        setFeed(sessionId, (current) => ({ ...current, target }));
      } else {
        const [upTo, on] = await Promise.all([
          page({ sessionId, before: seq + 1, limit: GO_BACK }),
          page({ sessionId, after: seq, limit: pageSize }),
        ]);
        if (seeking.get(sessionId) !== asked || !feeds.has(sessionId) || !wanted()) {
          return;
        }
        setFeed(sessionId, (current) => {
          const next = joined(current, {
            items: [...upTo.items, ...on.items],
            olderSeq: upTo.olderSeq,
            loading: AT_REST,
          });
          const stays = next.past === null && current.past === null;
          return { ...next, target, place: stays ? current.place : current.place + 1 };
        });
      }
      flush();
    },
    async search(text) {
      return FoundMessagesSchema.parse(await read("search.messages", { text }));
    },
    async loadOlder(sessionId) {
      const feed = feeds.get(sessionId);
      if (feed !== undefined && feed.past !== null) {
        return loadPast(sessionId, "older");
      }
      const first = feed?.items[0];
      if (
        feed === undefined ||
        first === undefined ||
        !feed.loaded ||
        feed.loadingOlder ||
        feed.olderSeq === null
      ) {
        return;
      }
      setFeed(sessionId, (current) => ({ ...current, loadingOlder: true }));
      try {
        const data = await read("sessions.window", { sessionId, before: first.seq, limit: pageSize });
        const parsed = SessionWindowSchema.safeParse(data);
        if (!parsed.success) {
          invalid(sessionTopic(sessionId), "window", parsed.error);
          setFeed(sessionId, (current) => ({ ...current, loadingOlder: false }));
          return;
        }
        setFeed(sessionId, (current) => {
          if (current.items[0]?.seq !== first.seq) {
            return { ...current, loadingOlder: false };
          }
          const older = parsed.data.items.filter((item) => item.seq < first.seq);
          return {
            ...current,
            items: [...older, ...current.items],
            olderSeq: parsed.data.olderSeq,
            loadingOlder: false,
          };
        });
      } catch {
        later(() => setFeed(sessionId, (current) => ({ ...current, loadingOlder: false })));
      }
    },
    async send(sessionId, text, files = []) {
      if (text.length > SEND_TEXT_LIMIT) {
        throw new HubError("invalid", `a message can hold at most ${SEND_TEXT_LIMIT} characters`, false, {
          problem: "message_too_long",
          params: { limit: SEND_TEXT_LIMIT },
        });
      }
      const entry: Outgoing = {
        sessionId,
        opId: options.newId(),
        text,
        ...(files.length === 0 ? {} : { files }),
        at: now(),
      };
      const kept = options.outbox?.save(entry) ?? true;
      if (!kept && sync.status !== "live") {
        throw new HubError(
          "delivery_failed",
          "the browser could not keep the message while the hub is away",
          true,
          { problem: "not_kept" },
        );
      }
      const sending = queue(entry);
      flush();
      try {
        await sending;
      } catch (error) {
        if (error instanceof HubError && error.code === "delivery_failed" && unaccepted.has(entry.opId)) {
          return;
        }
        throw error;
      }
    },
    unsent() {
      return [...unaccepted.values()];
    },
    async answer(sessionId, requestId, allow, detail) {
      await mutate("sessions.answer", { sessionId, requestId, allow, ...detail });
    },
    async stopTask(sessionId, taskId) {
      await mutate("sessions.stopTask", { sessionId, taskId });
    },
    lookOutside(sessionId) {
      read("sessions.lookOutside", { sessionId }).catch(() => undefined);
    },
    async takeOutside(sessionId) {
      return OutsideTakenSchema.parse(await mutate("sessions.takeOutside", { sessionId }));
    },
    async toBackground(sessionId, toolUseId) {
      await mutate("sessions.toBackground", { sessionId, toolUseId });
    },
    async interrupt(sessionId) {
      return stopped(await mutate("sessions.interrupt", { sessionId }));
    },
    async stop(sessionId) {
      return stopped(await mutate("sessions.stop", { sessionId }));
    },
    async takeBack(sessionId, messageId) {
      return TakenBackSchema.parse(
        await mutate("sessions.takeBack", { sessionId, ...(messageId === undefined ? {} : { messageId }) }),
      );
    },
    async sendNow(sessionId, messageId) {
      await mutate("sessions.sendNow", { sessionId, messageId });
    },
    async create(input) {
      const session = SessionSummarySchema.parse(await mutate("sessions.create", input));
      place(session);
      return session;
    },
    async past(grantId, folder) {
      return PastConversationsSchema.parse(
        await read("sessions.past", { grantId, ...(folder === undefined ? {} : { folder }) }),
      );
    },
    async bring(input) {
      const session = SessionSummarySchema.parse(await mutate("sessions.bring", input));
      place(session);
      return session;
    },
    async fork(sessionId, input) {
      const forked = ForkedSchema.parse(await mutate("sessions.fork", { sessionId, ...input }));
      place(forked.session);
      return forked;
    },
    async setOptions(sessionId, change) {
      const { later, ...session } = OptionsResultSchema.parse(
        await mutate("sessions.setOptions", { sessionId, ...change }),
      );
      place(session);
      return later;
    },
    async setFileMode(sessionId, mode) {
      await mutate("attachments.setMode", { sessionId, mode });
    },
    async rename(sessionId, title) {
      place(SessionSummarySchema.parse(await mutate("sessions.rename", { sessionId, title })));
    },
    async archive(sessionId, value) {
      place(SessionSummarySchema.parse(await mutate("sessions.archive", { sessionId, archived: value })));
    },
    async archiveMany(sessionIds, value) {
      const result = ManyResultSchema.parse(
        await mutate("sessions.archiveMany", { sessionIds, archived: value }),
      );
      for (const id of result.done) {
        const summary = sessions.get(id) ?? archived.get(id);
        if (summary !== undefined) {
          place({ ...summary, archived: value });
        }
      }
      return result;
    },
    async pin(sessionId, pin) {
      const args = { sessionId, pinned: pin !== null, inFolder: pin === "folder" };
      place(SessionSummarySchema.parse(await mutate("sessions.pin", args)));
    },
    async removeArchived(sessionIds) {
      const result = ManyResultSchema.parse(await mutate("sessions.deleteArchived", { sessionIds }));
      for (const id of result.done) {
        forget(id);
        drop(id);
      }
      return result;
    },
    seen(sessionId) {
      const feed = feeds.get(sessionId);
      const state = (sessions.get(sessionId) ?? archived.get(sessionId))?.state;
      const cursor = feed?.items.at(-1)?.seq ?? (feed?.loaded === true ? 0 : undefined);
      if (state === null || state === undefined || cursor === undefined) {
        return false;
      }
      const content = Math.max(state.contentSeq, feed?.state?.contentSeq ?? 0);
      if (cursor < content) {
        return false;
      }
      if (state.marked || content > state.readSeq) {
        keptUnread.delete(sessionId);
        readUpTo.set(sessionId, cursor);
        tellRead(sessionId, cursor);
        if (state.marked || !goesOn(state)) {
          patchState(sessionId, { readSeq: cursor, marked: false });
        }
      }
      return true;
    },
    async markUnread(sessionId) {
      const waiting = telling.get(sessionId);
      if (waiting !== undefined) {
        waiting.again = false;
      }
      keptUnread.add(sessionId);
      await mutate("sessions.unread", { sessionId }).catch((error: unknown) => {
        keptUnread.delete(sessionId);
        throw error;
      });
      patchState(sessionId, { marked: true });
    },
    async readAll(sessionIds) {
      await mutate("sessions.readAll", { sessionIds });
      for (const sessionId of sessionIds) {
        keptUnread.delete(sessionId);
        const state = sessions.get(sessionId)?.state;
        if (state !== null && state !== undefined) {
          patchState(sessionId, { readSeq: Math.max(state.readSeq, state.contentSeq), marked: false });
        }
      }
    },
    async remove(sessionId) {
      await mutate("sessions.delete", { sessionId });
      forget(sessionId);
      drop(sessionId);
    },
    async loadArchived() {
      const list = SessionListSchema.parse(await read("sessions.list", { archived: true }));
      archived = new Map(list.filter((session) => session.archived).map((session) => [session.id, session]));
      archivedLoaded = true;
      changed();
    },
    async lookup(sessionId) {
      if (sessions.has(sessionId) || archived.has(sessionId)) {
        return true;
      }
      try {
        place(SessionSummarySchema.parse(await load("sessions.get", { sessionId })));
        return true;
      } catch (error) {
        if (!(error instanceof HubError) || error.code !== "not_found") {
          throw error;
        }
        return false;
      }
    },
    async grants() {
      return GrantListSchema.parse(await load("sessions.grants", {}));
    },
    async folders(grantId, path) {
      return FolderListingSchema.parse(await read("sessions.folders", { grantId, path }));
    },
    async loadModels(sessionId, key = "") {
      if (modelsAsked.get(sessionId) === key && catalogs.has(sessionId)) {
        return;
      }
      modelsAsked.set(sessionId, key);
      const { models } = ModelCatalogSchema.parse(await load("sessions.models", { sessionId }));
      if (modelsAsked.get(sessionId) !== key && catalogs.has(sessionId)) {
        return;
      }
      const known = catalogs.get(sessionId);
      if (known !== undefined && JSON.stringify(models) === JSON.stringify(known)) {
        return;
      }
      const next = new Map(catalogs);
      next.set(sessionId, models);
      catalogs = next;
      changed();
    },
    loadAccounts,
    async addToken(token, input) {
      const account = AccountSchema.parse(await mutate("accounts.addToken", { token, ...input }));
      await loadAccounts();
      return account;
    },
    async loginStart(grantId, input) {
      return login(await mutate("accounts.loginStart", { grantId, ...input }));
    },
    async loginState(loginId) {
      const view = login(await read("accounts.loginState", { loginId }));
      if (view.state === "done") {
        await loadAccounts();
      }
      return view;
    },
    async loginCode(loginId, code) {
      return login(await mutate("accounts.loginCode", { loginId, code }));
    },
    async loginCancel(loginId) {
      return login(await mutate("accounts.loginCancel", { loginId }));
    },
    async removeAccount(accountId) {
      const removal = AccountRemovalSchema.parse(await mutate("accounts.remove", { accountId }));
      await loadAccounts();
      return removal;
    },
    async reorderAccounts(accountIds) {
      accounts = AccountListSchema.parse(await mutate("accounts.reorder", { accountIds }));
      changed();
    },
    async setCopies(accountId, grantIds) {
      await mutate("accounts.setCopies", { accountId, grantIds });
      await loadAccounts();
    },
    async chooseAccount(sessionId, mode) {
      await mutate("accounts.useInSession", { sessionId, mode });
    },
    dispose() {
      if (disposed) {
        return;
      }
      disposed = true;
      if (draftTimer !== null) {
        clearTimeout(draftTimer);
      }
      if (accountsTimer !== null) {
        clearTimeout(accountsTimer);
      }
      stopSidebar();
      stopAccounts();
      stopStatus();
      for (const entry of live.values()) {
        entry.unsubscribe();
      }
      live.clear();
      listeners.clear();
    },
  };
}

const TURN_KINDS: ReadonlySet<string> = new Set(["user", "assistant", "result"]);

function estimatedTokens(item: SessionItem): number | null {
  try {
    const value: unknown = JSON.parse(item.payload);
    if (typeof value !== "object" || value === null) {
      return null;
    }
    const tokens: unknown = Reflect.get(value, "estimated_tokens");
    return typeof tokens === "number" && Number.isFinite(tokens) && tokens >= 0 ? tokens : null;
  } catch {
    return null;
  }
}

export interface Thinking {
  readonly tokens: number;
  readonly seconds: number;
}

export function thinkingOf(
  items: readonly SessionItem[],
  status: string | undefined,
  now: number,
): Thinking | null {
  if (status !== "busy") {
    return null;
  }
  let tokens: number | null = null;
  let since: number | null = null;
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index];
    if (item === undefined || item.lane !== "main") {
      continue;
    }
    if (TURN_KINDS.has(item.kind)) {
      break;
    }
    if (item.kind === "system" && item.subtype === "thinking_tokens") {
      tokens ??= estimatedTokens(item);
      since = item.ts;
    }
  }
  if (tokens === null || since === null) {
    return null;
  }
  return { tokens, seconds: Math.max(0, Math.floor((now - since) / 1000)) };
}
