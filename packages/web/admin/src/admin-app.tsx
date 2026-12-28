import { HubError } from "@apex-hub/protocol";
import {
  type I18n,
  type Problem,
  ProblemNote,
  problemText,
  reasonText,
  type TellFailure,
  Tip,
  toast,
  toastProblem,
  useLater,
} from "@apex-hub/web-kit";
import { Box, ChevronLeft, LoaderCircle, PanelLeft, RefreshCw, UserPlus } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { AdminApi, LogInfo, OverviewInfo, UpdatesInfo } from "./api";
import { ClaudePage } from "./claude";
import type { AdminContext, Open } from "./context";
import { LinkDialog, MakeDialog, NotesDialog, PersonDialog, PoolDialog, TypedConfirm } from "./dialogs";
import { HostDialog } from "./host-dialog";
import { LogPage } from "./log";
import { MachinePage, MachinesPage } from "./machines";
import { PeoplePage, PersonPage, TeamPage } from "./people";
import { ADMIN_TABS, type AdminRoute, adminHref, adminPath, parseAdminPath, tabOf } from "./route";
import {
  awayReason,
  byName,
  liveTargets,
  machineNotes,
  type NoteAction,
  type Placed,
  placedMachines,
  strayed,
} from "./status";
import { useRepeat } from "./use-repeat";

export { adminApi } from "./api";
export { ADMIN_STRINGS } from "./strings";

const WORKING_MS = 2000;
const RESTING_MS = 15_000;

function Topbar({
  i18n,
  title,
  back,
  action,
  onToggleSidebar,
}: {
  readonly i18n: I18n;
  readonly title: string;
  readonly back: { readonly href: string; readonly label: string } | null;
  readonly action: ReactNode;
  readonly onToggleSidebar: (() => void) | undefined;
}) {
  return (
    <header className="topbar">
      {onToggleSidebar === undefined ? null : (
        <>
          <Tip label={i18n.t("admin.menu")}>
            <button
              aria-label={i18n.t("admin.menu")}
              type="button"
              className="btn btn-ghost btn-icon"
              onClick={onToggleSidebar}
            >
              <PanelLeft className="icon" />
            </button>
          </Tip>
          <span className="topbar-sep" />
        </>
      )}
      {back === null ? null : (
        <a className="btn btn-ghost adm-back" href={back.href} aria-label={back.label}>
          <ChevronLeft className="icon-sm" />
          <span>{back.label}</span>
        </a>
      )}
      <div className="topbar-main">
        <h1 className="topbar-title" title={title} tabIndex={-1}>
          {title}
        </h1>
      </div>
      {action === null ? null : <div className="topbar-actions">{action}</div>}
    </header>
  );
}

function Tabs({
  i18n,
  route,
  dots,
}: {
  readonly i18n: I18n;
  readonly route: AdminRoute;
  readonly dots: ReadonlySet<string>;
}) {
  return (
    <nav className="tabs-list tabs-line adm-tabs" aria-label={i18n.t("admin.title")}>
      {ADMIN_TABS.map((tab) => {
        const here = tabOf(route) === tab;
        return (
          <a
            key={tab}
            className="tab"
            href={adminHref({ page: tab })}
            aria-current={here ? "page" : undefined}
            data-active={here ? "" : undefined}
          >
            {i18n.t(`admin.tab.${tab}`)}
            {dots.has(tab) ? (
              <span className="adm-dot">
                <span>{i18n.t("admin.tab.attention")}</span>
              </span>
            ) : null}
          </a>
        );
      })}
    </nav>
  );
}

function titleOf(
  i18n: I18n,
  route: AdminRoute,
  overview: OverviewInfo | null,
  all: readonly Placed[],
): string {
  if (!("id" in route)) {
    return i18n.t("admin.title");
  }
  if (route.page === "machine") {
    return all.find((placed) => placed.machine.id === route.id)?.machine.name ?? "";
  }
  if (route.page === "team") {
    return overview?.spaces.find((entry) => entry.space.id === route.id)?.space.name ?? "";
  }
  return overview?.people.find((person) => person.id === route.id)?.displayName ?? "";
}

function Page({
  ctx,
  route,
  query,
  onQuery,
}: {
  readonly ctx: AdminContext;
  readonly route: AdminRoute;
  readonly query: string;
  readonly onQuery: (value: string) => void;
}) {
  switch (route.page) {
    case "machines":
      return <MachinesPage ctx={ctx} query={query} onQuery={onQuery} />;
    case "machine":
      return <MachinePage key={route.id} ctx={ctx} id={route.id} />;
    case "people":
      return <PeoplePage ctx={ctx} />;
    case "person":
      return <PersonPage key={route.id} ctx={ctx} id={route.id} />;
    case "team":
      return <TeamPage key={route.id} ctx={ctx} id={route.id} />;
    case "claude":
      return <ClaudePage ctx={ctx} />;
    case "log":
      return <LogPage ctx={ctx} />;
  }
}

