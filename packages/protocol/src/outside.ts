import { z } from "zod";

export const OutsideTakenSchema = z.object({
  messages: z.number().int().nonnegative(),
  working: z.boolean(),
  older: z.boolean(),
  apart: z.number().int().nonnegative(),
});
export type OutsideTaken = z.infer<typeof OutsideTakenSchema>;
