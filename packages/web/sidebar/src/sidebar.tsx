import { cls, type I18n, Menu, Popover, Spinner, Tip, TitleEditor, useHold } from "@apex-hub/web-kit";
import {
  Archive,
  Bot,
  CheckCheck,
  ChevronRight,
  Circle,
  CircleDot,
  CircleUser,
  Folder,
  KeyRound,
  ListFilter,
  LockKeyhole,
  LogOut,
  type LucideIcon,
  Pin,
  Plus,
  Repeat,
  Search,
  Server,
  Settings,
  ShieldAlert,
  ShieldCheck,
  SquarePen,
  Terminal,
  Users,
  X,
  Zap,
} from "lucide-react";
import {
  type AnimationEvent,
  type CSSProperties,
  memo,
  type TransitionEvent,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  isWorking,
  type QuickQuestion,
  RESTING,
  type SidebarSession,
  type SidebarStatus,
  tellsDone,
} from "./rows";
import type { MenuTarget, MessageFinder, RowCarrier, SidebarActions } from "./tools";
import {
  arrange,
  type GroupKind,
  hides,
  isDefault,
  type ListOrder,
  type ListView,
  machinesOf,
  NO_ORDER,
  namesOf,
  rowBand,
  type SidebarGroup,
} from "./view";

export type SideTools = typeof import("./tools");

const PREFETCH_DWELL_MS = 90;
const WORK_SIGN_MS = 1000;
const BATCH = 8;
const WEEK_DAYS = 7;

export interface AccountAlerts {
  readonly hot: number;
  readonly failed: number;
  readonly expiring: number;
}

const ALERT_TONES: readonly (readonly [keyof AccountAlerts, string])[] = [
  ["hot", "bad"],
  ["failed", "alert"],
  ["expiring", "warn"],
];

export interface Folds {
  readonly closed: ReadonlySet<string>;
  readonly opened: ReadonlySet<string>;
}

const NO_FOLDS: Folds = { closed: new Set(), opened: new Set() };

export interface SidebarProps {
  readonly i18n: I18n;
  readonly sessions: readonly SidebarSession[];
  readonly loaded?: boolean;
  readonly pending?: boolean;
  readonly onPrefetch?: (sessionId: string) => void;
  readonly scope?: string | null;
  readonly currentId: string | null;
  readonly attended?: ReadonlySet<string>;
  readonly live: boolean;
  readonly now: number;
  readonly view: ListView;
  readonly onView: (view: ListView) => void;
  readonly order?: ListOrder;
  readonly onOrder?: (order: ListOrder) => void;
  readonly folds?: Folds;
  readonly onFold?: (key: string, open: boolean) => void;
  readonly tools?: SideTools | null;
  readonly actions?: SidebarActions;
  readonly finder?: MessageFinder;
  readonly searchAsked?: number;
  readonly onAnswer?: (sessionId: string, question: QuickQuestion, choice: string) => void;
  readonly onSelect: (sessionId: string) => void;
  readonly onBeside?: (sessionId: string) => void;
  readonly carrier?: RowCarrier | null;
  readonly onNew: () => void;
  readonly onNewIn?: (group: SidebarGroup) => void;
  readonly onReadAll?: () => void;
  readonly accountsOpen?: boolean;
  readonly onAccounts?: () => void;
  readonly space?: { readonly name: string; readonly note: string };
  readonly machinesOpen?: boolean;
  readonly onMachines?: () => void;
  readonly adminOpen?: boolean;
  readonly onAdmin?: () => void;
  readonly teamOpen?: boolean;
  readonly onTeam?: () => void;
  readonly accountAlerts?: AccountAlerts;
  readonly me?: string;
  readonly onSettings?: () => void;
  readonly onPassword?: () => void;
  readonly onSignOut?: () => void;
}

export function relativeTime(i18n: I18n, now: number, at: number): string {
  const minutes = Math.floor(Math.max(0, now - at) / 60_000);
  if (minutes < 1) {
    return i18n.t("sidebar.now");
  }
  if (minutes < 60) {
    return i18n.t("sidebar.minutes", { n: minutes });
  }
  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    return i18n.t("sidebar.hours", { n: hours });
  }
  const days = Math.floor(hours / 24);
  return days < WEEK_DAYS
    ? i18n.t("sidebar.days", { n: days })
    : new Date(at).toLocaleDateString(i18n.locale, { day: "2-digit", month: "2-digit", year: "numeric" });
}

