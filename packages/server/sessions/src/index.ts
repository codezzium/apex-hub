import { FORM_LIMITS } from "@apex-hub/core-transcript";
import {
  ANSWER_LIMITS,
  FILE_LIMITS,
  FileIdSchema,
  HubError,
  MANY_SESSIONS,
  type OutsideTaken,
  PLAN_MODES,
  QuestionAnswersSchema,
  refuse,
  SEND_TEXT_LIMIT,
} from "@apex-hub/protocol";
import { FLEET } from "@apex-hub/server-fleet";
import { SETTINGS, USERS } from "@apex-hub/server-identity";
import { HISTORY_BUDGET, historyCost, JOURNAL, READ_AHEAD_COST } from "@apex-hub/server-journal";
import { defineServerModule } from "@apex-hub/server-kernel";
import { PROJECTIONS } from "@apex-hub/server-projections";
import { EFFORT_PATTERN, MODEL_PATTERN, PICKABLE_MODES, RUNS } from "@apex-hub/server-runs";
import { z } from "zod";
import { registerAsks } from "./ask-ops";
import { createAsks } from "./asks";
import { createForkLine } from "./forks";
import sessionsSql from "./migrations/0001-sessions.sql" with { type: "text" };
import forksSql from "./migrations/0002-forks.sql" with { type: "text" };
import pinnedSql from "./migrations/0003-pinned.sql" with { type: "text" };
import inFolderSql from "./migrations/0004-pinned-in-folder.sql" with { type: "text" };
import { createOutsideWatch } from "./outside";
import { createPast } from "./past";
import { createSessions, hostBlock, SESSIONS, type Session } from "./sessions";

export * from "./sessions";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const WINDOW_COST = 20;
const READ_ALL_LIMIT = 10_000;
const CLAUDE_FRESH_MS = 10_000;
const Id = z.string().min(1).max(64);
const FOLDER_BYTES = 2000;
const Folder = z
  .string()
  .min(1)
  .refine(
    (path) => Buffer.byteLength(path) <= FOLDER_BYTES && !/\p{Cc}/u.test(path),
    "the folder's path is too long or holds control characters",
  );
const Ref = z.strictObject({ sessionId: Id });
const Many = z.array(Id).min(1).max(MANY_SESSIONS);
const Mode = z.enum(PICKABLE_MODES);
const Model = z.string().regex(MODEL_PATTERN).nullable();
const Effort = z.string().regex(EFFORT_PATTERN).nullable();

