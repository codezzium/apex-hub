import { Avatar, Switch } from "@apex-hub/web-kit";
import { Box, Users } from "lucide-react";
import type { SpaceInfo } from "./api";
import type { AdminContext } from "./context";
import { MachineRow, whereText } from "./machines";
import { counted, Gone, RowLink, Section, SettingRow } from "./parts";
import { adminHref } from "./route";
import { byName, hostOf, type Placed } from "./status";

function teamsOf(ctx: AdminContext): SpaceInfo[] {
  const order = byName(ctx.i18n);
  return ctx.overview.spaces
    .filter((entry) => entry.space.kind === "team")
    .sort((a, b) => order(a.space.name, b.space.name));
}

function TeamRow({ entry, sub }: { readonly entry: SpaceInfo; readonly sub: string }) {
  return (
    <RowLink
      href={adminHref({ page: "team", id: entry.space.id })}
      icon={<Users className="icon-sm" />}
      name={entry.space.name}
      sub={sub}
    />
  );
}

export function PeoplePage({ ctx }: { readonly ctx: AdminContext }) {
  const { i18n, overview, meId } = ctx;
  const order = byName(i18n);
  const people = [...overview.people].sort((a, b) => order(a.displayName, b.displayName));
  const teams = teamsOf(ctx);
  return (
    <>
      {people.length === 0 ? (
        <p className="adm-empty">{i18n.t("admin.people.empty")}</p>
      ) : (
        <ul className="adm-box">
          {people.map((person) => (
            <RowLink
              key={person.id}
              href={adminHref({ page: "person", id: person.id })}
              icon={<Avatar name={person.displayName} size="sm" />}
              name={person.displayName}
              badge={person.admin ? i18n.t("admin.people.isAdmin") : undefined}
              sub={
                person.id === meId
                  ? i18n.t("admin.people.youAt", { username: person.username })
                  : `@${person.username}`
              }
              note={person.hasPassword ? undefined : { text: i18n.t("admin.people.waiting"), tone: null }}
            />
          ))}
        </ul>
      )}
      {teams.length === 0 ? null : (
        <Section title={i18n.t("admin.teams.title")}>
          <ul className="adm-box">
            {teams.map((entry) => (
              <TeamRow key={entry.space.id} entry={entry} sub={sizeText(ctx, entry)} />
            ))}
          </ul>
        </Section>
      )}
    </>
  );
}

function sizeText(ctx: AdminContext, entry: SpaceInfo): string {
  const people = entry.members.filter((member) => member.status === "active").length;
  return [
    counted(ctx.i18n, "admin.teams.people", people),
    counted(ctx.i18n, "admin.teams.machines", entry.machines.length),
  ].join(" · ");
}

function accessText(ctx: AdminContext, placed: Placed): string {
  const { machine } = placed;
  const host = machine.kind === "container" ? hostOf(machine, ctx.all) : null;
  const names = [...new Set(machine.grants.map((grant) => grant.displayName || grant.username))].sort(
    byName(ctx.i18n),
  );
  return [
    names.length === 0 ? ctx.i18n.t("admin.grants.none") : names.join(", "),
    ...(host === null ? [] : [ctx.i18n.t("admin.machines.on", { host: host.machine.name })]),
  ].join(" · ");
}

function sortedMachines(ctx: AdminContext, list: readonly Placed[]): Placed[] {
  const order = byName(ctx.i18n);
  return [...list].sort((a, b) => order(a.machine.name, b.machine.name));
}

