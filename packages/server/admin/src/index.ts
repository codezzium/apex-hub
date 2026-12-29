import { ACCOUNTS } from "@apex-hub/server-accounts";
import { FLEET } from "@apex-hub/server-fleet";
import { AUTH, SETTINGS, SPACES, USERS } from "@apex-hub/server-identity";
import { defineServerModule } from "@apex-hub/server-kernel";
import { RUNS } from "@apex-hub/server-runs";
import { SESSIONS } from "@apex-hub/server-sessions";
import { SPACE_CONSOLE } from "@apex-hub/server-spaces";
import { TERMINALS } from "@apex-hub/server-terminals";
import { z } from "zod";
import { ADMIN, createAdminConsole } from "./admin";
import logSql from "./migrations/0001-admin-log.sql" with { type: "text" };

export * from "./admin";

const Id = z.string().min(1).max(64);
const Confirm = z.string().max(100).optional();

export const adminModule = defineServerModule({
  manifest: {
    id: "admin",
    phase: 1,
    core: true,
    dependsOn: ["identity", "fleet", "sessions", "runs", "terminals", "accounts", "spaces"],
  },
  migrations: [{ version: 1, name: "admin-log", sql: logSql }],
  setup(ctx) {
    const spaces = ctx.services.use(SPACES);
    const users = ctx.services.use(USERS);
    const spacesConsole = ctx.services.use(SPACE_CONSOLE);
    const console = createAdminConsole({
      db: ctx.db,
      fleet: ctx.services.use(FLEET),
      users,
      settings: ctx.services.use(SETTINGS),
      auth: ctx.services.use(AUTH),
      sessions: ctx.services.use(SESSIONS),
      runs: ctx.services.use(RUNS),
      terminals: ctx.services.use(TERMINALS),
      accounts: ctx.services.use(ACCOUNTS),
      spaces: ctx.services.use(SPACE_CONSOLE),
      teamsOf: (userId) =>
        spaces
          .ofUser(userId)
          .filter(({ space, membership }) => space.kind === "team" && membership.status === "active").length,
      now: () => ctx.clock.now(),
    });
    ctx.services.provide(ADMIN, console);
    const op = <I, O>(
      name: string,
      input: z.ZodType<I>,
      handler: (args: I, adminId: string) => O | Promise<O>,
      mutation = true,
    ): void => {
      ctx.ops.register(name, {
        realm: "user",
        allow: (principal) => users.get(principal.id)?.admin === true,
        mutation,
        input,
        handler: (args, call) => handler(args, call.principal.id),
      });
    };

    op("overview", z.strictObject({}), () => console.overview(), false);
    op("machines.markHubHost", z.strictObject({ machineId: Id, isHubHost: z.boolean() }), (args, adminId) =>
      console.markHubHost(adminId, args.machineId, args.isHubHost),
    );
    op("machines.remove", z.strictObject({ machineId: Id, confirm: Confirm }), (args, adminId) =>
      console.removeMachine(adminId, args.machineId, args.confirm),
    );
    op("teams.delete", z.strictObject({ spaceId: Id, confirm: Confirm }), (args, adminId) =>
      console.deleteTeam(adminId, args.spaceId, args.confirm),
    );
    op(
      "people.create",
      z.strictObject({
        username: z.string().min(1).max(32),
        displayName: z.string().max(80).optional(),
        locale: z.enum(["en", "tr"]).optional(),
      }),
      (args, adminId) => console.createPerson(adminId, args),
    );
    op("people.setAdmin", z.strictObject({ userId: Id, admin: z.boolean() }), (args, adminId) => {
      const person = console.setAdmin(adminId, args.userId, args.admin);
      if (!args.admin) {
        void spacesConsole.endBarred(args.userId).catch((error: unknown) => {
          ctx.log.warn("sessions of a former admin could not be ended", { userId: args.userId, error });
        });
      }
      void ctx.hooks.emit("spacesChanged", { userIds: [args.userId] });
      return person;
    });
    op("machines.refresh", z.strictObject({ machineId: Id }), async (args) => {
      await spacesConsole.refreshMachine(args.machineId);
      return null;
    });
    op("people.resetLink", z.strictObject({ userId: Id }), (args, adminId) =>
      console.resetLink(adminId, args.userId),
    );
    op("people.delete", z.strictObject({ userId: Id, confirm: z.string().max(100) }), (args, adminId) =>
      console.deletePerson(adminId, args.userId, args.confirm),
    );
    op("grants.remove", z.strictObject({ grantId: Id, confirm: Confirm }), (args, adminId) =>
      console.removeGrant(adminId, args.grantId, args.confirm),
    );
    op(
      "removal.preview",
      z.union([
        z.strictObject({ machineId: Id }),
        z.strictObject({ grantId: Id }),
        z.strictObject({ spaceId: Id, userId: Id.optional() }),
        z.strictObject({ userId: Id }),
      ]),
      (args) => console.preview(args),
      false,
    );
    op(
      "log.list",
      z.strictObject({ limit: z.number().int().min(1).max(500).default(100) }),
      (args) => console.log(args.limit),
      false,
    );
  },
});
