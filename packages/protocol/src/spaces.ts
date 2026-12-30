import { z } from "zod";
import { ErrorDetailSchema } from "./errors";

export const SPACES_TOPIC = "spaces";

export const SpaceKindSchema = z.enum(["personal", "team"]);
export type SpaceKind = z.infer<typeof SpaceKindSchema>;

export const SpaceRoleSchema = z.enum(["owner", "admin", "member"]);
export type SpaceRole = z.infer<typeof SpaceRoleSchema>;

export const MemberStatusSchema = z.enum(["invited", "active"]);
export type MemberStatus = z.infer<typeof MemberStatusSchema>;

export const SpaceSummarySchema = z.object({
  id: z.string(),
  kind: SpaceKindSchema,
  name: z.string(),
  role: SpaceRoleSchema,
  status: MemberStatusSchema,
  invitedBy: z.string().nullable(),
  members: z.number(),
});
export type SpaceSummary = z.infer<typeof SpaceSummarySchema>;

export const SpaceListSchema = z.array(SpaceSummarySchema);

export const MemberInfoSchema = z.object({
  userId: z.string(),
  username: z.string(),
  displayName: z.string(),
  role: SpaceRoleSchema,
  status: MemberStatusSchema,
});
export type MemberInfo = z.infer<typeof MemberInfoSchema>;

export const CLAUDE_UPDATE_STATES = ["updating", "failed", "behind"] as const;
export const ClaudeUpdateSchema = z.object({
  state: z.enum(CLAUDE_UPDATE_STATES),
  to: z.string(),
  message: z.string().nullable(),
  reason: ErrorDetailSchema.optional(),
});
export type ClaudeUpdate = z.infer<typeof ClaudeUpdateSchema>;

export const SpaceGrantSchema = z.object({
  id: z.string(),
  userId: z.string(),
  username: z.string(),
  displayName: z.string(),
  osUser: z.string(),
  claudeVersion: z.string().nullable(),
  claudeUpdate: ClaudeUpdateSchema.nullable(),
  checkedAt: z.number().nullable(),
  shared: z.boolean(),
  incus: z.string().nullable(),
  problem: ErrorDetailSchema.optional(),
});
export type SpaceGrant = z.infer<typeof SpaceGrantSchema>;

export const MachineFactsSchema = z.object({
  checkedAt: z.number(),
  cpus: z.number().nullable(),
  memTotal: z.number().nullable(),
  memFree: z.number().nullable(),
  diskTotal: z.number().nullable(),
  diskFree: z.number().nullable(),
  poolTotal: z.number().nullable(),
  poolFree: z.number().nullable(),
});
export type MachineFactsWire = z.infer<typeof MachineFactsSchema>;

export const MachineStateSchema = z.enum(["creating", "ready", "failed"]);
export type MachineStateWire = z.infer<typeof MachineStateSchema>;

export const ContainerInfoSchema = z.object({
  id: z.string(),
  name: z.string(),
  spaceName: z.string(),
  state: MachineStateSchema,
  diskGb: z.number().nullable(),
  diskUsed: z.number().nullable(),
});
export type ContainerInfo = z.infer<typeof ContainerInfoSchema>;

export const PoolOpenToSchema = z.enum(["everyone", "teams"]);
export type PoolOpenTo = z.infer<typeof PoolOpenToSchema>;

export const SshKeyInfoSchema = z.object({
  name: z.string(),
  private: z.boolean(),
  type: z.string().nullable(),
  bits: z.number().nullable(),
  fingerprint: z.string().nullable(),
  comment: z.string().nullable(),
  publicKey: z.string().nullable(),
});
export type SshKeyInfo = z.infer<typeof SshKeyInfoSchema>;

export const GithubCheckSchema = z.object({
  state: z.enum(["ok", "denied", "unreachable"]),
  user: z.string().nullable(),
  detail: z.string(),
});
export type GithubCheck = z.infer<typeof GithubCheckSchema>;

export const CloneInfoSchema = z.object({
  folder: z.string(),
  state: z.enum(["running", "done", "failed"]),
  url: z.string(),
  last: z.string(),
  reason: ErrorDetailSchema.optional(),
});
export type CloneInfo = z.infer<typeof CloneInfoSchema>;