export function PersonPage({ ctx, id }: { readonly ctx: AdminContext; readonly id: string }) {
  const { i18n, api, overview, all, meId } = ctx;
  const person = overview.people.find((entry) => entry.id === id);
  if (person === undefined) {
    return (
      <Gone
        i18n={i18n}
        text="admin.gone.person"
        href={adminHref({ page: "people" })}
        back="admin.gone.toPeople"
      />
    );
  }
  const own = overview.spaces.find(
    (entry) => entry.space.kind === "personal" && entry.members.some((member) => member.userId === person.id),
  );
  const machines = sortedMachines(
    ctx,
    all.filter(
      (placed) =>
        placed.entry.space.id === own?.space.id ||
        placed.machine.grants.some((grant) => grant.userId === person.id),
    ),
  );
  const teams = teamsOf(ctx).filter((entry) => entry.members.some((member) => member.userId === person.id));
  const pools = all.some((placed) => placed.machine.pool?.active === true);
  const lost = teams.filter(
    (entry) =>
      entry.members.some((member) => member.userId === person.id && member.status === "active") &&
      entry.members.every((member) => member.userId === person.id || member.status !== "active"),
  );
  const goes = sortedMachines(
    ctx,
    all.filter((placed) => placed.entry === own || lost.includes(placed.entry)),
  );
  const going = ctx.removing.has(person.id);
  const remove = (): void =>
    ctx.open({
      kind: "confirm",
      ask: {
        key: person.id,
        done: i18n.t("admin.delete.done", { name: person.displayName }),
        title: i18n.t("admin.delete.title", { name: person.displayName }),
        body: [
          ...(lost.length === 0
            ? []
            : [i18n.t("admin.delete.teams", { names: lost.map((entry) => entry.space.name).join(", ") })]),
          ...(goes.length === 0
            ? []
            : [
                i18n.t("admin.delete.machines", {
                  names: goes.map((placed) => placed.machine.name).join(", "),
                }),
              ]),
          i18n.t("admin.delete.body", { name: person.username }),
        ].join(" "),
        expected: person.username,
        run: (typed) => api.deletePerson(person.id, typed ?? ""),
        keyStays: false,
        after: "/people",
      },
    });
  return (
    <>
      <p className="adm-about">
        <span>@{person.username}</span>
        {person.admin ? <span className="badge badge-muted">{i18n.t("admin.people.isAdmin")}</span> : null}
        {person.hasPassword ? null : <span>{i18n.t("admin.people.waiting")}</span>}
      </p>
      <Section
        title={i18n.t("admin.person.machines")}
        aside={
          pools ? (
            <button
              type="button"
              className="btn btn-outline btn-xs"
              onClick={() => ctx.open({ kind: "make", hostId: null, forWhom: person.id })}
            >
              <Box className="icon-xs" />
              {i18n.t("admin.make.open")}
            </button>
          ) : null
        }
      >
        {machines.length === 0 ? (
          <p className="adm-empty">{i18n.t("admin.person.noMachines")}</p>
        ) : (
          <ul className="adm-box">
            {machines.map((placed) => (
              <MachineRow
                key={placed.machine.id}
                ctx={ctx}
                placed={placed}
                sub={[
                  ...new Set(
                    placed.machine.grants
                      .filter((grant) => grant.userId === person.id)
                      .map((grant) => grant.osUser),
                  ),
                  whereText(ctx, placed, placed.entry !== own),
                ]
                  .filter(Boolean)
                  .join(" · ")}
              />
            ))}
          </ul>
        )}
      </Section>
      {teams.length === 0 ? null : (
        <Section title={i18n.t("admin.person.teams")}>
          <ul className="adm-box">
            {teams.map((entry) => {
              const member = entry.members.find((item) => item.userId === person.id);
              return (
                <TeamRow
                  key={entry.space.id}
                  entry={entry}
                  sub={i18n.t(
                    member?.status === "invited"
                      ? "admin.role.invited"
                      : `admin.role.${member?.role ?? "member"}`,
                  )}
                />
              );
            })}
          </ul>
        </Section>
      )}
      <Section title={i18n.t("admin.settings.title")}>
        {person.id === meId ? (
          <p className="adm-empty">{i18n.t("admin.person.self")}</p>
        ) : (
          <ul className="adm-box">
            <SettingRow title={i18n.t("admin.people.adminSwitch")} desc={i18n.t("admin.person.adminDesc")}>
              <Switch
                size="sm"
                checked={person.admin}
                aria-label={i18n.t("admin.people.adminSwitch")}
                onChange={(next) =>
                  api
                    .setAdmin(person.id, next)
                    .then(ctx.reload, (error: unknown) => ctx.fail(i18n.t("admin.did.admin"), error))
                }
              />
            </SettingRow>
            <SettingRow
              title={i18n.t("admin.people.link")}
              desc={i18n.t(person.hasPassword ? "admin.person.linkResets" : "admin.person.linkFirst")}
            >
              <button
                type="button"
                className="btn btn-outline btn-xs"
                onClick={() =>
                  api.resetLink(person.id).then(
                    (token) => {
                      ctx.open({ kind: "link", name: person.displayName, token });
                      ctx.reload();
                    },
                    (error: unknown) => ctx.fail(i18n.t("admin.did.link"), error),
                  )
                }
              >
                {i18n.t("admin.person.linkMake")}
              </button>
            </SettingRow>
            <SettingRow
              title={i18n.t("admin.person.delete")}
              desc={i18n.t(going ? "admin.removing" : "admin.person.deleteDesc")}
            >
              <button
                type="button"
                className="btn btn-ghost-destructive btn-xs"
                disabled={going}
                onClick={remove}
              >
                {i18n.t("admin.settings.deleteOpen")}
              </button>
            </SettingRow>
          </ul>
        )}
      </Section>
    </>
  );
}

