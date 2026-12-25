import type { Account, AccountLogin, GrantSummary } from "@apex-hub/protocol";
import {
  AnswerSlot,
  CopyLine,
  Dialog,
  type I18n,
  type Problem,
  ProblemNote,
  problemKey,
  problemText,
  reasonText,
  SelectBox,
  useArrival,
  useLater,
  WaitIcon,
} from "@apex-hub/web-kit";
import { CircleCheck, ExternalLink, KeyRound, LoaderCircle, Plus } from "lucide-react";
import { type FormEvent, useCallback, useEffect, useId, useRef, useState } from "react";
import { MachinePicker } from "./machine-picker";
import type { AccountsPort, AddAccountInput } from "./port";
import { accountRow } from "./view";

const ACTIVE: ReadonlySet<AccountLogin["state"]> = new Set(["starting", "waiting_code", "code_sent"]);

const COMMANDS: ReadonlyMap<string | undefined, string> = new Map([
  ["login_no_claude", "curl -fsSL https://claude.ai/install.sh | bash"],
]);

const PASSING: ReadonlySet<string | null> = new Set([
  "hub_away",
  "link_dropped",
  "hub_broken",
  "database_away",
]);

const FORM_HOLD_MS = 1500;
const TRY_MS = 12_000;

interface Outcome {
  readonly works: boolean;
  readonly problem: Problem | null;
}

function outcomeOf(i18n: I18n, account: Account | undefined): Outcome | null {
  if (account === undefined) {
    return null;
  }
  const { problem, measuredAt } = accountRow(i18n, account, 1, account.createdAt);
  return problem === null && measuredAt === null ? null : { works: problem === null, problem };
}

function Added({
  i18n,
  outcome,
  measures,
  onClose,
}: {
  readonly i18n: I18n;
  readonly outcome: Outcome | null;
  readonly measures: boolean;
  readonly onClose: () => void;
}) {
  const [late, setLate] = useState(!measures);
  useEffect(() => {
    if (outcome !== null) {
      return undefined;
    }
    const timer = setTimeout(() => setLate(true), TRY_MS);
    return () => clearTimeout(timer);
  }, [outcome]);
  return (
    <div className="acc-add">
      {outcome?.problem != null ? (
        <ProblemNote problem={outcome.problem} />
      ) : (
        <p className={outcome === null ? "acc-note" : "acc-note tone-ok"} role="status">
          <CircleCheck className="icon-sm" />
          {i18n.t(outcome !== null ? "accounts.works" : late ? "accounts.saved" : "accounts.trying")}
        </p>
      )}
      <div className="dialog-acts">
        <button type="button" className="btn btn-primary" data-arrive onClick={onClose}>
          {i18n.t("accounts.close")}
        </button>
      </div>
    </div>
  );
}

const hasClaude = (grant: GrantSummary): boolean => typeof grant.claudeVersion === "string";

