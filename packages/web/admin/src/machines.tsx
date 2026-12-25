import { INCUS_MANAGER } from "@apex-hub/protocol";
import { type I18n, Menu, Progress, Switch, Tip } from "@apex-hub/web-kit";
import { Box, Ellipsis, RefreshCw, Search, Server, SlidersHorizontal, Trash2, Wrench } from "lucide-react";
import type { ReactNode } from "react";
import type { FactsInfo, GrantInfo, MachineInfo } from "./api";
import type { AdminContext } from "./context";
import { actionText, counted, Gone, gb, NoteIcon, RowLink, Section, SettingRow, when } from "./parts";
import { adminHref } from "./route";
import {
  byName,
  claudeText,
  fold,
  hostedBy,
  hostOf,
  machineNotes,
  openNotes,
  type Placed,
  poolText,
  runsSpace,
} from "./status";

const SEARCH_FROM = 8;
const TIGHT = 0.1;

function MachineIcon({ machine }: { readonly machine: MachineInfo }) {
  return machine.kind === "container" ? <Box className="icon-sm" /> : <Server className="icon-sm" />;
}

export function MachineRow({
  ctx,
  placed,
  sub,
}: {
  readonly ctx: AdminContext;
  readonly placed: Placed;
  readonly sub: string;
}) {
  const { i18n } = ctx;
  const { machine } = placed;
  const every = openNotes(machineNotes(i18n, placed, ctx.all, ctx.meId));
  const lasting = every.filter((note) => note.key !== "hostedCreating");
  const notes = lasting.length === 0 ? every : lasting;
  const [first] = notes;
  return (
    <RowLink
      href={adminHref({ page: "machine", id: machine.id })}
      icon={<MachineIcon machine={machine} />}
      name={machine.name}
      badge={machine.isHubHost ? i18n.t("admin.machines.hubBadge") : undefined}
      sub={sub}
      note={first}
      more={notes.length - 1}
    />
  );
}

export function whereText(ctx: AdminContext, placed: Placed, withSpace = true): string {
  const { i18n } = ctx;
  const { machine, entry } = placed;
  const host = machine.kind === "container" ? hostOf(machine, ctx.all) : null;
  return [
    ...(withSpace ? [entry.space.name] : []),
    ...(host !== null
      ? [i18n.t("admin.machines.on", { host: host.machine.name })]
      : machine.kind === "container"
        ? [i18n.t("admin.machines.container")]
        : []),
    ...(machine.containers.length === 0
      ? []
      : [counted(i18n, "admin.machines.count", machine.containers.length)]),
  ].join(" · ");
}

export function MachinesPage({
  ctx,
  query,
  onQuery,
}: {
  readonly ctx: AdminContext;
  readonly query: string;
  readonly onQuery: (value: string) => void;
}) {
  const { i18n, all } = ctx;
  const order = byName(i18n);
  const sorted = [...all].sort(
    (a, b) => order(a.machine.name, b.machine.name) || order(a.entry.space.name, b.entry.space.name),
  );
  const top = sorted.filter(
    (placed) => placed.machine.kind === "host" || hostOf(placed.machine, all) === null,
  );
  const wanted = fold(query.trim());
  const shown =
    wanted === ""
      ? top
      : sorted.filter(({ machine, entry }) =>
          [
            machine.name,
            machine.hostName ?? "",
            entry.space.name,
            ...machine.grants.flatMap((grant) => [grant.username, grant.displayName]),
          ].some((text) => fold(text).includes(wanted)),
        );
  const urgent = top.filter((placed) =>
    machineNotes(i18n, placed, all, ctx.meId).some((note) => note.tone === "bad"),
  ).length;
  const quiet = top.every((placed) => openNotes(machineNotes(i18n, placed, all, ctx.meId)).length === 0);
  return (
    <>
      <p className="adm-headline" role="status" data-tone={urgent > 0 ? "bad" : undefined}>
        {urgent > 0
          ? counted(i18n, "admin.headline.urgent", urgent)
          : i18n.t(quiet ? "admin.headline.none" : "admin.headline.calm")}
      </p>
      {top.length > SEARCH_FROM || query !== "" ? (
        <label className="adm-search">
          <Search className="icon-sm" />
          <input
            className="input"
            type="search"
            value={query}
            placeholder={i18n.t("admin.machines.search")}
            aria-label={i18n.t("admin.machines.search")}
            onChange={(event) => onQuery(event.target.value)}
          />
        </label>
      ) : null}
      {shown.length === 0 ? (
        <p className="adm-empty">
          {i18n.t(all.length === 0 ? "admin.machines.empty" : "admin.machines.noMatch")}
        </p>
      ) : (
        <ul className="adm-box">
          {shown.map((placed) => (
            <MachineRow key={placed.machine.id} ctx={ctx} placed={placed} sub={whereText(ctx, placed)} />
          ))}
        </ul>
      )}
    </>
  );
}

