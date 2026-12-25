import { join, resolve } from "node:path";
import { jsonLogger } from "@apex-hub/server-kernel";
import { startDevHub } from "./dev-hub";

const root = resolve(import.meta.dir, "../../..");
const port = Number(process.env.APEX_HUB_DEV_PORT ?? "8790");

const dev = await startDevHub({
  dataDir: join(root, "tmp", "dev-hub"),
  port,
  webDist: join(root, "apps", "web", "dist"),
  tickMs: 150,
  history: 220,
  log: jsonLogger(),
  accounts: true,
  probeMinutes: 1,
});
console.log(`dev hub: ${dev.url}`);

const stop = async (): Promise<void> => {
  await dev.stop();
  process.exit(0);
};
process.on("SIGINT", () => void stop());
process.on("SIGTERM", () => void stop());