export function TeamPage({ ctx, id }: { readonly ctx: AdminContext; readonly id: string }) {
  const { i18n, api, overview, all } = ctx;
  const entry = overview.spaces.find((item) => item.space.kind === "team" && item.space.id === id);
  if (entry === undefined) {
    return (
      <Gone
        i18n={i18n}
        text="admin.gone.team"
        href={adminHref({ page: "people" })}
        back="admin.gone.toPeople"
      />
    );
  }
  const order = byName(i18n);
  const label = (member: SpaceInfo["members"][number]): string => member.displayName || member.username;
  const going = ctx.removing.has(entry.space.id);
  const members = [...entry.members].sort((a, b) => order(label(a), label(b)));
  const machines = sortedMachines(
    ctx,
    all.filter((placed) => placed.entry === entry),
  );
  return (
    <>
      <p className="adm-about">
        <span>{sizeText(ctx, entry)}</span>
      </p>
      <Section title={i18n.t("admin.team.members")}>
        <ul className="adm-box">
          {members.map((member) => (
            <RowLink
              key={member.userId}
              href={adminHref({ page: "person", id: member.userId })}
              icon={<Avatar name={label(member)} size="sm" />}
              name={label(member)}
              sub={i18n.t(member.status === "invited" ? "admin.role.invited" : `admin.role.${member.role}`)}
            />
          ))}
        </ul>
      </Section>
      <Section title={i18n.t("admin.tab.machines")}>
        {machines.length === 0 ? (
          <p className="adm-empty">{i18n.t("admin.team.noMachines")}</p>
        ) : (
          <ul className="adm-box">
            {machines.map((placed) => (
              <MachineRow key={placed.machine.id} ctx={ctx} placed={placed} sub={accessText(ctx, placed)} />
            ))}
          </ul>
        )}
      </Section>
      <Section title={i18n.t("admin.settings.title")}>
        <ul className="adm-box">
          <SettingRow
            title={i18n.t("admin.spaces.delete")}
            desc={i18n.t(going ? "admin.removing" : "admin.team.deleteDesc")}
          >
            <button
              type="button"
              className="btn btn-ghost-destructive btn-xs"
              disabled={going}
              onClick={() =>
                ctx.open({
                  kind: "confirm",
                  ask: {
                    key: entry.space.id,
                    done: i18n.t("admin.delete.done", { name: entry.space.name }),
                    title: i18n.t("admin.spaces.deleteTitle", { name: entry.space.name }),
                    body: i18n.t("admin.spaces.deleteBody", { name: entry.space.name }),
                    expected: entry.space.name,
                    run: (typed) => api.deleteTeam(entry.space.id, typed ?? ""),
                    keyStays: false,
                    after: "/people",
                  },
                })
              }
            >
              {i18n.t("admin.settings.deleteOpen")}
            </button>
          </SettingRow>
        </ul>
      </Section>
    </>
  );
}
