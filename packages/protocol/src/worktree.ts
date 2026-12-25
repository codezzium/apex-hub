import { z } from "zod";

export const CHANGE_STATES = ["added", "modified", "deleted", "renamed", "untracked", "conflict"] as const;
export type ChangeState = (typeof CHANGE_STATES)[number];

const Path = z.string().min(1).max(4096);
const Lines = z.number().int().min(0).nullable();

export const ChangedFileSchema = z.object({
  path: Path,
  from: Path.nullable(),
  state: z.enum(CHANGE_STATES),
  added: Lines,
  removed: Lines,
});
export type ChangedFile = z.infer<typeof ChangedFileSchema>;

export const WorktreeSchema = z.object({
  git: z.boolean(),
  branch: z.string().max(300).nullable(),
  files: z.array(ChangedFileSchema).max(500),
  more: z.number().int().min(0),
  inner: z.array(Path).max(20),
});
export type Worktree = z.infer<typeof WorktreeSchema>;

export const FilePatchSchema = z.object({
  path: Path,
  patch: z.string().max(400_000),
  cut: z.boolean(),
  binary: z.boolean(),
});
export type FilePatch = z.infer<typeof FilePatchSchema>;
