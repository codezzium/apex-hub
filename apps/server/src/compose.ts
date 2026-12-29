import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { type ErrorCode, HubError, refuse, resolveModules } from "@apex-hub/protocol";
import { ADMIN } from "@apex-hub/server-admin";
import {
  AUTH,
  createAuthRoutes,
  originProblem,
  originRefusal,
  SETTINGS,
  USERS,
} from "@apex-hub/server-identity";
import {
  type Clock,
  createModuleContext,
  createRegistries,
  type HostCall,
  type HostSocket,
  type HubConfig,
  jsonLogger,
  type Logger,
  newId,
  type Registries,
  type ServiceKey,
  systemClock,
} from "@apex-hub/server-kernel";
import { REALTIME, type Socket, type SocketData } from "@apex-hub/server-realtime";
import {
  applyMigrations,
  createBlobRoot,
  type Database,
  localStore,
  openDatabase,
  openPostgres,
  type PostgresSettings,
  restrictMode,
  type Unrestricted,
} from "@apex-hub/server-store";
import { Hono } from "hono";
import { z } from "zod";
import { createControl } from "./control";
import { BodyTooLarge, createFileRoutes, readText, tooLarge } from "./files";
import { gatedSocket, settledWithin } from "./gate";
import type { AnyServerModule } from "./modules";
import { createStaticHandler } from "./static";

export interface HubOptions {
  readonly config: HubConfig;
  readonly modules: readonly AnyServerModule[];
  readonly clock?: Clock;
  readonly log?: Logger;
  readonly databasePath?: string;
  readonly postgres?: PostgresSettings | null;
  readonly postgresSchema?: string;
  readonly fatal?: (error: Error) => void;
  readonly build?: string;
  readonly deferStart?: boolean;
}

export interface Hub {
  readonly bootId: string;
  readonly build: string;
  readonly modules: readonly string[];
  readonly registries: Registries;
  readonly db: Database;
  readonly websocket: HubWebSocket;
  start(): Promise<void>;
  upgrade(request: Request, server: Upgrader): Promise<Response | undefined>;
  service<T>(key: ServiceKey<T>): T;
  fetch(request: Request, client?: string): Promise<Response>;
  atHost(request: Request): ((call: HostCall) => Promise<Response | undefined>) | null;
  control(request: Request): Promise<Response>;
  close(): Promise<void>;
}

export interface HostSocketData {
  readonly host: HostSocket;
}

export type HubSocketData = SocketData | HostSocketData;

export interface Upgrader {
  upgrade(
    request: Request,
    options: { data: HubSocketData; headers?: Readonly<Record<string, string>> },
  ): boolean;
}

export interface HubSocket {
  readonly data: HubSocketData;
  send(data: string | Uint8Array): number;
  getBufferedAmount(): number;
  close(code?: number, reason?: string): void;
}

export interface HubWebSocket {
  readonly maxPayloadLength: number;
  readonly idleTimeout: number;
  open(socket: HubSocket): void;
  message(socket: HubSocket, message: string | Uint8Array): void;
  close(socket: HubSocket, code?: number, reason?: string): void;
}

export class HubStartError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "HubStartError";
  }
}

const STATUS: Readonly<Record<ErrorCode, 400 | 401 | 403 | 404 | 409 | 429 | 500 | 501 | 503>> = {
  unauthorized: 401,
  forbidden: 403,
  not_found: 404,
  invalid: 400,
  conflict: 409,
  already_answered: 409,
  machine_offline: 503,
  delivery_failed: 503,
  limit_waiting: 429,
  throttled: 429,
  unsupported: 501,
  internal: 500,
};

type AppEnv = { Bindings: { readonly client?: string } };

const OP_BODY_BYTES = 8 * 1024 * 1024;
const ANSWER_WAIT_MS = 20_000;

const OpBodySchema = z.strictObject({
  args: z.unknown().optional(),
  opId: z.string().min(1).max(128).optional(),
});

const SECURITY_HEADERS: Readonly<Record<string, string>> = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "same-origin",
  "x-frame-options": "DENY",
};

function errorJson(reason: ErrorCode | HubError, message?: string): Response {
  const error = reason instanceof HubError ? reason : new HubError(reason, message);
  return Response.json({ ok: false, err: error.toWire() }, { status: STATUS[error.code] });
}

function settingsFor(module: AnyServerModule, config: HubConfig): unknown {
  const raw = config.modules[module.manifest.id]?.settings ?? {};
  if (module.settings === undefined) {
    if (Object.keys(raw).length > 0) {
      throw new HubStartError(`module "${module.manifest.id}" takes no settings`);
    }
    return {};
  }
  const parsed = module.settings.safeParse(raw);
  if (!parsed.success) {
    throw new HubStartError(
      `settings for module "${module.manifest.id}" are invalid:\n${z.prettifyError(parsed.error)}`,
    );
  }
  return parsed.data;
}

async function runStopHooks(registries: Registries, log: Logger): Promise<void> {
  for (const hook of registries.stopHooks.splice(0).reverse()) {
    try {
      await hook.fn();
    } catch (error) {
      log.error("stop hook failed", { module: hook.module, error });
    }
  }
}

