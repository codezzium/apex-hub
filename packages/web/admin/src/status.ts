import { type ErrorDetail, type HostTask, INCUS_MANAGER } from "@apex-hub/protocol";
import { type I18n, problemLine, reasonText } from "@apex-hub/web-kit";
import type { GrantInfo, MachineInfo, OverviewInfo, PoolSettings, SpaceInfo, UpdatesInfo } from "./api";
import { jobLine, jobProblem, versionStep } from "./host-dialog";
import { counted } from "./parts";

export type NoteTone = "bad" | "busy" | "warn" | "ok";

export type NoteAction =
  | { readonly kind: "job"; readonly task: HostTask }
  | { readonly kind: "update" }
  | { readonly kind: "refresh" };

export interface Note {
  readonly key: string;
  readonly tone: NoteTone;
  readonly text: string;
  readonly detail: string | null;
  readonly command: string | null;
  readonly action: NoteAction | null;
}

export interface Placed {
  readonly machine: MachineInfo;
  readonly entry: SpaceInfo;
}

const RANK: Readonly<Record<NoteTone, number>> = { bad: 0, busy: 1, ok: 2, warn: 3 };

export function byName(i18n: I18n): (a: string, b: string) => number {
  const collator = new Intl.Collator(i18n.locale, { numeric: true, sensitivity: "base" });
  return collator.compare;
}

export function fold(text: string): string {
  return text.toLowerCase().replaceAll("i\u0307", "i").replaceAll("ı", "i");
}

export function placedMachines(overview: OverviewInfo): Placed[] {
  return overview.spaces.flatMap((entry) => entry.machines.map((machine) => ({ machine, entry })));
}

export function runsSpace(entry: SpaceInfo, meId: string): boolean {
  return entry.members.some(
    (member) => member.userId === meId && member.status === "active" && member.role !== "member",
  );
}

export function hostedBy(machine: MachineInfo, all: readonly Placed[]): Placed[] {
  const ids = new Set(machine.containers.map((container) => container.id));
  return all.filter((placed) => ids.has(placed.machine.id));
}

export function hostOf(machine: MachineInfo, all: readonly Placed[]): Placed | null {
  return (
    all.find((placed) => placed.machine.containers.some((container) => container.id === machine.id)) ?? null
  );
}

const plain = { detail: null, command: null, action: null } as const;

export function awayReason({ grants }: MachineInfo): ErrorDetail | null {
  const problems = grants.map((grant) => grant.problem);
  const away = problems.filter((problem) => problem !== undefined && !problem.problem.startsWith("claude_"));
  return grants.length > 0 && away.length === grants.length ? (away[0] ?? null) : null;
}

function ownNotes(i18n: I18n, machine: MachineInfo, runs: boolean): Note[] {
  const notes: Note[] = [];
  if (machine.state === "creating") {
    notes.push({ ...plain, key: "creating", tone: "busy", text: i18n.t("admin.note.creating") });
  }
  if (machine.state === "failed") {
    notes.push({
      ...plain,
      key: "failed",
      tone: "bad",
      text: i18n.t("admin.note.failed"),
      detail:
        machine.stateReason === undefined
          ? i18n.t("admin.host.unknown")
          : problemLine(reasonText(i18n, machine.stateReason)),
    });
  }
  const { job, pool, upkeep } = machine;
  const away = machine.state === "ready" ? awayReason(machine) : null;
  if (away !== null) {
    const { why, next = null } = reasonText(i18n, away, "machine_offline");
    notes.push({ ...plain, key: "away", tone: "bad", text: why, detail: next });
  }
  const settled =
    job?.state === "failed" &&
    job.task === "update" &&
    upkeep !== null &&
    upkeep.checkedAt > job.at &&
    upkeep.incus?.newer === false;
  if (job !== null && !settled && !(job.task === "prepare" && pool !== null)) {
    notes.push({
      ...plain,
      key: "job",
      tone: job.state === "running" ? "busy" : job.state === "failed" ? "bad" : "ok",
      text: job.state === "failed" ? i18n.t(`admin.note.stopped.${job.task}`) : jobLine(i18n, job),
      detail: job.state === "failed" ? jobProblem(i18n, job) : null,
      action: { kind: "job", task: job.task },
    });
  }
  const elsewhere = pool?.blockersElsewhere ?? 0;
  if (pool !== null && !pool.active) {
    notes.push({
      ...plain,
      key: "pool",
      tone: "bad",
      text: i18n.t("admin.note.pool"),
      detail:
        pool.blockers.length + elsewhere === 0
          ? i18n.t("admin.pool.off", { name: pool.holder })
          : i18n.t("admin.pool.blocked", {
              manager: pool.manager,
              names: [
                ...pool.blockers,
                ...(elsewhere === 0 ? [] : [counted(i18n, "admin.pool.elsewhere", elsewhere)]),
              ].join(", "),
            }),
    });
  }
  const incus = upkeep?.incus ?? null;
  if (upkeep !== null && upkeep.reboot !== null) {
    const { installed, running } = upkeep.reboot;
    notes.push({
      ...plain,
      key: "reboot",
      tone: "warn",
      text: i18n.t("admin.note.reboot"),
      detail:
        installed === null
          ? i18n.t("admin.note.rebootPlain")
          : i18n.t("admin.note.rebootHow", { installed, running }),
    });
  }
  if (incus?.newer && incus.newest !== null) {
    const step = versionStep(i18n, incus.installed, incus.newest);
    notes.push({
      key: "newer",
      tone: "warn",
      text: i18n.t("admin.note.newer", step),
      detail: i18n.t(
        !incus.byHub ? "admin.note.newerForeign" : runs ? "admin.note.newerHub" : "admin.note.notYours",
      ),
      command: incus.byHub ? null : "apt-get update && apt-get install --only-upgrade incus",
      action: incus.byHub && runs && job?.state !== "running" ? { kind: "update" } : null,
    });
  }
  if (upkeep !== null && upkeep.autoUpdates === false) {
    notes.push({
      key: "auto",
      tone: "warn",
      text: i18n.t("admin.note.auto"),
      detail: i18n.t("admin.note.autoHow"),
      command: "apt-get install -y unattended-upgrades",
      action: null,
    });
  }
  if (incus?.byHub && !incus.held) {
    notes.push({
      key: "unheld",
      tone: "warn",
      text: i18n.t("admin.note.unheld"),
      detail: i18n.t("admin.note.unheldHow"),
      command: "apt-mark hold incus-base incus-client",
      action: null,
    });
  }
  if (machine.leftovers > 0) {
    notes.push({
      ...plain,
      key: "leftovers",
      tone: "warn",
      text: counted(i18n, "admin.note.leftovers", machine.leftovers),
      detail: i18n.t("admin.note.leftoversHow"),
      action: { kind: "refresh" },
    });
  }
  return notes;
}