export const sessionsModule = defineServerModule({
  manifest: {
    id: "sessions",
    phase: 1,
    core: true,
    dependsOn: ["identity", "fleet", "journal", "projections", "runs"],
  },
  migrations: [
    { version: 1, name: "sessions", sql: sessionsSql },
    { version: 2, name: "forks", sql: forksSql },
    { version: 3, name: "pinned", sql: pinnedSql },
    { version: 4, name: "pinned-in-folder", sql: inFolderSql },
  ],
  setup(ctx) {
    const fleet = ctx.services.use(FLEET);
    const budget = ctx.services.use(HISTORY_BUDGET);
    const users = ctx.services.use(USERS);
    const isAdmin = (userId: string): boolean => users.get(userId)?.admin === true;
    const runs = ctx.services.use(RUNS);
    const sessions = createSessions({
      db: ctx.db,
      fleet,
      journal: ctx.services.use(JOURNAL),
      projections: ctx.services.use(PROJECTIONS),
      runs,
      choices: ctx.services.use(SETTINGS),
      now: () => ctx.clock.now(),
      isAdmin,
      changed: (sessionId, userId, change) => {
        void ctx.hooks.emit("sessionChanged", { sessionId, userId, change });
      },
    });
    ctx.services.provide(SESSIONS, sessions);
    const forks = createForkLine();
    ctx.lifecycle.onStart(() => sessions.dropUnfinished());
    registerAsks(
      ctx.ops,
      createAsks({ runs, fleet, projections: ctx.services.use(PROJECTIONS) }),
      sessions.placeOf,
    );
    const outside = createOutsideWatch({
      runs,
      fleet,
      journal: ctx.services.use(JOURNAL),
      projections: ctx.services.use(PROJECTIONS),
      now: () => ctx.clock.now(),
      told: (sessionId) => {
        void ctx.hooks.emit("sessionState", { sessionId });
      },
    });
    const lookOutside = async (userId: string, { id, grantId, claudeSessionId }: Session): Promise<void> => {
      if (!runs.claudeKnows(id) || fleet.problemOf(grantId) !== null) {
        return;
      }
      try {
        await outside.glance(sessions.placeOf(userId, id), claudeSessionId);
      } catch (error) {
        if (!(error instanceof HubError)) {
          ctx.log.warn("could not look for messages from outside", { sessionId: id, error });
        }
      }
    };
    const past = createPast({
      fleet,
      sessions,
      journal: ctx.services.use(JOURNAL),
      now: () => ctx.clock.now(),
    });
    const looking = new Set<string>();
    const lookAgain = (userId: string, grantId: string): void => {
      const grant = fleet.grant(grantId);
      const known = fleet.problemOf(grantId)?.problem;
      if (
        grant === null ||
        grant.removedAt !== null ||
        (known !== "claude_missing" && known !== "claude_too_old") ||
        ctx.clock.now() - (grant.checkedAt ?? 0) < CLAUDE_FRESH_MS ||
        looking.has(grantId)
      ) {
        return;
      }
      looking.add(grantId);
      void fleet
        .checkClaude(grantId, runs.command())
        .catch(() => null)
        .then(() => {
          looking.delete(grantId);
          if (fleet.problemOf(grantId) === null) {
            runs.wake(grantId);
          }
          return ctx.hooks.emit("spacesChanged", { userIds: [userId] });
        });
    };
    ctx.hooks.on("sessionOpened", ({ sessionId, userId }) => {
      const session = sessions.peek(sessionId);
      if (session !== null) {
        lookAgain(userId, session.grantId);
      }
    });
    ctx.hooks.on("sessionNamed", ({ sessionId, title }) => sessions.named(sessionId, title));
    fleet.onLink(({ grantId, up }) => {
      for (const sessionId of up ? sessions.machineBack(grantId) : []) {
        void ctx.hooks.emit("sessionState", { sessionId });
      }
    });

    ctx.ops.register("create", {
      realm: "user",
      mutation: true,
      input: z.strictObject({
        grantId: Id,
        cwd: Folder,
        title: z.string().max(200).optional(),
        permissionMode: Mode.optional(),
        model: Model.optional(),
        effort: Effort.optional(),
        ultracode: z.boolean().optional(),
        accountMode: Id.optional(),
      }),
      handler: (args, call) => {
        const session = sessions.create(call.principal.id, args);
        lookAgain(call.principal.id, session.grantId);
        return session;
      },
    });
    ctx.ops.register("fork", {
      realm: "user",
      mutation: true,
      input: z.strictObject({
        sessionId: Id,
        messageId: z.string().min(1).max(64).optional(),
        after: z.number().int().positive().optional(),
        title: z.string().max(200),
      }),
      handler: ({ sessionId, ...from }, call) =>
        forks.next(call.principal.id, () => sessions.fork(call.principal.id, sessionId, from)),
    });
    ctx.ops.register("past", {
      realm: "user",
      input: z.strictObject({ grantId: Id, folder: Folder.optional() }),
      handler: ({ grantId, folder }, { principal }) => past.list(principal.id, grantId, folder ?? null),
    });
    ctx.ops.register("bring", {
      realm: "user",
      mutation: true,
      input: z.strictObject({
        grantId: Id,
        folder: Folder.refine((path) => path.startsWith("/"), "the folder must be absolute"),
        id: z.string().regex(UUID),
        move: z.boolean().default(false),
      }),
      handler: ({ grantId, folder, id, move }, { principal }) =>
        forks.next(principal.id, () => past.bring(principal.id, grantId, folder, id, move)),
    });
    ctx.ops.register("lookOutside", {
      realm: "user",
      input: Ref,
      handler: ({ sessionId }, { principal }) => {
        const session = sessions.get(principal.id, sessionId);
        if (!session.readOnly && !session.archived) {
          void lookOutside(principal.id, session);
        }
        return null;
      },
    });
    ctx.ops.register("takeOutside", {
      realm: "user",
      mutation: true,
      input: Ref,
      handler: ({ sessionId }, { principal }) =>
        forks.next(principal.id, async (): Promise<OutsideTaken> => {
          const place = sessions.placeOf(principal.id, sessionId);
          if (!runs.claudeKnows(sessionId)) {
            return { messages: 0, working: false, older: false, apart: 0 };
          }
          const { claudeSessionId } = sessions.get(principal.id, sessionId);
          const taken = await outside.take(place, claudeSessionId);
          if (taken.messages > 0) {
            void ctx.hooks.emit("sessionState", { sessionId });
            void ctx.hooks.emit("sessionChanged", {
              sessionId,
              userId: principal.id,
              change: "updated",
            });
          }
          return taken;
        }),
    });
    ctx.ops.register("list", {
      realm: "user",
      input: z.strictObject({ archived: z.boolean().default(false) }),
      handler: (args, call) => {
        const person = call.principal.id;
        if (!budget.spend(person, WINDOW_COST)) {
          throw refuse("history_busy");
        }
        const list = sessions.list(person, args.archived);
        budget.spend(person, list.length);
        return list;
      },
    });
    ctx.ops.register("get", {
      realm: "user",
      input: Ref,
      handler: (args, call) => sessions.get(call.principal.id, args.sessionId),
    });
    ctx.ops.register("send", {
      realm: "user",
      mutation: true,
      input: z
        .strictObject({
          sessionId: Id,
          text: z
            .string()
            .refine(
              (text) => text.length <= SEND_TEXT_LIMIT,
              `a message can hold at most ${SEND_TEXT_LIMIT} characters`,
            ),
          files: z.array(FileIdSchema).max(FILE_LIMITS.perMessage).optional(),
        })
        .refine(
          (args) => args.text !== "" || (args.files?.length ?? 0) > 0,
          "a message needs text or a file",
        ),
      handler: (args, call) => {
        if (call.opId === undefined || !UUID.test(call.opId)) {
          throw new HubError("invalid", "sending needs a lower-case UUID as opId");
        }
        const sent = sessions.send(call.principal.id, args.sessionId, args.text, call.opId, args.files);
        outside.over(args.sessionId);
        return sent;
      },
    });
    ctx.ops.register("held", {
      realm: "user",
      input: z.strictObject({ sessionId: Id, opIds: z.array(z.string().min(1).max(64)).min(1).max(100) }),
      handler: (args, call) => sessions.held(call.principal.id, args.sessionId, args.opIds),
    });
    ctx.ops.register("answer", {
      realm: "user",
      mutation: true,
      input: z.strictObject({
        sessionId: Id,
        requestId: z.string().min(1).max(128),
        allow: z.boolean(),
        message: z.string().max(ANSWER_LIMITS.messageChars).optional(),
        updatedInput: z.unknown().optional(),
        answers: QuestionAnswersSchema.optional(),
        always: z.boolean().optional(),
        mode: z.enum(PLAN_MODES).optional(),
        form: z
          .record(
            z.string().min(1).max(FORM_LIMITS.nameChars),
            z.union([
              z.string().max(FORM_LIMITS.textChars),
              z.number(),
              z.boolean(),
              z.array(z.string().max(FORM_LIMITS.messageChars)).max(FORM_LIMITS.options),
            ]),
          )
          .refine((values) => Object.keys(values).length <= FORM_LIMITS.fields)
          .optional(),
      }),
      handler: ({ sessionId, requestId, ...reply }, call) =>
        sessions.answer(call.principal.id, sessionId, requestId, reply),
    });
    ctx.ops.register("interrupt", {
      realm: "user",
      mutation: true,
      input: Ref,
      handler: (args, call) => sessions.interrupt(call.principal.id, args.sessionId),
    });
    ctx.ops.register("takeBack", {
      realm: "user",
      mutation: true,
      input: Ref.extend({ messageId: z.string().min(1).max(64).optional() }),
      handler: (args, call) => sessions.takeBack(call.principal.id, args.sessionId, args.messageId),
    });
    ctx.ops.register("sendNow", {
      realm: "user",
      mutation: true,
      input: Ref.extend({ messageId: z.string().min(1).max(64) }),
      handler: async (args, call) => {
        await sessions.sendNow(call.principal.id, args.sessionId, args.messageId);
        return null;
      },
    });
    ctx.ops.register("stopTask", {
      realm: "user",
      mutation: true,
      input: z.strictObject({ sessionId: Id, taskId: z.string().min(1).max(200) }),
      handler: (args, call) => sessions.stopTask(call.principal.id, args.sessionId, args.taskId),
    });
    ctx.ops.register("stop", {
      realm: "user",
      mutation: true,
      input: Ref,
      handler: (args, call) => sessions.stop(call.principal.id, args.sessionId),
    });
    ctx.ops.register("setOptions", {
      realm: "user",
      mutation: true,
      input: z
        .strictObject({
          sessionId: Id,
          permissionMode: Mode.optional(),
          model: Model.optional(),
          effort: Effort.optional(),
          ultracode: z.boolean().optional(),
        })
        .refine(
          (args) =>
            args.permissionMode !== undefined ||
            args.model !== undefined ||
            args.effort !== undefined ||
            args.ultracode !== undefined,
          "nothing to change",
        ),
      handler: ({ sessionId, ...options }, call) =>
        sessions.setOptions(call.principal.id, sessionId, options),
    });
    ctx.ops.register("rename", {
      realm: "user",
      mutation: true,
      input: z.strictObject({ sessionId: Id, title: z.string().max(200) }),
      handler: (args, call) => sessions.rename(call.principal.id, args.sessionId, args.title),
    });
    ctx.ops.register("read", {
      realm: "user",
      mutation: true,
      input: z.strictObject({ sessionId: Id, seq: z.number().int().min(0).optional() }),
      handler: (args, call) => sessions.read(call.principal.id, args.sessionId, args.seq),
    });
    ctx.ops.register("unread", {
      realm: "user",
      mutation: true,
      input: Ref,
      handler: (args, call) => sessions.unread(call.principal.id, args.sessionId),
    });
    ctx.ops.register("readAll", {
      realm: "user",
      mutation: true,
      input: z.strictObject({ sessionIds: z.array(Id).max(READ_ALL_LIMIT).optional() }),
      handler: (args, call) => sessions.readAll(call.principal.id, args.sessionIds),
    });
    ctx.ops.register("archive", {
      realm: "user",
      mutation: true,
      input: z.strictObject({ sessionId: Id, archived: z.boolean() }),
      handler: (args, call) => sessions.archive(call.principal.id, args.sessionId, args.archived),
    });
    ctx.ops.register("archiveMany", {
      realm: "user",
      mutation: true,
      input: z.strictObject({ sessionIds: Many, archived: z.boolean() }),
      handler: (args, call) => sessions.archiveMany(call.principal.id, args.sessionIds, args.archived),
    });
    ctx.ops.register("pin", {
      realm: "user",
      mutation: true,
      input: z.strictObject({ sessionId: Id, pinned: z.boolean(), inFolder: z.boolean().default(false) }),
      handler: (args, call) => sessions.pin(call.principal.id, args.sessionId, args.pinned, args.inFolder),
    });
    ctx.ops.register("delete", {
      realm: "user",
      mutation: true,
      input: Ref,
      handler: (args, call) => sessions.remove(call.principal.id, args.sessionId),
    });
    ctx.ops.register("deleteArchived", {
      realm: "user",
      mutation: true,
      input: z.strictObject({ sessionIds: Many }),
      handler: (args, call) => sessions.removeArchived(call.principal.id, args.sessionIds),
    });
    ctx.ops.register("window", {
      realm: "user",
      input: z
        .strictObject({
          sessionId: Id,
          before: z.number().int().min(1).optional(),
          after: z.number().int().min(0).optional(),
          limit: z.number().int().min(1).max(500).default(150),
        })
        .refine(
          (args) => args.before === undefined || args.after === undefined,
          "a window goes back from one point or on from one, not both",
        ),
      handler: async (args, call) => {
        const person = call.principal.id;
        if (!budget.spend(person, WINDOW_COST)) {
          throw refuse("history_busy");
        }
        const reading =
          args.after === undefined
            ? sessions.window(person, args.sessionId, args.before, args.limit)
            : sessions.after(person, args.sessionId, args.after, args.limit);
        if (!budget.spend(person, READ_AHEAD_COST)) {
          await Promise.resolve(reading).catch(() => undefined);
          throw refuse("history_busy");
        }
        const window = await Promise.resolve(reading).finally(() => budget.spend(person, -READ_AHEAD_COST));
        const chars = window.items.reduce((sum, item) => sum + item.payload.length, 0);
        budget.spend(person, historyCost(window.items.length, chars));
        return window;
      },
    });
    ctx.ops.register("promptAbove", {
      realm: "user",
      input: z.strictObject({ sessionId: Id, before: z.number().int().min(1) }),
      handler: async ({ sessionId, before }, call) => {
        if (!budget.spend(call.principal.id, WINDOW_COST)) {
          throw refuse("history_busy");
        }
        return { prompt: await sessions.promptAbove(call.principal.id, sessionId, before) };
      },
    });
    ctx.ops.register("models", {
      realm: "user",
      input: Ref,
      handler: (args, call) => sessions.models(call.principal.id, args.sessionId),
    });
    ctx.ops.register("folders", {
      realm: "user",
      input: z.strictObject({ grantId: Id, path: z.string().min(1).max(4096) }),
      handler: (args, call) => sessions.folders(call.principal.id, args.grantId, args.path),
    });
    ctx.ops.register("grants", {
      realm: "user",
      input: z.strictObject({}),
      handler: (_args, call) =>
        fleet
          .grantsOf(call.principal.id)
          .filter((grant) => hostBlock(fleet, grant, isAdmin(grant.userId)) === null)
          .map(({ id, spaceId, machineName, osUser, claudeVersion, checkedAt }) => {
            const problem = fleet.problemOf(id);
            return {
              id,
              spaceId,
              machineName,
              osUser,
              claudeVersion,
              checkedAt,
              ...(problem === null ? {} : { problem }),
            };
          }),
    });
  },
});
