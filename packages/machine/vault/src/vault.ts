import {
  isSafeId,
  remoteCommand,
  SLOT_CHECK_SCRIPT,
  SLOT_IDENTIFY_SCRIPT,
  SLOT_READ_SCRIPT,
  SLOT_REMOVE_SCRIPT,
  SLOT_USAGE_SCRIPT,
  SLOT_WRITE_SCRIPT,
  slotPath,
  VAULT_EXIT,
} from "@apex-hub/machine-scripts";
import type { ExecResult, Transport } from "@apex-hub/machine-ssh";
import {
  interruptedProbe,
  isVaultExit,
  probeFailure,
  readUsageOutput,
  USAGE_OUTPUT_BYTES,
  USAGE_TIMEOUT_MS,
  type UsageProbe,
} from "./usage";

export const TOKEN_PATTERN = /^sk-ant-oat\d{2}-[A-Za-z0-9_-]{20,400}$/;

export function cleanToken(text: string): string | null {
  const token = text.replace(/\s+/g, "");
  return TOKEN_PATTERN.test(token) ? token : null;
}

export type VaultErrorCode = "invalid" | "missing" | "failed";

export class VaultError extends Error {
  readonly code: VaultErrorCode;
  readonly noClaude: boolean;

  constructor(code: VaultErrorCode, message: string, noClaude = false) {
    super(message);
    this.name = "VaultError";
    this.code = code;
    this.noClaude = noClaude;
  }
}

export interface AuthInfo {
  readonly email: string | null;
  readonly plan: string | null;
}

const EMAIL_FORM = /^[^\s@]+@[^\s@]+$/;
const EMAIL_LIMIT = 254;
const PLAN_LIMIT = 40;

function shortText(value: unknown, limit: number): string | null {
  return typeof value === "string" &&
    value !== "" &&
    value.length <= limit &&
    !/\p{C}/u.test(value) &&
    !value.includes("sk-ant-")
    ? value
    : null;
}

export function parseAuthStatus(stdout: string): AuthInfo {
  try {
    const value: unknown = JSON.parse(stdout);
    if (typeof value !== "object" || value === null) {
      return { email: null, plan: null };
    }
    const plan = (name: string): string | null => shortText(Reflect.get(value, name), PLAN_LIMIT);
    const email = shortText(Reflect.get(value, "email"), EMAIL_LIMIT);
    return {
      email: email !== null && EMAIL_FORM.test(email) ? email : null,
      plan: plan("planTier") ?? plan("subscriptionType"),
    };
  } catch {
    return { email: null, plan: null };
  }
}

export interface VaultPort {
  write(slotId: string, token: string): Promise<void>;
  read(slotId: string): Promise<string>;
  has(slotId: string): Promise<boolean>;
  remove(slotId: string): Promise<void>;
  identify(slotId: string, command: readonly string[]): Promise<AuthInfo>;
  usage(slotId: string, command: readonly string[]): Promise<UsageProbe>;
  path(slotId: string): string;
}

function failure(what: string, result: ExecResult): VaultError {
  if (result.code === VAULT_EXIT.noCommand) {
    return new VaultError("failed", "claude was not found on this machine", true);
  }
  const code =
    result.code === VAULT_EXIT.missing
      ? "missing"
      : result.code === VAULT_EXIT.badArguments || result.code === VAULT_EXIT.badToken
        ? "invalid"
        : "failed";
  return new VaultError(code, `${what} failed (exit ${result.code ?? result.signal ?? "lost"})`);
}

export function usageFrom(result: ExecResult): UsageProbe {
  const { info, error } = readUsageOutput(result.stdout);
  if (info !== null) {
    return { ok: true, info };
  }
  if (isVaultExit(result.code)) {
    throw failure("measuring the usage", result);
  }
  return { ok: false, error: probeFailure(result, error) };
}

export class Vault implements VaultPort {
  constructor(
    private readonly transport: Transport,
    private readonly hubId: string,
  ) {
    if (!isSafeId(hubId)) {
      throw new VaultError("invalid", `invalid hub id "${hubId}"`);
    }
  }

  private check(slotId: string): void {
    if (!isSafeId(slotId)) {
      throw new VaultError("invalid", `invalid slot id "${slotId}"`);
    }
  }

  private async exec(
    what: string,
    script: string,
    args: readonly string[],
    stdin?: string,
    timeoutMs = 20_000,
  ): Promise<string> {
    const result = await this.transport.exec(remoteCommand(script, [this.hubId, ...args]), {
      timeoutMs,
      maxOutputBytes: 64 * 1024,
      ...(stdin === undefined ? {} : { stdin }),
    });
    if (result.code !== 0) {
      throw failure(what, result);
    }
    return result.stdout;
  }

  path(slotId: string): string {
    this.check(slotId);
    return slotPath(this.hubId, slotId);
  }

  async write(slotId: string, token: string): Promise<void> {
    this.check(slotId);
    if (!TOKEN_PATTERN.test(token)) {
      throw new VaultError("invalid", "this is not a Claude token");
    }
    await this.exec("storing the token", SLOT_WRITE_SCRIPT, [slotId], token);
  }

  async read(slotId: string): Promise<string> {
    this.check(slotId);
    const token = (await this.exec("reading the token", SLOT_READ_SCRIPT, [slotId])).trim();
    if (!TOKEN_PATTERN.test(token)) {
      throw new VaultError("failed", "the stored token is damaged");
    }
    return token;
  }

  async has(slotId: string): Promise<boolean> {
    this.check(slotId);
    return (await this.exec("checking the token", SLOT_CHECK_SCRIPT, [slotId])).trim() === "present";
  }

  async remove(slotId: string): Promise<void> {
    this.check(slotId);
    await this.exec("removing the token", SLOT_REMOVE_SCRIPT, [slotId]);
  }

  async identify(slotId: string, command: readonly string[]): Promise<AuthInfo> {
    this.check(slotId);
    if (command.length === 0) {
      throw new VaultError("invalid", "no claude command");
    }
    const out = await this.exec(
      "reading the account",
      SLOT_IDENTIFY_SCRIPT,
      [slotId, ...command],
      undefined,
      30_000,
    );
    return parseAuthStatus(out);
  }

  async usage(slotId: string, command: readonly string[]): Promise<UsageProbe> {
    this.check(slotId);
    if (command.length === 0) {
      throw new VaultError("invalid", "no claude command");
    }
    let started = false;
    let result: ExecResult;
    try {
      result = await this.transport.exec(remoteCommand(SLOT_USAGE_SCRIPT, [this.hubId, slotId, ...command]), {
        timeoutMs: USAGE_TIMEOUT_MS,
        maxOutputBytes: USAGE_OUTPUT_BYTES,
        onStart: () => {
          started = true;
        },
      });
    } catch (error) {
      if (!started) {
        throw error;
      }
      return interruptedProbe(error);
    }
    return usageFrom(result);
  }
}
