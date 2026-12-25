import type { AccountList, AccountRemoval, GrantSummary } from "@apex-hub/protocol";
import {
  type I18n,
  Popover,
  type Problem,
  ProblemNote,
  problemLine,
  problemText,
  Radio,
  RadioGroup,
  type TellFailure,
  Tip,
  useLater,
  WaitIcon,
} from "@apex-hub/web-kit";
import {
  ChevronDown,
  ChevronUp,
  CircleAlert,
  Clock,
  Gauge,
  KeyRound,
  LoaderCircle,
  PanelLeft,
  Pencil,
  Plus,
  Search,
  Server,
  Trash2,
  TriangleAlert,
  Users,
} from "lucide-react";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { AddAccountDialog } from "./add-account";
import { MachinePicker } from "./machine-picker";
import {
  endDay,
  FILTERS,
  type Filter,
  intervalText,
  matches,
  PAGE_SIZE,
  pageItems,
  resetMoment,
} from "./page-view";
import type { AccountsPort } from "./port";
import { type AccountRow, accountRows, span, summarize, type WindowView } from "./view";

export interface AccountsPageProps {
  readonly i18n: I18n;
  readonly list: AccountList | null;
  readonly grants: readonly GrantSummary[] | null;
  readonly now: number;
  readonly port: AccountsPort;
  readonly onFailed: TellFailure;
  readonly onToggleSidebar: () => void;
  readonly onAddMachine?: () => void;
  readonly pollMs?: number;
  readonly preselected?: ReadonlySet<string>;
  readonly back?: ReactNode;
}

const ARM_MS = 4000;
const NO_ACCOUNTS: AccountList["accounts"] = [];

function Meter({
  i18n,
  window,
  empty,
  emptyHint,
}: {
  readonly i18n: I18n;
  readonly window: WindowView | null;
  readonly empty: string;
  readonly emptyHint?: string;
}) {
  if (window === null) {
    return (
      <Tip label={emptyHint}>
        <span className="muted nowrap">{empty}</span>
      </Tip>
    );
  }
  if (window.percent === null) {
    return <span className="muted">{window.note ?? i18n.t("accounts.meter.none")}</span>;
  }
  return (
    <>
      <div className="acc-meter" data-level={window.level}>
        <div
          className="acc-track"
          role="progressbar"
          aria-valuenow={window.bar}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-label={i18n.t("accounts.meter.label", { window: window.label })}
        >
          <span className="acc-fill" style={{ width: `${window.bar}%` }} />
        </div>
        <span className="acc-pct">{i18n.t("accounts.percent", { n: window.percent })}</span>
      </div>
      {window.note === null ? null : <div className="acc-sub">{window.note}</div>}
    </>
  );
}

function Measured({
  i18n,
  row,
  now,
  probing,
}: {
  readonly i18n: I18n;
  readonly row: AccountRow;
  readonly now: number;
  readonly probing: boolean;
}) {
  if (row.problem !== null) {
    return (
      <>
        <span className="acc-badge" data-tone="alert">
          <TriangleAlert className="icon-xs" />
          {i18n.t("accounts.measured.problem")}
        </span>
        <div className="acc-sub acc-problem">{problemLine(row.problem)}</div>
      </>
    );
  }
  if (row.measuredAt !== null) {
    const age = now - row.measuredAt;
    return (
      <span className="muted">
        {age < 60_000
          ? i18n.t("accounts.measured.now")
          : i18n.t("accounts.measured.ago", { time: span(i18n, age) })}
      </span>
    );
  }
  if (row.expired) {
    return <span className="muted">{i18n.t("accounts.measured.expired")}</span>;
  }
  return (
    <span className="muted">{i18n.t(probing ? "accounts.measured.waiting" : "accounts.measured.none")}</span>
  );
}

