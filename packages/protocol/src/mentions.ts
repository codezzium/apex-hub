import { z } from "zod";

export const FileMatchesSchema = z.object({ paths: z.array(z.string().min(1).max(1024)).max(50) });
export type FileMatches = z.infer<typeof FileMatchesSchema>;
