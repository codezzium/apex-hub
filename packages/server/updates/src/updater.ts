import { LOCAL_BIN, readClaudeVersion, remoteCommand } from "@apex-hub/machine-scripts";
import { type ClaudeUpdateResult, type ErrorDetail, reasonDetail, refuse } from "@apex-hub/protocol";
import { type Fleet, type Grant, type Machine, machineRefusal } from "@apex-hub/server-fleet";
import { type Logger, type ServiceKey, serviceKey } from "@apex-hub/server-kernel";

export const CLAUDE_RELEASES_URL = "https://downloads.claude.ai/claude-code-releases";

const VERSION = /^(\d+)\.(\d+)\.(\d+)(?:[-+][0-9A-Za-z.-]+)?$/;
const READ_TIMEOUT_MS = 20_000;
const UPDATE_TIMEOUT_MS = 10 * 60_000;
const MESSAGE_LIMIT = 300;
const ROUND_WORKERS = 4;
const WORKERS_EACH = 2;
const SILENT_TRIES = 3;
const OWNER_ROUND_MS = 15 * 60_000;
const LATEST_FRESH_MS = 5 * 60_000;
const RETRY_WAIT_MS = 60_000;
const ANSI = new RegExp(`${String.fromCharCode(27)}\\[[0-9;?]*[A-Za-z]`, "g");

export type TargetState = "current" | "updating" | "updated" | "behind" | "failed" | "unreachable";

export interface TargetStatus {
  readonly machineId: string;
  readonly machineName: string;
  readonly osUser: string;
  readonly grantIds: readonly string[];
  readonly from: string | null;
  readonly to: string;
  readonly state: TargetState;
  readonly message: string | null;
  readonly reason?: ErrorDetail;
  readonly at: number;
}

export interface UpdaterStatus {
  readonly latest: string | null;
  readonly checkedAt: number | null;
  readonly error: string | null;
  readonly running: boolean;
  readonly targets: readonly TargetStatus[];
}

export interface ClaudeUpdater {
  round(options?: { readonly force?: boolean }): Promise<void>;
  status(): UpdaterStatus;
  stateOf(grantId: string): TargetStatus | null;
  updateGrant(grantId: string): Promise<ClaudeUpdateResult>;
}

export const CLAUDE_UPDATES: ServiceKey<ClaudeUpdater> = serviceKey<ClaudeUpdater>("updates", "claude");

export interface UpdaterDeps {
  readonly fleet: Pick<
    Fleet,
    "machines" | "machine" | "grant" | "grantsOn" | "transportFor" | "recordClaude"
  >;
  readonly command: () => readonly string[];
  readonly latest: () => Promise<string>;
  readonly now: () => number;
  readonly log: Logger;
  readonly changed: (grants: readonly Grant[]) => void;
}

