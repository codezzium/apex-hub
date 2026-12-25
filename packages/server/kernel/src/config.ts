import { join, resolve } from "node:path";
import { z } from "zod";

const ModuleConfigSchema = z.strictObject({
  enabled: z.boolean().optional(),
  settings: z.record(z.string(), z.unknown()).default({}),
});

const PortSchema = z.number().int().min(0).max(65535);

const FileConfigSchema = z.strictObject({
  host: z.string().min(1).optional(),
  port: PortSchema.optional(),
  modules: z.record(z.string(), ModuleConfigSchema).default({}),
});

export const HubConfigSchema = z.strictObject({
  dataDir: z.string().min(1),
  host: z.string().min(1),
  port: PortSchema,
  webDist: z.string().min(1).nullable(),
  modules: z.record(z.string(), ModuleConfigSchema),
});

export type HubConfig = z.infer<typeof HubConfigSchema>;
export type ModuleConfig = z.infer<typeof ModuleConfigSchema>;

export const DEFAULT_HOST = "127.0.0.1";
export const DEFAULT_PORT = 8080;
export const CONFIG_FILE = "config.json";

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

export type Env = Readonly<Record<string, string | undefined>>;
export type ReadText = (path: string) => Promise<string | null>;

const readTextFile: ReadText = async (path) => {
  const file = Bun.file(path);
  return (await file.exists()) ? await file.text() : null;
};

function parsePort(raw: string): number {
  if (!/^\d{1,5}$/.test(raw)) {
    throw new ConfigError(`APEX_HUB_PORT must be a number from 0 to 65535, got "${raw}"`);
  }
  const port = Number(raw);
  if (port > 65535) {
    throw new ConfigError(`APEX_HUB_PORT must be a number from 0 to 65535, got "${raw}"`);
  }
  return port;
}

export async function loadConfig(env: Env, readText: ReadText = readTextFile): Promise<HubConfig> {
  const dataDir = resolve(env.APEX_HUB_DATA ?? "data");
  const path = join(dataDir, CONFIG_FILE);
  const text = await readText(path);
  let fileValue: unknown = {};
  if (text !== null) {
    try {
      fileValue = JSON.parse(text);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new ConfigError(`${path} is not valid JSON: ${reason}`);
    }
  }
  const parsed = FileConfigSchema.safeParse(fileValue);
  if (!parsed.success) {
    throw new ConfigError(`${path} is invalid:\n${z.prettifyError(parsed.error)}`);
  }
  const file = parsed.data;
  return {
    dataDir,
    host: env.APEX_HUB_HOST ?? file.host ?? DEFAULT_HOST,
    port: env.APEX_HUB_PORT === undefined ? (file.port ?? DEFAULT_PORT) : parsePort(env.APEX_HUB_PORT),
    webDist: env.APEX_HUB_WEB_DIST === undefined ? null : resolve(env.APEX_HUB_WEB_DIST),
    modules: file.modules,
  };
}
