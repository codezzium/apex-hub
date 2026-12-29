import { readFile } from "node:fs/promises";
import { hopKey, MachineConnection, type PinnedKey } from "@apex-hub/machine-ssh";
import { memoryLogger } from "@apex-hub/server-kernel";
import { startDevHub } from "@apex-hub/tool-dev-hub";

interface LabEnv {
  readonly configPath: string;
  readonly identityFile: string;
  readonly pins: Readonly<Record<string, readonly PinnedKey[]>>;
}

export const LAB_PORT = 8799;

export async function labMachine(): Promise<MachineConnection> {
  const env: LabEnv = JSON.parse(await readFile("/data/ssh/env.json", "utf8"));
  const connection = new MachineConnection({
    alias: "m1",
    configPath: env.configPath,
    identityFile: env.identityFile,
    pins: (hop) => env.pins[hopKey(hop)] ?? [],
    keepaliveIntervalMs: 1000,
    keepaliveCountMax: 3,
    backoffBaseMs: 200,
  });
  await connection.connect();
  return connection;
}

if (import.meta.main) {
  const connection = await labMachine();
  const dev = await startDevHub({
    dataDir: "/tmp/lab-hub",
    port: LAB_PORT,
    hostname: "0.0.0.0",
    webDist: "/work/apps/web/dist",
    tickMs: 5,
    history: 3,
    log: memoryLogger(),
    accounts: true,
    shell: connection,
  });
  console.log(`lab hub ${dev.url}`);
}
