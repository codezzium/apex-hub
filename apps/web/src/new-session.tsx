import {
  ACCOUNT_MODE_AUTO,
  ACCOUNT_MODE_MACHINE,
  type AccountList,
  type FolderListing,
  type GrantSummary,
} from "@apex-hub/protocol";
import { type AccountRow, accountRows } from "@apex-hub/web-accounts";
import {
  type I18n,
  type Problem,
  ProblemNote,
  problemText,
  SelectBox,
  type SelectOption,
  Tip,
  useLater,
  WaitIcon,
} from "@apex-hub/web-kit";
import type { HubStore } from "@apex-hub/web-store";
import {
  ArrowUp,
  ChevronRight,
  Eye,
  EyeOff,
  Folder,
  FolderOpen,
  History,
  House,
  LoaderCircle,
  RefreshCw,
  Server,
  SquarePen,
} from "lucide-react";
import {
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { watchEscape } from "./escape";
import { PlainTop } from "./first-steps";
import { crumbsOf, filterFolders, isPathInput, joinPath, parentOf, recentFolders, shown } from "./folders";
import type { PastPlace } from "./past-dialog";

type Browse =
  | { readonly kind: "idle" }
  | { readonly kind: "loading"; readonly path: string }
  | { readonly kind: "failed"; readonly path: string; readonly problem: Problem };

export interface NewSessionProps {
  readonly i18n: I18n;
  readonly store: HubStore;
  readonly grants: readonly GrantSummary[] | null;
  readonly away?: boolean;
  readonly onCreated: (sessionId: string) => void;
  readonly onCancel: () => void;
  readonly onMachines?: () => void;
  readonly onPast?: (place: PastPlace) => void;
  readonly onToggleSidebar?: () => void;
  readonly accounts?: AccountList | null;
  readonly now?: number;
}

interface AccountChoice {
  readonly value: string;
  readonly label: string;
  readonly note: string;
  readonly limited: boolean;
}

function usage(i18n: I18n, row: AccountRow, now: number): string {
  if (row.blockedUntil !== null && row.blockedUntil > now) {
    return i18n.t("app.new.accountLimited");
  }
  const parts = [row.fiveHour, row.sevenDay]
    .filter((window) => window !== null && window.percent !== null)
    .map((window) => i18n.t("app.new.accountUsed", { window: window?.label ?? "", n: window?.percent ?? 0 }));
  return parts.join(" · ");
}

export function NewSession({
  i18n,
  store,
  grants,
  away = false,
  onCreated,
  onCancel,
  onMachines,
  onPast,
  onToggleSidebar,
  accounts = null,
  now = Date.now(),
}: NewSessionProps) {
  const [picked, setPicked] = useState("");
  const grant = grants?.find((entry) => entry.id === picked) ?? grants?.[0];
  const grantId = grant?.id ?? "";
  const [cwd, setCwd] = useState("~");
  const [listing, setListing] = useState<FolderListing | null>(null);
  const [homes, setHomes] = useState<ReadonlyMap<string, string>>(new Map());
  const [browsing, setBrowsing] = useState(false);
  const [browse, setBrowse] = useState<Browse>({ kind: "idle" });
  const [filter, setFilter] = useState("");
  const [hidden, setHidden] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [accountMode, setAccountMode] = useState<string>(ACCOUNT_MODE_AUTO);
  const [title, setTitle] = useState("");
  const slowGrants = useLater(grants === null);
  const slowFolders = useLater(browse.kind === "loading");
  const cache = useRef(new Map<string, FolderListing>());
  const asked = useRef(0);
  const filterBox = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const trail = useRef<HTMLElement>(null);
  const panel = useRef<HTMLElement>(null);

  const open = useCallback(
    (target: string, follow: boolean) => {
      if (grantId === "") {
        return;
      }
      const key = `${grantId}\u0000${target}`;
      const ticket = ++asked.current;
      const apply = (found: FolderListing): void => {
        cache.current.set(key, found);
        cache.current.set(`${grantId}\u0000${found.path}`, found);
        setHomes((current) =>
          current.get(grantId) === found.home ? current : new Map(current).set(grantId, found.home),
        );
        if (ticket !== asked.current) {
          return;
        }
        setBrowse({ kind: "idle" });
        setListing(found);
        if (follow && (found.status === "ok" || found.status === "moved")) {
          setCwd(found.path);
        }
      };
      const known = cache.current.get(key);
      if (known !== undefined) {
        apply(known);
        return;
      }
      setBrowse({ kind: "loading", path: target });
      store.folders(grantId, target).then(apply, (error: unknown) => {
        if (ticket === asked.current) {
          setBrowse({ kind: "failed", path: target, problem: problemText(i18n, error) });
        }
      });
    },
    [i18n, store, grantId],
  );
  const opener = useRef(open);
  opener.current = open;

  useEffect(() => {
    if (grantId === "") {
      return;
    }
    setCwd("~");
    setListing(null);
    setFilter("");
    opener.current("~", false);
  }, [grantId]);

  const leave = useRef(onCancel);
  leave.current = browsing ? () => setBrowsing(false) : onCancel;
  useEffect(
    () =>
      watchEscape(".ns-name", () => {
        leave.current();
        return true;
      }),
    [],
  );

  const home = homes.get(grantId) ?? null;
  const resolved = cwd === "~" && home !== null ? home : cwd;
  const accountChoices = useMemo((): readonly AccountChoice[] => {
    if (accounts === null || grantId === "") {
      return [];
    }
    const rows = accountRows(i18n, accounts.accounts, now).filter((row) =>
      row.account.copies.some((copy) => copy.grantId === grantId && copy.state === "written"),
    );
    const choices: AccountChoice[] = rows.map((row) => ({
      value: row.account.id,
      label: row.account.label,
      note: usage(i18n, row, now),
      limited: row.blockedUntil !== null && row.blockedUntil > now,
    }));
    if (accounts.soleGrants.includes(grantId)) {
      choices.push({
        value: ACCOUNT_MODE_MACHINE,
        label: i18n.t("app.new.accountMachine"),
        note: "",
        limited: false,
      });
    }
    return choices;
  }, [accounts, grantId, i18n, now]);
  const accountOptions = useMemo(
    (): readonly SelectOption[] => [
      {
        value: ACCOUNT_MODE_AUTO,
        label: i18n.t("app.new.accountAuto"),
        note: i18n.t("app.new.accountAutoNote"),
      },
      ...accountChoices.map(
        (choice): SelectOption => ({
          value: choice.value,
          label: choice.label,
          note: choice.note,
          ...(choice.limited ? { tone: "bad" as const } : {}),
        }),
      ),
    ],
    [accountChoices, i18n],
  );
  const machineOptions = useMemo(
    (): readonly SelectOption[] =>
      (grants ?? []).map((grant) => ({
        value: grant.id,
        label: `${grant.machineName} · ${grant.osUser}`,
        icon: <Server className="icon-sm ns-icon" />,
      })),
    [grants],
  );
  const accountPicked =
    accountMode === ACCOUNT_MODE_AUTO || accountChoices.some((choice) => choice.value === accountMode)
      ? accountMode
      : ACCOUNT_MODE_AUTO;
  const recents = useMemo(
    () => (grantId === "" ? [] : recentFolders(store.getSnapshot().sessions.values(), grantId)),
    [store, grantId],
  );
  const visible = useMemo(
    () => (listing === null ? [] : filterFolders(listing.folders, isPathInput(filter) ? "" : filter, hidden)),
    [listing, filter, hidden],
  );
  const hiddenCount = useMemo(
    () => (listing === null ? 0 : listing.folders.filter((name) => name.startsWith(".")).length),
    [listing],
  );

  const go = (target: string): void => {
    setFilter("");
    open(target, true);
    if (matchMedia("(pointer: fine)").matches) {
      filterBox.current?.focus({ preventScroll: true });
    }
  };

  const shownPath = listing?.path;
  useEffect(() => {
    const box = trail.current;
    if (box !== null && shownPath !== undefined) {
      box.scrollLeft = box.scrollWidth;
    }
  }, [shownPath]);

  const startBrowsing = (): void => {
    setBrowsing(true);
    const here = cwd === "~" ? "~" : cwd;
    if (listing === null || listing.path !== resolved) {
      open(here, false);
    }
    requestAnimationFrame(() => {
      panel.current?.scrollIntoView({ block: "nearest" });
      if (matchMedia("(pointer: fine)").matches) {
        filterBox.current?.focus({ preventScroll: true });
      }
    });
  };

  const onFilterKey = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === "Enter") {
      event.preventDefault();
      const typed = filter.trim();
      if (isPathInput(typed)) {
        go(typed);
      } else if (visible[0] !== undefined && listing !== null) {
        go(joinPath(listing.path, visible[0]));
      }
    } else if (event.key === "ArrowDown") {
      event.preventDefault();
      list.current?.querySelector<HTMLButtonElement>("button")?.focus();
    } else if (event.key === "Backspace" && filter === "" && listing !== null) {
      const up = parentOf(listing.path);
      if (up !== null) {
        event.preventDefault();
        go(up);
      }
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      if (filter !== "") {
        setFilter("");
      } else {
        setBrowsing(false);
      }
    }
  };

  const onListKey = (event: KeyboardEvent<HTMLUListElement>): void => {
    const buttons = [...(list.current?.querySelectorAll<HTMLButtonElement>("button") ?? [])];
    const at = buttons.findIndex((button) => button.isSameNode(document.activeElement));
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const next = at + (event.key === "ArrowDown" ? 1 : -1);
      if (next < 0) {
        filterBox.current?.focus();
      } else {
        buttons[Math.min(next, buttons.length - 1)]?.focus();
      }
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      setBrowsing(false);
    }
  };

  const submit = (event: FormEvent): void => {
    event.preventDefault();
    if (grantId === "" || busy) {
      return;
    }
    setBusy(true);
    setProblem(null);
    const name = title.trim();
    store
      .create({
        grantId,
        cwd: resolved,
        ...(name === "" ? {} : { title: name }),
        ...(accountPicked === ACCOUNT_MODE_AUTO ? {} : { accountMode: accountPicked }),
      })
      .then(
        (session) => onCreated(session.id),
        (error: unknown) => {
          setBusy(false);
          setProblem(problemText(i18n, error));
        },
      );
  };

  if (grants === null || slowGrants) {
    return (
      <section className="ns-page" aria-busy="true">
        <PlainTop i18n={i18n} title={i18n.t("app.new.title")} onToggleSidebar={onToggleSidebar} />
        {away ? (
          <div className="ns-wait" role="status">
            <p>{i18n.t("app.new.waiting")}</p>
          </div>
        ) : slowGrants ? (
          <div className="ns-wait" role="status" aria-label={i18n.t("app.new.loading")}>
            <LoaderCircle className="icon spin" />
          </div>
        ) : null}
      </section>
    );
  }

  const loading = browse.kind === "loading";
  const crumbs = listing === null ? [] : crumbsOf(listing.path, home);
  const up = listing === null ? null : parentOf(listing.path);
  let note: ReactNode = null;
  if (browse.kind === "failed") {
    note = (
      <ProblemNote problem={browse.problem}>
        <div className="ns-ways">
          <button
            type="button"
            className="btn btn-outline btn-xs ns-retry"
            onClick={() => open(browse.path, true)}
          >
            <RefreshCw className="icon-xs" />
            {i18n.t("app.new.retry")}
          </button>
          {onMachines === undefined ||
          (browse.problem.key?.startsWith("machine_") !== true &&
            browse.problem.key !== "user_unchecked") ? null : (
            <button type="button" className="btn btn-outline btn-xs" onClick={onMachines}>
              <Server className="icon-xs" />
              {i18n.t("app.new.machines")}
            </button>
          )}
        </div>
      </ProblemNote>
    );
  } else if (listing !== null && listing.status === "denied") {
    note = (
      <ProblemNote
        problem={{
          why: i18n.t("app.new.denied", {
            user: grant?.osUser ?? "",
            folder: shown(listing.path, home),
            current: shown(resolved, home),
          }),
        }}
      />
    );
  } else if (listing !== null && listing.status === "missing") {
    note = <div className="ns-state">{i18n.t("app.new.missing")}</div>;
  } else if (listing !== null && visible.length === 0) {
    note = (
      <div className="ns-state">
        {i18n.t(filter.trim() !== "" && !isPathInput(filter) ? "app.new.noMatch" : "app.new.empty")}
      </div>
    );
  }

  return (
    <section className="ns-page">
      <PlainTop i18n={i18n} title={i18n.t("app.new.title")} onToggleSidebar={onToggleSidebar} />
      <div className="ns-scroll">
        <form className="ns-card" onSubmit={submit}>
          <div className="field">
            <span id="ns-machine-label">{i18n.t("app.new.machine")}</span>
            <SelectBox
              labelledBy="ns-machine-label"
              value={grantId === "" ? null : grantId}
              onChange={(next) => {
                setPicked(next);
                setProblem(null);
              }}
              options={machineOptions}
            />
          </div>

          <div className="ns-pair">
            <div className="field">
              <span id="ns-account-label">{i18n.t("app.new.account")}</span>
              <SelectBox
                labelledBy="ns-account-label"
                value={accountPicked}
                disabled={grantId === ""}
                onChange={setAccountMode}
                options={accountOptions}
              />
            </div>
            <label className="field">
              <span>
                {i18n.t("app.new.name")} <small className="ns-opt">{i18n.t("app.new.optional")}</small>
              </span>
              <input
                className="input ns-name"
                value={title}
                maxLength={200}
                placeholder={i18n.t("app.new.namePlaceholder")}
                autoComplete="off"
                onChange={(event) => setTitle(event.target.value)}
              />
            </label>
          </div>

          <div className="field">
            <span>{i18n.t("app.new.folder")}</span>
            <div className="ns-folder">
              {cwd === "~" ? <House className="icon-sm" /> : <FolderOpen className="icon-sm" />}
              <Tip label={resolved}>
                <span className="ns-path mono">{shown(resolved, home)}</span>
              </Tip>
              {cwd === "~" || resolved === home ? (
                <span className="ns-tag">{i18n.t("app.new.home")}</span>
              ) : null}
              <button
                type="button"
                className="btn btn-outline ns-change"
                aria-expanded={browsing}
                disabled={grantId === ""}
                onClick={() => (browsing ? setBrowsing(false) : startBrowsing())}
              >
                {i18n.t(browsing ? "app.new.done" : "app.new.change")}
              </button>
            </div>
            {onPast === undefined || grant === undefined ? null : (
              <button
                type="button"
                className="btn btn-ghost btn-sm ns-past"
                onClick={() => onPast({ grantId: grant.id, folder: resolved, machine: grant.machineName })}
              >
                <History className="icon-sm" />
                {i18n.t("app.new.past")}
              </button>
            )}
          </div>

          {browsing ? (
            <section ref={panel} className="ns-browser" aria-label={i18n.t("app.new.browse")}>
              <div className="ns-bar">
                <Tip label={i18n.t("app.new.up")}>
                  <button
                    type="button"
                    className="btn btn-ghost btn-icon"
                    aria-label={i18n.t("app.new.up")}
                    disabled={up === null || loading}
                    onClick={() => up !== null && go(up)}
                  >
                    <ArrowUp className="icon-sm" />
                  </button>
                </Tip>
                <nav ref={trail} className="ns-crumbs" aria-label={i18n.t("app.new.where")}>
                  {crumbs.map((crumb, index) => (
                    <span key={crumb.path} className="ns-crumb">
                      {index > 0 ? <ChevronRight className="icon-xs" aria-hidden="true" /> : null}
                      <button
                        type="button"
                        className="ns-crumb-btn"
                        aria-current={index === crumbs.length - 1 ? "location" : undefined}
                        onClick={() => go(crumb.path)}
                      >
                        {crumb.label}
                      </button>
                    </span>
                  ))}
                </nav>
                <Tip label={i18n.t("app.new.goHome")}>
                  <button
                    type="button"
                    className="btn btn-ghost btn-icon"
                    aria-label={i18n.t("app.new.goHome")}
                    onClick={() => go("~")}
                  >
                    <House className="icon-sm" />
                  </button>
                </Tip>
                <Tip label={i18n.t(hidden ? "app.new.hideHidden" : "app.new.showHidden", { n: hiddenCount })}>
                  <button
                    type="button"
                    className="btn btn-ghost btn-icon"
                    aria-label={i18n.t(hidden ? "app.new.hideHidden" : "app.new.showHidden", {
                      n: hiddenCount,
                    })}
                    aria-pressed={hidden}
                    onClick={() => setHidden((value) => !value)}
                  >
                    {hidden ? <EyeOff className="icon-sm" /> : <Eye className="icon-sm" />}
                  </button>
                </Tip>
              </div>
              <input
                ref={filterBox}
                className="input ns-filter"
                value={filter}
                placeholder={i18n.t("app.new.filter")}
                aria-label={i18n.t("app.new.filter")}
                spellCheck={false}
                autoComplete="off"
                autoCapitalize="off"
                enterKeyHint="go"
                onChange={(event) => setFilter(event.target.value)}
                onKeyDown={onFilterKey}
              />
              {recents.length > 0 && filter === "" ? (
                <nav className="ns-recents" aria-label={i18n.t("app.new.recent")}>
                  {recents.map((path) => (
                    <Tip label={path} key={path}>
                      <button type="button" className="ns-chip mono" onClick={() => go(path)}>
                        {shown(path, home)}
                      </button>
                    </Tip>
                  ))}
                </nav>
              ) : null}
              <div className="ns-list-box" data-loading={loading || undefined}>
                {listing !== null && listing.status === "moved" ? (
                  <div className="ns-state ns-moved">{i18n.t("app.new.moved")}</div>
                ) : null}
                {note}
                <ul ref={list} className="ns-list" onKeyDown={onListKey}>
                  {visible.map((name) => (
                    <li key={name}>
                      <button
                        type="button"
                        className="ns-item"
                        onClick={() => listing !== null && go(joinPath(listing.path, name))}
                      >
                        <Folder className="icon-sm ns-icon" />
                        <span className="mono">{name}</span>
                        <ChevronRight className="icon-xs ns-go" />
                      </button>
                    </li>
                  ))}
                </ul>
                {listing !== null && listing.total > listing.folders.length ? (
                  <div className="ns-state">
                    {i18n.t("app.new.more", { n: listing.total - listing.folders.length })}
                  </div>
                ) : null}
                {slowFolders && listing === null ? (
                  <div className="ns-state">
                    <LoaderCircle className="icon-sm spin" />
                    {i18n.t("app.new.loadingFolders")}
                  </div>
                ) : null}
                {slowFolders && listing !== null ? (
                  <span className="ns-spin" role="status" aria-label={i18n.t("app.new.loadingFolders")}>
                    <LoaderCircle className="icon-sm spin" />
                  </span>
                ) : null}
              </div>
            </section>
          ) : null}

          <div className="ns-acts">
            <ProblemNote className="ns-problem" problem={problem} trying={busy} />
            <button type="button" className="btn btn-ghost" onClick={onCancel}>
              {i18n.t("app.new.cancel")}
            </button>
            <button type="submit" className="btn btn-primary" disabled={busy || grantId === ""}>
              <WaitIcon busy={busy} icon={SquarePen} />
              {i18n.t("app.new.create")}
            </button>
          </div>
        </form>
      </div>
    </section>
  );
}