function Usage({
  i18n,
  label,
  free,
  total,
}: {
  readonly i18n: I18n;
  readonly label: string;
  readonly free: number | null;
  readonly total: number | null;
}) {
  if (free === null || total === null || total <= 0) {
    return null;
  }
  return (
    <li className="adm-use">
      <span>{label}</span>
      <Progress
        value={total - free}
        max={total}
        label={label}
        tone={free / total < TIGHT ? "warning" : "primary"}
      />
      <span className="adm-use-free">{i18n.t("admin.use.free", { free: gb(i18n, free) })}</span>
      <span className="muted">{i18n.t("admin.use.of", { total: gb(i18n, total) })}</span>
    </li>
  );
}

function Unmeasured({ i18n, label }: { readonly i18n: I18n; readonly label: string }) {
  return (
    <li className="adm-use">
      <span>{label}</span>
      <Progress value={0} max={1} label={label} tone="primary" />
      <span className="muted">{i18n.t("admin.use.never")}</span>
      <span />
    </li>
  );
}

function Resources({ i18n, facts }: { readonly i18n: I18n; readonly facts: FactsInfo }) {
  return (
    <ul className="adm-box adm-uses">
      <Usage i18n={i18n} label={i18n.t("admin.use.memory")} free={facts.memFree} total={facts.memTotal} />
      <Usage i18n={i18n} label={i18n.t("admin.use.disk")} free={facts.diskFree} total={facts.diskTotal} />
      <Usage i18n={i18n} label={i18n.t("admin.use.pool")} free={facts.poolFree} total={facts.poolTotal} />
    </ul>
  );
}

function StatusLine({ ctx, placed }: { readonly ctx: AdminContext; readonly placed: Placed }) {
  const { i18n } = ctx;
  const { machine } = placed;
  const notes = machineNotes(i18n, placed, ctx.all, ctx.meId);
  const [first] = notes;
  const tell = (): void => ctx.open({ kind: "notes", id: machine.id });
  const action = first?.action ?? null;
  return (
    <div className="adm-status" data-tone={first?.tone ?? "none"} role="status">
      <NoteIcon tone={first?.tone ?? "ok"} />
      <span className="adm-status-text">{first?.text ?? i18n.t("admin.note.none")}</span>
      {notes.length > 1 ? (
        <button type="button" className="btn btn-ghost btn-xs" onClick={tell}>
          {i18n.t("admin.note.more", { n: notes.length - 1 })}
        </button>
      ) : null}
      {first === undefined || (action === null && first.detail === null && first.command === null) ? null : (
        <button
          type="button"
          className="btn btn-outline btn-xs"
          disabled={action?.kind === "refresh" && ctx.refreshing.has(machine.id)}
          onClick={action === null ? tell : () => ctx.act(machine.id, action)}
        >
          {actionText(i18n, first)}
        </button>
      )}
    </div>
  );
}

