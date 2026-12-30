import { randomBytes } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  isOldClaude,
  LEAST_CLAUDE,
  LOCAL_BIN,
  readClaudeVersion,
  remoteCommand,
} from "@apex-hub/machine-scripts";
import {
  type ConnectionState,
  ensureIdentity,
  type HopRef,
  type HubIdentity,
  hopKey,
  IDENTITY_FILE,
  isValidAlias,
  isValidHost,
  isValidUser,
  type JumpSpec,
  MachineConnection,
  type PinnedKey,
  type PresentedKey,
  parseJumpSpec,
  relayTransport,
  renderHostBlock,
  SshError,
  type Transport,
} from "@apex-hub/machine-ssh";
import { type ErrorDetail, INCUS_MANAGER, reasonDetail, refuse } from "@apex-hub/protocol";
import { newId, type ServiceKey, serviceKey } from "@apex-hub/server-kernel";
import type { HubStore } from "@apex-hub/server-store";
import { gatedTransport } from "./gate";
import { machineRefusal, probeReason } from "./reasons";
import { VeiledError, veiledTransport } from "./veil";

export type MachineState = "creating" | "ready" | "failed";

export interface Machine {
  readonly id: string;
  readonly spaceId: string;
  readonly name: string;
  readonly sshAlias: string;
  readonly hostName: string | null;
  readonly port: number | null;
  readonly proxyJump: readonly string[];
  readonly isHubHost: boolean;
  readonly createdAt: number;
  readonly kind: "host" | "container";
  readonly parentId: string | null;
  readonly hostGrantId: string | null;
  readonly containerName: string | null;
  readonly diskGb: number | null;
  readonly diskUsed: number | null;
  readonly diskUsedAt: number | null;
  readonly state: MachineState;
  readonly stateNote: string | null;
  readonly chargedTo: string | null;
}

export type PoolOpenTo = "everyone" | "teams";

export interface Pool {
  readonly machineId: string;
  readonly grantId: string;
  readonly openTo: PoolOpenTo;
  readonly teamIds: readonly string[];
  readonly perPerson: number;
  readonly maxDiskGb: number;
  readonly maxCpus: number | null;
  readonly maxMemGb: number | null;
  readonly updatedAt: number;
}

export interface PoolInput {
  readonly machineId: string;
  readonly grantId: string;
  readonly openTo: PoolOpenTo;
  readonly teamIds: readonly string[];
  readonly perPerson: number;
  readonly maxDiskGb: number;
  readonly maxCpus: number | null;
  readonly maxMemGb: number | null;
}

export interface MachineFacts {
  readonly checkedAt: number;
  readonly cpus: number | null;
  readonly memTotal: number | null;
  readonly memFree: number | null;
  readonly diskTotal: number | null;
  readonly diskFree: number | null;
  readonly poolTotal: number | null;
  readonly poolFree: number | null;
}

export type UserPower = "plain" | "strong";

export interface Inspection {
  readonly facts: MachineFacts;
  readonly incus: string | null;
  readonly power: UserPower | null;
}

export interface AddContainerInput {
  readonly spaceId: string;
  readonly name: string;
  readonly hostGrantId: string;
  readonly diskGb: number;
  readonly chargedTo?: string;
  readonly limit?: number;
}

export interface Route {
  readonly port: number | null;
  readonly proxyJump: readonly string[];
}

const REFUSAL_PAUSE_MS = 20_000;
const KEY_REFUSED_PAUSE_MS = 10 * 60_000;

function keyRefuser(error: unknown): HopRef | null {
  if (error instanceof VeiledError) {
    return keyRefuser(error.cause);
  }
  return error instanceof SshError && error.code === "auth_failed" ? (error.hop ?? null) : null;
}

const NO_ROUTE: Route = { port: null, proxyJump: [] };

interface Trial {
  readonly configPath: string;
  readonly pins: (hop: HopRef) => readonly PinnedKey[] | undefined;
  readonly used: ReadonlySet<string>;
  readonly accepted: Map<string, { readonly key: PresentedKey; readonly own: boolean }>;
}

const HOST_BLOCK =
  /^Host \S+\n(?: {2}(?:HostName|Port|User|ProxyJump|IdentityFile|IdentitiesOnly|BatchMode) [^\s][^\n]*\n)+$/;

export function routeOf(block: string): Route {
  const port = /^\s*Port\s+(\d{1,5})\s*$/m.exec(block)?.[1];
  const jumps = /^\s*ProxyJump\s+(\S+)\s*$/m.exec(block)?.[1];
  return {
    port: port === undefined ? null : Number(port),
    proxyJump: jumps === undefined ? [] : jumps.split(",").filter((hop) => hop !== ""),
  };
}

export interface Grant {
  readonly id: string;
  readonly userId: string;
  readonly machineId: string;
  readonly spaceId: string;
  readonly machineName: string;
  readonly osUser: string;
  readonly kind: "direct" | "container";
  readonly removedAt: number | null;
  readonly claudeVersion: string | null;
  readonly checkedAt: number | null;
  readonly incus: string | null;
  readonly power: UserPower | null;
}

export type ProbeResult =
  | { readonly state: "ok" }
  | {
      readonly state: "host_key" | "host_key_changed";
      readonly hop: string;
      readonly hopName: string;
      readonly own: boolean;
      readonly jump: boolean;
      readonly presented: { readonly type: string; readonly fingerprint: string; readonly key: string };
    }
  | {
      readonly state: "auth_failed" | "unreachable" | "error";
      readonly message: string;
      readonly reason?: ErrorDetail;
    };

export interface ConnectTarget {
  readonly machineId: string;
  readonly alias: string;
  readonly user: string;
  readonly configPath: string;
  readonly pins: (hop: HopRef) => readonly PinnedKey[];
}

export interface LinkChange {
  readonly grantId: string;
  readonly machineId: string;
  readonly up: boolean;
}

export type LinkWatcher = (change: LinkChange) => void;

export type Connector = (target: ConnectTarget) => Transport;

export interface AddMachineInput {
  readonly spaceId: string;
  readonly name: string;
  readonly hostName: string;
  readonly port?: number;
  readonly proxyJump?: readonly string[];
}

export type MachineAddress = Pick<AddMachineInput, "hostName" | "port" | "proxyJump">;

export interface Moved {
  readonly result: ProbeResult;
  readonly otherComputer: boolean;
}