function TokenBadge({ i18n, row }: { readonly i18n: I18n; readonly row: AccountRow }) {
  const { days, endsAt, level } = row.lifetime;
  return (
    <Tip label={i18n.t("accounts.token.title", { day: endDay(i18n, endsAt) })}>
      <span className="acc-badge" data-tone={level === "ok" ? undefined : level}>
        {row.expired
          ? i18n.t("accounts.token.expired")
          : i18n.t(days === 1 ? "accounts.token.left.one" : "accounts.token.left.other", { days })}
      </span>
    </Tip>
  );
}

function MachineEditor({
  i18n,
  row,
  grants,
  onCopies,
  close,
}: {
  readonly i18n: I18n;
  readonly row: AccountRow;
  readonly grants: readonly GrantSummary[];
  readonly onCopies: (grantIds: readonly string[]) => Promise<void>;
  readonly close: (refocus: boolean) => void;
}) {
  const [chosen, setChosen] = useState<ReadonlySet<string>>(
    () => new Set(row.account.copies.filter((copy) => copy.state === "written").map((copy) => copy.grantId)),
  );
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  return (
    <div className="acc-pop-body">
      <MachinePicker i18n={i18n} grants={grants} chosen={chosen} onChange={setChosen} />
      {chosen.size === 0 ? (
        <small className="acc-hint-line" data-tone="bad">
          {i18n.t("accounts.pickMachine")}
        </small>
      ) : null}
      <ProblemNote problem={problem} trying={busy} />
      <button
        type="button"
        className="btn btn-outline"
        disabled={busy || chosen.size === 0}
        onClick={() => {
          setBusy(true);
          setProblem(null);
          onCopies([...chosen]).then(
            () => {
              setBusy(false);
              close(true);
            },
            (error: unknown) => {
              setBusy(false);
              setProblem(problemText(i18n, error));
            },
          );
        }}
      >
        <WaitIcon busy={busy} icon={Server} />
        {i18n.t("accounts.saveMachines")}
      </button>
    </div>
  );
}

function Machines({
  i18n,
  row,
  grants,
  onCopies,
}: {
  readonly i18n: I18n;
  readonly row: AccountRow;
  readonly grants: readonly GrantSummary[];
  readonly onCopies: (grantIds: readonly string[]) => Promise<void>;
}) {
  const copies = row.account.copies;
  return (
    <div className="acc-copies">
      {copies.length === 0 ? <span className="muted">{i18n.t("accounts.machines.none")}</span> : null}
      {copies.map((copy) => (
        <Tip
          label={`${copy.machineName} · ${copy.osUser} · ${i18n.t(`accounts.copy.${copy.state}`)}`}
          key={copy.grantId}
        >
          <span className="acc-chip" data-state={copy.state}>
            <Server className="icon-xs" />
            {copy.machineName}
            {copy.state === "written" ? null : <small>{i18n.t(`accounts.copy.${copy.state}`)}</small>}
          </span>
        </Tip>
      ))}
      {grants.length === 0 ? null : (
        <Popover
          className="btn btn-ghost btn-icon acc-edit"
          panelClassName="menu acc-pop"
          label={i18n.t("accounts.machines.edit")}
          title={i18n.t("accounts.machines.edit")}
          align="end"
          panel={(close) => (
            <MachineEditor i18n={i18n} row={row} grants={grants} onCopies={onCopies} close={close} />
          )}
        >
          <Pencil className="icon-sm" />
        </Popover>
      )}
    </div>
  );
}

function DeleteButton({
  i18n,
  name,
  onDelete,
}: {
  readonly i18n: I18n;
  readonly name: string;
  readonly onDelete: () => void;
}) {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!armed) {
      return;
    }
    const timer = setTimeout(() => setArmed(false), ARM_MS);
    return () => clearTimeout(timer);
  }, [armed]);
  return (
    <Tip label={`${i18n.t("accounts.delete")} · ${i18n.t("accounts.deleteHint")}`}>
      <button
        type="button"
        className="btn btn-ghost acc-del"
        data-armed={armed || undefined}
        aria-label={i18n.t("accounts.deleteNamed", { name })}
        onClick={() => {
          if (armed) {
            setArmed(false);
            onDelete();
          } else {
            setArmed(true);
          }
        }}
      >
        <Trash2 className="icon-sm" />
        {armed ? <span>{i18n.t("accounts.sure")}</span> : null}
      </button>
    </Tip>
  );
}