export const SshKeyListSchema = z.array(SshKeyInfoSchema);
export const CloneListSchema = z.array(CloneInfoSchema);
export const KeySavedSchema = z.object({ name: z.string() });
export const KeyMadeSchema = z.object({ name: z.string(), publicKey: z.string() });
export const CloneStartedSchema = z.object({ folder: z.string() });

export const PoolInfoSchema = z.object({
  openTo: PoolOpenToSchema,
  teams: z.array(z.object({ id: z.string(), name: z.string() })),
  perPerson: z.number(),
  maxDiskGb: z.number(),
  maxCpus: z.number().nullable().default(null),
  maxMemGb: z.number().nullable().default(null),
  holder: z.string(),
  manager: z.string(),
  blockers: z.array(z.string()),
  blockersElsewhere: z.number().optional(),
  active: z.boolean(),
});
export type PoolInfo = z.infer<typeof PoolInfoSchema>;

export const PoolChoiceSchema = z.object({
  machineId: z.string(),
  name: z.string(),
  maxDiskGb: z.number(),
  maxCpus: z.number().nullable().default(null),
  maxMemGb: z.number().nullable().default(null),
  poolFree: z.number().nullable(),
  perPerson: z.number(),
  left: z.number(),
});
export type PoolChoice = z.infer<typeof PoolChoiceSchema>;

export const HostTaskSchema = z.enum(["prepare", "update", "undo"]);
export type HostTask = z.infer<typeof HostTaskSchema>;

export const RootWaySchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("root") }),
  z.object({ kind: z.literal("sudo"), grantId: z.string().min(1).max(64) }),
  z.object({ kind: z.literal("manual") }),
]);
export type RootWay = z.infer<typeof RootWaySchema>;

export const HostStepSchema = z.enum([
  "source",
  "incus",
  "storage",
  "user",
  "docker",
  "dockerRule",
  "network",
  "selftest",
  "package",
  "members",
  "objects",
  "account",
  "packages",
]);
export type HostStep = z.infer<typeof HostStepSchema>;

export const HostBlockerSchema = z.enum([
  "os",
  "proxmox",
  "arch",
  "system",
  "container",
  "lxd",
  "incus",
  "firewall",
  "internet",
  "sudo",
  "foreign",
  "nothing",
  "newest",
  "unknown",
]);
export type HostBlocker = z.infer<typeof HostBlockerSchema>;

export const HostFactsSchema = z.object({
  system: z.string(),
  kernel: z.string(),
  arch: z.string(),
  freeBytes: z.number().nullable(),
  docker: z.boolean(),
  incus: z.string().nullable(),
  incusAdmins: z.array(z.string()),
});
export type HostFacts = z.infer<typeof HostFactsSchema>;

export const HostCheckSchema = z.object({
  task: HostTaskSchema,
  access: z.enum(["ok", "denied", "unreachable", "none"]),
  detected: z.boolean(),
  facts: HostFactsSchema.nullable(),
  blockers: z.array(HostBlockerSchema),
  steps: z.array(z.object({ id: HostStepSchema, done: z.boolean() })),
  needsRoom: z.boolean(),
  running: HostTaskSchema.nullable(),
  update: z.object({ from: z.string(), to: z.string() }).nullable(),
  containers: z.array(z.string()),
  publicKey: z.string(),
  script: z.string(),
  args: z.array(z.string()),
});
export type HostCheck = z.infer<typeof HostCheckSchema>;

export const HostJobSchema = z.object({
  task: HostTaskSchema,
  state: z.enum(["running", "failed", "done"]),
  phase: z.enum(["root", "access", "network", "members", "selftest", "cleanup"]),
  steps: z.array(z.string()),
  checks: z.array(z.object({ name: z.string(), ok: z.boolean() })),
  error: z.string().nullable(),
  reason: ErrorDetailSchema.optional(),
  at: z.number(),
});
export type HostJob = z.infer<typeof HostJobSchema>;