export interface Fleet {
  readonly hubId: string;
  readonly sshDir: string;
  identity(spaceId: string): Promise<HubIdentity>;
  dropIdentity(spaceId: string): Promise<void>;
  addMachine(input: AddMachineInput): Promise<Machine>;
  checkName(spaceId: string, name: string, machineId?: string): void;
  renameMachine(machineId: string, name: string): Machine;
  moveMachine(
    machineId: string,
    address: MachineAddress,
    user: string,
    trusted: readonly string[],
  ): Promise<Moved>;
  machine(id: string): Machine | null;
  pinHostKey(
    machineId: string,
    hop: string,
    key: { readonly type: string; readonly fingerprint: string; readonly key: string },
    own?: boolean,
  ): void;
  replaceHostKey(
    machineId: string,
    hop: string,
    key: { readonly type: string; readonly fingerprint: string; readonly key: string },
    own?: boolean,
  ): void;
  look(machineId: string, osUser: string): Promise<Inspection | null>;
  recordLook(grantId: string, found: Inspection): void;
  recordPower(grantId: string, power: UserPower): void;
  hostsContainers(machineId: string): boolean;
  leftoverNames(spaceId: string): readonly string[];
  addGrant(input: { readonly userId: string; readonly machineId: string; readonly osUser: string }): Grant;
  grant(id: string): Grant | null;
  grantsOf(userId: string): readonly Grant[];
  grantsOn(machineId: string): readonly Grant[];
  sharers(machineId: string, osUser: string, userId: string): readonly Grant[];
  signedIn(grantId: string): boolean;
  machines(spaceId?: string): readonly Machine[];
  transportFor(grantId: string, purpose?: "cleanup"): Transport;
  open(machineId: string, user: string): Promise<Transport>;
  linkState(grantId: string): ConnectionState | null;
  setConnector(connector: Connector | null): void;
  probe(machineId: string, user: string): Promise<ProbeResult>;
  checkClaude(grantId: string, command: readonly string[]): Promise<string | null>;
  recordClaude(grantId: string, version: string): void;
  problemOf(grantId: string): ErrorDetail | null;
  setAway(grantId: string, problem: ErrorDetail | null): void;
  onLink(watcher: LinkWatcher): void;
  inspect(grantId: string, fresh?: boolean): Promise<Inspection | null>;
  facts(machineId: string): MachineFacts | null;
  addContainer(input: AddContainerInput): Promise<Machine>;
  finishContainer(machineId: string, address: string, hostKey: PresentedKey): Promise<Machine>;
  failContainer(machineId: string, note: string): void;
  setDiskUse(machineId: string, used: number): void;
  setDiskLimit(machineId: string, diskGb: number): void;
  containersOn(parentId: string): readonly Machine[];
  containersOnGrant(grantId: string): readonly Machine[];
  sameHost(machineId: string): readonly string[];
  carriesContainers(machineId: string): boolean;
  leftoversOn(parentId: string): readonly Machine[];
  markLeftover(machineId: string, leftover: boolean): void;
  releasePerson(userId: string): void;
  upkeep(machineId: string): unknown;
  setUpkeep(machineId: string, checkedAt: number, facts: unknown): void;
  forgetIncus(machineId: string): void;
  chargedCount(parentId: string, userId: string): number;
  pool(machineId: string): Pool | null;
  pools(): readonly Pool[];
  setPool(input: PoolInput): Pool;
  dropPool(machineId: string): void;
  markHubHost(machineId: string, isHubHost: boolean): void;
  retireGrant(grantId: string): void;
  closeGrant(grantId: string): Promise<void>;
  cleaning<T>(grants: string | readonly string[], work: () => Promise<T>, redial?: boolean): Promise<T>;
  removeGrant(grantId: string): Promise<void>;
  removeMachine(machineId: string): Promise<void>;
  close(): Promise<void>;
}

export const FLEET: ServiceKey<Fleet> = serviceKey<Fleet>("fleet", "api");

export class MachineNameTaken extends Error {
  constructor(name: string) {
    super(`a machine named "${name}" exists in this space`);
  }
}

export class PoolLimitReached extends Error {
  constructor(limit: number) {
    super(`the limit of ${limit} containers per person is reached`);
  }
}

const MOST_HOPS = 6;
const MACHINE_NAME = /^[\p{L}\p{N}][\p{L}\p{M}\p{N} ._-]{0,63}$/u;
const OS_USER = /^[a-z_][a-z0-9_-]{0,31}$/;

function jumpHost(hop: string): string {
  let spec: JumpSpec;
  try {
    spec = parseJumpSpec(hop);
  } catch (error) {
    throw refuse("bad_jump", { hop }, error instanceof Error ? { message: error.message } : {});
  }
  if (!isValidHost(spec.host) && !isValidAlias(spec.host)) {
    throw refuse("bad_jump", { hop });
  }
  if (spec.user !== null && !isValidUser(spec.user)) {
    throw refuse("bad_jump", { hop }, { message: `invalid ProxyJump user in "${hop}"` });
  }
  return spec.host;
}

export function claudeProblem(
  grant: Pick<Grant, "claudeVersion" | "checkedAt" | "machineName" | "osUser">,
): ErrorDetail | null {
  const at = { machine: grant.machineName, user: grant.osUser };
  if (grant.osUser === INCUS_MANAGER || grant.checkedAt === null) {
    return null;
  }
  if (grant.claudeVersion === null) {
    return reasonDetail("claude_missing", at);
  }
  return isOldClaude(grant.claudeVersion)
    ? reasonDetail("claude_too_old", { ...at, version: grant.claudeVersion, least: LEAST_CLAUDE })
    : null;
}

interface GrantRow {
  readonly id: string;
  readonly user_id: string;
  readonly machine_id: string;
  readonly space_id: string;
  readonly machine_name: string;
  readonly os_user: string;
  readonly kind: "direct" | "container";
  readonly removed_at: number | null;
  readonly claude_version: string | null;
  readonly checked_at: number | null;
  readonly incus: string | null;
  readonly power: UserPower | null;
}

interface MachineRow {
  readonly id: string;
  readonly space_id: string;
  readonly name: string;
  readonly ssh_alias: string;
  readonly host_name: string | null;
  readonly is_hub_host: number;
  readonly created_at: number;
  readonly kind: "host" | "container";
  readonly parent_id: string | null;
  readonly host_grant_id: string | null;
  readonly container_name: string | null;
  readonly disk_gb: number | null;
  readonly disk_used: number | null;
  readonly disk_used_at: number | null;
  readonly state: MachineState;
  readonly state_note: string | null;
  readonly charged_to: string | null;
}

interface PoolRow {
  readonly machine_id: string;
  readonly grant_id: string;
  readonly open_to: PoolOpenTo;
  readonly per_person: number;
  readonly max_disk_gb: number;
  readonly max_cpus: number | null;
  readonly max_mem_gb: number | null;
  readonly updated_at: number;
}

interface FactsRow {
  readonly checked_at: number;
  readonly cpus: number | null;
  readonly mem_total: number | null;
  readonly mem_free: number | null;
  readonly disk_total: number | null;
  readonly disk_free: number | null;
  readonly pool_total: number | null;
  readonly pool_free: number | null;
}

const toMachine = (row: MachineRow, route: Route): Machine => ({
  id: row.id,
  spaceId: row.space_id,
  name: row.name,
  sshAlias: row.ssh_alias,
  hostName: row.host_name,
  port: route.port,
  proxyJump: route.proxyJump,
  isHubHost: row.is_hub_host === 1,
  createdAt: row.created_at,
  kind: row.kind,
  parentId: row.parent_id,
  hostGrantId: row.host_grant_id,
  containerName: row.container_name,
  diskGb: row.disk_gb,
  diskUsed: row.disk_used,
  diskUsedAt: row.disk_used_at,
  state: row.state,
  stateNote: row.state_note,
  chargedTo: row.charged_to,
});

const toFacts = (row: FactsRow): MachineFacts => ({
  checkedAt: row.checked_at,
  cpus: row.cpus,
  memTotal: row.mem_total,
  memFree: row.mem_free,
  diskTotal: row.disk_total,
  diskFree: row.disk_free,
  poolTotal: row.pool_total,
  poolFree: row.pool_free,
});

export const INSPECT_SCRIPT = `PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
cpus=$(nproc 2>/dev/null)
mem=$(awk '/^MemTotal:/{t=$2} /^MemFree:/{f=$2} /^MemAvailable:/{a=$2} END{if (a=="") a=f; if (t>0) printf "%d %d", t*1024, a*1024}' /proc/meminfo 2>/dev/null)
disk=$(df -Pk "$HOME" 2>/dev/null | awk 'NR==2{printf "%d %d", $2*1024, $4*1024}')
incus=
pool=
power=
groups=" $(id -nG 2>/dev/null) "
case "$groups" in *" incus-admin "*|*" lxd "*|*" docker "*|*" disk "*|*" libvirt "*) power=strong ;; esac
if [ "$(id -u)" = 0 ]; then power=strong; fi
if [ -z "$power" ] && [ "$1" = host ]; then
  power=plain
  if command -v sudo >/dev/null 2>&1; then
    if sudo -n true </dev/null >/dev/null 2>&1; then power=strong; fi
    case $(LC_ALL=C sudo -n -l </dev/null 2>/dev/null) in *NOPASSWD:*) power=strong ;; esac
  fi
fi
if command -v incus >/dev/null 2>&1; then
  if [ "$(id -u)" = 0 ]; then incus=unknown; fi
  case "$groups" in *" incus-admin "*) incus=unknown ;; esac
fi
if command -v incus >/dev/null 2>&1 && timeout 15 incus list -f csv -c n </dev/null >/dev/null 2>&1; then
  incus=$(incus version 2>/dev/null | awk -F': *' '/^Server version/{print $2}')
  [ -n "$incus" ] || incus=unknown
  p=$(incus profile device get default root pool 2>/dev/null)
  if [ -n "$p" ]; then
    pool=$(incus storage info "$p" --bytes 2>/dev/null | awk -F': *' '{gsub(/"/, "", $2)} /space used/{u=$2} /total space/{t=$2} END{if (t>0) printf "%d %d", t, t-u}')
  fi
fi
printf 'apex\\n%s\\n%s\\n%s\\n%s\\n%s\\n%s\\n' "$cpus" "$mem" "$disk" "$incus" "$pool" "$power"
`;

