import { expect } from "bun:test";
import { randomBytes } from "node:crypto";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ErrorDetail } from "@apex-hub/protocol";
import { FLEET } from "@apex-hub/server-fleet";
import { SPACES, USERS } from "@apex-hub/server-identity";
import {
  type Clock,
  defineServerModule,
  type HubConfig,
  type MemoryLogger,
  memoryLogger,
} from "@apex-hub/server-kernel";
import { RUNS } from "@apex-hub/server-runs";
import { MemoryHost } from "@apex-hub/server-runs/testing";
import type { PostgresSettings } from "@apex-hub/server-store";
import { testPostgres } from "@apex-hub/server-store/testing";
import { composeHub, type Hub, type HubOptions } from "./compose";
import { coreServerModules } from "./modules";

export const dirs: string[] = [];
export const hubs: Hub[] = [];

export async function cleanup(): Promise<void> {
  for (const hub of hubs.splice(0)) {
    await hub.close();
  }
  for (const dir of dirs.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
}

export const testAuth = defineServerModule({
  manifest: { id: "testauth", phase: 99 },
  setup(ctx) {
    ctx.auth.provider("header", {
      authenticate: (request) => {
        const id = request.headers.get("x-test-user") ?? new URL(request.url).searchParams.get("test-user");
        return id === null ? null : { realm: "user", id };
      },
    });
  },
});

export function storeOptions(dir: string): Pick<HubOptions, "postgres" | "postgresSchema"> {
  const postgres = testPostgres();
  return postgres === null ? {} : { postgres, postgresSchema: `t_${Bun.hash(dir).toString(36)}` };
}

export interface World {
  readonly dir: string;
  readonly machine: MemoryHost;
  readonly log: MemoryLogger;
  postgres?: PostgresSettings;
  readonly deaths?: Error[];
}

export async function world(): Promise<World> {
  const dir = await mkdtemp(join(tmpdir(), "apex-sessions-"));
  dirs.push(dir);
  return { dir, machine: new MemoryHost(), log: memoryLogger() };
}

export async function boot(
  w: World,
  extraModules: HubConfig["modules"] = {},
  clock?: Clock,
  beforeStart: (hub: Hub) => void = () => undefined,
): Promise<Hub> {
  const config: HubConfig = {
    dataDir: w.dir,
    host: "127.0.0.1",
    port: 0,
    webDist: null,
    modules: { testauth: { enabled: true, settings: {} }, ...extraModules },
  };
  const hub = await composeHub({
    config,
    modules: [...coreServerModules, testAuth],
    log: w.log,
    ...storeOptions(w.dir),
    ...(w.postgres === undefined ? {} : { postgres: w.postgres }),
    fatal: (error) => w.deaths?.push(error),
    ...(clock === undefined ? {} : { clock }),
    deferStart: true,
  });
  hubs.push(hub);
  hub.service(RUNS).setHostFactory(() => w.machine);
  beforeStart(hub);
  await hub.start();
  return hub;
}

export async function people(hub: Hub) {
  const users = hub.service(USERS);
  const fleet = hub.service(FLEET);
  const ayse = users.create({ username: "ayse", displayName: "Ayşe" });
  const mert = users.create({ username: "mert" });
  const space = hub.service(SPACES).personal(ayse.id);
  const machine = await fleet.addMachine({ spaceId: space.id, name: "dev box", hostName: "10.0.0.5" });
  const ayseGrant = fleet.addGrant({ userId: ayse.id, machineId: machine.id, osUser: "dev" });
  const mertGrant = fleet.addGrant({ userId: mert.id, machineId: machine.id, osUser: "mert" });
  return { ayse, mert, ayseGrant, mertGrant, space };
}

export interface OpResult {
  readonly status: number;
  readonly body: {
    ok: boolean;
    data?: unknown;
    err?: { code: string; message?: string; detail?: ErrorDetail };
  };
}

export async function op(
  hub: Hub,
  userId: string,
  name: string,
  args: unknown,
  opId?: string,
): Promise<OpResult> {
  const response = await hub.fetch(
    new Request(`https://hub.test/api/op/${name}`, {
      method: "POST",
      headers: { "content-type": "application/json", host: "hub.test", "x-test-user": userId },
      body: JSON.stringify(opId === undefined ? { args } : { args, opId }),
    }),
  );
  return { status: response.status, body: (await response.json()) as OpResult["body"] };
}

export async function data<T>(
  hub: Hub,
  userId: string,
  name: string,
  args: unknown,
  opId?: string,
): Promise<T> {
  const result = await op(hub, userId, name, args, opId);
  if (!result.body.ok) {
    throw new Error(`${name} failed: ${JSON.stringify(result.body)}`);
  }
  return result.body.data as T;
}

export interface WindowItem {
  readonly ts: number;
  readonly seq: number;
  readonly kind: string;
  readonly subtype: string | null;
  readonly visible: boolean;
  readonly payload: string;
  readonly opId: string | null;
}

export interface SessionView {
  readonly id: string;
  readonly spaceId: string;
  readonly title: string;
  readonly archived: boolean;
  readonly readOnly: boolean;
  readonly state: {
    status: string;
    pending: { requestId: string }[];
    headSeq: number;
    model: string | null;
    effort: string | null;
    appliedModel: string | null;
    appliedEffort: string | null;
    ultracode: boolean;
    ultracodeAvailable: boolean | null;
    permissionMode: string;
  } | null;
}

export async function window(hub: Hub, userId: string, sessionId: string, limit = 150, before?: number) {
  return data<{ items: WindowItem[]; olderSeq: number | null }>(hub, userId, "sessions.window", {
    sessionId,
    limit,
    ...(before === undefined ? {} : { before }),
  });
}

export function failuresOf(items: readonly WindowItem[]): string[] {
  return items
    .filter((item) => item.kind === "notice" && item.subtype === "delivery_failed")
    .map((item) => {
      const code: unknown = Reflect.get(JSON.parse(item.payload), "code");
      return typeof code === "string" ? code : "";
    });
}

export function textsOf(items: readonly WindowItem[]): string[] {
  return items
    .filter((item) => item.kind === "assistant")
    .map((item) => {
      const parsed: unknown = JSON.parse(item.payload);
      const message = typeof parsed === "object" && parsed !== null ? Reflect.get(parsed, "message") : null;
      const content =
        typeof message === "object" && message !== null ? Reflect.get(message, "content") : null;
      const first: unknown = Array.isArray(content) ? content[0] : null;
      const text = typeof first === "object" && first !== null ? Reflect.get(first, "text") : null;
      return typeof text === "string" ? text : "";
    });
}

export async function until(check: () => Promise<boolean>, what: string, ms = 3000): Promise<void> {
  const started = Date.now();
  while (!(await check())) {
    if (Date.now() - started > ms) {
      throw new Error(`timed out waiting for ${what}`);
    }
    await Bun.sleep(10);
  }
}

export const uuid = (): string => crypto.randomUUID();

export const newToken = (): string => `sk-ant-oat01-${randomBytes(36).toString("base64url")}`;

async function files(dir: string): Promise<Buffer[]> {
  const out: Buffer[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true, recursive: true })) {
    if (entry.isFile()) {
      out.push(await readFile(join(entry.parentPath, entry.name)));
    }
  }
  return out;
}

export async function expectNoToken(
  w: World,
  hub: Hub,
  token: string,
  frames: readonly unknown[],
): Promise<void> {
  expect(Buffer.from(hub.db.serialize()).includes(token)).toBe(false);
  for (const content of await files(w.dir)) {
    expect(content.includes(token)).toBe(false);
  }
  expect(JSON.stringify(w.log.entries)).not.toContain(token);
  expect(JSON.stringify(frames)).not.toContain(token);
}
