import { describe, expect, test } from "bun:test";
import { join, resolve } from "node:path";
import { ConfigError, DEFAULT_HOST, DEFAULT_PORT, loadConfig } from "./config";

const files = (map: Record<string, string>) => async (path: string) => map[path] ?? null;

describe("loadConfig", () => {
  test("defaults to loopback and the default port without a config file", async () => {
    const config = await loadConfig({ APEX_HUB_DATA: "/srv/data" }, files({}));
    expect(config).toEqual({
      dataDir: resolve("/srv/data"),
      host: DEFAULT_HOST,
      port: DEFAULT_PORT,
      webDist: null,
      modules: {},
    });
  });

  test("reads modules from the data folder and lets env win for host and port", async () => {
    const dataDir = resolve("/srv/data");
    const config = await loadConfig(
      {
        APEX_HUB_DATA: "/srv/data",
        APEX_HUB_HOST: "0.0.0.0",
        APEX_HUB_PORT: "9000",
        APEX_HUB_WEB_DIST: "/srv/web",
      },
      files({
        [join(dataDir, "config.json")]: JSON.stringify({
          host: "10.0.0.1",
          port: 7000,
          modules: { fixture: { enabled: true, settings: { greeting: "selam" } }, search: {} },
        }),
      }),
    );
    expect(config.host).toBe("0.0.0.0");
    expect(config.port).toBe(9000);
    expect(config.webDist).toBe(resolve("/srv/web"));
    expect(config.modules).toEqual({
      fixture: { enabled: true, settings: { greeting: "selam" } },
      search: { settings: {} },
    });
  });

  test("uses the file's host and port when env is silent", async () => {
    const dataDir = resolve("/d");
    const config = await loadConfig(
      { APEX_HUB_DATA: "/d" },
      files({ [join(dataDir, "config.json")]: '{"host":"10.0.0.1","port":7000}' }),
    );
    expect(config.host).toBe("10.0.0.1");
    expect(config.port).toBe(7000);
  });

  test("rejects bad JSON, unknown keys and bad ports with a clear message", async () => {
    const dataDir = resolve("/d");
    const path = join(dataDir, "config.json");
    await expect(loadConfig({ APEX_HUB_DATA: "/d" }, files({ [path]: "{" }))).rejects.toThrow(
      "is not valid JSON",
    );
    await expect(loadConfig({ APEX_HUB_DATA: "/d" }, files({ [path]: '{"modulez":{}}' }))).rejects.toThrow(
      ConfigError,
    );
    await expect(
      loadConfig({ APEX_HUB_DATA: "/d" }, files({ [path]: '{"modules":{"x":{"enabled":"yes"}}}' })),
    ).rejects.toThrow("is invalid");
    for (const port of ["", "abc", "70000", "-1", "80.5", "123456"]) {
      await expect(loadConfig({ APEX_HUB_DATA: "/d", APEX_HUB_PORT: port }, files({}))).rejects.toThrow(
        "APEX_HUB_PORT must be a number",
      );
    }
  });
});
