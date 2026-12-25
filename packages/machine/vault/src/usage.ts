import { VAULT_EXIT } from "@apex-hub/machine-scripts";
import { type ExecResult, errorText, SshError } from "@apex-hub/machine-ssh";

export const USAGE_TIMEOUT_MS = 60_000;
export const USAGE_OUTPUT_BYTES = 1024 * 1024;
export const PROBE_ERROR_LIMIT = 300;

export const NO_FIGURES = "claude sent no usage figures";

const TOKEN_LIKE = /sk-ant-[A-Za-z0-9_-]*/g;

export type UsageProbe =
  | { readonly ok: true; readonly info: object }
  | { readonly ok: false; readonly error: string; readonly cut?: "no_answer" | "lost" };

export interface UsageOutput {
  readonly info: object | null;
  readonly error: string | null;
}

const isRecord = (value: unknown): value is object =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const filled = (value: unknown): string | null => (typeof value === "string" && value !== "" ? value : null);

export function cleanProbeError(text: string): string {
  const lines = text
    .replace(TOKEN_LIKE, "sk-ant-…")
    .split(/\r?\n|\r/)
    .map((line) => line.trim())
    .filter((line) => line !== "");
  return (lines.at(-1) ?? "unknown error").slice(0, PROBE_ERROR_LIMIT);
}

export function readUsageOutput(stdout: string): UsageOutput {
  let info: object | null = null;
  let error: string | null = null;
  for (const line of stdout.split("\n")) {
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch {
      continue;
    }
    if (!isRecord(value)) {
      continue;
    }
    const type = Reflect.get(value, "type");
    const rate: unknown = Reflect.get(value, "rate_limit_info");
    if (type === "rate_limit_event" && isRecord(rate)) {
      info = rate;
    } else if (type === "result" && Reflect.get(value, "is_error") === true) {
      error =
        filled(Reflect.get(value, "result")) ??
        filled(Reflect.get(value, "subtype")) ??
        "claude reported an error";
    }
  }
  return { info, error };
}

const VAULT_CODES: ReadonlySet<number> = new Set(Object.values(VAULT_EXIT));

export function isVaultExit(code: number | null): boolean {
  return code !== null && VAULT_CODES.has(code);
}

export function probeFailure(result: ExecResult, error: string | null): string {
  if (error !== null) {
    return cleanProbeError(error);
  }
  if (result.stderr.trim() !== "") {
    return cleanProbeError(result.stderr);
  }
  return result.code === 0
    ? NO_FIGURES
    : `claude exited with ${result.code === null ? (result.signal ?? "no exit code") : `code ${result.code}`}`;
}

const LINK_CODES: ReadonlySet<string> = new Set(["channel_failed", "closed", "unreachable"]);

export function interruptedProbe(error: unknown): UsageProbe {
  if (error instanceof SshError && error.code === "timeout") {
    return { ok: false, error: "the usage probe timed out", cut: "no_answer" };
  }
  const text = { ok: false, error: cleanProbeError(errorText(error)) } as const;
  return error instanceof SshError && LINK_CODES.has(error.code) ? { ...text, cut: "lost" } : text;
}
