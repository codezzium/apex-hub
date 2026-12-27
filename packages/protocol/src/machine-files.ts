import { z } from "zod";

export const LOOK_BYTES = 512 * 1024;
export const MACHINE_PATH_CHARS = 1024;

export const MACHINE_FILE_KINDS = ["text", "image", "video", "audio", "pdf", "binary", "empty"] as const;
export type MachineFileKind = (typeof MACHINE_FILE_KINDS)[number];

export const MachineFileSchema = z.object({
  id: z.uuid(),
  path: z.string(),
  name: z.string(),
  size: z.number().int().min(0),
});
export type MachineFile = z.infer<typeof MachineFileSchema>;

export const MachineFileViewSchema = MachineFileSchema.extend({
  kind: z.enum(MACHINE_FILE_KINDS),
  text: z.string().max(LOOK_BYTES),
  cut: z.boolean(),
});
export type MachineFileView = z.infer<typeof MachineFileViewSchema>;

export function machineFilePath(id: string): string {
  return `/api/file/files/${id}`;
}
