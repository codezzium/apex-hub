import { remoteCommand } from "@apex-hub/machine-scripts";
import { SshError, type Transport } from "@apex-hub/machine-ssh";
import {
  type ErrorDetail,
  type HostCheck,
  type HostJob,
  type HostTask,
  type HostUpkeep,
  HubError,
  INCUS_MANAGER,
  type RootWay,
  reasonDetail,
  refuse,
} from "@apex-hub/protocol";
import { type Fleet, type Grant, type Machine, machineRefusal } from "@apex-hub/server-fleet";
import { CONTAINER_IMAGE, incusNames } from "./containers";
import { exitReason, Failure, failWith, reasonOf } from "./failures";
import {
  checkResult,
  DETECT_SCRIPT,
  HOST_JOB_TIMEOUT_MS,
  hostDir,
  hostError,
  hostFailure,
  lostMembers,
  MEMBERS_SCRIPT,
  type Member,
  POLL_SCRIPT,
  parseDetect,
  parseMembers,
  parsePoll,
  parseSelfTest,
  parseUpkeep,
  pollExit,
  ROOT_SCRIPTS,
  SELFTEST_SCRIPT,
  SELFTEST_TIMEOUT_MS,
  START_SCRIPT,
  UPKEEP_SCRIPT,
  VERSION,
} from "./host-scripts";

export interface HostRequest {
  readonly task: HostTask;
  readonly way: RootWay;
  readonly roomGb?: number | undefined;
  readonly target?: string | undefined;
}

export interface HostJobsDeps {
  readonly fleet: Fleet;
  readonly isolate: (machine: Machine, grantId: string) => Promise<unknown>;
  readonly lock: (machine: Machine) => () => void;
  readonly finished: (machine: Machine, task: HostTask, ok: boolean) => Promise<void>;
  readonly dropManagers: (machine: Machine) => Promise<void>;
  readonly changed: (machineId: string) => void;
  readonly track: (job: Promise<void>) => void;
  readonly now?: () => number;
  readonly pollMs?: number;
}

export interface HostJobs {
  check(machine: Machine, adminId: string, task: HostTask, way: RootWay): Promise<HostCheck>;
  start(machine: Machine, adminId: string, request: HostRequest): void;
  readUpkeep(machine: Machine): Promise<HostUpkeep | null>;
  status(machineId: string): HostJob | null;
}

interface Channel {
  readonly user: string;
  readonly sudo: boolean;
}

