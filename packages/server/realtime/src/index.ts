import { USERS } from "@apex-hub/server-identity";
import { HISTORY_BUDGET, JOURNAL } from "@apex-hub/server-journal";
import { defineServerModule } from "@apex-hub/server-kernel";
import { PROJECTIONS } from "@apex-hub/server-projections";
import { SESSIONS } from "@apex-hub/server-sessions";
import { z } from "zod";
import { createRealtime, REALTIME } from "./hub-sockets";

export * from "./hub-sockets";

export const realtimeModule = defineServerModule({
  manifest: {
    id: "realtime",
    phase: 1,
    core: true,
    dependsOn: ["identity", "journal", "projections", "sessions"],
  },
  settings: z.strictObject({
    bufferLimit: z
      .number()
      .int()
      .min(1)
      .default(1024 * 1024),
    sidebarIntervalMs: z.number().int().min(0).max(10_000).default(500),
    tailLimit: z.number().int().min(1).max(500).default(150),
  }),
  setup(ctx) {
    const sessions = ctx.services.use(SESSIONS);
    ctx.topics.register("s", {
      realm: "user",
      keyed: true,
      authorize: (principal, key) => key !== null && sessions.peek(key)?.userId === principal.id,
    });
    ctx.topics.register("sidebar", { realm: "user", keyed: false, authorize: () => true });
    const realtime = createRealtime({
      bootId: () => ctx.bootId,
      dispatch: ctx.gateway.dispatch,
      canSubscribe: ctx.gateway.canSubscribe,
      journal: ctx.services.use(JOURNAL),
      budget: ctx.services.use(HISTORY_BUDGET),
      projections: ctx.services.use(PROJECTIONS),
      sessions,
      users: ctx.services.use(USERS),
      log: ctx.log,
      options: ctx.settings,
      onFocus: (userId, focused) => {
        void ctx.hooks.emit("userFocus", { userId, focused });
      },
      onOpened: (userId, sessionId) => {
        void ctx.hooks.emit("sessionOpened", { userId, sessionId });
      },
    });
    ctx.services.provide(REALTIME, realtime);
    ctx.hooks.on("journalCommitted", (event) => realtime.sessionCommitted(event.sessionId, event.toSeq));
    ctx.hooks.on("runPartial", (event) => realtime.sessionPartial(event.sessionId, event));
    ctx.hooks.on("sessionState", (event) => realtime.sessionState(event.sessionId));
    ctx.hooks.on("sessionChanged", (event) =>
      realtime.sessionChanged(event.sessionId, event.change, event.userId),
    );
    ctx.hooks.on("principalRevoked", (event) => realtime.closePrincipal(event.realm, event.principalId));
    ctx.hooks.on("accountsChanged", (event) => realtime.accountsChanged(event.userId));
    ctx.hooks.on("spacesChanged", (event) => realtime.spacesChanged(event.userIds));
    ctx.hooks.on("settingsChanged", (event) => realtime.settingsChanged(event.userId));
  },
});
