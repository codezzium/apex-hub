import type { FileRef } from "@apex-hub/core-transcript";
import {
  type Account,
  DEFAULT_SETTINGS,
  type FoundMessage,
  type GrantSummary,
  SEND_TEXT_LIMIT,
  type SessionItem,
  type TakenBack,
  type UploadedFile,
} from "@apex-hub/protocol";
import { accountRows, isRefusedAccount, summarize } from "@apex-hub/web-accounts";
import type { AdminApi } from "@apex-hub/web-admin";
import {
  type AnswerDetail,
  type ChatOptions,
  ChatView,
  type DraftPort,
  type FileActions,
  type FilePort,
  type Fix,
  type ForkFrom,
  type HubSlashCommand,
  type KeptChanges,
  type MachineFilePort,
  type McpPort,
  type OlderState,
  type RewindPort,
  restoreDraft,
  type WorktreePort,
} from "@apex-hub/web-chat";
import {
  type I18n,
  isNarrow,
  problemText,
  reasonText,
  type TellFailure,
  Tip,
  Toaster,
  toast,
  toastProblem,
  useNarrow,
  useRoomy,
  viewTransition,
  withSign,
} from "@apex-hub/web-kit";
import {
  type ListOrder,
  type ListView,
  type QuickQuestion,
  Sidebar,
  type SidebarGroup,
  type SidebarSession,
  tellsDone,
} from "@apex-hub/web-sidebar";
import { InviteCard, SpaceRail } from "@apex-hub/web-spaces";
import { type Feed, type HubStore, thinkingOf } from "@apex-hub/web-store";
import { ArrowLeft, MessageSquare, SearchX, SquarePen } from "lucide-react";
import {
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { flushSync } from "react-dom";
import type { AuthApi, Me } from "./auth-api";
import { AwayLine, useAway } from "./away-line";
import type { ClaudeAsks } from "./claude-asks";
import type { CommandsSource } from "./commands";
import { type Connection, isAway } from "./connection";
import { saveFile } from "./downloads";
import { FirstSteps, type StepAccount, type StepMachine, TeamStart } from "./first-steps";
import {
  ACCOUNTS_PAGE,
  ADMIN_PAGE,
  CHAT_PANELS,
  LATER_PAGES,
  type Late,
  LatePlace,
  loadSignIn,
  SIDE_TOOLS,
  SPACES_PAGE,
  useLate,
} from "./late";
import type { Appearance } from "./look";
import type { PastPlace } from "./past-dialog";
import { type LayoutPrefs, memoryPrefs } from "./prefs";
import { tabTitle, useReading, useTabTitle } from "./reading";
import { tellReturned } from "./returned";
import type { SessionQuestion, sessionActs } from "./session-acts";
import { type SettingsSource, useSettings } from "./settings";
import { freshDetail, type SpacesSource, useSpaceDetail, useSpaces } from "./spaces";
import { usageLine } from "./usage-line";
import {
  accountNames,
  chatAccount,
  chatSession,
  keepIds,
  modelNames,
  sideRows,
  textOfOps,
  type VisibleItems,
  visibleFrom,
} from "./view-model";
import { useLanguage } from "./words";
import { Workspace } from "./workspace";

const AT_WORK =
  '.dialog, [role="menu"]:not([data-closed]), [role="listbox"]:not([data-closed]), .topbar-title-input';

type Panel = { readonly sessionId: string } & (
  | { readonly kind: "servers"; readonly port: McpPort }
  | { readonly kind: "changes"; readonly port: WorktreePort }
  | { readonly kind: "file"; readonly port: MachineFilePort; readonly file: FileRef }
  | {
      readonly kind: "rewind";
      readonly port: RewindPort;
      readonly messageId: string;
      readonly said: string;
    }
);

type View =
  | { readonly kind: "none" }
  | { readonly kind: "new" }
  | { readonly kind: "accounts" }
  | { readonly kind: "machines" }
  | { readonly kind: "team" }
  | { readonly kind: "admin"; readonly path: string }
  | { readonly kind: "session"; readonly id: string };

const LIST_WAIT_MS = 2000;

const FALLBACK_PREFS = memoryPrefs();
const NO_ITEMS: readonly SessionItem[] = [];
const NO_ACCOUNTS: readonly Account[] = [];
const NO_ROWS: readonly SidebarSession[] = [];

function viewFromHash(hash: string): View {
  if (hash === "#/accounts") {
    return { kind: "accounts" };
  }
  if (hash === "#/machines") {
    return { kind: "machines" };
  }
  if (hash === "#/team") {
    return { kind: "team" };
  }
  const admin = /^#\/admin((?:\/[A-Za-z0-9_.-]{1,64}){0,2})\/?$/.exec(hash);
  if (admin !== null) {
    return { kind: "admin", path: admin[1] ?? "" };
  }
  const match = /^#\/s\/([A-Za-z0-9_.-]{1,64})$/.exec(hash);
  return match?.[1] === undefined ? { kind: "none" } : { kind: "session", id: match[1] };
}

function hashOf(view: View): string {
  switch (view.kind) {
    case "session":
      return `#/s/${view.id}`;
    case "admin":
      return `#/admin${view.path}`;
    case "accounts":
    case "machines":
    case "team":
      return `#/${view.kind}`;
    default:
      return "";
  }
}

function writeHash(view: View, keep: "replace" | "push" = "replace"): void {
  const hash = hashOf(view);
  if (location.hash !== hash) {
    const url = hash === "" ? location.pathname + location.search : hash;
    if (keep === "push") {
      history.pushState(null, "", url);
    } else {
      history.replaceState(null, "", url);
    }
  }
}

function useNow(intervalMs: number | null): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (intervalMs === null) {
      return;
    }
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(timer);
  }, [intervalMs]);
  return now;
}

function useVisibleItems(items: readonly SessionItem[] = NO_ITEMS): readonly SessionItem[] {
  const last = useRef<VisibleItems>({ source: NO_ITEMS, visible: NO_ITEMS });
  return useMemo(() => {
    last.current = visibleFrom(last.current, items);
    return last.current.visible;
  }, [items]);
}

function usePending(feed: Feed | undefined): ReadonlySet<string> {
  const last = useRef<ReadonlySet<string>>(new Set());
  const pending = feed?.state?.pending;
  return useMemo(() => {
    last.current = keepIds(
      last.current,
      (pending ?? []).map((request) => request.requestId),
    );
    return last.current;
  }, [pending]);
}

function Notice({
  icon,
  title,
  body,
  action,
}: {
  readonly icon: ReactNode;
  readonly title: string;
  readonly body: string;
  readonly action?: ReactNode;
}) {
  return (
    <section className="notice-view">
      <div className="log-empty">
        {icon}
        <strong>{title}</strong>
        <span>{body}</span>
        {action}
      </div>
    </section>
  );
}

interface Move {
  readonly keep?: "replace" | "push";
  readonly from?: string | null;
}

type PasswordForm = typeof import("./sign-in")["PasswordDialog"];

const NO_CLAUDE: ReadonlySet<string | undefined> = new Set(["claude_missing", "claude_too_old"]);
const PAGE_AWAY = { detail: { problem: "hub_away" } };
const LOAD_WAIT_MS = 2000;
const FOUND_WAIT_MS = 20_000;

