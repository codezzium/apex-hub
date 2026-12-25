import { z } from "zod";

export const ERROR_CODES = [
  "unauthorized",
  "forbidden",
  "not_found",
  "invalid",
  "conflict",
  "machine_offline",
  "delivery_failed",
  "already_answered",
  "limit_waiting",
  "throttled",
  "unsupported",
  "internal",
] as const;

export const ErrorCodeSchema = z.enum(ERROR_CODES);
export type ErrorCode = z.infer<typeof ErrorCodeSchema>;

const RETRYABLE: ReadonlySet<ErrorCode> = new Set<ErrorCode>([
  "machine_offline",
  "delivery_failed",
  "limit_waiting",
]);

export function isRetryable(code: ErrorCode): boolean {
  return RETRYABLE.has(code);
}

export const ErrorDetailSchema = z.object({
  problem: z.string().max(40),
  ids: z.array(z.string().max(64)).max(20).optional(),
  params: z
    .record(z.string().max(40), z.union([z.string().max(200), z.number()]))
    .refine((params) => Object.keys(params).length <= 8, "at most 8 params")
    .optional(),
});
export type ErrorDetail = z.infer<typeof ErrorDetailSchema>;

const MESSAGE_CHARS = 2000;

export const WireErrorSchema = z.object({
  code: ErrorCodeSchema,
  retry: z.boolean(),
  message: z.string().max(MESSAGE_CHARS).optional(),
  detail: ErrorDetailSchema.optional(),
});
export type WireError = z.infer<typeof WireErrorSchema>;

export class HubError extends Error {
  readonly code: ErrorCode;
  readonly retry: boolean;
  readonly detail: ErrorDetail | undefined;

  constructor(code: ErrorCode, message?: string, retry: boolean = isRetryable(code), detail?: ErrorDetail) {
    super(message ?? code);
    this.name = "HubError";
    this.code = code;
    this.retry = retry;
    this.detail = detail;
  }

  static fromWire({ code, message, retry, detail }: WireError): HubError {
    return new HubError(code, message, retry, detail);
  }

  toWire(): WireError {
    return {
      code: this.code,
      retry: this.retry,
      ...(this.message === this.code ? {} : { message: this.message.slice(0, MESSAGE_CHARS) }),
      ...(this.detail === undefined ? {} : { detail: this.detail }),
    };
  }
}