export const HostUpkeepSchema = z.object({
  checkedAt: z.number(),
  incus: z
    .object({
      installed: z.string(),
      newest: z.string().nullable(),
      newer: z.boolean(),
      byHub: z.boolean(),
      held: z.boolean(),
    })
    .nullable(),
  reboot: z.object({ running: z.string(), installed: z.string().nullable() }).nullable(),
  autoUpdates: z.boolean().nullable(),
});
export type HostUpkeep = z.infer<typeof HostUpkeepSchema>;

export const PREPARE_ROOM_GB = { min: 10, max: 4000, default: 100 } as const;

export const SpaceMachineSchema = z.object({
  id: z.string(),
  name: z.string(),
  hostName: z.string().nullable(),
  port: z.number().nullable(),
  proxyJump: z.array(z.string()),
  isHubHost: z.boolean(),
  createdAt: z.number(),
  kind: z.enum(["host", "container"]),
  state: MachineStateSchema,
  stateNote: z.string().nullable(),
  stateReason: ErrorDetailSchema.optional(),
  diskGb: z.number().nullable(),
  diskUsed: z.number().nullable(),
  diskMax: z.number().nullable().default(null),
  hostMachine: z.string().nullable(),
  facts: MachineFactsSchema.nullable(),
  containers: z.array(ContainerInfoSchema),
  leftovers: z.number().default(0),
  pool: PoolInfoSchema.nullable(),
  job: HostJobSchema.nullable().default(null),
  upkeep: HostUpkeepSchema.nullable().default(null),
  grants: z.array(SpaceGrantSchema),
});
export type SpaceMachine = z.infer<typeof SpaceMachineSchema>;

export const SpaceDetailSchema = z.object({
  space: SpaceSummarySchema,
  canManage: z.boolean(),
  publicKey: z.string().nullable(),
  members: z.array(MemberInfoSchema),
  machines: z.array(SpaceMachineSchema),
  pools: z.array(PoolChoiceSchema),
});
export type SpaceDetail = z.infer<typeof SpaceDetailSchema>;

export const ProbeResultSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("ok") }),
  z.object({
    state: z.enum(["host_key", "host_key_changed"]),
    hop: z.string(),
    hopName: z.string(),
    jump: z.boolean().optional(),
    presented: z.object({ type: z.string(), fingerprint: z.string(), key: z.string() }),
  }),
  z.object({
    state: z.enum(["auth_failed", "unreachable", "error"]),
    message: z.string(),
    reason: ErrorDetailSchema.optional(),
  }),
]);
export type ProbeResult = z.infer<typeof ProbeResultSchema>;

export const MachineEditedSchema = z.object({
  machine: SpaceMachineSchema,
  unreached: ProbeResultSchema.nullable(),
  otherComputer: z.boolean().default(false),
});
export type MachineEdited = z.infer<typeof MachineEditedSchema>;

export const RemovalPreviewSchema = z.object({
  busy: z.number(),
  looping: z.number(),
  idle: z.number(),
  people: z.array(z.object({ username: z.string(), busy: z.number(), looping: z.number() })),
});
export type RemovalPreview = z.infer<typeof RemovalPreviewSchema>;

export const RemovalResultSchema = RemovalPreviewSchema.extend({ leftovers: z.array(z.string()) });
export type RemovalResult = z.infer<typeof RemovalResultSchema>;

export const GrantAddedSchema = z.object({
  grant: SpaceGrantSchema,
  copies: z.object({ copied: z.number(), failed: z.number() }),
});
export type GrantAdded = z.infer<typeof GrantAddedSchema>;

export const ContainerTargetsSchema = z.object({
  people: z.array(z.object({ id: z.string(), username: z.string(), displayName: z.string() })),
  teams: z.array(z.object({ id: z.string(), name: z.string() })),
});
export type ContainerTargets = z.infer<typeof ContainerTargetsSchema>;

export const CONTAINER_DISK_GB = { min: 5, max: 2000, default: 100 } as const;
export const POOL_PER_PERSON = { min: 1, max: 50, default: 2 } as const;
export const POOL_DISK_DEFAULT_GB = 50;
export const POOL_CPUS = { min: 1, max: 1024 } as const;
export const POOL_MEM_GB = { min: 1, max: 8192 } as const;
export const CONTAINER_USER = "dev";
export const INCUS_MANAGER = "apex-incus";
