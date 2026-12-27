import { describe, expect, test } from "bun:test";
import { ConfigError, type HubConfig } from "@apex-hub/server-kernel";
import { applyEnvSettings, postgresFrom, trustsProxy } from "./env-settings";

const config = (minutes?: number): HubConfig => ({
  dataDir: "/data",
  host: "127.0.0.1",
  port: 8080,
  webDist: null,
  modules: {
    ...(minutes === undefined ? {} : { updates: { settings: { claudeUpdateMinutes: minutes } } }),
    accounts: { settings: {} },
  },
});

const minutes = (value: HubConfig) => value.modules.updates?.settings.claudeUpdateMinutes;

describe("hub settings from the environment", () => {
  test("DB_HOST chooses Postgres; without it the hub keeps SQLite", () => {
    expect(postgresFrom({})).toBeNull();
    expect(postgresFrom({ DB_HOST: " ", DB_NAME: "apex", DB_USER: "apex" })).toBeNull();
    const full = { DB_HOST: "shared-pgbouncer", DB_NAME: "apex_hub", DB_USER: "apex", DB_PASSWORD: " p w " };
    expect(postgresFrom(full)).toEqual({
      host: "shared-pgbouncer",
      port: 5432,
      database: "apex_hub",
      user: "apex",
      password: " p w ",
      tls: "disable",
    });
    expect(postgresFrom({ ...full, DB_PORT: "6432", DB_SSLMODE: "require" })).toMatchObject({
      port: 6432,
      tls: "require",
    });
    expect(() => postgresFrom({ DB_HOST: "db" })).toThrow("set DB_NAME and DB_USER too");
    expect(() => postgresFrom({ ...full, DB_PORT: "0" })).toThrow("DB_PORT must be a number");
    expect(() => postgresFrom({ ...full, DB_SSLMODE: "yes" })).toThrow("DB_SSLMODE must be one of");
  });

  test("APEX_HUB_CLAUDE_UPDATES=0 turns Claude updates off and 1 turns them on, over config.json", () => {
    expect(minutes(applyEnvSettings(config(30), { APEX_HUB_CLAUDE_UPDATES: "0" }))).toBe(0);
    expect(minutes(applyEnvSettings(config(), { APEX_HUB_CLAUDE_UPDATES: "0" }))).toBe(0);
    expect(minutes(applyEnvSettings(config(30), { APEX_HUB_CLAUDE_UPDATES: "1" }))).toBe(30);
    expect(minutes(applyEnvSettings(config(0), { APEX_HUB_CLAUDE_UPDATES: " 1 " }))).toBe(60);
    expect(minutes(applyEnvSettings(config(), { APEX_HUB_CLAUDE_UPDATES: "1" }))).toBe(60);
    expect(applyEnvSettings(config(30), { APEX_HUB_CLAUDE_UPDATES: "0" }).modules.accounts).toEqual({
      settings: {},
    });
    const unset = config(30);
    expect(applyEnvSettings(unset, {})).toBe(unset);
    expect(applyEnvSettings(unset, { APEX_HUB_CLAUDE_UPDATES: "" })).toBe(unset);
  });

  test("APEX_HUB_HOST_CHECKS=0 stops the hub from reading container hosts on its own", () => {
    const hours = (value: HubConfig) => value.modules.spaces?.settings.hostCheckHours;
    expect(hours(applyEnvSettings(config(), { APEX_HUB_HOST_CHECKS: "0" }))).toBe(0);
    expect(hours(applyEnvSettings(config(), { APEX_HUB_HOST_CHECKS: "1" }))).toBe(12);
    expect(hours(applyEnvSettings(config(), {}))).toBeUndefined();
    const both = applyEnvSettings(config(30), { APEX_HUB_HOST_CHECKS: "0", APEX_HUB_CLAUDE_UPDATES: "0" });
    expect([hours(both), minutes(both)]).toEqual([0, 0]);
  });

  test("APEX_HUB_PREVIEWS is the address of the sites, and a wrong one is said at the start", () => {
    const hubWith = (value: string) => applyEnvSettings(config(), { APEX_HUB_PREVIEWS: value });
    expect(hubWith(" https://*.preview.example.com ").modules.previews).toEqual({
      settings: { address: "https://*.preview.example.com" },
    });
    expect(hubWith("").modules.previews).toBeUndefined();
    expect(() => hubWith("https://preview.example.com")).toThrow(ConfigError);
  });

  test("APEX_HUB_TRUST_PROXY is off unless it is 1", () => {
    expect([trustsProxy({}), trustsProxy({ APEX_HUB_TRUST_PROXY: "0" })]).toEqual([false, false]);
    expect(trustsProxy({ APEX_HUB_TRUST_PROXY: "1" })).toBe(true);
    expect(() => trustsProxy({ APEX_HUB_TRUST_PROXY: "yes" })).toThrow(
      'APEX_HUB_TRUST_PROXY must be 1 (on) or 0 (off), got "yes"',
    );
  });

  test("any other value stops the hub with a clear message", () => {
    for (const value of ["off", "true", "2", "yes"]) {
      expect(() => applyEnvSettings(config(), { APEX_HUB_CLAUDE_UPDATES: value })).toThrow(ConfigError);
    }
    expect(() => applyEnvSettings(config(), { APEX_HUB_CLAUDE_UPDATES: "off" })).toThrow(
      'APEX_HUB_CLAUDE_UPDATES must be 1 (on) or 0 (off), got "off"',
    );
  });
});
