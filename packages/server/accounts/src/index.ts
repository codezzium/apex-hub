import { ACCOUNTS_TOPIC } from "@apex-hub/protocol";
import { FLEET } from "@apex-hub/server-fleet";
import { SPACES } from "@apex-hub/server-identity";
import { JOURNAL } from "@apex-hub/server-journal";
import { defineServerModule } from "@apex-hub/server-kernel";
import { PROJECTIONS } from "@apex-hub/server-projections";
import { RUNS } from "@apex-hub/server-runs";
import { SESSIONS } from "@apex-hub/server-sessions";
import { z } from "zod";
import { ACCOUNT_LIMIT, ACCOUNTS, createAccounts } from "./accounts";
import accountsSql from "./migrations/0001-accounts.sql" with { type: "text" };
import waitsSql from "./migrations/0002-limit-waits.sql" with { type: "text" };
import attemptsSql from "./migrations/0003-wait-attempts.sql" with { type: "text" };
import probesSql from "./migrations/0004-usage-probes.sql" with { type: "text" };
import tokenDigestSql from "./migrations/0005-token-digest.sql" with { type: "text" };
import probeReasonSql from "./migrations/0006-probe-reason.sql" with { type: "text" };
import leftoversSql from "./migrations/0007-leftovers.sql" with { type: "text" };
import refusedWaitsSql from "./migrations/0008-refused-waits.sql" with { type: "text" };

export * from "./accounts";

const Id = z.string().min(1).max(64);
const CLEAR_EVERY_MS = 6 * 60 * 60 * 1000;