const callsPerson = (status: SidebarStatus): boolean => status === "waiting" || status === "limited";

function useCall(status: SidebarStatus) {
  const [seen, setSeen] = useState(status);
  const [call, setCall] = useState<"new" | "ping" | null>(null);
  if (status !== seen) {
    setSeen(status);
    setCall(callsPerson(status) ? "new" : null);
  }
  const onAnimationEnd = (event: AnimationEvent): void => {
    if (event.animationName === "kit-fade") {
      setCall((current) => (current === "new" ? "ping" : current));
    } else if (event.animationName === "kit-ping") {
      setCall(null);
    }
  };
  return { call, onAnimationEnd };
}

function useArrival(shown: boolean) {
  const [seen, setSeen] = useState(shown);
  const [arrives, setArrives] = useState(false);
  if (shown !== seen) {
    setSeen(shown);
    setArrives(shown);
  }
  return { arrives, onArrived: () => setArrives(false) };
}

function SessionRow({
  session: latest,
  current,
  attended,
  order,
  i18n,
  now,
  onSelect,
  onPrefetch,
  onAnswer,
  onTitle,
  place,
  machine,
  band,
}: {
  readonly session: SidebarSession;
  readonly current: boolean;
  readonly attended: ReadonlySet<string>;
  readonly order: number;
  readonly i18n: I18n;
  readonly now: number;
  readonly onSelect: (id: string) => void;
  readonly onPrefetch?: (id: string) => void;
  readonly onAnswer?: (id: string, question: QuickQuestion, choice: string) => void;
  readonly onTitle: ((title: string | null) => void) | null;
  readonly place: string;
  readonly machine: string;
  readonly band: string;
}) {
  const held = useHold(isWorking(latest), WORK_SIGN_MS);
  const shown = useRef(latest);
  const settles = latest.settling === true && isWorking(shown.current);
  const working = isWorking(latest) || settles || (held && RESTING.has(latest.status));
  if (!working || isWorking(latest) || shown.current.id !== latest.id) {
    shown.current = latest;
  }
  const session = { ...shown.current, title: latest.title };
  const pending = session.status === "waiting";
  const { call, onAnimationEnd } = useCall(session.status);
  const done = tellsDone(session, attended);
  const { arrives, onArrived } = useArrival(done);
  const gist = [machine, session.gist].filter((part) => part !== "").join(" · ");
  const { ask } = latest;
  const workLabel = i18n.t(session.status === "background" ? "sidebar.background" : "sidebar.working");
  const dwell = useRef<ReturnType<typeof setTimeout> | null>(null);
  const leave = (): void => {
    if (dwell.current !== null) {
      clearTimeout(dwell.current);
      dwell.current = null;
    }
  };
  useEffect(
    () => () => {
      if (dwell.current !== null) {
        clearTimeout(dwell.current);
      }
    },
    [],
  );
  return (
    <li
      className="srow"
      data-status={session.status}
      data-unread={done || undefined}
      data-working={working || undefined}
      data-call={call ?? undefined}
      data-id={session.id}
      data-band={band}
      data-archived={session.archived || undefined}
      onAnimationEnd={onAnimationEnd}
      style={{ "--i": order } as CSSProperties}
    >
      {onTitle === null ? null : (
        <TitleEditor
          className="input input-sm srow-title"
          value={latest.title}
          label={i18n.t("sidebar.row.title")}
          onDone={(title) => onTitle(title === latest.title ? null : title)}
        />
      )}
      <button
        type="button"
        className="srow-a"
        aria-current={current ? "page" : undefined}
        inert={onTitle !== null}
        onClick={() => onSelect(session.id)}
        onPointerEnter={(event) => {
          if (onPrefetch === undefined || current || event.pointerType !== "mouse") {
            return;
          }
          leave();
          dwell.current = setTimeout(() => {
            dwell.current = null;
            onPrefetch(session.id);
          }, PREFETCH_DWELL_MS);
        }}
        onPointerLeave={leave}
        onPointerDown={(event) => {
          if (onPrefetch !== undefined && !current && event.pointerType !== "mouse") {
            onPrefetch(session.id);
          }
        }}
      >
        {current ? <span className="srow-hl" /> : null}
        <span className="srow-ic">
          <Bot className="icon-sm" />
          <span className="srow-badge" />
        </span>
        <span className="srow-body">
          <span className="srow-l1">
            <span className="srow-t">{session.title}</span>
            {session.pin === "folder" && place === "" ? (
              <Tip label={i18n.t("sidebar.pinned")}>
                <span className="srow-pin" role="img" aria-label={i18n.t("sidebar.pinned")}>
                  <Pin className="icon-sm" />
                </span>
              </Tip>
            ) : null}
            {session.looping ? (
              <Tip label={i18n.t("sidebar.loop")}>
                <span className="srow-loop" role="img" aria-label={i18n.t("sidebar.loop")}>
                  <Repeat className="icon-sm" />
                </span>
              </Tip>
            ) : null}
            {working ? (
              <Tip label={workLabel}>
                <span
                  className="srow-work"
                  role="img"
                  aria-label={i18n.t("sidebar.working")}
                  data-unread={(session.unread && !attended.has(session.id)) || undefined}
                >
                  <Spinner size="sm" />
                </span>
              </Tip>
            ) : null}
            {pending ? (
              <span className="srow-pend">
                <ShieldAlert className="icon-sm" />
                {i18n.t("sidebar.waiting")}
              </span>
            ) : null}
            {session.status === "limited" ? (
              <span className="srow-pend">{i18n.t("sidebar.limited")}</span>
            ) : null}
            {done ? (
              <Tip label={i18n.t("sidebar.done")}>
                <span
                  className="srow-dot"
                  role="img"
                  aria-label={i18n.t("sidebar.done")}
                  data-arrives={arrives || undefined}
                  onAnimationEnd={onArrived}
                />
              </Tip>
            ) : null}
          </span>
          {place + gist === "" ? null : (
            <span className="srow-g">
              {place === "" ? null : <span className="srow-place">{place}</span>}
              {place === "" || gist === "" ? gist : ` · ${gist}`}
            </span>
          )}
        </span>
        <time className="srow-time">{relativeTime(i18n, now, session.updatedAt)}</time>
      </button>
      {ask === undefined || onAnswer === undefined || session.archived ? null : (
        <fieldset className="srow-ask" aria-label={i18n.t("sidebar.row.answer", { question: ask.question })}>
          {ask.choices.map((choice) => (
            <button
              key={choice}
              type="button"
              className="btn btn-outline btn-xs"
              onClick={() => onAnswer(session.id, ask, choice)}
            >
              <span>{choice}</span>
            </button>
          ))}
        </fieldset>
      )}
    </li>
  );
}

