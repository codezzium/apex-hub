import { FLEET } from "@apex-hub/server-fleet";
import { JOURNAL } from "@apex-hub/server-journal";
import { defineServerModule } from "@apex-hub/server-kernel";
import { PROJECTIONS } from "@apex-hub/server-projections";
import { z } from "zod";
import runsSql from "./migrations/0001-runs.sql" with { type: "text" };
import defaultsSql from "./migrations/0002-claude-defaults.sql" with { type: "text" };
import ultracodeDefaultSql from "./migrations/0003-ultracode-default.sql" with { type: "text" };
import commandsSql from "./migrations/0004-claude-commands.sql" with { type: "text" };
import modelsAtSql from "./migrations/0005-models-at.sql" with { type: "text" };
import leftoversSql from "./migrations/0006-leftovers.sql" with { type: "text" };
import spokenRunsSql from "./migrations/0007-spoken-runs.sql" with { type: "text" };
import { createRuns, RUNS } from "./service";

export * from "./answers";
export * from "./claude";
export * from "./leftovers";
export * from "./mcp";
export * from "./mentions";
export * from "./rewind";
export * from "./service";
export * from "./task-output";
export { withoutTokens } from "./tokens";
export type { HubTool, ToolAnswer, ToolPlace } from "./toolbox";

const HOUR_MS = 60 * 60 * 1000;
const CLEAR_EVERY_MS = 6 * HOUR_MS;
const LOOK_FOR_IDLE_MS = 10 * 60 * 1000;

export const runsModule = defineServerModule({
  manifest: { id: "runs", phase: 1, core: true, dependsOn: ["fleet", "journal", "projections"] },
  migrations: [
    { version: 1, name: "runs", sql: runsSql },
    { version: 2, name: "claude-defaults", sql: defaultsSql },
    { version: 3, name: "ultracode-default", sql: ultracodeDefaultSql },
    { version: 4, name: "claude-commands", sql: commandsSql },
    { version: 5, name: "models-at", sql: modelsAtSql },
    { version: 6, name: "leftovers", sql: leftoversSql },
    { version: 7, name: "spoken-runs", sql: spokenRunsSql },
  ],
  settings: z.strictObject({
    idleCloseHours: z.number().min(0).max(8760).default(24),
  }),
  async setup(ctx) {
    const journal = ctx.services.use(JOURNAL);
    await journal.keep((table) => `op_id IN (SELECT uuid FROM ${table("outbox")} WHERE acked_at IS NULL)`);
    await journal.keep(
      (table) =>
        `kind = 'control_request' AND session_id IN (SELECT session_id FROM ${table("session_state")} WHERE pending <> '[]')`,
    );
    const runs = createRuns({
      db: ctx.db,
      journal,
      projections: ctx.services.use(PROJECTIONS),
      fleet: ctx.services.use(FLEET),
      now: () => ctx.clock.now(),
      log: ctx.log,
      plan: (context) => ctx.launch.plan(context),
      emit: (name, payload) => {
        void ctx.hooks.emit(name, payload);
      },
    });
    ctx.services.provide(RUNS, runs);
    ctx.services.use(FLEET).onLink(({ grantId, up }) => {
      if (up) {
        runs.wake(grantId);
      }
    });
    let timer: ReturnType<typeof setInterval> | undefined;
    let idleTimer: ReturnType<typeof setInterval> | undefined;
    const idleMs = ctx.settings.idleCloseHours * HOUR_MS;
    ctx.lifecycle.onStart(() => {
      runs
        .reattachAll()
        .catch((error: unknown) => ctx.log.error("reattach failed", { error }))
        .then(() => runs.clearLeftovers())
        .catch((error: unknown) => ctx.log.error("clearing old runs failed", { error }));
      timer = setInterval(() => {
        runs.clearLeftovers().catch((error: unknown) => ctx.log.error("clearing old runs failed", { error }));
      }, CLEAR_EVERY_MS);
      timer.unref?.();
      if (idleMs > 0) {
        idleTimer = setInterval(() => {
          runs
            .closeIdle(idleMs)
            .catch((error: unknown) => ctx.log.error("closing idle runs failed", { error }));
        }, LOOK_FOR_IDLE_MS);
        idleTimer.unref?.();
      }
    });
    ctx.lifecycle.onStop(() => {
      clearInterval(timer);
      clearInterval(idleTimer);
      return runs.closeAll();
    });
  },
});
