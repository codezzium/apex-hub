import { z } from "zod";

export const RewindSchema = z.object({
  files: z.array(z.string().min(1).max(1024)).max(200),
  more: z.number().int().min(0),
  added: z.number().int().min(0),
  removed: z.number().int().min(0),
  mark: z.string().min(1).max(64),
});
export type Rewind = z.infer<typeof RewindSchema>;
