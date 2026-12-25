import {
  CONTAINER_DISK_GB,
  POOL_CPUS,
  POOL_DISK_DEFAULT_GB,
  POOL_MEM_GB,
  POOL_PER_PERSON,
} from "@apex-hub/protocol";
import {
  Checkbox,
  Dialog,
  type I18n,
  type Problem,
  ProblemNote,
  problemText,
  SelectBox,
  WaitIcon,
} from "@apex-hub/web-kit";
import { Box, Check, RefreshCw, UserPlus } from "lucide-react";
import { type FormEvent, useEffect, useState } from "react";
import type { AdminApi, MachineInfo, TargetsInfo } from "./api";
import { actionText, CopyBox, digits, Field, gb, inRange, NoteIcon, when, wholeGb } from "./parts";
import type { Note, NoteAction } from "./status";

const USERNAME = /^[a-z][a-z0-9._-]{1,31}$/;

export function TypedConfirm({
  i18n,
  title,
  body,
  expected,
  busy,
  problem = null,
  onConfirm,
  onCancel,
}: {
  readonly i18n: I18n;
  readonly title: string;
  readonly body: string;
  readonly expected: string | null;
  readonly busy: boolean;
  readonly problem?: Problem | null;
  readonly onConfirm: (typed: string | undefined) => void;
  readonly onCancel: () => void;
}) {
  const [typed, setTyped] = useState("");
  return (
    <Dialog title={title} closeLabel={i18n.t("admin.close")} onClose={onCancel} alert>
      <form
        className="adm-confirm"
        onSubmit={(event) => {
          event.preventDefault();
          onConfirm(expected === null ? undefined : typed);
        }}
      >
        <p id="adm-confirm-body">{body}</p>
        {expected === null ? null : (
          <input
            className="input mono adm-typed"
            aria-label={expected}
            aria-describedby="adm-confirm-body"
            value={typed}
            readOnly={busy}
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => setTyped(event.target.value)}
          />
        )}
        <ProblemNote problem={problem} trying={busy} />
        <div className="dialog-acts">
          <button type="button" className="btn btn-ghost" onClick={onCancel}>
            {i18n.t("admin.cancel")}
          </button>
          <button
            type="submit"
            className="btn btn-destructive"
            aria-describedby="adm-confirm-body"
            aria-busy={busy}
            disabled={busy || (expected !== null && typed !== expected)}
          >
            {i18n.t(busy ? "admin.removing" : "admin.confirm")}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

export function PoolDialog({
  i18n,
  api,
  machine,
  teams,
  onDone,
  onClose,
}: {
  readonly i18n: I18n;
  readonly api: AdminApi;
  readonly machine: MachineInfo;
  readonly teams: readonly { readonly id: string; readonly name: string }[];
  readonly onDone: () => void;
  readonly onClose: () => void;
}) {
  const pool = machine.pool;
  const room = machine.facts?.poolFree ?? null;
  const [openTo, setOpenTo] = useState<"everyone" | "teams">(pool?.openTo ?? "everyone");
  const [chosen, setChosen] = useState<ReadonlySet<string>>(
    new Set(pool?.teams.map((team) => team.id) ?? []),
  );
  const [perPerson, setPerPerson] = useState(String(pool?.perPerson ?? POOL_PER_PERSON.default));
  const [maxDisk, setMaxDisk] = useState(
    String(
      pool?.maxDiskGb ??
        Math.max(
          CONTAINER_DISK_GB.min,
          Math.min(POOL_DISK_DEFAULT_GB, room === null ? POOL_DISK_DEFAULT_GB : wholeGb(room)),
        ),
    ),
  );
  const [cpus, setCpus] = useState(pool?.maxCpus == null ? "" : String(pool.maxCpus));
  const [mem, setMem] = useState(pool?.maxMemGb == null ? "" : String(pool.maxMemGb));
  const cores = machine.facts?.cpus ?? null;
  const memory = machine.facts?.memTotal ?? null;
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const mostCpus = cores ?? POOL_CPUS.max;
  const mostMem =
    memory === null ? POOL_MEM_GB.max : Math.max(POOL_MEM_GB.min, Math.ceil(memory / 1024 ** 3));
  const perPersonOk = inRange(perPerson, POOL_PER_PERSON.min, POOL_PER_PERSON.max);
  const diskOk = inRange(maxDisk, CONTAINER_DISK_GB.min, CONTAINER_DISK_GB.max);
  const cpusOk = cpus === "" || inRange(cpus, POOL_CPUS.min, mostCpus);
  const memOk = mem === "" || inRange(mem, POOL_MEM_GB.min, mostMem);
  const valid = perPersonOk && diskOk && cpusOk && memOk;
  const rangeText = (min: number, max: number): string => i18n.t("admin.pool.range", { min, max });
  const run = (job: Promise<void>): void => {
    setBusy(true);
    setProblem(null);
    job.then(
      () => {
        onDone();
        onClose();
      },
      (error: unknown) => {
        setBusy(false);
        setProblem(problemText(i18n, error));
      },
    );
  };
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    run(
      api.setPool({
        machineId: machine.id,
        openTo,
        teamIds: openTo === "teams" ? [...chosen] : [],
        perPerson: Number(perPerson),
        maxDiskGb: Number(maxDisk),
        maxCpus: cpus === "" ? null : Number(cpus),
        maxMemGb: mem === "" ? null : Number(mem),
      }),
    );
  };
  return (
    <Dialog
      title={i18n.t("admin.pool.title", { host: machine.name })}
      closeLabel={i18n.t("admin.close")}
      onClose={onClose}
    >
      <form className="adm-dialog" onSubmit={submit}>
        <p className="muted">{i18n.t("admin.pool.lead", { host: machine.name })}</p>
        <p className="muted">{i18n.t("admin.pool.manager")}</p>
        <div className="field">
          <span id="adm-pool-who">{i18n.t("admin.pool.who")}</span>
          <SelectBox
            labelledBy="adm-pool-who"
            value={openTo}
            onChange={(next) => setOpenTo(next === "teams" ? "teams" : "everyone")}
            options={[
              { value: "everyone", label: i18n.t("admin.pool.whoEveryone") },
              { value: "teams", label: i18n.t("admin.pool.whoTeams") },
            ]}
          />
        </div>
        {openTo !== "teams" ? null : teams.length === 0 ? (
          <p className="muted">{i18n.t("admin.pool.noTeams")}</p>
        ) : (
          <div className="adm-teams">
            {teams.map((team) => (
              <label key={team.id} className="adm-toggle">
                <Checkbox
                  checked={chosen.has(team.id)}
                  onCheckedChange={(on) => {
                    const next = new Set(chosen);
                    if (on) {
                      next.add(team.id);
                    } else {
                      next.delete(team.id);
                    }
                    setChosen(next);
                  }}
                />
                {team.name}
              </label>
            ))}
          </div>
        )}
        <div className="adm-grid">
          <Field
            label={i18n.t("admin.pool.perPerson")}
            value={perPerson}
            mono
            onChange={(next) => setPerPerson(digits(next))}
            hint={rangeText(POOL_PER_PERSON.min, POOL_PER_PERSON.max)}
            bad={!perPersonOk}
          />
          <Field
            label={i18n.t("admin.pool.maxDisk")}
            value={maxDisk}
            mono
            onChange={(next) => setMaxDisk(digits(next))}
            bad={!diskOk}
            {...(!diskOk
              ? { hint: rangeText(CONTAINER_DISK_GB.min, CONTAINER_DISK_GB.max) }
              : room === null
                ? {}
                : { hint: i18n.t("admin.pool.room", { free: gb(i18n, room) }) })}
          />
          <Field
            label={i18n.t("admin.pool.maxCpus")}
            value={cpus}
            mono
            onChange={(next) => setCpus(digits(next))}
            bad={!cpusOk}
            hint={
              !cpusOk
                ? rangeText(POOL_CPUS.min, mostCpus)
                : cores === null
                  ? i18n.t("admin.pool.noLimit")
                  : i18n.t("admin.pool.cpuHint", { n: cores })
            }
          />
          <Field
            label={i18n.t("admin.pool.maxMem")}
            value={mem}
            mono
            onChange={(next) => setMem(digits(next))}
            bad={!memOk}
            hint={
              !memOk
                ? rangeText(POOL_MEM_GB.min, mostMem)
                : memory === null
                  ? i18n.t("admin.pool.noLimit")
                  : i18n.t("admin.pool.memHint", { n: gb(i18n, memory) })
            }
          />
        </div>
        <ProblemNote problem={problem} trying={busy} />
        <div className="dialog-acts">
          {pool === null ? null : (
            <button
              type="button"
              className="btn btn-ghost adm-push"
              disabled={busy}
              onClick={() => run(api.stopPool(machine.id))}
            >
              {i18n.t("admin.pool.stop")}
            </button>
          )}
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            {i18n.t("admin.cancel")}
          </button>
          <button type="submit" className="btn btn-primary" disabled={busy || !valid}>
            <WaitIcon busy={busy} icon={Check} />
            {i18n.t("admin.pool.save")}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

function startingDisk(host: MachineInfo | undefined): string {
  const room = host?.facts?.poolFree ?? null;
  const most = host?.pool?.maxDiskGb ?? CONTAINER_DISK_GB.default;
  return String(
    Math.max(
      CONTAINER_DISK_GB.min,
      Math.min(CONTAINER_DISK_GB.default, most, room === null ? most : wholeGb(room)),
    ),
  );
}

export function MakeDialog({
  i18n,
  api,
  hosts,
  forWhom,
  onDone,
  onClose,
}: {
  readonly i18n: I18n;
  readonly api: AdminApi;
  readonly hosts: readonly MachineInfo[];
  readonly forWhom: string | null;
  readonly onDone: (name: string) => void;
  readonly onClose: () => void;
}) {
  const [hostId, setHostId] = useState(hosts[0]?.id ?? "");
  const host = hosts.find((entry) => entry.id === hostId);
  const room = host?.facts?.poolFree ?? null;
  const most = host?.pool?.maxDiskGb ?? CONTAINER_DISK_GB.max;
  const [targets, setTargets] = useState<TargetsInfo | null>(null);
  const [target, setTarget] = useState<string | null>(forWhom === null ? null : `u:${forWhom}`);
  const [name, setName] = useState("");
  const [disk, setDisk] = useState(startingDisk(host));
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  useEffect(() => {
    api.containerTargets().then(setTargets, (error: unknown) => setProblem(problemText(i18n, error)));
  }, [api, i18n]);
  const options = [
    ...(targets?.people ?? []).map((entry) => ({
      value: `u:${entry.id}`,
      label: entry.displayName,
      note: `@${entry.username}`,
    })),
    ...(targets?.teams ?? []).map((entry) => ({
      value: `t:${entry.id}`,
      label: i18n.t("admin.make.team", { name: entry.name }),
    })),
  ];
  const diskOk = inRange(disk, CONTAINER_DISK_GB.min, most);
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    if (target === null || host === undefined) {
      return;
    }
    setBusy(true);
    setProblem(null);
    const id = target.slice(2);
    api
      .createContainer({
        poolId: host.id,
        name: name.trim(),
        target: target.startsWith("t:") ? { spaceId: id } : { userId: id },
        diskGb: Number(disk),
      })
      .then(
        (made) => {
          onDone(made);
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
      title={
        hosts.length === 1 && host !== undefined
          ? i18n.t("admin.make.title", { host: host.name })
          : i18n.t("admin.make.open")
      }
      closeLabel={i18n.t("admin.close")}
      onClose={onClose}
    >
      <form className="adm-dialog" onSubmit={submit}>
        <p className="muted">{i18n.t("admin.make.lead")}</p>
        {hosts.length < 2 ? null : (
          <div className="field">
            <span id="adm-make-host">{i18n.t("admin.make.host")}</span>
            <SelectBox
              labelledBy="adm-make-host"
              value={hostId}
              onChange={(next) => {
                setHostId(next);
                setDisk(startingDisk(hosts.find((entry) => entry.id === next)));
              }}
              options={hosts.map((entry) => ({ value: entry.id, label: entry.name }))}
            />
          </div>
        )}
        <div className="adm-grid">
          <div className="field">
            <span id="adm-make-for">{i18n.t("admin.make.for")}</span>
            <SelectBox
              labelledBy="adm-make-for"
              value={targets === null ? null : target}
              onChange={setTarget}
              options={options}
              disabled={targets === null}
            />
          </div>
          <Field label={i18n.t("admin.make.name")} value={name} onChange={setName} />
        </div>
        <Field
          label={i18n.t("admin.make.disk")}
          value={disk}
          mono
          onChange={(next) => setDisk(digits(next))}
          bad={!diskOk}
          hint={
            diskOk
              ? `${i18n.t("admin.make.diskHint", { max: most })}${
                  room === null ? "" : ` ${i18n.t("admin.pool.room", { free: gb(i18n, room) })}`
                }`
              : i18n.t("admin.pool.range", { min: CONTAINER_DISK_GB.min, max: most })
          }
        />
        <ProblemNote
          problem={host === undefined ? { why: i18n.t("admin.make.closed") } : problem}
          trying={busy}
        />
        <div className="dialog-acts">
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            {i18n.t("admin.cancel")}
          </button>
          <button
            type="submit"
            className="btn btn-primary"
            disabled={busy || host === undefined || target === null || name.trim() === "" || !diskOk}
          >
            <WaitIcon busy={busy} icon={Box} />
            {i18n.t("admin.make.submit")}
          </button>
        </div>
      </form>
    </Dialog>
  );
}

function LinkBody({
  i18n,
  url,
  onClose,
}: {
  readonly i18n: I18n;
  readonly url: string;
  readonly onClose: () => void;
}) {
  return (
    <div className="adm-dialog">
      <p>{i18n.t("admin.link.lead")}</p>
      <CopyBox i18n={i18n} text={url} />
      <div className="dialog-acts">
        <button type="button" className="btn btn-primary" onClick={onClose}>
          {i18n.t("admin.close")}
        </button>
      </div>
    </div>
  );
}

function setupUrl(token: string): string {
  return `${location.origin}/setup#${token}`;
}

export function LinkDialog({
  i18n,
  name,
  token,
  onClose,
}: {
  readonly i18n: I18n;
  readonly name: string;
  readonly token: string;
  readonly onClose: () => void;
}) {
  return (
    <Dialog title={i18n.t("admin.link.title", { name })} closeLabel={i18n.t("admin.close")} onClose={onClose}>
      <LinkBody i18n={i18n} url={setupUrl(token)} onClose={onClose} />
    </Dialog>
  );
}

export function PersonDialog({
  i18n,
  api,
  onDone,
  onClose,
}: {
  readonly i18n: I18n;
  readonly api: AdminApi;
  readonly onDone: () => void;
  readonly onClose: () => void;
}) {
  const [username, setUsername] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [locale, setLocale] = useState<string>(i18n.locale);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [made, setMade] = useState<{ readonly name: string; readonly url: string } | null>(null);
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    setBusy(true);
    setProblem(null);
    api
      .createPerson({
        username: username.trim(),
        ...(displayName.trim() === "" ? {} : { displayName: displayName.trim() }),
        locale,
      })
      .then(
        (created) => {
          setMade({ name: created.person.displayName, url: setupUrl(created.link) });
          onDone();
        },
        (error: unknown) => {
          setBusy(false);
          setProblem(problemText(i18n, error));
        },
      );
  };
  return (
    <Dialog
      title={made === null ? i18n.t("admin.people.add") : i18n.t("admin.people.added", { name: made.name })}
      closeLabel={i18n.t("admin.close")}
      onClose={onClose}
    >
      {made !== null ? (
        <LinkBody i18n={i18n} url={made.url} onClose={onClose} />
      ) : (
        <form className="adm-dialog" onSubmit={submit}>
          <Field
            label={i18n.t("admin.people.username")}
            value={username}
            onChange={(next) => {
              setUsername(next.toLowerCase());
              setProblem(null);
            }}
            hint={i18n.t("admin.people.usernameHint")}
            bad={username.trim() !== "" && !USERNAME.test(username.trim())}
            maxLength={32}
            mono
          />
          <Field
            label={i18n.t("admin.people.displayName")}
            value={displayName}
            onChange={setDisplayName}
            maxLength={80}
          />
          <div className="field">
            <span id="adm-locale">{i18n.t("admin.people.locale")}</span>
            <SelectBox
              labelledBy="adm-locale"
              value={locale}
              onChange={setLocale}
              options={[
                { value: "tr", label: "Türkçe" },
                { value: "en", label: "English" },
              ]}
            />
          </div>
          <ProblemNote problem={problem} trying={busy} />
          <div className="dialog-acts">
            <button type="button" className="btn btn-ghost" onClick={onClose}>
              {i18n.t("admin.cancel")}
            </button>
            <button type="submit" className="btn btn-primary" disabled={busy || username.trim() === ""}>
              <WaitIcon busy={busy} icon={UserPlus} />
              {i18n.t("admin.people.submit")}
            </button>
          </div>
        </form>
      )}
    </Dialog>
  );
}

export function NotesDialog({
  i18n,
  machine,
  notes,
  busy,
  onAction,
  onRefresh,
  onClose,
}: {
  readonly i18n: I18n;
  readonly machine: MachineInfo;
  readonly notes: readonly Note[];
  readonly busy: boolean;
  readonly onAction: (action: NoteAction) => void;
  readonly onRefresh: () => void;
  readonly onClose: () => void;
}) {
  return (
    <Dialog
      title={i18n.t("admin.notes.title", { name: machine.name })}
      closeLabel={i18n.t("admin.close")}
      onClose={onClose}
    >
      <div className="adm-dialog">
        {notes.length === 0 ? <p className="muted">{i18n.t("admin.note.none")}</p> : null}
        <ul className="adm-notes">
          {notes.map((note) => (
            <li key={note.key}>
              <p className="adm-notes-head">
                <NoteIcon tone={note.tone} />
                <strong>{note.text}</strong>
              </p>
              {note.detail === null ? null : <p className="muted">{note.detail}</p>}
              {note.command === null ? null : <CopyBox i18n={i18n} text={note.command} />}
              {note.action === null || note.action.kind === "refresh" ? null : (
                <button
                  type="button"
                  className="btn btn-outline btn-xs"
                  onClick={() => {
                    if (note.action !== null) {
                      onAction(note.action);
                    }
                  }}
                >
                  {actionText(i18n, note)}
                </button>
              )}
            </li>
          ))}
        </ul>
        {machine.upkeep === null ? null : (
          <p className="muted adm-small">
            {i18n.t("admin.upkeep.checked", { time: when(i18n, machine.upkeep.checkedAt) })}
          </p>
        )}
        <div className="dialog-acts">
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            {i18n.t("admin.close")}
          </button>
          <button type="button" className="btn btn-primary" disabled={busy} onClick={onRefresh}>
            <RefreshCw className={busy ? "icon-sm spin" : "icon-sm"} />
            {i18n.t("admin.notes.again")}
          </button>
        </div>
      </div>
    </Dialog>
  );
}
