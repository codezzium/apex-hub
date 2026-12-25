import {
  type HostCheck,
  type HostJob,
  type HostTask,
  INCUS_MANAGER,
  PREPARE_ROOM_GB,
  type RootWay,
} from "@apex-hub/protocol";
import {
  Dialog,
  type I18n,
  type Problem,
  ProblemNote,
  problemLine,
  problemText,
  reasonText,
  SelectBox,
  useLater,
  WaitIcon,
} from "@apex-hub/web-kit";
import {
  ArrowUpCircle,
  Check,
  CircleAlert,
  Copy,
  LoaderCircle,
  type LucideIcon,
  Search,
  Trash2,
  Wrench,
} from "lucide-react";
import { useState } from "react";
import type { AdminApi, MachineInfo } from "./api";
import { CopyBox, digits, Field, gb, inRange, wholeGb } from "./parts";

const SPARE_GB = 2;
const INSTALL_GB = 1;

const PHASES: Readonly<Record<HostTask, readonly HostJob["phase"][]>> = {
  prepare: ["root", "access", "network", "selftest"],
  update: ["root", "access", "network", "members", "selftest"],
  undo: ["root", "cleanup"],
};

const TASK_ICONS: Readonly<Record<HostTask, LucideIcon>> = {
  prepare: Wrench,
  update: ArrowUpCircle,
  undo: Trash2,
};

function quote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

export function manualCommand(check: HostCheck, roomGb: number): string {
  const path = `/root/apex-hub-${check.task}.sh`;
  const args = [...check.args.map(quote), ...(check.task === "prepare" ? [String(roomGb)] : [])];
  return [
    `cat > ${path} <<'APEX_HUB_EOF'`,
    check.script.trimEnd(),
    "APEX_HUB_EOF",
    `sh ${path} apply ${args.join(" ")}`,
  ].join("\n");
}

function keyCommand(publicKey: string, user: string): string {
  const home = user === "root" ? "/root" : `/home/${user}`;
  return `install -d -m 700 ${home}/.ssh && echo ${quote(publicKey)} >> ${home}/.ssh/authorized_keys`;
}

function adoptCommands(publicKey: string): string {
  const folder = `/home/${INCUS_MANAGER}/.ssh`;
  return [
    `useradd -m -s /bin/bash ${INCUS_MANAGER}`,
    `usermod -aG incus-admin ${INCUS_MANAGER}`,
    `install -d -m 700 -o ${INCUS_MANAGER} -g ${INCUS_MANAGER} ${folder}`,
    `echo ${quote(publicKey)} >> ${folder}/authorized_keys`,
    `chown ${INCUS_MANAGER}: ${folder}/authorized_keys && chmod 600 ${folder}/authorized_keys`,
  ].join("\n");
}

function wayOf(value: string): RootWay {
  if (value.startsWith("sudo:")) {
    return { kind: "sudo", grantId: value.slice(5) };
  }
  return value === "manual" ? { kind: "manual" } : { kind: "root" };
}

function shortVersion(version: string): string {
  return /^(?:\d+:)?(\d+(?:\.\d+){1,3})/.exec(version)?.[1] ?? version;
}

export function versionStep(i18n: I18n, from: string, to: string): { from: string; to: string } {
  const [left, right] = [shortVersion(from), shortVersion(to)];
  if (left !== right) {
    return { from: left, to: right };
  }
  const built = (version: string): string => {
    const date = /-(\d{4})(\d{2})(\d{2})\d{4}$/.exec(version);
    return date === null
      ? version
      : `${shortVersion(version)} (${new Intl.DateTimeFormat(i18n.locale, { dateStyle: "short" }).format(
          new Date(Number(date[1]), Number(date[2]) - 1, Number(date[3])),
        )})`;
  };
  return { from: built(from), to: built(to) };
}

function CopyBlock({ i18n, text }: { readonly i18n: I18n; readonly text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="adm-script">
      <pre className="mono">{text}</pre>
      <button
        type="button"
        className="btn btn-outline"
        onClick={() => {
          void navigator.clipboard?.writeText(text).then(() => setCopied(true));
        }}
      >
        <Copy className="icon-sm" />
        {i18n.t(copied ? "admin.copied" : "admin.copy")}
      </button>
    </div>
  );
}

export function jobProblem(i18n: I18n, job: HostJob): string {
  return job.reason === undefined ? i18n.t("admin.host.unknown") : problemLine(reasonText(i18n, job.reason));
}

export function jobLine(i18n: I18n, job: HostJob): string {
  return i18n.t(`admin.host.${job.task}.${job.state}`, {
    error: jobProblem(i18n, job),
    phase: i18n.t(`admin.host.phase.${job.phase}`),
  });
}