const attendedOf = ({ attended, currentId }: SidebarProps): ReadonlySet<string> =>
  attended ?? new Set(currentId === null ? [] : [currentId]);

const GROUP_ICONS: Readonly<Record<GroupKind, LucideIcon>> = {
  folder: Folder,
  loops: Repeat,
  pinned: Pin,
  waiting: ShieldAlert,
  working: Zap,
  unread: CircleDot,
  other: Circle,
  archived: Archive,
};

function Group({
  group,
  first,
  open,
  names,
  oneMachine,
  props,
  renaming,
  onToggle,
  onTitle,
}: {
  readonly group: SidebarGroup;
  readonly first: number;
  readonly open: boolean;
  readonly names: ReadonlyMap<string, string>;
  readonly oneMachine: boolean;
  readonly props: SidebarProps;
  readonly renaming: string | null;
  readonly onToggle: (group: SidebarGroup, open: boolean) => void;
  readonly onTitle: (title: string | null) => void;
}) {
  const { i18n, currentId, view } = props;
  const [mounted, setMounted] = useState(open);
  if (open && !mounted) {
    setMounted(true);
  }
  const [extra, setExtra] = useState(0);
  const limit = BATCH * (1 + extra);
  const rows = group.sessions.filter(
    (session, at) => at < limit || session.id === currentId || session.unread || session.status === "waiting",
  );
  const left = group.sessions.length - rows.length;
  const waiting = group.sessions.some((s) => s.status === "waiting" && !s.archived);
  const attended = attendedOf(props);
  const attention = waiting || group.sessions.some((s) => tellsDone(s, attended));
  const folder = group.kind === "folder";
  const name = folder ? group.name : i18n.t(`sidebar.group.${group.kind}`);
  const Icon = GROUP_ICONS[group.kind];
  const settle = (event: TransitionEvent<HTMLDivElement>): void => {
    if (!open && event.target === event.currentTarget && event.propertyName === "grid-template-rows") {
      setMounted(false);
    }
  };
  const header = (
    <button type="button" className="sgroup-h" onClick={() => onToggle(group, !open)} aria-expanded={open}>
      <ChevronRight className="icon-sm sgroup-chev" />
      <Icon className="icon-sm" />
      <span className="sgroup-n">{name}</span>
      {folder && !oneMachine ? <span className="sgroup-m">· {group.machine}</span> : null}
      {!open && attention ? <span className="sgroup-dot" data-done={!waiting || undefined} /> : null}
      <span className="sgroup-c">{group.sessions.length}</span>
    </button>
  );
  return (
    <section
      className="sgroup"
      data-open={open || undefined}
      data-key={group.key}
      data-folder={folder || undefined}
      data-sorts={view.layout === "project" || undefined}
      data-band={group.band}
    >
      <div className="sgroup-head">
        {folder ? <Tip label={group.cwd}>{header}</Tip> : header}
        {!folder || props.onNewIn === undefined || group.grantId === null ? null : (
          <Tip label={i18n.t("sidebar.newIn", { folder: name, machine: group.machine })}>
            <button
              type="button"
              className="sgroup-new"
              aria-label={i18n.t("sidebar.newIn", { folder: name, machine: group.machine })}
              onClick={() => props.onNewIn?.(group)}
            >
              <Plus className="icon-sm" />
            </button>
          </Tip>
        )}
      </div>
      <div className="slist-wrap" inert={!open} onTransitionEnd={settle}>
        {mounted || open ? (
          <div className="slist">
            <ul>
              {rows.map((session, index) => (
                <SessionRow
                  key={session.id}
                  session={session}
                  current={session.id === currentId}
                  attended={attended}
                  order={first + index}
                  i18n={i18n}
                  now={props.now}
                  place={folder ? "" : (names.get(session.id) ?? "")}
                  machine={folder || oneMachine ? "" : session.machine}
                  band={rowBand(session, view.activeFirst, folder)}
                  onSelect={props.onSelect}
                  onTitle={renaming === session.id ? onTitle : null}
                  {...(props.onPrefetch === undefined ? {} : { onPrefetch: props.onPrefetch })}
                  {...(props.onAnswer === undefined ? {} : { onAnswer: props.onAnswer })}
                />
              ))}
            </ul>
            {left === 0 && extra === 0 ? null : (
              <div className="sgroup-pager">
                {left === 0 ? null : (
                  <button type="button" onClick={() => setExtra(extra + 1)}>
                    {i18n.t("sidebar.more", { n: Math.min(BATCH, left) })}
                  </button>
                )}
                {extra === 0 ? null : (
                  <button type="button" onClick={() => setExtra(extra - 1)}>
                    {i18n.t("sidebar.less", { n: BATCH })}
                  </button>
                )}
              </div>
            )}
          </div>
        ) : null}
      </div>
    </section>
  );
}

