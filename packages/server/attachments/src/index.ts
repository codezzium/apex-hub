import { join } from "node:path";
import { FILE_LIMITS, FileIdSchema, FileModeSchema, refuse } from "@apex-hub/protocol";
import { FLEET } from "@apex-hub/server-fleet";
import { SETTINGS, USERS } from "@apex-hub/server-identity";
import { defineServerModule } from "@apex-hub/server-kernel";
import { PROJECTIONS } from "@apex-hub/server-projections";
import { RUNS } from "@apex-hub/server-runs";
import { hostBlock, refuseBlocked, SESSIONS } from "@apex-hub/server-sessions";
import { z } from "zod";
import { ATTACHMENT_LIMITS, createAttachments } from "./attachments";
import { createFileDisk } from "./disk";
import { type Access, createFolders } from "./folders";
import migrationSql from "./migrations/0001-attachments.sql" with { type: "text" };
import { createLineWriter } from "./writer";

export * from "./attachments";
export * from "./detect";
export * from "./disk";
export * from "./folders";
export * from "./machine";
export * from "./names";
export * from "./writer";

const HOUR = 60 * 60 * 1000;
const STALL_MS = 60_000;

export const attachmentsModule = defineServerModule({
  manifest: {
    id: "attachments",
    phase: 1,
    core: true,
    dependsOn: ["identity", "fleet", "projections", "runs", "sessions"],
  },
  migrations: [{ version: 1, name: "attachments", sql: migrationSql }],
  setup(ctx) {
    const fleet = ctx.services.use(FLEET);
    const users = ctx.services.use(USERS);
    const settings = ctx.services.use(SETTINGS);
    const projections = ctx.services.use(PROJECTIONS);
    const sessions = ctx.services.use(SESSIONS);
    const isAdmin = (userId: string): boolean => users.get(userId)?.admin === true;
    const needed = (sessionId: string): boolean =>
      sessions.peek(sessionId) !== null || sessions.hasCopies(sessionId);
    const dropFilesOf = async (sessionId: string): Promise<void> => {
      const kept =
        needed(sessionId) &&
        (await attachments.dropUnshown(sessionId, (names) => folders.dropFiles(sessionId, names)));
      if (!kept) {
        await Promise.all([attachments.dropSession(sessionId), folders.drop(sessionId)]);
      }
    };
    const dropDeleted = async (sessionId?: string): Promise<void> => {
      const owners = new Set([...attachments.owners(), ...folders.owners()]);
      if (sessionId !== undefined) {
        owners.add(sessionId);
      }
      await Promise.all([...owners].filter((owner) => sessions.peek(owner) === null).map(dropFilesOf));
    };
    const disk = createFileDisk(join(ctx.dataDir, "attachments"));

    const attachments = createAttachments({
      db: ctx.db,
      disk,
      now: () => ctx.clock.now(),
      log: ctx.log,
      limits: ATTACHMENT_LIMITS,
      session: (userId, sessionId) => sessions.get(userId, sessionId),
      needed,
      shown: (sessionId, opId) => sessions.isShown(sessionId, opId),
      modeOf: (userId, sessionId) => projections.get(sessionId)?.fileMode ?? settings.get(userId).fileMode,
    });

    const access = (grantId: string): Access => {
      const grant = fleet.grant(grantId);
      if (grant === null || grant.removedAt !== null || fleet.machine(grant.machineId) === null) {
        return "gone";
      }
      return hostBlock(fleet, grant, isAdmin(grant.userId)) === null ? "open" : "blocked";
    };
    const folders = createFolders({
      db: ctx.db,
      now: () => ctx.clock.now(),
      log: ctx.log,
      access,
      transport: (grantId) => fleet.transportFor(grantId),
    });

    const check = (sessionId: string, grantId: string): void => {
      const session = sessions.peek(sessionId);
      if (session === null || session.grantId !== grantId) {
        throw refuse("session_gone");
      }
      if (session.readOnly) {
        throw refuse("session_read_only");
      }
      const grant = fleet.grant(grantId);
      if (grant === null || access(grantId) === "gone") {
        throw refuse("machine_access_removed");
      }
      const block = hostBlock(fleet, grant, isAdmin(grant.userId));
      if (block !== null) {
        throw refuseBlocked(grant, block);
      }
    };
    const writer = createLineWriter({
      attachments,
      folders,
      disk,
      stallMs: STALL_MS,
      transport: (grantId) => fleet.transportFor(grantId),
      check,
      who: (grantId) => {
        const grant = fleet.grant(grantId);
        return { machine: grant?.machineName ?? "?", user: grant?.osUser ?? "?" };
      },
    });
    sessions.setFileDesk(attachments);
    ctx.services.use(RUNS).setLineWriter(writer);

    ctx.files.register({
      realm: "user",
      uploads: {
        maxBytes: FILE_LIMITS.fileBytes,
        receive: ({ principal, query, body }) => attachments.receive(principal.id, query, body),
      },
      serve: (principal, id) => attachments.serve(principal.id, id),
    });
    ctx.ops.register("remove", {
      realm: "user",
      mutation: true,
      input: z.strictObject({ id: FileIdSchema }),
      handler: async (args, call) => {
        await attachments.remove(call.principal.id, args.id);
        return null;
      },
    });
    ctx.ops.register("setMode", {
      realm: "user",
      mutation: true,
      input: z.strictObject({ sessionId: z.string().min(1).max(64), mode: FileModeSchema.nullable() }),
      handler: (args, call) => {
        if (sessions.get(call.principal.id, args.sessionId).readOnly) {
          throw refuse("session_read_only");
        }
        projections.patch(args.sessionId, { fileMode: args.mode });
        void ctx.hooks.emit("sessionState", { sessionId: args.sessionId });
        return null;
      },
    });

    const background = (what: string, work: Promise<unknown>): void => {
      work.catch((error: unknown) => ctx.log.error(`${what} failed`, { error }));
    };
    ctx.hooks.on("sessionChanged", ({ sessionId, change }) => {
      if (change === "deleted") {
        background("deleting the files of a session", dropDeleted(sessionId));
      }
    });

    const timers: ReturnType<typeof setInterval>[] = [];
    const every = (ms: number, what: string, work: () => Promise<unknown>): void => {
      const timer = setInterval(() => background(what, work()), ms);
      timer.unref?.();
      timers.push(timer);
    };
    ctx.lifecycle.onStart(async () => {
      await attachments.sweepUnsent();
      await attachments.sweepDisk();
      folders.dropMissing(needed);
      const retry = (): Promise<unknown> => Promise.all([folders.retry(), dropDeleted()]);
      background("removing files of deleted sessions", retry());
      every(HOUR, "sweeping unsent files", () => attachments.sweepUnsent());
      every(6 * HOUR, "removing files of deleted sessions", retry);
    });
    ctx.lifecycle.onStop(() => {
      folders.stop();
      for (const timer of timers.splice(0)) {
        clearInterval(timer);
      }
    });
  },
});
