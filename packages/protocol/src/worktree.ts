import { z } from "zod";
import { ErrorDetailSchema } from "./errors";

export const CHANGE_STATES = ["added", "modified", "deleted", "renamed", "untracked", "conflict"] as const;
export type ChangeState = (typeof CHANGE_STATES)[number];
export const CHANGE_PARTS = ["merge", "staged", "work"] as const;
export type ChangePart = (typeof CHANGE_PARTS)[number];

const Path = z.string().min(1).max(4096);
const Lines = z.number().int().min(0).nullable();

export const ChangedFileSchema = z.object({
  path: Path,
  from: Path.nullable(),
  state: z.enum(CHANGE_STATES),
  part: z.enum(CHANGE_PARTS),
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

export const RepoSchema = WorktreeSchema.omit({ git: true }).extend({
  name: z.string().max(4096),
  problem: ErrorDetailSchema.nullable(),
});
export type Repo = z.infer<typeof RepoSchema>;

export const WorkspaceSchema = z.object({
  folder: z.string().max(4096),
  repos: z.array(RepoSchema).max(21),
  more: z.number().int().min(0),
});
export type Workspace = z.infer<typeof WorkspaceSchema>;

export const FilePatchSchema = z.object({
  path: Path,
  patch: z.string().max(400_000),
  cut: z.boolean(),
  binary: z.boolean(),
});
export type FilePatch = z.infer<typeof FilePatchSchema>;
