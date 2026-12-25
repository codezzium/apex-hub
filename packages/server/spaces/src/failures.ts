import {
  type ErrorDetail,
  HubError,
  isReasonKey,
  type ReasonArgs,
  type ReasonKey,
  reasonDetail,
  reasonText,
} from "@apex-hub/protocol";

export class Failure extends Error {
  constructor(
    message: string,
    readonly reason: ErrorDetail,
  ) {
    super(message);
    this.name = "Failure";
  }
}

export function reasonOf(error: unknown): ErrorDetail | undefined {
  return error instanceof Failure ? error.reason : error instanceof HubError ? error.detail : undefined;
}

const BARE_EXIT = /^the (?:host|machine) answered with exit code (\S+)$/;

export function exitOnly(text: string): ErrorDetail | null {
  const code = BARE_EXIT.exec(text)?.[1];
  return code === undefined ? null : reasonDetail("tool_exit_code", { code });
}

export function exitReason(family: "container" | "host", code: number | null, text: string): ErrorDetail {
  const key = `${family}_${code ?? "none"}`;
  return isReasonKey(key)
    ? { problem: key }
    : (exitOnly(text) ??
        reasonDetail(family === "host" ? "host_failed" : "container_failed", { detail: text }));
}

export function failWith<K extends ReasonKey>(key: K, ...args: ReasonArgs<K>): Failure {
  return new Failure(reasonText(key, ...args), reasonDetail(key, ...args));
}
