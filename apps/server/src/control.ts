import { chmodSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { type ErrorCode, HubError } from "@apex-hub/protocol";
import type { AdminConsole } from "@apex-hub/server-admin";
import type { Logger } from "@apex-hub/server-kernel";
import { z } from "zod";
import { BodyTooLarge, readText, tooLarge } from "./files";

const RECOVER_PATH = "/admin/recover";
const BODY_BYTES = 4096;
const ANSWER_WAIT_MS = 30_000;

const RecoverSchema = z.strictObject({ username: z.string().min(1).max(64).optional() });
const AnswerSchema = z.union([
  z.object({ ok: z.literal(true), data: z.object({ username: z.string(), link: z.string() }) }),
  z.object({ ok: z.literal(false), err: z.object({ message: z.string() }) }),
]);

export interface ControlDeps {
  readonly admin: () => AdminConsole;
  readonly log: Logger;
  readonly fail: (reason: ErrorCode | HubError, message?: string) => Response;
}

export type ControlHandler = (request: Request) => Promise<Response>;

export interface ControlSocket {
  stop(): Promise<void>;
}

export type Recovered =
  | { readonly ok: true; readonly username: string; readonly link: string }
  | { readonly ok: false; readonly reason: "unsupported" | "no-hub" | "refused"; readonly message: string };

export function controlPath(dataDir: string): string {
  return join(dataDir, "hub.sock");
}

export function createControl({ admin, log, fail }: ControlDeps): ControlHandler {
  return async (request) => {
    if (request.method !== "POST" || new URL(request.url).pathname !== RECOVER_PATH) {
      return fail("not_found");
    }
    let body: unknown;
    try {
      body = JSON.parse(await readText(request, BODY_BYTES));
    } catch (error) {
      return error instanceof BodyTooLarge ? tooLarge(error.limit) : fail("invalid", "body must be JSON");
    }
    const parsed = RecoverSchema.safeParse(body);
    if (!parsed.success) {
      return fail("invalid", z.prettifyError(parsed.error));
    }
    try {
      return Response.json({ ok: true, data: admin().recover(parsed.data.username) });
    } catch (error) {
      if (error instanceof HubError) {
        return fail(error);
      }
      log.error("making a recovery link failed", { error });
      return fail("internal", "the hub could not make the link; its log says why");
    }
  };
}

function codeOf(error: unknown): string | null {
  return error instanceof Error && "code" in error && typeof error.code === "string" ? error.code : null;
}

async function inUse(path: string): Promise<boolean> {
  try {
    const socket = await Bun.connect({ unix: path, socket: { data: () => undefined } });
    socket.end();
    return true;
  } catch (error) {
    const code = codeOf(error);
    if (code === "ECONNREFUSED" || code === "ENOENT") {
      return false;
    }
    throw error;
  }
}

async function listen(path: string, handler: ControlHandler): Promise<ControlSocket> {
  const server = Bun.serve({
    unix: path,
    development: false,
    maxRequestBodySize: BODY_BYTES,
    fetch: handler,
  });
  try {
    chmodSync(path, 0o600);
  } catch (error) {
    await server.stop(true);
    throw error;
  }
  return { stop: () => server.stop(true) };
}

export async function openControl(
  dataDir: string,
  handler: ControlHandler,
  log: Logger,
): Promise<ControlSocket | null> {
  if (process.platform === "win32") {
    return null;
  }
  const path = controlPath(dataDir);
  try {
    try {
      return await listen(path, handler);
    } catch (error) {
      if (codeOf(error) !== "EADDRINUSE") {
        throw error;
      }
    }
    if (await inUse(path)) {
      log.warn("another hub runs on this data folder, so admin recover reaches that one", { path });
      return null;
    }
    await rm(path, { force: true });
    return await listen(path, handler);
  } catch (error) {
    log.warn("admin recover will not work: its socket could not be opened", { path, error });
    return null;
  }
}

export async function askRecover(dataDir: string, username: string | undefined): Promise<Recovered> {
  if (process.platform === "win32") {
    return { ok: false, reason: "unsupported", message: "this command does not work on Windows itself" };
  }
  const path = controlPath(dataDir);
  try {
    const response = await fetch(`http://hub${RECOVER_PATH}`, {
      unix: path,
      method: "POST",
      body: JSON.stringify({ username }),
      signal: AbortSignal.timeout(ANSWER_WAIT_MS),
    });
    const answer = AnswerSchema.parse(await response.json());
    return answer.ok
      ? { ok: true, ...answer.data }
      : { ok: false, reason: "refused", message: answer.err.message };
  } catch (error) {
    const code = codeOf(error);
    if (code === "ENOENT" || code === "ECONNREFUSED") {
      return { ok: false, reason: "no-hub", message: `no hub is running on the data folder ${dataDir}` };
    }
    if (code === "EACCES" || code === "EPERM") {
      return {
        ok: false,
        reason: "refused",
        message: `${path} belongs to another user; run this as the user the hub runs as`,
      };
    }
    const why = error instanceof Error ? error.message : String(error);
    return { ok: false, reason: "refused", message: `the hub gave no answer, try again: ${why}` };
  }
}