function feedLoaded(store: HubStore, sessionId: string, waitMs = LOAD_WAIT_MS): Promise<void> {
  return new Promise((resolve) => {
    const look = (): void => {
      if (store.getSnapshot().feeds.get(sessionId)?.loaded === true) {
        done();
      }
    };
    const stop = store.subscribe(look);
    const timer = setTimeout(() => done(), waitMs);
    const done = (): void => {
      stop();
      clearTimeout(timer);
      resolve();
    };
    store.open(sessionId);
    look();
  });
}

function stepMachine(grants: readonly GrantSummary[]): StepMachine | null {
  const lacking = grants.find((grant) => NO_CLAUDE.has(grant.problem?.problem));
  const shown = grants.find((grant) => grant.problem === undefined) ?? lacking ?? grants[0];
  return shown === undefined
    ? null
    : {
        name: shown.machineName,
        state: shown.problem === undefined ? "ready" : shown === lacking ? "noClaude" : "away",
      };
}

function stepAccount(accounts: readonly Account[] | undefined): StepAccount | null {
  const good = accounts?.find((account) => !isRefusedAccount(account));
  const shown = good ?? accounts?.[0];
  return shown === undefined ? null : { name: shown.label, works: good !== undefined };
}

export interface Signed {
  readonly me: Me;
  readonly api: AuthApi;
  readonly onSignedOut: () => void;
}