function AddAccount({
  i18n,
  grants,
  accounts,
  measures,
  port,
  onClose,
  pollMs,
  preselected,
}: {
  readonly i18n: I18n;
  readonly grants: readonly GrantSummary[];
  readonly accounts: readonly Account[];
  readonly measures: boolean;
  readonly port: AccountsPort;
  readonly onClose: () => void;
  readonly pollMs: number;
  readonly preselected?: ReadonlySet<string>;
}) {
  const ids = useId();
  const [method, setMethod] = useState<"browser" | "paste">("browser");
  const [label, setLabel] = useState("");
  const [chosen, setChosen] = useState<ReadonlySet<string>>(() => {
    const offered = grants.filter((grant) => preselected === undefined || preselected.has(grant.id));
    const ready = offered.filter(hasClaude);
    return new Set((ready.length === 0 ? offered : ready).map((grant) => grant.id));
  });
  const [runOn, setRunOn] = useState(
    () =>
      (
        grants.find((grant) => chosen.has(grant.id) && hasClaude(grant)) ??
        grants.find(hasClaude) ??
        grants[0]
      )?.id ?? "",
  );
  const [login, setLogin] = useState<AccountLogin | null>(null);
  const [code, setCode] = useState("");
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [savedId, setSavedId] = useState<string | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const running = useRef<string | null>(null);
  const input = (): AddAccountInput => ({
    ...(label.trim() === "" ? {} : { label: label.trim() }),
    grantIds: [...chosen],
  });
  const loginId = login?.id ?? null;
  const active = login !== null && ACTIVE.has(login.state);
  const slowStart = useLater(active && login.url === null);
  const onLink = active && (login.url !== null || slowStart);
  const madeId = savedId ?? (login?.state === "done" ? login.accountId : null);
  const saved = madeId !== null || login?.state === "done";
  const outcome = outcomeOf(
    i18n,
    accounts.find((account) => account.id === madeId),
  );
  const slowTry = useLater(saved && outcome === null, FORM_HOLD_MS);
  const done = saved && (outcome !== null || slowTry);
  const waits = busy || saved || (active && !onLink);
  const box = useArrival<HTMLDivElement>(done ? "done" : onLink ? "code" : method);
  const tell = useCallback((error: unknown): void => setProblem(problemText(i18n, error)), [i18n]);

  useEffect(() => {
    running.current = active ? loginId : null;
  }, [active, loginId]);

  useEffect(() => {
    if (!active || loginId === null) {
      return;
    }
    let live = true;
    const timer = setInterval(() => {
      port.loginState(loginId).then(
        (view) => {
          if (live) {
            setLogin(view);
          }
        },
        (error: unknown) => {
          if (live && !PASSING.has(problemKey(error))) {
            live = false;
            clearInterval(timer);
            setLogin(null);
            tell(error);
          }
        },
      );
    }, pollMs);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [active, loginId, port, tell, pollMs]);

  useEffect(
    () => () => {
      const open = running.current;
      if (open !== null) {
        port.loginCancel(open).catch(() => undefined);
      }
    },
    [port],
  );

  const start = (): void => {
    setBusy(true);
    setProblem(null);
    port.loginStart(runOn, input()).then(
      (view) => {
        setBusy(false);
        setCode("");
        setLogin(view);
      },
      (error: unknown) => {
        setBusy(false);
        tell(error);
      },
    );
  };
  const sendCode = (event: FormEvent): void => {
    event.preventDefault();
    if (login === null || code.trim() === "") {
      return;
    }
    setProblem(null);
    port.loginCode(login.id, code.trim()).then(setLogin, tell);
  };
  const paste = (event: FormEvent): void => {
    event.preventDefault();
    if (token.trim() === "") {
      return;
    }
    setBusy(true);
    setProblem(null);
    port.addToken(token, input()).then(
      ({ id }) => {
        setBusy(false);
        setSavedId(id);
      },
      (error: unknown) => {
        setBusy(false);
        tell(error);
      },
    );
  };

  if (done) {
    return (
      <div ref={box}>
        <Added i18n={i18n} outcome={slowTry ? null : outcome} measures={measures} onClose={onClose} />
      </div>
    );
  }

  const failed = login?.state === "failed" ? login : null;
  const command = COMMANDS.get(failed?.reason?.problem);
  const told = login?.reason === undefined ? null : reasonText(i18n, login.reason);
  const shown =
    problem ??
    told ??
    (failed === null ? null : { why: i18n.t("accounts.failed"), next: i18n.t("accounts.failed.next") });
  const checking = login?.state === "code_sent";
  const note = (
    <AnswerSlot
      busy={waits || checking}
      problem={waits || checking ? problem : shown}
      waiting={checking ? i18n.t("accounts.checking") : undefined}
      extra={() =>
        problem !== null || command === undefined ? null : (
          <CopyLine text={command} label={i18n.t("accounts.copy")} copiedLabel={i18n.t("accounts.copied")} />
        )
      }
    />
  );
  const pickOne =
    chosen.size === 0 ? (
      <small className="acc-hint-line" data-tone="bad">
        {i18n.t("accounts.pickMachine")}
      </small>
    ) : null;

  return (
    <div className="acc-add">
      <p className="acc-lead">{i18n.t("accounts.dialog.lead")}</p>
      <div className="acc-tabs" role="tablist">
        {(["browser", "paste"] as const).map((value) => (
          <button
            key={value}
            type="button"
            role="tab"
            aria-selected={method === value}
            className="acc-tab"
            disabled={active || waits}
            onClick={() => {
              setMethod(value);
              setProblem(null);
            }}
          >
            {i18n.t(`accounts.method.${value}`)}
          </button>
        ))}
      </div>
      <label className="field">
        <span>{i18n.t("accounts.label")}</span>
        <input
          className="input"
          value={label}
          maxLength={80}
          placeholder={i18n.t("accounts.labelPlaceholder")}
          disabled={active}
          onChange={(event) => setLabel(event.target.value)}
        />
      </label>
      <fieldset className="field acc-fieldset" disabled={active}>
        <legend>{i18n.t("accounts.copies")}</legend>
        <MachinePicker i18n={i18n} grants={grants} chosen={chosen} onChange={setChosen} disabled={active} />
        {pickOne}
      </fieldset>
      {method === "browser" ? (
        login === null || !onLink ? (
          <div className="acc-flow">
            <div className="field">
              <span id={`${ids}-run`}>{i18n.t("accounts.runOn")}</span>
              <SelectBox
                labelledBy={`${ids}-run`}
                value={runOn === "" ? null : runOn}
                onChange={setRunOn}
                options={grants.map((grant) => ({
                  value: grant.id,
                  label: `${grant.machineName} · ${grant.osUser}${grant.claudeVersion === null ? ` · ${i18n.t("accounts.noClaude")}` : ""}`,
                }))}
              />
            </div>
            {note}
            <div className="dialog-acts">
              <button type="button" className="btn btn-ghost" onClick={onClose}>
                {i18n.t("accounts.cancel")}
              </button>
              <button
                type="button"
                className="btn btn-primary"
                disabled={waits || runOn === "" || chosen.size === 0}
                onClick={start}
              >
                <WaitIcon busy={waits} icon={KeyRound} />
                {i18n.t(failed === null ? "accounts.start" : "accounts.again")}
              </button>
            </div>
          </div>
        ) : (
          <form className="acc-flow acc-login" onSubmit={sendCode}>
            {login.url === null ? (
              <p className="acc-note" role="status">
                <LoaderCircle className="icon-sm spin" />
                {i18n.t("accounts.starting")}
              </p>
            ) : (
              <>
                <a className="btn btn-outline" href={login.url} target="_blank" rel="noopener noreferrer">
                  <ExternalLink className="icon-sm" />
                  {i18n.t("accounts.openLink")}
                </a>
                <small className="acc-hint-line">
                  {i18n.t("accounts.linkHint")} {i18n.t("accounts.privateHint")}
                </small>
                <label className="field" htmlFor={`${ids}-code`}>
                  <span>{i18n.t("accounts.code")}</span>
                </label>
                <input
                  id={`${ids}-code`}
                  className="input mono"
                  value={code}
                  autoComplete="off"
                  spellCheck={false}
                  disabled={login.state !== "waiting_code"}
                  onChange={(event) => setCode(event.target.value)}
                />
              </>
            )}
            {note}
            <div className="dialog-acts">
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => port.loginCancel(login.id).then(setLogin, tell)}
              >
                {i18n.t("accounts.cancel")}
              </button>
              <button
                type="submit"
                className="btn btn-primary"
                disabled={login.state !== "waiting_code" || code.trim() === ""}
              >
                {i18n.t("accounts.sendCode")}
              </button>
            </div>
          </form>
        )
      ) : (
        <form className="acc-flow" onSubmit={paste}>
          <label className="field">
            <span>{i18n.t("accounts.token")}</span>
            <input
              className="input mono acc-token"
              type="text"
              value={token}
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              onChange={(event) => {
                setToken(event.target.value);
                setProblem(null);
              }}
            />
            <small>{i18n.t("accounts.tokenHint")}</small>
          </label>
          {note}
          <div className="dialog-acts">
            <button type="button" className="btn btn-ghost" onClick={onClose}>
              {i18n.t("accounts.cancel")}
            </button>
            <button
              type="submit"
              className="btn btn-primary"
              disabled={waits || token.trim() === "" || chosen.size === 0}
            >
              <WaitIcon busy={waits} icon={KeyRound} />
              {i18n.t("accounts.addToken")}
            </button>
          </div>
        </form>
      )}
    </div>
  );
}