function SearchField({
  i18n,
  query,
  asked,
  onQuery,
  onClose,
}: {
  readonly asked: number;
  readonly i18n: I18n;
  readonly query: string;
  readonly onQuery: (query: string) => void;
  readonly onClose: () => void;
}) {
  const field = useRef<HTMLInputElement>(null);
  const chosen = useRef(asked);
  useEffect(() => {
    field.current?.focus();
    if (chosen.current !== asked) {
      chosen.current = asked;
      field.current?.select();
    }
  }, [asked]);
  return (
    <>
      <input
        ref={field}
        type="text"
        className="input input-sm side-query"
        aria-label={i18n.t("sidebar.search")}
        placeholder={i18n.t("sidebar.search.in")}
        value={query}
        onChange={(event) => onQuery(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.stopPropagation();
            onClose();
          }
        }}
      />
      <Tip label={i18n.t("sidebar.search.close")}>
        <button
          aria-label={i18n.t("sidebar.search.close")}
          type="button"
          className="btn btn-ghost btn-icon"
          onClick={onClose}
        >
          <X className="icon-sm" />
        </button>
      </Tip>
    </>
  );
}

function listName(i18n: I18n, view: ListView): string {
  const parts = [
    ...(view.show === "active" ? [] : [i18n.t(`sidebar.name.${view.show}`)]),
    ...(view.unread ? [i18n.t("sidebar.name.unread")] : []),
    ...(view.working ? [i18n.t("sidebar.name.working")] : []),
    ...(view.machine === null ? [] : [view.machine]),
  ];
  return parts.length === 0 ? i18n.t("sidebar.sessions") : parts.join(" · ");
}

