import { z } from "zod";
import { ChangedFileSchema } from "./worktree";

export const FOLDERS_AT_ONCE = 80;

const Path = z.string().min(1).max(4096);
const Count = z.number().int().min(0);

export const ListedEntrySchema = z.object({
  name: Path,
  kind: z.enum(["folder", "file", "other"]),
  link: z.boolean(),
  ignored: z.boolean(),
});
export type ListedEntry = z.infer<typeof ListedEntrySchema>;

export const ListingSchema = z.object({
  folder: z.string().max(4096),
  state: z.enum(["ok", "gone", "denied"]),
  entries: z.array(ListedEntrySchema),
  more: Count,
});
export type Listing = z.infer<typeof ListingSchema>;

export const ListingsSchema = z.object({ folders: z.array(ListingSchema).max(FOLDERS_AT_ONCE) });

export const CommitRefSchema = z.object({
  kind: z.enum(["head", "branch", "remote", "tag"]),
  name: z.string().min(1).max(300),
});
export type CommitRef = z.infer<typeof CommitRefSchema>;

export const CommitSchema = z.object({
  hash: z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/),
  parents: Count,
  author: z.string().max(300),
  at: z.number(),
  refs: z.array(CommitRefSchema),
  subject: z.string().max(2000),
});
export type Commit = z.infer<typeof CommitSchema>;

export const CommitLogSchema = z.object({
  branch: z.string().max(300).nullable(),
  ahead: Count.nullable(),
  behind: Count.nullable(),
  commits: z.array(CommitSchema),
  more: z.boolean(),
});
export type CommitLog = z.infer<typeof CommitLogSchema>;

export const CommitViewSchema = z.object({
  message: z.string().max(20_000),
  files: z.array(ChangedFileSchema).max(500),
  more: Count,
});
export type CommitView = z.infer<typeof CommitViewSchema>;
