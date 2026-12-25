import { z } from "zod";
import { HubError } from "./errors";

const MB = 1024 * 1024;

export const FILE_LIMITS = {
  fileBytes: 50 * MB,
  perMessage: 10,
  unsentBytes: 200 * MB,
  nameChars: 200,
} as const;

export const FILE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const FileIdSchema = z.string().regex(FILE_ID, "a file id must be a lower-case UUID");

export const FILE_PLACES = ["inline", "folder"] as const;
export const FilePlaceSchema = z.enum(FILE_PLACES);
export type FilePlace = z.infer<typeof FilePlaceSchema>;

export const UploadedFileSchema = z.object({
  id: FileIdSchema,
  name: z.string(),
  size: z.number().int().min(0),
  mediaType: z.string(),
  image: z.boolean(),
});
export type UploadedFile = z.infer<typeof UploadedFileSchema>;

export const SentFileSchema = UploadedFileSchema.extend({ place: FilePlaceSchema });
export type SentFile = z.infer<typeof SentFileSchema>;

export const UploadResultSchema = z.object({ file: UploadedFileSchema });

export const FILE_PROBLEMS = ["folder_missing", "unsafe", "read_only", "disk_full", "gone"] as const;
export type FileProblem = (typeof FILE_PROBLEMS)[number];

export const UPLOAD_PROBLEMS = ["unsent_full", "hub_full"] as const;
export type UploadProblem = (typeof UPLOAD_PROBLEMS)[number];

const EXTENSION_CHARS = 20;

export function shortName(name: string, limit: number = FILE_LIMITS.nameChars): string {
  if (name.length <= limit) {
    return name;
  }
  const dot = name.lastIndexOf(".");
  const tail = dot > 0 && name.length - dot <= Math.min(EXTENSION_CHARS, limit / 2) ? name.slice(dot) : "";
  const stem = name
    .slice(0, limit - tail.length)
    .toWellFormed()
    .replaceAll("\uFFFD", "");
  return `${stem}${tail}`;
}

export class FileError extends HubError {
  constructor(
    readonly problem: FileProblem,
    readonly file: string,
    message: string,
  ) {
    super("conflict", message, undefined, { problem });
  }
}

export function uploadPath(sessionId: string, id: string, name: string): string {
  const query = new URLSearchParams({ sessionId, id, name: shortName(name) });
  return `/api/file/attachments?${query.toString()}`;
}

export function filePath(id: string): string {
  return `/api/file/attachments/${id}`;
}

export function sentFilesOf(payload: unknown): SentFile[] {
  if (typeof payload !== "object" || payload === null || !("files" in payload)) {
    return [];
  }
  const { files } = payload;
  if (!Array.isArray(files)) {
    return [];
  }
  return files.slice(0, FILE_LIMITS.perMessage).flatMap((file) => {
    const parsed = SentFileSchema.safeParse(file);
    return parsed.success ? [parsed.data] : [];
  });
}
