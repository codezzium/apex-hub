import { z } from "zod";
import { ErrorCodeSchema, ErrorDetailSchema } from "./errors";

export const PROBLEM_NOTICES = ["delivery_retry", "delivery_failed", "sign_in_needed", "work_cut"] as const;
export type ProblemNoticeKind = (typeof PROBLEM_NOTICES)[number];

export const ProblemNoticeSchema = z.object({
  code: ErrorCodeSchema,
  message: z.string(),
  detail: ErrorDetailSchema.optional(),
  gaveUp: z.boolean().optional(),
});
export type ProblemNotice = z.infer<typeof ProblemNoticeSchema>;

export const DROPPED_BECAUSE = ["taken_back", "stopped", "closed"] as const;

export const DroppedNoticeSchema = z.object({
  count: z.number(),
  opIds: z.array(z.string()).default([]),
  because: z.enum(DROPPED_BECAUSE).default("stopped"),
  unreached: ErrorDetailSchema.optional(),
});
export type DroppedNotice = z.infer<typeof DroppedNoticeSchema>;

export const SWITCH_REASONS = ["limit", "order", "refused"] as const;

export const AccountSwitchNoticeSchema = z.object({
  from: z.string().nullable(),
  to: z.string().nullable(),
  reason: z.enum(SWITCH_REASONS),
});
export type AccountSwitchNotice = z.infer<typeof AccountSwitchNoticeSchema>;