function Containers({ ctx, placed }: { readonly ctx: AdminContext; readonly placed: Placed }) {
  const { i18n, all, meId } = ctx;
  const { machine, entry } = placed;
  const { pool } = machine;
  const runs = runsSpace(entry, meId);
  const mine = machine.grants.some(
    (grant) => grant.userId === meId && grant.osUser === INCUS_MANAGER && grant.incus !== null,
  );
  const order = byName(i18n);
  const hosted = hostedBy(machine, all).sort((a, b) => order(a.machine.name, b.machine.name));
  const busy = machine.job?.state === "running";
  const halfway = machine.job?.task === "prepare" && machine.job.state !== "done";
  let aside: ReactNode = null;
  if (runs && (pool !== null || mine)) {
    aside = (
      <button
        type="button"
        className={pool === null ? "btn btn-outline btn-xs" : "btn btn-ghost btn-xs"}
        disabled={busy}
        onClick={() => ctx.open({ kind: "pool", id: machine.id })}
      >
        <SlidersHorizontal className="icon-xs" />
        {i18n.t(pool === null ? "admin.pool.make" : "admin.pool.edit")}
      </button>
    );
  } else if (runs) {
    aside = (
      <button
        type="button"
        className="btn btn-outline btn-xs"
        disabled={busy}
        onClick={() => ctx.open({ kind: "host", id: machine.id, task: "prepare", follow: false })}
      >
        <Wrench className="icon-xs" />
        {i18n.t("admin.host.prepare.open")}
      </button>
    );
  }
  return (
    <Section title={i18n.t("admin.containers.title")} aside={aside}>
      <p className="adm-lead">
        {pool !== null ? (
          <>
            {poolText(i18n, pool)}
            {pool.active ? null : <span className="badge badge-warning">{i18n.t("admin.pool.paused")}</span>}
          </>
        ) : runs ? (
          i18n.t(
            halfway ? "admin.containers.halfway" : mine ? "admin.containers.ready" : "admin.containers.none",
          )
        ) : (
          i18n.t("admin.containers.notYours")
        )}
      </p>
      {hosted.length === 0 ? null : (
        <ul className="adm-box">
          {hosted.map((item) => (
            <MachineRow key={item.machine.id} ctx={ctx} placed={item} sub={item.entry.space.name} />
          ))}
        </ul>
      )}
    </Section>
  );
}

export function askRemoval(
  ctx: AdminContext,
  scope: { readonly machineId: string } | { readonly grantId: string },
  name: string,
  machine: string,
  run: (typed: string | undefined) => Promise<readonly string[]>,
  keyStays: boolean,
  after?: string,
): void {
  const key = "grantId" in scope ? scope.grantId : scope.machineId;
  const { i18n } = ctx;
  ctx.api.preview(scope).then(
    (preview) => {
      const working = preview.busy + preview.looping;
      ctx.open({
        kind: "confirm",
        ask: {
          key,
          done: i18n.t("admin.remove.done", { name }),
          title: i18n.t("admin.remove.title", { name }),
          body:
            working > 0
              ? i18n.t("admin.remove.busy", { busy: preview.busy, looping: preview.looping, name: machine })
              : i18n.t("admin.remove.body"),
          expected: working > 0 ? machine : null,
          run,
          keyStays,
          ...(after === undefined ? {} : { after }),
        },
      });
    },
    (error: unknown) => ctx.fail(i18n.t("admin.did.remove", { name }), error),
  );
}

