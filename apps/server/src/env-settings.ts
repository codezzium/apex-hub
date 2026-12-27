import { ConfigError, type Env, type HubConfig } from "@apex-hub/server-kernel";
import { previewAddress } from "@apex-hub/server-previews";
import { type PostgresSettings, TLS_MODES } from "@apex-hub/server-store";

export const CLAUDE_UPDATES_ENV = "APEX_HUB_CLAUDE_UPDATES";
export const HOST_CHECKS_ENV = "APEX_HUB_HOST_CHECKS";
export const PREVIEWS_ENV = "APEX_HUB_PREVIEWS";
export const TRUST_PROXY_ENV = "APEX_HUB_TRUST_PROXY";
const DEFAULT_UPDATE_MINUTES = 60;
const DEFAULT_CHECK_HOURS = 12;

function switchOf(env: Env, name: string): boolean | null {
  const raw = env[name];
  const value = raw?.trim() ?? "";
  if (value === "") {
    return null;
  }
  if (value === "1") {
    return true;
  }
  if (value === "0") {
    return false;
  }
  throw new ConfigError(`${name} must be 1 (on) or 0 (off), got "${raw}"`);
}

const DEFAULT_DB_PORT = 5432;

export function postgresFrom(env: Env): PostgresSettings | null {
  const read = (name: string): string => env[name]?.trim() ?? "";
  const host = read("DB_HOST");
  if (host === "") {
    return null;
  }
  const missing = ["DB_NAME", "DB_USER"].filter((name) => read(name) === "");
  if (missing.length > 0) {
    throw new ConfigError(`DB_HOST is set, so the hub uses Postgres; set ${missing.join(" and ")} too`);
  }
  const port = read("DB_PORT") === "" ? DEFAULT_DB_PORT : Number(read("DB_PORT"));
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new ConfigError(`DB_PORT must be a number from 1 to 65535, got "${read("DB_PORT")}"`);
  }
  const wanted = read("DB_SSLMODE") === "" ? "disable" : read("DB_SSLMODE");
  const tls = TLS_MODES.find((mode) => mode === wanted);
  if (tls === undefined) {
    throw new ConfigError(`DB_SSLMODE must be one of ${TLS_MODES.join(", ")}, got "${wanted}"`);
  }
  return {
    host,
    port,
    database: read("DB_NAME"),
    user: read("DB_USER"),
    password: env.DB_PASSWORD ?? "",
    tls,
  };
}

export function trustsProxy(env: Env): boolean {
  return switchOf(env, TRUST_PROXY_ENV) ?? false;
}

function applySwitch(
  config: HubConfig,
  on: boolean | null,
  module: string,
  setting: string,
  usual: number,
): HubConfig {
  if (on === null) {
    return config;
  }
  const current = config.modules[module];
  const configured = current?.settings[setting];
  const value = !on ? 0 : typeof configured === "number" && configured > 0 ? configured : usual;
  return {
    ...config,
    modules: {
      ...config.modules,
      [module]: {
        ...(current?.enabled === undefined ? {} : { enabled: current.enabled }),
        settings: { ...(current?.settings ?? {}), [setting]: value },
      },
    },
  };
}

function withPreviews(config: HubConfig, address: string): HubConfig {
  if (address === "") {
    return config;
  }
  try {
    previewAddress(address);
  } catch {
    throw new ConfigError(`${PREVIEWS_ENV} must look like https://*.example.com, got "${address}"`);
  }
  const current = config.modules.previews;
  const settings = { ...(current?.settings ?? {}), address };
  return { ...config, modules: { ...config.modules, previews: { ...current, settings } } };
}

export function applyEnvSettings(config: HubConfig, env: Env): HubConfig {
  const claude = switchOf(env, CLAUDE_UPDATES_ENV);
  const hosts = switchOf(env, HOST_CHECKS_ENV);
  return applySwitch(
    applySwitch(
      withPreviews(config, env[PREVIEWS_ENV]?.trim() ?? ""),
      claude,
      "updates",
      "claudeUpdateMinutes",
      DEFAULT_UPDATE_MINUTES,
    ),
    hosts,
    "spaces",
    "hostCheckHours",
    DEFAULT_CHECK_HOURS,
  );
}