function checkName(i18n: I18n, name: string): string {
  if (name.startsWith("closed ")) {
    return i18n.t("admin.host.test.closed", { target: name.slice(7) });
  }
  if (name.startsWith("members ")) {
    return i18n.t("admin.host.test.members", { n: name.slice(8) });
  }
  return i18n.t(`admin.host.test.${name}`);
}

function Progress({ i18n, job }: { readonly i18n: I18n; readonly job: HostJob }) {
  const phases = PHASES[job.task];
  const at = phases.indexOf(job.phase);
  return (
    <div className="adm-prepare-progress" role="status" aria-busy={job.state === "running"}>
      <ol className="adm-steps">
        {phases.map((phase, index) => {
          const current = index === at && job.state === "running";
          const passed = index < at || (index === at && job.state === "done");
          const broken = index === at && job.state === "failed";
          return (
            <li
              key={phase}
              className={passed ? "is-done" : broken ? "is-bad" : current ? "is-now" : "is-later"}
            >
              {passed ? (
                <Check className="icon-sm" />
              ) : broken ? (
                <CircleAlert className="icon-sm" />
              ) : current ? (
                <LoaderCircle className="icon-sm spin" />
              ) : (
                <span className="adm-step-dot" />
              )}
              <span>{i18n.t(`admin.host.phase.${phase}`)}</span>
              {phase === "root" ? (
                <span className="muted">
                  {job.steps.length === 0
                    ? "\u00a0"
                    : job.steps.map((step) => i18n.t(`admin.host.rootStep.${step}`)).join(" · ")}
                </span>
              ) : null}
            </li>
          );
        })}
      </ol>
      {job.checks.length === 0 ? null : (
        <ul className="adm-checks">
          {job.checks.map((check) => (
            <li key={check.name} className={check.ok ? "tone-good" : "tone-bad"}>
              {check.ok ? <Check className="icon-sm" /> : <CircleAlert className="icon-sm" />}
              {checkName(i18n, check.name)}
            </li>
          ))}
        </ul>
      )}
      {job.state === "running" ? null : (
        <p className={job.state === "failed" ? "tone-bad" : "tone-good"} role="status">
          {jobLine(i18n, job)}
        </p>
      )}
    </div>
  );
}

function Found({ i18n, check }: { readonly i18n: I18n; readonly check: HostCheck }) {
  const { facts, update } = check;
  const step = update === null ? null : versionStep(i18n, update.from, update.to);
  if (facts === null && step === null) {
    return null;
  }
  const lines: { readonly key: string; readonly text: string; readonly warn?: boolean }[] = [];
  if (step !== null) {
    lines.push({ key: "versions", text: i18n.t("admin.host.versions", step) });
  }
  if (check.task === "update") {
    lines.push({
      key: "containers",
      text:
        check.containers.length === 0
          ? i18n.t("admin.host.noContainers")
          : i18n.t("admin.host.containers", { names: check.containers.join(", ") }),
    });
  }
  if (facts !== null) {
    lines.push({ key: "system", text: `${facts.system} · ${facts.kernel} · ${facts.arch}` });
    if (check.task === "prepare" && facts.freeBytes !== null) {
      lines.push({ key: "free", text: i18n.t("admin.host.free", { free: gb(i18n, facts.freeBytes) }) });
    }
    if (check.task !== "update" && facts.incus !== null) {
      lines.push({ key: "incus", text: i18n.t("admin.host.incus", { version: shortVersion(facts.incus) }) });
    }
    if (check.task === "prepare" && facts.docker) {
      lines.push({ key: "docker", text: i18n.t("admin.host.docker") });
    }
    if (check.task === "prepare" && facts.incusAdmins.length > 0) {
      lines.push({
        key: "admins",
        text: i18n.t("admin.host.otherAdmins", { names: facts.incusAdmins.join(", ") }),
        warn: true,
      });
    }
  }
  return (
    <div className="adm-prepare-block">
      <h3>{i18n.t("admin.host.found")}</h3>
      <ul className="adm-found">
        {lines.map((line) => (
          <li key={line.key} className={line.warn === true ? "tone-warn" : undefined}>
            {line.text}
          </li>
        ))}
      </ul>
    </div>
  );
}

