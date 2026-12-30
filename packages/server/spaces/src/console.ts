import { remoteCommand } from "@apex-hub/machine-scripts";
import { presentedKey, SshError } from "@apex-hub/machine-ssh";
import {
  type ClaudeUpdate,
  CONTAINER_DISK_GB,
  type ContainerInfo,
  type ContainerTargets,
  type ErrorDetail,
  type GrantAdded,
  type HostCheck,
  type HostTask,
  type HostUpkeep,
  HostUpkeepSchema,
  HubError,
  type MachineEdited,
  type MemberInfo,
  POOL_CPUS,
  POOL_MEM_GB,
  POOL_PER_PERSON,
  type PoolChoice,
  type PoolInfo,
  type PoolOpenTo,
  PREPARE_ROOM_GB,
  type ProbeResult,
  type RemovalPreview,
  type RemovalResult,
  type RootWay,
  reasonDetail,
  reasonText,
  refuse,
  type SpaceDetail,
  type SpaceGrant,
  type SpaceMachine,
  type SpaceRole,
  type SpaceSummary,
} from "@apex-hub/protocol";
import type { Accounts } from "@apex-hub/server-accounts";
import {
  type Fleet,
  type Grant,
  type Machine,
  type MachineAddress,
  type MachineFacts,
  MachineNameTaken,
  machineRefusal,
  type Pool,
  PoolLimitReached,
} from "@apex-hub/server-fleet";
import { type Membership, SPACE_NAME, type Space, type Spaces, type Users } from "@apex-hub/server-identity";
import { type ServiceKey, serviceKey } from "@apex-hub/server-kernel";
import type { Projections } from "@apex-hub/server-projections";
import type { Runs } from "@apex-hub/server-runs";
import { hostBlock, type Session, type Sessions } from "@apex-hub/server-sessions";
import type { Terminals } from "@apex-hub/server-terminals";
import {
  CONTAINER_IMAGE,
  CONTAINER_USER,
  hostFailed,
  IMAGE_MAX_AGE_SECONDS,
  IMAGE_RECIPE,
  IMAGE_SCRIPT,
  IMAGE_TIMEOUT_MS,
  INCUS_MANAGER,
  ISOLATION_SCRIPT,
  ISOLATION_TIMEOUT_MS,
  type Isolated,
  imageNames,
  incusNames,
  isOwnContainer,
  noteReason,
  PROVISION_SCRIPT,
  PROVISION_TIMEOUT_MS,
  parseImage,
  parseIsolation,
  parseProvision,
  parseResize,
  parseUsage,
  REMOVE_SCRIPT,
  REMOVE_TIMEOUT_MS,
  RESIZE_SCRIPT,
  resizeRefused,
  USAGE_SCRIPT,
} from "./containers";
import { reasonOf } from "./failures";
import { createHostGate } from "./host-gate";
import { createHostJobs, type HostRequest } from "./host-jobs";
import { POWER_SCRIPT, parsePower } from "./host-scripts";

export type Actor =
  | { readonly kind: "user"; readonly id: string }
  | { readonly kind: "admin"; readonly id: string };

export interface AddMachineArgs {
  readonly name: string;
  readonly hostName: string;
  readonly port?: number;
  readonly proxyJump?: readonly string[];
}

export interface EditMachineArgs {
  readonly name?: string;
  readonly address?: MachineAddress & { readonly user: string };
  readonly trusted?: readonly string[];
}

export interface AddGrantArgs {
  readonly machineId: string;
  readonly userId: string;
  readonly osUser: string;
  readonly confirmHubHost?: string;
  readonly confirmShared?: boolean;
}

export interface CreateContainerArgs {
  readonly poolId: string;
  readonly name: string;
  readonly target: { readonly userId: string } | { readonly spaceId: string };
  readonly diskGb: number;
}

export interface SetPoolArgs {
  readonly machineId: string;
  readonly openTo: PoolOpenTo;
  readonly teamIds: readonly string[];
  readonly perPerson: number;
  readonly maxDiskGb: number;
  readonly maxCpus?: number | null | undefined;
  readonly maxMemGb?: number | null | undefined;
}

export interface HostRunArgs extends HostRequest {
  readonly machineId: string;
  readonly confirm?: string | undefined;
}

export type RemovalScope =
  | { readonly machineId: string }
  | { readonly grantId: string }
  | { readonly spaceId: string; readonly userId?: string }
  | { readonly userId: string };

export interface SpaceOverview {
  readonly space: { readonly id: string; readonly kind: "personal" | "team"; readonly name: string };
  readonly members: readonly MemberInfo[];
  readonly machines: readonly SpaceMachine[];
}

export interface SpaceConsole {
  list(userId: string): readonly SpaceSummary[];
  detail(userId: string, spaceId: string): Promise<SpaceDetail>;
  createTeam(userId: string, name: string): SpaceSummary;
  rename(userId: string, spaceId: string, name: string): SpaceSummary;
  deleteTeam(actor: Actor, spaceId: string, confirm: string | undefined): Promise<RemovalResult>;
  invite(userId: string, spaceId: string, username: string): MemberInfo;
  respond(userId: string, spaceId: string, accept: boolean): SpaceSummary | null;
  leave(userId: string, spaceId: string, confirm: string | undefined): Promise<RemovalResult>;
  removeMember(
    userId: string,
    spaceId: string,
    memberId: string,
    confirm: string | undefined,
  ): Promise<RemovalResult>;
  setRole(userId: string, spaceId: string, memberId: string, role: SpaceRole): MemberInfo;
  addMachine(userId: string, spaceId: string, input: AddMachineArgs): Promise<SpaceMachine>;
  checkMachine(userId: string, machineId: string, osUser: string): Promise<ProbeResult>;
  pinHostKey(userId: string, machineId: string, osUser: string, fingerprint: string): Promise<ProbeResult>;
  editMachine(userId: string, machineId: string, input: EditMachineArgs): Promise<MachineEdited>;
  removeMachine(actor: Actor, machineId: string, confirm: string | undefined): Promise<RemovalResult>;
  markHubHost(machineId: string, isHubHost: boolean): SpaceMachine;
  addGrant(userId: string, input: AddGrantArgs): Promise<GrantAdded>;
  checkGrant(actor: Actor, grantId: string): Promise<SpaceGrant>;
  refreshMachine(machineId: string): Promise<SpaceMachine>;
  endBarred(userId: string): Promise<void>;
  removeGrant(actor: Actor, grantId: string, confirm: string | undefined): Promise<RemovalResult>;
  preview(actor: Actor, scope: RemovalScope): RemovalPreview;
  containerTargets(userId: string): ContainerTargets;
  createContainer(userId: string, input: CreateContainerArgs): Promise<SpaceMachine>;
  setPool(userId: string, input: SetPoolArgs): Promise<SpaceMachine>;
  hostCheck(userId: string, machineId: string, task: HostTask, way: RootWay): Promise<HostCheck>;
  hostRun(userId: string, input: HostRunArgs): Promise<SpaceMachine>;
  upkeepDue(everyMs: number): readonly Machine[];
  checkUpkeep(machineId: string): Promise<void>;
  resizeContainer(userId: string, machineId: string, diskGb: number): Promise<SpaceMachine>;
  stopPool(userId: string, machineId: string): SpaceMachine;
  machineChanged(machineId: string): void;
  settled(): Promise<void>;
  personBlockers(userId: string): readonly string[];
  overview(): readonly SpaceOverview[];
  dropPerson(userId: string): Promise<{ readonly leftovers: readonly string[] }>;
  machineOf(machineId: string): Machine | null;
  spaceOf(machineId: string): Space | null;
}

export const SPACE_CONSOLE: ServiceKey<SpaceConsole> = serviceKey<SpaceConsole>("spaces", "console");

export interface SpaceConsoleDeps {
  readonly fleet: Fleet;
  readonly users: Users;
  readonly spaces: Spaces;
  readonly sessions: Sessions;
  readonly runs: Runs;
  readonly terminals: Pick<Terminals, "settleGrant">;
  readonly projections: Projections;
  readonly accounts: Accounts;
  readonly claudeUpdate?: (grantId: string) => ClaudeUpdate | null;
  readonly now: () => number;
  readonly emit: {
    grantAdded(grantId: string, userId: string): void;
    grantRemoved(grantId: string, userId: string): void;
    spacesChanged(userIds: readonly string[]): void;
    sessionState(sessionId: string): void;
  };
}

const LOOKS_AT_ONCE = 4;
const PROBES_REFUSED = 4;
const PROBE_REST_MS = 10 * 60_000;
const REFUSED_KEYS: ReadonlySet<string> = new Set([
  "probe_key_refused",
  "probe_jump_key_refused",
  "probe_behind_jump_key_refused",
]);

function standingReason(reason: ErrorDetail, { machineName: machine, osUser }: Grant): ErrorDetail {
  const { host = machine, user = osUser } = reason.params ?? {};
  return REFUSED_KEYS.has(reason.problem)
    ? reasonDetail("machine_refused_key", { machine, host, user })
    : reason;
}