export const Sidebar = memo(function Sidebar(props: SidebarProps) {
  const { i18n, sessions, onView, currentId, order = NO_ORDER, folds = NO_FOLDS, tools = null } = props;
  const [intro, setIntro] = useState(true);
  useEffect(() => {
    const timer = setTimeout(() => setIntro(false), 900);
    return () => clearTimeout(timer);
  }, []);
  const asked = props.searchAsked ?? 0;
  const [query, setQuery] = useState<string | null>(asked > 0 ? "" : null);
  const [answered, setAnswered] = useState(asked);
  if (answered !== asked) {
    setAnswered(asked);
    setQuery(asked > 0 ? (query ?? "") : query);
  }
  const [scope, setScope] = useState(props.scope);
  if (scope !== props.scope) {
    setScope(props.scope);
    setQuery(null);
  }
  const machines = useMemo(() => machinesOf(sessions), [sessions]);
  const view = useMemo(
    () =>
      props.view.machine === null || machines.includes(props.view.machine)
        ? props.view
        : { ...props.view, machine: null },
    [props.view, machines],
  );
  const groups = useMemo(
    () => arrange({ sessions, view, order, query: query ?? "", currentId }),
    [sessions, view, order, query, currentId],
  );
  const names = useMemo(() => namesOf(sessions), [sessions]);
  const titles = useMemo(() => new Map(sessions.map(({ id, title }) => [id, title])), [sessions]);
  const found = query !== null && query.trim() !== "";
  const [shut, setShut] = useState<ReadonlySet<string>>(new Set());
  if (!found && shut.size > 0) {
    setShut(new Set());
  }
  const isOpen = ({ key, startsOpen }: SidebarGroup): boolean =>
    found ? !shut.has(key) : folds.opened.has(key) || (startsOpen && !folds.closed.has(key));
  const onToggle = ({ key }: SidebarGroup, open: boolean): void => {
    if (!found) {
      props.onFold?.(key, open);
      return;
    }
    const next = new Set(shut);
    if (open) {
      next.delete(key);
    } else {
      next.add(key);
    }
    setShut(next);
  };
  const clear = (): void => {
    setQuery(null);
    if (hides(props.view)) {
      onView({ ...props.view, show: "active", unread: false, working: false, machine: null });
    }
  };
  const attended = attendedOf(props);
  const unread = sessions.filter((s) => !s.archived && tellsDone(s, attended)).length;
  let count = 0;
  const firsts = groups.map((group) => {
    const start = count;
    count += group.sessions.length;
    return start;
  });
  const { actions, onOrder, carrier = null } = props;
  const [menu, setMenu] = useState<{ readonly anchor: DOMRect; readonly target: MenuTarget } | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const onTitle = (title: string | null): void => {
    setRenaming(null);
    if (renaming !== null && title !== null && title !== "") {
      actions?.rename(renaming, title);
    }
  };
  const list = useRef<HTMLElement>(null);
  const latest = useRef({ sessions, groups, view, order, onView, onOrder, carrier });
  latest.current = { sessions, groups, view: props.view, order, onView, onOrder, carrier };
  useEffect(() => {
    if (tools === null || list.current === null) {
      return undefined;
    }
    return tools.watchGestures(list.current, {
      carrier: () => latest.current.carrier,
      onMenu: (anchor, spot) => {
        const now = latest.current;
        const session = now.sessions.find(({ id }) => id === spot.id);
        const group = now.groups.find(({ key }) => key === spot.id);
        if (spot.kind === "row" && session !== undefined) {
          setMenu({ anchor, target: { kind: "row", session } });
        } else if (spot.kind === "folder" && group !== undefined) {
          setMenu({ anchor, target: { kind: "folder", group } });
        }
      },
      onDrop: (drop) => {
        const now = latest.current;
        const known = {
          ids: new Set(now.sessions.map(({ id }) => id)),
          folders: new Set(now.sessions.map(({ machine, cwd }) => `${machine}\u0000${cwd}`)),
        };
        const byHand = now.view.sort === "manual";
        now.onOrder?.(tools.orderAfter(now.order, byHand, now.groups, known, drop));
        if (!byHand) {
          now.onView({ ...now.view, sort: "manual" });
        }
      },
    });
  }, [tools]);
  return (
    <aside className="sidebar" data-pending={props.pending || undefined}>
      <header className="side-top">
        <span className="side-logo">
          <Terminal className="icon" />
        </span>
        <span className="side-name">
          <strong>{props.space?.name ?? "apex-hub"}</strong>
          <small>{props.space?.note ?? i18n.t("sidebar.subtitle")}</small>
        </span>
        <Tip label={i18n.t(props.live ? "sidebar.live" : "sidebar.offline")}>
          <span className="conn" data-live={props.live || undefined} />
        </Tip>
      </header>
      <div className="side-acts">
        <button type="button" className="btn btn-outline side-new" onClick={props.onNew}>
          <SquarePen className="icon-sm" />
          {i18n.t("sidebar.new")}
        </button>
      </div>
      <div className="stools">
        {query === null ? (
          <>
            <span className="stools-name">{listName(i18n, view)}</span>
            {hides(view) ? (
              <Tip label={i18n.t("sidebar.view.clear")}>
                <button
                  aria-label={i18n.t("sidebar.view.clear")}
                  type="button"
                  className="btn btn-ghost btn-icon side-clear"
                  onClick={clear}
                >
                  <X className="icon-sm" />
                </button>
              </Tip>
            ) : null}
            {props.onReadAll === undefined || unread === 0 ? null : (
              <Tip label={i18n.t("sidebar.readAll", { n: unread })}>
                <button
                  aria-label={i18n.t("sidebar.readAll", { n: unread })}
                  type="button"
                  className="btn btn-ghost btn-icon side-read"
                  onClick={props.onReadAll}
                >
                  <CheckCheck className="icon-sm" />
                </button>
              </Tip>
            )}
            <Tip label={i18n.t("sidebar.search")}>
              <button
                aria-label={i18n.t("sidebar.search")}
                type="button"
                className="btn btn-ghost btn-icon"
                onClick={() => setQuery("")}
              >
                <Search className="icon-sm" />
              </button>
            </Tip>
            <Popover
              className={cls("btn btn-ghost btn-icon", !isDefault(props.view) && "side-on")}
              panelClassName="menu lview"
              label={i18n.t("sidebar.view")}
              title={i18n.t("sidebar.view")}
              align="end"
              panel={() =>
                tools === null ? null : (
                  <tools.ViewForm i18n={i18n} view={view} machines={machines} onView={onView} />
                )
              }
            >
              <ListFilter className="icon-sm" />
            </Popover>
          </>
        ) : (
          <SearchField
            i18n={i18n}
            query={query}
            asked={asked}
            onQuery={setQuery}
            onClose={() => setQuery(null)}
          />
        )}
      </div>
      <nav ref={list} className="side-scroll" data-intro={intro || undefined}>
        {groups.length > 0 || props.loaded === false ? null : !found &&
          !view.unread &&
          !view.working &&
          view.machine === null ? (
          <p className="side-empty">
            {i18n.t(view.show === "archived" ? "sidebar.archivedEmpty" : "sidebar.empty")}
          </p>
        ) : (
          <div className="side-empty">
            <p>{i18n.t("sidebar.noMatch")}</p>
            {found && !hides(props.view) ? null : (
              <button type="button" className="btn btn-outline btn-xs" onClick={clear}>
                {i18n.t("sidebar.view.clear")}
              </button>
            )}
          </div>
        )}
        {groups.map((group, index) => (
          <Group
            key={group.key}
            group={group}
            first={firsts[index] ?? 0}
            open={isOpen(group)}
            names={names}
            oneMachine={machines.length < 2}
            props={{ ...props, view }}
            renaming={renaming}
            onToggle={onToggle}
            onTitle={onTitle}
          />
        ))}
        {query === null || tools === null || props.finder === undefined ? null : (
          <tools.MessageHits i18n={i18n} query={query} now={props.now} names={titles} finder={props.finder} />
        )}
      </nav>
      {menu === null || tools === null || actions === undefined ? null : (
        <tools.SideMenu
          i18n={i18n}
          anchor={menu.anchor}
          target={menu.target}
          view={view}
          searching={found}
          actions={actions}
          onNewIn={props.onNewIn}
          onBeside={props.onBeside}
          onRename={setRenaming}
          onClose={() => setMenu(null)}
        />
      )}
      {props.onAccounts === undefined ? null : (
        <footer className="side-foot">
          {props.onMachines === undefined ? null : (
            <button
              type="button"
              className="btn btn-ghost side-link"
              aria-current={props.machinesOpen ? "page" : undefined}
              onClick={props.onMachines}
            >
              <Server className="icon-sm" />
              {i18n.t("sidebar.machines")}
            </button>
          )}
          {props.onTeam === undefined ? null : (
            <button
              type="button"
              className="btn btn-ghost side-link"
              aria-current={props.teamOpen ? "page" : undefined}
              onClick={props.onTeam}
            >
              <Users className="icon-sm" />
              {i18n.t("sidebar.team")}
            </button>
          )}
          <button
            type="button"
            className="btn btn-ghost side-link"
            aria-current={props.accountsOpen ? "page" : undefined}
            onClick={props.onAccounts}
          >
            <KeyRound className="icon-sm" />
            {i18n.t("sidebar.accounts")}
            {props.accountAlerts === undefined ? null : (
              <span className="side-pills">
                {ALERT_TONES.map(([kind, tone]) => {
                  const count = props.accountAlerts?.[kind] ?? 0;
                  return count === 0 ? null : (
                    <Tip
                      key={kind}
                      label={i18n.t(`sidebar.alerts.${kind}.${count === 1 ? "one" : "other"}`, { n: count })}
                    >
                      <span className="side-pill" data-tone={tone}>
                        {count}
                      </span>
                    </Tip>
                  );
                })}
              </span>
            )}
          </button>
          {props.onAdmin === undefined ? null : (
            <button
              type="button"
              className="btn btn-ghost side-link"
              aria-current={props.adminOpen ? "page" : undefined}
              onClick={props.onAdmin}
            >
              <ShieldCheck className="icon-sm" />
              {i18n.t("sidebar.admin")}
            </button>
          )}
          {props.me === undefined ? null : (
            <Menu
              className="btn btn-ghost side-link side-me"
              side="top"
              sections={[
                {
                  key: "me",
                  items: [
                    ...(props.onSettings === undefined
                      ? []
                      : [
                          {
                            key: "settings",
                            label: i18n.t("sidebar.settings"),
                            icon: <Settings className="icon-sm" />,
                            onSelect: props.onSettings,
                          },
                        ]),
                    ...(props.onPassword === undefined
                      ? []
                      : [
                          {
                            key: "password",
                            label: i18n.t("sidebar.password"),
                            icon: <LockKeyhole className="icon-sm" />,
                            onSelect: props.onPassword,
                          },
                        ]),
                    ...(props.onSignOut === undefined
                      ? []
                      : [
                          {
                            key: "signOut",
                            label: i18n.t("sidebar.signOut"),
                            icon: <LogOut className="icon-sm" />,
                            onSelect: props.onSignOut,
                          },
                        ]),
                  ],
                },
              ]}
            >
              <CircleUser className="icon-sm" />
              <span className="side-me-name">{props.me}</span>
            </Menu>
          )}
        </footer>
      )}
    </aside>
  );
});
