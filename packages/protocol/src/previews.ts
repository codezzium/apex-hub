import { z } from "zod";

export const PREVIEW_PORT_MIN = 1024;
export const PREVIEW_PORT_MAX = 65_535;
export const PREVIEW_PATTERNS_MAX = 20;
export const PREVIEW_PATTERN_CHARS = 200;
export const PREVIEW_PATH_CHARS = 2048;
export const PREVIEW_DAYS = [7, 30] as const;

const LOCAL_HOST = /^(localhost|127(\.\d{1,3}){3}|0\.0\.0\.0|\[::1?\])$/;

export interface LocalAddress {
  readonly port: number;
  readonly path: string;
}

export const isPreviewPort = (port: number): boolean =>
  Number.isInteger(port) && port >= PREVIEW_PORT_MIN && port <= PREVIEW_PORT_MAX;

export function localAddress(address: string, hosts: readonly string[] = []): LocalAddress | null {
  if (!/^http:\/\//i.test(address) || address.length > PREVIEW_PATH_CHARS || !URL.canParse(address)) {
    return null;
  }
  const { hostname, port, pathname, search, hash, username, password } = new URL(address);
  const own = LOCAL_HOST.test(hostname) || hosts.some((host) => host.toLowerCase() === hostname);
  if (!own || !isPreviewPort(Number(port)) || username !== "" || password !== "") {
    return null;
  }
  return { port: Number(port), path: `${pathname}${search}${hash}` };
}

export const PREVIEW_SCOPES = ["page", "pattern", "site"] as const;
export type PreviewScope = (typeof PREVIEW_SCOPES)[number];

export const PREVIEW_PARTS = ["page", "frame", "asset", "data"] as const;
export type PreviewPart = (typeof PREVIEW_PARTS)[number];

export const PreviewRuleSchema = z.object({
  path: z.string(),
  folder: z.boolean(),
  part: z.enum(PREVIEW_PARTS),
});
export type PreviewRule = Readonly<z.infer<typeof PreviewRuleSchema>>;

export const PreviewShareSchema = z.object({
  id: z.string(),
  link: z.string(),
  port: z.number(),
  path: z.string(),
  scope: z.enum(PREVIEW_SCOPES),
  patterns: z.array(z.string()),
  until: z.number().nullable(),
});
export type PreviewShare = Readonly<z.infer<typeof PreviewShareSchema>>;

export const PreviewsSchema = z.object({
  address: z.string().nullable(),
  hosts: z.array(z.string()),
  shares: z.array(PreviewShareSchema),
});
export type Previews = Readonly<z.infer<typeof PreviewsSchema>>;

export const PreviewDoorSchema = z.union([
  z.object({ go: z.string() }),
  z.object({ ask: z.object({ machine: z.string(), port: z.number() }) }),
]);
export type PreviewDoor = Readonly<z.infer<typeof PreviewDoorSchema>>;

export const PreviewPageSchema = z.object({
  link: z.string(),
  opened: z.boolean(),
  rules: z.array(PreviewRuleSchema),
  mark: z.string(),
});
export type PreviewPage = Readonly<z.infer<typeof PreviewPageSchema>>;

export const PreviewTrialSchema = z.object({
  problem: z.object({ pattern: z.number(), text: z.string() }).nullable(),
  page: z.boolean(),
  asked: z.number(),
  covered: z.number(),
  missing: z.array(z.string()),
});
export type PreviewTrial = Readonly<z.infer<typeof PreviewTrialSchema>>;
