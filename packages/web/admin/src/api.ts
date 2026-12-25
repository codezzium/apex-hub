import {
  ErrorDetailSchema,
  type HostCheck,
  HostCheckSchema,
  HostJobSchema,
  type HostTask,
  HostUpkeepSchema,
  MachineStateSchema,
  type RootWay,
} from "@apex-hub/protocol";
import { type Fetcher, opCaller } from "@apex-hub/web-sync";
import { z } from "zod";

const GrantInfoSchema = z.object({
  id: z.string(),
  userId: z.string(),
  username: z.string(),
  displayName: z.string().default(""),
  osUser: z.string(),
  claudeVersion: z.string().nullable(),
  checkedAt: z.number().nullable(),
  shared: z.boolean(),
  incus: z.string().nullable().default(null),
  problem: ErrorDetailSchema.optional(),
});
export type GrantInfo = z.infer<typeof GrantInfoSchema>;

const FactsSchema = z.object({
  checkedAt: z.number(),
  cpus: z.number().nullable(),
  memTotal: z.number().nullable(),
  memFree: z.number().nullable(),
  diskTotal: z.number().nullable(),
  diskFree: z.number().nullable(),
  poolTotal: z.number().nullable(),
  poolFree: z.number().nullable(),
});
export type FactsInfo = z.infer<typeof FactsSchema>;

const PoolSchema = z.object({
  openTo: z.enum(["everyone", "teams"]),
  teams: z.array(z.object({ id: z.string(), name: z.string() })),
  perPerson: z.number(),
  maxDiskGb: z.number(),
  maxCpus: z.number().nullable().default(null),
  maxMemGb: z.number().nullable().default(null),
  holder: z.string(),
  manager: z.string().default(""),
  blockers: z.array(z.string()).default([]),
  blockersElsewhere: z.number().optional(),
  active: z.boolean(),
});
export type PoolSettings = z.infer<typeof PoolSchema>;

const MachineInfoSchema = z.object({
  id: z.string(),
  name: z.string(),
  hostName: z.string().nullable(),
  isHubHost: z.boolean(),
  kind: z.enum(["host", "container"]).default("host"),
  state: MachineStateSchema.default("ready"),
  stateNote: z.string().nullable().default(null),
  stateReason: ErrorDetailSchema.optional(),
  hostMachine: z.string().nullable().default(null),
  facts: FactsSchema.nullable().default(null),
  pool: PoolSchema.nullable().default(null),
  leftovers: z.number().default(0),
  containers: z.array(z.object({ id: z.string(), name: z.string() })).default([]),
  job: HostJobSchema.nullable().default(null),
  upkeep: HostUpkeepSchema.nullable().default(null),
  grants: z.array(GrantInfoSchema),
});
export type MachineInfo = z.infer<typeof MachineInfoSchema>;

const MemberInfoSchema = z.object({
  userId: z.string(),
  username: z.string(),
  displayName: z.string().default(""),
  role: z.enum(["owner", "admin", "member"]),
  status: z.enum(["invited", "active"]),
});
export type MemberInfo = z.infer<typeof MemberInfoSchema>;

const SpaceInfoSchema = z.object({
  space: z.object({ id: z.string(), kind: z.enum(["personal", "team"]), name: z.string() }),
  members: z.array(MemberInfoSchema),
  machines: z.array(MachineInfoSchema),
});
export type SpaceInfo = z.infer<typeof SpaceInfoSchema>;

const PersonInfoSchema = z.object({
  id: z.string(),
  username: z.string(),
  displayName: z.string(),
  admin: z.boolean(),
  hasPassword: z.boolean(),
  grants: z.number(),
  teams: z.number(),
});
export type PersonInfo = z.infer<typeof PersonInfoSchema>;

const OverviewSchema = z.object({
  hubId: z.string(),
  people: z.array(PersonInfoSchema),
  spaces: z.array(SpaceInfoSchema),
});
export type OverviewInfo = z.infer<typeof OverviewSchema>;

const PreviewSchema = z.object({ busy: z.number(), looping: z.number(), idle: z.number() });
export type PreviewInfo = z.infer<typeof PreviewSchema>;

const LogSchema = z.array(
  z.object({
    id: z.string(),
    ts: z.number(),
    adminId: z.string().default(""),
    action: z.string(),
    detail: z.record(z.string(), z.unknown()),
  }),
);
export type LogInfo = z.infer<typeof LogSchema>[number];

const TargetsSchema = z.object({
  people: z.array(z.object({ id: z.string(), username: z.string(), displayName: z.string() })),
  teams: z.array(z.object({ id: z.string(), name: z.string() })),
});
export type TargetsInfo = z.infer<typeof TargetsSchema>;

export interface PoolInput {
  readonly machineId: string;
  readonly openTo: "everyone" | "teams";
  readonly teamIds: readonly string[];
  readonly perPerson: number;
  readonly maxDiskGb: number;
  readonly maxCpus: number | null;
  readonly maxMemGb: number | null;
}

export interface ContainerInput {
  readonly poolId: string;
  readonly name: string;
  readonly target: { readonly userId: string } | { readonly spaceId: string };
  readonly diskGb: number;
}

