import { type HubError, MACHINE_PATH_CHARS, refuse } from "@apex-hub/protocol";
import { TERMINAL_ID, TerminalSizeSchema } from "@apex-hub/protocol/terminals";
import { FLEET, machineRefusal } from "@apex-hub/server-fleet";
import { USERS } from "@apex-hub/server-identity";
import { defineServerModule } from "@apex-hub/server-kernel";
import { hostBlock, refuseBlocked, SESSIONS } from "@apex-hub/server-sessions";
import { z } from "zod";
import terminalsSql from "./migrations/0001-terminals.sql" with { type: "text" };
import { createTerminalStore } from "./store";
import { createTerminals, TERMINALS, type TerminalPlace } from "./terminals";

export type { KeptRow } from "./store";
export * from "./terminals";

const Id = z.string().regex(TERMINAL_ID);
const Other = z.string().min(1).max(64);
const Folder = z
  .string()
  .min(1)
  .max(MACHINE_PATH_CHARS)
  .refine((path) => !/\p{Cc}/u.test(path), "a path holds no control characters");
const Beside = z.union([
  z.strictObject({ sessionId: Other }),
  z.strictObject({ terminalId: Id }),
  z.strictObject({ grantId: Other, cwd: Folder }),
]);

export const terminalsModule = defineServerModule({
  manifest: { id: "terminals", phase: 2, core: true, dependsOn: ["identity", "fleet", "sessions"] },
  migrations: [{ version: 1, name: "terminals", sql: terminalsSql }],
  setup(ctx) {
    const fleet = ctx.services.use(FLEET);
    const sessions = ctx.services.use(SESSIONS);
    const users = ctx.services.use(USERS);
    const refusalFor = (userId: string, grantId: string): HubError | null => {
      const grant = fleet.grantsOf(userId).find(({ id }) => id === grantId);
      if (grant === undefined) {
        return refuse("access_gone");
      }
      const block = hostBlock(fleet, grant, users.get(userId)?.admin === true);
      return block === null ? null : refuseBlocked(grant, block);
    };
    const holds = (userId: string, grantId: string): boolean => refusalFor(userId, grantId) === null;
    const allowed = (userId: string, place: TerminalPlace): TerminalPlace => {
      const refusal = refusalFor(userId, place.grantId);
      if (refusal !== null) {
        throw refusal;
      }
      return place;
    };
    const terminals = createTerminals({
      hubId: fleet.hubId,
      store: createTerminalStore(ctx.db),
      now: () => ctx.clock.now(),
      log: ctx.log,
      transport: (grantId, purpose) => fleet.transportFor(grantId, purpose),
      holds,
      machineName: (grantId) => fleet.grant(grantId)?.machineName ?? "",
      refusal: (grantId, error) => {
        const grant = fleet.grant(grantId);
        return machineRefusal(error, { machine: grant?.machineName ?? "", user: grant?.osUser ?? "" });
      },
    });
    ctx.services.provide(TERMINALS, terminals);
    const placeOf = (userId: string, beside: z.infer<typeof Beside>): TerminalPlace => {
      if ("sessionId" in beside) {
        const { cwd, grant } = sessions.placeOf(userId, beside.sessionId);
        return allowed(userId, { grantId: grant.id, cwd });
      }
      return allowed(userId, "terminalId" in beside ? terminals.placeOf(userId, beside.terminalId) : beside);
    };
    ctx.ops.register("open", {
      realm: "user",
      input: z.strictObject({ id: Id, beside: Beside, size: TerminalSizeSchema }),
      handler: ({ id, beside, size }, { principal }) =>
        terminals.open(principal.id, id, placeOf(principal.id, beside), size),
    });
    ctx.ops.register("list", {
      realm: "user",
      input: z.strictObject({}),
      handler: (_args, { principal }) => ({ items: terminals.list(principal.id) }),
    });
    ctx.ops.register("close", {
      realm: "user",
      input: z.strictObject({ id: Id, sure: z.boolean() }),
      handler: ({ id, sure }, { principal }) => terminals.close(principal.id, id, sure),
    });
    ctx.sockets.register({
      realm: "user",
      open: (principal, id) => terminals.socket(principal.id, id),
    });
    ctx.hooks.on("principalRevoked", ({ principalId }) => terminals.signedOut(principalId));
    ctx.hooks.on("grantRemoved", ({ grantId }) => {
      void terminals.settleGrant(grantId);
    });
    ctx.lifecycle.onStart(() => {
      void terminals
        .start()
        .catch((error: unknown) => ctx.log.error("terminals did not come back", { error }));
    });
    ctx.lifecycle.onStop(() => terminals.stop());
  },
});