export function machineNotes(i18n: I18n, placed: Placed, all: readonly Placed[], meId: string): Note[] {
  const { machine, entry } = placed;
  const hosted = hostedBy(machine, all).map((item) => item.machine);
  const failed = hosted.filter((item) => item.state === "failed").length;
  const creating = hosted.filter((item) => item.state === "creating").length;
  const notes = [
    ...ownNotes(i18n, machine, runsSpace(entry, meId)),
    ...(failed === 0
      ? []
      : [
          {
            ...plain,
            key: "hostedFailed",
            tone: "bad" as const,
            text: counted(i18n, "admin.note.hostedFailed", failed),
          },
        ]),
    ...(creating === 0
      ? []
      : [
          {
            ...plain,
            key: "hostedCreating",
            tone: "busy" as const,
            text: counted(i18n, "admin.note.hostedCreating", creating),
          },
        ]),
  ];
  return notes
    .map((note, index) => ({ note, index }))
    .sort((a, b) => RANK[a.note.tone] - RANK[b.note.tone] || a.index - b.index)
    .map(({ note }) => note);
}

export function openNotes(notes: readonly Note[]): Note[] {
  return notes.filter((note) => note.tone !== "ok");
}

export function poolText(i18n: I18n, pool: PoolSettings): string {
  const who =
    pool.openTo === "everyone"
      ? i18n.t("admin.pool.forEveryone")
      : pool.teams.length === 0
        ? i18n.t("admin.pool.forAdmins")
        : i18n.t("admin.pool.forTeams", { names: pool.teams.map((team) => team.name).join(", ") });
  const limits = [
    i18n.t("admin.pool.limitDisk", { n: pool.maxDiskGb }),
    ...(pool.maxCpus === null ? [] : [counted(i18n, "admin.use.cores", pool.maxCpus)]),
    ...(pool.maxMemGb === null ? [] : [i18n.t("admin.pool.limitMem", { n: pool.maxMemGb })]),
  ];
  return [
    who,
    i18n.t("admin.pool.each", { n: pool.perPerson }),
    i18n.t("admin.pool.upTo", { limits: limits.join(", ") }),
  ].join(" · ");
}

export type UpdateTarget = UpdatesInfo["targets"][number];

export function updateText(i18n: I18n, target: UpdateTarget): string {
  return i18n.t(`admin.updates.state.${target.state}`, { from: target.from ?? "?", to: target.to });
}

export function liveTargets(updates: UpdatesInfo | null, all: readonly Placed[]): UpdateTarget[] {
  return (updates?.targets ?? []).filter((target) =>
    all.some(
      ({ machine }) =>
        machine.id === target.machineId && machine.grants.some((grant) => grant.osUser === target.osUser),
    ),
  );
}

export function strayed(target: UpdateTarget): boolean {
  return target.state === "failed" || target.state === "behind";
}

function outdated(target: UpdateTarget, grant: GrantInfo): boolean {
  return (
    target.state === "current" ||
    target.state === "updated" ||
    (grant.claudeVersion !== null && target.from !== null && grant.claudeVersion !== target.from) ||
    (target.state === "unreachable" && (grant.checkedAt ?? 0) > target.at)
  );
}

export function claudeText(
  i18n: I18n,
  machine: MachineInfo,
  grant: GrantInfo,
  updates: UpdatesInfo | null,
): { readonly text: string; readonly tone: "bad" | "warn" | null } {
  if (grant.osUser === INCUS_MANAGER) {
    return {
      text: i18n.t(
        machine.pool !== null && machine.pool.holder === grant.username
          ? "admin.access.holder"
          : "admin.access.manager",
      ),
      tone: null,
    };
  }
  const away = grant.problem !== undefined && !grant.problem.problem.startsWith("claude_");
  const version =
    grant.claudeVersion === null ? null : i18n.t("admin.access.claude", { version: grant.claudeVersion });
  const target = updates?.targets.find(
    (entry) => entry.machineId === machine.id && entry.osUser === grant.osUser,
  );
  if (target !== undefined && !outdated(target, grant)) {
    const state = updateText(i18n, target);
    return {
      text: target.state === "unreachable" && version !== null ? `${version} · ${state}` : state,
      tone: target.state === "failed" ? "bad" : target.state === "updating" ? null : "warn",
    };
  }
  if (away) {
    const state = i18n.t("admin.access.away");
    return { text: version === null ? state : `${version} · ${state}`, tone: "warn" };
  }
  if (version !== null) {
    return { text: version, tone: null };
  }
  return grant.checkedAt === null
    ? { text: i18n.t("admin.access.unchecked"), tone: null }
    : { text: i18n.t("admin.access.noClaude"), tone: "warn" };
}