export const accountsModule = defineServerModule({
  manifest: {
    id: "accounts",
    phase: 1,
    core: true,
    dependsOn: ["identity", "fleet", "journal", "projections", "runs", "sessions"],
  },
  migrations: [
    { version: 1, name: "accounts", sql: accountsSql },
    { version: 2, name: "limit-waits", sql: waitsSql },
    { version: 3, name: "wait-attempts", sql: attemptsSql },
    { version: 4, name: "usage-probes", sql: probesSql },
    { version: 5, name: "token-digest", sql: tokenDigestSql },
    { version: 6, name: "probe-reason", sql: probeReasonSql },
    { version: 7, name: "leftovers", sql: leftoversSql },
    { version: 8, name: "refused-waits", sql: refusedWaitsSql },
  ],
  settings: z.strictObject({
    usageProbeMinutes: z.number().min(0).max(1440).default(10),
  }),
  setup(ctx) {
    const runs = ctx.services.use(RUNS);
    const spaces = ctx.services.use(SPACES);
    let timer: ReturnType<typeof setTimeout> | null = null;
    let clearTimer: ReturnType<typeof setInterval> | undefined;
    let stopped = false;
    const clearLeftovers = (): void => {
      accounts
        .clearLeftovers()
        .catch((error: unknown) => ctx.log.error("clearing old token copies failed", { error }));
    };
    const arm = (): void => {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      const next = stopped ? null : accounts.nextWake();
      if (next === null) {
        return;
      }
      timer = setTimeout(
        () => {
          timer = null;
          accounts.wakeDue().catch((error: unknown) => ctx.log.error("limit wake failed", { error }));
          arm();
        },
        Math.min(2 ** 31 - 1, Math.max(0, next - ctx.clock.now()) + 500),
      );
    };
    const accounts = createAccounts({
      db: ctx.db,
      fleet: ctx.services.use(FLEET),
      journal: ctx.services.use(JOURNAL),
      projections: ctx.services.use(PROJECTIONS),
      runs,
      sessions: ctx.services.use(SESSIONS),
      now: () => ctx.clock.now(),
      log: ctx.log,
      probeEveryMs:
        ctx.settings.usageProbeMinutes > 0
          ? Math.max(1000, Math.round(ctx.settings.usageProbeMinutes * 60_000))
          : null,
      onWaitsChanged: arm,
      onListChanged: (userId) => {
        void ctx.hooks.emit("accountsChanged", { userId });
      },
      personalSpace: (userId) => spaces.personal(userId).id,
    });
    ctx.services.provide(ACCOUNTS, accounts);
    ctx.services
      .use(SESSIONS)
      .setAccountCheck((userId, grantId, mode) => accounts.checkMode(userId, grantId, mode));
    runs.setCredentials(({ sessionId, grantId }) => accounts.credentials(sessionId, grantId));
    runs.setIdleGuard((sessionId) => accounts.waits(sessionId));
    runs.setWatcher({
      limited: (context, limit) => accounts.limited(context, limit),
      rateInfo: (context, info) => accounts.rateInfo(context, info),
      turnEnded: (context, ok) => {
        if (context.accountId !== null) {
          accounts.turnEnded(context.accountId);
        }
        if (ok) {
          accounts.cancelWait(context.sessionId);
        }
      },
      signedOut: (context) => accounts.signedOut(context),
    });
    runs.setAccountName((accountId) => accounts.nameOf(accountId));
    ctx.hooks.on("runEnded", (event) => {
      if (event.reason === "secret" && event.accountId !== null) {
        accounts.slotMissing(event.accountId, event.grantId);
      }
      if (event.reason === "stopped") {
        accounts.cancelWait(event.sessionId);
      }
    });
    ctx.hooks.on("runStopAsked", (event) => accounts.cancelWait(event.sessionId));
    ctx.topics.register(ACCOUNTS_TOPIC, { realm: "user", keyed: false, authorize: () => true });
    ctx.hooks.on("userFocus", (event) => accounts.focus(event.userId, event.focused));
    ctx.lifecycle.onStart(() => {
      arm();
      clearLeftovers();
      clearTimer = setInterval(clearLeftovers, CLEAR_EVERY_MS);
      clearTimer.unref?.();
    });
    ctx.lifecycle.onStop(() => {
      stopped = true;
      arm();
      clearInterval(clearTimer);
      accounts.stopClearing();
      accounts.stopMeasuring();
      accounts.closeLogins();
    });

    ctx.ops.register("list", {
      realm: "user",
      input: z.strictObject({}),
      handler: (_args, call) => accounts.list(call.principal.id),
    });
    ctx.ops.register("addToken", {
      realm: "user",
      mutation: true,
      input: z.strictObject({
        label: z.string().max(80).optional(),
        token: z.string().min(1).max(2000),
        grantIds: z.array(Id).max(200).optional(),
      }),
      handler: (args, call) => accounts.addToken(call.principal.id, args),
    });
    ctx.ops.register("loginStart", {
      realm: "user",
      mutation: true,
      input: z.strictObject({
        grantId: Id,
        label: z.string().max(80).optional(),
        grantIds: z.array(Id).max(200).optional(),
      }),
      handler: (args, call) => accounts.loginStart(call.principal.id, args),
    });
    ctx.ops.register("loginState", {
      realm: "user",
      input: z.strictObject({ loginId: Id }),
      handler: (args, call) => accounts.loginState(call.principal.id, args.loginId),
    });
    ctx.ops.register("loginCode", {
      realm: "user",
      mutation: true,
      input: z.strictObject({ loginId: Id, code: z.string().min(1).max(500) }),
      handler: (args, call) => accounts.loginCode(call.principal.id, args.loginId, args.code),
    });
    ctx.ops.register("loginCancel", {
      realm: "user",
      mutation: true,
      input: z.strictObject({ loginId: Id }),
      handler: (args, call) => accounts.loginCancel(call.principal.id, args.loginId),
    });
    ctx.ops.register("remove", {
      realm: "user",
      mutation: true,
      input: z.strictObject({ accountId: Id }),
      handler: (args, call) => accounts.remove(call.principal.id, args.accountId),
    });
    ctx.ops.register("reorder", {
      realm: "user",
      mutation: true,
      input: z.strictObject({ accountIds: z.array(Id).max(ACCOUNT_LIMIT) }),
      handler: (args, call) => accounts.reorder(call.principal.id, args.accountIds),
    });
    ctx.ops.register("setCopies", {
      realm: "user",
      mutation: true,
      input: z.strictObject({ accountId: Id, grantIds: z.array(Id).max(200) }),
      handler: (args, call) => accounts.setCopies(call.principal.id, args.accountId, args.grantIds),
    });
    ctx.ops.register("useInSession", {
      realm: "user",
      mutation: true,
      input: z.strictObject({ sessionId: Id, mode: Id }),
      handler: (args, call) => {
        accounts.useInSession(call.principal.id, args.sessionId, args.mode);
        return null;
      },
    });
  },
});