function AccessRow({
  ctx,
  machine,
  grant,
}: {
  readonly ctx: AdminContext;
  readonly machine: MachineInfo;
  readonly grant: GrantInfo;
}) {
  const { i18n } = ctx;
  const claude = claudeText(i18n, machine, grant, ctx.updates);
  const carries =
    grant.osUser === INCUS_MANAGER &&
    machine.containers.length > 0 &&
    machine.grants.filter((other) => other.osUser === INCUS_MANAGER).length === 1;
  const full = `${grant.username} → ${grant.osUser}`;
  const going = ctx.removing.has(grant.id);
  return (
    <li className="adm-access">
      <a className="adm-access-who" href={adminHref({ page: "person", id: grant.userId })}>
        {grant.displayName === "" ? grant.username : grant.displayName}
      </a>
      <span className="mono muted adm-access-user">{grant.osUser}</span>
      <span
        className={`adm-access-claude ${going || claude.tone === null ? "muted" : `tone-${claude.tone}`}`}
      >
        {going ? i18n.t("admin.removing") : claude.text}
        {grant.shared ? <span className="badge badge-warning">{i18n.t("admin.grants.shared")}</span> : null}
      </span>
      <Menu
        className="btn btn-ghost btn-icon btn-xs"
        title={i18n.t("admin.access.more", { name: full })}
        align="end"
        sections={[
          {
            key: "all",
            items: [
              {
                key: "remove",
                label: i18n.t(carries ? "admin.access.carries" : "admin.grants.remove"),
                icon: <Trash2 className="icon-sm" />,
                danger: true,
                disabled: carries || going,
                onSelect: () =>
                  askRemoval(
                    ctx,
                    { grantId: grant.id },
                    full,
                    machine.name,
                    (typed) => ctx.api.removeGrant(grant.id, typed),
                    true,
                  ),
              },
            ],
          },
        ]}
      >
        <Ellipsis className="icon-sm" />
      </Menu>
    </li>
  );
}

function Settings({ ctx, placed }: { readonly ctx: AdminContext; readonly placed: Placed }) {
  const { i18n, api } = ctx;
  const { machine, entry } = placed;
  const going = ctx.removing.has(machine.id);
  const held = going
    ? i18n.t("admin.removing")
    : machine.containers.length > 0
      ? counted(i18n, "admin.settings.hasContainers", machine.containers.length)
      : machine.state === "creating"
        ? i18n.t("admin.settings.creating")
        : null;
  const working = machine.job?.state === "running";
  const undoable =
    machine.kind === "host" &&
    machine.pool === null &&
    machine.containers.length === 0 &&
    machine.upkeep?.incus?.byHub === true &&
    runsSpace(entry, ctx.meId);
  const container = machine.kind === "container";
  return (
    <Section title={i18n.t("admin.settings.title")}>
      <ul className="adm-box">
        {container ? null : (
          <SettingRow title={i18n.t("admin.machines.hubHost")} desc={i18n.t("admin.settings.hubHost")}>
            <Switch
              size="sm"
              checked={machine.isHubHost}
              aria-label={i18n.t("admin.machines.hubHost")}
              onChange={(next) =>
                api
                  .markHubHost(machine.id, next)
                  .then(ctx.reload, (error: unknown) => ctx.fail(i18n.t("admin.did.setting"), error))
              }
            />
          </SettingRow>
        )}
        {undoable ? (
          <SettingRow
            title={i18n.t("admin.host.undo.open")}
            desc={i18n.t(working ? "admin.settings.working" : "admin.settings.undo")}
          >
            <button
              type="button"
              className="btn btn-ghost btn-xs"
              disabled={working}
              onClick={() => ctx.open({ kind: "host", id: machine.id, task: "undo", follow: false })}
            >
              {i18n.t("admin.settings.undoOpen")}
            </button>
          </SettingRow>
        ) : null}
        <SettingRow
          title={i18n.t(container ? "admin.settings.removeContainer" : "admin.machines.remove")}
          desc={held ?? i18n.t(container ? "admin.settings.containerGoes" : "admin.settings.machineStays")}
          descId="adm-remove-why"
        >
          <button
            type="button"
            className="btn btn-ghost-destructive btn-xs"
            disabled={held !== null}
            aria-describedby="adm-remove-why"
            onClick={() =>
              askRemoval(
                ctx,
                { machineId: machine.id },
                machine.name,
                machine.name,
                (typed) => api.removeMachine(machine.id, typed),
                !container,
                "",
              )
            }
          >
            {i18n.t("admin.settings.removeOpen")}
          </button>
        </SettingRow>
      </ul>
    </Section>
  );
}