interface PoolLimits {
  readonly maxCpus: number | null;
  readonly maxMemGb: number | null;
}

const within = (value: number, min: number, max: number): boolean =>
  Number.isInteger(value) && value >= min && value <= max;

const OS_USER = /^[a-z_][a-z0-9_-]{0,31}$/;
const STOP_WAIT_MS = 8000;
const WORKING: ReadonlySet<string> = new Set(["busy", "background", "starting", "waiting_answer"]);
const MANAGERS: ReadonlySet<SpaceRole> = new Set(["owner", "admin"]);

function sameAddress(machine: Machine, { hostName, port = 22, proxyJump = [] }: MachineAddress): boolean {
  return (
    machine.hostName === hostName &&
    (machine.port ?? 22) === port &&
    machine.proxyJump.join(",") === proxyJump.join(",")
  );
}

export function createSpaceConsole(deps: SpaceConsoleDeps): SpaceConsole {
  const { fleet, users, spaces, sessions, runs, projections, accounts } = deps;

  const gate = createHostGate();

  const userOf = (userId: string): { readonly username: string; readonly displayName: string } => {
    const user = users.get(userId);
    return user === null ? { username: "?", displayName: "?" } : user;
  };

  const memberCount = (spaceId: string): number =>
    spaces.members(spaceId).filter((member) => member.status === "active").length;

  const summary = (space: Space, membership: Membership): SpaceSummary => ({
    id: space.id,
    kind: space.kind,
    name: space.name,
    role: membership.role,
    status: membership.status,
    invitedBy: membership.invitedBy === null ? null : userOf(membership.invitedBy).username,
    members: memberCount(space.id),
  });

  const memberInfo = (member: Membership): MemberInfo => {
    const user = userOf(member.userId);
    return {
      userId: member.userId,
      username: user.username,
      displayName: user.displayName,
      role: member.role,
      status: member.status,
    };
  };

  const grantView = (grant: Grant): SpaceGrant => {
    const user = userOf(grant.userId);
    const problem = fleet.problemOf(grant.id);
    return {
      id: grant.id,
      userId: grant.userId,
      username: user.username,
      displayName: user.displayName,
      osUser: grant.osUser,
      claudeVersion: grant.claudeVersion,
      claudeUpdate: deps.claudeUpdate?.(grant.id) ?? null,
      checkedAt: grant.checkedAt,
      shared: fleet.sharers(grant.machineId, grant.osUser, grant.userId).length > 0,
      incus: grant.incus,
      ...(problem === null ? {} : { problem }),
    };
  };

  const containerInfo = (machine: Machine): ContainerInfo => ({
    id: machine.id,
    name: machine.name,
    spaceName: spaces.get(machine.spaceId)?.name ?? "?",
    state: machine.state,
    diskGb: machine.diskGb,
    diskUsed: machine.diskUsed,
  });

  const factsOf = (machine: Machine): MachineFacts | null => {
    const facts = fleet.facts(machine.id);
    if (facts === null || machine.kind !== "container") {
      return facts;
    }
    const total = machine.diskGb === null || machine.diskUsed === null ? null : machine.diskGb * 1024 ** 3;
    return {
      ...facts,
      diskTotal: total,
      diskFree: total === null || machine.diskUsed === null ? null : Math.max(0, total - machine.diskUsed),
      poolTotal: null,
      poolFree: null,
    };
  };

  const isAdmin = (userId: string): boolean => users.get(userId)?.admin === true;

  const manages = (userId: string, spaceId: string): boolean => {
    const membership = spaces.membership(spaceId, userId);
    return membership !== null && membership.status === "active" && MANAGERS.has(membership.role);
  };

  const incusRivals = (machineId: string): Grant[] =>
    [machineId, ...fleet.sameHost(machineId)]
      .flatMap((id) => fleet.grantsOn(id))
      .filter(
        (grant) =>
          grant.osUser !== INCUS_MANAGER &&
          (grant.machineId === machineId || fleet.signedIn(grant.id)) &&
          (grant.incus !== null || (grant.power === "strong" && !isAdmin(grant.userId))),
      );

  const grantLabel = (grant: Grant): string => `${userOf(grant.userId).username} (${grant.osUser})`;

  const twins = (machineId: string): Machine[] =>
    fleet.sameHost(machineId).flatMap((id) => fleet.machine(id) ?? []);

  const twinLabel = (machine: Machine): string =>
    `${machine.name} (${spaces.get(machine.spaceId)?.name ?? "?"})`;

  const carries = (machine: Machine): boolean =>
    fleet.pool(machine.id) !== null || fleet.containersOn(machine.id).length > 0;

  const poolRivals = (
    machineId: string,
    viewer?: string,
  ): { readonly shown: string[]; readonly hidden: number } => {
    const shown = new Set<string>();
    const hidden = new Set<string>();
    for (const grant of incusRivals(machineId)) {
      const known = viewer === undefined || isAdmin(viewer) || manages(viewer, grant.spaceId);
      (known ? shown : hidden).add(grantLabel(grant));
    }
    return { shown: [...shown], hidden: hidden.size };
  };

  const poolBlockers = (machineId: string): string[] => poolRivals(machineId).shown;

  const liveGrant = (pool: Pool): Grant | null => {
    const grant = fleet.grant(pool.grantId);
    return grant === null ||
      grant.removedAt !== null ||
      grant.incus === null ||
      grant.osUser !== INCUS_MANAGER ||
      grant.machineId !== pool.machineId ||
      !isAdmin(grant.userId) ||
      !manages(grant.userId, grant.spaceId) ||
      poolBlockers(pool.machineId).length > 0
      ? null
      : grant;
  };

  const mayUse = (pool: Pool, userId: string): boolean =>
    isAdmin(userId) ||
    pool.openTo === "everyone" ||
    pool.teamIds.some((teamId) => spaces.membership(teamId, userId)?.status === "active");

  const poolInfo = (machineId: string, only?: string, viewer?: string): PoolInfo | null => {
    const pool = fleet.pool(machineId);
    if (pool === null) {
      return null;
    }
    const grant = only === undefined ? fleet.grant(pool.grantId) : null;
    const rivals = only === undefined ? poolRivals(pool.machineId, viewer) : { shown: [], hidden: 0 };
    return {
      openTo: pool.openTo,
      teams: pool.teamIds.flatMap((teamId) => {
        const team = spaces.get(teamId);
        return team === null || (only !== undefined && spaces.membership(teamId, only)?.status !== "active")
          ? []
          : [{ id: team.id, name: team.name }];
      }),
      perPerson: pool.perPerson,
      maxDiskGb: pool.maxDiskGb,
      maxCpus: pool.maxCpus,
      maxMemGb: pool.maxMemGb,
      holder: grant === null ? "" : userOf(grant.userId).username,
      manager: grant === null ? "" : grant.osUser,
      blockers: rivals.shown,
      ...(rivals.hidden === 0 ? {} : { blockersElsewhere: rivals.hidden }),
      active: liveGrant(pool) !== null,
    };
  };

  const diskMax = (machine: Machine): number | null => {
    if (machine.kind !== "container") {
      return null;
    }
    const pool = machine.parentId === null ? null : fleet.pool(machine.parentId);
    return pool?.maxDiskGb ?? machine.diskGb;
  };

  const poolChoices = (userId: string): PoolChoice[] =>
    fleet.pools().flatMap((pool) => {
      const host = fleet.machine(pool.machineId);
      if (host === null || liveGrant(pool) === null || !mayUse(pool, userId)) {
        return [];
      }
      return [
        {
          machineId: host.id,
          name: host.name,
          maxDiskGb: pool.maxDiskGb,
          maxCpus: pool.maxCpus,
          maxMemGb: pool.maxMemGb,
          poolFree: fleet.facts(host.id)?.poolFree ?? null,
          perPerson: pool.perPerson,
          left: Math.max(0, pool.perPerson - fleet.chargedCount(host.id, userId)),
        },
      ];
    });

  const machineView = (machine: Machine, only?: string, viewer?: string): SpaceMachine => ({
    id: machine.id,
    name: machine.name,
    hostName: machine.hostName,
    port: machine.port,
    proxyJump: machine.kind === "container" ? [] : [...machine.proxyJump],
    isHubHost: machine.isHubHost,
    createdAt: machine.createdAt,
    kind: machine.kind,
    state: machine.state,
    stateNote: machine.stateNote,
    ...(machine.stateNote === null ? {} : { stateReason: noteReason(machine.stateNote, machine.name) }),
    diskGb: machine.diskGb,
    diskUsed: machine.diskUsed,
    diskMax: diskMax(machine),
    hostMachine: machine.parentId === null ? null : (fleet.machine(machine.parentId)?.name ?? null),
    facts: factsOf(machine),
    containers: only === undefined ? fleet.containersOn(machine.id).map(containerInfo) : [],
    leftovers: only === undefined ? fleet.leftoversOn(machine.id).length : 0,
    pool: machine.kind === "host" ? poolInfo(machine.id, only, viewer) : null,
    job: machine.kind === "host" && only === undefined ? hostJobs.status(machine.id) : null,
    upkeep: only === undefined && needsUpkeep(machine) ? upkeepOf(machine.id) : null,
    grants: fleet
      .grantsOn(machine.id)
      .filter((grant) => only === undefined || grant.userId === only)
      .map(grantView),
  });

  const requireSpace = (spaceId: string): Space => {
    const space = spaces.get(spaceId);
    if (space === null) {
      throw refuse("space_gone");
    }
    return space;
  };

  const roleOf = (actor: Actor, spaceId: string): SpaceRole | null => {
    if (actor.kind === "admin") {
      return "owner";
    }
    const membership = spaces.membership(spaceId, actor.id);
    return membership === null || membership.status !== "active" ? null : membership.role;
  };

  const visible = (actor: Actor, spaceId: string): { space: Space; role: SpaceRole } => {
    const space = requireSpace(spaceId);
    const role = roleOf(actor, spaceId);
    if (role === null) {
      throw refuse("space_gone");
    }
    return { space, role };
  };

  const managed = (actor: Actor, spaceId: string): Space => {
    const { space, role } = visible(actor, spaceId);
    if (!MANAGERS.has(role)) {
      throw refuse("managers_only");
    }
    return space;
  };

  const owned = (actor: Actor, spaceId: string): Space => {
    const { space, role } = visible(actor, spaceId);
    if (role !== "owner") {
      throw refuse("owners_only");
    }
    return space;
  };

  const team = (space: Space): void => {
    if (space.kind !== "team") {
      throw new HubError("invalid", "a personal space has no members");
    }
  };

  const requireMachine = (machineId: string): Machine => {
    const machine = fleet.machine(machineId);
    if (machine === null) {
      throw refuse("machine_gone");
    }
    return machine;
  };

  const managedMachine = (actor: Actor, machineId: string): Machine => {
    const machine = requireMachine(machineId);
    if (roleOf(actor, machine.spaceId) === null) {
      throw refuse("machine_gone");
    }
    managed(actor, machine.spaceId);
    return machine;
  };

  const removableMachine = (actor: Actor, machineId: string): Machine => {
    const machine = requireMachine(machineId);
    if (actor.kind === "user" && machine.parentId !== null && roleOf(actor, machine.spaceId) === null) {
      const host = fleet.machine(machine.parentId);
      const role = host === null ? null : roleOf(actor, host.spaceId);
      if (role !== null && MANAGERS.has(role) && isAdmin(actor.id)) {
        return machine;
      }
    }
    return managedMachine(actor, machineId);
  };

  const hostedElsewhere = (machines: readonly Machine[]): Machine[] => {
    const inside = new Set(machines.map((machine) => machine.id));
    return machines.flatMap((machine) =>
      fleet.containersOn(machine.id).filter((container) => !inside.has(container.id)),
    );
  };

  const ridingOn = (grants: readonly Grant[]): Machine[] =>
    grants.flatMap((grant) => fleet.containersOnGrant(grant.id));

  const refuseContainers = (list: readonly Machine[]): void => {
    if (list.length > 0) {
      throw refuse("has_containers", { names: [...new Set(list.map((machine) => machine.name))].join(", ") });
    }
  };

  const refuseUnfinished = (machines: readonly Machine[]): void => {
    const names = machines.filter((machine) => machine.state === "creating").map((machine) => machine.name);
    if (names.length > 0) {
      throw refuse("still_being_made", { names: names.join(", ") });
    }
  };

  const refuseLeftovers = (actor: Actor, machine: Machine): void => {
    const left = fleet.leftoversOn(machine.id).length;
    if (left > 0 && !(actor.kind === "admin" || isAdmin(actor.id))) {
      throw refuse("leftovers_remain", { count: left, name: machine.name });
    }
  };

  const containersFirst = (machines: readonly Machine[]): Machine[] =>
    [...machines].sort((a, b) => (a.kind === "container" ? 0 : 1) - (b.kind === "container" ? 0 : 1));

  const deleteInstance = async (machine: Machine): Promise<boolean> => {
    if (machine.containerName === null || machine.hostGrantId === null) {
      return true;
    }
    if (
      !isOwnContainer(machine.containerName, fleet.hubId) ||
      (machine.parentId !== null && gate.locked(machine.parentId))
    ) {
      return false;
    }
    try {
      const result = await fleet
        .transportFor(machine.hostGrantId, "cleanup")
        .exec(remoteCommand(REMOVE_SCRIPT, [machine.containerName]), {
          timeoutMs: REMOVE_TIMEOUT_MS,
          maxOutputBytes: 4096,
        });
      const deleted = result.code === 0 && /\napex\n(gone|deleted)\n?$/.test(`\n${result.stdout}`);
      if (deleted) {
        accounts.machineDeleted(machine.id);
      }
      return deleted;
    } catch {
      return false;
    }
  };

  const requireGrant = (grantId: string): Grant => {
    const grant = fleet.grant(grantId);
    if (grant === null || grant.removedAt !== null) {
      throw refuse("access_gone");
    }
    return grant;
  };

  const notify = (spaceId: string, extra: readonly string[] = []): void => {
    const ids = new Set(extra);
    for (const member of spaces.members(spaceId)) {
      ids.add(member.userId);
    }
    if (ids.size > 0) {
      deps.emit.spacesChanged([...ids]);
    }
  };

  const sessionsIn = (scope: RemovalScope): Session[] => {
    if ("grantId" in scope) {
      return [...sessions.ofGrant(scope.grantId)];
    }
    if ("machineId" in scope) {
      return fleet.grantsOn(scope.machineId).flatMap((grant) => sessions.ofGrant(grant.id));
    }
    if (!("spaceId" in scope)) {
      return [...sessions.ofUser(scope.userId)];
    }
    return fleet
      .machines(scope.spaceId)
      .flatMap((machine) => fleet.grantsOn(machine.id))
      .filter((grant) => scope.userId === undefined || grant.userId === scope.userId)
      .flatMap((grant) => sessions.ofGrant(grant.id));
  };

  const previewOf = (list: readonly Session[]): RemovalPreview => {
    const people = new Map<string, { username: string; busy: number; looping: number }>();
    let busy = 0;
    let looping = 0;
    let idle = 0;
    for (const session of list) {
      if (!runs.isLive(session.id)) {
        continue;
      }
      const state = projections.get(session.id);
      const isBusy = state !== null && WORKING.has(state.status);
      const isLooping = state?.looping === true;
      if (!isBusy && !isLooping) {
        idle += 1;
        continue;
      }
      const entry = people.get(session.userId) ?? {
        username: userOf(session.userId).username,
        busy: 0,
        looping: 0,
      };
      if (isBusy) {
        busy += 1;
        entry.busy += 1;
      } else {
        looping += 1;
        entry.looping += 1;
      }
      people.set(session.userId, entry);
    }
    return {
      busy,
      looping,
      idle,
      people: [...people.values()].sort((a, b) => a.username.localeCompare(b.username)),
    };
  };

  const confirmed = (preview: RemovalPreview, expected: string, given: string | undefined): void => {
    if (preview.busy + preview.looping > 0 && given !== expected) {
      throw refuse("would_stop_sessions", { busy: preview.busy, looping: preview.looping, name: expected });
    }
  };

  const retireAll = async (list: readonly Session[]): Promise<boolean> => {
    const ends = await Promise.all(
      list
        .filter((session) => runs.isLive(session.id))
        .map((session) => runs.retire(session.id, STOP_WAIT_MS)),
    );
    return !ends.includes("abandoned");
  };

  const idsOf = (grants: readonly Grant[]): string[] => grants.map((grant) => grant.id);

  const lockGrants = (grants: readonly Grant[]): void => {
    for (const grant of grants) {
      fleet.retireGrant(grant.id);
      sessions.markReadOnly(grant.id);
    }
  };

  const cleanGrant = async (grant: Grant): Promise<boolean> => {
    try {
      return await fleet.cleaning(grant.id, async () => {
        const stopped = await retireAll(sessions.ofGrant(grant.id));
        const settled = await runs.settleGrant(grant.id, STOP_WAIT_MS);
        const closed = await deps.terminals.settleGrant(grant.id);
        const { failed } = await accounts.dropGrant(grant.id);
        return failed > 0 || !settled || !stopped || !closed;
      });
    } catch {
      return true;
    } finally {
      deps.emit.grantRemoved(grant.id, grant.userId);
    }
  };

  const dropGrant = async (grant: Grant): Promise<boolean> => {
    lockGrants([grant]);
    return cleanGrant(grant);
  };

  const dropMachines = (machines: readonly Machine[]): Promise<string[]> => {
    const plan = containersFirst(machines).map((machine) => ({
      machine,
      grants: fleet.grantsOn(machine.id),
    }));
    const held = plan.flatMap((entry) => entry.grants);
    return fleet.cleaning(idsOf(held), async () => {
      lockGrants(held);
      const leftovers: string[] = [];
      for (const { machine, grants } of plan) {
        let left = false;
        for (const grant of grants) {
          left = (await cleanGrant(grant)) || left;
        }
        const deleted = machine.kind !== "container" || (await deleteInstance(machine));
        if (!deleted || machine.state === "creating") {
          fleet.markLeftover(machine.id, true);
        }
        await fleet.removeMachine(machine.id).catch(() => {
          left = true;
        });
        if (left || !deleted) {
          leftovers.push(machine.name);
        }
      }
      return leftovers;
    });
  };

  const dropMember = async (spaceId: string, userId: string): Promise<string[]> => {
    const held = fleet
      .machines(spaceId)
      .flatMap((machine) => fleet.grantsOn(machine.id))
      .filter((grant) => grant.userId === userId);
    refuseContainers(ridingOn(held));
    spaces.removeMember(spaceId, userId);
    return fleet.cleaning(idsOf(held), async () => {
      lockGrants(held);
      const leftovers = new Set<string>();
      for (const grant of held) {
        if (await cleanGrant(grant)) {
          leftovers.add(grant.machineName);
        }
      }
      return [...leftovers];
    });
  };

  const deleteSpace = async (space: Space): Promise<string[]> => {
    const machines = fleet.machines(space.id);
    refuseContainers(hostedElsewhere(machines));
    const members = spaces.members(space.id).map((member) => member.userId);
    spaces.markDeleted(space.id);
    const leftovers = await dropMachines(machines);
    await fleet.dropIdentity(space.id);
    deps.emit.spacesChanged(members);
    return leftovers;
  };

  const ownerCount = (spaceId: string): number =>
    spaces.members(spaceId).filter((member) => member.status === "active" && member.role === "owner").length;

  const summaryFor = (userId: string, spaceId: string): SpaceSummary => {
    const space = requireSpace(spaceId);
    const membership = spaces.membership(spaceId, userId);
    if (membership === null) {
      throw refuse("space_gone");
    }
    return summary(space, membership);
  };

  const person = (userId: string): Actor => ({ kind: "user", id: userId });

  const jobs = new Set<Promise<void>>();

  const notifyMachine = (machine: Machine): void => {
    notify(machine.spaceId);
    const host = machine.parentId === null ? null : fleet.machine(machine.parentId);
    if (host !== null && host.spaceId !== machine.spaceId) {
      notify(host.spaceId);
    }
  };

  const isolate = async (grantId: string, limits: PoolLimits | null): Promise<Isolated> => {
    const names = incusNames(fleet.hubId);
    const result = await fleet
      .transportFor(grantId)
      .exec(
        remoteCommand(ISOLATION_SCRIPT, [
          names.network,
          names.acl,
          names.profile,
          limits === null ? "keep" : String(limits.maxCpus ?? ""),
          limits === null ? "keep" : String(limits.maxMemGb ?? ""),
        ]),
        {
          timeoutMs: ISOLATION_TIMEOUT_MS,
          maxOutputBytes: 16 * 1024,
        },
      );
    const isolated = result.code === 0 ? parseIsolation(result.stdout) : null;
    if (isolated === null) {
      throw hostFailed(result.code, result.stderr);
    }
    return isolated;
  };

  const track = (job: Promise<void>): void => {
    jobs.add(job);
    void job.finally(() => jobs.delete(job));
  };

  const hostJobs = createHostJobs({
    fleet,
    isolate: (machine, grantId) => gate.inTurn(machine.id, () => isolate(grantId, fleet.pool(machine.id))),
    lock: (machine) => gate.lock(machine.id, machine.name),
    dropManagers: async (machine) => {
      for (const id of [machine.id, ...fleet.sameHost(machine.id)]) {
        for (const grant of fleet.grantsOn(id)) {
          if (grant.osUser === INCUS_MANAGER) {
            await dropGrant(grant);
          }
        }
        fleet.forgetIncus(id);
      }
    },
    finished: async (machine, task) => {
      if (task !== "undo") {
        await sweepLeftovers(machine.id);
        await lookAgain(machine.id);
      }
      await checkUpkeep(machine.id);
    },
    changed: (machineId) => {
      const machine = fleet.machine(machineId);
      if (machine !== null) {
        notifyMachine(machine);
      }
    },
    track,
  });

  const upkeepOf = (machineId: string): HostUpkeep | null => {
    const parsed = HostUpkeepSchema.nullable().safeParse(fleet.upkeep(machineId));
    return parsed.success ? parsed.data : null;
  };

  const needsUpkeep = (machine: Machine): boolean =>
    machine.kind === "host" &&
    (machine.isHubHost ||
      fleet.pool(machine.id) !== null ||
      fleet.grantsOn(machine.id).some((grant) => grant.osUser === INCUS_MANAGER));

  const readPower = async (machineId: string, osUsers: readonly string[]): Promise<ReadonlySet<string>> => {
    const manager = fleet
      .grantsOn(machineId)
      .find((grant) => grant.osUser === INCUS_MANAGER && grant.incus !== null);
    if (manager === undefined || osUsers.length === 0) {
      return new Set();
    }
    try {
      const result = await fleet.transportFor(manager.id).exec(remoteCommand(POWER_SCRIPT, osUsers), {
        timeoutMs: 20_000,
        maxOutputBytes: 16 * 1024,
      });
      return new Set(result.code === 0 ? parsePower(result.stdout) : []);
    } catch {
      return new Set();
    }
  };

  const endBarred = async (grantId: string): Promise<void> => {
    const seen = fleet.grant(grantId);
    if (seen === null || seen.removedAt !== null || seen.osUser === INCUS_MANAGER) {
      return;
    }
    const block = hostBlock(fleet, seen, isAdmin(seen.userId));
    if (block === "incus" || block === "strong") {
      await retireAll(sessions.ofGrant(seen.id));
    }
  };

  const lookAt = async (grants: readonly Grant[]): Promise<void> => {
    for (let start = 0; start < grants.length; start += LOOKS_AT_ONCE) {
      await Promise.all(
        grants.slice(start, start + LOOKS_AT_ONCE).map((grant) => fleet.inspect(grant.id, true)),
      );
    }
  };

  const lookAgain = async (machineId: string): Promise<void> => {
    const grants = [machineId, ...fleet.sameHost(machineId)].flatMap((id) => fleet.grantsOn(id));
    await lookAt(grants);
    const strong = await readPower(
      machineId,
      [...new Set(grants.map((grant) => grant.osUser))].filter((osUser) => osUser !== INCUS_MANAGER),
    );
    for (const grant of grants) {
      if (strong.has(grant.osUser) && (grant.machineId === machineId || fleet.signedIn(grant.id))) {
        fleet.recordPower(grant.id, "strong");
      }
      await endBarred(grant.id);
    }
  };

  const checkUpkeep = async (machineId: string): Promise<void> => {
    const machine = fleet.machine(machineId);
    if (machine === null || !needsUpkeep(machine) || gate.locked(machineId)) {
      return;
    }
    const found = await hostJobs.readUpkeep(machine);
    if (found !== null && fleet.machine(machineId) !== null) {
      fleet.setUpkeep(machineId, found.checkedAt, found);
    }
  };

  const hostable = (userId: string, machineId: string, task: HostTask): Machine => {
    if (!isAdmin(userId)) {
      throw refuse("admin_prepares");
    }
    const machine = managedMachine(person(userId), machineId);
    if (machine.kind !== "host") {
      throw new HubError("invalid", "a container cannot hold containers");
    }
    const carrier = carries(machine) ? undefined : twins(machine.id).find(carries);
    if (carrier !== undefined) {
      throw refuse("same_machine_prepared", { name: machine.name, other: twinLabel(carrier) });
    }
    if (task !== "update" && fleet.pool(machine.id) !== null) {
      throw refuse(task === "undo" ? "stop_pool_first" : "already_pool", { name: machine.name });
    }
    if (task === "undo") {
      refuseContainers(fleet.containersOn(machine.id));
    }
    return machine;
  };

  const prepareImage = async (grantId: string): Promise<string> => {
    const names = imageNames(fleet.hubId);
    const result = await fleet
      .transportFor(grantId)
      .exec(
        remoteCommand(IMAGE_SCRIPT, [
          names.alias,
          names.prefix,
          names.build,
          incusNames(fleet.hubId).profile,
          CONTAINER_IMAGE,
          String(IMAGE_MAX_AGE_SECONDS),
          IMAGE_RECIPE,
        ]),
        { timeoutMs: IMAGE_TIMEOUT_MS, maxOutputBytes: 16 * 1024 },
      );
    const alias = result.code === 0 ? parseImage(result.stdout) : null;
    if (alias === null) {
      throw hostFailed(result.code, result.stderr);
    }
    return alias;
  };

  const refreshUsage = async (containers: readonly Machine[]): Promise<void> => {
    const byHost = new Map<string, Machine[]>();
    for (const container of containers) {
      if (container.kind === "container" && container.state === "ready" && container.hostGrantId !== null) {
        byHost.set(container.hostGrantId, [...(byHost.get(container.hostGrantId) ?? []), container]);
      }
    }
    for (const [grantId, list] of byHost) {
      const named = new Map(
        list.flatMap((container) =>
          container.containerName === null ? [] : [[container.containerName, container] as const],
        ),
      );
      try {
        const result = await fleet
          .transportFor(grantId)
          .exec(remoteCommand(USAGE_SCRIPT, [...named.keys()]), {
            timeoutMs: 30_000,
            maxOutputBytes: 64 * 1024,
          });
        for (const entry of (result.code === 0 ? parseUsage(result.stdout) : null) ?? []) {
          const container = named.get(entry.container);
          if (container !== undefined && entry.used !== null) {
            fleet.setDiskUse(container.id, entry.used);
          }
        }
      } catch {}
    }
  };

  const discard = async (machine: Machine): Promise<boolean> => {
    const deleted = await deleteInstance(machine);
    fleet.markLeftover(machine.id, !deleted);
    return deleted;
  };

  const sweepLeftovers = async (hostId: string): Promise<void> => {
    const left = fleet.leftoversOn(hostId);
    const manager = fleet
      .grantsOn(hostId)
      .find((grant) => grant.osUser === INCUS_MANAGER && grant.incus !== null);
    if (manager === undefined) {
      return;
    }
    for (const machine of left) {
      if (!(await discard({ ...machine, hostGrantId: manager.id }))) {
        return;
      }
    }
  };

  const provision = async (machine: Machine, owner: string, copyTokens: boolean): Promise<void> => {
    const gone = (): boolean => fleet.machine(machine.id) === null;
    try {
      const { hostGrantId, parentId, containerName } = machine;
      if (hostGrantId === null || parentId === null || containerName === null) {
        throw new Error("the container has no host");
      }
      await gate.inTurn(parentId, () => isolate(hostGrantId, fleet.pool(parentId)));
      const image = await prepareImage(hostGrantId);
      if (gone()) {
        await discard(machine);
        return;
      }
      const key = (await fleet.identity(machine.spaceId)).publicKey.trim();
      const result = await fleet
        .transportFor(hostGrantId)
        .exec(
          remoteCommand(PROVISION_SCRIPT, [
            containerName,
            image,
            key,
            `${machine.diskGb ?? CONTAINER_DISK_GB.default}GiB`,
            incusNames(fleet.hubId).profile,
          ]),
          { timeoutMs: PROVISION_TIMEOUT_MS, maxOutputBytes: 64 * 1024 },
        );
      const made = result.code === 0 ? parseProvision(result.stdout) : null;
      if (made === null) {
        throw hostFailed(result.code, result.stderr);
      }
      const ready = await fleet.finishContainer(
        machine.id,
        made.address,
        presentedKey(Buffer.from(made.hostKey, "base64")),
      );
      await refreshUsage([ready]);
      if (spaces.membership(ready.spaceId, owner)?.status === "active") {
        const grant = fleet.addGrant({ userId: owner, machineId: ready.id, osUser: CONTAINER_USER });
        await fleet.checkClaude(grant.id, runs.command());
        await fleet.inspect(grant.id);
        if (copyTokens) {
          await accounts.copyToGrant(owner, grant.id);
        }
        deps.emit.grantAdded(grant.id, owner);
      }
    } catch (error) {
      if (gone()) {
        await discard(machine);
      } else {
        fleet.failContainer(
          machine.id,
          error instanceof SshError
            ? reasonText("container_host_away", { name: machine.name })
            : error instanceof Error
              ? error.message
              : String(error),
        );
      }
    }
    notifyMachine(machine);
  };

  const outOfReach = (grantId: string): boolean => {
    const problem = fleet.problemOf(grantId)?.problem;
    return problem !== undefined && !problem.startsWith("claude_");
  };

  const notIsolated = (error: unknown, machine: Machine): HubError => {
    if (error instanceof SshError) {
      return machineRefusal(error, { machine: machine.name, user: INCUS_MANAGER });
    }
    const detail = error instanceof Error ? error.message : String(error);
    const reason = reasonOf(error);
    const refusal = refuse("not_isolated", { name: machine.name, detail });
    return reason === undefined || reason.problem === "container_failed"
      ? refusal
      : new HubError(refusal.code, refusal.message, refusal.retry, reason);
  };

  const refusedProbes = new Map<string, number[]>();

  const probesOf = (userId: string, machineId: string) => {
    const machine = fleet.machine(machineId);
    return probesAt(userId, machine?.hostName ?? machine?.name ?? "?", machine?.port ?? 22);
  };

  const probesAt = (userId: string, host: string, port: number) => {
    const key = JSON.stringify([userId, host.toLowerCase(), port]);
    const since = deps.now() - PROBE_REST_MS;
    for (const [entry, times] of refusedProbes) {
      if ((times.at(-1) ?? 0) < since) {
        refusedProbes.delete(entry);
      }
    }
    const recent = (refusedProbes.get(key) ?? []).filter((at) => at >= since);
    const oldest = recent[0] ?? 0;
    return {
      rest:
        recent.length < PROBES_REFUSED
          ? null
          : { host, minutes: Math.max(1, Math.ceil((oldest - since) / 60_000)) },
      refused: () => refusedProbes.set(key, [...recent, deps.now()]),
    };
  };

  const keyRefused = (grantId: string): boolean =>
    /_key_refused$/.test(fleet.problemOf(grantId)?.problem ?? "");

  const probed = async (userId: string, machineId: string, osUser: string): Promise<ProbeResult> => {
    const { rest, refused } = probesOf(userId, machineId);
    if (rest !== null) {
      throw refuse("probe_rest", rest);
    }
    const found = await fleet.probe(machineId, osUser);
    if (found.state === "auth_failed") {
      refused();
    }
    for (const grant of fleet.grantsOn(machineId).filter((entry) => entry.osUser === osUser)) {
      if (found.state === "ok") {
        fleet.setAway(grant.id, null);
      } else if ("hop" in found) {
        const about = { machine: grant.machineName, host: found.hopName };
        fleet.setAway(
          grant.id,
          reasonDetail(found.state === "host_key" ? "machine_key_unknown" : "machine_key_changed", about),
        );
      } else if (found.reason !== undefined) {
        fleet.setAway(grant.id, standingReason(found.reason, grant));
      }
    }
    return found;
  };

  const refuseManagerJump = ({ proxyJump = [] }: MachineAddress): void => {
    if (proxyJump.some((hop) => hop.trim().toLowerCase().startsWith(`${INCUS_MANAGER}@`))) {
      throw refuse("incus_user_jump", { user: INCUS_MANAGER });
    }
  };

  const named = <T>(name: string, work: () => T): T => {
    try {
      return work();
    } catch (error) {
      throw error instanceof MachineNameTaken ? refuse("machine_name_taken", { name }) : error;
    }
  };

  const console: SpaceConsole = {
    list(userId) {
      return spaces.ofUser(userId).map(({ space, membership }) => summary(space, membership));
    },
    async detail(userId, spaceId) {
      const space = requireSpace(spaceId);
      const membership = spaces.membership(spaceId, userId);
      if (membership === null) {
        throw refuse("space_gone");
      }
      const view = summary(space, membership);
      if (membership.status === "invited") {
        return { space: view, canManage: false, publicKey: null, members: [], machines: [], pools: [] };
      }
      const canManage = MANAGERS.has(membership.role);
      const machines = fleet
        .machines(spaceId)
        .map((machine) => machineView(machine, canManage ? undefined : userId, userId))
        .filter((machine) => canManage || machine.grants.length > 0);
      return {
        space: view,
        canManage,
        publicKey: canManage ? (await fleet.identity(spaceId)).publicKey.trim() : null,
        members: spaces.members(spaceId).map(memberInfo),
        machines,
        pools: canManage ? poolChoices(userId) : [],
      };
    },
    createTeam(userId, name) {
      const clean = name.trim();
      if (!SPACE_NAME.test(clean)) {
        throw refuse("bad_team_name");
      }
      const space = spaces.createTeam(userId, clean);
      deps.emit.spacesChanged([userId]);
      return summaryFor(userId, space.id);
    },
    rename(userId, spaceId, name) {
      const space = managed(person(userId), spaceId);
      team(space);
      const clean = name.trim();
      if (!SPACE_NAME.test(clean)) {
        throw refuse("bad_team_name");
      }
      spaces.rename(spaceId, clean);
      notify(spaceId);
      return summaryFor(userId, spaceId);
    },
    async deleteTeam(actor, spaceId, confirm) {
      const space = owned(actor, spaceId);
      team(space);
      if (confirm !== space.name) {
        throw refuse("type_team", { name: space.name });
      }
      refuseUnfinished(fleet.machines(spaceId));
      for (const machine of fleet.machines(spaceId)) {
        refuseLeftovers(actor, machine);
      }
      const preview = previewOf(sessionsIn({ spaceId }));
      const leftovers = await deleteSpace(space);
      return { ...preview, leftovers };
    },
    invite(userId, spaceId, username) {
      const space = managed(person(userId), spaceId);
      team(space);
      const user = users.byUsername(username.trim().toLowerCase());
      if (user === null) {
        throw refuse("nobody_called", { name: username.trim() });
      }
      if (spaces.membership(spaceId, user.id) !== null) {
        throw refuse("already_in_team", { name: user.username });
      }
      const member = spaces.invite(spaceId, user.id, userId);
      notify(spaceId);
      return memberInfo(member);
    },
    respond(userId, spaceId, accept) {
      const membership = spaces.membership(spaceId, userId);
      if (membership === null || membership.status !== "invited" || spaces.get(spaceId) === null) {
        throw refuse("invitation_gone");
      }
      if (!accept) {
        spaces.removeMember(spaceId, userId);
        notify(spaceId, [userId]);
        return null;
      }
      spaces.accept(spaceId, userId);
      notify(spaceId);
      return summaryFor(userId, spaceId);
    },
    async leave(userId, spaceId, confirm) {
      const space = requireSpace(spaceId);
      team(space);
      const membership = spaces.membership(spaceId, userId);
      if (membership === null || membership.status !== "active") {
        throw refuse("space_gone");
      }
      if (membership.role === "owner" && ownerCount(spaceId) <= 1) {
        throw refuse("last_owner_leaves");
      }
      const preview = previewOf(sessionsIn({ spaceId, userId }));
      confirmed(preview, space.name, confirm);
      const leftovers = await dropMember(spaceId, userId);
      notify(spaceId, [userId]);
      return { ...preview, leftovers };
    },
    async removeMember(userId, spaceId, memberId, confirm) {
      const actor = person(userId);
      const space = managed(actor, spaceId);
      team(space);
      const target = spaces.membership(spaceId, memberId);
      if (target === null) {
        throw refuse("member_gone");
      }
      if (target.role === "owner" && roleOf(actor, spaceId) !== "owner") {
        throw refuse("owner_removes_owner");
      }
      if (target.role === "owner" && target.status === "active" && ownerCount(spaceId) <= 1) {
        throw refuse("last_owner");
      }
      const preview = previewOf(sessionsIn({ spaceId, userId: memberId }));
      confirmed(preview, userOf(memberId).username, confirm);
      const leftovers = await dropMember(spaceId, memberId);
      notify(spaceId, [memberId]);
      return { ...preview, leftovers };
    },
    setRole(userId, spaceId, memberId, role) {
      const space = owned(person(userId), spaceId);
      team(space);
      const target = spaces.membership(spaceId, memberId);
      if (target === null || target.status !== "active") {
        throw refuse("member_gone");
      }
      if (target.role === "owner" && role !== "owner" && ownerCount(spaceId) <= 1) {
        throw refuse("last_owner");
      }
      spaces.setRole(spaceId, memberId, role);
      notify(spaceId);
      const updated = spaces.membership(spaceId, memberId);
      if (updated === null) {
        throw refuse("member_gone");
      }
      return memberInfo(updated);
    },
    async addMachine(userId, spaceId, input) {
      managed(person(userId), spaceId);
      refuseManagerJump(input);
      let machine: Machine;
      try {
        machine = await fleet.addMachine({ spaceId, ...input });
      } catch (error) {
        if (error instanceof MachineNameTaken) {
          throw refuse("machine_name_taken", { name: input.name });
        }
        throw error instanceof HubError
          ? error
          : refuse("machine_not_added", {}, error instanceof Error ? { message: error.message } : {});
      }
      if (spaces.get(spaceId) === null) {
        await fleet.removeMachine(machine.id);
        throw refuse("space_gone");
      }
      notify(spaceId);
      return machineView(machine);
    },
    async editMachine(userId, machineId, { name, address, trusted = [] }) {
      const machine = managedMachine(person(userId), machineId);
      refuseUnfinished([machine]);
      const wanted = name === undefined || name === machine.name ? null : name;
      const moves = address !== undefined && !sameAddress(machine, address);
      if (wanted !== null) {
        named(wanted, () => fleet.checkName(machine.spaceId, wanted, machineId));
      }
      if (moves) {
        if (machine.kind === "container") {
          throw refuse("bad_host", { address: address.hostName });
        }
        refuseManagerJump(address);
        const { rest, refused } = probesAt(userId, address.hostName, address.port ?? 22);
        if (rest !== null) {
          throw refuse("probe_rest", rest);
        }
        const { user, ...route } = address;
        const { result, otherComputer } = await fleet.moveMachine(machineId, route, user, trusted);
        if (result.state !== "ok") {
          if (result.state === "auth_failed") {
            refused();
          }
          return { machine: machineView(requireMachine(machineId)), unreached: result, otherComputer };
        }
        for (const grant of fleet.grantsOn(machineId)) {
          fleet.setAway(grant.id, null);
        }
      }
      if (wanted !== null) {
        named(wanted, () => fleet.renameMachine(machineId, wanted));
      }
      const edited = requireMachine(machineId);
      if (moves || wanted !== null) {
        notifyMachine(edited);
        for (const container of fleet.containersOn(machineId)) {
          notifyMachine(container);
        }
        for (const session of wanted === null ? [] : sessionsIn({ machineId })) {
          deps.emit.sessionState(session.id);
        }
      }
      return { machine: machineView(edited), unreached: null, otherComputer: false };
    },
    async checkMachine(userId, machineId, osUser) {
      managedMachine(person(userId), machineId);
      return probed(userId, machineId, osUser);
    },
    async pinHostKey(userId, machineId, osUser, fingerprint) {
      managedMachine(person(userId), machineId);
      const seen = await fleet.probe(machineId, osUser);
      if (
        (seen.state !== "host_key" && seen.state !== "host_key_changed") ||
        seen.presented.fingerprint !== fingerprint
      ) {
        throw refuse("key_changed_again");
      }
      if (seen.state === "host_key") {
        fleet.pinHostKey(machineId, seen.hop, seen.presented, seen.own);
      } else {
        fleet.replaceHostKey(machineId, seen.hop, seen.presented, seen.own);
      }
      const found = await probed(userId, machineId, osUser);
      if (found.state === "ok" && seen.state === "host_key_changed") {
        await lookAt(fleet.grantsOn(machineId));
      }
      return found;
    },
    async removeMachine(actor, machineId, confirm) {
      const machine = removableMachine(actor, machineId);
      refuseContainers(fleet.containersOn(machine.id));
      refuseLeftovers(actor, machine);
      refuseUnfinished([machine]);
      const preview = previewOf(sessionsIn({ machineId }));
      confirmed(preview, machine.name, confirm);
      const leftovers = await dropMachines([machine]);
      notifyMachine(machine);
      return { ...preview, leftovers };
    },
    markHubHost(machineId, isHubHost) {
      const machine = requireMachine(machineId);
      fleet.markHubHost(machineId, isHubHost);
      notify(machine.spaceId);
      return machineView(requireMachine(machineId));
    },
    async addGrant(userId, input) {
      const machine = managedMachine(person(userId), input.machineId);
      const space = requireSpace(machine.spaceId);
      const member = spaces.membership(space.id, input.userId);
      if (member === null || member.status !== "active") {
        throw refuse("not_a_member");
      }
      if (!OS_USER.test(input.osUser)) {
        throw refuse("bad_machine_user");
      }
      const refuseTaken = (): void => {
        const existing = fleet.grantsOn(machine.id).filter((grant) => grant.osUser === input.osUser);
        if (existing.some((grant) => grant.userId === input.userId)) {
          throw refuse("access_exists", { user: input.osUser });
        }
        if (existing.length > 0 && input.confirmShared !== true) {
          throw refuse("user_shared", { user: input.osUser });
        }
      };
      refuseTaken();
      if (machine.isHubHost && input.confirmHubHost !== machine.name) {
        throw refuse("hub_host_grant", { name: machine.name });
      }
      if (input.osUser === INCUS_MANAGER && (input.userId !== userId || !isAdmin(userId))) {
        throw refuse("incus_user_only", { user: INCUS_MANAGER });
      }
      const hosting = (): boolean => machine.kind === "host" && fleet.hostsContainers(machine.id);
      const { rest, refused } = probesOf(userId, machine.id);
      const found = rest === null ? await fleet.look(machine.id, input.osUser) : null;
      if (found === null && hosting()) {
        throw refuse("cannot_look", { name: machine.name, user: input.osUser });
      }
      const refuseStrong = (grant: Pick<Grant, "incus" | "power">): void => {
        if (input.osUser === INCUS_MANAGER || !hosting()) {
          return;
        }
        if (grant.incus !== null && fleet.carriesContainers(machine.id)) {
          throw refuse(input.osUser === "root" ? "root_runs_incus" : "user_runs_incus", {
            user: input.osUser,
            name: machine.name,
          });
        }
        if (grant.power !== "plain" && !isAdmin(input.userId)) {
          throw refuse("user_can_be_root", { user: input.osUser, name: machine.name });
        }
      };
      if (found !== null) {
        refuseStrong(found);
      }
      if (
        spaces.membership(space.id, input.userId)?.status !== "active" ||
        fleet.machine(machine.id) === null
      ) {
        throw refuse("person_or_machine_gone");
      }
      refuseTaken();
      const grant = fleet.addGrant({ userId: input.userId, machineId: machine.id, osUser: input.osUser });
      if (found !== null) {
        fleet.recordLook(grant.id, found);
      }
      if (rest === null) {
        await fleet.checkClaude(grant.id, runs.command());
        if (keyRefused(grant.id)) {
          refused();
        }
      }
      const seen = fleet.grant(grant.id);
      if (seen !== null && seen.removedAt === null) {
        try {
          refuseStrong(seen);
        } catch (error) {
          await dropGrant(seen);
          throw error;
        }
      }
      const copies =
        space.kind === "personal" && input.osUser !== INCUS_MANAGER
          ? await accounts.copyToGrant(input.userId, grant.id)
          : { copied: 0, failed: 0 };
      deps.emit.grantAdded(grant.id, input.userId);
      notify(space.id);
      return { grant: grantView(requireGrant(grant.id)), copies };
    },
    async checkGrant(actor, grantId) {
      const grant = requireGrant(grantId);
      if (actor.kind !== "user" || grant.userId !== actor.id) {
        if (roleOf(actor, grant.spaceId) === null) {
          throw refuse("access_gone");
        }
        managed(actor, grant.spaceId);
      }
      const { rest, refused } = probesOf(actor.id, grant.machineId);
      if (rest !== null) {
        throw refuse("probe_rest", rest);
      }
      await fleet.checkClaude(grantId, runs.command());
      if (keyRefused(grantId)) {
        refused();
      }
      if (outOfReach(grantId)) {
        notify(grant.spaceId);
        return grantView(requireGrant(grantId));
      }
      if (fleet.problemOf(grantId) === null) {
        runs.wake(grantId);
      }
      await fleet.inspect(grantId, true);
      await endBarred(grantId);
      const machine = fleet.machine(grant.machineId);
      if (machine !== null) {
        await refreshUsage(machine.kind === "container" ? [machine] : fleet.containersOnGrant(grant.id));
        if (grant.osUser === INCUS_MANAGER) {
          await sweepLeftovers(machine.id);
        }
      }
      notify(grant.spaceId);
      return grantView(requireGrant(grantId));
    },
    async endBarred(userId) {
      await Promise.all(fleet.grantsOf(userId).map((grant) => endBarred(grant.id)));
    },
    async refreshMachine(machineId) {
      const machine = requireMachine(machineId);
      const grants = fleet.grantsOn(machine.id);
      for (const grant of grants) {
        await fleet.checkClaude(grant.id, runs.command());
        if (!outOfReach(grant.id)) {
          await fleet.inspect(grant.id, true);
          await endBarred(grant.id);
        }
      }
      if (grants.length > 0 && grants.every((grant) => outOfReach(grant.id))) {
        notifyMachine(machine);
        return machineView(requireMachine(machine.id));
      }
      await refreshUsage(machine.kind === "container" ? [machine] : fleet.containersOn(machine.id));
      await sweepLeftovers(machine.id);
      await checkUpkeep(machine.id);
      notifyMachine(machine);
      return machineView(requireMachine(machine.id));
    },
    async removeGrant(actor, grantId, confirm) {
      const grant = requireGrant(grantId);
      if (roleOf(actor, grant.spaceId) === null) {
        throw refuse("access_gone");
      }
      managed(actor, grant.spaceId);
      refuseContainers(fleet.containersOnGrant(grant.id));
      const preview = previewOf(sessionsIn({ grantId }));
      confirmed(preview, grant.machineName, confirm);
      const left = await dropGrant(grant);
      notify(grant.spaceId, [grant.userId]);
      return { ...preview, leftovers: left ? [grant.machineName] : [] };
    },
    preview(actor, scope) {
      if ("grantId" in scope) {
        const grant = requireGrant(scope.grantId);
        if (roleOf(actor, grant.spaceId) === null) {
          throw refuse("access_gone");
        }
        managed(actor, grant.spaceId);
      } else if ("machineId" in scope) {
        removableMachine(actor, scope.machineId);
      } else if (!("spaceId" in scope)) {
        if (actor.kind !== "admin" && scope.userId !== actor.id) {
          throw refuse("admin_only", { name: "preview" }, { message: "only an admin can see this" });
        }
      } else if (actor.kind === "user" && scope.userId === actor.id) {
        visible(actor, scope.spaceId);
      } else {
        managed(actor, scope.spaceId);
      }
      return previewOf(sessionsIn(scope));
    },
    containerTargets(userId) {
      if (!isAdmin(userId)) {
        throw refuse("admin_makes_others");
      }
      return {
        people: users.list().map((user) => ({
          id: user.id,
          username: user.username,
          displayName: user.displayName,
        })),
        teams: spaces
          .ofUser(userId)
          .filter(
            ({ space, membership }) =>
              space.kind === "team" && membership.status === "active" && MANAGERS.has(membership.role),
          )
          .map(({ space }) => ({ id: space.id, name: space.name })),
      };
    },
    async createContainer(userId, input) {
      const pool = fleet.pool(input.poolId);
      const hostGrant = pool === null ? null : liveGrant(pool);
      if (pool === null || hostGrant === null || !mayUse(pool, userId)) {
        throw refuse("pool_closed");
      }
      const host = requireMachine(pool.machineId);
      if (gate.locked(host.id)) {
        throw refuse("incus_busy", { host: host.name });
      }
      if (
        !Number.isInteger(input.diskGb) ||
        input.diskGb < CONTAINER_DISK_GB.min ||
        input.diskGb > pool.maxDiskGb
      ) {
        throw refuse("disk_size", { min: CONTAINER_DISK_GB.min, max: pool.maxDiskGb });
      }
      let spaceId: string;
      let owner: string;
      let copyTokens: boolean;
      if ("userId" in input.target) {
        if (input.target.userId !== userId && !isAdmin(userId)) {
          throw refuse("admin_makes_for_person");
        }
        const target = users.get(input.target.userId);
        if (target === null) {
          throw refuse("person_gone");
        }
        spaceId = spaces.personal(target.id).id;
        owner = target.id;
        copyTokens = target.id === userId;
      } else {
        const space = managed(person(userId), input.target.spaceId);
        spaceId = space.id;
        owner = userId;
        copyTokens = space.kind === "personal";
      }
      let machine: Machine;
      try {
        machine = await fleet.addContainer({
          spaceId,
          name: input.name.trim(),
          hostGrantId: hostGrant.id,
          diskGb: input.diskGb,
          chargedTo: owner,
          limit: pool.perPerson,
        });
      } catch (error) {
        if (error instanceof MachineNameTaken) {
          throw refuse("container_name_taken", { name: input.name.trim() });
        }
        if (error instanceof PoolLimitReached) {
          throw refuse("pool_limit", { limit: pool.perPerson, host: host.name });
        }
        throw error instanceof HubError
          ? error
          : refuse("container_not_added", {}, error instanceof Error ? { message: error.message } : {});
      }
      if (spaces.membership(spaceId, owner)?.status !== "active") {
        await fleet.removeMachine(machine.id);
        throw refuse("space_gone");
      }
      const leave = gate.enter(host.id, host.name);
      track(provision(machine, owner, copyTokens).finally(leave));
      notifyMachine(machine);
      return machineView(machine);
    },
    async setPool(userId, input) {
      if (!isAdmin(userId)) {
        throw refuse("admin_sets_pool");
      }
      const machine = managedMachine(person(userId), input.machineId);
      if (machine.kind !== "host") {
        throw new HubError("invalid", "a container cannot hold containers");
      }
      const grant = fleet
        .grantsOn(machine.id)
        .find((entry) => entry.userId === userId && entry.osUser === INCUS_MANAGER && entry.incus !== null);
      if (grant === undefined) {
        throw refuse("no_incus_user", { name: machine.name, user: INCUS_MANAGER });
      }
      const pooled = twins(machine.id).find((other) => fleet.pool(other.id) !== null);
      if (pooled !== undefined) {
        throw refuse("same_machine_pooled", { name: machine.name, other: twinLabel(pooled) });
      }
      const riders = fleet.containersOn(machine.id).filter((container) => container.hostGrantId !== grant.id);
      if (riders.length > 0) {
        const through = fleet.grant(riders[0]?.hostGrantId ?? "")?.osUser ?? "?";
        throw refuse("pool_through_other", {
          name: machine.name,
          user: through,
          names: riders.map((container) => container.name).join(", "),
        });
      }
      await lookAgain(machine.id);
      const blockers = poolBlockers(machine.id);
      if (blockers.length > 0) {
        throw refuse("pool_blockers", {
          user: INCUS_MANAGER,
          names: blockers.join(", "),
          name: machine.name,
        });
      }
      if (
        !Number.isInteger(input.perPerson) ||
        input.perPerson < POOL_PER_PERSON.min ||
        input.perPerson > POOL_PER_PERSON.max
      ) {
        throw refuse("per_person_range", POOL_PER_PERSON);
      }
      if (
        !Number.isInteger(input.maxDiskGb) ||
        input.maxDiskGb < CONTAINER_DISK_GB.min ||
        input.maxDiskGb > CONTAINER_DISK_GB.max
      ) {
        throw refuse("disk_size", CONTAINER_DISK_GB);
      }
      const limits: PoolLimits = { maxCpus: input.maxCpus ?? null, maxMemGb: input.maxMemGb ?? null };
      const facts = fleet.facts(machine.id);
      const cores = Math.min(POOL_CPUS.max, facts?.cpus ?? POOL_CPUS.max);
      if (limits.maxCpus !== null && !within(limits.maxCpus, POOL_CPUS.min, cores)) {
        throw refuse("cpu_range", { min: POOL_CPUS.min, max: cores });
      }
      const memory = Math.min(
        POOL_MEM_GB.max,
        facts?.memTotal === null || facts?.memTotal === undefined
          ? POOL_MEM_GB.max
          : Math.max(POOL_MEM_GB.min, Math.ceil(facts.memTotal / 1024 ** 3)),
      );
      if (limits.maxMemGb !== null && !within(limits.maxMemGb, POOL_MEM_GB.min, memory)) {
        throw refuse("memory_range", { min: POOL_MEM_GB.min, max: memory });
      }
      const teamIds = input.openTo === "teams" ? [...new Set(input.teamIds)] : [];
      for (const teamId of teamIds) {
        if (spaces.get(teamId)?.kind !== "team") {
          throw refuse("team_gone");
        }
      }
      const leave = gate.enter(machine.id, machine.name);
      try {
        await gate.inTurn(machine.id, async () => {
          await isolate(grant.id, limits);
          fleet.setPool({
            machineId: machine.id,
            grantId: grant.id,
            openTo: input.openTo,
            teamIds,
            perPerson: input.perPerson,
            maxDiskGb: input.maxDiskGb,
            ...limits,
          });
        });
      } catch (error) {
        throw notIsolated(error, machine);
      } finally {
        leave();
      }
      const leaveImage = gate.enter(machine.id, machine.name);
      track(
        prepareImage(grant.id)
          .then(
            () => undefined,
            () => undefined,
          )
          .finally(leaveImage),
      );
      deps.emit.spacesChanged(users.list().map((user) => user.id));
      return machineView(requireMachine(machine.id));
    },
    async hostCheck(userId, machineId, task, way) {
      return hostJobs.check(hostable(userId, machineId, task), userId, task, way);
    },
    async hostRun(userId, input) {
      const machine = hostable(userId, input.machineId, input.task);
      if ((machine.isHubHost || input.task === "undo") && input.confirm !== machine.name) {
        throw refuse(input.task === "undo" ? "type_to_undo" : "hub_host_job", { name: machine.name });
      }
      if (
        input.task === "prepare" &&
        !within(input.roomGb ?? Number.NaN, PREPARE_ROOM_GB.min, PREPARE_ROOM_GB.max)
      ) {
        throw refuse("room_range", PREPARE_ROOM_GB);
      }
      if (input.task === "undo") {
        await sweepLeftovers(machine.id);
      }
      hostJobs.start(machine, userId, input);
      notifyMachine(machine);
      return machineView(requireMachine(machine.id));
    },
    upkeepDue(everyMs) {
      const before = deps.now() - everyMs;
      return fleet
        .machines()
        .filter(
          (machine) =>
            needsUpkeep(machine) &&
            ((upkeepOf(machine.id)?.checkedAt ?? 0) < before ||
              (fleet.hostsContainers(machine.id) &&
                [machine.id, ...fleet.sameHost(machine.id)]
                  .flatMap((id) => fleet.grantsOn(id))
                  .some(
                    (grant) => grant.power === null && grant.checkedAt !== null && !isAdmin(grant.userId),
                  ))),
        );
    },
    async checkUpkeep(machineId) {
      const machine = fleet.machine(machineId);
      if (machine === null) {
        return;
      }
      if (!gate.locked(machineId)) {
        await lookAgain(machineId);
        await refreshUsage(fleet.containersOn(machineId));
        await sweepLeftovers(machineId);
      }
      await checkUpkeep(machineId);
      notifyMachine(machine);
    },
    async resizeContainer(userId, machineId, diskGb) {
      const machine = managedMachine(person(userId), machineId);
      if (machine.kind !== "container" || machine.containerName === null || machine.hostGrantId === null) {
        throw new HubError("invalid", "only a container's disk can be changed here");
      }
      if (machine.state !== "ready") {
        throw refuse("container_not_ready");
      }
      const max = diskMax(machine) ?? CONTAINER_DISK_GB.min;
      if (!Number.isInteger(diskGb) || diskGb < CONTAINER_DISK_GB.min || diskGb > max) {
        throw refuse("disk_size", { min: CONTAINER_DISK_GB.min, max });
      }
      if (diskGb !== machine.diskGb) {
        const host = machine.parentId === null ? null : fleet.machine(machine.parentId);
        const leave = host === null ? null : gate.enter(host.id, host.name);
        const result = await fleet
          .transportFor(machine.hostGrantId)
          .exec(
            remoteCommand(RESIZE_SCRIPT, [machine.containerName, `${diskGb}GiB`, String(diskGb * 1024 ** 3)]),
            {
              timeoutMs: 60_000,
              maxOutputBytes: 4096,
            },
          )
          .catch(() => {
            throw refuse("container_host_away", { name: machine.name });
          })
          .finally(() => leave?.());
        const resized = result.code === 0 ? parseResize(result.stdout) : null;
        if (resized === null) {
          throw resizeRefused(result.code, result.stderr);
        }
        fleet.setDiskLimit(machine.id, diskGb);
        if (resized.used !== null) {
          fleet.setDiskUse(machine.id, resized.used);
        }
        notifyMachine(machine);
      }
      return machineView(requireMachine(machine.id));
    },
    stopPool(userId, machineId) {
      if (!isAdmin(userId)) {
        throw refuse("admin_stops_pool");
      }
      const machine = managedMachine(person(userId), machineId);
      fleet.dropPool(machine.id);
      deps.emit.spacesChanged(users.list().map((user) => user.id));
      return machineView(requireMachine(machine.id));
    },
    machineChanged(machineId) {
      const machine = fleet.machine(machineId);
      if (machine !== null) {
        notifyMachine(machine);
      }
    },
    async settled() {
      while (jobs.size > 0) {
        await Promise.all([...jobs]);
      }
    },
    personBlockers(userId) {
      const personalMachines = fleet.machines(spaces.personal(userId).id);
      return [
        ...new Set(
          [...hostedElsewhere(personalMachines), ...ridingOn(fleet.grantsOf(userId))].map(
            (machine) => machine.name,
          ),
        ),
      ];
    },
    overview() {
      return spaces.all().map((space) => ({
        space: { id: space.id, kind: space.kind, name: space.name },
        members: spaces.members(space.id).map(memberInfo),
        machines: fleet.machines(space.id).map((machine) => machineView(machine)),
      }));
    },
    async dropPerson(userId) {
      const leftovers: string[] = [];
      for (const { space, membership } of spaces.ofUser(userId)) {
        if (space.kind === "personal") {
          continue;
        }
        if (membership.status === "active" && membership.role === "owner" && ownerCount(space.id) <= 1) {
          const heir = spaces
            .members(space.id)
            .filter((member) => member.status === "active" && member.userId !== userId)
            .sort(
              (a, b) =>
                (a.role === "admin" ? 0 : 1) - (b.role === "admin" ? 0 : 1) ||
                (a.joinedAt ?? a.createdAt) - (b.joinedAt ?? b.createdAt),
            )[0];
          if (heir === undefined) {
            leftovers.push(...(await deleteSpace(space)));
            continue;
          }
          spaces.setRole(space.id, heir.userId, "owner");
        }
        leftovers.push(...(await dropMember(space.id, userId)));
        notify(space.id, [userId]);
      }
      const personal = spaces.personal(userId);
      leftovers.push(...fleet.leftoverNames(personal.id));
      leftovers.push(...(await dropMachines(fleet.machines(personal.id))));
      await fleet.dropIdentity(personal.id);
      spaces.forget(userId);
      return { leftovers };
    },
    machineOf(machineId) {
      return fleet.machine(machineId);
    },
    spaceOf(machineId) {
      const machine = fleet.machine(machineId);
      return machine === null ? null : spaces.get(machine.spaceId);
    },
  };
  return console;
}
