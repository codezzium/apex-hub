import { describe, expect, test } from "bun:test";
import { jsonLogger, memoryLogger, redactSecrets } from "./log";

const TOKEN = `sk-ant-oat01-${"A".repeat(40)}_x-y`;

describe("logging", () => {
  test("redacts tokens in messages and fields", () => {
    expect(redactSecrets(`token ${TOKEN} end`)).toBe("token sk-ant-*** end");
    const lines: string[] = [];
    const log = jsonLogger(
      (line) => lines.push(line),
      { svc: "hub" },
      () => 0,
    );
    log
      .child({ module: "accounts" })
      .error(`bad ${TOKEN}`, { detail: { nested: TOKEN }, error: new Error(TOKEN) });
    expect(lines).toHaveLength(1);
    const line = lines[0] ?? "";
    expect(line).not.toContain("AAAA");
    const parsed = JSON.parse(line);
    expect(parsed).toMatchObject({
      time: "1970-01-01T00:00:00.000Z",
      level: "error",
      message: "bad sk-ant-***",
      svc: "hub",
      module: "accounts",
      detail: { nested: "sk-ant-***" },
      error: { name: "Error", message: "sk-ant-***" },
    });
  });

  test("the memory logger also redacts and keeps child fields", () => {
    const log = memoryLogger();
    log.child({ module: "x" }).warn(TOKEN, { value: TOKEN });
    expect(log.entries).toEqual([
      { level: "warn", message: "sk-ant-***", fields: { module: "x", value: "sk-ant-***" } },
    ]);
  });
});
