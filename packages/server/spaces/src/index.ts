import {
  CONTAINER_DISK_GB,
  HostTaskSchema,
  POOL_CPUS,
  POOL_MEM_GB,
  POOL_PER_PERSON,
  PoolOpenToSchema,
  PREPARE_ROOM_GB,
  RootWaySchema,
  SPACES_TOPIC,
  SpaceRoleSchema,
} from "@apex-hub/protocol";
import { ACCOUNTS } from "@apex-hub/server-accounts";
import { FLEET } from "@apex-hub/server-fleet";
import { SPACES, USERS } from "@apex-hub/server-identity";
import { defineServerModule } from "@apex-hub/server-kernel";
import { PROJECTIONS } from "@apex-hub/server-projections";
import { RUNS } from "@apex-hub/server-runs";
import { SESSIONS } from "@apex-hub/server-sessions";
import { TERMINALS } from "@apex-hub/server-terminals";
import { CLAUDE_UPDATES } from "@apex-hub/server-updates";
import { z } from "zod";
import { type Actor, createSpaceConsole, SPACE_CONSOLE } from "./console";
import { createWorkbench, PRIVATE_KEY_LIMIT } from "./workbench";

export * from "./console";
export { type ImageNames, type IncusNames, imageNames, incusNames } from "./containers";

const Id = z.string().min(1).max(64);
const OsUser = z.string().min(1).max(32);
const Confirm = z.string().max(100).optional();
const TeamName = z.string().min(1).max(64);
const HOUR_MS = 3_600_000;
const FIRST_CHECK_MS = 3 * 60_000;

