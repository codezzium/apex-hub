import { join } from "node:path";
import { FILE_LIMITS } from "@apex-hub/protocol";
import { clientOf, throughProxy } from "@apex-hub/server-identity";
import { ConfigError, type Env, jsonLogger, type Logger, loadConfig } from "@apex-hub/server-kernel";
import { composeHub, type Hub, type HubSocketData } from "./compose";
import { askRecover, openControl, type Recovered } from "./control";
import { applyEnvSettings, postgresFrom, trustsProxy } from "./env-settings";
import { productionModules } from "./modules";

const MAX_BODY_BYTES = FILE_LIMITS.fileBytes + 1024 * 1024;
const FILE_IDLE_SECONDS = 120;

export interface RunningHub {
  readonly url: string;
  stop(): Promise<void>;
}

export interface ServeOptions {
  readonly hostname: string;
  readonly port: number;
  readonly client?: (request: Request, peer: string | null) => string;
}

export function serveHub(hub: Hub, options: ServeOptions): Bun.Server<HubSocketData> {
  return Bun.serve<HubSocketData>({
    hostname: options.hostname,
    port: options.port,
    maxRequestBodySize: MAX_BODY_BYTES,
    fetch: (request, server) => {
      const client = (): string | undefined =>
        options.client?.(request, server.requestIP(request)?.address ?? null);
      const atHost = hub.atHost(request);
      if (atHost !== null) {
        return atHost({
          client: client() ?? null,
          patience: (seconds) => server.timeout(request, seconds),
          upgrade: (socket, headers) =>
            server.upgrade(request, {
              data: { host: socket },
              ...(headers === undefined ? {} : { headers }),
            }),
        });
      }
      const path = new URL(request.url).pathname;
      if (path === "/ws" || path.startsWith("/ws/")) {
        return hub.upgrade(request, server);
      }
      if (path.startsWith("/api/file/")) {
        server.timeout(request, FILE_IDLE_SECONDS);
      }
      return hub.fetch(request, client());
    },
    websocket: hub.websocket,
  });
}

export async function startHub(
  env: Env,
  log: Logger = jsonLogger(),
  fatal: (error: Error) => void = () => process.exit(1),
): Promise<RunningHub> {
  const config = applyEnvSettings(await loadConfig(env), env);
  const trustProxy = trustsProxy(env);
  const postgres = postgresFrom(env);
  if (postgres !== null && (await Bun.file(join(config.dataDir, "hub.db")).exists())) {
    log.warn("the hub uses Postgres now; what is in the old hub.db of its data folder is not shown", {
      dataDir: config.dataDir,
    });
  }
  const hub = await composeHub({
    config,
    modules: productionModules,
    log,
    build: env.APEX_HUB_BUILD ?? "dev",
    postgres,
    fatal,
  });
  let warned = trustProxy;
  const clientFor = (request: Request, peer: string | null): string => {
    if (!warned && throughProxy(request)) {
      warned = true;
      log.warn(
        "requests come through a proxy, so everyone shares one address; set APEX_HUB_TRUST_PROXY=1 (see the README)",
      );
    }
    return clientOf(request, peer, trustProxy);
  };
  const server = serveHub(hub, { hostname: config.host, port: config.port, client: clientFor });
  const survive = (error: unknown): void => log.error("an error nobody handled", { error });
  process.on("unhandledRejection", survive);
  process.on("uncaughtException", survive);
  const control = await openControl(config.dataDir, hub.control, log);
  const url = server.url.toString();
  log.info("hub listening", {
    url,
    bootId: hub.bootId,
    modules: hub.modules,
    dataDir: config.dataDir,
    database:
      postgres === null ? "sqlite" : `postgres ${postgres.host}:${postgres.port}/${postgres.database}`,
  });
  return {
    url,
    async stop() {
      await control?.stop();
      await server.stop(true);
      await hub.close();
      process.off("unhandledRejection", survive);
      process.off("uncaughtException", survive);
    },
  };
}

export async function recoverAdmin(env: Env, username: string | undefined): Promise<Recovered> {
  try {
    const { dataDir } = await loadConfig(env);
    return await askRecover(dataDir, username);
  } catch (error) {
    if (error instanceof ConfigError) {
      return { ok: false, reason: "refused", message: error.message };
    }
    throw error;
  }
}