const MAX_POLL_ERRORS = 40;
const DONE_SHOWN_MS = 10 * 60_000;
const FAR = 8 * 1024 * 1024;

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const textOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export function createHostJobs(deps: HostJobsDeps): HostJobs {
  const { fleet } = deps;
  const now = deps.now ?? Date.now;
  const pollMs = deps.pollMs ?? 2000;
  const jobs = new Map<string, HostJob>();
  const seenMembers = new Map<string, readonly Member[]>();

  const set = (machineId: string, patch: Partial<HostJob>): void => {
    const current = jobs.get(machineId);
    if (current !== undefined) {
      jobs.set(machineId, { ...current, ...patch });
      deps.changed(machineId);
    }
  };

  const ownGrant = (machine: Machine, adminId: string, grantId: string): Grant => {
    const grant = fleet.grant(grantId);
    if (
      grant === null ||
      grant.machineId !== machine.id ||
      grant.userId !== adminId ||
      grant.removedAt !== null ||
      grant.osUser === INCUS_MANAGER
    ) {
      throw refuse("no_own_access");
    }
    return grant;
  };

  const channelOf = (machine: Machine, adminId: string, way: RootWay): Channel | null => {
    if (way.kind === "root") {
      return { user: "root", sudo: false };
    }
    if (way.kind === "sudo") {
      return { user: ownGrant(machine, adminId, way.grantId).osUser, sudo: true };
    }
    return null;
  };

  const managers = (machine: Machine): Grant[] => {
    const pool = fleet.pool(machine.id);
    return fleet
      .grantsOn(machine.id)
      .filter((grant) => grant.osUser === INCUS_MANAGER)
      .sort((a, b) => Number(b.id === pool?.grantId) - Number(a.id === pool?.grantId));
  };

  const looker = (machine: Machine, adminId: string, way: RootWay): string | null => {
    const channel = channelOf(machine, adminId, way);
    if (channel !== null) {
      return channel.user;
    }
    const grants = fleet.grantsOn(machine.id);
    return (
      grants.find((grant) => grant.userId === adminId && grant.osUser !== INCUS_MANAGER)?.osUser ??
      managers(machine)[0]?.osUser ??
      null
    );
  };

  const exec = (
    transport: Transport,
    script: string,
    args: readonly string[],
    options: {
      readonly sudo?: boolean;
      readonly stdin?: string;
      readonly timeoutMs: number;
      readonly maxOutputBytes?: number;
    },
  ) => {
    const command = remoteCommand(script, args);
    return transport.exec(options.sudo === true ? `sudo -n ${command}` : command, {
      timeoutMs: options.timeoutMs,
      maxOutputBytes: options.maxOutputBytes ?? 64 * 1024,
      ...(options.stdin === undefined ? {} : { stdin: options.stdin }),
    });
  };

  const upkeepThrough = async (transport: Transport): Promise<HostUpkeep | null> => {
    const result = await exec(transport, UPKEEP_SCRIPT, [fleet.hubId], {
      timeoutMs: 60_000,
      maxOutputBytes: 16 * 1024,
    });
    return result.code === 0 ? parseUpkeep(result.stdout, now()) : null;
  };

  const members = async (grantId: string): Promise<Member[]> => {
    const result = await exec(fleet.transportFor(grantId), MEMBERS_SCRIPT, [], {
      timeoutMs: 90_000,
      maxOutputBytes: FAR,
    });
    const found = result.code === 0 ? parseMembers(result.stdout, fleet.hubId) : null;
    if (found === null) {
      throw hostError(result.code, result.stderr || "the hub could not list its containers");
    }
    return found;
  };

  const rootPhase = async (
    machine: Machine,
    channel: Channel,
    task: HostTask,
    args: readonly string[],
  ): Promise<void> => {
    const dir = hostDir(fleet.hubId);
    let transport = await fleet.open(machine.id, channel.user);
    try {
      const started = await exec(transport, START_SCRIPT, [dir, task, fleet.hubId, ...args], {
        sudo: channel.sudo,
        stdin: ROOT_SCRIPTS[task],
        timeoutMs: 60_000,
      });
      if (started.code !== 0 || !/^(started|attached)$/m.test(started.stdout)) {
        throw hostError(started.code ?? 59, started.stderr);
      }
      const deadline = now() + HOST_JOB_TIMEOUT_MS;
      let errors = 0;
      for (let round = 0; now() < deadline; round++) {
        if (round > 0) {
          await sleep(pollMs);
        }
        let polled: Awaited<ReturnType<typeof exec>>;
        try {
          polled = await exec(transport, POLL_SCRIPT, [dir], { sudo: channel.sudo, timeoutMs: 30_000 });
        } catch {
          errors += 1;
          if (errors > MAX_POLL_ERRORS) {
            throw failWith("host_lost");
          }
          await transport.close().catch(() => undefined);
          transport = await fleet.open(machine.id, channel.user);
          continue;
        }
        const state = polled.code === 0 ? parsePoll(polled.stdout) : null;
        if (state === null) {
          errors += 1;
          if (errors > MAX_POLL_ERRORS) {
            throw hostError(polled.code, polled.stderr);
          }
          continue;
        }
        errors = 0;
        if (state.task !== null && state.task !== task) {
          throw failWith("host_other_job", { task: state.task, name: machine.name });
        }
        set(machine.id, { steps: state.steps });
        if (state.state === "running") {
          continue;
        }
        if (!state.ok) {
          throw new Failure(state.error, exitReason("host", pollExit(polled.stdout), state.error));
        }
        return;
      }
      throw failWith("host_too_long");
    } finally {
      await transport.close().catch(() => undefined);
    }
  };

  const managerGrant = async (machine: Machine, adminId: string, task: HostTask): Promise<Grant> => {
    const seen = await fleet.probe(machine.id, INCUS_MANAGER);
    if (seen.state !== "ok") {
      throw seen.state === "auth_failed"
        ? failWith("host_no_manager", { name: machine.name })
        : new Failure(
            `the hub cannot reach ${machine.name} as ${INCUS_MANAGER}: ${"message" in seen ? seen.message : seen.state}`,
            reasonDetail("host_manager_away", { name: machine.name }),
          );
    }
    const known = managers(machine);
    const existing = task === "prepare" ? known.find((grant) => grant.userId === adminId) : known[0];
    const grant =
      existing ?? fleet.addGrant({ userId: adminId, machineId: machine.id, osUser: INCUS_MANAGER });
    const found = await fleet.inspect(grant.id, true);
    if (found?.incus === null || found?.incus === undefined) {
      if (existing === undefined) {
        await fleet.removeGrant(grant.id);
      }
      throw failWith("host_manager_no_incus", { name: machine.name });
    }
    await fleet.closeGrant(grant.id);
    return grant;
  };

  const selfTest = async (machine: Machine, grant: Grant): Promise<void> => {
    const names = incusNames(fleet.hubId);
    const result = await exec(
      fleet.transportFor(grant.id),
      SELFTEST_SCRIPT,
      [`ah-${fleet.hubId}-selftest`, names.profile, names.network, CONTAINER_IMAGE],
      { timeoutMs: SELFTEST_TIMEOUT_MS, maxOutputBytes: 16 * 1024 },
    );
    const test = result.code === 0 ? parseSelfTest(result.stdout) : null;
    if (test === null) {
      throw hostError(result.code, result.stderr);
    }
    set(machine.id, { checks: [...(jobs.get(machine.id)?.checks ?? []), ...test.checks] });
    if (!test.ok) {
      const failed = test.checks.filter((check) => !check.ok).map((check) => check.name);
      throw failWith("host_self_test", { names: failed.join(", ") || "too few checks ran" });
    }
  };

  const containersAt = (machineId: string): Machine[] =>
    [machineId, ...fleet.sameHost(machineId)].flatMap((id) => fleet.containersOn(id));

  const nameOf = (containerName: string, machineId: string): string =>
    containersAt(machineId).find((container) => container.containerName === containerName)?.name ??
    containerName;

  const compareMembers = async (machine: Machine, grant: Grant, seen: readonly Member[]): Promise<void> => {
    const after = await members(grant.id);
    const kept = new Set(containersAt(machine.id).map((container) => container.containerName));
    const before = seen.filter((member) => kept.has(member.name));
    const lost = lostMembers(before, after);
    set(machine.id, { checks: [{ name: `members ${before.length}`, ok: lost.length === 0 }] });
    if (lost.length > 0) {
      throw failWith("host_members_changed", {
        names: lost.map((name) => nameOf(name, machine.id)).join(", "),
      });
    }
  };

  const undone = async (machine: Machine): Promise<void> => {
    const seen = await fleet.probe(machine.id, INCUS_MANAGER);
    if (seen.state === "ok") {
      throw failWith("host_manager_stays", { name: machine.name });
    }
    if (seen.state !== "auth_failed") {
      throw new Failure(
        `the hub cannot reach ${machine.name}: ${"message" in seen ? seen.message : seen.state}`,
        reasonDetail("host_manager_away", { name: machine.name }),
      );
    }
    await deps.dropManagers(machine);
  };

  const steps = async (machine: Machine, adminId: string, request: HostRequest): Promise<void> => {
    const { task } = request;
    const channel = channelOf(machine, adminId, request.way);
    const current = managers(machine).find((grant) => grant.incus !== null);
    if (task === "update" && channel !== null && current !== undefined) {
      seenMembers.set(machine.id, await members(current.id));
    }
    if (channel !== null) {
      const key = (await fleet.identity(machine.spaceId)).publicKey.trim();
      const args = {
        prepare: [key, String(request.roomGb ?? 0)],
        update: [request.target ?? ""],
        undo: [],
      }[task];
      await rootPhase(machine, channel, task, args);
    }
    if (task === "undo") {
      set(machine.id, { phase: "cleanup" });
      await undone(machine);
      return;
    }
    set(machine.id, { phase: "access" });
    const grant = await managerGrant(machine, adminId, task);
    set(machine.id, { phase: "network" });
    await deps.isolate(machine, grant.id);
    if (task === "update") {
      set(machine.id, { phase: "members" });
      const before = seenMembers.get(machine.id) ?? [];
      seenMembers.delete(machine.id);
      if (before.length > 0) {
        await compareMembers(machine, grant, before);
      }
    }
    set(machine.id, { phase: "selftest" });
    await selfTest(machine, grant);
  };

  const job = async (
    machine: Machine,
    adminId: string,
    request: HostRequest,
    unlock: () => void,
  ): Promise<void> => {
    let error: string | null = null;
    let reason: ErrorDetail | undefined;
    try {
      await steps(machine, adminId, request);
    } catch (problem) {
      error = textOf(problem);
      reason =
        reasonOf(problem) ??
        (problem instanceof SshError
          ? machineRefusal(problem, { machine: machine.name, user: "root" }).detail
          : exitReason("host", null, error));
    }
    unlock();
    await deps.finished(machine, request.task, error === null).catch(() => undefined);
    set(machine.id, {
      state: error === null ? "done" : "failed",
      error,
      ...(reason === undefined ? {} : { reason }),
      at: now(),
    });
  };

  return {
    async check(machine, adminId, task, way) {
      const publicKey = (await fleet.identity(machine.spaceId)).publicKey.trim();
      const base = {
        task,
        way: way.kind,
        hubId: fleet.hubId,
        publicKey,
        containers: containersAt(machine.id).map((container) => container.name),
      };
      const user = looker(machine, adminId, way);
      if (user === null) {
        return checkResult({ ...base, access: "none", detected: null, upkeep: null });
      }
      let transport: Transport | null = null;
      try {
        transport = await fleet.open(machine.id, user);
        const result = await exec(transport, DETECT_SCRIPT, [fleet.hubId], {
          timeoutMs: 30_000,
          maxOutputBytes: 16 * 1024,
        });
        const detected = result.code === 0 ? parseDetect(result.stdout) : null;
        if (detected === null && result.code !== 0 && result.stderr.trim() === "") {
          throw refuse("tool_exit_code", { code: result.code ?? "?" });
        }
        if (detected === null) {
          throw refuse("check_unanswered", {
            name: machine.name,
            detail: hostFailure(result.code, result.stderr),
          });
        }
        const upkeep = task === "update" ? await upkeepThrough(transport) : null;
        const manager = managers(machine).find((grant) => grant.incus !== null);
        if (task === "update" && manager !== undefined) {
          seenMembers.set(machine.id, await members(manager.id));
        }
        return checkResult({ ...base, access: "ok", detected, upkeep });
      } catch (error) {
        if (error instanceof SshError && error.code === "auth_failed") {
          return checkResult({ ...base, access: "denied", detected: null, upkeep: null });
        }
        if (error instanceof SshError && (error.code === "unreachable" || error.code === "timeout")) {
          return checkResult({ ...base, access: "unreachable", detected: null, upkeep: null });
        }
        if (error instanceof HubError || !(error instanceof Error)) {
          throw error;
        }
        throw refuse("check_failed", { detail: error.message }, { message: error.message });
      } finally {
        await transport?.close().catch(() => undefined);
      }
    },
    start(machine, adminId, request) {
      if (jobs.get(machine.id)?.state === "running") {
        throw refuse("job_running", { host: machine.name });
      }
      if (request.task === "update" && !VERSION.test(request.target ?? "")) {
        throw refuse("check_first");
      }
      channelOf(machine, adminId, request.way);
      const unlock = deps.lock(machine);
      jobs.set(machine.id, {
        task: request.task,
        state: "running",
        phase: request.way.kind !== "manual" ? "root" : request.task === "undo" ? "cleanup" : "access",
        steps: [],
        checks: [],
        error: null,
        at: now(),
      });
      deps.track(job(machine, adminId, request, unlock));
    },
    async readUpkeep(machine) {
      const grants = fleet.grantsOn(machine.id);
      const grant = managers(machine)[0] ?? grants[0];
      if (grant === undefined) {
        return null;
      }
      const transport = await fleet.open(machine.id, grant.osUser);
      try {
        return await upkeepThrough(transport);
      } catch {
        return null;
      } finally {
        await transport.close().catch(() => undefined);
      }
    },
    status(machineId) {
      const status = jobs.get(machineId) ?? null;
      if (status?.state !== "done") {
        return status;
      }
      const current =
        status.task === "prepare"
          ? fleet.grantsOn(machineId).some((grant) => grant.osUser === INCUS_MANAGER && grant.incus !== null)
          : now() - status.at < DONE_SHOWN_MS;
      return current ? status : null;
    },
  };
}
