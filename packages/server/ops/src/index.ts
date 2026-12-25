import { defineServerModule } from "@apex-hub/server-kernel";

export const opsModule = defineServerModule({
  manifest: { id: "ops", phase: 1, core: true, dependsOn: [] },
});
