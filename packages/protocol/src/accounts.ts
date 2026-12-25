import { z } from "zod";
import { ErrorDetailSchema } from "./errors";

export const ACCOUNT_COPY_STATES = ["written", "missing", "failed"] as const;

export const AccountCopySchema = z.object({
  grantId: z.string(),
  machineName: z.string(),
  osUser: z.string(),
  state: z.enum(ACCOUNT_COPY_STATES),
});
export type AccountCopy = z.infer<typeof AccountCopySchema>;

export const AccountUsageSchema = z.object({
  window: z.string(),
  utilization: z.number().nullable(),
  resetsAt: z.number().nullable(),
  status: z.string(),
  observedAt: z.number(),
});
export type AccountUsage = z.infer<typeof AccountUsageSchema>;

export const AccountSchema = z.object({
  id: z.string(),
  label: z.string(),
  email: z.string().nullable(),
  plan: z.string().nullable(),
  position: z.number(),
  limitedUntil: z.number().nullable(),
  limitedWindow: z.string().nullable(),
  createdAt: z.number(),
  copies: z.array(AccountCopySchema),
  usage: z.array(AccountUsageSchema),
  measuredAt: z.number().nullable().default(null),
  measureError: z
    .object({ at: z.number(), message: z.string(), reason: ErrorDetailSchema.optional() })
    .nullable()
    .default(null),
});
export type Account = z.infer<typeof AccountSchema>;

export const ACCOUNTS_TOPIC = "accounts";

export const AccountListSchema = z.object({
  accounts: z.array(AccountSchema),
  soleGrants: z.array(z.string()),
  probeEveryMs: z.number().nullable().default(null),
});
export type AccountList = z.infer<typeof AccountListSchema>;

export const AccountRemovalSchema = z.object({
  leftovers: z.array(z.string()),
  running: z.number().int().min(0).default(0),
});

export type AccountRemoval = z.infer<typeof AccountRemovalSchema>;

export const LOGIN_STATES = ["starting", "waiting_code", "code_sent", "done", "failed", "cancelled"] as const;

export const AccountLoginSchema = z.object({
  id: z.string(),
  state: z.enum(LOGIN_STATES),
  url: z.string().nullable(),
  error: z.string().nullable(),
  reason: ErrorDetailSchema.optional(),
  accountId: z.string().nullable(),
});
export type AccountLogin = z.infer<typeof AccountLoginSchema>;

export const ACCOUNT_MODE_AUTO = "auto";
export const ACCOUNT_MODE_MACHINE = "machine";
