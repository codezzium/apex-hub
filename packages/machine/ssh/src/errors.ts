export type SshErrorCode =
  | "config"
  | "unreachable"
  | "timeout"
  | "host_key_unknown"
  | "host_key_mismatch"
  | "auth_failed"
  | "channel_failed"
  | "closed"
  | "unsupported"
  | "invalid";

export interface HopRef {
  readonly alias: string;
  readonly name: string;
  readonly port: number;
}

export interface PresentedKey {
  readonly type: string;
  readonly fingerprint: string;
  readonly key: string;
}

export type SshFailure = "no_host" | "refused" | "no_way" | "timeout" | "closed" | "blocked" | "other";

export interface SshErrorDetails {
  readonly hop?: HopRef;
  readonly user?: string;
  readonly beyond?: { readonly host: string; readonly port: number };
  readonly presented?: PresentedKey;
  readonly cause?: unknown;
}

const PROHIBITED = 1;

const BY_ERRNO: ReadonlyMap<string, SshFailure> = new Map([
  ["ENOTFOUND", "no_host"],
  ["EAI_AGAIN", "no_host"],
  ["EAI_NONAME", "no_host"],
  ["ENODATA", "no_host"],
  ["ECONNREFUSED", "refused"],
  ["EHOSTUNREACH", "no_way"],
  ["ENETUNREACH", "no_way"],
  ["EADDRNOTAVAIL", "no_way"],
  ["ETIMEDOUT", "timeout"],
  ["ECONNRESET", "closed"],
  ["EPIPE", "closed"],
]);

const BY_TEXT: readonly (readonly [RegExp, SshFailure])[] = [
  [/name resolution|name or service not known|not known|no address associated|could not resolve/i, "no_host"],
  [/connection refused/i, "refused"],
  [/no route to host|network is unreachable/i, "no_way"],
  [/timed out|did not answer in time/i, "timeout"],
  [/closed|lost|ended|reset by peer/i, "closed"],
];

function failureOf(code: SshErrorCode, message: string, cause: unknown): SshFailure {
  if (code === "timeout") {
    return "timeout";
  }
  if (typeof cause === "object" && cause !== null) {
    const errno = Reflect.get(cause, "code");
    const known = typeof errno === "string" ? BY_ERRNO.get(errno) : undefined;
    if (known !== undefined) {
      return known;
    }
    if (Reflect.get(cause, "reason") === PROHIBITED) {
      return "blocked";
    }
  }
  const text = cause === undefined ? message : errorText(cause);
  return BY_TEXT.find(([pattern]) => pattern.test(text))?.[1] ?? (code === "closed" ? "closed" : "other");
}

export class SshError extends Error {
  readonly code: SshErrorCode;
  readonly hop: HopRef | undefined;
  readonly presented: PresentedKey | undefined;
  readonly user: string | undefined;
  readonly beyond: { readonly host: string; readonly port: number } | undefined;
  readonly failure: SshFailure;

  constructor(code: SshErrorCode, message: string, details: SshErrorDetails = {}) {
    super(message, details.cause === undefined ? undefined : { cause: details.cause });
    this.name = "SshError";
    this.code = code;
    this.hop = details.hop;
    this.presented = details.presented;
    this.user = details.user;
    this.beyond = details.beyond;
    this.failure = failureOf(code, message, details.cause);
  }

  get permanent(): boolean {
    return (
      this.code === "host_key_unknown" ||
      this.code === "host_key_mismatch" ||
      this.code === "auth_failed" ||
      this.code === "config"
    );
  }
}

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