export function parseVersion(text: string): readonly [number, number, number] | null {
  const match = VERSION.exec(text.trim());
  if (match === null) {
    return null;
  }
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

export function compareVersions(left: string, right: string): number | null {
  const a = parseVersion(left);
  const b = parseVersion(right);
  if (a === null || b === null) {
    return null;
  }
  for (let index = 0; index < 3; index++) {
    const difference = (a[index] ?? 0) - (b[index] ?? 0);
    if (difference !== 0) {
      return Math.sign(difference);
    }
  }
  return 0;
}

export type ReleaseFetcher = (url: string, init: RequestInit) => Promise<Response>;

export async function fetchLatestClaude(
  url = `${CLAUDE_RELEASES_URL}/latest`,
  fetcher: ReleaseFetcher = fetch,
): Promise<string> {
  const response = await fetcher(url, { signal: AbortSignal.timeout(15_000) });
  if (!response.ok) {
    throw new Error(`the release check answered ${response.status}`);
  }
  const text = (await response.text()).trim();
  if (parseVersion(text) === null) {
    throw new Error("the release check did not answer with a version");
  }
  return text;
}

function lastLine(text: string): string | null {
  const lines = text
    .replace(ANSI, "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  const line = lines.at(-1);
  return line === undefined ? null : line.slice(0, MESSAGE_LIMIT);
}

function messageOf(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).slice(0, MESSAGE_LIMIT);
}

const missingClaude = (machine: string, user: string, to: string): ClaudeUpdateResult => ({
  state: "missing",
  from: null,
  to,
  message: null,
  reason: reasonDetail("claude_missing", { machine, user }),
});

export function createClaudeUpdater(deps: UpdaterDeps): ClaudeUpdater {
  const { fleet, log } = deps;
  const targets = new Map<string, TargetStatus>();
  const attempted = new Map<string, string>();
  let latest: string | null = null;
  let checkedAt: number | null = null;
  let error: string | null = null;
  let active: Promise<void> | null = null;
  let again = false;
  let pendingForce = false;
  const busy = new Map<string, Promise<ClaudeUpdateResult | null>>();
  const triedAt = new Map<string, number>();
  const silent = new Map<string, number>();

  const alone = (
    key: string,
    job: () => Promise<ClaudeUpdateResult | null>,
  ): Promise<ClaudeUpdateResult | null> => {
    const running = job().finally(() => busy.delete(key));
    busy.set(key, running);
    return running;
  };

  const keyOf = (machineId: string, osUser: string): string => `${machineId}\u0000${osUser}`;

  const set = (status: TargetStatus): ClaudeUpdateResult => {
    targets.set(keyOf(status.machineId, status.osUser), status);
    return {
      state: status.state === "updating" ? "failed" : status.state,
      from: status.from,
      to: status.to,
      message: status.message,
      ...(status.reason === undefined ? {} : { reason: status.reason }),
    };
  };

  const run = (grantId: string, argument: string, timeoutMs: number) =>
    fleet
      .transportFor(grantId)
      .exec(remoteCommand(`${LOCAL_BIN}\nexec "$@" ${argument}`, [...deps.command()]), {
        timeoutMs,
        maxOutputBytes: 256 * 1024,
      });

  const readVersion = async (grantId: string): Promise<string | null> => {
    const result = await run(grantId, "--version", READ_TIMEOUT_MS);
    return result.code === 0 ? readClaudeVersion(result.stdout) : null;
  };

  const record = (group: readonly Grant[], version: string): void => {
    for (const grant of group) {
      fleet.recordClaude(grant.id, version);
    }
  };

  const updateGroup = async (
    machineName: string,
    group: readonly Grant[],
    target: string,
    force: boolean,
    explicit = false,
  ): Promise<ClaudeUpdateResult | null> => {
    const first = group[0];
    if (first === undefined) {
      return null;
    }
    const key = keyOf(first.machineId, first.osUser);
    const base = {
      machineId: first.machineId,
      machineName,
      osUser: first.osUser,
      grantIds: group.map((grant) => grant.id),
      to: target,
    };
    const recorded = group.find((grant) => grant.claudeVersion !== null)?.claudeVersion ?? null;
    if (!explicit) {
      if (recorded === null) {
        return null;
      }
      if ((compareVersions(recorded, target) ?? -1) >= 0) {
        return set({ ...base, from: recorded, state: "current", message: null, at: deps.now() });
      }
      if (!force && attempted.get(key) === target) {
        return null;
      }
    }
    let live: string | null;
    try {
      live = await readVersion(first.id);
    } catch (failure) {
      const reason = machineRefusal(failure, { machine: machineName, user: first.osUser }).detail;
      return set({
        ...base,
        from: recorded,
        state: "unreachable",
        message: messageOf(failure),
        ...(reason === undefined ? {} : { reason }),
        at: deps.now(),
      });
    }
    if (live === null) {
      return explicit ? missingClaude(machineName, first.osUser, target) : null;
    }
    if ((compareVersions(live, target) ?? -1) >= 0) {
      record(group, live);
      const result = set({ ...base, from: live, state: "current", message: null, at: deps.now() });
      deps.changed(group);
      return result;
    }
    set({ ...base, from: live, state: "updating", message: null, at: deps.now() });
    deps.changed(group);
    attempted.set(key, target);
    let output: string | null = null;
    let failed: string | null = null;
    let why: ErrorDetail | undefined;
    try {
      const result = await run(first.id, "update", UPDATE_TIMEOUT_MS);
      output = lastLine(`${result.stdout}\n${result.stderr}`);
      if (result.code !== 0) {
        failed = lastLine(result.stderr) ?? output;
        why =
          failed === null
            ? reasonDetail("tool_exit_code", { code: result.code ?? "?" })
            : reasonDetail("update_failed_text", { detail: failed });
        failed ??= `claude update exited with ${String(result.code)}`;
      }
    } catch (failure) {
      failed = messageOf(failure);
      why = machineRefusal(failure, { machine: machineName, user: first.osUser }).detail;
    }
    const after = await readVersion(first.id).catch(() => null);
    if (after !== null) {
      silent.delete(key);
      record(group, after);
    }
    let result: ClaudeUpdateResult;
    if (failed !== null) {
      result = set({
        ...base,
        from: live,
        state: "failed",
        message: failed,
        ...(why === undefined ? {} : { reason: why }),
        at: deps.now(),
      });
      log.warn("claude update failed", { machineId: first.machineId, osUser: first.osUser, target });
    } else if (after === null) {
      const tries = (silent.get(key) ?? 0) + 1;
      silent.set(key, tries);
      if (tries < SILENT_TRIES) {
        attempted.delete(key);
      }
      result = set({
        ...base,
        from: live,
        state: "failed",
        message: "claude did not answer after the update",
        reason: reasonDetail("update_no_answer"),
        at: deps.now(),
      });
    } else if ((compareVersions(after, target) ?? -1) < 0) {
      result = set({ ...base, from: after, state: "behind", message: output, at: deps.now() });
    } else {
      result = set({ ...base, from: live, state: "updated", message: null, at: deps.now() });
      log.info("claude updated", { machineId: first.machineId, osUser: first.osUser, from: live, to: after });
    }
    deps.changed(group);
    return result;
  };

  const readLatest = async (): Promise<string | null> => {
    try {
      const target = await deps.latest();
      latest = target;
      checkedAt = deps.now();
      error = null;
      return target;
    } catch (failure) {
      checkedAt = deps.now();
      error = messageOf(failure);
      log.warn("cannot read the latest claude version", { error: error });
      return null;
    }
  };

  const recentLatest = async (): Promise<string | null> =>
    latest !== null && error === null && checkedAt !== null && deps.now() - checkedAt < LATEST_FRESH_MS
      ? latest
      : readLatest();

  const once = async (force: boolean): Promise<void> => {
    const target = await readLatest();
    if (target === null) {
      return;
    }
    const seen = new Set<string>();
    const queue: { readonly machine: Machine; readonly key: string; readonly group: readonly Grant[] }[] = [];
    for (const machine of fleet.machines()) {
      if (machine.state !== "ready") {
        continue;
      }
      const byUser = new Map<string, Grant[]>();
      for (const grant of fleet.grantsOn(machine.id)) {
        if (grant.removedAt === null) {
          byUser.set(grant.osUser, [...(byUser.get(grant.osUser) ?? []), grant]);
        }
      }
      for (const [osUser, group] of byUser) {
        const key = keyOf(machine.id, osUser);
        seen.add(key);
        queue.push({ machine, key, group });
      }
    }
    const working = new Map<string, number>();
    const spent = new Map<string, number>();
    const ownerOf = (group: readonly Grant[]): string => group[0]?.userId ?? "";
    let freed = Promise.withResolvers<void>();
    const work = async (): Promise<void> => {
      while (queue.length > 0) {
        const at = queue.findIndex(({ group }) => (working.get(ownerOf(group)) ?? 0) < WORKERS_EACH);
        const [next] = at < 0 ? [] : queue.splice(at, 1);
        if (next === undefined) {
          await freed.promise;
          continue;
        }
        const { machine, key, group } = next;
        if (busy.has(key)) {
          continue;
        }
        const owner = ownerOf(group);
        if ((spent.get(owner) ?? 0) >= OWNER_ROUND_MS) {
          continue;
        }
        const since = deps.now();
        working.set(owner, (working.get(owner) ?? 0) + 1);
        try {
          await alone(key, () => updateGroup(machine.name, group, target, force));
        } catch (failure) {
          log.error("claude update round failed for a machine", { machineId: machine.id, error: failure });
        }
        spent.set(owner, (spent.get(owner) ?? 0) + deps.now() - since);
        working.set(owner, (working.get(owner) ?? 1) - 1);
        freed.resolve();
        freed = Promise.withResolvers<void>();
      }
    };
    await Promise.all(Array.from({ length: ROUND_WORKERS }, work));
    for (const key of [...targets.keys()]) {
      if (!seen.has(key)) {
        targets.delete(key);
        silent.delete(key);
        attempted.delete(key);
        triedAt.delete(key);
      }
    }
  };

  return {
    round(options = {}) {
      if (options.force === true) {
        pendingForce = true;
      }
      if (active !== null) {
        again = again || options.force === true;
        return active;
      }
      const current = (async () => {
        do {
          again = false;
          const force = pendingForce;
          pendingForce = false;
          await once(force);
        } while (again);
      })().finally(() => {
        active = null;
      });
      active = current;
      return current;
    },
    status() {
      return {
        latest,
        checkedAt,
        error,
        running: active !== null,
        targets: [...targets.values()].sort(
          (a, b) => a.machineName.localeCompare(b.machineName) || a.osUser.localeCompare(b.osUser),
        ),
      };
    },
    async updateGrant(grantId) {
      const grant = fleet.grant(grantId);
      const machine = grant === null ? null : fleet.machine(grant.machineId);
      if (grant === null || grant.removedAt !== null || machine === null) {
        throw refuse("access_gone");
      }
      if (machine.state !== "ready") {
        throw refuse("machine_not_ready", { name: machine.name });
      }
      const key = keyOf(machine.id, grant.osUser);
      for (let running = busy.get(key); running !== undefined; running = busy.get(key)) {
        const result = await running.catch(() => null);
        if (result !== null) {
          return result;
        }
      }
      const tried = triedAt.get(key);
      if (tried !== undefined && deps.now() - tried < RETRY_WAIT_MS) {
        throw refuse("update_tried");
      }
      const result = await alone(key, async () => {
        const target = await recentLatest();
        if (target === null) {
          throw refuse("no_latest_version", { detail: error ?? "" });
        }
        const group = fleet
          .grantsOn(machine.id)
          .filter((entry) => entry.removedAt === null && entry.osUser === grant.osUser);
        return (
          (await updateGroup(machine.name, group, target, true, true)) ??
          missingClaude(machine.name, grant.osUser, target)
        );
      });
      if (result === null) {
        throw refuse("unexpected");
      }
      if (result.state === "failed" || result.state === "behind" || result.state === "unreachable") {
        triedAt.set(key, deps.now());
      } else {
        triedAt.delete(key);
      }
      return result;
    },
    stateOf(grantId) {
      for (const status of targets.values()) {
        if (status.grantIds.includes(grantId)) {
          return status;
        }
      }
      return null;
    },
  };
}