export function HostDialog({
  i18n,
  api,
  machine,
  meId,
  task,
  follow,
  onTask,
  onStarted,
  onPool,
  onClose,
}: {
  readonly i18n: I18n;
  readonly api: AdminApi;
  readonly machine: MachineInfo;
  readonly meId: string;
  readonly task: HostTask;
  readonly follow: boolean;
  readonly onTask: (task: HostTask) => void;
  readonly onStarted: () => void;
  readonly onPool: () => void;
  readonly onClose: () => void;
}) {
  const own = machine.grants.filter((grant) => grant.userId === meId && grant.osUser !== INCUS_MANAGER);
  const [how, setHow] = useState(own[0] === undefined ? "root" : `sudo:${own[0].id}`);
  const [check, setCheck] = useState<HostCheck | null>(null);
  const [checkedHow, setCheckedHow] = useState<string | null>(null);
  const [room, setRoom] = useState<string | null>(null);
  const [typed, setTyped] = useState("");
  const [script, setScript] = useState(false);
  const [busy, setBusy] = useState<"check" | "start" | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const checking = useLater(busy === "check");
  const starting = useLater(busy === "start");
  const job = machine.job?.task === task ? machine.job : null;
  const [following, setFollowing] = useState(job?.state === "running" || (follow && job?.state === "done"));
  const shown = following ? job : null;
  const way = wayOf(how);
  const fresh = check !== null && checkedHow === how && check.task === task;
  const free = check?.facts?.freeBytes ?? null;
  const freeGb = free === null ? null : Math.floor(free / 1024 ** 3);
  const roomMax = Math.min(
    PREPARE_ROOM_GB.max,
    freeGb === null ? PREPARE_ROOM_GB.max : Math.max(0, freeGb - SPARE_GB - INSTALL_GB),
  );
  const roomValue =
    room ??
    String(
      Math.max(
        PREPARE_ROOM_GB.min,
        Math.min(
          PREPARE_ROOM_GB.default,
          roomMax,
          freeGb === null ? PREPARE_ROOM_GB.default : Math.floor(freeGb / 2),
        ),
      ),
    );
  const roomOk = check === null || !check.needsRoom || inRange(roomValue, PREPARE_ROOM_GB.min, roomMax);
  const mustType = machine.isHubHost || task === "undo";
  const user = way.kind === "sudo" ? (own.find((grant) => grant.id === way.grantId)?.osUser ?? "?") : "root";
  const usable =
    fresh &&
    check.blockers.length === 0 &&
    (way.kind === "manual" ? check.access !== "denied" : check.access === "ok") &&
    roomOk;
  const ready = usable && (!mustType || typed === machine.name);
  const options = [
    ...own.map((grant) => ({
      value: `sudo:${grant.id}`,
      label: i18n.t("admin.host.viaSudo", { user: grant.osUser }),
    })),
    { value: "root", label: i18n.t("admin.host.viaRoot") },
    { value: "manual", label: i18n.t("admin.host.viaManual") },
  ];
  const failed = (error: unknown): void => {
    setBusy(null);
    setProblem(problemText(i18n, error));
  };
  const inspect = (): void => {
    setBusy("check");
    setProblem(null);
    api.hostCheck(machine.id, task, way).then((result) => {
      setBusy(null);
      setCheck(result);
      setCheckedHow(how);
    }, failed);
  };
  const start = (): void => {
    setBusy("start");
    setProblem(null);
    api
      .hostRun({
        machineId: machine.id,
        task,
        way,
        ...(task === "prepare" ? { roomGb: Number(roomValue) } : {}),
        ...(check?.update == null ? {} : { target: check.update.to }),
        ...(mustType ? { confirm: typed } : {}),
      })
      .then(() => {
        setBusy(null);
        onStarted();
      }, failed);
  };
  return (
    <Dialog
      title={i18n.t(`admin.host.${task}.title`, { host: machine.name })}
      closeLabel={i18n.t("admin.close")}
      onClose={onClose}
    >
      <div className="adm-dialog adm-prepare">
        {shown !== null ? (
          <>
            <Progress i18n={i18n} job={shown} />
            <div className="dialog-acts">
              {shown.state === "failed" ? (
                <button
                  type="button"
                  className="btn btn-ghost"
                  onClick={() => {
                    setFollowing(false);
                    setCheck(null);
                  }}
                >
                  {i18n.t("admin.host.retry")}
                </button>
              ) : null}
              <button type="button" className="btn btn-ghost" onClick={onClose}>
                {i18n.t("admin.close")}
              </button>
              {shown.state === "done" && task === "prepare" ? (
                <button type="button" className="btn btn-primary" onClick={onPool}>
                  {i18n.t("admin.pool.make")}
                </button>
              ) : null}
            </div>
          </>
        ) : (
          <>
            <p className="muted">{i18n.t(`admin.host.${task}.lead`)}</p>
            {job?.state === "failed" ? <p className="tone-bad">{jobLine(i18n, job)}</p> : null}
            <div className="field">
              <span id="adm-host-how">{i18n.t("admin.host.how")}</span>
              <SelectBox labelledBy="adm-host-how" value={how} onChange={setHow} options={options} />
            </div>
            {!fresh ? null : (
              <>
                {check.access === "denied" ? (
                  <div className="adm-prepare-block">
                    <p className="tone-bad">{i18n.t("admin.host.denied", { user })}</p>
                    <CopyBox i18n={i18n} text={keyCommand(check.publicKey, user)} />
                  </div>
                ) : null}
                {check.access === "unreachable" ? (
                  <p className="tone-bad">{i18n.t("admin.host.unreachable")}</p>
                ) : null}
                {check.access === "none" ? <p className="muted">{i18n.t("admin.host.noAccess")}</p> : null}
              </>
            )}
            {!fresh || check.access === "denied" || check.access === "unreachable" ? null : (
              <>
                <Found i18n={i18n} check={check} />
                {check.blockers.length === 0 ? null : (
                  <div className="adm-prepare-block" role="alert">
                    <p className="tone-bad">{i18n.t("admin.host.blocked")}</p>
                    <ul className="adm-found">
                      {check.blockers.map((blocker) => (
                        <li key={blocker} className="tone-bad">
                          {i18n.t(`admin.host.blocker.${blocker}`)}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
                {task === "prepare" && check.blockers.includes("incus") ? (
                  <div className="adm-prepare-block">
                    <p>{i18n.t("admin.host.adopt")}</p>
                    <CopyBlock i18n={i18n} text={adoptCommands(check.publicKey)} />
                  </div>
                ) : null}
                {check.running === null ? null : (
                  <p className="tone-warn">{i18n.t(`admin.host.follow.${check.running}`)}</p>
                )}
                {check.blockers.length > 0 ? null : (
                  <div className="adm-prepare-block">
                    <h3>{i18n.t("admin.host.plan")}</h3>
                    <ol className="adm-plan">
                      {check.steps.map((step) => (
                        <li key={step.id} className={step.done ? "muted" : undefined}>
                          {i18n.t(`admin.host.step.${step.id}`)}
                          {step.done ? ` (${i18n.t("admin.host.stepDone")})` : ""}
                        </li>
                      ))}
                    </ol>
                    {task === "prepare" ? <p className="muted">{i18n.t("admin.host.prepare.wont")}</p> : null}
                  </div>
                )}
                {check.needsRoom && check.blockers.length === 0 ? (
                  <Field
                    label={i18n.t("admin.host.room")}
                    value={roomValue}
                    mono
                    onChange={(next) => setRoom(digits(next))}
                    bad={!roomOk}
                    {...(!roomOk
                      ? { hint: i18n.t("admin.pool.range", { min: PREPARE_ROOM_GB.min, max: roomMax }) }
                      : free === null
                        ? {}
                        : { hint: i18n.t("admin.host.roomHint", { free: wholeGb(free) }) })}
                  />
                ) : null}
                {mustType && check.blockers.length === 0 ? (
                  <Field
                    label={i18n.t(task === "undo" ? "admin.host.undo.confirm" : "admin.host.hubHost", {
                      name: machine.name,
                    })}
                    value={typed}
                    mono
                    onChange={setTyped}
                  />
                ) : null}
                {check.blockers.length > 0 ? null : way.kind === "manual" ? (
                  <div className="adm-prepare-block">
                    <p>{i18n.t("admin.host.manualLead")}</p>
                    <CopyBlock i18n={i18n} text={manualCommand(check, Number(roomValue))} />
                  </div>
                ) : (
                  <div className="adm-prepare-block">
                    <button type="button" className="btn btn-ghost" onClick={() => setScript(!script)}>
                      {i18n.t(script ? "admin.host.hideScript" : "admin.host.showScript")}
                    </button>
                    {script ? <CopyBlock i18n={i18n} text={check.script} /> : null}
                  </div>
                )}
              </>
            )}
            <ProblemNote problem={problem} trying={busy !== null} />
            <div className="dialog-acts">
              {task === "prepare" && fresh && check.steps.some((step) => step.done) ? (
                <button type="button" className="btn btn-ghost adm-push" onClick={() => onTask("undo")}>
                  {i18n.t("admin.host.undo.open")}
                </button>
              ) : null}
              <button type="button" className="btn btn-ghost" onClick={onClose}>
                {i18n.t("admin.cancel")}
              </button>
              <button
                type="button"
                className={fresh ? "btn btn-ghost" : "btn btn-primary"}
                disabled={busy !== null}
                aria-busy={checking}
                onClick={inspect}
              >
                <WaitIcon busy={checking} icon={Search} />
                {i18n.t(fresh ? "admin.host.recheck" : "admin.host.check")}
              </button>
              {fresh ? (
                <button
                  type="button"
                  className={task === "undo" ? "btn btn-destructive" : "btn btn-primary"}
                  disabled={busy !== null || !ready}
                  aria-busy={starting}
                  onClick={start}
                >
                  <WaitIcon busy={starting} icon={TASK_ICONS[task]} />
                  {i18n.t(way.kind === "manual" ? "admin.host.continue" : `admin.host.${task}.start`)}
                </button>
              ) : null}
            </div>
          </>
        )}
      </div>
    </Dialog>
  );
}
