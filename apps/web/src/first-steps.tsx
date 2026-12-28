import type { Account, GrantSummary } from "@apex-hub/protocol";
import { isRefusedAccount } from "@apex-hub/web-accounts";
import type { I18n } from "@apex-hub/web-kit";
import { CircleCheck, KeyRound, Plus, Server, SquarePen } from "lucide-react";
import type { ReactNode } from "react";
import { PlainTop } from "./plain-top";

export interface StepMachine {
  readonly name: string;
  readonly state: "ready" | "noClaude" | "away";
}

export interface StepAccount {
  readonly name: string;
  readonly works: boolean;
}

const NO_CLAUDE: ReadonlySet<string | undefined> = new Set(["claude_missing", "claude_too_old"]);

export function stepMachine(grants: readonly GrantSummary[]): StepMachine | null {
  const lacking = grants.find((grant) => NO_CLAUDE.has(grant.problem?.problem));
  const shown = grants.find((grant) => grant.problem === undefined) ?? lacking ?? grants[0];
  return shown === undefined
    ? null
    : {
        name: shown.machineName,
        state: shown.problem === undefined ? "ready" : shown === lacking ? "noClaude" : "away",
      };
}

export function stepAccount(accounts: readonly Account[] | undefined): StepAccount | null {
  const good = accounts?.find((account) => !isRefusedAccount(account));
  const shown = good ?? accounts?.[0];
  return shown === undefined ? null : { name: shown.label, works: good !== undefined };
}

export interface FirstStepsProps {
  readonly i18n: I18n;
  readonly machine: StepMachine | null;
  readonly account: StepAccount | null;
  readonly onAddMachine: () => void;
  readonly onAddAccount: () => void;
  readonly onMachines: () => void;
  readonly onAccounts: () => void;
  readonly onStart: () => void;
  readonly onToggleSidebar?: () => void;
}

function Step({
  number,
  title,
  text,
  done = false,
  next = false,
  children,
}: {
  readonly number: number;
  readonly title: string;
  readonly text: string;
  readonly done?: boolean;
  readonly next?: boolean;
  readonly children?: ReactNode;
}) {
  return (
    <li className="step" data-done={done || undefined} data-next={next || undefined}>
      <span className="step-mark">{done ? <CircleCheck className="icon" /> : number}</span>
      <div className="step-body">
        <strong>{title}</strong>
        <p>{text}</p>
        {children}
      </div>
    </li>
  );
}

const look = (next: boolean): string => `btn step-go ${next ? "btn-primary" : "btn-outline"}`;

export function FirstSteps({
  i18n,
  machine,
  account,
  onAddMachine,
  onAddAccount,
  onMachines,
  onAccounts,
  onStart,
  onToggleSidebar,
}: FirstStepsProps) {
  const { t } = i18n;
  const troubled = machine !== null && machine.state !== "ready";
  const ready = machine?.state === "ready";
  const refused = account?.works === false;
  const signedIn = account?.works === true;
  return (
    <section className="ns-page">
      <PlainTop i18n={i18n} title={t("app.steps.top")} onToggleSidebar={onToggleSidebar} />
      <div className="ns-scroll">
        <div className="steps">
          <h2>{t("app.steps.title")}</h2>
          <ol>
            <Step
              number={1}
              title={t("app.steps.machine")}
              done={ready}
              next={!ready}
              text={
                machine === null
                  ? t("app.steps.machine.about")
                  : t(ready ? "app.steps.machine.done" : `app.steps.machine.${machine.state}`, {
                      name: machine.name,
                    })
              }
            >
              {ready ? null : (
                <button type="button" className={look(true)} onClick={troubled ? onMachines : onAddMachine}>
                  {troubled ? <Server className="icon-sm" /> : <Plus className="icon-sm" />}
                  {t(troubled ? "app.new.machines" : "app.steps.machine.go")}
                </button>
              )}
            </Step>
            <Step
              number={2}
              title={t("app.steps.account")}
              done={signedIn}
              next={ready && !signedIn}
              text={
                account === null
                  ? t(machine === null ? "app.steps.account.later" : "app.steps.account.about")
                  : t(signedIn ? "app.steps.account.done" : "app.steps.account.refused", {
                      name: account.name,
                    })
              }
            >
              {machine === null || signedIn ? null : (
                <button type="button" className={look(ready)} onClick={refused ? onAccounts : onAddAccount}>
                  <KeyRound className="icon-sm" />
                  {t(refused ? "app.steps.account.open" : "app.steps.account.go")}
                </button>
              )}
            </Step>
            <Step
              number={3}
              title={t("app.steps.start")}
              next={ready && signedIn}
              text={t(machine === null ? "app.steps.start.later" : "app.steps.start.about")}
            >
              {machine === null ? null : (
                <button type="button" className={look(ready && signedIn)} onClick={onStart}>
                  <SquarePen className="icon-sm" />
                  {t("sidebar.new")}
                </button>
              )}
            </Step>
          </ol>
        </div>
      </div>
    </section>
  );
}

export function TeamStart({
  i18n,
  canManage,
  owners,
  onMachines,
  onToggleSidebar,
}: {
  readonly i18n: I18n;
  readonly canManage: boolean;
  readonly owners: string;
  readonly onMachines: () => void;
  readonly onToggleSidebar?: () => void;
}) {
  return (
    <section className="ns-page">
      <PlainTop i18n={i18n} title={i18n.t("app.new.title")} onToggleSidebar={onToggleSidebar} />
      <div className="ns-scroll">
        <div className="log-empty ns-empty">
          <Server className="icon" />
          <strong>{i18n.t("app.team.none")}</strong>
          <span>{canManage ? i18n.t("app.team.manage") : i18n.t("app.team.ask", { names: owners })}</span>
          {canManage ? (
            <button type="button" className="btn btn-primary" onClick={onMachines}>
              <Server className="icon-sm" />
              {i18n.t("app.new.machines")}
            </button>
          ) : null}
        </div>
      </div>
    </section>
  );
}
