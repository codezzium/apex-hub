import { defineServerModule } from "@apex-hub/server-kernel";
import { createFleet, FLEET } from "./fleet";
import machinesSql from "./migrations/0001-machines.sql" with { type: "text" };
import containersSql from "./migrations/0002-containers.sql" with { type: "text" };
import poolsSql from "./migrations/0003-pools.sql" with { type: "text" };
import diskUseSql from "./migrations/0004-disk-use.sql" with { type: "text" };
import leftoversSql from "./migrations/0005-leftovers.sql" with { type: "text" };
import poolLimitsSql from "./migrations/0006-pool-limits.sql" with { type: "text" };
import upkeepSql from "./migrations/0007-upkeep.sql" with { type: "text" };
import powerSql from "./migrations/0008-power.sql" with { type: "text" };

export * from "./fleet";
export * from "./reasons";
export * from "./veil";

export const fleetModule = defineServerModule({
  manifest: { id: "fleet", phase: 1, core: true, dependsOn: ["identity"] },
  migrations: [
    { version: 1, name: "machines", sql: machinesSql },
    { version: 2, name: "containers", sql: containersSql },
    { version: 3, name: "pools", sql: poolsSql },
    { version: 4, name: "disk-use", sql: diskUseSql },
    { version: 5, name: "leftovers", sql: leftoversSql },
    { version: 6, name: "pool-limits", sql: poolLimitsSql },
    { version: 7, name: "upkeep", sql: upkeepSql },
    { version: 8, name: "power", sql: powerSql },
  ],
  async setup(ctx) {
    const fleet = await createFleet(ctx.store, ctx.dataDir, () => ctx.clock.now());
    ctx.services.provide(FLEET, fleet);
    ctx.lifecycle.onStop(() => fleet.close());
  },
});