export function AddAccountDialog({
  i18n,
  grants,
  accounts,
  measures,
  port,
  onClose,
  onAddMachine,
  pollMs = 1000,
  preselected,
}: {
  readonly i18n: I18n;
  readonly grants: readonly GrantSummary[];
  readonly accounts: readonly Account[];
  readonly measures: boolean;
  readonly port: AccountsPort;
  readonly onClose: () => void;
  readonly onAddMachine?: () => void;
  readonly pollMs?: number;
  readonly preselected?: ReadonlySet<string>;
}) {
  return (
    <Dialog title={i18n.t("accounts.add")} closeLabel={i18n.t("accounts.close")} onClose={onClose}>
      {grants.length === 0 ? (
        <div className="acc-add">
          <p className="acc-lead">{i18n.t("accounts.empty.noMachine")}</p>
          {onAddMachine === undefined ? null : (
            <div className="dialog-acts">
              <button type="button" className="btn btn-ghost" onClick={onClose}>
                {i18n.t("accounts.cancel")}
              </button>
              <button type="button" className="btn btn-primary" onClick={onAddMachine}>
                <Plus className="icon-sm" />
                {i18n.t("accounts.addMachine")}
              </button>
            </div>
          )}
        </div>
      ) : (
        <AddAccount
          i18n={i18n}
          grants={grants}
          accounts={accounts}
          measures={measures}
          port={port}
          onClose={onClose}
          pollMs={pollMs}
          {...(preselected === undefined ? {} : { preselected })}
        />
      )}
    </Dialog>
  );
}