function numbers(line: string | undefined, count: number): (number | null)[] {
  const parts = (line ?? "").trim().split(/\s+/);
  return Array.from({ length: count }, (_, index) => {
    const value = Number(parts[index]);
    return parts[index] !== undefined && parts[index] !== "" && Number.isSafeInteger(value) && value >= 0
      ? value
      : null;
  });
}

export function parseInspection(stdout: string, at: number): Inspection | null {
  const lines = stdout.split("\n");
  const start = lines.lastIndexOf("apex");
  if (start === -1) {
    return null;
  }
  const [cpus] = numbers(lines[start + 1], 1);
  const [memTotal, memFree] = numbers(lines[start + 2], 2);
  const [diskTotal, diskFree] = numbers(lines[start + 3], 2);
  const incus = (lines[start + 4] ?? "").trim();
  const [poolTotal, poolFree] = numbers(lines[start + 5], 2);
  const power = (lines[start + 6] ?? "").trim();
  return {
    facts: {
      checkedAt: at,
      cpus: cpus ?? null,
      memTotal: memTotal ?? null,
      memFree: memFree ?? null,
      diskTotal: diskTotal ?? null,
      diskFree: diskFree ?? null,
      poolTotal: poolTotal ?? null,
      poolFree: poolFree ?? null,
    },
    incus: /^[A-Za-z0-9._+~-]{1,40}$/.test(incus) ? incus : null,
    power: power === "plain" || power === "strong" ? power : null,
  };
}

const toGrant = (row: GrantRow): Grant => ({
  id: row.id,
  userId: row.user_id,
  machineId: row.machine_id,
  spaceId: row.space_id,
  machineName: row.machine_name,
  osUser: row.os_user,
  kind: row.kind,
  removedAt: row.removed_at,
  claudeVersion: row.claude_version,
  checkedAt: row.checked_at,
  incus: row.incus,
  power: row.power,
});

async function loadHubId(dataDir: string): Promise<string> {
  const path = join(dataDir, "hub-id");
  try {
    const value = (await readFile(path, "utf8")).trim();
    if (/^[a-z0-9]{12,32}$/.test(value)) {
      return value;
    }
  } catch {}
  const value = randomBytes(8).toString("hex");
  await mkdir(dataDir, { recursive: true });
  await writeFile(`${path}.tmp`, `${value}\n`);
  await rename(`${path}.tmp`, path);
  return value;
}

