import { type Account, DEFAULT_SETTINGS, type FoundMessage, type GrantSummary } from "@apex-hub/protocol";
import { accountRows, summarize } from "@apex-hub/web-accounts";
import type { AdminApi } from "@apex-hub/web-admin";
import type { ChatPlaces, DraftPort, FilePort, KeptChanges } from "@apex-hub/web-chat";
import {
  type I18n,
  isNarrow,
  isSmall,
  problemText,
  type TellFailure,
  Tip,
  Toaster,
  toast,
  toastProblem,
  useNarrow,
  useSmall,
  useWiderThan,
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
import { SpaceRail } from "@apex-hub/web-spaces";
import type { HubStore } from "@apex-hub/web-store";
import { ArrowLeft, MessageSquare, SquarePen } from "lucide-react";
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
import {
  ChatPane,
  type ChatShell,
  type LatePageName,
  type Move,
  Notice,
  type Panel,
  useNow,
} from "./chat-pane";
import type { ClaudeAsks } from "./claude-asks";
import type { CommandsSource } from "./commands";
import { type Connection, isAway } from "./connection";
import {
  type About,
  activateGroup,
  activeGroup,
  activeView,
  closeTabs,
  currentOf,
  type Desk,
  EMPTY_DESK,
  keepTab,
  layOut,
  openIn,
  roomForDock,
  type Shown,
  sameView,
  type Tab,
  tabsOf,
  tabWith,
  type View,
  viewFromHash,
} from "./desk";
import { DeskView } from "./desk-view";
import { feedLoaded } from "./feed-loaded";
import {
  ACCOUNTS_PAGE,
  ADMIN_PAGE,
  CHAT_PANELS,
  DESK_TOOLS,
  LATER_PAGES,
  type Late,
  LatePlace,
  loadSignIn,
  SIDE_TOOLS,
  SPACES_PAGE,
  TERMINAL_PAGE,
  useLate,
} from "./late";
import type { Appearance } from "./look";
import type { PastPlace } from "./past-dialog";
import { type LayoutPrefs, memoryPrefs } from "./prefs";
import { tabTitle, useInFront, useReading, useTabTitle } from "./reading";
import type { SessionQuestion, sessionActs } from "./session-acts";
import { type SettingsSource, useSettings } from "./settings";
import { freshDetail, type SpacesSource, useSpaceDetail, useSpaces } from "./spaces";
import type { TerminalNeeds, TerminalTab } from "./terminal-page";
import type { AskTerminals } from "./terminal-port";
import { deskOf, focusComposer, useDesks, useRoom, withDesk, writeHash } from "./use-desk";
import { accountNames, keepIds, sideRows } from "./view-model";
import { useLanguage } from "./words";
import { Workspace } from "./workspace";

const LIST_WAIT_MS = 2000;

const NO_ACCOUNTS: readonly Account[] = [];
const NO_GRANTS: readonly GrantSummary[] = [];
const NO_ROWS: readonly SidebarSession[] = [];
const NO_TERMINALS: ReadonlyMap<string, TerminalTab> = new Map();
const SIDE_REM = 21.5;
const TWICE_MS = 500;

type PasswordForm = typeof import("./sign-in")["PasswordDialog"];

const PAGE_AWAY = { detail: { problem: "hub_away" } };
const FOUND_WAIT_MS = 20_000;

export interface Signed {
  readonly me: Me;
  readonly api: AuthApi;
  readonly onSignedOut: () => void;
}

export function LiveApp({
  i18n: base,
  store,
  signed,
  prefs: givenPrefs,
  drafts,
  files,
  spaces,
  settings: settingsFrom,
  appearance,
  admin,
  commands,
  asks,
  terminals: askTerminals,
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
  readonly admin?: (page: typeof import("@apex-hub/web-admin/page")) => AdminApi;
  readonly commands?: CommandsSource;
  readonly asks?: ClaudeAsks;
  readonly terminals?: AskTerminals;
}) {
  const [prefs] = useState(() => givenPrefs ?? memoryPrefs());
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
  const spaceState = useSpaces(
    spaces,
    prefs,
    live,
    useMemo(() => unread("spaces"), [unread]),
  );
  const space = spaceState.current;
  const spaceId = space?.id ?? null;
  const spaceList = spaceState.list;
  const activeSpaces = spaceState.active;
  const selectSpace = spaceState.select;
  const narrow = useNarrow();
  const small = useSmall();
  const sessionsNow = hub.sessions;
  const [terminalTabs, setTerminalTabs] = useState(NO_TERMINALS);
  const about = useCallback(
    (shown: Shown): About | undefined => {
      if (shown.kind === "session") {
        const title = sessionsNow.get(shown.id)?.title;
        return title === undefined ? undefined : { title };
      }
      return shown.kind === "terminal" ? terminalTabs.get(shown.id) : undefined;
    },
    [sessionsNow, terminalTabs],
  );
  const {
    desk,
    latest: desksNow,
    change,
    set: setDesk,
  } = useDesks({
    prefs,
    spaceId,
    spaces: useMemo(() => new Set(spaceList?.map(({ id }) => id)), [spaceList]),
    about,
    saves: !small,
  });
  const view = activeView(desk);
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
  const lastChat = useRef<string | null>(null);
  if (view.kind === "session") {
    lastChat.current = view.id;
  }
  const covered = narrow && sidebarOpen;
  const deskBox = useRef<HTMLDivElement>(null);
  const room = useRoom(deskBox, desk);
  const layout = useMemo(
    () => layOut(desk, { apart: room.fits && !small, bars: !small }),
    [desk, room.fits, small],
  );
  const shownViews = layout.panes.flatMap(({ group }) => currentOf(group)?.view ?? []);
  const shownKey = shownViews.flatMap((shown) => (shown.kind === "session" ? [shown.id] : [])).join(" ");
  const shownIds = useMemo(() => (shownKey === "" ? [] : shownKey.split(" ")), [shownKey]);
  const beside =
    view.kind !== "terminal" ? null : (shownIds.find((id) => id === lastChat.current) ?? shownIds[0] ?? null);
  const currentId = view.kind === "session" ? view.id : beside;
  const feed = currentId === null ? undefined : hub.feeds.get(currentId);
  const summary =
    currentId === null ? undefined : (hub.sessions.get(currentId) ?? hub.archived.get(currentId));
  const inFront = useInFront();
  const here = useMemo(() => new Set(inFront && !covered ? shownIds : []), [inFront, covered, shownIds]);
  const shows = (kind: View["kind"]): boolean => shownViews.some((shown) => shown.kind === kind);
  const { calls, settling } = useReading(hub, here);
  const status = feed?.state?.status ?? summary?.state?.status;
  const clock = useNow(30_000);
  const accountList = hub.accounts?.accounts;
  const accountAlerts = useMemo(() => {
    const counts = summarize(accountRows(i18n, accountList ?? [], clock));
    return { hot: counts.hot, failed: counts.failed, expiring: counts.expiring };
  }, [i18n, accountList, clock]);
  const untitled = i18n.t("app.untitled");
  const names = useMemo(() => accountNames(hub.accounts), [hub.accounts]);
  const [grants, setGrants] = useState<readonly GrantSummary[] | null>(null);
  const showAccounts = shows("accounts");

  useEffect(() => store.show(shownIds), [store, shownIds]);
  useEffect(() => writeHash(view), [view]);

  const [isAdmin, setIsAdmin] = useState(signed?.me.admin === true);
  const adminPage = useLate(ADMIN_PAGE, base, isAdmin, live);
  const spacesPage = useLate(SPACES_PAGE, base, spaces !== undefined, live);
  const accountsPage = useLate(ACCOUNTS_PAGE, base, true, live);
  const laterPages = useLate(LATER_PAGES, base, true, live);
  const sideTools = useLate(SIDE_TOOLS, base, true, live);
  const chatPanels = useLate(CHAT_PANELS, base, asks !== undefined && currentId !== null, live);
  const deskTools = useLate(DESK_TOOLS, base, !small, live);
  const terminalPage = useLate(
    TERMINAL_PAGE,
    base,
    tabsOf(desk).some((tab) => tab.view.kind === "terminal"),
    live,
  );
  const pages = {
    accounts: accountsPage,
    later: laterPages,
    spaces: spacesPage,
    panels: chatPanels,
    desk: deskTools,
    terminal: terminalPage,
  };
  const latest = useRef(pages);
  latest.current = pages;
  const withPage = useCallback(
    (name: LatePageName, then: () => void): void => {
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
      const next = viewFromHash(location.hash);
      if (next.kind !== "none") {
        setDesk((desks) => withDesk(desks, desks.at, openIn(deskOf(desks), next)));
      } else if (tabsOf(deskOf(desksNow.current)).length < 2) {
        setDesk((desks) => withDesk(desks, desks.at, EMPTY_DESK));
      } else {
        writeHash(activeView(deskOf(desksNow.current)));
      }
    };
    window.addEventListener("hashchange", follow);
    return () => window.removeEventListener("hashchange", follow);
  }, [setDesk, desksNow]);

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
  const invited = space?.status === "invited";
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
    (shows("machines") || shows("team") || starting || adding === "machine") && !invited,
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
  const readAll = useCallback(() => {
    const ids = rows.filter((row) => !row.archived && tellsDone(row, here)).map(({ id }) => id);
    store.readAll(ids).catch(refused("readAll"));
  }, [store, rows, here, refused]);
  const personalId = spaceState.list?.find((entry) => entry.kind === "personal")?.id;
  const lastCalling = useRef<ReadonlySet<string>>(new Set());
  const callingSpaces = useMemo(() => {
    const homes = calls.map(({ spaceId: id }) => (activeSpaces.has(id) ? id : (personalId ?? id)));
    lastCalling.current = keepIds(lastCalling.current, [...new Set(homes)]);
    return lastCalling.current;
  }, [calls, activeSpaces, personalId]);
  useTabTitle(tabTitle(i18n, calls.length, summary === undefined ? null : summary.title || untitled));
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
      setDesk((desks) => {
        const tab = tabWith(deskOf(desks), { kind: "session", id: currentId });
        const left = tab === undefined ? deskOf(desks) : closeTabs(deskOf(desks), [tab.id]);
        const home = openIn(desks.all[summarySpace] ?? EMPTY_DESK, { kind: "session", id: currentId });
        return { at: summarySpace, all: { ...desks.all, [desks.at]: left, [summarySpace]: home } };
      });
      selectSpace(summarySpace);
    }
  }, [currentId, summarySpace, spaceId, activeSpaces, selectSpace, setDesk]);

  useEffect(() => {
    if (live) {
      store.loadAccounts().catch(unread("accounts"));
    }
  }, [store, live, unread]);

  const askingGrants = useRef<Promise<readonly GrantSummary[]> | null>(null);
  const wantsGrants = shows("new") || showAccounts;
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

  const strays = tabsOf(desk)
    .flatMap(({ view: open }) => (open.kind === "session" ? [open.id] : []))
    .filter((id) => !hub.sessions.has(id) && !hub.archived.has(id) && !shownIds.includes(id))
    .join(" ");
  const looks = hub.sidebarLoaded && live;
  useEffect(() => {
    if (!looks || strays === "") {
      return;
    }
    let current = true;
    for (const id of strays.split(" ")) {
      store.lookup(id).then(
        (exists) => {
          if (current && !exists) {
            const gone = tabWith(deskOf(desksNow.current), { kind: "session", id });
            setDesk((desks) => withDesk(desks, desks.at, closeTabs(deskOf(desks), [gone?.id ?? ""])));
          }
        },
        () => undefined,
      );
    }
    return () => {
      current = false;
    };
  }, [store, looks, strays, desksNow, setDesk]);

  const [cameFrom, setCameFrom] = useState<string | null>(null);
  const moves = useRef(0);
  const homeFor = useRef<(id: string) => string | null>(() => null);
  homeFor.current = (id) => {
    const at = (hub.sessions.get(id) ?? hub.archived.get(id))?.spaceId;
    return at === undefined || spaceId === null || at === spaceId || !activeSpaces.has(at) ? null : at;
  };
  const go = useCallback(
    (next: View, { keep = "push", from = null, kept = false, instead, focus = false, asked }: Move = {}) => {
      const behind = asked !== undefined && asked !== moves.current && !isSmall();
      if (!behind) {
        moves.current += 1;
      }
      if (next.kind === "session") {
        store.open(next.id);
      }
      const home = next.kind === "session" && !behind ? homeFor.current(next.id) : null;
      change(
        (desks) => {
          if (next.kind === "none") {
            const closing = activeGroup(deskOf(desks))?.current ?? "";
            return withDesk(desks, desks.at, closeTabs(deskOf(desks), [closing]));
          }
          const at = home ?? desks.at;
          const before = desks.all[at] ?? EMPTY_DESK;
          const old = instead === undefined ? undefined : tabWith(before, instead)?.id;
          const how = { kept: kept && !isSmall(), behind, ...(old === undefined ? {} : { instead: old }) };
          return withDesk(desks, at, openIn(before, next, how));
        },
        {
          keep,
          also: () => {
            if (home !== null) {
              selectSpace(home);
            }
            if (!behind) {
              setCameFrom(from);
            }
            if (isNarrow()) {
              setSidebarOpen(false);
            }
          },
          after: () => {
            if (focus && !behind && sameView(activeView(deskOf(desksNow.current)), next)) {
              focusComposer();
            }
          },
        },
      );
    },
    [store, change, selectSpace, desksNow],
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
      const asked = moves.current;
      void feedLoaded(store, id).then(() => {
        setPastPlace(null);
        go({ kind: "session", id }, { kept: true, focus: true, asked });
      });
    },
    [store, go],
  );
  const openPanel = useCallback(
    (next: Panel) => {
      moves.current += 1;
      withPage("panels", () => setPanel(next));
    },
    [withPage],
  );
  const roomy = useWiderThan(roomForDock(desk, sidebarOpen ? SIDE_REM : 0));
  const [docked, setDocked] = useState(() => prefs.changes());
  useEffect(() => prefs.setChanges(docked), [prefs, docked]);
  const [trees] = useState(() => new Map<string, KeptChanges>());
  const [places] = useState<ChatPlaces>(() => new Map());
  const worktree = useMemo(
    () => (currentId === null || asks === undefined ? null : asks.beside(currentId)),
    [asks, currentId],
  );
  const woke = useRef(false);
  const toggleDock = useCallback(() => {
    const flip = (open: boolean): boolean => !open || woke.current;
    viewTransition(() => flushSync(() => setDocked(flip)));
  }, []);
  const dockOn = useMemo(() => ({ open: docked, onToggle: toggleDock }), [docked, toggleDock]);
  const dockOff = useMemo(() => ({ open: false, onToggle: toggleDock }), [toggleDock]);
  const closePanel = useCallback(() => setPanel((current) => (current === panel ? null : current)), [panel]);
  const onRemoved = useCallback(
    (ids: readonly string[]) => {
      for (const id of ids) {
        drafts?.write(id, "");
        files?.forget(id);
      }
      const gone = (tab: Tab): boolean => tab.view.kind === "session" && ids.includes(tab.view.id);
      const without = (from: Desk): Desk =>
        closeTabs(
          from,
          tabsOf(from).flatMap((tab) => (gone(tab) ? [tab.id] : [])),
        );
      change(
        ({ at, all }) => ({
          at,
          all: Object.fromEntries(Object.entries(all).map(([space, kept]) => [space, without(kept)])),
        }),
        { keep: "replace" },
      );
    },
    [change, drafts, files],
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
    } else if (view.kind === "session") {
      go({ kind: "none" }, { focus: true });
    }
    return covered || view.kind === "session";
  };
  useEffect(() => later?.watchChatEscape(() => leave.current()), [later]);

  const keep = useCallback(
    (tabId: string) => {
      if (!isSmall()) {
        setDesk((desks) => withDesk(desks, desks.at, keepTab(deskOf(desks), tabId)));
      }
    },
    [setDesk],
  );
  const picked = useRef({ id: "", at: Number.NEGATIVE_INFINITY });
  const pickedTwice = useCallback((id: string): boolean => {
    const { id: before, at } = picked.current;
    picked.current = { id, at: performance.now() };
    return before === id && picked.current.at - at < TWICE_MS;
  }, []);
  const selectSession = useCallback(
    (id: string) => {
      const byKey = document.activeElement?.matches(".srow-a:focus-visible") === true;
      go({ kind: "session", id }, { focus: !byKey });
      if (pickedTwice(id)) {
        keep(tabWith(deskOf(desksNow.current), { kind: "session", id })?.id ?? "");
      }
    },
    [go, pickedTwice, keep, desksNow],
  );
  const onWrite = useCallback(
    (tabId: string) => {
      moves.current += 1;
      keep(tabId);
    },
    [keep],
  );
  const onActive = useCallback(
    (groupId: string, pressed: boolean) => {
      const sleeping = deskOf(desksNow.current).active !== groupId;
      if (pressed) {
        woke.current = sleeping;
      }
      if (sleeping) {
        moves.current += 1;
        setDesk((desks) => withDesk(desks, desks.at, activateGroup(deskOf(desks), groupId)));
      }
    },
    [desksNow, setDesk],
  );
  const preview = asks?.preview;
  const terminalNeeds = useMemo<TerminalNeeds | null>(
    () =>
      askTerminals === undefined
        ? null
        : {
            ask: askTerminals,
            store,
            said,
            desks: desksNow,
            moves,
            box: deskBox,
            change,
            fail,
            preview,
            lastChat,
          },
    [askTerminals, store, desksNow, change, fail, preview],
  );
  const lateTerminal = terminalPage.page;
  const terminals =
    lateTerminal === null || terminalNeeds === null
      ? null
      : { page: lateTerminal, acts: lateTerminal.actsFor(terminalNeeds) };
  const terminalIds = Object.values(desksNow.current.all)
    .flatMap(tabsOf)
    .flatMap(({ view: open }) => (open.kind === "terminal" ? [open.id] : []))
    .join(" ");
  const openTerminal = useMemo(
    () =>
      terminalNeeds === null
        ? undefined
        : (id: string) =>
            withPage("terminal", () => TERMINAL_PAGE.ready()?.actsFor(terminalNeeds).openFor(id)),
    [terminalNeeds, withPage],
  );
  const closing = useCallback(
    (tabs: readonly Tab[]) =>
      terminalNeeds === null ? tabs : (TERMINAL_PAGE.ready()?.actsFor(terminalNeeds).closing(tabs) ?? tabs),
    [terminalNeeds],
  );
  const tools = deskTools.page;
  const deskActs = useMemo(
    () =>
      tools?.createActs({
        box: () => deskBox.current,
        desks: desksNow,
        change,
        set: setDesk,
        moved: (shown) => {
          moves.current += 1;
          if (shown?.kind === "session") {
            store.open(shown.id);
          }
        },
        keep,
        pickedTwice,
        rename: (id, title) => void store.rename(id, title).catch(refused("rename")),
        noRoom: () => toast.info(said.current.t("desk.noRoom"), { id: "desk:room" }),
        closing,
      }) ?? null,
    [tools, store, change, setDesk, desksNow, keep, pickedTwice, refused, closing],
  );
  const carrier = small ? null : (deskActs?.carrier ?? null);
  const toTerminal = useRef<() => void>(() => undefined);
  toTerminal.current = () => {
    if (view.kind === "terminal") {
      focusComposer();
    } else if (currentId !== null) {
      openTerminal?.(currentId);
    }
  };
  useEffect(() => tools?.watchTyping(() => toTerminal.current()), [tools]);
  const startNew = useCallback(() => go({ kind: "new" }), [go]);
  const prefetchSession = useCallback((id: string) => store.open(id), [store]);
  const startIn = useCallback(
    (group: SidebarGroup) => {
      if (group.grantId !== null) {
        const asked = moves.current;
        store
          .create({ grantId: group.grantId, cwd: group.cwd })
          .then(
            (created) => go({ kind: "session", id: created.id }, { kept: true, focus: true, asked }),
            refused("create"),
          );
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
      const personal = spaceState.list?.find((entry) => entry.id === next)?.kind === "personal";
      const stays = viewKind === "accounts" || viewKind === "machines" || (viewKind === "team" && !personal);
      moves.current += 1;
      change(
        (desks) => {
          const left = deskOf(desks);
          const tab = tabsOf(left).find(({ id }) => id === activeGroup(left)?.current);
          const goal = isSmall() ? EMPTY_DESK : (desks.all[next] ?? EMPTY_DESK);
          if (tab === undefined || !(stays || viewKind === "admin")) {
            return { at: next, all: { ...desks.all, [next]: goal } };
          }
          const all = { ...desks.all, [desks.at]: closeTabs(left, [tab.id]) };
          const there = !stays ? (all[next] ?? goal) : next === desks.at ? left : openIn(goal, tab.view);
          return { at: next, all: { ...all, [next]: there } };
        },
        {
          also: () => {
            selectSpace(next);
            setCameFrom(null);
          },
        },
      );
    },
    [selectSpace, viewKind, change, spaceState.list],
  );
  const reloadSpaces = spaceState.reload;
  const createTeam = useCallback(
    (name: string): Promise<unknown> =>
      spaces === undefined
        ? Promise.resolve()
        : spaces.port.createTeam(name).then((created) => {
            reloadSpaces();
            change((desks) => withDesk(desks, created.id, openIn(EMPTY_DESK, { kind: "team" })), {
              also: () => selectSpace(created.id),
            });
          }),
    [spaces, reloadSpaces, selectSpace, change],
  );
  const toPersonal = useCallback(() => {
    const own = spaceState.list?.find((entry) => entry.kind === "personal");
    reloadSpaces();
    change(({ at, all: { [at]: _, ...all } }) => ({ at: own?.id ?? at, all }), {
      also: () => (own === undefined ? undefined : selectSpace(own.id)),
    });
  }, [spaceState.list, reloadSpaces, selectSpace, change]);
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
  const openSettings = useCallback(() => withPage("later", () => setTuning(true)), [withPage]);
  const signOut = useCallback(() => {
    if (signed !== undefined) {
      signed.api.logout().then(signed.onSignedOut, refused("signOut"));
    }
  }, [signed, refused]);

  const meId = signed?.me.id ?? "";
  const pageOpen =
    view.kind === "accounts" ||
    view.kind === "machines" ||
    view.kind === "team" ||
    view.kind === "admin" ||
    view.kind === "new" ||
    view.kind === "terminal" ||
    starting;
  const AdminPage = adminPage.page?.AdminPage;
  const adminPort = useMemo(
    () => (admin === undefined || adminPage.page === null ? null : admin(adminPage.page)),
    [admin, adminPage.page],
  );
  const MachinesPage = spacesPage.page?.MachinesPage;
  const TeamPage = spacesPage.page?.TeamPage;
  const AddMachineDialog = spacesPage.page?.AddMachineDialog;
  const NewSession = laterPages.page?.NewSession;
  const SettingsDialog = laterPages.page?.SettingsDialog;
  const AccountsPage = accountsPage.page?.AccountsPage;
  const AddAccountDialog = accountsPage.page?.AddAccountDialog;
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
  const InviteCard = spacesPage.page?.InviteCard;
  const invite =
    !invited || spaces === undefined || space === null || view.kind === "accounts" ? null : InviteCard ===
      undefined ? (
      late(spacesPage)
    ) : (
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
  const Steps = laterPages.page;
  const firstSteps = !(teamStart || starting) ? null : Steps === null ? (
    late(laterPages)
  ) : !teamStart ? (
    <Steps.FirstSteps
      i18n={i18n}
      machine={Steps.stepMachine(mine ?? NO_GRANTS)}
      account={Steps.stepAccount(accountList)}
      onAddMachine={addMachine}
      onAddAccount={addAccount}
      onMachines={openMachines}
      onAccounts={openAccounts}
      onStart={startNew}
      onToggleSidebar={toggleSidebar}
    />
  ) : detail === null ? null : (
    <Steps.TeamStart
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
  const pick =
    hub.sidebarLoaded && spacesKnown && anySession ? (
      <Notice
        icon={<MessageSquare className="icon" />}
        title={i18n.t("app.pick.title")}
        body={i18n.t("app.pick.body")}
        action={
          <button type="button" className="btn btn-outline" onClick={startNew}>
            <SquarePen className="icon-sm" />
            {i18n.t("sidebar.new")}
          </button>
        }
      />
    ) : null;
  const page = (shown: Shown): ReactNode => {
    if (shown.kind === "admin" && admin !== undefined && isAdmin) {
      return AdminPage === undefined || adminPort === null ? (
        late(adminPage)
      ) : (
        <AdminPage
          i18n={i18n}
          api={adminPort}
          meId={meId}
          path={shown.path}
          onPath={openAdminAt}
          onToggleSidebar={toggleSidebar}
        />
      );
    }
    if (shown.kind === "machines" && spaces !== undefined) {
      return MachinesPage === undefined ? (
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
    }
    if (shown.kind === "team" && spaces !== undefined && (spaceList === null || space?.kind === "team")) {
      return TeamPage === undefined ? (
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
    }
    if (shown.kind === "new") {
      return (
        firstSteps ??
        (teamStart ? null : NewSession === undefined ? (
          late(laterPages)
        ) : (
          <NewSession
            key={spaceId ?? ""}
            i18n={i18n}
            store={store}
            grants={mine}
            away={away}
            onCreated={(id) =>
              go({ kind: "session", id }, { kept: true, instead: { kind: "new" }, focus: true })
            }
            onCancel={() => go({ kind: "none" })}
            onToggleSidebar={toggleSidebar}
            accounts={hub.accounts}
            now={clock}
            onPast={openPast}
            {...(spaces === undefined ? {} : { onMachines: openMachines })}
          />
        ))
      );
    }
    if (shown.kind === "accounts") {
      return AccountsPage === undefined ? (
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
    }
    return pick;
  };
  const session = summary ?? null;
  const dockFor = (id: string): boolean =>
    roomy && asks !== undefined && (hub.sessions.get(id) ?? hub.archived.get(id))?.readOnly !== true;
  const dock =
    currentId !== null && feed?.denied !== true && worktree !== null && docked && dockFor(currentId) ? (
      <aside
        className="changes-side"
        aria-label={i18n.t("chat.session.changes")}
        aria-busy={chatPanels.page === null || session === null || undefined}
      >
        {chatPanels.page === null || session === null ? null : (
          <chatPanels.page.ChangesDock
            key={`${session.grantId}\u0000${session.cwd}`}
            i18n={i18n}
            port={chatPanels.page.sidePort(worktree)}
            sessionId={session.id}
            cwd={session.cwd}
            place={`${session.grantId}\u0000${session.cwd}`}
            kept={trees}
            items={feed?.loaded === true ? feed.items : null}
            asking={status === "waiting_answer"}
            onClose={toggleDock}
          />
        )}
      </aside>
    ) : null;
  const shell = useMemo<ChatShell>(
    () => ({
      i18n,
      store,
      said,
      moves,
      live,
      away,
      clock,
      names,
      settings,
      grants,
      spaces: spaceList,
      panels: chatPanels.page,
      places,
      drafts,
      files,
      asks,
      commands,
      go,
      fail,
      refused,
      unread,
      withPage,
      act,
      openPanel,
      openPast,
      openMachinesFrom,
      addAccount,
      startNew,
      toggleSidebar,
      openSettings,
      openTerminal,
    }),
    [
      i18n,
      store,
      live,
      away,
      clock,
      names,
      settings,
      grants,
      spaceList,
      chatPanels.page,
      places,
      drafts,
      files,
      asks,
      commands,
      go,
      fail,
      refused,
      unread,
      withPage,
      act,
      openPanel,
      openPast,
      openMachinesFrom,
      addAccount,
      startNew,
      toggleSidebar,
      openSettings,
      openTerminal,
    ],
  );
  const body = (tab: Tab, groupId: string): ReactNode =>
    tab.view.kind === "session" ? (
      <ChatPane
        shell={shell}
        sessionId={tab.view.id}
        here={here.has(tab.view.id)}
        dock={!dockFor(tab.view.id) ? null : tab.view.id === currentId ? dockOn : dockOff}
      />
    ) : tab.view.kind === "terminal" ? (
      terminals === null ? (
        late(terminalPage)
      ) : (
        <terminals.page.TerminalPane
          key={tab.view.id}
          i18n={i18n}
          seats={terminals.acts.seats}
          id={tab.view.id}
          active={groupId === desk.active}
          barred={layout.bars}
          onNew={terminals.acts.openNew}
          onList={() => terminals.acts.onList()}
          onInstead={terminals.acts.openInstead}
          onClose={terminals.acts.close}
          onToggleSidebar={toggleSidebar}
        />
      )
    ) : (
      page(tab.view)
    );
  const start =
    invite ?? (tabsOf(desk).length < 2 && (view.kind === "none" || view.kind === "new") ? firstSteps : null);
  const tabRows = useMemo(
    () =>
      new Map(
        sideRows(
          tabsOf(desk).flatMap(({ view: open }) =>
            open.kind === "session" ? (hub.sessions.get(open.id) ?? hub.archived.get(open.id) ?? []) : [],
          ),
          untitled,
          settling,
        ).map((row) => [row.id, row]),
      ),
    [desk, hub.sessions, hub.archived, untitled, settling],
  );
  const main = (
    <DeskView
      acts={deskActs}
      onActive={onActive}
      onWrite={onWrite}
      i18n={i18n}
      box={deskBox}
      layout={start === null ? layout : { panes: [], splits: [], bars: false }}
      active={desk.active}
      narrow={room.narrow}
      rows={tabRows}
      terminals={terminalTabs}
      attended={here}
      tools={tools}
      carrier={carrier}
      body={body}
    >
      {start ?? pick}
    </DeskView>
  );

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
        attended={here}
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
        {...(small || deskActs === null ? {} : { onBeside: deskActs.onBeside })}
        carrier={carrier}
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
        session === null ? null : (
          <chatPanels.page.ChangesPanel
            i18n={i18n}
            port={chatPanels.page.sidePort(panel.port)}
            cwd={session.cwd}
            place={`${session.grantId}\u0000${session.cwd}`}
            kept={trees}
            onClose={closePanel}
          />
        )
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
          onFork={panel.onFork}
        />
      )}
      {terminals === null ? null : (
        <terminals.page.TerminalRoom
          i18n={i18n}
          acts={terminals.acts}
          ids={terminalIds}
          live={live}
          onTabs={setTerminalTabs}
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
        position={
          (chatting || view.kind === "terminal") && !(sidebar !== null && isNarrow())
            ? "top-right"
            : "bottom-right"
        }
        {...(away ? { className: "toaster-lower" } : {})}
      />
    </>
  );
}
