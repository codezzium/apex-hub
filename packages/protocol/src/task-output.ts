import { z } from "zod";

export const TaskOutputSchema = z.object({ text: z.string().max(40_000), cut: z.boolean() });
export type TaskOutput = z.infer<typeof TaskOutputSchema>;