export function LiveApp({
  i18n: base,
  store,
  signed,
  prefs = FALLBACK_PREFS,
  drafts,
  files,
  spaces,
  settings: settingsFrom,
  appearance,
  admin,
  commands,
  asks,
  connection,
}: {
  readonly i18n: I18n;
  readonly store: HubStore;
  readonly signed?: Signed;
  readonly connection?: Connection;
  readonly prefs?: LayoutPrefs;
  readonly drafts?: DraftPort;
  readonly files?: FilePort;
  readonly spaces?: SpacesSource;
  readonly settings?: SettingsSource;
  readonly appearance?: Appearance;
  readonly admin?: AdminApi;
  readonly commands?: CommandsSource;
  readonly asks?: ClaudeAsks;
}) {
  const [PasswordDialog, setPasswordDialog] = useState<PasswordForm | null>(null);
  const [adding, setAdding] = useState<"machine" | "account" | null>(null);
  const [tuning, setTuning] = useState(false);
  const hub = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const live = hub.status === "live";
  const away = useAway(live);
  const said = useRef(base);
  const fail = useCallback<TellFailure>((what, error) => {
    const code = typeof error === "object" && error !== null ? Reflect.get(error, "code") : null;
    toastProblem(what, problemText(said.current, error), { quiet: code === "already_answered" });
  }, []);
  const refused = useCallback(
    (key: string) => (error: unknown) => fail(said.current.t(`app.did.${key}`), error),
    [fail],
  );
  const unread = useCallback(
    (key: string) => (error: unknown) => {
      if (!isAway(error)) {
        fail(said.current.t(`app.did.${key}`), error);
      }
    },
    [fail],
  );
  const { settings, change: changeSettings } = useSettings(
    settingsFrom,
    signed?.me.settings ?? DEFAULT_SETTINGS,
    live,
    useMemo(() => unread("settings"), [unread]),
  );
  const locale = useLanguage(
    base,
    appearance?.locale(settings.language) ?? base.locale,
    useCallback(() => refused("window")(PAGE_AWAY), [refused]),
  );
  const i18n = useMemo(() => base.as(locale), [base, locale]);
  const { theme, language } = settings;
  useLayoutEffect(() => {
    said.current = i18n;
    appearance?.apply({ theme, language });
  }, [i18n, appearance, theme, language]);
  const [view, setView] = useState<View>(() => viewFromHash(location.hash));
  const [sidebarOpen, setSidebarOpen] = useState(() => !isNarrow() && prefs.sidebar() !== false);
  const [awaiting, setAwaiting] = useState(true);
  useEffect(() => {
    const timer = setTimeout(() => setAwaiting(false), LIST_WAIT_MS);
    return () => clearTimeout(timer);
  }, []);
  const [folds, setFolds] = useState(() => prefs.folds());
  useEffect(() => {
    if (!isNarrow()) {
      prefs.setSidebar(sidebarOpen);
    }
  }, [prefs, sidebarOpen]);
  const onFold = useCallback(
    (key: string, open: boolean) =>
      setFolds(({ closed, opened }) => ({
        closed: new Set([...[...closed].filter((other) => other !== key), ...(open ? [] : [key])]),
        opened: new Set([...[...opened].filter((other) => other !== key), ...(open ? [key] : [])]),
      })),
    [],
  );
  useEffect(() => {
    prefs.setFolds(folds);
  }, [prefs, folds]);
  const [listView, setListView] = useState(() => prefs.view());
  const [listOrder, setListOrder] = useState(() => prefs.order());
  const needsArchive = listView.show !== "active";
  const currentId = view.kind === "session" ? view.id : null;
  const feed = currentId === null ? undefined : hub.feeds.get(currentId);
  const outgoing = currentId === null ? undefined : hub.outgoing.get(currentId);
  const summary =
    currentId === null ? undefined : (hub.sessions.get(currentId) ?? hub.archived.get(currentId));
  const covered = useNarrow() && sidebarOpen;
  const { calls, settling, onFollow } = useReading(store, hub, currentId, covered);
  const past = feed?.past ?? null;
  const items = useVisibleItems(past === null ? feed?.items : past.items);
  const pending = usePending(feed);
  const status = feed?.state?.status ?? summary?.state?.status;
  const ticking = thinkingOf(feed?.items ?? NO_ITEMS, status, 0) !== null;
  const clock = useNow(30_000);
  const accountList = hub.accounts?.accounts;
  const accountAlerts = useMemo(() => {
    const counts = summarize(accountRows(i18n, accountList ?? [], clock));
    return { hot: counts.hot, failed: counts.failed, expiring: counts.expiring };
  }, [i18n, accountList, clock]);
  const tick = useNow(ticking ? 1000 : null);
  const thinking = useMemo(
    () => thinkingOf(feed?.items ?? NO_ITEMS, status, tick),
    [feed?.items, status, tick],
  );
  const untitled = i18n.t("app.untitled");
  const names = useMemo(() => accountNames(hub.accounts), [hub.accounts]);
  const [grants, setGrants] = useState<readonly GrantSummary[] | null>(null);
  const showAccounts = view.kind === "accounts";

  useEffect(() => {
    store.show(currentId);
    writeHash(view);
  }, [store, currentId, view]);

  const [isAdmin, setIsAdmin] = useState(signed?.me.admin === true);
  const adminPage = useLate(ADMIN_PAGE, base, isAdmin, live);
  const spacesPage = useLate(SPACES_PAGE, base, spaces !== undefined, live);
  const accountsPage = useLate(ACCOUNTS_PAGE, base, true, live);
  const laterPages = useLate(LATER_PAGES, base, true, live);
  const sideTools = useLate(SIDE_TOOLS, base, true, live);
  const chatPanels = useLate(CHAT_PANELS, base, asks !== undefined && currentId !== null, live);
  const pages = { accounts: accountsPage, later: laterPages, spaces: spacesPage, panels: chatPanels };
  const latest = useRef(pages);
  latest.current = pages;
  const withPage = useCallback(
    (name: keyof typeof pages, then: () => void): void => {
      const { page, open } = latest.current[name];
      if (page !== null) {
        then();
        return;
      }
      const from = moves.current;
      open().then(
        () => (moves.current === from ? then() : undefined),
        () => refused("window")(PAGE_AWAY),
      );
    },
    [refused],
  );
  const [panel, setPanel] = useState<Panel | null>(null);
  if (panel !== null && panel.sessionId !== currentId) {
    setPanel(null);
  }

  useEffect(() => {
    const follow = (): void => {
      moves.current += 1;
      setView(viewFromHash(location.hash));
    };
    window.addEventListener("hashchange", follow);
    return () => window.removeEventListener("hashchange", follow);
  }, []);

  const spaceState = useSpaces(
    spaces,
    prefs,
    live,
    useMemo(() => unread("spaces"), [unread]),
  );
  const spacesVersion = spaceState.version;
  useEffect(() => {
    if (signed === undefined || spacesVersion === 0) {
      return;
    }
    let alive = true;
    signed.api.state().then(
      (me) => {
        if (alive && me !== null) {
          setIsAdmin(me.admin);
        }
      },
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, [signed, spacesVersion]);
  const space = spaceState.current;
  const spaceId = space?.id ?? null;
  const invited = space?.status === "invited";
  const activeSpaces = spaceState.active;
  const personalSpace = space?.kind === "personal";
  const mine = useMemo(
    () => grants?.filter((grant) => spaceId === null || grant.spaceId === spaceId) ?? null,
    [grants, spaceId],
  );
  const holds = useCallback(
    (entry: { readonly spaceId: string }) =>
      spaceId === null || entry.spaceId === spaceId || (personalSpace && !activeSpaces.has(entry.spaceId)),
    [spaceId, personalSpace, activeSpaces],
  );
  const inSpace = useRef(holds);
  inSpace.current = holds;
  const archiveShown = useRef(needsArchive);
  archiveShown.current = needsArchive;
  const shownId = useRef(currentId);
  shownId.current = currentId;
  const anySession = useMemo(() => [...hub.sessions.values()].some(holds), [hub.sessions, holds]);
  const spacesKnown = spaces === undefined || spaceState.list !== null;
  const starting =
    !invited &&
    spacesKnown &&
    mine !== null &&
    (view.kind === "new"
      ? mine.length === 0
      : view.kind === "none" &&
        hub.sidebarLoaded &&
        !anySession &&
        (mine.length === 0 || hub.accounts !== null));
  const undecided =
    awaiting &&
    view.kind === "none" &&
    !starting &&
    !(spacesKnown && hub.sidebarLoaded && anySession) &&
    !invited;
  const teamStart = starting && space?.kind === "team" && mine.length === 0;
  const {
    detail,
    stale,
    refresh: refreshDetail,
  } = useSpaceDetail(
    spaces,
    spaceId,
    (view.kind === "machines" || view.kind === "team" || starting || adding === "machine") && !invited,
    spaceState.version,
    useMemo(() => unread("machines"), [unread]),
  );
  const archivedToo = needsArchive ? hub.archived : null;
  const rows = useMemo(
    () =>
      sideRows(
        [...hub.sessions.values(), ...(archivedToo?.values() ?? [])].filter(holds),
        untitled,
        settling,
      ),
    [hub.sessions, archivedToo, untitled, holds, settling],
  );
  const attendedId = covered ? null : currentId;
  const readAll = useCallback(() => {
    const ids = rows.filter((row) => !row.archived && tellsDone(row, attendedId)).map(({ id }) => id);
    store.readAll(ids).catch(refused("readAll"));
  }, [store, rows, attendedId, refused]);
  const personalId = spaceState.list?.find((entry) => entry.kind === "personal")?.id;
  const lastCalling = useRef<ReadonlySet<string>>(new Set());
  const callingSpaces = useMemo(() => {
    const homes = calls.map(({ spaceId: id }) => (activeSpaces.has(id) ? id : (personalId ?? id)));
    lastCalling.current = keepIds(lastCalling.current, [...new Set(homes)]);
    return lastCalling.current;
  }, [calls, activeSpaces, personalId]);
  useTabTitle(tabTitle(i18n, calls.length, summary === undefined ? null : summary.title || untitled));
  const spaceList = spaceState.list;
  const listReady = hub.sidebarLoaded && spacesKnown && (!needsArchive || hub.archivedLoaded);
  const spaceName = space?.name;
  const spaceKind = space?.kind;
  const spaceMembers = space?.members ?? 0;
  const spaceHeader = useMemo(
    () =>
      spaceName === undefined
        ? null
        : {
            name: spaceName,
            note:
              spaceKind === "personal"
                ? i18n.t("spaces.kind.personal")
                : i18n.t(spaceMembers === 1 ? "spaces.kind.team.one" : "spaces.kind.team.other", {
                    n: spaceMembers,
                  }),
          },
    [i18n, spaceName, spaceKind, spaceMembers],
  );
  const namedGrants = useMemo(() => {
    if (grants === null || spaceList === null) {
      return grants;
    }
    const teams = new Map(
      spaceList.filter((entry) => entry.kind === "team").map((entry) => [entry.id, entry.name] as const),
    );
    return grants.map((grant) => {
      const team = teams.get(grant.spaceId);
      return team === undefined ? grant : { ...grant, machineName: `${team} / ${grant.machineName}` };
    });
  }, [grants, spaceList]);
  const personalGrants = useMemo(() => {
    const own = spaceList?.find((entry) => entry.kind === "personal")?.id;
    return own === undefined || grants === null
      ? undefined
      : new Set(grants.filter((grant) => grant.spaceId === own).map((grant) => grant.id));
  }, [grants, spaceList]);
  const summarySpace = summary?.spaceId;
  const selectSpace = spaceState.select;
  const followed = useRef<string | null>(null);
  useEffect(() => {
    if (
      currentId === null ||
      summarySpace === undefined ||
      spaceId === null ||
      followed.current === currentId
    ) {
      return;
    }
    followed.current = currentId;
    if (summarySpace !== spaceId && activeSpaces.has(summarySpace)) {
      selectSpace(summarySpace);
    }
  }, [currentId, summarySpace, spaceId, activeSpaces, selectSpace]);

  useEffect(() => {
    if (live) {
      store.loadAccounts().catch(unread("accounts"));
    }
  }, [store, live, unread]);

  const askingGrants = useRef<Promise<readonly GrantSummary[]> | null>(null);
  const wantsGrants = view.kind === "new" || showAccounts;
  useEffect(() => {
    if (live && spacesVersion >= 0) {
      askingGrants.current ??= store.grants().finally(() => {
        askingGrants.current = null;
      });
      askingGrants.current.then(setGrants, wantsGrants ? unread("machines") : () => undefined);
    }
  }, [store, live, spacesVersion, wantsGrants, unread]);

  useEffect(() => {
    if (showAccounts && live) {
      store.loadAccounts().catch(unread("accounts"));
    }
  }, [store, showAccounts, live, unread]);

  const missing = currentId !== null && summary === undefined && hub.sidebarLoaded && feed?.denied !== true;
  useEffect(() => {
    if (missing && currentId !== null) {
      store.lookup(currentId).catch(unread("session"));
    }
  }, [store, missing, currentId, unread]);

  const [cameFrom, setCameFrom] = useState<string | null>(null);
  const moves = useRef(0);
  const go = useCallback(
    (next: View, { keep = "push", from = null }: Move = {}) => {
      moves.current += 1;
      if (next.kind === "session") {
        store.open(next.id);
      }
      writeHash(next, keep);
      viewTransition(() =>
        flushSync(() => {
          setView(next);
          setCameFrom(from);
          if (isNarrow()) {
            setSidebarOpen(false);
          }
        }),
      );
    },
    [store],
  );

  const [searchAsked, setSearchAsked] = useState(0);
  const finder = useMemo(
    () => ({
      find: store.search,
      onHit: async ({ sessionId, seq, parts }: FoundMessage): Promise<void> => {
        const words = parts.flatMap(({ text, hit }) => (hit ? [text] : []));
        moves.current += 1;
        const from = moves.current;
        const reach = async (): Promise<void> => {
          await feedLoaded(store, sessionId, FOUND_WAIT_MS);
          const arrived = store.getSnapshot().feeds.get(sessionId);
          if (arrived?.loaded !== true) {
            throw PAGE_AWAY;
          }
          if (!arrived.denied) {
            await store.goTo(sessionId, { seq, words }, () => moves.current === from);
          }
        };
        try {
          await withSign(reach(), () => {
            const sign = toast.loading(said.current.t("app.find.running"));
            return () => toast.dismiss(sign);
          });
        } catch (error) {
          refused("find")(error);
          return;
        }
        if (moves.current === from) {
          go({ kind: "session", id: sessionId });
        }
      },
    }),
    [store, go, refused],
  );
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      const wanted = event.key.toLowerCase() === "k" && (event.ctrlKey || event.metaKey);
      if (wanted && !event.altKey && !event.shiftKey && document.querySelector(".dialog") === null) {
        event.preventDefault();
        setSidebarOpen(true);
        setSearchAsked((count) => count + 1);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  useEffect(() => {
    if (!sidebarOpen) {
      setSearchAsked(0);
    }
  }, [sidebarOpen]);
  const onLoadNewer = useCallback(() => {
    if (currentId !== null) {
      void store.loadNewer(currentId);
    }
  }, [store, currentId]);
  const onLeavePast = useCallback(() => {
    if (currentId !== null) {
      store.leavePast(currentId);
    }
  }, [store, currentId]);
  const onLoadOlder = useCallback(() => {
    if (currentId !== null) {
      void store.loadOlder(currentId);
    }
  }, [store, currentId]);
  const onSend = useCallback(
    (text: string, sent: readonly UploadedFile[]) => {
      moves.current += 1;
      return currentId === null ? Promise.resolve() : store.send(currentId, text, sent);
    },
    [store, currentId],
  );
  const summaryGrant = summary?.grantId;
  const summaryCwd = summary?.cwd;
  const summaryMachine = summary?.machineName;
  const [pastPlace, setPastPlace] = useState<PastPlace | null>(null);
  const openPast = useCallback(
    (place: PastPlace) => {
      moves.current += 1;
      withPage("later", () => setPastPlace(place));
    },
    [withPage],
  );
  const onPastOpen = useCallback(
    (id: string) => {
      void feedLoaded(store, id).then(() => {
        setPastPlace(null);
        go({ kind: "session", id });
      });
    },
    [store, go],
  );
  const summaryTitle = summary === undefined || summary.title === "" ? untitled : summary.title;
  const onHubCommand = useCallback(
    (name: HubSlashCommand, args: string) => {
      if (currentId === null || summaryGrant === undefined || summaryCwd === undefined) {
        return;
      }
      if (name === "clear") {
        store
          .create({ grantId: summaryGrant, cwd: summaryCwd, ...(args === "" ? {} : { title: args }) })
          .then((created) => go({ kind: "session", id: created.id }), refused("create"));
        return;
      }
      const machine = summaryMachine ?? "";
      if (name === "resume") {
        openPast({ grantId: summaryGrant, folder: summaryCwd, machine, query: args });
      } else if (commands !== undefined) {
        withPage("later", () => LATER_PAGES.ready()?.updateClaude(said, commands, currentId, machine));
      }
    },
    [currentId, summaryGrant, summaryCwd, summaryMachine, store, go, refused, commands, openPast, withPage],
  );
  const giveBack = useCallback(
    (sessionId: string) =>
      ({ opIds, text: said }: TakenBack): void => {
        const text = said ?? textOfOps(store.getSnapshot().feeds.get(sessionId)?.items ?? NO_ITEMS, opIds);
        if (drafts !== undefined && text !== "") {
          restoreDraft(drafts, sessionId, text);
        }
      },
    [store, drafts],
  );
  const copying = useRef(new Set<string>());
  const onFork = useCallback(
    async (at?: ForkFrom): Promise<void> => {
      if (currentId === null || copying.current.has(currentId)) {
        return;
      }
      copying.current.add(currentId);
      const from = moves.current;
      const written = drafts?.read(currentId);
      const title = i18n.t("app.fork.title", { title: summaryTitle });
      const copy = async (): Promise<string> => {
        const { session, text } = await store.fork(currentId, { title, ...at });
        if (drafts !== undefined && text !== null && text !== "") {
          restoreDraft(drafts, session.id, text);
        }
        await feedLoaded(store, session.id);
        return session.id;
      };
      try {
        const id = await withSign(copy(), () => {
          const sign = toast.loading(i18n.t("app.fork.running"));
          return () => toast.dismiss(sign);
        });
        const open = (): void => go({ kind: "session", id });
        const wentOn =
          moves.current !== from ||
          drafts?.read(currentId) !== written ||
          document.querySelector(AT_WORK) !== null;
        if (!wentOn) {
          open();
        } else {
          const { t } = said.current;
          toast.success(t("app.fork.ready", { title }), {
            action: { label: t("app.expired.open"), onClick: open },
          });
        }
      } catch (error) {
        refused("fork")(error);
      } finally {
        copying.current.delete(currentId);
      }
    },
    [store, currentId, summaryTitle, drafts, go, refused, i18n],
  );
  const openPanel = useCallback(
    (next: Panel) => {
      moves.current += 1;
      withPage("panels", () => setPanel(next));
    },
    [withPage],
  );
  const onServers = useCallback(() => {
    if (currentId !== null && asks !== undefined) {
      openPanel({ sessionId: currentId, kind: "servers", port: asks.mcp(currentId) });
    }
  }, [asks, currentId, openPanel]);
  const roomy = useRoomy();
  const [docked, setDocked] = useState(() => prefs.changes());
  useEffect(() => prefs.setChanges(docked), [prefs, docked]);
  const [trees] = useState(() => new Map<string, KeptChanges>());
  const worktree = useMemo(
    () => (currentId === null || asks === undefined ? null : asks.worktree(currentId)),
    [asks, currentId],
  );
  const toggleDock = useCallback(() => viewTransition(() => flushSync(() => setDocked((open) => !open))), []);
  const openChanges = useCallback(() => {
    if (currentId !== null && worktree !== null) {
      openPanel({ sessionId: currentId, kind: "changes", port: worktree });
    }
  }, [worktree, currentId, openPanel]);
  const download = useCallback(
    async (sessionId: string, path: string, beside?: string): Promise<void> => {
      const name = path.slice(path.lastIndexOf("/") + 1);
      if (asks === undefined) {
        return;
      }
      try {
        saveFile(
          await withSign(asks.offer(sessionId, path, beside), () => {
            const sign = toast.loading(said.current.t("app.download.running", { name }));
            return () => toast.dismiss(sign);
          }),
        );
      } catch (error) {
        fail(said.current.t("app.did.download", { name }), error);
      }
    },
    [asks, fail],
  );
  const fileActions = useMemo<FileActions | undefined>(
    () =>
      currentId === null || asks === undefined
        ? undefined
        : {
            view: (file) =>
              openPanel({
                sessionId: currentId,
                kind: "file",
                file,
                port: {
                  look: (path, beside) => asks.look(currentId, path, beside),
                  download: (path) => download(currentId, path),
                },
              }),
            download: ({ path, beside }) => void download(currentId, path, beside),
          },
    [asks, currentId, download, openPanel],
  );
  const onRewind = useCallback(
    (messageId: string, said: string) => {
      if (currentId !== null && asks !== undefined) {
        const port = asks.rewind(currentId, messageId);
        openPanel({ sessionId: currentId, kind: "rewind", port, messageId, said });
      }
    },
    [asks, currentId, openPanel],
  );
  const closePanel = useCallback(() => setPanel((current) => (current === panel ? null : current)), [panel]);
  const onInterrupt = useCallback(() => {
    if (currentId !== null) {
      store.interrupt(currentId).then((result) => {
        giveBack(currentId)(result);
        if (result.failed !== undefined) {
          toastProblem(said.current.t("app.did.interrupt"), reasonText(said.current, result.failed));
        }
      }, refused("interrupt"));
    }
  }, [store, currentId, giveBack, refused]);
  const onStop = useCallback(() => {
    if (currentId !== null) {
      store.stop(currentId).then(giveBack(currentId), refused("stop"));
    }
  }, [store, currentId, giveBack, refused]);
  const onTakeBack = useCallback(
    (messageId?: string, drop = false): Promise<void> =>
      currentId === null
        ? Promise.resolve()
        : store
            .takeBack(currentId, messageId)
            .then(drop ? () => undefined : giveBack(currentId), refused("takeBack")),
    [store, currentId, giveBack, refused],
  );
  const onSendNow = useCallback(
    (messageId: string): Promise<void> =>
      currentId === null
        ? Promise.resolve()
        : store.sendNow(currentId, messageId).catch((error: unknown) => {
            refused("sendNow")(error);
            throw error;
          }),
    [store, currentId, refused],
  );
  const onUntold = useCallback(
    (sessionId: string, error: unknown) =>
      tellReturned(
        said.current,
        sessionId,
        error,
        store.getSnapshot().sessions.get(sessionId)?.readOnly === true,
      ),
    [store],
  );
  const onStopTask = useCallback(
    (taskId: string): Promise<void> =>
      currentId === null
        ? Promise.resolve()
        : store.stopTask(currentId, taskId).catch((error: unknown) => {
            refused("stopTask")(error);
            throw error;
          }),
    [store, currentId, refused],
  );
  const onBackground = useCallback(
    (toolUseId: string): Promise<void> =>
      currentId === null
        ? Promise.resolve()
        : store.toBackground(currentId, toolUseId).catch((error: unknown) => {
            refused("toBackground")(error);
            throw error;
          }),
    [store, currentId, refused],
  );
  const onAnswer = useCallback(
    (requestId: string, allow: boolean, detail?: AnswerDetail): Promise<void> =>
      currentId === null
        ? Promise.resolve()
        : store.answer(currentId, requestId, allow, detail).catch((error: unknown) => {
            refused("answer")(error);
            throw error;
          }),
    [store, currentId, refused],
  );
  const onOptions = useCallback(
    ({ fileMode, ...options }: ChatOptions) => {
      if (currentId === null) {
        return;
      }
      if (fileMode !== undefined) {
        store.setFileMode(currentId, fileMode).catch(refused("options"));
        return;
      }
      store.setOptions(currentId, options).then((later) => {
        if (later !== undefined) {
          const { t } = said.current;
          toast.info(t("app.options.later"), {
            id: "options:later",
            description: t("app.options.later.when"),
          });
        }
      }, refused("options"));
    },
    [store, currentId, refused],
  );
  const onRename = useCallback(
    (title: string) => {
      if (currentId !== null) {
        store.rename(currentId, title).catch(refused("rename"));
      }
    },
    [store, currentId, refused],
  );
  const onRemoved = useCallback(
    (ids: readonly string[]) => {
      for (const id of ids) {
        drafts?.write(id, "");
        files?.forget(id);
      }
      if (shownId.current !== null && ids.includes(shownId.current)) {
        go({ kind: "none" }, { keep: "replace" });
      }
    },
    [go, drafts, files],
  );
  const [question, setQuestion] = useState<SessionQuestion | null>(null);
  const [asksBeside, setAsksBeside] = useState(currentId);
  if (asksBeside !== currentId) {
    setAsksBeside(currentId);
    setQuestion(null);
  }
  const act = useCallback(
    (run: (acts: ReturnType<typeof sessionActs>) => void) =>
      withPage("later", () => {
        const needs = { store, said, refused, onRemoved, inSpace, archiveShown, openPast };
        const acts = LATER_PAGES.ready()?.sessionActs(needs, setQuestion);
        if (acts !== undefined) {
          run(acts);
        }
      }),
    [withPage, store, refused, onRemoved, openPast],
  );
  const later = laterPages.page;
  const acts = useMemo(
    () =>
      later?.sessionActs({ store, said, refused, onRemoved, inSpace, archiveShown, openPast }, setQuestion) ??
      null,
    [later, store, refused, onRemoved, openPast],
  );
  const onArchive = useCallback(
    (archived: boolean) => {
      if (currentId !== null) {
        act(({ actions }) => actions.archive([currentId], archived));
      }
    },
    [act, currentId],
  );
  const joined = hub.status === "live";
  useEffect(() => {
    if (currentId === null || !joined) {
      return;
    }
    const look = (): void => store.lookOutside(currentId);
    look();
    window.addEventListener("focus", look);
    return () => window.removeEventListener("focus", look);
  }, [store, currentId, joined]);
  const takeOutside = useCallback(async (): Promise<void> => {
    const panels = latest.current.panels.page;
    if (currentId === null || panels === null) {
      return;
    }
    try {
      const taken = await withSign(store.takeOutside(currentId), () => {
        const sign = toast.loading(said.current.t("chat.outside.running"));
        return () => toast.dismiss(sign);
      });
      panels.tellTaken(said.current, taken);
    } catch (error) {
      refused("outside")(error);
    }
  }, [store, currentId, refused]);
  const onOutside = useCallback(() => withPage("panels", () => void takeOutside()), [withPage, takeOutside]);
  const onUnread = useCallback(() => {
    if (currentId !== null) {
      store.markUnread(currentId).catch(refused("unread"));
    }
  }, [store, currentId, refused]);
  const onAccount = useCallback(
    (accountMode: string) => {
      if (currentId !== null) {
        store.chooseAccount(currentId, accountMode).catch(refused("account"));
      }
    },
    [store, currentId, refused],
  );
  const onDelete = useCallback(() => {
    if (currentId !== null) {
      act(({ actions }) => actions.remove(currentId));
    }
  }, [act, currentId]);
  const { archivedLoaded } = hub;
  const archiveFresh = useRef(false);
  const chooseView = useCallback(
    (next: ListView) => {
      const choose = (): void => {
        prefs.setView(next);
        setListView(next);
      };
      if (next.show === "active" || archivedLoaded) {
        choose();
      } else {
        store.loadArchived().then(() => {
          archiveFresh.current = true;
          choose();
        }, refused("archived"));
      }
    },
    [store, prefs, archivedLoaded, refused],
  );
  useEffect(() => {
    if (!needsArchive || !live) {
      return;
    }
    if (archiveFresh.current) {
      archiveFresh.current = false;
      return;
    }
    store.loadArchived().catch((error: unknown) => {
      if (!isAway(error)) {
        refused("archived")(error);
        if (!store.getSnapshot().archivedLoaded) {
          setListView((current) => ({ ...current, show: "active" }));
        }
      }
    });
  }, [store, needsArchive, live, refused]);
  const chooseOrder = useCallback(
    (next: ListOrder) => {
      prefs.setOrder(next);
      setListOrder(next);
    },
    [prefs],
  );
  const answerFromList = useCallback(
    (sessionId: string, { requestId, question: asked }: QuickQuestion, choice: string) =>
      void store
        .answer(sessionId, requestId, true, { answers: { [asked]: choice } })
        .catch(refused("answer")),
    [store, refused],
  );
  const toggleSidebar = useCallback(
    () => viewTransition(() => flushSync(() => setSidebarOpen((open) => !open))),
    [],
  );

  const leave = useRef<() => boolean>(() => false);
  leave.current = () => {
    if (covered) {
      toggleSidebar();
    } else if (currentId !== null) {
      go({ kind: "none" });
    }
    return covered || currentId !== null;
  };
  useEffect(() => later?.watchChatEscape(() => leave.current()), [later]);

  const selectSession = useCallback((id: string) => go({ kind: "session", id }), [go]);
  const startNew = useCallback(() => go({ kind: "new" }), [go]);
  const prefetchSession = useCallback((id: string) => store.open(id), [store]);
  const startIn = useCallback(
    (group: SidebarGroup) => {
      if (group.grantId !== null) {
        store
          .create({ grantId: group.grantId, cwd: group.cwd })
          .then((created) => go({ kind: "session", id: created.id }), refused("create"));
      }
    },
    [store, go, refused],
  );
  const openAccounts = useCallback(() => go({ kind: "accounts" }), [go]);
  const openMachinesFrom = useCallback(
    (from: string | null) => {
      if (spaces === undefined || spaceId === null) {
        go({ kind: "machines" }, { from });
        return;
      }
      moves.current += 1;
      const move = moves.current;
      void freshDetail(spaces, spaceId).then(() => {
        if (moves.current === move) {
          go({ kind: "machines" }, { from });
        }
      });
    },
    [go, spaces, spaceId],
  );
  const openMachines = useCallback(() => openMachinesFrom(null), [openMachinesFrom]);
  const openTeam = useCallback(() => go({ kind: "team" }), [go]);
  const openAdminAt = useCallback((path: string) => go({ kind: "admin", path }), [go]);
  const openAdmin = useCallback(() => openAdminAt(""), [openAdminAt]);
  const viewKind = view.kind;
  const switchSpace = useCallback(
    (next: string) => {
      selectSpace(next);
      const personal = spaceState.list?.find((entry) => entry.id === next)?.kind === "personal";
      if (
        viewKind === "session" ||
        viewKind === "new" ||
        viewKind === "admin" ||
        (viewKind === "team" && personal)
      ) {
        go({ kind: "none" });
      }
    },
    [selectSpace, viewKind, go, spaceState.list],
  );
  const reloadSpaces = spaceState.reload;
  const createTeam = useCallback(
    (name: string): Promise<unknown> =>
      spaces === undefined
        ? Promise.resolve()
        : spaces.port.createTeam(name).then((created) => {
            reloadSpaces();
            selectSpace(created.id);
            go({ kind: "team" });
          }),
    [spaces, reloadSpaces, selectSpace, go],
  );
  const toPersonal = useCallback(() => {
    const own = spaceState.list?.find((entry) => entry.kind === "personal");
    reloadSpaces();
    if (own !== undefined) {
      selectSpace(own.id);
    }
    go({ kind: "none" });
  }, [spaceState.list, reloadSpaces, selectSpace, go]);
  const changePassword = useCallback(() => {
    loadSignIn(base).then(
      (page) => setPasswordDialog(() => page.PasswordDialog),
      () => refused("password")(PAGE_AWAY),
    );
  }, [base, refused]);
  const addMachine = useCallback(() => {
    if (spaces === undefined || !personalSpace) {
      openMachines();
    } else {
      withPage("spaces", () => setAdding("machine"));
    }
  }, [spaces, personalSpace, openMachines, withPage]);
  const addAccount = useCallback(() => withPage("accounts", () => setAdding("account")), [withPage]);
  const onFix = useCallback(
    (fix: Fix) => {
      switch (fix) {
        case "accounts":
          go({ kind: "accounts" }, { from: currentId });
          return;
        case "addAccount":
          addAccount();
          return;
        case "machines":
          openMachinesFrom(currentId);
          return;
        case "newSession":
          startNew();
          return;
        case "updateClaude":
          onHubCommand("update-claude", "");
          return;
      }
    },
    [go, openMachinesFrom, addAccount, startNew, onHubCommand, currentId],
  );
  const openSettings = useCallback(() => withPage("later", () => setTuning(true)), [withPage]);
  const signOut = useCallback(() => {
    if (signed !== undefined) {
      signed.api.logout().then(signed.onSignedOut, refused("signOut"));
    }
  }, [signed, refused]);

  const olderSeq = past === null ? feed?.olderSeq : past.olderSeq;
  const olderLoads = past === null ? feed?.loadingOlder === true : past.loading.older;
  const older: OlderState = olderLoads ? "loading" : olderSeq != null ? "more" : "none";
  const state = feed?.state ?? summary?.state ?? null;
  const grantId = summary?.grantId ?? null;
  const mode = state?.accountMode ?? "auto";
  const active = state?.activeAccountId ?? null;
  const account = useMemo(
    () => (grantId === null ? null : chatAccount({ grantId, mode, active }, hub.accounts, names, clock)),
    [grantId, mode, active, hub.accounts, names, clock],
  );
  const limits = useMemo(
    () => usageLine(i18n, hub.accounts, active, clock),
    [i18n, hub.accounts, active, clock],
  );
  const feedState = feed?.state;
  const models = currentId === null ? undefined : hub.catalogs.get(currentId);
  const named = models !== undefined || grantId === null ? undefined : modelNames(hub, grantId);
  const chatGrant = grants?.find((grant) => grant.id === grantId);
  const member = spaceList?.find((entry) => entry.id === summarySpace)?.role === "member";
  const session = useMemo(
    () =>
      summary === undefined
        ? null
        : chatSession(
            summary,
            feedState,
            pending,
            thinking,
            untitled,
            account,
            models,
            named,
            chatGrant,
            member,
            limits,
          ),
    [summary, feedState, pending, thinking, untitled, account, models, named, chatGrant, member, limits],
  );
  const outsideSeen = (feedState ?? summary?.state)?.outside;
  const catalogKey = `${mode}|${active ?? ""}|${state?.modelsAt ?? ""}|${state?.appliedModel ?? ""}`;
  useEffect(() => {
    if (currentId !== null && live) {
      store.loadModels(currentId, catalogKey).catch(() => undefined);
    }
  }, [store, currentId, catalogKey, live]);
  const unknownActive = active !== null && hub.accounts !== null && !names.has(active);
  useEffect(() => {
    if (unknownActive && live) {
      store.loadAccounts().catch(unread("accounts"));
    }
  }, [store, unknownActive, live, unread]);

  const meId = signed?.me.id ?? "";
  const pageOpen =
    showAccounts ||
    view.kind === "machines" ||
    view.kind === "team" ||
    view.kind === "admin" ||
    view.kind === "new" ||
    starting;
  const AdminPage = adminPage.page?.AdminPage;
  const MachinesPage = spacesPage.page?.MachinesPage;
  const TeamPage = spacesPage.page?.TeamPage;
  const AddMachineDialog = spacesPage.page?.AddMachineDialog;
  const NewSession = laterPages.page?.NewSession;
  const SettingsDialog = laterPages.page?.SettingsDialog;
  const AccountsPage = accountsPage.page?.AccountsPage;
  const AddAccountDialog = accountsPage.page?.AddAccountDialog;
  const PreviewLinks = chatPanels.page?.PreviewLinks;
  const links = useMemo(
    () =>
      PreviewLinks === undefined || asks === undefined || currentId === null ? null : (
        <PreviewLinks key={currentId} i18n={i18n} sessionId={currentId} ask={asks.preview} />
      ),
    [PreviewLinks, asks, currentId, i18n],
  );
  const late = ({ failed, retry }: Late<unknown>): ReactNode => (
    <LatePlace i18n={i18n} failed={failed} onRetry={retry} onToggleSidebar={toggleSidebar} />
  );
  const back =
    cameFrom === null ? null : (
      <Tip label={i18n.t("app.back")}>
        <button
          type="button"
          className="btn btn-ghost topbar-back"
          aria-label={i18n.t("app.back")}
          onClick={() => go({ kind: "session", id: cameFrom })}
        >
          <ArrowLeft className="icon-sm" />
          <span>{i18n.t("app.back")}</span>
        </button>
      </Tip>
    );
  let main: ReactNode;
  let dock: ReactNode = null;
  if (view.kind === "admin" && admin !== undefined && isAdmin) {
    main =
      AdminPage === undefined ? (
        late(adminPage)
      ) : (
        <AdminPage
          i18n={i18n}
          api={admin}
          meId={meId}
          path={view.path}
          onPath={openAdminAt}
          onToggleSidebar={toggleSidebar}
        />
      );
  } else if (invited && spaces !== undefined && space !== null && view.kind !== "accounts") {
    main = (
      <InviteCard
        key={space.id}
        i18n={i18n}
        port={spaces.port}
        space={space}
        onAnswered={(accepted) => {
          if (accepted) {
            reloadSpaces();
          } else {
            toPersonal();
          }
        }}
        onFailed={fail}
      />
    );
  } else if (view.kind === "machines" && spaces !== undefined) {
    main =
      MachinesPage === undefined ? (
        late(spacesPage)
      ) : (
        <MachinesPage
          i18n={i18n}
          port={spaces.port}
          detail={detail}
          meId={meId}
          onChanged={refreshDetail}
          onFailed={fail}
          onToggleSidebar={toggleSidebar}
          stale={stale}
          back={back}
        />
      );
  } else if (view.kind === "team" && spaces !== undefined && (spaceList === null || space?.kind === "team")) {
    main =
      TeamPage === undefined ? (
        late(spacesPage)
      ) : (
        <TeamPage
          i18n={i18n}
          port={spaces.port}
          detail={detail}
          meId={meId}
          onChanged={() => {
            refreshDetail();
            reloadSpaces();
          }}
          onFailed={fail}
          onLeft={toPersonal}
          onToggleSidebar={toggleSidebar}
        />
      );
  } else if (teamStart) {
    main =
      detail === null ? null : (
        <TeamStart
          i18n={i18n}
          canManage={detail.canManage}
          owners={detail.members
            .filter((member) => member.status === "active" && member.role !== "member")
            .map((member) => member.displayName)
            .join(", ")}
          onMachines={openMachines}
          onToggleSidebar={toggleSidebar}
        />
      );
  } else if (starting) {
    main = (
      <FirstSteps
        i18n={i18n}
        machine={stepMachine(mine)}
        account={stepAccount(accountList)}
        onAddMachine={addMachine}
        onAddAccount={addAccount}
        onMachines={openMachines}
        onAccounts={openAccounts}
        onStart={startNew}
        onToggleSidebar={toggleSidebar}
      />
    );
  } else if (view.kind === "new") {
    main =
      NewSession === undefined ? (
        late(laterPages)
      ) : (
        <NewSession
          key={spaceId ?? ""}
          i18n={i18n}
          store={store}
          grants={mine}
          away={away}
          onCreated={(id) => go({ kind: "session", id })}
          onCancel={() => go({ kind: "none" })}
          onToggleSidebar={toggleSidebar}
          accounts={hub.accounts}
          now={clock}
          onPast={openPast}
          {...(spaces === undefined ? {} : { onMachines: openMachines })}
        />
      );
  } else if (session !== null) {
    const dockable = roomy && worktree !== null && session.readOnly !== true;
    if (dockable && docked) {
      const place = `${grantId}\u0000${session.cwd}`;
      dock = (
        <aside
          className="changes-side"
          aria-label={i18n.t("chat.session.changes")}
          aria-busy={chatPanels.page === null || undefined}
        >
          {chatPanels.page === null ? null : (
            <chatPanels.page.ChangesDock
              key={place}
              i18n={i18n}
              port={worktree}
              sessionId={session.id}
              place={place}
              kept={trees}
              items={feed?.loaded === true ? feed.items : null}
              asking={status === "waiting_answer"}
              onClose={toggleDock}
            />
          )}
        </aside>
      );
    }
    main = (
      <ChatView
        i18n={i18n}
        session={session}
        items={items}
        {...(feed === undefined ? {} : { drafts: feed.drafts })}
        {...(outgoing === undefined ? {} : { outgoing })}
        offline={hub.status !== "live"}
        away={away}
        loaded={feed?.loaded ?? false}
        older={older}
        onLoadOlder={onLoadOlder}
        newer={past === null ? "none" : past.loading.newer ? "loading" : "more"}
        place={feed?.place ?? 0}
        onLoadNewer={onLoadNewer}
        onLeavePast={onLeavePast}
        {...(feed?.target == null ? {} : { target: feed.target })}
        onSend={onSend}
        {...(drafts === undefined ? {} : { composerDrafts: drafts })}
        {...(files === undefined ? {} : { files })}
        fileDefault={settings.fileMode}
        maxText={SEND_TEXT_LIMIT}
        onInterrupt={onInterrupt}
        onStopTask={onStopTask}
        onBackground={onBackground}
        onStop={onStop}
        onTakeBack={onTakeBack}
        onUntold={onUntold}
        onAnswer={onAnswer}
        onToggleSidebar={toggleSidebar}
        onOptions={onOptions}
        onRename={onRename}
        onArchive={onArchive}
        onUnread={onUnread}
        onOutside={onOutside}
        outside={
          outsideSeen === undefined || chatPanels.page === null ? null : (
            <chatPanels.page.OutsideCard
              key={`outside ${currentId}`}
              i18n={i18n}
              seen={outsideSeen}
              onTake={takeOutside}
            />
          )
        }
        links={links}
        onFork={onFork}
        onSendNow={onSendNow}
        {...(asks === undefined ? {} : { mentions: asks, outputs: asks, onServers, onRewind })}
        {...(worktree === null ? {} : { onChanges: dockable ? toggleDock : openChanges })}
        {...(dockable ? { changesOpen: docked } : {})}
        {...(fileActions === undefined ? {} : { fileActions })}
        onFollow={onFollow}
        onDelete={onDelete}
        onAccount={onAccount}
        chatWidth={settings.chatWidth}
        sendKey={settings.sendKey}
        ideas={settings.ideas === "on"}
        {...(chatPanels.page === null
          ? {}
          : {
              contextPanel: chatPanels.page.ContextPanel,
              outputView: chatPanels.page.TaskOutputView,
              fileMenu: chatPanels.page.FileMenu,
              pictureView: chatPanels.page.PictureView,
            })}
        accountsLoaded={hub.accounts !== null}
        onSettings={openSettings}
        onFix={onFix}
        {...(commands === undefined ? {} : { slashCommands: commands })}
        onHubCommand={onHubCommand}
      />
    );
  } else if (view.kind === "accounts") {
    main =
      AccountsPage === undefined ? (
        late(accountsPage)
      ) : (
        <AccountsPage
          i18n={i18n}
          list={hub.accounts}
          grants={namedGrants}
          {...(personalGrants === undefined ? {} : { preselected: personalGrants })}
          now={clock}
          port={store}
          onFailed={fail}
          onToggleSidebar={toggleSidebar}
          onAddMachine={addMachine}
          back={back}
        />
      );
  } else if (view.kind === "session" && feed?.denied === true) {
    main = (
      <Notice
        icon={<SearchX className="icon" />}
        title={i18n.t("app.gone.title")}
        body={i18n.t("app.gone.body")}
        action={
          <button type="button" className="btn btn-primary" onClick={startNew}>
            <SquarePen className="icon-sm" />
            {i18n.t("sidebar.new")}
          </button>
        }
      />
    );
  } else if (view.kind !== "session" && hub.sidebarLoaded && spacesKnown && anySession) {
    main = (
      <Notice
        icon={<MessageSquare className="icon" />}
        title={i18n.t("app.pick.title")}
        body={i18n.t("app.pick.body")}
        action={
          <button type="button" className="btn btn-outline" onClick={() => go({ kind: "new" })}>
            <SquarePen className="icon-sm" />
            {i18n.t("sidebar.new")}
          </button>
        }
      />
    );
  } else {
    main = null;
  }

  const chatting = view.kind === "session" && session !== null;
  const onItsWay = awaiting && view.kind === "session" && !listReady && feed?.denied !== true;
  const alone = session === null && !pageOpen && !onItsWay && !undecided;
  const sidebar =
    sidebarOpen || alone ? (
      <Sidebar
        i18n={i18n}
        sessions={listReady ? rows : NO_ROWS}
        loaded={listReady}
        pending={spaces !== undefined && spaceList === null}
        onPrefetch={prefetchSession}
        currentId={currentId}
        attendedId={attendedId}
        live={hub.status === "live"}
        now={clock}
        scope={spaceId}
        view={listView}
        onView={chooseView}
        order={listOrder}
        onOrder={chooseOrder}
        folds={folds}
        onFold={onFold}
        tools={sideTools.page?.sideTools ?? null}
        onAnswer={answerFromList}
        finder={finder}
        searchAsked={searchAsked}
        onSelect={selectSession}
        onNew={startNew}
        onNewIn={startIn}
        {...(acts === null ? {} : { actions: acts.actions })}
        onReadAll={readAll}
        accountsOpen={showAccounts}
        onAccounts={openAccounts}
        {...(spaceHeader === null ? {} : { space: spaceHeader })}
        {...(spaces === undefined || invited
          ? {}
          : { onMachines: openMachines, machinesOpen: view.kind === "machines" })}
        {...(space?.kind === "team" && !invited ? { onTeam: openTeam, teamOpen: view.kind === "team" } : {})}
        {...(admin === undefined || !isAdmin ? {} : { onAdmin: openAdmin, adminOpen: view.kind === "admin" })}
        accountAlerts={accountAlerts}
        {...(signed === undefined
          ? {}
          : {
              me: signed.me.displayName,
              onSettings: openSettings,
              onPassword: changePassword,
              onSignOut: signOut,
            })}
      />
    ) : null;
  return (
    <>
      <Workspace
        banner={away ? <AwayLine i18n={i18n} connection={connection} /> : null}
        {...(alone || sidebar === null
          ? {}
          : { closeLabel: i18n.t("app.side.close"), onCloseSidebar: toggleSidebar })}
        sidebar={
          sidebar !== null && spaces !== undefined ? (
            <div className="side-shell">
              {spaceList === null ? (
                <nav className="sp-rail" aria-label={i18n.t("spaces.rail.label")} />
              ) : (
                <SpaceRail
                  i18n={i18n}
                  spaces={spaceList}
                  currentId={spaceId}
                  calls={callingSpaces}
                  onSelect={switchSpace}
                  onCreate={createTeam}
                />
              )}
              {sidebar}
            </div>
          ) : (
            sidebar
          )
        }
        aside={dock}
      >
        {main}
      </Workspace>
      {adding === "machine" && spaces !== undefined && detail !== null && AddMachineDialog !== undefined ? (
        <AddMachineDialog
          i18n={i18n}
          port={spaces.port}
          detail={detail}
          meId={meId}
          onChanged={refreshDetail}
          onClose={() => setAdding(null)}
        />
      ) : null}
      {adding === "account" && namedGrants !== null && AddAccountDialog !== undefined ? (
        <AddAccountDialog
          i18n={i18n}
          grants={namedGrants}
          port={store}
          onClose={() => setAdding(null)}
          accounts={accountList ?? NO_ACCOUNTS}
          measures={hub.accounts?.probeEveryMs != null}
          onAddMachine={() => {
            setAdding(null);
            addMachine();
          }}
          {...(personalGrants === undefined ? {} : { preselected: personalGrants })}
        />
      ) : null}
      {PasswordDialog === null || signed === undefined ? null : (
        <PasswordDialog i18n={i18n} api={signed.api} onClose={() => setPasswordDialog(null)} />
      )}
      {panel === null || panel.sessionId !== currentId || chatPanels.page === null ? null : panel.kind ===
        "servers" ? (
        <chatPanels.page.McpDialog i18n={i18n} port={panel.port} onClose={closePanel} />
      ) : panel.kind === "changes" ? (
        <chatPanels.page.ChangesPanel i18n={i18n} port={panel.port} onClose={closePanel} />
      ) : panel.kind === "file" ? (
        <chatPanels.page.FileView i18n={i18n} port={panel.port} file={panel.file} onClose={closePanel} />
      ) : (
        <chatPanels.page.RewindDialog
          key={panel.messageId}
          i18n={i18n}
          port={panel.port}
          said={panel.said}
          onClose={closePanel}
          onDone={closePanel}
          onFork={() => void onFork({ messageId: panel.messageId })}
        />
      )}
      {tuning && SettingsDialog !== undefined ? (
        <SettingsDialog
          i18n={i18n}
          settings={settings}
          onChange={changeSettings}
          onClose={() => setTuning(false)}
        />
      ) : null}
      {pastPlace === null || later === null ? null : (
        <later.PastDialog
          i18n={i18n}
          port={store}
          place={pastPlace}
          now={clock}
          onOpen={onPastOpen}
          onClose={() => setPastPlace(null)}
        />
      )}
      {question === null || later === null || acts === null ? null : (
        <later.SessionAsk i18n={i18n} acts={acts} question={question} onClose={() => setQuestion(null)} />
      )}
      <Toaster
        closeLabel={i18n.t("app.close")}
        position={chatting && !(sidebar !== null && isNarrow()) ? "top-right" : "bottom-right"}
        {...(away ? { className: "toaster-lower" } : {})}
      />
    </>
  );
}
