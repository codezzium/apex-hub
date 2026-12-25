import { defineServerModule } from "@apex-hub/server-kernel";
import sessionStateSql from "./migrations/0001-session-state.sql" with { type: "text" };
import appliedOptionsSql from "./migrations/0002-applied-options.sql" with { type: "text" };
import ultracodeSql from "./migrations/0003-ultracode.sql" with { type: "text" };
import activitySql from "./migrations/0004-activity.sql" with { type: "text" };
import modelsAtSql from "./migrations/0005-models-at.sql" with { type: "text" };
import fileModeSql from "./migrations/0006-file-mode.sql" with { type: "text" };
import modeRequestSql from "./migrations/0007-mode-request.sql" with { type: "text" };
import modeBeforeSql from "./migrations/0008-mode-before.sql" with { type: "text" };
import readMarksSql from "./migrations/0009-read-marks.sql" with { type: "text" };
import { createProjections, PROJECTIONS } from "./state";

export * from "./state";

export const projectionsModule = defineServerModule({
  manifest: { id: "projections", phase: 1, core: true, dependsOn: ["journal"] },
  migrations: [
    { version: 1, name: "session-state", sql: sessionStateSql },
    { version: 2, name: "applied-options", sql: appliedOptionsSql },
    { version: 3, name: "ultracode", sql: ultracodeSql },
    { version: 4, name: "activity", sql: activitySql },
    { version: 5, name: "models-at", sql: modelsAtSql },
    { version: 6, name: "file-mode", sql: fileModeSql },
    { version: 7, name: "mode-request", sql: modeRequestSql },
    { version: 8, name: "mode-before", sql: modeBeforeSql },
    { version: 9, name: "read-marks", sql: readMarksSql },
  ],
  setup(ctx) {
    ctx.services.provide(
      PROJECTIONS,
      createProjections(ctx.db, () => ctx.clock.now()),
    );
  },
});
