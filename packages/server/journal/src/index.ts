import { defineServerModule, type HookMap } from "@apex-hub/server-kernel";
import { createArchivedJournal } from "./archive";
import { createHistoryBudget, HISTORY_BUDGET } from "./history-budget";
import { createJournal, JOURNAL } from "./journal";
import eventsSql from "./migrations/0001-events.sql" with { type: "text" };

export * from "./archive";
export * from "./history-budget";
export * from "./journal";

export const journalModule = defineServerModule({
  manifest: { id: "journal", phase: 1, core: true, dependsOn: [] },
  migrations: [{ version: 1, name: "events", sql: eventsSql }],
  async setup(ctx) {
    const { remote } = ctx.store;
    const emit = (payload: HookMap["journalCommitted"]): void => {
      void ctx.hooks.emit("journalCommitted", payload);
    };
    ctx.services.provide(HISTORY_BUDGET, createHistoryBudget());
    ctx.services.provide(
      JOURNAL,
      remote === null
        ? createJournal(ctx.db, ctx.clock, emit)
        : await createArchivedJournal(ctx.db, ctx.clock, emit, remote),
    );
  },
});