export function MachinePage({ ctx, id }: { readonly ctx: AdminContext; readonly id: string }) {
  const { i18n } = ctx;
  const placed = ctx.all.find((item) => item.machine.id === id);
  if (placed === undefined) {
    return (
      <Gone
        i18n={i18n}
        text="admin.gone.machine"
        href={adminHref({ page: "machines" })}
        back="admin.gone.toMachines"
      />
    );
  }
  const { machine, entry } = placed;
  const host = machine.kind === "container" ? hostOf(machine, ctx.all) : null;
  const owner = entry.members.find((member) => member.role === "owner");
  const spaceHref =
    entry.space.kind === "team"
      ? adminHref({ page: "team", id: entry.space.id })
      : owner === undefined
        ? null
        : adminHref({ page: "person", id: owner.userId });
  const order = byName(i18n);
  const grants = [...machine.grants].sort(
    (a, b) => order(a.displayName || a.username, b.displayName || b.username) || order(a.osUser, b.osUser),
  );
  const busy = ctx.refreshing.has(machine.id);
  return (
    <>
      <p className="adm-about">
        {spaceHref === null ? <span>{entry.space.name}</span> : <a href={spaceHref}>{entry.space.name}</a>}
        {host !== null ? (
          <a href={adminHref({ page: "machine", id: host.machine.id })}>
            {i18n.t("admin.machines.on", { host: host.machine.name })}
          </a>
        ) : null}
        {machine.hostName === null ? null : <span>{machine.hostName}</span>}
        {machine.facts?.cpus == null ? null : (
          <span>{counted(i18n, "admin.use.cores", machine.facts.cpus)}</span>
        )}
        {machine.isHubHost ? (
          <span className="badge badge-muted">{i18n.t("admin.machines.hubBadge")}</span>
        ) : null}
      </p>
      <StatusLine ctx={ctx} placed={placed} />
      <Section
        title={i18n.t("admin.use.title")}
        aside={
          <span className="adm-measured">
            {machine.facts === null
              ? null
              : i18n.t("admin.facts.checked", { time: when(i18n, machine.facts.checkedAt) })}
            <Tip label={i18n.t("admin.machines.refresh")}>
              <button
                type="button"
                className="btn btn-ghost btn-icon btn-xs"
                aria-label={i18n.t("admin.machines.refresh")}
                aria-busy={busy}
                disabled={busy || machine.state !== "ready"}
                onClick={() => ctx.refresh(machine.id)}
              >
                <RefreshCw className={busy ? "icon-sm spin" : "icon-sm"} />
              </button>
            </Tip>
          </span>
        }
      >
        {machine.facts === null ? (
          <ul className="adm-box adm-uses">
            <Unmeasured i18n={i18n} label={i18n.t("admin.use.memory")} />
            <Unmeasured i18n={i18n} label={i18n.t("admin.use.disk")} />
          </ul>
        ) : (
          <Resources i18n={i18n} facts={machine.facts} />
        )}
      </Section>
      {machine.kind === "container" ? null : <Containers ctx={ctx} placed={placed} />}
      <Section title={i18n.t("admin.access.title")}>
        {grants.length === 0 ? (
          <p className="adm-empty">{i18n.t("admin.grants.none")}</p>
        ) : (
          <ul className="adm-box">
            {grants.map((grant) => (
              <AccessRow key={grant.id} ctx={ctx} machine={machine} grant={grant} />
            ))}
          </ul>
        )}
      </Section>
      <Settings ctx={ctx} placed={placed} />
    </>
  );
}