export async function composeHub(options: HubOptions): Promise<Hub> {
  const { config } = options;
  const clock = options.clock ?? systemClock;
  const log = options.log ?? jsonLogger();
  const build = options.build ?? "dev";
  const selection = new Map(
    Object.entries(config.modules).map(([id, entry]) => [id, entry.enabled] as const),
  );
  const active = resolveModules(options.modules, selection);
  const settings = new Map(
    active.map((module) => [module.manifest.id, settingsFor(module, config)] as const),
  );

  const readable: Unrestricted = (path, error) =>
    log.warn("other users on this computer may be able to read the hub's data", { path, error });
  await mkdir(config.dataDir, { recursive: true, mode: 0o700 });
  restrictMode(config.dataDir, 0o700, readable);
  const migrations = active.map((module) => ({
    module: module.manifest.id,
    core: module.manifest.core === true,
    migrations: module.migrations ?? [],
  }));
  const postgres = options.postgres ?? null;
  const store =
    postgres === null
      ? localStore(openDatabase(options.databasePath ?? join(config.dataDir, "hub.db"), readable))
      : await openPostgres({
          settings: postgres,
          migrations,
          now: () => clock.now(),
          warn: (message, detail) => log.warn(message, { ...detail }),
          fatal: (error) => {
            log.error("the hub cannot go on with its database", { error });
            options.fatal?.(error);
          },
          ...(options.postgresSchema === undefined ? {} : { schema: options.postgresSchema }),
        });
  const { db } = store;
  const registries = createRegistries(log);
  const bootId = newId("b", clock.now());
  try {
    if (store.remote === null) {
      applyMigrations(db, migrations, () => clock.now());
    }
    const blobs = createBlobRoot(join(config.dataDir, "blobs"));
    const byId = new Map(active.map((module) => [module.manifest.id, module] as const));
    const reachableFrom = (id: string): Set<string> => {
      const seen = new Set<string>();
      const walk = (current: string): void => {
        for (const dep of byId.get(current)?.manifest.dependsOn ?? []) {
          if (!seen.has(dep)) {
            seen.add(dep);
            walk(dep);
          }
        }
      };
      walk(id);
      return seen;
    };
    for (const module of active) {
      const context = createModuleContext({
        module,
        settings: settings.get(module.manifest.id),
        registries,
        store,
        clock,
        log,
        blobs,
        dataDir: config.dataDir,
        bootId,
        reachable: reachableFrom(module.manifest.id),
      });
      try {
        await module.setup?.(context);
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        throw new HubStartError(`module "${module.manifest.id}" failed to start: ${reason}`);
      }
    }
  } catch (error) {
    await runStopHooks(registries, log);
    await store.close();
    throw error;
  }

  let closed = false;
  const moduleIds = active.map((module) => module.manifest.id);
  const app = new Hono<AppEnv>();

  app.get("/health", (c) => c.json({ ok: true, bootId, build }));
  app.get("/api/modules", (c) => c.json({ modules: moduleIds }));
  const auth = registries.services.use("hub", new Set(moduleIds), AUTH);
  const authRoutes = createAuthRoutes(
    auth,
    registries.services.use("hub", new Set(moduleIds), USERS),
    (request) => registries.auth.authenticate(request),
    registries.services.use("hub", new Set(moduleIds), SETTINGS),
  );
  app.all("/api/auth/*", async (c) => (await authRoutes(c.req.raw, c.env.client)) ?? errorJson("not_found"));
  const opHandler = async (request: Request, op: string): Promise<Response> => {
    const problem = originProblem(request);
    if (problem !== null) {
      return errorJson(originRefusal(problem));
    }
    if (!(request.headers.get("content-type") ?? "").toLowerCase().startsWith("application/json")) {
      return errorJson("invalid", "the content type must be application/json");
    }
    const principal = await registries.auth.authenticate(request);
    if (principal === null) {
      return errorJson(refuse("signed_out", {}, { message: "unauthorized" }));
    }
    let body: unknown;
    try {
      body = JSON.parse(await readText(request, OP_BODY_BYTES));
    } catch (error) {
      if (error instanceof BodyTooLarge) {
        return tooLarge(error.limit);
      }
      return errorJson("invalid", "body must be JSON");
    }
    const still = await registries.auth.authenticate(request);
    if (still?.id !== principal.id || still.realm !== principal.realm) {
      return errorJson(refuse("signed_out", {}, { message: "unauthorized" }));
    }
    const parsed = OpBodySchema.safeParse(body);
    if (!parsed.success) {
      return errorJson(refuse("bad_input", {}, { message: z.prettifyError(parsed.error) }));
    }
    const result = await registries.ops.dispatch(principal, op, parsed.data.args, parsed.data.opId);
    return Response.json(result, { status: result.ok ? 200 : STATUS[result.err.code] });
  };
  app.post("/api/op/:op", (c) => opHandler(c.req.raw, c.req.param("op")));
  const files = createFileRoutes({ registries, auth, log, fail: errorJson });
  app.post("/api/file/:module", (c) => files.receive(c.req.raw, c.req.param("module")));
  app.get("/api/file/:module/:id", (c) => files.serve(c.req.raw, c.req.param("module"), c.req.param("id")));
  app.all("/api/*", () => errorJson("not_found"));

  if (config.webDist !== null) {
    const serveStatic = createStaticHandler(config.webDist);
    app.all("*", (c) => serveStatic(c.req.raw));
  }

  const withHeaders = (response: Response): Response => {
    const headers = new Headers(response.headers);
    for (const [key, value] of Object.entries(SECURITY_HEADERS)) {
      if (!headers.has(key)) {
        headers.set(key, value);
      }
    }
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
  };

  let started = false;
  let socketCounter = 0;
  const allModules = new Set(moduleIds);
  const realtime = registries.services.use("hub", allModules, REALTIME);
  const gates = new Map<number, Socket>();
  const isHubs = (socket: HubSocket): socket is HubSocket & { readonly data: SocketData } =>
    !("host" in socket.data);
  const gated = (socket: Socket): Socket => {
    if (store.remote === null) {
      return socket;
    }
    const known = gates.get(socket.data.socketId) ?? gatedSocket(socket, store.settled);
    gates.set(socket.data.socketId, known);
    return known;
  };
  const once = async (answer: Promise<Response>): Promise<Response> => {
    const response = await answer;
    return (await settledWithin(store.settled, ANSWER_WAIT_MS))
      ? response
      : withHeaders(Response.json({ ok: false, err: refuse("database_away").toWire() }, { status: 503 }));
  };
  const control = createControl({
    admin: () => registries.services.use("hub", allModules, ADMIN),
    log,
    fail: errorJson,
  });
  const hub: Hub = {
    bootId,
    build,
    modules: moduleIds,
    registries,
    db,
    websocket: {
      maxPayloadLength: OP_BODY_BYTES,
      idleTimeout: 60,
      open: (socket) => {
        if (isHubs(socket)) {
          realtime.open(gated(socket));
        } else if ("host" in socket.data) {
          socket.data.host.open({
            send: (data) => void socket.send(data),
            close: (code, reason) => socket.close(code, reason),
          });
        }
      },
      message: (socket, message) => {
        if (isHubs(socket)) {
          void realtime.message(gated(socket), message);
        } else if ("host" in socket.data) {
          socket.data.host.message(message);
        }
      },
      close: (socket, code, reason) => {
        if (isHubs(socket)) {
          realtime.close(gated(socket));
          gates.delete(socket.data.socketId);
        } else if ("host" in socket.data) {
          socket.data.host.close(code ?? 1005, reason ?? "");
        }
      },
    },
    async upgrade(request, server) {
      if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") {
        return errorJson("invalid", "a WebSocket upgrade is expected");
      }
      const problem = originProblem(request);
      if (problem !== null) {
        return errorJson(originRefusal(problem));
      }
      const principal = await registries.auth.authenticate(request);
      if (principal === null) {
        return errorJson(refuse("signed_out", {}, { message: "unauthorized" }));
      }
      const [, name = "", id = ""] =
        /^\/ws\/([a-z][a-z0-9-]*)\/([^/]+)$/.exec(new URL(request.url).pathname) ?? [];
      if (name !== "") {
        const route = registries.sockets.find(name);
        const host = route?.realm === principal.realm ? route.open(principal, id) : null;
        if (host === null) {
          return errorJson("not_found");
        }
        return server.upgrade(request, { data: { host } })
          ? undefined
          : errorJson("invalid", "the WebSocket upgrade failed");
      }
      socketCounter += 1;
      if (server.upgrade(request, { data: { principal, socketId: socketCounter } })) {
        return undefined;
      }
      return errorJson("invalid", "the WebSocket upgrade failed");
    },
    async start() {
      if (started) {
        return;
      }
      started = true;
      for (const hook of registries.startHooks) {
        try {
          await hook.fn();
        } catch (error) {
          log.error("start hook failed", { module: hook.module, error });
        }
      }
    },
    service(key) {
      return registries.services.use("hub", allModules, key);
    },
    fetch: (request, client) => once(respond(request, client)),
    atHost(request) {
      const matched = registries.hosts.find(request.headers.get("host"));
      if (matched === null) {
        return null;
      }
      return async (call) => {
        try {
          return await matched.def.fetch(request, call);
        } catch (error) {
          log.error("host kind failed", { kind: matched.kind, module: matched.owner, error });
          return new Response("bad gateway", { status: 502 });
        }
      };
    },
    control: (request) => once(control(request)),
    async close() {
      if (closed) {
        return;
      }
      closed = true;
      await runStopHooks(registries, log);
      await store.close();
    },
  };
  const respond = async (request: Request, client?: string): Promise<Response> => {
    const served = await hub.atHost(request)?.({
      client: client ?? null,
      patience: () => undefined,
      upgrade: () => false,
    });
    if (served !== undefined) {
      return served;
    }
    return withHeaders(await app.fetch(request, client === undefined ? {} : { client }));
  };
  if (options.deferStart !== true) {
    await hub.start();
  }
  return hub;
}