function Row({
  i18n,
  row,
  count,
  now,
  probing,
  grants,
  onMove,
  onCopies,
  onDelete,
}: {
  readonly i18n: I18n;
  readonly row: AccountRow;
  readonly count: number;
  readonly now: number;
  readonly probing: boolean;
  readonly grants: readonly GrantSummary[];
  readonly onMove: (step: -1 | 1) => void;
  readonly onCopies: (grantIds: readonly string[]) => Promise<void>;
  readonly onDelete: () => void;
}) {
  const name = row.account.label;
  return (
    <tr data-account={row.account.id} data-expired={row.expired || undefined}>
      <td>
        <div className="acc-who">
          <div className="acc-order">
            <Tip label={i18n.t("accounts.up")}>
              <button
                type="button"
                className="btn btn-ghost btn-icon"
                aria-label={i18n.t("accounts.upNamed", { name })}
                disabled={row.rank === 1}
                onClick={() => onMove(-1)}
              >
                <ChevronUp className="icon-sm" />
              </button>
            </Tip>
            <Tip label={i18n.t("accounts.rank", { rank: row.rank })}>
              <span className="acc-pos">{row.rank}</span>
            </Tip>
            <Tip label={i18n.t("accounts.down")}>
              <button
                type="button"
                className="btn btn-ghost btn-icon"
                aria-label={i18n.t("accounts.downNamed", { name })}
                disabled={row.rank === count}
                onClick={() => onMove(1)}
              >
                <ChevronDown className="icon-sm" />
              </button>
            </Tip>
          </div>
          <span className="acc-avatar" aria-hidden="true">
            {row.initials}
          </span>
          <div className="acc-id">
            <div className="acc-name">{name}</div>
            {row.hint === null ? null : <div className="acc-hint">{row.hint}</div>}
            {row.blockedUntil === null ? null : (
              <span className="acc-badge acc-limit" data-tone="bad">
                {i18n.t("accounts.blocked", { when: resetMoment(i18n, row.blockedUntil) })}
              </span>
            )}
          </div>
        </div>
      </td>
      <td className="acc-col" data-label={i18n.t("accounts.col.five")}>
        {row.measured ? (
          <Meter
            i18n={i18n}
            window={row.fiveHour}
            empty={i18n.t("accounts.meter.closed")}
            emptyHint={i18n.t("accounts.meter.closedHint")}
          />
        ) : (
          <span className="muted">—</span>
        )}
      </td>
      <td className="acc-col" data-label={i18n.t("accounts.col.seven")}>
        {row.measured ? (
          <>
            <Meter i18n={i18n} window={row.sevenDay} empty="—" />
            {row.extras.map((extra) => (
              <div key={extra.key} className="acc-sub">
                {extra.label}:{" "}
                {extra.percent === null ? "—" : i18n.t("accounts.percent", { n: extra.percent })}
              </div>
            ))}
          </>
        ) : (
          <span className="muted">—</span>
        )}
      </td>
      <td className="acc-when" data-label={i18n.t("accounts.col.measured")}>
        <Measured i18n={i18n} row={row} now={now} probing={probing} />
      </td>
      <td className="acc-where" data-label={i18n.t("accounts.col.machines")}>
        <Machines i18n={i18n} row={row} grants={grants} onCopies={onCopies} />
      </td>
      <td className="acc-life" data-label={i18n.t("accounts.col.token")}>
        <TokenBadge i18n={i18n} row={row} />
      </td>
      <td className="acc-act">
        <DeleteButton i18n={i18n} name={name} onDelete={onDelete} />
      </td>
    </tr>
  );
}