export function AdminPage({
  i18n,
  api,
  meId,
  path,
  onPath,
  onToggleSidebar,
}: {
  readonly i18n: I18n;
  readonly api: AdminApi;
  readonly meId: string;
  readonly path: string;
  readonly onPath: (path: string) => void;
  readonly onToggleSidebar?: () => void;
}) {
  const [overview, setOverview] = useState<OverviewInfo | null>(null);
  const [updates, setUpdates] = useState<UpdatesInfo | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [log, setLog] = useState<readonly LogInfo[]>([]);
  const [open, setOpen] = useState<Open | null>(null);
  const [query, setQuery] = useState("");
  const [refreshing, setRefreshing] = useState<ReadonlySet<string>>(new Set());
  const [removing, setRemoving] = useState<ReadonlySet<string>>(new Set());
  const [notice, setNotice] = useState<{
    readonly path: string;
    readonly done: string;
    readonly left: readonly string[];
    readonly keyStays: boolean;
  } | null>(null);
  const slow = useLater(overview === null && problem === null);
  const route = useMemo(() => parseAdminPath(path), [path]);
  const here = adminPath(route);
  const page = useRef<HTMLElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const places = useRef(new Map<string, number>());
  const trail = useRef<string[]>([]);
  const ready = overview !== null;
  useLayoutEffect(() => {
    const box = scroller.current;
    const steps = trail.current;
    const from = steps.at(-1);
    if (box === null || !ready || from === here) {
      return;
    }
    const back = steps.at(-2) === here;
    if (back) {
      steps.pop();
    } else {
      steps.push(here);
    }
    box.scrollTop = back || !here.includes("/", 1) ? (places.current.get(here) ?? 0) : 0;
    const active = document.activeElement;
    if (from === undefined || (active !== document.body && page.current?.contains(active) === false)) {
      return;
    }
    const row = back ? box.querySelector<HTMLElement>(`a.adm-row[href="#/admin${from}"]`) : null;
    (row ?? page.current?.querySelector<HTMLElement>("h1"))?.focus({ preventScroll: true });
  }, [here, ready]);
  useEffect(
    () => () => {
      trail.current = [];
    },
    [],
  );
  const [asked, setAsked] = useState<Problem | null>(null);
  const [askedFor, setAskedFor] = useState(open);
  if (askedFor !== open) {
    setAskedFor(open);
    setAsked(null);
  }
  const [shownAt, setShownAt] = useState(here);
  if (shownAt !== here) {
    setShownAt(here);
    setOpen(null);
    if (notice !== null && notice.path !== here) {
      setNotice(null);
    }
  }
  const again = useRef<() => void>(() => undefined);
  const fail = useCallback<TellFailure>(
    (what, error) => {
      toastProblem(what, problemText(i18n, error));
      again.current();
    },
    [i18n],
  );
  const turns = useRef({ asked: 0, shown: 0 });
  const seen = useRef<OverviewInfo | null>(null);
  const load = useCallback(() => {
    turns.current.asked += 1;
    const turn = turns.current.asked;
    return Promise.all([
      api.overview(),
      api.claudeUpdates().catch(() => null),
      api.log().catch(() => null),
    ]).then(
      ([next, status, entries]) => {
        if (turn < turns.current.shown) {
          return;
        }
        turns.current.shown = turn;
        setProblem(null);
        setUpdates((current) => status ?? current);
        setLog((current) => entries ?? current);
        seen.current = next;
        setOverview(next);
      },
      (error: unknown) => {
        setProblem(problemText(i18n, error));
        if (error instanceof HubError && error.code === "forbidden") {
          setOverview(null);
          setOpen(null);
        }
      },
    );
  }, [api, i18n]);
  const reload = useCallback(() => {
    void load();
  }, [load]);
  again.current = reload;
  useEffect(() => {
    reload();
  }, [reload]);
  const all = useMemo(() => (overview === null ? [] : placedMachines(overview)), [overview]);
  const working =
    updates?.running === true ||
    all.some(({ machine }) => machine.job?.state === "running" || machine.state === "creating");
  useRepeat(load, working ? WORKING_MS : RESTING_MS);
  const refresh = useCallback(
    (machineId: string) => {
      setRefreshing((current) => new Set(current).add(machineId));
      const done = (): void =>
        setRefreshing((current) => {
          const next = new Set(current);
          next.delete(machineId);
          return next;
        });
      api
        .refreshMachine(machineId)
        .then(
          async () => {
            await load();
            const machine = seen.current?.spaces
              .flatMap((space) => space.machines)
              .find((entry) => entry.id === machineId);
            const away = machine === undefined ? null : awayReason(machine);
            if (away !== null) {
              toastProblem(i18n.t("admin.did.refresh"), reasonText(i18n, away, "machine_offline"));
            }
          },
          (error: unknown) => fail(i18n.t("admin.did.refresh"), error),
        )
        .then(done, done);
    },
    [api, i18n, load, fail],
  );
  const act = useCallback(
    (machineId: string, action: NoteAction) => {
      if (action.kind === "refresh") {
        refresh(machineId);
      } else {
        setOpen({
          kind: "host",
          id: machineId,
          task: action.kind === "update" ? "update" : action.task,
          follow: action.kind === "job",
        });
      }
    },
    [refresh],
  );
  const ctx: AdminContext | null =
    overview === null
      ? null
      : {
          i18n,
          api,
          meId,
          overview,
          all,
          updates,
          log,
          refreshing,
          removing,
          reload,
          fail,
          open: setOpen,
          act,
          refresh,
        };

  const order = byName(i18n);
  const pools = all
    .map((placed) => placed.machine)
    .filter((machine) => machine.pool?.active === true)
    .sort((a, b) => order(a.name, b.name));
  const current = route.page === "machine" ? all.find((placed) => placed.machine.id === route.id) : undefined;
  const failing = (key: string) => (error: unknown) => fail(i18n.t(key), error);
  const checkClaude = (): void => {
    api.checkClaudeUpdates().then((next) => {
      turns.current.asked += 1;
      turns.current.shown = turns.current.asked;
      setUpdates(next);
    }, failing("admin.did.updates"));
  };
  const makeButton = (hostId: string | null) => (
    <button
      type="button"
      className="btn btn-primary"
      onClick={() => setOpen({ kind: "make", hostId, forWhom: null })}
    >
      <Box className="icon-sm" />
      {i18n.t("admin.make.open")}
    </button>
  );
  let action: ReactNode = null;
  if (route.page === "machines" && pools.length > 0) {
    action = makeButton(null);
  } else if (route.page === "machine" && current?.machine.pool?.active === true) {
    action = makeButton(current.machine.id);
  } else if (route.page === "people" && ready) {
    action = (
      <button type="button" className="btn btn-primary" onClick={() => setOpen({ kind: "person" })}>
        <UserPlus className="icon-sm" />
        {i18n.t("admin.people.add")}
      </button>
    );
  } else if (route.page === "claude" && updates !== null) {
    action = (
      <button
        type="button"
        className="btn btn-primary"
        disabled={updates.running}
        aria-busy={updates.running}
        onClick={checkClaude}
      >
        <RefreshCw className={updates.running ? "icon-sm spin" : "icon-sm"} />
        {i18n.t("admin.updates.check")}
      </button>
    );
  }
  const dots = new Set<string>([
    ...(all.some((placed) => machineNotes(i18n, placed, all, meId).some((note) => note.tone === "bad"))
      ? ["machines"]
      : []),
    ...(liveTargets(updates, all).some(strayed) ? ["claude"] : []),
  ]);
  const detail = "id" in route;
  const back = detail
    ? { href: adminHref({ page: tabOf(route) }), label: i18n.t(`admin.tab.${tabOf(route)}`) }
    : null;
  const turnTo = (next: Open | null): void => setOpen((current) => (current === open ? next : current));
  const close = (): void => turnTo(null);
  const machineOf = (id: string) => all.find((placed) => placed.machine.id === id)?.machine ?? null;

  let dialog: ReactNode = null;
  if (open !== null && overview !== null) {
    if (open.kind === "pool") {
      const machine = machineOf(open.id);
      dialog =
        machine === null ? null : (
          <PoolDialog
            i18n={i18n}
            api={api}
            machine={machine}
            teams={overview.spaces
              .filter((entry) => entry.space.kind === "team")
              .map((entry) => ({ id: entry.space.id, name: entry.space.name }))}
            onDone={reload}
            onClose={close}
          />
        );
    } else if (open.kind === "make") {
      dialog = (
        <MakeDialog
          i18n={i18n}
          api={api}
          hosts={open.hostId === null ? pools : pools.filter((machine) => machine.id === open.hostId)}
          forWhom={open.forWhom}
          onDone={(name) => {
            toast.success(i18n.t("admin.make.started", { name }));
            reload();
          }}
          onClose={close}
        />
      );
    } else if (open.kind === "host") {
      const machine = machineOf(open.id);
      dialog =
        machine === null ? null : (
          <HostDialog
            key={open.task}
            i18n={i18n}
            api={api}
            machine={machine}
            meId={meId}
            task={open.task}
            follow={open.follow}
            onTask={(task) => turnTo({ kind: "host", id: open.id, task, follow: false })}
            onStarted={() => {
              toast.success(i18n.t(`admin.host.${open.task}.started`, { host: machine.name }));
              close();
              reload();
            }}
            onPool={() => turnTo({ kind: "pool", id: open.id })}
            onClose={close}
          />
        );
    } else if (open.kind === "notes") {
      const placed = all.find((item) => item.machine.id === open.id);
      dialog =
        placed === undefined ? null : (
          <NotesDialog
            i18n={i18n}
            machine={placed.machine}
            notes={machineNotes(i18n, placed, all, meId)}
            busy={refreshing.has(open.id)}
            onAction={(next) => act(open.id, next)}
            onRefresh={() => refresh(open.id)}
            onClose={close}
          />
        );
    } else if (open.kind === "person") {
      dialog = <PersonDialog i18n={i18n} api={api} onDone={reload} onClose={close} />;
    } else if (open.kind === "link") {
      dialog = <LinkDialog i18n={i18n} name={open.name} token={open.token} onClose={close} />;
    } else {
      const { ask } = open;
      dialog = (
        <TypedConfirm
          i18n={i18n}
          title={ask.title}
          body={ask.body}
          expected={ask.expected}
          busy={removing.has(ask.key)}
          problem={asked}
          onCancel={close}
          onConfirm={(typed) => {
            const at = here;
            const mark = (on: boolean): void =>
              setRemoving((current) => {
                const next = new Set(current);
                if (on) {
                  next.add(ask.key);
                } else {
                  next.delete(ask.key);
                }
                return next;
              });
            mark(true);
            setAsked(null);
            ask.run(typed).then(
              (left) => {
                mark(false);
                close();
                const steps = trail.current;
                const now = steps.at(-1);
                const leave = now === at ? ask.after : undefined;
                if (ask.keyStays || left.length > 0) {
                  setNotice({ path: leave ?? now ?? at, done: ask.done, left, keyStays: ask.keyStays });
                } else {
                  toast.success(ask.done);
                }
                if (leave !== undefined) {
                  if (steps.at(-2) === leave) {
                    history.back();
                  } else {
                    onPath(leave);
                  }
                }
                reload();
              },
              (error: unknown) => {
                mark(false);
                setAsked(problemText(i18n, error));
                reload();
              },
            );
          }}
        />
      );
    }
  }

  return (
    <section className="adm-page" ref={page}>
      <Topbar
        i18n={i18n}
        title={titleOf(i18n, route, overview, all)}
        back={back}
        action={action}
        onToggleSidebar={onToggleSidebar}
      />
      {detail ? null : <Tabs i18n={i18n} route={route} dots={dots} />}
      {notice === null ? null : (
        <div className="adm-notice" role="status">
          <div>
            <p>{notice.done}</p>
            {notice.left.length === 0 ? null : (
              <p className="tone-warn">{i18n.t("admin.leftovers", { names: notice.left.join(", ") })}</p>
            )}
            {notice.keyStays ? <p className="muted">{i18n.t("admin.keyStays")}</p> : null}
          </div>
          <button type="button" className="btn btn-ghost btn-xs" onClick={() => setNotice(null)}>
            {i18n.t("admin.close")}
          </button>
        </div>
      )}
      <div
        className="adm-scroll"
        ref={scroller}
        aria-busy={overview === null && problem === null}
        onScroll={(event) => places.current.set(here, event.currentTarget.scrollTop)}
      >
        {ctx === null ? (
          problem !== null ? (
            <div className="adm-body">
              <ProblemNote problem={problem}>
                <button type="button" className="btn btn-outline btn-xs" onClick={reload}>
                  <RefreshCw className="icon-xs" />
                  {i18n.t("admin.again")}
                </button>
              </ProblemNote>
            </div>
          ) : slow ? (
            <p className="adm-note adm-wait" role="status">
              <LoaderCircle className="icon-sm spin" />
              {i18n.t("admin.loading")}
            </p>
          ) : null
        ) : (
          <main className="adm-body">
            <Page ctx={ctx} route={route} query={query} onQuery={setQuery} />
          </main>
        )}
      </div>
      {dialog}
    </section>
  );
}