const MadeSchema = z.object({ name: z.string() });
const CreatedSchema = z.object({ person: PersonInfoSchema, link: z.string() });
const UpdatesSchema = z.object({
  latest: z.string().nullable(),
  checkedAt: z.number().nullable(),
  error: z.string().nullable(),
  running: z.boolean(),
  everyMinutes: z.number().nullable(),
  targets: z.array(
    z.object({
      machineId: z.string(),
      machineName: z.string(),
      osUser: z.string(),
      from: z.string().nullable(),
      to: z.string(),
      state: z.enum(["current", "updating", "updated", "behind", "failed", "unreachable"]),
      message: z.string().nullable(),
      reason: ErrorDetailSchema.optional(),
      at: z.number(),
    }),
  ),
});
export type UpdatesInfo = z.infer<typeof UpdatesSchema>;

const LinkSchema = z.object({ link: z.string() });
const LeftoverSchema = z.object({ leftovers: z.array(z.string()) });

export interface HostRunInput {
  readonly machineId: string;
  readonly task: HostTask;
  readonly way: RootWay;
  readonly roomGb?: number;
  readonly target?: string;
  readonly confirm?: string;
}

export interface AdminApi {
  overview(): Promise<OverviewInfo>;
  setAdmin(userId: string, admin: boolean): Promise<void>;
  markHubHost(machineId: string, isHubHost: boolean): Promise<void>;
  refreshMachine(machineId: string): Promise<void>;
  removeMachine(machineId: string, confirm?: string): Promise<readonly string[]>;
  createPerson(input: { username: string; displayName?: string; locale?: string }): Promise<{
    person: PersonInfo;
    link: string;
  }>;
  resetLink(userId: string): Promise<string>;
  deletePerson(userId: string, confirm: string): Promise<readonly string[]>;
  removeGrant(grantId: string, confirm?: string): Promise<readonly string[]>;
  deleteTeam(spaceId: string, confirm: string): Promise<readonly string[]>;
  preview(scope: { machineId: string } | { grantId: string } | { userId: string }): Promise<PreviewInfo>;
  log(): Promise<readonly LogInfo[]>;
  setPool(input: PoolInput): Promise<void>;
  stopPool(machineId: string): Promise<void>;
  hostCheck(machineId: string, task: HostTask, way: RootWay): Promise<HostCheck>;
  hostRun(input: HostRunInput): Promise<void>;
  containerTargets(): Promise<TargetsInfo>;
  createContainer(input: ContainerInput): Promise<string>;
  claudeUpdates(): Promise<UpdatesInfo>;
  checkClaudeUpdates(): Promise<UpdatesInfo>;
}

export function adminApi(fetcher: Fetcher): AdminApi {
  const op = opCaller(fetcher);
  return {
    overview: async () => OverviewSchema.parse(await op("admin.overview", {})),
    setAdmin: async (userId, admin) => {
      await op("admin.people.setAdmin", { userId, admin }, true);
    },
    refreshMachine: async (machineId) => {
      await op("admin.machines.refresh", { machineId }, true);
    },
    markHubHost: async (machineId, isHubHost) => {
      await op("admin.machines.markHubHost", { machineId, isHubHost }, true);
    },
    removeMachine: async (machineId, confirm) =>
      LeftoverSchema.parse(
        await op("admin.machines.remove", { machineId, ...(confirm === undefined ? {} : { confirm }) }, true),
      ).leftovers,
    createPerson: async (input) => CreatedSchema.parse(await op("admin.people.create", input, true)),
    resetLink: async (userId) => LinkSchema.parse(await op("admin.people.resetLink", { userId }, true)).link,
    deletePerson: async (userId, confirm) =>
      LeftoverSchema.parse(await op("admin.people.delete", { userId, confirm }, true)).leftovers,
    removeGrant: async (grantId, confirm) =>
      LeftoverSchema.parse(
        await op("admin.grants.remove", { grantId, ...(confirm === undefined ? {} : { confirm }) }, true),
      ).leftovers,
    deleteTeam: async (spaceId, confirm) =>
      LeftoverSchema.parse(await op("admin.teams.delete", { spaceId, confirm }, true)).leftovers,
    preview: async (scope) => PreviewSchema.parse(await op("admin.removal.preview", scope)),
    log: async () => LogSchema.parse(await op("admin.log.list", { limit: 30 })),
    setPool: async (input) => {
      await op("spaces.setPool", input, true);
    },
    stopPool: async (machineId) => {
      await op("spaces.stopPool", { machineId }, true);
    },
    hostCheck: async (machineId, task, way) =>
      HostCheckSchema.parse(await op("spaces.hostCheck", { machineId, task, way })),
    hostRun: async (input) => {
      await op("spaces.hostRun", input, true);
    },
    containerTargets: async () => TargetsSchema.parse(await op("spaces.containerTargets", {})),
    createContainer: async (input) => MadeSchema.parse(await op("spaces.createContainer", input, true)).name,
    claudeUpdates: async () => UpdatesSchema.parse(await op("updates.status", {})),
    checkClaudeUpdates: async () => UpdatesSchema.parse(await op("updates.check", {}, true)),
  };
}