export async function createFleet(store: HubStore, dataDir: string, now: () => number): Promise<Fleet> {
  const { db } = store;
  const hubId = await loadHubId(dataDir);
  await store.remote?.bind(hubId);
  const sshDir = join(dataDir, "ssh");
  const hostsDir = join(sshDir, "hosts");
  const configPath = join(sshDir, "config");
  const spacesDir = join(sshDir, "spaces");
  const identityDir = (spaceId: string): string => join(spacesDir, spaceId);
  const identityPath = (spaceId: string): string => join(identityDir(spaceId), IDENTITY_FILE);
  const identities = new Map<string, Promise<HubIdentity>>();
  const connections = new Map<string, Transport>();
  const routes = new Map<string, Route>();
  await mkdir(hostsDir, { recursive: true });
  for (const file of await readdir(hostsDir)) {
    if (file.endsWith(".conf")) {
      routes.set(file.slice(0, -".conf".length), routeOf(await readFile(join(hostsDir, file), "utf8")));
    }
  }
  const machineOf = (row: MachineRow): Machine => toMachine(row, routes.get(row.ssh_alias) ?? NO_ROUTE);

  const machineSelect =
    "SELECT id, space_id, name, ssh_alias, host_name, is_hub_host, created_at, kind, parent_id, host_grant_id, container_name, disk_gb, disk_used, disk_used_at, state, state_note, charged_to FROM machines";
  const machineById = db.query<MachineRow, [string]>(`${machineSelect} WHERE id = ? AND removed_at IS NULL`);
  const activeMachines = db.query<MachineRow, []>(
    `${machineSelect} WHERE removed_at IS NULL ORDER BY name COLLATE NOCASE, id`,
  );
  const spaceMachines = db.query<MachineRow, [string]>(
    `${machineSelect} WHERE space_id = ? AND removed_at IS NULL ORDER BY name COLLATE NOCASE, id`,
  );
  const insertMachine = db.query<unknown, [string, string, string, string, string, number]>(
    "INSERT INTO machines (id, space_id, name, ssh_alias, host_name, created_at) VALUES (?, ?, ?, ?, ?, ?)",
  );
  const setName = db.query<unknown, [string, string]>(
    "UPDATE machines SET name = ? WHERE id = ? AND removed_at IS NULL",
  );
  const setHostName = db.query<unknown, [string, string]>(
    "UPDATE machines SET host_name = ? WHERE id = ? AND removed_at IS NULL",
  );
  const setHubHost = db.query<unknown, [number, string]>("UPDATE machines SET is_hub_host = ? WHERE id = ?");
  const insertContainer = db.query<
    unknown,
    [string, string, string, string, string, string, string, number, string | null, number]
  >(
    "INSERT INTO machines (id, space_id, name, ssh_alias, kind, parent_id, host_grant_id, container_name, disk_gb, charged_to, state, created_at) VALUES (?, ?, ?, ?, 'container', ?, ?, ?, ?, ?, 'creating', ?)",
  );
  const countCharged = db.query<{ n: number }, [string, string]>(
    "SELECT count(*) AS n FROM machines WHERE parent_id = ? AND charged_to = ? AND (removed_at IS NULL OR leftover = 1)",
  );
  const setLeftover = db.query<unknown, [number, string]>(
    "UPDATE machines SET leftover = ? WHERE id = ? AND kind = 'container'",
  );
  const leftBehind = db.query<MachineRow, [string]>(
    `${machineSelect} WHERE parent_id = ? AND removed_at IS NOT NULL AND leftover = 1 ORDER BY id`,
  );
  const keysLike = db.query<
    { machine_id: string; hop: string; fingerprint: string; own: number | null },
    [string]
  >(
    "SELECT k.machine_id, k.hop, k.fingerprint, k.own FROM host_keys k JOIN machines m ON m.id = k.machine_id WHERE m.kind = 'host' AND m.removed_at IS NULL AND k.fingerprint IN (SELECT fingerprint FROM host_keys WHERE machine_id = ?)",
  );
  const releaseContainers = db.query<unknown, [string]>(
    "WITH gone AS (SELECT m.id FROM machines m JOIN spaces s ON s.id = m.space_id WHERE s.kind = 'personal' AND s.owner_id = ?1) UPDATE machines SET parent_id = CASE WHEN parent_id IN (SELECT id FROM gone) THEN NULL ELSE parent_id END, host_grant_id = NULL WHERE removed_at IS NOT NULL AND (parent_id IN (SELECT id FROM gone) OR host_grant_id IN (SELECT g.id FROM grants g WHERE g.user_id = ?1 OR g.machine_id IN (SELECT id FROM gone)))",
  );
  const setDiskUsed = db.query<unknown, [number, number, string]>(
    "UPDATE machines SET disk_used = ?, disk_used_at = ? WHERE id = ? AND kind = 'container'",
  );
  const setDiskGb = db.query<unknown, [number, string]>(
    "UPDATE machines SET disk_gb = ? WHERE id = ? AND kind = 'container'",
  );
  const poolSelect =
    "SELECT machine_id, grant_id, open_to, per_person, max_disk_gb, max_cpus, max_mem_gb, updated_at FROM pools";
  const poolById = db.query<PoolRow, [string]>(`${poolSelect} WHERE machine_id = ?`);
  const allPools = db.query<PoolRow, []>(`${poolSelect} ORDER BY machine_id`);
  const poolTeams = db.query<{ space_id: string }, [string]>(
    "SELECT space_id FROM pool_teams WHERE machine_id = ? ORDER BY space_id",
  );
  const upsertPool = db.query<
    unknown,
    [string, string, PoolOpenTo, number, number, number | null, number | null, number]
  >(
    "INSERT INTO pools (machine_id, grant_id, open_to, per_person, max_disk_gb, max_cpus, max_mem_gb, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(machine_id) DO UPDATE SET grant_id = excluded.grant_id, open_to = excluded.open_to, per_person = excluded.per_person, max_disk_gb = excluded.max_disk_gb, max_cpus = excluded.max_cpus, max_mem_gb = excluded.max_mem_gb, updated_at = excluded.updated_at",
  );
  const clearPoolTeams = db.query<unknown, [string]>("DELETE FROM pool_teams WHERE machine_id = ?");
  const insertPoolTeam = db.query<unknown, [string, string]>(
    "INSERT OR IGNORE INTO pool_teams (machine_id, space_id) VALUES (?, ?)",
  );
  const deletePool = db.query<unknown, [string]>("DELETE FROM pools WHERE machine_id = ?");
  const deleteGrantPools = db.query<unknown, [string]>("DELETE FROM pools WHERE grant_id = ?");
  const toPool = (row: PoolRow): Pool => ({
    machineId: row.machine_id,
    grantId: row.grant_id,
    openTo: row.open_to,
    teamIds: poolTeams.all(row.machine_id).map((team) => team.space_id),
    perPerson: row.per_person,
    maxDiskGb: row.max_disk_gb,
    maxCpus: row.max_cpus,
    maxMemGb: row.max_mem_gb,
    updatedAt: row.updated_at,
  });
  const setReady = db.query<unknown, [string, string]>(
    "UPDATE machines SET host_name = ?, state = 'ready', state_note = NULL WHERE id = ? AND removed_at IS NULL",
  );
  const setFailed = db.query<unknown, [string, string]>(
    "UPDATE machines SET state = 'failed', state_note = ? WHERE id = ? AND removed_at IS NULL AND state = 'creating'",
  );
  const failStale = db.query<unknown, [string]>(
    "UPDATE machines SET state = 'failed', state_note = ? WHERE state = 'creating' AND removed_at IS NULL",
  );
  const childMachines = db.query<MachineRow, [string]>(
    `${machineSelect} WHERE parent_id = ? AND removed_at IS NULL ORDER BY name COLLATE NOCASE, id`,
  );
  const grantChildren = db.query<MachineRow, [string]>(
    `${machineSelect} WHERE host_grant_id = ? AND removed_at IS NULL ORDER BY name COLLATE NOCASE, id`,
  );
  const factsOf = db.query<FactsRow, [string]>("SELECT * FROM machine_facts WHERE machine_id = ?");
  const putFacts = db.query<
    unknown,
    [
      string,
      number,
      number | null,
      number | null,
      number | null,
      number | null,
      number | null,
      number | null,
      number | null,
    ]
  >(
    "INSERT INTO machine_facts (machine_id, checked_at, cpus, mem_total, mem_free, disk_total, disk_free, pool_total, pool_free) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(machine_id) DO UPDATE SET checked_at = excluded.checked_at, cpus = excluded.cpus, mem_total = excluded.mem_total, mem_free = excluded.mem_free, disk_total = excluded.disk_total, disk_free = excluded.disk_free, pool_total = coalesce(excluded.pool_total, machine_facts.pool_total), pool_free = coalesce(excluded.pool_free, machine_facts.pool_free)",
  );
  const upkeepOf = db.query<{ facts: string }, [string]>(
    "SELECT facts FROM host_upkeep WHERE machine_id = ?",
  );
  const putUpkeep = db.query<unknown, [string, number, string]>(
    "INSERT INTO host_upkeep (machine_id, checked_at, facts) VALUES (?, ?, ?) ON CONFLICT(machine_id) DO UPDATE SET checked_at = excluded.checked_at, facts = excluded.facts",
  );
  const dropUpkeep = db.query<unknown, [string]>("DELETE FROM host_upkeep WHERE machine_id = ?");
  const clearPoolFacts = db.query<unknown, [string]>(
    "UPDATE machine_facts SET pool_total = NULL, pool_free = NULL WHERE machine_id = ?",
  );
  const setIncus = db.query<unknown, [string | null, string | null, string]>(
    "UPDATE grants SET incus = ?, power = coalesce(?, power) WHERE id = ?",
  );
  const setPower = db.query<unknown, [string, string]>("UPDATE grants SET power = ? WHERE id = ?");
  const forgetLook = db.query<unknown, [string]>(
    "UPDATE grants SET incus = NULL, power = NULL, checked_at = NULL WHERE id = ?",
  );
  const lastPin = db.query<{ at: number | null }, [string]>(
    "SELECT max(pinned_at) AS at FROM host_keys WHERE machine_id = ?",
  );
  const leftIn = db.query<{ name: string }, [string]>(
    "SELECT coalesce(removed_name, name) AS name FROM machines WHERE space_id = ? AND removed_at IS NOT NULL AND leftover = 1 ORDER BY id",
  );
  const keepLeftovers = db.query<unknown, [string]>(
    "WITH own AS (SELECT id FROM spaces WHERE kind = 'personal' AND owner_id = ?1) UPDATE machines SET space_id = (SELECT p.space_id FROM machines p WHERE p.id = machines.parent_id) WHERE leftover = 1 AND removed_at IS NOT NULL AND space_id IN (SELECT id FROM own) AND parent_id IN (SELECT id FROM machines WHERE space_id NOT IN (SELECT id FROM own))",
  );
  failStale.run("the hub restarted while this container was being made");
  const retireMachine = db.query<unknown, [number, string]>(
    "UPDATE machines SET removed_at = ?, removed_name = name, name = id WHERE id = ? AND removed_at IS NULL",
  );
  const retireGrant = db.query<unknown, [number, string]>(
    "UPDATE grants SET removed_at = ? WHERE id = ? AND removed_at IS NULL",
  );
  const setCheck = db.query<unknown, [string | null, number, string]>(
    "UPDATE grants SET claude_version = ?, checked_at = ? WHERE id = ?",
  );
  let connector: Connector | null = null;
  const insertKey = db.query<unknown, [string, string, string, string, string, number, number | null]>(
    "INSERT OR IGNORE INTO host_keys (machine_id, hop, key_type, fingerprint, key, pinned_at, own) VALUES (?, ?, ?, ?, ?, ?, ?)",
  );
  const pinsFor = db.query<{ key_type: string; fingerprint: string }, [string, string]>(
    "SELECT key_type, fingerprint FROM host_keys WHERE machine_id = ? AND hop = ?",
  );
  const keysOf = db.query<{ hop: string; fingerprint: string; own: number | null }, [string]>(
    "SELECT hop, fingerprint, own FROM host_keys WHERE machine_id = ?",
  );
  const dropKeys = db.query<unknown, [string, string]>(
    "DELETE FROM host_keys WHERE machine_id = ? AND hop = ?",
  );
  const insertGrant = db.query<unknown, [string, string, string, string, number]>(
    "INSERT INTO grants (id, user_id, machine_id, os_user, created_at) VALUES (?, ?, ?, ?, ?)",
  );
  const grantSelect =
    "SELECT g.id, g.user_id, g.machine_id, m.space_id, coalesce(m.removed_name, m.name) AS machine_name, g.os_user, g.kind, g.removed_at, g.claude_version, g.checked_at, g.incus, g.power FROM grants g JOIN machines m ON m.id = g.machine_id";
  const grantsOnMachine = db.query<GrantRow, [string]>(
    `${grantSelect} WHERE g.machine_id = ? AND g.removed_at IS NULL ORDER BY g.os_user`,
  );
  const grantById = db.query<GrantRow, [string]>(`${grantSelect} WHERE g.id = ?`);
  const grantsByUser = db.query<GrantRow, [string]>(
    `${grantSelect} WHERE g.user_id = ? AND g.removed_at IS NULL ORDER BY m.name COLLATE NOCASE, g.os_user`,
  );

  const cleaners = new Map<string, number>();
  let closed = false;
  const isRemoved = (grantId: string): boolean => !closed && grantById.get(grantId)?.removed_at !== null;
  const letGo = async (grantId: string): Promise<void> => {
    const others = (cleaners.get(grantId) ?? 1) - 1;
    if (others > 0) {
      cleaners.set(grantId, others);
      return;
    }
    cleaners.delete(grantId);
    if (isRemoved(grantId)) {
      await fleet.closeGrant(grantId);
    }
  };

  const isOwnHop = (machine: MachineRow, hop: string, own: number | null): boolean => {
    if (own !== null) {
      return own === 1;
    }
    const route = routes.get(machine.ssh_alias);
    const name = machine.host_name;
    return (
      (route?.proxyJump ?? []).length === 0 ||
      (name !== null && hop.toLowerCase() === `${name}:${route?.port ?? 22}`.toLowerCase())
    );
  };

  const away = new Map<string, ErrorDetail>();
  const unreadable = new Set<string>();

  const linkWatchers = new Set<LinkWatcher>();

  const refusedBy = new Map<string, string>();
  const refusals = new Map<string, number>();

  const noteRefusal = (grantId: string, error: SshError | null): void => {
    const hop = keyRefuser(error);
    if (hop === null) {
      refusedBy.delete(grantId);
      return;
    }
    refusedBy.set(grantId, hopKey(hop));
    refusals.set(hopKey(hop), now());
  };

  const reached = new Set<string>();

  const linkChanged = (grantId: string, connection: Transport, error: SshError | null): void => {
    noteRefusal(grantId, error);
    if (error === null) {
      reached.add(grantId);
    }
    const grant = grantById.get(grantId);
    if (grant !== null && connections.get(grantId) === connection) {
      fleet.setAway(grantId, error === null ? null : awayReason(grant, error));
    }
  };

  const targetOf = (machine: MachineRow, route = routes.get(machine.ssh_alias) ?? NO_ROUTE) => {
    const last = machine.kind === "container" ? undefined : route.proxyJump.at(-1);
    return {
      name: machine.name,
      alias: machine.ssh_alias,
      jump: last === undefined ? null : jumpHost(last),
    };
  };

  const pausedAt = new Map<string, number>();

  const paused = (grantId: string): boolean => {
    const refused = refusals.get(refusedBy.get(grantId) ?? "");
    if (refused !== undefined) {
      return now() - refused < KEY_REFUSED_PAUSE_MS;
    }
    const since = pausedAt.get(grantId) ?? now();
    if (now() - since < REFUSAL_PAUSE_MS) {
      pausedAt.set(grantId, since);
      return true;
    }
    pausedAt.delete(grantId);
    return false;
  };

  const withoutDialling = (transport: Transport): Transport =>
    relayTransport(() => transport, {
      connect: async () => {
        await transport.exec("true");
      },
    });

  const dialAgain = (grantId: string): void => {
    pausedAt.delete(grantId);
    const connection = connections.get(grantId);
    if (connection?.state === "failed") {
      connections.delete(grantId);
      void connection.close().catch(() => undefined);
    }
  };

  const awayReason = (grant: GrantRow, error: unknown): ErrorDetail | null => {
    const known = machineRefusal(error, { machine: grant.machine_name, user: grant.os_user }).detail ?? null;
    const machine = machineById.get(grant.machine_id);
    return machine !== null && known?.problem === "machine_away" && error instanceof SshError && error.hop
      ? probeReason(error, grant.os_user, targetOf(machine))
      : known;
  };

  const connect = (machine: MachineRow, user: string, reconnect = true): Transport => {
    const direct = reach(machine, user, reconnect);
    const transport =
      machine.kind === "container"
        ? veiledTransport(direct, { alias: machine.ssh_alias, address: machine.host_name })
        : direct;
    return store.remote === null ? transport : gatedTransport(transport, store.settled);
  };

  const reach = (machine: MachineRow, user: string, reconnect: boolean, trial?: Trial): Transport => {
    const parent = machine.parent_id === null ? null : machineById.get(machine.parent_id);
    const owners = parent === null ? [machine.id] : [machine.id, parent.id];
    const pinned = (hop: HopRef): readonly PinnedKey[] =>
      owners.flatMap((owner) =>
        pinsFor.all(owner, hopKey(hop)).map((row) => ({ type: row.key_type, fingerprint: row.fingerprint })),
      );
    const pins = (hop: HopRef): readonly PinnedKey[] => trial?.pins(hop) ?? pinned(hop);
    const config = trial?.configPath ?? configPath;
    if (connector !== null) {
      return connector({ machineId: machine.id, alias: machine.ssh_alias, user, configPath: config, pins });
    }
    return new MachineConnection({
      alias: machine.ssh_alias,
      user,
      configPath: config,
      identityFile: identityPath(machine.space_id),
      ...(parent === null ? {} : { jumpIdentityFile: identityPath(parent.space_id) }),
      pins,
      reconnect,
    });
  };

  const lookThrough = async (machineId: string, transport: Transport): Promise<Inspection | null> => {
    try {
      const result = await transport.exec(
        remoteCommand(INSPECT_SCRIPT, [fleet.hostsContainers(machineId) ? "host" : "plain"]),
        {
          timeoutMs: 20_000,
          maxOutputBytes: 8192,
        },
      );
      return result.code === 0 ? parseInspection(result.stdout, now()) : null;
    } catch {
      return null;
    }
  };

  let writing: Promise<void> = Promise.resolve();
  const writeConfig = (): Promise<void> => {
    const next = writing.then(writeConfigNow);
    writing = next.catch(() => undefined);
    return next;
  };

  const writeConfigNow = async (): Promise<void> => {
    await mkdir(hostsDir, { recursive: true });
    const files = (await readdir(hostsDir)).filter((name) => name.endsWith(".conf")).sort();
    const blocks = (await Promise.all(files.map((name) => readFile(join(hostsDir, name), "utf8")))).filter(
      (block) => HOST_BLOCK.test(block),
    );
    const temp = `${configPath}.${randomBytes(4).toString("hex")}.tmp`;
    await writeFile(temp, blocks.join("\n"), { mode: 0o600 });
    await rename(temp, configPath);
  };

  const dialled = async (
    machine: MachineRow,
    user: string,
    connection: Transport,
    route?: Route,
  ): Promise<ProbeResult> => {
    try {
      await connection.connect();
      return { state: "ok" };
    } catch (error) {
      const reason = probeReason(error, user, targetOf(machine, route));
      if (error instanceof SshError) {
        if (
          (error.code === "host_key_unknown" || error.code === "host_key_mismatch") &&
          error.presented &&
          error.hop
        ) {
          return {
            state: error.code === "host_key_unknown" ? "host_key" : "host_key_changed",
            hop: hopKey(error.hop),
            hopName: error.hop.name,
            own: error.hop.alias === machine.ssh_alias,
            jump: error.hop.alias !== machine.ssh_alias,
            presented: error.presented,
          };
        }
        if (error.code === "auth_failed") {
          return { state: "auth_failed", message: error.message, reason };
        }
        if (error.code === "unreachable" || error.code === "timeout") {
          return { state: "unreachable", message: error.message, reason };
        }
      }
      return { state: "error", message: error instanceof Error ? error.message : String(error), reason };
    } finally {
      await connection.close().catch(() => undefined);
    }
  };

  const checkAddress = ({ hostName, proxyJump }: MachineAddress): void => {
    for (const hop of proxyJump ?? []) {
      if (/^m_/i.test(jumpHost(hop))) {
        throw refuse("jump_is_hub_machine", { hop });
      }
    }
    if (/^m_/i.test(hostName)) {
      throw refuse("address_is_hub_machine", { address: hostName });
    }
    if (!isValidHost(hostName)) {
      throw refuse("bad_host", { address: hostName });
    }
  };

  const blockOf = (
    machine: Pick<MachineRow, "ssh_alias" | "space_id">,
    { hostName, port, proxyJump }: MachineAddress,
  ): string =>
    renderHostBlock({
      alias: machine.ssh_alias,
      hostName,
      identityFile: identityPath(machine.space_id).replaceAll("\\", "/"),
      ...(port === undefined ? {} : { port }),
      ...(proxyJump === undefined ? {} : { proxyJump }),
    });

  const insideOf = (osUser: string, host: MachineAddress): readonly string[] => [
    ...(host.proxyJump ?? []),
    `${osUser}@${host.hostName}${host.port === undefined ? "" : `:${host.port}`}`,
  ];

  const writeRoutes = async (blocks: ReadonlyMap<string, string>): Promise<void> => {
    await mkdir(hostsDir, { recursive: true });
    for (const [alias, block] of blocks) {
      await writeFile(join(hostsDir, `${alias}.conf`), block, { mode: 0o600 });
      routes.set(alias, routeOf(block));
    }
    await writeConfig();
  };

  let settling: Promise<unknown> = Promise.resolve();
  const inTurn = <T>(work: () => Promise<T>): Promise<T> => {
    const next = settling.then(work, work);
    settling = next.catch(() => undefined);
    return next;
  };

  const settleMove = async (
    machineId: string,
    address: MachineAddress,
    trial: Pick<Trial, "used" | "accepted">,
    otherComputer: boolean,
  ): Promise<void> => {
    const machine = machineById.get(machineId);
    if (machine === null) {
      throw refuse("machine_gone");
    }
    const blocks = new Map([[machine.ssh_alias, blockOf(machine, address)]]);
    const inside = childMachines.all(machineId);
    for (const child of inside) {
      const access = child.host_grant_id === null ? null : grantById.get(child.host_grant_id);
      if (child.host_name !== null && access !== null) {
        blocks.set(
          child.ssh_alias,
          blockOf(child, { hostName: child.host_name, proxyJump: insideOf(access.os_user, address) }),
        );
      }
    }
    const before = new Map<string, string>();
    for (const alias of blocks.keys()) {
      const block = await readFile(join(hostsDir, `${alias}.conf`), "utf8").catch(() => null);
      if (block !== null) {
        before.set(alias, block);
      }
    }
    try {
      await writeRoutes(blocks);
      db.transaction(() => {
        setHostName.run(address.hostName, machineId);
        for (const [hop, { key, own }] of trial.accepted) {
          dropKeys.run(machineId, hop);
          fleet.pinHostKey(machineId, hop, key, own);
        }
        for (const { hop } of trial.used.size === 0 ? [] : keysOf.all(machineId)) {
          if (!trial.used.has(hop)) {
            dropKeys.run(machineId, hop);
          }
        }
        if (otherComputer) {
          for (const grant of grantsOnMachine.all(machineId)) {
            forgetLook.run(grant.id);
          }
        }
      })();
    } catch (error) {
      await writeRoutes(before);
      throw error;
    }
    for (const { id } of [machine, ...inside]) {
      for (const grant of grantsOnMachine.all(id)) {
        reached.delete(grant.id);
        refusedBy.delete(grant.id);
        void fleet.closeGrant(grant.id);
      }
    }
  };

  const fleet: Fleet = {
    hubId,
    sshDir,
    identity(spaceId) {
      let found = identities.get(spaceId);
      if (found === undefined) {
        found = ensureIdentity(identityDir(spaceId), `apex-hub-${hubId}-${spaceId}`.slice(0, 64));
        found.catch(() => identities.delete(spaceId));
        identities.set(spaceId, found);
      }
      return found;
    },
    async dropIdentity(spaceId) {
      identities.delete(spaceId);
      await rm(identityDir(spaceId), { recursive: true, force: true });
    },
    async addMachine(input) {
      checkAddress(input);
      fleet.checkName(input.spaceId, input.name);
      const at = now();
      const id = newId("m", at);
      const alias = id.toLowerCase();
      if (!isValidAlias(alias)) {
        throw new Error(`cannot build an ssh alias for ${id}`);
      }
      await fleet.identity(input.spaceId);
      const block = blockOf({ ssh_alias: alias, space_id: input.spaceId }, input);
      await mkdir(hostsDir, { recursive: true });
      await writeFile(join(hostsDir, `${alias}.conf`), block, { mode: 0o600 });
      try {
        insertMachine.run(id, input.spaceId, input.name, alias, input.hostName, at);
      } catch (error) {
        await rm(join(hostsDir, `${alias}.conf`), { force: true });
        throw error;
      }
      const route = routeOf(block);
      routes.set(alias, route);
      await writeConfig();
      const stored = machineById.get(id);
      if (stored === null) {
        throw new Error("the machine was not stored");
      }
      return machineOf(stored);
    },
    checkName(spaceId, name, machineId) {
      if (!MACHINE_NAME.test(name)) {
        throw refuse("bad_machine_name", { name });
      }
      const wanted = name.toLowerCase();
      if (
        spaceMachines
          .all(spaceId)
          .some((machine) => machine.id !== machineId && machine.name.toLowerCase() === wanted)
      ) {
        throw new MachineNameTaken(name);
      }
    },
    renameMachine(machineId, name) {
      const machine = machineById.get(machineId);
      if (machine === null) {
        throw refuse("machine_gone");
      }
      fleet.checkName(machine.space_id, name, machineId);
      setName.run(name, machineId);
      return machineOf({ ...machine, name });
    },
    async moveMachine(machineId, address, user, trusted) {
      checkAddress(address);
      const machine = machineById.get(machineId);
      if (machine === null) {
        throw refuse("machine_gone");
      }
      if (!OS_USER.test(user)) {
        throw refuse("bad_machine_user");
      }
      await fleet.identity(machine.space_id);
      const ownKeys = new Set(
        keysOf
          .all(machineId)
          .filter((key) => isOwnHop(machine, key.hop, key.own))
          .map((key) => key.fingerprint),
      );
      const block = blockOf(machine, address);
      const trialPath = join(sshDir, `trial-${randomBytes(8).toString("hex")}`);
      const accepted: Trial["accepted"] = new Map();
      const used = new Set<string>();
      const pins: Trial["pins"] = (hop) => {
        const at = hopKey(hop);
        used.add(at);
        const key = accepted.get(at)?.key;
        return key === undefined ? undefined : [{ type: key.type, fingerprint: key.fingerprint }];
      };
      let otherComputer = false;
      try {
        await writeFile(trialPath, block, { mode: 0o600 });
        for (let turn = 0; turn <= MOST_HOPS; turn++) {
          used.clear();
          const connection = reach(machine, user, false, { configPath: trialPath, pins, used, accepted });
          const result = await dialled(machine, user, connection, routeOf(block));
          if (result.state === "ok") {
            await inTurn(() => settleMove(machineId, address, { used, accepted }, otherComputer));
            return { result, otherComputer };
          }
          if (!("presented" in result)) {
            return { result, otherComputer };
          }
          const { fingerprint } = result.presented;
          const same = result.own && ownKeys.has(fingerprint);
          otherComputer = result.own ? ownKeys.size > 0 && !same : otherComputer;
          if (accepted.has(result.hop) || !(trusted.includes(fingerprint) || same)) {
            return { result, otherComputer };
          }
          accepted.set(result.hop, { key: result.presented, own: result.own });
        }
        throw refuse("key_changed_again");
      } finally {
        await rm(trialPath, { force: true });
      }
    },
    machine(id) {
      const row = machineById.get(id);
      return row === null ? null : machineOf(row);
    },
    machines(spaceId) {
      return (spaceId === undefined ? activeMachines.all() : spaceMachines.all(spaceId)).map(machineOf);
    },
    pinHostKey(machineId, hop, key, own) {
      insertKey.run(
        machineId,
        hop,
        key.type,
        key.fingerprint,
        key.key,
        now(),
        own === undefined ? null : own ? 1 : 0,
      );
    },
    replaceHostKey(machineId, hop, key, own) {
      db.transaction(() => {
        dropKeys.run(machineId, hop);
        fleet.pinHostKey(machineId, hop, key, own);
        for (const grant of grantsOnMachine.all(machineId)) {
          forgetLook.run(grant.id);
        }
      })();
      for (const grant of grantsOnMachine.all(machineId)) {
        reached.delete(grant.id);
        void fleet.closeGrant(grant.id);
      }
    },
    addGrant(input) {
      if (!OS_USER.test(input.osUser)) {
        throw new Error(`invalid OS user "${input.osUser}"`);
      }
      const at = now();
      const id = newId("g", at);
      insertGrant.run(id, input.userId, input.machineId, input.osUser, at);
      const grant = grantById.get(id);
      if (grant === null) {
        throw new Error("grant was not stored");
      }
      return toGrant(grant);
    },
    grant(id) {
      const row = grantById.get(id);
      return row === null ? null : toGrant(row);
    },
    grantsOf(userId) {
      return grantsByUser.all(userId).map(toGrant);
    },
    sharers(machineId, osUser, userId) {
      return [machineId, ...fleet.sameHost(machineId)]
        .flatMap((id) => fleet.grantsOn(id))
        .filter(
          (grant) =>
            grant.osUser === osUser &&
            grant.userId !== userId &&
            (grant.machineId === machineId || fleet.signedIn(grant.id)),
        );
    },
    signedIn(grantId) {
      const grant = grantById.get(grantId);
      return (
        grant !== null &&
        (reached.has(grantId) ||
          grant.power !== null ||
          grant.incus !== null ||
          (grant.checked_at !== null && grant.checked_at >= (lastPin.get(grant.machine_id)?.at ?? 0)))
      );
    },
    transportFor(grantId, purpose) {
      const existing = connections.get(grantId);
      if (existing !== undefined && existing.state !== "closed") {
        if (existing.state !== "failed") {
          return existing;
        }
        if (paused(grantId)) {
          return withoutDialling(existing);
        }
      }
      const grant = grantById.get(grantId);
      if (grant === null) {
        throw new Error(`no grant ${grantId}`);
      }
      if (grant.removed_at !== null && purpose !== "cleanup") {
        throw new Error(`access ${grantId} is removed`);
      }
      const machine = machineById.get(grant.machine_id);
      if (machine === null) {
        throw new Error(`machine ${grant.machine_id} is removed`);
      }
      const connection = connect(machine, grant.os_user);
      connections.set(grantId, connection);
      connection.onUp(() => linkChanged(grantId, connection, null));
      connection.onDown((error) => linkChanged(grantId, connection, error));
      return connection;
    },
    async open(machineId, user) {
      const machine = machineById.get(machineId);
      if (machine === null) {
        throw new Error("no such machine");
      }
      if (!OS_USER.test(user)) {
        throw new Error(`invalid OS user "${user}"`);
      }
      await fleet.identity(machine.space_id);
      return connect(machine, user, false);
    },
    linkState(grantId) {
      return connections.get(grantId)?.state ?? null;
    },
    setConnector(value) {
      connector = value;
    },
    grantsOn(machineId) {
      return grantsOnMachine.all(machineId).map(toGrant);
    },
    async probe(machineId, user) {
      const machine = machineById.get(machineId);
      if (machine === null) {
        return { state: "error", message: "no such machine" };
      }
      if (!OS_USER.test(user)) {
        return {
          state: "error",
          message: "invalid user name",
          reason: reasonDetail("probe_bad_user", { user }),
        };
      }
      await fleet.identity(machine.space_id);
      return dialled(machine, user, connect(machine, user, false));
    },
    async checkClaude(grantId, command) {
      dialAgain(grantId);
      const transport = fleet.transportFor(grantId);
      const script = `${LOCAL_BIN}\nexec "$@" --version`;
      let version: string | null = null;
      try {
        const result = await transport.exec(remoteCommand(script, [...command]), {
          timeoutMs: 20_000,
          maxOutputBytes: 4096,
        });
        version = result.code === 0 ? readClaudeVersion(result.stdout) : null;
        if (version === null && result.code !== 127) {
          unreadable.add(grantId);
        } else {
          unreadable.delete(grantId);
        }
      } catch (error) {
        const grant = grantById.get(grantId);
        if (grant !== null) {
          fleet.setAway(grantId, awayReason(grant, error));
        }
        return null;
      }
      setCheck.run(version, now(), grantId);
      fleet.setAway(grantId, null);
      return version;
    },
    recordClaude(grantId, version) {
      setCheck.run(version, now(), grantId);
      fleet.setAway(grantId, null);
    },
    setAway(grantId, problem) {
      if (problem === null) {
        dialAgain(grantId);
      }
      const grant = grantById.get(grantId);
      const before = away.get(grantId);
      if (grant === null || JSON.stringify(before ?? null) === JSON.stringify(problem)) {
        return;
      }
      if (problem === null) {
        away.delete(grantId);
      } else {
        away.set(grantId, problem);
      }
      for (const watcher of linkWatchers) {
        watcher({ grantId, machineId: grant.machine_id, up: problem === null });
      }
    },
    onLink(watcher) {
      linkWatchers.add(watcher);
    },
    problemOf(grantId) {
      const known = away.get(grantId);
      if (known !== undefined) {
        return known;
      }
      const grant = grantById.get(grantId);
      return grant === null || (grant.claude_version === null && unreadable.has(grantId))
        ? null
        : claudeProblem(toGrant(grant));
    },
    async inspect(grantId, fresh = false) {
      const grant = grantById.get(grantId);
      if (grant === null || grant.removed_at !== null) {
        return null;
      }
      const found = fresh
        ? await fleet.look(grant.machine_id, grant.os_user)
        : await lookThrough(grant.machine_id, fleet.transportFor(grantId));
      if (found !== null) {
        fleet.recordLook(grantId, found);
      }
      return found;
    },
    async look(machineId, osUser) {
      const machine = machineById.get(machineId);
      if (machine === null || !OS_USER.test(osUser)) {
        return null;
      }
      await fleet.identity(machine.space_id);
      const transport = connect(machine, osUser, false);
      try {
        return await lookThrough(machineId, transport);
      } finally {
        await transport.close().catch(() => undefined);
      }
    },
    recordPower(grantId, power) {
      setPower.run(power, grantId);
    },
    recordLook(grantId, found) {
      const grant = grantById.get(grantId);
      if (grant !== null && grant.removed_at === null) {
        const f = found.facts;
        putFacts.run(
          grant.machine_id,
          f.checkedAt,
          f.cpus,
          f.memTotal,
          f.memFree,
          f.diskTotal,
          f.diskFree,
          f.poolTotal,
          f.poolFree,
        );
        setIncus.run(found.incus, found.power, grantId);
        reached.add(grantId);
      }
    },
    facts(machineId) {
      const row = factsOf.get(machineId);
      return row === null ? null : toFacts(row);
    },
    async addContainer(input) {
      if (!MACHINE_NAME.test(input.name)) {
        throw refuse("bad_machine_name", { name: input.name });
      }
      await fleet.identity(input.spaceId);
      const hostGrant = grantById.get(input.hostGrantId);
      if (hostGrant === null || hostGrant.removed_at !== null) {
        throw new Error("no such host access");
      }
      fleet.checkName(input.spaceId, input.name);
      if (
        input.chargedTo !== undefined &&
        input.limit !== undefined &&
        (countCharged.get(hostGrant.machine_id, input.chargedTo)?.n ?? 0) >= input.limit
      ) {
        throw new PoolLimitReached(input.limit);
      }
      const at = now();
      const id = newId("m", at);
      const alias = id.toLowerCase();
      if (!isValidAlias(alias)) {
        throw new Error(`cannot build an ssh alias for ${id}`);
      }
      const containerName = `ah-${hubId}-${alias.replace(/[^a-z0-9]/g, "")}`.slice(0, 63);
      insertContainer.run(
        id,
        input.spaceId,
        input.name,
        alias,
        hostGrant.machine_id,
        hostGrant.id,
        containerName,
        input.diskGb,
        input.chargedTo ?? null,
        at,
      );
      const row = machineById.get(id);
      if (row === null) {
        throw new Error("the container was not stored");
      }
      return machineOf(row);
    },
    async finishContainer(machineId, address, hostKey) {
      const row = machineById.get(machineId);
      if (row === null || row.kind !== "container" || row.host_grant_id === null) {
        throw new Error("no such container");
      }
      const hostGrant = grantById.get(row.host_grant_id);
      const parent = row.parent_id === null ? null : machineById.get(row.parent_id);
      if (hostGrant === null || parent === null || parent.host_name === null) {
        throw new Error("the container's host is gone");
      }
      const { port, proxyJump } = routes.get(parent.ssh_alias) ?? NO_ROUTE;
      const host = { hostName: parent.host_name, proxyJump, ...(port === null ? {} : { port }) };
      const block = blockOf(row, { hostName: address, proxyJump: insideOf(hostGrant.os_user, host) });
      await writeRoutes(new Map([[row.ssh_alias, block]]));
      insertKey.run(
        machineId,
        hopKey({ alias: row.ssh_alias, name: address, port: 22 }),
        hostKey.type,
        hostKey.fingerprint,
        hostKey.key,
        now(),
        1,
      );
      setReady.run(address, machineId);
      const ready = machineById.get(machineId);
      if (ready === null) {
        await rm(join(hostsDir, `${row.ssh_alias}.conf`), { force: true });
        routes.delete(row.ssh_alias);
        await writeConfig();
        throw new Error("the container was removed");
      }
      return machineOf(ready);
    },
    setDiskUse(machineId, used) {
      setDiskUsed.run(used, now(), machineId);
    },
    setDiskLimit(machineId, diskGb) {
      setDiskGb.run(diskGb, machineId);
    },
    failContainer(machineId, note) {
      setFailed.run(note.slice(0, 500), machineId);
    },
    containersOn(parentId) {
      return childMachines.all(parentId).map(machineOf);
    },
    containersOnGrant(grantId) {
      return grantChildren.all(grantId).map(machineOf);
    },
    sameHost(machineId) {
      const own = new Set<string>();
      const others = new Map<string, Set<string>>();
      for (const row of keysLike.all(machineId)) {
        const machine = machineById.get(row.machine_id);
        if (machine === null || !isOwnHop(machine, row.hop, row.own)) {
          continue;
        }
        if (machine.id === machineId) {
          own.add(row.fingerprint);
        } else {
          others.set(machine.id, (others.get(machine.id) ?? new Set()).add(row.fingerprint));
        }
      }
      return [...others].flatMap(([id, prints]) => ([...prints].some((print) => own.has(print)) ? [id] : []));
    },
    carriesContainers(machineId) {
      return [machineId, ...fleet.sameHost(machineId)].some(
        (id) => childMachines.all(id).length > 0 || leftBehind.all(id).length > 0,
      );
    },
    hostsContainers(machineId) {
      return [machineId, ...fleet.sameHost(machineId)].some(
        (id) =>
          childMachines.all(id).length > 0 ||
          leftBehind.all(id).length > 0 ||
          poolById.get(id) !== null ||
          grantsOnMachine.all(id).some((grant) => grant.os_user === INCUS_MANAGER),
      );
    },
    leftoverNames(spaceId) {
      return leftIn.all(spaceId).map((row) => row.name);
    },
    leftoversOn(parentId) {
      return leftBehind.all(parentId).map(machineOf);
    },
    markLeftover(machineId, leftover) {
      setLeftover.run(leftover ? 1 : 0, machineId);
    },
    releasePerson(userId) {
      keepLeftovers.run(userId);
      releaseContainers.run(userId);
    },
    upkeep(machineId) {
      const row = upkeepOf.get(machineId);
      return row === null ? null : JSON.parse(row.facts);
    },
    setUpkeep(machineId, checkedAt, facts) {
      putUpkeep.run(machineId, checkedAt, JSON.stringify(facts));
    },
    forgetIncus(machineId) {
      db.transaction(() => {
        dropUpkeep.run(machineId);
        clearPoolFacts.run(machineId);
      })();
    },
    chargedCount(parentId, userId) {
      return countCharged.get(parentId, userId)?.n ?? 0;
    },
    pool(machineId) {
      const row = poolById.get(machineId);
      return row === null ? null : toPool(row);
    },
    pools() {
      return allPools.all().map(toPool);
    },
    setPool(input) {
      db.transaction(() => {
        upsertPool.run(
          input.machineId,
          input.grantId,
          input.openTo,
          input.perPerson,
          input.maxDiskGb,
          input.maxCpus,
          input.maxMemGb,
          now(),
        );
        clearPoolTeams.run(input.machineId);
        for (const teamId of input.openTo === "teams" ? input.teamIds : []) {
          insertPoolTeam.run(input.machineId, teamId);
        }
      })();
      const row = poolById.get(input.machineId);
      if (row === null) {
        throw new Error("the pool was not stored");
      }
      return toPool(row);
    },
    dropPool(machineId) {
      deletePool.run(machineId);
    },
    markHubHost(machineId, isHubHost) {
      setHubHost.run(isHubHost ? 1 : 0, machineId);
    },
    retireGrant(grantId) {
      away.delete(grantId);
      unreadable.delete(grantId);
      retireGrant.run(now(), grantId);
      deleteGrantPools.run(grantId);
    },
    async closeGrant(grantId) {
      pausedAt.delete(grantId);
      if (cleaners.has(grantId) && isRemoved(grantId)) {
        return;
      }
      const connection = connections.get(grantId);
      connections.delete(grantId);
      await connection?.close().catch(() => undefined);
    },
    async cleaning(grants, work, redial = true) {
      const held = typeof grants === "string" ? [grants] : [...grants];
      for (const grantId of held) {
        if (redial && !cleaners.has(grantId)) {
          dialAgain(grantId);
        }
        cleaners.set(grantId, (cleaners.get(grantId) ?? 0) + 1);
      }
      try {
        return await work();
      } finally {
        await Promise.all(held.map(letGo));
      }
    },
    async removeGrant(grantId) {
      fleet.retireGrant(grantId);
      await fleet.closeGrant(grantId);
    },
    async removeMachine(machineId) {
      const machine = machineById.get(machineId);
      if (machine === null) {
        return;
      }
      for (const grant of grantsOnMachine.all(machineId)) {
        await fleet.removeGrant(grant.id);
      }
      deletePool.run(machineId);
      retireMachine.run(now(), machineId);
      await rm(join(hostsDir, `${machine.ssh_alias}.conf`), { force: true });
      routes.delete(machine.ssh_alias);
      await writeConfig();
    },
    async close() {
      closed = true;
      const all = [...connections.values()];
      connections.clear();
      await Promise.all(all.map((connection) => connection.close()));
    },
  };
  return fleet;
}
