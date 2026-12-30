import {
  CONTAINER_DISK_GB,
  CONTAINER_USER,
  type ErrorDetail,
  type MachineFactsWire,
  type MemberInfo,
  type PoolChoice,
  type PoolInfo,
  type ProbeResult,
  type SpaceDetail,
  type SpaceGrant,
  type SpaceMachine,
} from "@apex-hub/protocol";
import {
  Checkbox,
  Dialog,
  type I18n,
  type Problem,
  ProblemNote,
  problemKey,
  problemLine,
  problemText,
  reasonText,
  SelectBox,
  type TellFailure,
  Tip,
  useLater,
  WaitIcon,
} from "@apex-hub/web-kit";
import {
  Box,
  CircleAlert,
  CircleCheck,
  CornerDownRight,
  HardDrive,
  KeyRound,
  LoaderCircle,
  PanelLeft,
  Pencil,
  Play,
  Plus,
  Server,
  Trash2,
  UserPlus,
  Wrench,
  X,
} from "lucide-react";
import { type FormEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { AddMachineDialog, claudeCommand, KEY_REFUSED, keyCommand, probeProblem } from "./add-machine";
import { EditMachineDialog } from "./edit-machine";
import { type Confirming, CopyBox, confirmRemoval, Note, TypedConfirm } from "./parts";
import type { SpacesPort } from "./port";
import { ToolsDialog, toolGrants } from "./tools-dialog";

export interface MachinesPageProps {
  readonly i18n: I18n;
  readonly port: SpacesPort;
  readonly detail: SpaceDetail | null;
  readonly meId: string;
  readonly onChanged: () => void;
  readonly onFailed: TellFailure;
  readonly onToggleSidebar?: () => void;
  readonly stale?: boolean;
  readonly back?: ReactNode;
}

type Tone = "ok" | "bad" | "warn" | "none";

const OLD_CHECK_MS = 60 * 60_000;
const STALE_CHECK_MS = 10 * 60_000;
const SLOW_TEST_MS = 3000;
const SHOW_KEPT_MS = 1000;

const PROBLEM_STATES: ReadonlyMap<string, readonly [Tone, string]> = new Map([
  ["claude_missing", ["warn", "spaces.state.noClaude"]],
  ["claude_too_old", ["warn", "spaces.state.oldClaude"]],
  ["host_key", ["warn", "spaces.state.key"]],
  ["machine_key_unknown", ["warn", "spaces.state.key"]],
  ["host_key_changed", ["bad", "spaces.state.keyChanged"]],
  ["machine_key_changed", ["bad", "spaces.state.keyChanged"]],
]);

const KEY_WAITS: ReadonlySet<string | undefined> = new Set([
  "host_key",
  "host_key_changed",
  "machine_key_unknown",
  "machine_key_changed",
]);

const FOR_MANAGERS: ReadonlySet<string | undefined> = new Set([
  ...KEY_WAITS,
  ...KEY_REFUSED,
  "machine_refused_key",
  "machine_config",
  "machine_handshake",
  "probe_no_host",
]);

const CARD_WORDS: ReadonlyMap<string | undefined, string> = new Map([
  ["host_key", "spaces.card.keyUnknown"],
  ["machine_key_unknown", "spaces.card.keyUnknown"],
  ["host_key_changed", "spaces.card.keyChanged"],
  ["machine_key_changed", "spaces.card.keyChanged"],
  ["probe_no_host", "spaces.card.noHost"],
]);

const CARD_NEXT: ReadonlyMap<string | undefined, string> = new Map([
  ["machine_away", "spaces.check.unreachable.next"],
  ["machine_refused_key", "spaces.card.addKey"],
  ["probe_key_refused", "spaces.card.addKey"],
]);

interface CardReader {
  readonly machine: string;
  readonly manage: boolean;
  readonly owners: string;
}

function cardProblem(
  i18n: I18n,
  told: Problem,
  params: ErrorDetail["params"],
  { machine, manage, owners }: CardReader,
): Problem {
  const named = { ...params, name: machine, names: owners };
  const say = (key: string | undefined): string | undefined => {
    const text = key === undefined ? undefined : i18n.t(key, named);
    return text === undefined || /\{\w+\}/.test(text) ? undefined : text;
  };
  const words = CARD_WORDS.get(told.key);
  const why = say(words) ?? told.why;
  if (!manage && FOR_MANAGERS.has(told.key)) {
    return { ...told, why, next: i18n.t("spaces.card.askOwners", named) };
  }
  const next =
    say(words === undefined ? undefined : `${words}.next`) ?? say(CARD_NEXT.get(told.key)) ?? told.next;
  return { ...told, why, ...(next === undefined ? {} : { next }) };
}

function knownProblem(i18n: I18n, reason: ErrorDetail, reader: CardReader): Problem {
  return cardProblem(i18n, reasonText(i18n, reason, "machine_offline"), reason.params, reader);
}

function owners(detail: SpaceDetail): string {
  return detail.members
    .filter((member) => member.status === "active" && member.role !== "member")
    .map((member) => member.displayName)
    .join(", ");
}

function blockersOf(i18n: I18n, { blockers, blockersElsewhere = 0 }: PoolInfo): readonly string[] {
  return blockersElsewhere === 0
    ? blockers
    : [
        ...blockers,
        i18n.t(blockersElsewhere === 1 ? "spaces.card.elsewhere.one" : "spaces.card.elsewhere.other", {
          n: blockersElsewhere,
        }),
      ];
}

function wasChecked(machine: SpaceMachine): boolean {
  return machine.grants.some((grant) => grant.checkedAt !== null || grant.problem !== undefined);
}

function stateOf(problem: Problem | null, version: string | null, checked: number | null): [Tone, string] {
  if (problem !== null) {
    return [...(PROBLEM_STATES.get(problem.key ?? "") ?? (["bad", "spaces.state.bad"] as const))];
  }
  if (version === null) {
    return ["none", checked === null ? "spaces.state.none" : "spaces.state.checked"];
  }
  return checked !== null && Date.now() - checked > OLD_CHECK_MS
    ? ["none", "spaces.state.was"]
    : ["ok", "spaces.state.ok"];
}

function sizeText(i18n: I18n, bytes: number): string {
  const gb = bytes / 1024 ** 3;
  return i18n.t("spaces.unit.gb", {
    n: new Intl.NumberFormat(i18n.locale, { maximumFractionDigits: gb < 10 ? 1 : 0 }).format(gb),
  });
}

function pair(i18n: I18n, free: number | null, total: number | null): string | null {
  return free === null || total === null
    ? null
    : i18n.t("spaces.fact.of", { free: sizeText(i18n, free), total: sizeText(i18n, total) });
}

function Resources({
  i18n,
  facts,
  container,
}: {
  readonly i18n: I18n;
  readonly facts: MachineFactsWire;
  readonly container: boolean;
}) {
  const rows: [string, string][] = [];
  if (facts.cpus !== null) {
    rows.push([i18n.t("spaces.fact.cpu"), i18n.t("spaces.fact.cores", { n: facts.cpus })]);
  }
  const memory = pair(i18n, facts.memFree, facts.memTotal);
  if (memory !== null) {
    rows.push([i18n.t("spaces.fact.memory"), memory]);
  }
  const disk = pair(i18n, facts.diskFree, facts.diskTotal);
  if (disk !== null) {
    rows.push([i18n.t("spaces.fact.disk"), disk]);
  }
  const pool = container ? null : pair(i18n, facts.poolFree, facts.poolTotal);
  if (pool !== null) {
    rows.push([i18n.t("spaces.fact.pool"), pool]);
  }
  return (
    <>
      {rows.map(([name, value]) => (
        <div key={name}>
          <dt>{name}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </>
  );
}

function upkeepNotes(i18n: I18n, machine: SpaceMachine): string[] {
  const { upkeep } = machine;
  if (upkeep === null) {
    return [];
  }
  return [
    ...(upkeep.incus?.newer === true ? [i18n.t("spaces.card.upkeepIncus")] : []),
    ...(upkeep.reboot === null ? [] : [i18n.t("spaces.card.upkeepReboot")]),
    ...(upkeep.autoUpdates === false ? [i18n.t("spaces.card.upkeepAuto")] : []),
  ];
}

function limitsText(
  i18n: I18n,
  pool: { readonly maxCpus: number | null; readonly maxMemGb: number | null },
): string {
  const limits = [
    ...(pool.maxCpus === null ? [] : [i18n.t("spaces.containers.limitCpus", { n: pool.maxCpus })]),
    ...(pool.maxMemGb === null ? [] : [i18n.t("spaces.containers.limitMem", { n: pool.maxMemGb })]),
  ];
  return limits.length === 0 ? "" : ` ${i18n.t("spaces.containers.limits", { limits: limits.join(", ") })}`;
}

function startingDisk(pool: PoolChoice): number {
  const room = pool.poolFree === null ? pool.maxDiskGb : Math.round(pool.poolFree / 1024 ** 3);
  return Math.max(CONTAINER_DISK_GB.min, Math.min(CONTAINER_DISK_GB.default, pool.maxDiskGb, room));
}

function poolWho(i18n: I18n, pool: PoolInfo): string {
  if (pool.openTo === "everyone") {
    return i18n.t("spaces.card.poolEveryone");
  }
  return pool.teams.length === 0
    ? i18n.t("spaces.card.poolAdmins")
    : i18n.t("spaces.card.poolTeams", { names: pool.teams.map((team) => team.name).join(", ") });
}

function NewContainerDialog({
  i18n,
  port,
  detail,
  onChanged,
  onClose,
}: {
  readonly i18n: I18n;
  readonly port: SpacesPort;
  readonly detail: SpaceDetail;
  readonly onChanged: (name: string) => void;
  readonly onClose: () => void;
}) {
  const first = detail.pools[0];
  const [poolId, setPoolId] = useState(first?.machineId ?? "");
  const pool = detail.pools.find((entry) => entry.machineId === poolId) ?? first;
  const [name, setName] = useState("");
  const [disk, setDisk] = useState(String(first === undefined ? CONTAINER_DISK_GB.min : startingDisk(first)));
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  if (pool === undefined) {
    return null;
  }
  const size = Number(disk);
  const sizeOk = Number.isInteger(size) && size >= CONTAINER_DISK_GB.min && size <= pool.maxDiskGb;
  const full = pool.left <= 0;
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    setBusy(true);
    setProblem(null);
    port
      .createContainer({
        poolId: pool.machineId,
        name: name.trim(),
        target: { spaceId: detail.space.id },
        diskGb: size,
      })
      .then(
        (made) => {
          onChanged(made.name);
          onClose();
        },
        (error: unknown) => {
          setBusy(false);
          setProblem(problemText(i18n, error));
        },
      );
  };
  return (
    <Dialog
      title={i18n.t("spaces.containers.dialog")}
      closeLabel={i18n.t("spaces.close")}
      onClose={onClose}
      className="sp-dialog"
    >
      <form className="sp-add" onSubmit={submit}>
        <p className="muted">
          {detail.space.kind === "personal"
            ? i18n.t("spaces.containers.leadPersonal")
            : i18n.t("spaces.containers.leadTeam", { team: detail.space.name })}
        </p>
        <div className="sp-row2">
          <label className="field">
            <span>{i18n.t("spaces.containers.name")}</span>
            <input
              className="input"
              value={name}
              autoComplete="off"
              spellCheck={false}
              onChange={(event) => {
                setName(event.target.value);
                setProblem(null);
              }}
            />
          </label>
          <div className="field">
            <span id="sp-container-pool">{i18n.t("spaces.containers.pool")}</span>
            {detail.pools.length > 1 ? (
              <SelectBox
                labelledBy="sp-container-pool"
                value={pool.machineId}
                onChange={(next) => {
                  setPoolId(next);
                  const chosen = detail.pools.find((entry) => entry.machineId === next);
                  if (chosen !== undefined) {
                    setDisk(String(startingDisk(chosen)));
                  }
                  setProblem(null);
                }}
                options={detail.pools.map((entry) => ({ value: entry.machineId, label: entry.name }))}
              />
            ) : (
              <input className="input" aria-labelledby="sp-container-pool" value={pool.name} readOnly />
            )}
          </div>
        </div>
        <label className="field">
          <span>{i18n.t("spaces.containers.disk")}</span>
          <input
            className="input mono"
            inputMode="numeric"
            value={disk}
            onChange={(event) => setDisk(event.target.value.replace(/[^0-9]/g, ""))}
          />
          <small data-tone={sizeOk ? undefined : "bad"}>
            {i18n.t(sizeOk ? "spaces.containers.diskHint" : "spaces.containers.diskRange", {
              min: CONTAINER_DISK_GB.min,
              max: pool.maxDiskGb,
            })}
            {pool.poolFree === null
              ? null
              : ` ${i18n.t("spaces.containers.room", { free: sizeText(i18n, pool.poolFree) })}`}
            {limitsText(i18n, pool)}
          </small>
        </label>
        {full ? (
          <p className="sp-error" data-tone="warn" role="status">
            <CircleAlert className="icon-xs" />
            <span>{i18n.t("spaces.containers.full", { n: pool.perPerson })}</span>
          </p>
        ) : (
          <p className="sp-meta">
            {i18n.t("spaces.containers.left", { left: pool.left, n: pool.perPerson })}
          </p>
        )}
        <ProblemNote problem={problem} trying={busy} />
        <div className="dialog-acts">
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            {i18n.t("spaces.containers.cancel")}
          </button>
          <button
            type="submit"
            className="btn btn-primary"
            disabled={busy || full || name.trim() === "" || !sizeOk}
          >
            <WaitIcon busy={busy} icon={Box} />
            {i18n.t("spaces.containers.submit")}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

function DiskDialog({
  i18n,
  port,
  machine,
  detail,
  onChanged,
  onClose,
}: {
  readonly i18n: I18n;
  readonly port: SpacesPort;
  readonly machine: SpaceMachine;
  readonly detail: SpaceDetail;
  readonly onChanged: () => void;
  readonly onClose: () => void;
}) {
  const pool = detail.pools.find((entry) => entry.name === machine.hostMachine);
  const max = machine.diskMax ?? machine.diskGb ?? CONTAINER_DISK_GB.max;
  const used = machine.diskUsed;
  const least = Math.max(CONTAINER_DISK_GB.min, used === null ? 0 : Math.ceil(used / 1024 ** 3) + 1);
  const [disk, setDisk] = useState(String(machine.diskGb ?? least));
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const size = Number(disk);
  const fits = Number.isInteger(size) && size >= least && size <= max;
  const sizeOk = fits && size !== machine.diskGb;
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    setBusy(true);
    setProblem(null);
    port.resizeContainer(machine.id, size).then(
      () => {
        onChanged();
        onClose();
      },
      (error: unknown) => {
        setBusy(false);
        setProblem(problemText(i18n, error));
      },
    );
  };
  return (
    <Dialog
      title={i18n.t("spaces.disk.title", { name: machine.name })}
      closeLabel={i18n.t("spaces.close")}
      onClose={onClose}
      className="sp-dialog"
    >
      <form className="sp-add" onSubmit={submit}>
        <p className="muted">
          {used === null
            ? i18n.t("spaces.disk.leadUnknown", { limit: machine.diskGb ?? "?" })
            : i18n.t("spaces.disk.lead", { used: sizeText(i18n, used), limit: machine.diskGb ?? "?" })}
        </p>
        <label className="field">
          <span>{i18n.t("spaces.containers.disk")}</span>
          <input
            className="input mono"
            inputMode="numeric"
            value={disk}
            onChange={(event) => {
              setDisk(event.target.value.replace(/[^0-9]/g, ""));
              setProblem(null);
            }}
          />
          <small data-tone={fits ? undefined : "bad"}>
            {i18n.t("spaces.disk.range", { min: least, max })}
            {pool?.poolFree === null || pool === undefined
              ? null
              : ` ${i18n.t("spaces.containers.room", { free: sizeText(i18n, pool.poolFree) })}`}
          </small>
        </label>
        <ProblemNote problem={problem} trying={busy} />
        <div className="dialog-acts">
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            {i18n.t("spaces.containers.cancel")}
          </button>
          <button type="submit" className="btn btn-primary" disabled={busy || !sizeOk}>
            <WaitIcon busy={busy} icon={HardDrive} />
            {i18n.t("spaces.disk.submit")}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

export function PageTop({
  i18n,
  title,
  subtitle,
  onToggleSidebar,
  actions,
  back = null,
}: {
  readonly i18n: I18n;
  readonly title: string;
  readonly subtitle: string;
  readonly onToggleSidebar?: () => void;
  readonly actions?: ReactNode;
  readonly back?: ReactNode;
}) {
  return (
    <header className="topbar">
      {onToggleSidebar === undefined ? null : (
        <>
          <Tip label={i18n.t("spaces.menu")}>
            <button
              aria-label={i18n.t("spaces.menu")}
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
      {back}
      <div className="topbar-main">
        <h1 className="topbar-title">{title}</h1>
        {subtitle === "" ? null : <span className="sp-sub">{subtitle}</span>}
      </div>
      {actions === undefined ? null : <div className="topbar-actions">{actions}</div>}
    </header>
  );
}

function KeyDialog({
  i18n,
  publicKey,
  onClose,
}: {
  readonly i18n: I18n;
  readonly publicKey: string;
  readonly onClose: () => void;
}) {
  return (
    <Dialog
      title={i18n.t("spaces.key.title")}
      closeLabel={i18n.t("spaces.close")}
      onClose={onClose}
      className="sp-dialog"
    >
      <div className="sp-confirm">
        <p>{i18n.t("spaces.key.hint")}</p>
        <CopyBox i18n={i18n} text={keyCommand(publicKey)} />
        <p>{i18n.t("spaces.key.plain")}</p>
        <CopyBox i18n={i18n} text={publicKey} />
      </div>
    </Dialog>
  );
}

function AccessDialog({
  i18n,
  port,
  machine,
  members,
  onChanged,
  onClose,
}: {
  readonly i18n: I18n;
  readonly port: SpacesPort;
  readonly machine: SpaceMachine;
  readonly members: readonly MemberInfo[];
  readonly onChanged: () => void;
  readonly onClose: () => void;
}) {
  const active = members.filter((member) => member.status === "active");
  const held = (memberId: string): string[] =>
    machine.grants.filter((grant) => grant.userId === memberId).map((grant) => grant.osUser);
  const [userId, setUserId] = useState(
    (active.find((member) => held(member.userId).length === 0) ?? active[0])?.userId ?? "",
  );
  const [osUser, setOsUser] = useState(machine.kind === "container" ? CONTAINER_USER : "");
  const [shared, setShared] = useState(false);
  const [hubName, setHubName] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const sharing = machine.grants.some((grant) => grant.osUser === osUser.trim() && grant.userId !== userId);
  const already = held(userId).includes(osUser.trim());
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    setBusy(true);
    setProblem(null);
    port
      .addGrant({
        machineId: machine.id,
        userId,
        osUser: osUser.trim(),
        ...(shared ? { confirmShared: true } : {}),
        ...(hubName === "" ? {} : { confirmHubHost: hubName }),
      })
      .then(
        () => {
          onChanged();
          onClose();
        },
        (error: unknown) => {
          setBusy(false);
          setProblem(problemText(i18n, error));
        },
      );
  };
  return (
    <Dialog
      title={i18n.t("spaces.access.title", { name: machine.name })}
      closeLabel={i18n.t("spaces.close")}
      onClose={onClose}
      className="sp-dialog"
    >
      <form className="sp-add" onSubmit={submit}>
        <p className="muted">{i18n.t("spaces.access.lead")}</p>
        <div className="sp-row2">
          <div className="field">
            <span id="sp-access-person">{i18n.t("spaces.access.person")}</span>
            <SelectBox
              labelledBy="sp-access-person"
              value={userId === "" ? null : userId}
              onChange={setUserId}
              options={active.map((member) => {
                const users = held(member.userId);
                return {
                  value: member.userId,
                  label: member.displayName,
                  note:
                    users.length === 0
                      ? `@${member.username}`
                      : i18n.t("spaces.access.has", { username: member.username, users: users.join(", ") }),
                };
              })}
            />
          </div>
          <label className="field">
            <span>{i18n.t("spaces.access.osUser")}</span>
            <input
              className="input mono"
              value={osUser}
              autoComplete="off"
              spellCheck={false}
              onChange={(event) => setOsUser(event.target.value)}
            />
          </label>
        </div>
        {already ? (
          <p className="sp-error" data-tone="warn" role="status">
            <CircleAlert className="icon-xs" />
            <span>{i18n.t("spaces.access.already", { user: osUser.trim() })}</span>
          </p>
        ) : null}
        {sharing && !already ? (
          <label className="sp-toggle" data-tone="warn">
            <Checkbox checked={shared} onCheckedChange={setShared} />
            {i18n.t("spaces.access.confirmShared")}
          </label>
        ) : null}
        {machine.isHubHost ? (
          <label className="field">
            <span>{i18n.t("spaces.access.confirmHub")}</span>
            <input
              className="input mono"
              value={hubName}
              onChange={(event) => setHubName(event.target.value)}
            />
          </label>
        ) : null}
        <p className="muted sp-small">{i18n.t("spaces.access.tokens")}</p>
        <ProblemNote problem={problem} trying={busy} />
        <div className="dialog-acts">
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            {i18n.t("spaces.cancel")}
          </button>
          <button
            type="submit"
            className="btn btn-primary"
            disabled={busy || userId === "" || osUser.trim() === "" || already || (sharing && !shared)}
          >
            <UserPlus className="icon-sm" />
            {i18n.t("spaces.access.submit")}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

function MachineCard({
  i18n,
  port,
  machine,
  detail,
  meId,
  onChanged,
  onFailed,
  confirm,
  onAccess,
  onDisk,
  onEdit,
  onTools,
  unsure,
}: {
  readonly i18n: I18n;
  readonly port: SpacesPort;
  readonly machine: SpaceMachine;
  readonly detail: SpaceDetail;
  readonly meId: string;
  readonly onChanged: () => void;
  readonly onFailed: TellFailure;
  readonly confirm: (value: Confirming) => void;
  readonly onAccess: () => void;
  readonly onDisk: () => void;
  readonly onEdit: (user: string) => void;
  readonly onTools: () => void;
  readonly unsure: boolean;
}) {
  const personal = detail.space.kind === "personal";
  const manage = detail.canManage;
  const [result, setResult] = useState<ProbeResult | null>(null);
  const [fresh, setFresh] = useState<{ readonly grant: SpaceGrant; readonly seen: SpaceMachine } | null>(
    null,
  );
  const [busy, setBusy] = useState(false);
  const [held, setHeld] = useState<ReactNode>(null);
  const [armed, setArmed] = useState(false);
  const [flash, setFlash] = useState<string | null>(null);
  useEffect(() => {
    if (!armed) {
      return;
    }
    const timer = setTimeout(() => setArmed(false), 4000);
    return () => clearTimeout(timer);
  }, [armed]);
  useEffect(() => {
    if (flash === null) {
      return;
    }
    const timer = setTimeout(() => setFlash(null), 6000);
    return () => clearTimeout(timer);
  }, [flash]);
  const mine = machine.grants.find((grant) => grant.userId === meId);
  const probeUser =
    mine?.osUser ?? machine.grants[0]?.osUser ?? (machine.kind === "container" ? CONTAINER_USER : "root");
  const own =
    (fresh?.seen === machine ? fresh.grant : mine) ??
    machine.grants.find((grant) => grant.claudeVersion !== null) ??
    machine.grants.find((grant) => grant.checkedAt !== null);
  const version = own?.claudeVersion ?? null;
  const update =
    mine?.claudeUpdate ?? machine.grants.find((grant) => grant.claudeUpdate !== null)?.claudeUpdate ?? null;
  const creating = machine.state === "creating";
  const failed = machine.state === "failed";
  const known = own?.problem;
  const reader: CardReader = { machine: machine.name, manage, owners: owners(detail) };
  const [lastKnown, setLastKnown] = useState(known?.problem);
  const [asked, setAsked] = useState(false);
  const presented = result !== null && "presented" in result ? result : null;
  if (known?.problem !== lastKnown) {
    setLastKnown(known?.problem);
    setAsked(false);
    if (
      known === undefined
        ? result !== null && result.state !== "ok"
        : presented !== null && !KEY_WAITS.has(known.problem)
    ) {
      setResult(null);
    }
  }
  const problem =
    result === null || result.state === "ok"
      ? known === undefined
        ? null
        : knownProblem(i18n, known, reader)
      : presented?.jump === true
        ? probeProblem(i18n, result)
        : cardProblem(
            i18n,
            probeProblem(i18n, result),
            "reason" in result ? result.reason?.params : undefined,
            reader,
          );
  const keyWaits = manage && machine.state === "ready" && KEY_WAITS.has(problem?.key);
  const staleGrant =
    mine !== undefined &&
    machine.state === "ready" &&
    mine.checkedAt !== null &&
    Date.now() - mine.checkedAt > STALE_CHECK_MS
      ? mine.id
      : null;
  const looked = useRef(false);
  useEffect(() => {
    if (staleGrant !== null && !looked.current) {
      looked.current = true;
      port.checkGrant(staleGrant).then(onChanged, () => undefined);
    }
  }, [port, staleGrant, onChanged]);
  const incusGrant = mine !== undefined && mine.incus !== null && machine.kind === "host" ? mine : undefined;
  const checked = machine.grants.reduce<number | null>(
    (latest, grant) =>
      grant.checkedAt !== null && (latest === null || grant.checkedAt > latest) ? grant.checkedAt : latest,
    null,
  );
  const [tone, state]: [Tone, string] = creating
    ? ["none", "spaces.state.creating"]
    : failed
      ? ["bad", "spaces.state.failed"]
      : stateOf(problem, version, checked);
  const label = i18n.t(state);
  const keyLost = KEY_REFUSED.has(problem?.key) || problem?.key === "machine_refused_key";
  const command = result !== null && result.state !== "ok" ? undefined : claudeCommand(known);
  const slow = useLater(busy, SLOW_TEST_MS);
  const refused = (key: string) => (error: unknown) => onFailed(i18n.t(key, { name: machine.name }), error);

  const told = (
    <ProblemNote tone={tone === "warn" ? "warn" : "bad"} problem={problem}>
      {command !== undefined ? (
        <CopyBox i18n={i18n} text={command} />
      ) : keyLost && detail.publicKey !== null ? (
        <CopyBox i18n={i18n} text={keyCommand(detail.publicKey)} />
      ) : presented !== null && presented.jump !== true ? (
        <p>{i18n.t("spaces.card.itsKey", presented.presented)}</p>
      ) : null}
    </ProblemNote>
  );

  const finish = (job: Promise<unknown>, what: string): void => {
    setHeld(told);
    setBusy(true);
    setFlash(null);
    job.then(
      () => {
        setBusy(false);
        onChanged();
      },
      (error: unknown) => {
        setBusy(false);
        refused(what)(error);
      },
    );
  };

  const report = (grant: SpaceGrant): void => {
    setFresh({ grant, seen: machine });
    if (grant.problem === undefined && grant.claudeVersion !== null) {
      setFlash(i18n.t("spaces.card.works", { version: grant.claudeVersion }));
    }
  };

  const look = async (): Promise<void> => {
    const next = await port.checkMachine(machine.id, probeUser);
    setResult(next);
    if (next.state !== "ok") {
      return;
    }
    if (machine.grants.length === 0) {
      setFlash(i18n.t("spaces.check.ok"));
      return;
    }
    const grants = await Promise.all(machine.grants.map((grant) => port.checkGrant(grant.id)));
    const shown = grants.find((grant) => grant.userId === meId) ?? grants[0];
    if (shown !== undefined) {
      report(shown);
    }
  };

  const lookNow = keyWaits && presented === null && !busy && !asked;
  const latest = useRef(look);
  latest.current = look;
  useEffect(() => {
    if (lookNow) {
      setAsked(true);
      latest.current().then(onChanged, () => undefined);
    }
  }, [lookNow, onChanged]);

  const test = (): void => {
    if (manage) {
      finish(look(), "spaces.did.test");
    } else if (mine !== undefined) {
      finish(port.checkGrant(mine.id).then(report), "spaces.did.test");
    }
  };

  const trust = (): void => {
    if (presented !== null) {
      finish(
        port.pinHostKey(machine.id, probeUser, presented.presented.fingerprint).then(
          async (next) => {
            setResult(next);
            if (next.state === "ok" && mine !== undefined) {
              report(await port.checkGrant(mine.id));
            }
          },
          async (error: unknown) => {
            if (problemKey(error) === "key_changed_again") {
              await look();
            }
            throw error;
          },
        ),
        "spaces.did.trust",
      );
    }
  };

  const remove = (): void => {
    port.preview({ machineId: machine.id }).then((preview) => {
      if (preview.busy + preview.looping > 0) {
        confirm(
          confirmRemoval(i18n, preview, machine.name, i18n.t("spaces.remove.body"), (typed) =>
            port.removeMachine(machine.id, typed),
          ),
        );
        return;
      }
      if (!armed) {
        setArmed(true);
        return;
      }
      port.removeMachine(machine.id).then(onChanged, refused("spaces.did.remove"));
    }, refused("spaces.did.remove"));
  };

  const removeGrant = (grantId: string, who: string): void => {
    port
      .preview({ grantId })
      .then(
        (preview) =>
          confirm(
            confirmRemoval(i18n, preview, who, i18n.t("spaces.remove.body"), (typed) =>
              port.removeGrant(grantId, typed),
            ),
          ),
        refused("spaces.did.removeAccess"),
      );
  };

  const users = [...new Set(machine.grants.map((grant) => grant.osUser))];
  return (
    <article
      className="card card-sm sp-card"
      data-tone={unsure ? "none" : tone}
      data-unsure={unsure || undefined}
    >
      <header className="card-head">
        <h2 className="card-title sp-card-title">
          <span className="sp-ic">
            {machine.kind === "container" ? <Box className="icon-sm" /> : <Server className="icon-sm" />}
          </span>
          <span className="sp-card-name">{machine.name}</span>
        </h2>
        {machine.hostName === null ? null : (
          <p className="card-desc mono sp-addr">
            {users.length === 1 ? `${users[0]}@` : ""}
            {machine.hostName}
            {machine.port === null || machine.port === 22 ? "" : `:${machine.port}`}
          </p>
        )}
        {machine.kind === "container" && machine.hostMachine !== null ? (
          <p className="card-desc sp-via">
            <Box className="icon-xs" />
            <span>
              {i18n.t("spaces.card.container")} · {i18n.t("spaces.card.on", { host: machine.hostMachine })}
            </span>
          </p>
        ) : null}
        {machine.proxyJump.length === 0 || machine.kind === "container" ? null : (
          <Tip label={machine.proxyJump.join(" → ")}>
            <p className="card-desc sp-via">
              <CornerDownRight className="icon-xs" />
              <span>{i18n.t("spaces.card.via", { hosts: machine.proxyJump.join(" → ") })}</span>
            </p>
          </Tip>
        )}
        <div className="card-action">
          <span className="sp-state" data-tone={tone}>
            {creating ? <LoaderCircle className="icon-xs spin" /> : null}
            {label}
          </span>
        </div>
      </header>
      <section className="card-body">
        <dl className="sp-facts">
          <div>
            <dt>{i18n.t("spaces.fact.claude")}</dt>
            <dd>
              <span className="sp-version">{version ?? "—"}</span>
              {update?.state === "updating" ? (
                <span className="sp-update" role="status">
                  <LoaderCircle className="icon-xs spin" />
                  {i18n.t("spaces.card.updating", { version: update.to })}
                </span>
              ) : null}
            </dd>
          </div>
          <div>
            <dt>{i18n.t("spaces.fact.user")}</dt>
            <dd className="mono">{users.length === 0 ? "—" : users.join(", ")}</dd>
          </div>
          {machine.diskGb === null || machine.facts?.diskTotal != null ? null : (
            <div>
              <dt>{i18n.t("spaces.fact.diskLimit")}</dt>
              <dd>{i18n.t("spaces.unit.gb", { n: machine.diskGb })}</dd>
            </div>
          )}
          {machine.facts === null ? null : (
            <Resources i18n={i18n} facts={machine.facts} container={machine.kind === "container"} />
          )}
          {personal ? null : (
            <div className="sp-fact-wide">
              <dt>{i18n.t("spaces.fact.access")}</dt>
              <dd className="sp-chips">
                {machine.grants.length === 0 ? (
                  <span className="muted">{i18n.t("spaces.access.none")}</span>
                ) : null}
                {machine.grants.map((grant) => {
                  const who = grant.userId === meId ? i18n.t("spaces.team.you") : grant.displayName;
                  const full = `${grant.username} → ${grant.osUser}`;
                  return (
                    <Tip label={full} key={grant.id}>
                      <span className="sp-chip">
                        {who} <span className="mono muted">{grant.osUser}</span>
                        {manage ? (
                          <button
                            type="button"
                            className="sp-chip-x"
                            aria-label={i18n.t("spaces.access.remove", { name: full })}
                            onClick={() => removeGrant(grant.id, full)}
                          >
                            <X className="icon-xs" />
                          </button>
                        ) : null}
                      </span>
                    </Tip>
                  );
                })}
              </dd>
            </div>
          )}
        </dl>
        {creating ? (
          <p className="sp-error" data-tone="none" role="status">
            <LoaderCircle className="icon-xs spin" />
            <span>{i18n.t("spaces.card.creating")}</span>
          </p>
        ) : null}
        {update !== null && update.state !== "updating" ? (
          <p className="sp-error" data-tone="warn" role="status">
            <CircleAlert className="icon-xs" />
            <span>
              {i18n.t(update.state === "failed" ? "spaces.card.updateFailed" : "spaces.card.updateBehind", {
                version: update.to,
              })}
              {update.reason === undefined ? null : ` ${problemLine(reasonText(i18n, update.reason))}`}
            </span>
          </p>
        ) : null}
        {failed && machine.stateReason !== undefined ? (
          <ProblemNote problem={reasonText(i18n, machine.stateReason)} />
        ) : null}
        {machine.pool !== null ? (
          <p className="sp-meta">
            {machine.pool.active
              ? `${i18n.t("spaces.card.pool", {
                  who: poolWho(i18n, machine.pool),
                  n: machine.pool.perPerson,
                  max: machine.pool.maxDiskGb,
                })}${limitsText(i18n, machine.pool)}`
              : blockersOf(i18n, machine.pool).length > 0
                ? i18n.t("spaces.card.poolBlocked", {
                    manager: machine.pool.manager,
                    names: blockersOf(i18n, machine.pool).join(", "),
                  })
                : i18n.t(machine.pool.holder === "" ? "spaces.card.poolPaused" : "spaces.card.poolOff")}
          </p>
        ) : incusGrant === undefined ? null : (
          <p className="sp-meta">{i18n.t("spaces.card.incus", { version: incusGrant.incus ?? "" })}</p>
        )}
        {upkeepNotes(i18n, machine).map((note) => (
          <p key={note} className="sp-error" data-tone="warn" role="status">
            <CircleAlert className="icon-xs" />
            <span>{note}</span>
          </p>
        ))}
        {machine.leftovers === 0 ? null : (
          <p className="sp-meta">{i18n.t("spaces.card.leftovers", { n: machine.leftovers })}</p>
        )}
        {machine.containers.length === 0 ? null : (
          <div className="sp-containers">
            <p className="sp-meta">{i18n.t("spaces.containers.title")}</p>
            <ul>
              {machine.containers.map((entry) => (
                <li key={entry.id}>
                  <Box className="icon-xs" />
                  <span>
                    {i18n.t("spaces.containers.item", { name: entry.name, space: entry.spaceName })}
                  </span>
                  {entry.diskGb === null ? null : (
                    <span className="muted">
                      {entry.diskUsed === null
                        ? i18n.t("spaces.unit.gb", { n: entry.diskGb })
                        : i18n.t("spaces.containers.used", {
                            used: sizeText(i18n, entry.diskUsed),
                            limit: entry.diskGb,
                          })}
                    </span>
                  )}
                  {entry.state === "ready" ? null : (
                    <span className="muted">
                      {i18n.t(entry.state === "creating" ? "spaces.state.creating" : "spaces.state.failed")}
                    </span>
                  )}
                </li>
              ))}
            </ul>
          </div>
        )}
        {flash === null ? null : (
          <p className="sp-error" data-tone="ok" role="status">
            <CircleCheck className="icon-xs" />
            <span>{flash}</span>
          </p>
        )}
        {creating || failed || unsure ? null : busy ? held : told}
        {busy && slow ? (
          <p className="sp-wait" role="status">
            {i18n.t("spaces.card.waiting", { name: machine.name })}
          </p>
        ) : null}
        {checked === null ? null : (
          <p className="sp-meta">
            {i18n.t("spaces.fact.checked", {
              time: new Intl.DateTimeFormat(i18n.locale, { dateStyle: "short", timeStyle: "short" }).format(
                checked,
              ),
            })}
          </p>
        )}
      </section>
      <footer className="card-foot">
        {creating || failed ? null : keyWaits && presented !== null ? (
          <button type="button" className="btn btn-outline btn-xs" disabled={busy} onClick={trust}>
            <WaitIcon busy={busy} icon={KeyRound} small />
            {i18n.t(
              problem?.key === "host_key" || problem?.key === "machine_key_unknown"
                ? "spaces.check.pin"
                : "spaces.check.replace",
            )}
          </button>
        ) : (
          <button
            type="button"
            className="btn btn-outline btn-xs"
            disabled={busy || (!manage && mine === undefined)}
            onClick={test}
          >
            <WaitIcon busy={busy} icon={Play} small />
            {i18n.t("spaces.card.test")}
          </button>
        )}
        {!creating && !failed && toolGrants(machine, meId).length > 0 ? (
          <button type="button" className="btn btn-ghost btn-xs" onClick={onTools}>
            <Wrench className="icon-xs" />
            {i18n.t("spaces.card.tools")}
          </button>
        ) : null}
        {manage && machine.kind === "container" && !creating && !failed ? (
          <button type="button" className="btn btn-ghost btn-xs" onClick={onDisk}>
            <HardDrive className="icon-xs" />
            {i18n.t("spaces.card.disk")}
          </button>
        ) : null}
        {manage && !personal && !creating ? (
          <button type="button" className="btn btn-ghost btn-xs" onClick={onAccess}>
            <UserPlus className="icon-xs" />
            {i18n.t("spaces.card.access")}
          </button>
        ) : null}
        {manage && !creating ? (
          <div className="sp-own">
            <Tip label={i18n.t("spaces.card.edit", { name: machine.name })}>
              <button
                type="button"
                className="btn btn-ghost btn-xs"
                aria-label={i18n.t("spaces.card.edit", { name: machine.name })}
                onClick={() => onEdit(probeUser)}
              >
                <Pencil className="icon-xs" />
              </button>
            </Tip>
            <Tip label={i18n.t("spaces.card.remove", { name: machine.name })}>
              <button
                type="button"
                className="btn btn-ghost btn-xs sp-del"
                data-armed={armed || undefined}
                aria-label={i18n.t("spaces.card.remove", { name: machine.name })}
                onClick={remove}
              >
                <Trash2 className="icon-xs" />
                {armed ? <span>{i18n.t("spaces.card.sure")}</span> : null}
              </button>
            </Tip>
          </div>
        ) : null}
      </footer>
    </article>
  );
}

export function MachinesPage({
  i18n,
  port,
  detail,
  meId,
  onChanged,
  onFailed,
  onToggleSidebar,
  stale = false,
  back = null,
}: MachinesPageProps) {
  const [confirming, setConfirming] = useState<Confirming | null>(null);
  const [left, setLeft] = useState<readonly string[]>([]);
  const [adding, setAdding] = useState(false);
  const [half, setHalf] = useState<{ readonly id: string; readonly done: boolean } | null>(null);
  const [sure, setSure] = useState<string | null>(null);
  const [showKey, setShowKey] = useState(false);
  const [access, setAccess] = useState<SpaceMachine | null>(null);
  const [disk, setDisk] = useState<SpaceMachine | null>(null);
  const [editing, setEditing] = useState<{ readonly machine: SpaceMachine; readonly user: string } | null>(
    null,
  );
  const [tools, setTools] = useState<SpaceMachine | null>(null);
  const [making, setMaking] = useState(false);
  const [started, setStarted] = useState<string | null>(null);
  const slow = useLater(detail === null);
  const toggle = { back, ...(onToggleSidebar === undefined ? {} : { onToggleSidebar }) };
  const spaceId = detail?.space.id ?? null;
  if (!stale && spaceId !== null && sure !== spaceId) {
    setSure(spaceId);
  }
  const kept = useLater(stale && sure !== spaceId, SHOW_KEPT_MS);
  const made = half?.done === true ? detail?.machines.find((machine) => machine.id === half.id) : undefined;
  if (made !== undefined && (detail?.space.kind !== "personal" || wasChecked(made))) {
    setHalf(null);
  }
  if (detail === null || slow) {
    return (
      <section className="sp-page">
        <PageTop i18n={i18n} title={i18n.t("spaces.machines.title")} subtitle={"\u00a0"} {...toggle} />
        <div className="sp-loading">{slow ? <LoaderCircle className="icon spin" /> : null}</div>
      </section>
    );
  }
  const personal = detail.space.kind === "personal";
  const machines = detail.machines.filter((machine) => machine.id !== half?.id);
  const lead = personal
    ? "spaces.machines.leadPersonal"
    : detail.canManage
      ? "spaces.machines.leadTeam"
      : "spaces.machines.leadMember";
  const newContainer =
    detail.pools.length === 0 ? null : (
      <button type="button" className="btn btn-outline sp-top-short" onClick={() => setMaking(true)}>
        <Box className="icon-sm" />
        <span>{i18n.t("spaces.containers.open")}</span>
      </button>
    );
  const actions = detail.canManage ? (
    <>
      {detail.publicKey === null ? null : (
        <button type="button" className="btn btn-ghost sp-top-short" onClick={() => setShowKey(true)}>
          <KeyRound className="icon-sm" />
          <span>{i18n.t("spaces.machines.key")}</span>
        </button>
      )}
      {newContainer}
      <button type="button" className="btn btn-outline" onClick={() => setAdding(true)}>
        <Plus className="icon-sm" />
        {i18n.t("spaces.machines.add")}
      </button>
    </>
  ) : undefined;
  return (
    <section className="sp-page">
      <PageTop
        i18n={i18n}
        title={i18n.t("spaces.machines.title")}
        subtitle={detail.space.name}
        {...toggle}
        {...(actions === undefined ? {} : { actions })}
      />
      <div className="sp-body">
        <div className="sp-wide">
          <div className="sp-intro">
            <h2>{i18n.t("spaces.machines.heading")}</h2>
            <p>{i18n.t(lead)}</p>
          </div>
          {left.length === 0 ? null : (
            <Note tone="warn">{i18n.t("spaces.leftovers", { names: left.join(", ") })}</Note>
          )}
          {started !== null &&
          detail.machines.some((machine) =>
            machine.containers.some((entry) => entry.name === started && entry.state === "creating"),
          ) ? (
            <Note tone="ok">{i18n.t("spaces.containers.started", { name: started })}</Note>
          ) : null}
          {machines.length === 0 ? (
            <div className="sp-empty">
              <Server className="icon" />
              <p>
                {detail.canManage
                  ? i18n.t("spaces.machines.empty")
                  : i18n.t("spaces.machines.noneForYou", { names: owners(detail) })}
              </p>
              {detail.canManage ? (
                <div className="sp-empty-acts">
                  {newContainer}
                  <button type="button" className="btn btn-primary" onClick={() => setAdding(true)}>
                    <Plus className="icon-sm" />
                    {i18n.t("spaces.machines.add")}
                  </button>
                </div>
              ) : null}
            </div>
          ) : (
            <section className="sp-grid-cards" aria-label={i18n.t("spaces.machines.title")}>
              {machines.map((machine) => (
                <MachineCard
                  key={machine.id}
                  i18n={i18n}
                  port={port}
                  machine={machine}
                  detail={detail}
                  meId={meId}
                  onChanged={onChanged}
                  onFailed={onFailed}
                  confirm={setConfirming}
                  onAccess={() => setAccess(machine)}
                  onDisk={() => setDisk(machine)}
                  onEdit={(user) => setEditing({ machine, user })}
                  onTools={() => setTools(machine)}
                  unsure={sure !== detail.space.id && !kept}
                />
              ))}
            </section>
          )}
        </div>
      </div>
      {adding ? (
        <AddMachineDialog
          i18n={i18n}
          port={port}
          detail={detail}
          meId={meId}
          onChanged={onChanged}
          onClose={() => setAdding(false)}
          onHalf={setHalf}
        />
      ) : null}
      {showKey && detail.publicKey !== null ? (
        <KeyDialog i18n={i18n} publicKey={detail.publicKey} onClose={() => setShowKey(false)} />
      ) : null}
      {making ? (
        <NewContainerDialog
          i18n={i18n}
          port={port}
          detail={detail}
          onChanged={(name) => {
            setStarted(name);
            onChanged();
          }}
          onClose={() => setMaking(false)}
        />
      ) : null}
      {tools === null ? null : (
        <ToolsDialog
          i18n={i18n}
          port={port}
          machine={tools}
          grants={toolGrants(tools, meId)}
          askOwners={
            detail.canManage ? undefined : i18n.t("spaces.card.askOwners", { names: owners(detail) })
          }
          onClose={() => setTools(null)}
        />
      )}
      {editing === null ? null : (
        <EditMachineDialog
          i18n={i18n}
          port={port}
          machine={editing.machine}
          user={editing.user}
          publicKey={detail.publicKey}
          onChanged={onChanged}
          onClose={() => setEditing(null)}
        />
      )}
      {disk === null ? null : (
        <DiskDialog
          i18n={i18n}
          port={port}
          machine={disk}
          detail={detail}
          onChanged={onChanged}
          onClose={() => setDisk(null)}
        />
      )}
      {access === null ? null : (
        <AccessDialog
          i18n={i18n}
          port={port}
          machine={access}
          members={detail.members}
          onChanged={onChanged}
          onClose={() => setAccess(null)}
        />
      )}
      {confirming === null ? null : (
        <TypedConfirm
          i18n={i18n}
          confirming={confirming}
          onCancel={() => setConfirming(null)}
          onDone={(result) => {
            setConfirming(null);
            const leftovers =
              typeof result === "object" && result !== null ? Reflect.get(result, "leftovers") : undefined;
            setLeft(Array.isArray(leftovers) ? leftovers.filter((entry) => typeof entry === "string") : []);
            onChanged();
          }}
        />
      )}
    </section>
  );
}