function Stat({
  icon,
  label,
  value,
  hint,
  tone,
  onClick,
}: {
  readonly icon: ReactNode;
  readonly label: string;
  readonly value: number | null;
  readonly hint: string;
  readonly tone: string | undefined;
  readonly onClick: () => void;
}) {
  return (
    <button
      type="button"
      className="acc-stat"
      data-tone={value !== null && value > 0 ? tone : undefined}
      data-pending={value === null || undefined}
      onClick={onClick}
    >
      <span className="acc-stat-label">
        {icon}
        {label}
      </span>
      <strong>{value ?? 0}</strong>
      <small>{hint}</small>
    </button>
  );
}

function Pager({
  i18n,
  count,
  page,
  onPage,
}: {
  readonly i18n: I18n;
  readonly count: number;
  readonly page: number;
  readonly onPage: (page: number) => void;
}) {
  if (count <= 1) {
    return null;
  }
  return (
    <nav aria-label={i18n.t("accounts.pages")}>
      <ul className="acc-pager">
        <li>
          <button
            type="button"
            className="btn btn-ghost btn-icon"
            aria-label={i18n.t("accounts.prev")}
            disabled={page === 1}
            onClick={() => onPage(page - 1)}
          >
            ‹
          </button>
        </li>
        {pageItems(count, page).map((item) =>
          typeof item !== "number" ? (
            <li key={`gap-${item.after}`} className="acc-gap" aria-hidden="true">
              …
            </li>
          ) : (
            <li key={item}>
              <button
                type="button"
                className={item === page ? "btn btn-outline btn-icon" : "btn btn-ghost btn-icon"}
                aria-current={item === page ? "page" : undefined}
                onClick={() => onPage(item)}
              >
                {item}
              </button>
            </li>
          ),
        )}
        <li>
          <button
            type="button"
            className="btn btn-ghost btn-icon"
            aria-label={i18n.t("accounts.next")}
            disabled={page === count}
            onClick={() => onPage(page + 1)}
          >
            ›
          </button>
        </li>
      </ul>
    </nav>
  );
}