export const spacesModule = defineServerModule({
  manifest: {
    id: "spaces",
    phase: 1,
    core: true,
    dependsOn: ["identity", "fleet", "projections", "sessions", "runs", "terminals", "accounts", "updates"],
  },
  settings: z.strictObject({
    hostCheckHours: z.number().min(0).max(168).default(12),
  }),
  setup(ctx) {
    const updates = ctx.services.use(CLAUDE_UPDATES);
    const console = createSpaceConsole({
      fleet: ctx.services.use(FLEET),
      users: ctx.services.use(USERS),
      spaces: ctx.services.use(SPACES),
      sessions: ctx.services.use(SESSIONS),
      runs: ctx.services.use(RUNS),
      terminals: ctx.services.use(TERMINALS),
      projections: ctx.services.use(PROJECTIONS),
      accounts: ctx.services.use(ACCOUNTS),
      now: () => ctx.clock.now(),
      claudeUpdate: (grantId) => {
        const status = updates.stateOf(grantId);
        return status === null ||
          (status.state !== "updating" && status.state !== "failed" && status.state !== "behind")
          ? null
          : {
              state: status.state,
              to: status.to,
              message: status.message,
              ...(status.reason === undefined ? {} : { reason: status.reason }),
            };
      },
      emit: {
        grantAdded: (grantId, userId) => {
          void ctx.hooks.emit("grantAdded", { grantId, userId });
        },
        grantRemoved: (grantId, userId) => {
          void ctx.hooks.emit("grantRemoved", { grantId, userId });
        },
        spacesChanged: (userIds) => {
          void ctx.hooks.emit("spacesChanged", { userIds });
        },
        sessionState: (sessionId) => {
          void ctx.hooks.emit("sessionState", { sessionId });
        },
      },
    });
    ctx.services.provide(SPACE_CONSOLE, console);
    ctx.services.use(FLEET).onLink(({ machineId }) => console.machineChanged(machineId));

    const everyMs = ctx.settings.hostCheckHours * HOUR_MS;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let stopped = false;
    let started = false;
    const round = async (): Promise<void> => {
      const due = console.upkeepDue(started ? everyMs : 0);
      started = true;
      for (const machine of due) {
        if (stopped) {
          return;
        }
        await console
          .checkUpkeep(machine.id)
          .catch((error: unknown) => ctx.log.warn("host check failed", { machine: machine.name, error }));
      }
    };
    const schedule = (delay: number): void => {
      if (stopped || everyMs === 0) {
        return;
      }
      timer = setTimeout(() => {
        void round().finally(() => schedule(Math.min(HOUR_MS, everyMs)));
      }, delay);
      timer.unref?.();
    };
    ctx.lifecycle.onStart(() => schedule(FIRST_CHECK_MS));
    ctx.lifecycle.onStop(() => {
      stopped = true;
      if (timer !== null) {
        clearTimeout(timer);
      }
    });
    ctx.topics.register(SPACES_TOPIC, { realm: "user", keyed: false, authorize: () => true });

    const op = <I, O>(
      name: string,
      input: z.ZodType<I>,
      handler: (args: I, userId: string) => O | Promise<O>,
      mutation = true,
    ): void => {
      ctx.ops.register(name, {
        realm: "user",
        mutation,
        input,
        handler: (args, call) => handler(args, call.principal.id),
      });
    };
    const me = (userId: string): Actor => ({ kind: "user", id: userId });
    const users = ctx.services.use(USERS);
    const bench = createWorkbench(
      ctx.services.use(FLEET),
      (userId) => users.get(userId)?.username ?? "someone",
      (userId) => users.get(userId)?.admin === true,
    );
    const Grant = z.strictObject({ grantId: Id });
    const Folder = z.string().min(1).max(100);
    op("keys", Grant, (args, userId) => bench.keys(userId, args.grantId), false);
    op(
      "uploadKey",
      z.strictObject({ grantId: Id, privateKey: z.string().min(1).max(PRIVATE_KEY_LIMIT) }),
      (args, userId) => bench.uploadKey(userId, args.grantId, args.privateKey),
    );
    op("generateKey", Grant, (args, userId) => bench.generateKey(userId, args.grantId));
    op(
      "removeKey",
      z.strictObject({ grantId: Id, name: z.string().min(1).max(32) }),
      async (args, userId) => {
        await bench.removeKey(userId, args.grantId, args.name);
        return null;
      },
    );
    op("github", Grant, (args, userId) => bench.github(userId, args.grantId), false);
    op(
      "clone",
      z.strictObject({ grantId: Id, url: z.string().min(1).max(500), folder: Folder.optional() }),
      (args, userId) => bench.clone(userId, args.grantId, args.url, args.folder),
    );
    op("clones", Grant, (args, userId) => bench.clones(userId, args.grantId), false);
    op("dismissClone", z.strictObject({ grantId: Id, folder: Folder }), async (args, userId) => {
      await bench.dismissClone(userId, args.grantId, args.folder);
      return null;
    });

    op("list", z.strictObject({}), (_args, userId) => console.list(userId), false);
    op(
      "detail",
      z.strictObject({ spaceId: Id }),
      (args, userId) => console.detail(userId, args.spaceId),
      false,
    );
    op("createTeam", z.strictObject({ name: TeamName }), (args, userId) =>
      console.createTeam(userId, args.name),
    );
    op("rename", z.strictObject({ spaceId: Id, name: TeamName }), (args, userId) =>
      console.rename(userId, args.spaceId, args.name),
    );
    op("deleteTeam", z.strictObject({ spaceId: Id, confirm: Confirm }), (args, userId) =>
      console.deleteTeam(me(userId), args.spaceId, args.confirm),
    );
    op("invite", z.strictObject({ spaceId: Id, username: z.string().min(1).max(32) }), (args, userId) =>
      console.invite(userId, args.spaceId, args.username),
    );
    op("respond", z.strictObject({ spaceId: Id, accept: z.boolean() }), (args, userId) =>
      console.respond(userId, args.spaceId, args.accept),
    );
    op("leave", z.strictObject({ spaceId: Id, confirm: Confirm }), (args, userId) =>
      console.leave(userId, args.spaceId, args.confirm),
    );
    op("removeMember", z.strictObject({ spaceId: Id, userId: Id, confirm: Confirm }), (args, userId) =>
      console.removeMember(userId, args.spaceId, args.userId, args.confirm),
    );
    op("setRole", z.strictObject({ spaceId: Id, userId: Id, role: SpaceRoleSchema }), (args, userId) =>
      console.setRole(userId, args.spaceId, args.userId, args.role),
    );
    const address = {
      hostName: z.string().min(1).max(253),
      port: z.number().int().min(1).max(65535).optional(),
      proxyJump: z.array(z.string().min(1).max(300)).max(4).optional(),
    };
    op(
      "addMachine",
      z.strictObject({ spaceId: Id, name: z.string().min(1).max(64), ...address }),
      ({ spaceId, ...input }, userId) => console.addMachine(userId, spaceId, input),
    );
    op(
      "editMachine",
      z.strictObject({
        machineId: Id,
        name: z.string().min(1).max(64).optional(),
        address: z.strictObject({ user: OsUser, ...address }).optional(),
        trusted: z.array(z.string().min(1).max(200)).max(8).optional(),
      }),
      ({ machineId, ...input }, userId) => console.editMachine(userId, machineId, input),
    );
    op(
      "checkMachine",
      z.strictObject({ machineId: Id, user: OsUser }),
      (args, userId) => console.checkMachine(userId, args.machineId, args.user),
      false,
    );
    op(
      "pinHostKey",
      z.strictObject({ machineId: Id, user: OsUser, fingerprint: z.string().min(1).max(200) }),
      (args, userId) => console.pinHostKey(userId, args.machineId, args.user, args.fingerprint),
    );
    op("removeMachine", z.strictObject({ machineId: Id, confirm: Confirm }), (args, userId) =>
      console.removeMachine(me(userId), args.machineId, args.confirm),
    );
    op(
      "addGrant",
      z.strictObject({
        machineId: Id,
        userId: Id,
        osUser: OsUser,
        confirmHubHost: Confirm,
        confirmShared: z.boolean().optional(),
      }),
      (args, userId) => console.addGrant(userId, args),
    );
    op("containerTargets", z.strictObject({}), (_args, userId) => console.containerTargets(userId), false);
    op(
      "createContainer",
      z.strictObject({
        poolId: Id,
        name: z.string().min(1).max(64),
        target: z.union([z.strictObject({ userId: Id }), z.strictObject({ spaceId: Id })]),
        diskGb: z.number().int().min(CONTAINER_DISK_GB.min).max(CONTAINER_DISK_GB.max),
      }),
      (args, userId) => console.createContainer(userId, args),
    );
    op(
      "setPool",
      z.strictObject({
        machineId: Id,
        openTo: PoolOpenToSchema,
        teamIds: z.array(Id).max(100),
        perPerson: z.number().int().min(POOL_PER_PERSON.min).max(POOL_PER_PERSON.max),
        maxDiskGb: z.number().int().min(CONTAINER_DISK_GB.min).max(CONTAINER_DISK_GB.max),
        maxCpus: z.number().int().min(POOL_CPUS.min).max(POOL_CPUS.max).nullable().optional(),
        maxMemGb: z.number().int().min(POOL_MEM_GB.min).max(POOL_MEM_GB.max).nullable().optional(),
      }),
      (args, userId) => console.setPool(userId, args),
    );
    op(
      "resizeContainer",
      z.strictObject({
        machineId: Id,
        diskGb: z.number().int().min(CONTAINER_DISK_GB.min).max(CONTAINER_DISK_GB.max),
      }),
      (args, userId) => console.resizeContainer(userId, args.machineId, args.diskGb),
    );
    op(
      "hostCheck",
      z.strictObject({ machineId: Id, task: HostTaskSchema, way: RootWaySchema }),
      (args, userId) => console.hostCheck(userId, args.machineId, args.task, args.way),
      false,
    );
    op(
      "hostRun",
      z.strictObject({
        machineId: Id,
        task: HostTaskSchema,
        way: RootWaySchema,
        roomGb: z.number().int().min(PREPARE_ROOM_GB.min).max(PREPARE_ROOM_GB.max).optional(),
        target: z.string().min(1).max(120).optional(),
        confirm: Confirm,
      }),
      (args, userId) => console.hostRun(userId, args),
    );
    op("stopPool", z.strictObject({ machineId: Id }), (args, userId) =>
      console.stopPool(userId, args.machineId),
    );
    op("checkGrant", z.strictObject({ grantId: Id }), (args, userId) =>
      console.checkGrant(me(userId), args.grantId),
    );
    op("removeGrant", z.strictObject({ grantId: Id, confirm: Confirm }), (args, userId) =>
      console.removeGrant(me(userId), args.grantId, args.confirm),
    );
    op(
      "preview",
      z.union([
        z.strictObject({ machineId: Id }),
        z.strictObject({ grantId: Id }),
        z.strictObject({ spaceId: Id, userId: Id.optional() }),
      ]),
      (args, userId) => console.preview(me(userId), args),
      false,
    );
  },
});
