import { accountsModule } from "@apex-hub/server-accounts";
import { adminModule } from "@apex-hub/server-admin";
import { attachmentsModule } from "@apex-hub/server-attachments";
import { commandsModule } from "@apex-hub/server-commands";
import { filesModule } from "@apex-hub/server-files";
import { fleetModule } from "@apex-hub/server-fleet";
import { identityModule } from "@apex-hub/server-identity";
import { journalModule } from "@apex-hub/server-journal";
import type { ServerModule } from "@apex-hub/server-kernel";
import { opsModule } from "@apex-hub/server-ops";
import { previewsModule } from "@apex-hub/server-previews";
import { projectionsModule } from "@apex-hub/server-projections";
import { realtimeModule } from "@apex-hub/server-realtime";
import { runsModule } from "@apex-hub/server-runs";
import { searchModule } from "@apex-hub/server-search";
import { sessionsModule } from "@apex-hub/server-sessions";
import { spacesModule } from "@apex-hub/server-spaces";
import { terminalsModule } from "@apex-hub/server-terminals";
import { updatesModule } from "@apex-hub/server-updates";

export type AnyServerModule = ServerModule<unknown>;

export const coreServerModules: readonly AnyServerModule[] = [
  identityModule,
  adminModule,
  fleetModule,
  journalModule,
  projectionsModule,
  sessionsModule,
  runsModule,
  attachmentsModule,
  filesModule,
  previewsModule,
  terminalsModule,
  accountsModule,
  spacesModule,
  updatesModule,
  searchModule,
  commandsModule,
  realtimeModule,
  opsModule,
];

export const productionModules: readonly AnyServerModule[] = [...coreServerModules];