export function AccountsPage({
  i18n,
  list,
  grants,
  now,
  port,
  onFailed,
  onToggleSidebar,
  onAddMachine,
  pollMs = 1000,
  preselected,
  back = null,
}: AccountsPageProps) {
  const [filter, setFilter] = useState<Filter>("");
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(1);
  const [adding, setAdding] = useState(false);
  const [{ leftovers, running }, setRemoval] = useState<AccountRemoval>({ leftovers: [], running: 0 });
  const board = useRef<HTMLElement>(null);
  const accounts = list?.accounts;
  const rows = useMemo(() => accountRows(i18n, accounts ?? [], now), [i18n, accounts, now]);
  const hits = useMemo(
    () => rows.filter((row) => matches(row, filter, query, i18n.locale)),
    [rows, filter, query, i18n.locale],
  );
  const counts = summarize(rows);
  const unknown = list === null || (rows.length === 0 && grants === null);
  const loading = useLater(unknown);
  const waiting = unknown || loading;
  const pages = Math.max(1, Math.ceil(hits.length / PAGE_SIZE));
  const current = Math.min(page, pages);
  const shown = hits.slice((current - 1) * PAGE_SIZE, current * PAGE_SIZE);
  const probing = list?.probeEveryMs != null;
  const machines = grants ?? [];

  const choose = (next: Filter, scroll: boolean): void => {
    setFilter(next);
    setPage(1);
    if (scroll) {
      board.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  };
  const move = (accountId: string, step: -1 | 1): void => {
    const order = rows.map((row) => row.account.id);
    const from = order.indexOf(accountId);
    const to = from + step;
    if (from === -1 || to < 0 || to >= order.length) {
      return;
    }
    order.splice(from, 1);
    order.splice(to, 0, accountId);
    port.reorderAccounts(order).catch((error: unknown) => onFailed(i18n.t("accounts.did.reorder"), error));
  };
  const copies = (accountId: string) => (grantIds: readonly string[]) => port.setCopies(accountId, grantIds);
  const remove = (accountId: string, name: string): void => {
    port
      .removeAccount(accountId)
      .then(setRemoval, (error: unknown) => onFailed(i18n.t("accounts.did.delete", { name }), error));
  };
  const none = !waiting && rows.length === 0;
  const noMachine = grants?.length === 0;
  const first = hits.length === 0 ? 0 : (current - 1) * PAGE_SIZE + 1;
  const last = Math.min(current * PAGE_SIZE, hits.length);

  return (
    <section className="acc-page">
      <header className="topbar">
        <Tip label={i18n.t("accounts.menu")}>
          <button
            aria-label={i18n.t("accounts.menu")}
            type="button"
            className="btn btn-ghost btn-icon"
            onClick={onToggleSidebar}
          >
            <PanelLeft className="icon" />
          </button>
        </Tip>
        <span className="topbar-sep" />
        {back}
        <div className="topbar-main">
          <h1 className="topbar-title">{i18n.t("accounts.title")}</h1>
        </div>
        <div className="topbar-actions">
          <button type="button" className="btn btn-outline" onClick={() => setAdding(true)}>
            <Plus className="icon-sm" />
            {i18n.t("accounts.add")}
          </button>
        </div>
      </header>
      <div className="acc-body">
        <div className="acc-main">
          <div className="acc-intro">
            <h2>{i18n.t("accounts.heading")}</h2>
            <p>{i18n.t("accounts.lead")}</p>
          </div>
          {none ? (
            <div className="acc-empty acc-first">
              <figure>
                <KeyRound className="icon" />
              </figure>
              <h3>{i18n.t("accounts.empty.title")}</h3>
              <p>{i18n.t(noMachine ? "accounts.empty.noMachine" : "accounts.empty.body")}</p>
              {noMachine && onAddMachine === undefined ? null : (
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={noMachine ? onAddMachine : () => setAdding(true)}
                >
                  <Plus className="icon-sm" />
                  {i18n.t(noMachine ? "accounts.addMachine" : "accounts.add")}
                </button>
              )}
            </div>
          ) : null}
          <div className="acc-stats" hidden={none || waiting}>
            <Stat
              icon={<Users className="icon-sm acc-stat-ic" />}
              label={i18n.t("accounts.stat.total")}
              value={waiting ? null : counts.total}
              hint={
                waiting
                  ? i18n.t("accounts.stat.totalPoll", { interval: intervalText(i18n, 600_000) })
                  : list?.probeEveryMs == null
                    ? i18n.t("accounts.stat.totalTurns")
                    : i18n.t("accounts.stat.totalPoll", { interval: intervalText(i18n, list.probeEveryMs) })
              }
              tone={undefined}
              onClick={() => choose("", true)}
            />
            <Stat
              icon={<Gauge className="icon-sm acc-stat-ic" />}
              label={i18n.t("accounts.stat.hot")}
              value={waiting ? null : counts.hot}
              hint={i18n.t("accounts.stat.hotHint")}
              tone="bad"
              onClick={() => choose("hot", true)}
            />
            <Stat
              icon={<CircleAlert className="icon-sm acc-stat-ic" />}
              label={i18n.t("accounts.stat.failed")}
              value={waiting ? null : counts.failed}
              hint={i18n.t("accounts.stat.failedHint")}
              tone="alert"
              onClick={() => choose("failed", true)}
            />
            <Stat
              icon={<Clock className="icon-sm acc-stat-ic" />}
              label={i18n.t("accounts.stat.expiring")}
              value={waiting ? null : counts.expiring}
              hint={i18n.t("accounts.stat.expiringHint")}
              tone="warn"
              onClick={() => choose("expiring", true)}
            />
          </div>
          {leftovers.length === 0 ? null : (
            <p className="acc-note tone-warn" role="status">
              <CircleAlert className="icon-sm" />
              {i18n.t("accounts.leftovers", { names: leftovers.join(", ") })}
            </p>
          )}
          {running === 0 ? null : (
            <p className="acc-note" role="status">
              <Clock className="icon-sm" />
              {i18n.t(running === 1 ? "accounts.running.one" : "accounts.running.other", { n: running })}
            </p>
          )}
          <section
            ref={board}
            className="acc-board"
            hidden={none || (waiting && !loading)}
            aria-label={i18n.t("accounts.board")}
          >
            <div className="acc-toolbar">
              <RadioGroup
                className="acc-seg"
                aria-label={i18n.t("accounts.filter")}
                value={filter}
                onValueChange={(value) => {
                  const next = FILTERS.find((candidate) => candidate === value);
                  if (next !== undefined) {
                    choose(next, false);
                  }
                }}
              >
                {FILTERS.map((value) => (
                  <Radio key={value === "" ? "all" : value} value={value} look="plain" className="acc-opt">
                    {i18n.t(value === "" ? "accounts.filter.all" : `accounts.filter.${value}`)}
                  </Radio>
                ))}
              </RadioGroup>
              <label className="acc-search">
                <Search className="icon-sm acc-search-ic" />
                <input
                  type="search"
                  className="input"
                  placeholder={i18n.t("accounts.search")}
                  aria-label={i18n.t("accounts.searchLabel")}
                  value={query}
                  onChange={(event) => {
                    setQuery(event.target.value);
                    setPage(1);
                  }}
                />
              </label>
            </div>
            <div className="acc-frame">
              <div className="acc-scroll">
                <table className="acc-table">
                  <colgroup>
                    <col />
                    <col className="acc-w-bar" />
                    <col className="acc-w-bar" />
                    <col className="acc-w-time" />
                    <col className="acc-w-machines" />
                    <col className="acc-w-token" />
                    <col className="acc-w-act" />
                  </colgroup>
                  <thead>
                    <tr>
                      <th>{i18n.t("accounts.col.account")}</th>
                      <th>{i18n.t("accounts.col.five")}</th>
                      <th>{i18n.t("accounts.col.seven")}</th>
                      <th>{i18n.t("accounts.col.measured")}</th>
                      <th>{i18n.t("accounts.col.machines")}</th>
                      <th>{i18n.t("accounts.col.token")}</th>
                      <th className="acc-act">
                        <span className="sr-only">{i18n.t("accounts.col.actions")}</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {(waiting ? [] : shown).map((row) => (
                      <Row
                        key={row.account.id}
                        i18n={i18n}
                        row={row}
                        count={rows.length}
                        now={now}
                        probing={probing}
                        grants={machines}
                        onMove={(step) => move(row.account.id, step)}
                        onCopies={copies(row.account.id)}
                        onDelete={() => remove(row.account.id, row.account.label)}
                      />
                    ))}
                    {(!waiting && shown.length > 0) || (waiting && !loading) ? null : (
                      <tr className="acc-none">
                        <td colSpan={7}>
                          {loading ? (
                            <p className="acc-note" role="status">
                              <LoaderCircle className="icon-sm spin" />
                              {i18n.t("accounts.loading")}
                            </p>
                          ) : (
                            <div className="acc-empty">
                              <figure>
                                <KeyRound className="icon" />
                              </figure>
                              <h3>{i18n.t("accounts.nomatch.title")}</h3>
                              <p>{i18n.t("accounts.nomatch.body")}</p>
                            </div>
                          )}
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
            <div className="acc-foot" hidden={waiting}>
              <p>
                {rows.length === 0
                  ? ""
                  : i18n.t(hits.length === 1 ? "accounts.count.one" : "accounts.count.other", {
                      first,
                      last,
                      count: hits.length,
                    })}
              </p>
              <Pager i18n={i18n} count={pages} page={current} onPage={setPage} />
            </div>
          </section>
        </div>
      </div>
      {adding && grants !== null ? (
        <AddAccountDialog
          i18n={i18n}
          grants={machines}
          accounts={list?.accounts ?? NO_ACCOUNTS}
          measures={probing}
          port={port}
          onClose={() => setAdding(false)}
          pollMs={pollMs}
          {...(preselected === undefined ? {} : { preselected })}
          {...(onAddMachine === undefined
            ? {}
            : {
                onAddMachine: () => {
                  setAdding(false);
                  onAddMachine();
                },
              })}
        />
      ) : null}
    </section>
  );
}
