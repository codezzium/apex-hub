import { describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { USAGE_PROBE_ARGS } from "@apex-hub/machine-scripts";
import { type ExecOptions, type ExecResult, SshError, type Transport } from "@apex-hub/machine-ssh";
import { stubTransport } from "@apex-hub/machine-ssh/testing";
import { cleanProbeError, readUsageOutput, USAGE_OUTPUT_BYTES, USAGE_TIMEOUT_MS } from "./usage";
import { usageFrom, Vault } from "./vault";

const TOKEN = `sk-ant-oat01-${"b".repeat(40)}`;
const FAKE_MAIN = join(import.meta.dir, "../../../../tools/fake-claude/src/main.ts");

const line = (value: object): string => JSON.stringify(value);

const rateEvent = (utilization: number, status = "allowed") =>
  line({
    type: "rate_limit_event",
    rate_limit_info: {
      status,
      rateLimitType: "five_hour",
      unifiedWindows: { five_hour: { utilization, resetsAt: 1_800_000_000, status } },
    },
  });

const exit = (parts: Partial<ExecResult>): ExecResult => ({
  code: 0,
  signal: null,
  lost: false,
  stdout: "",
  stderr: "",
  ...parts,
});

interface Call {
  readonly command: string;
  readonly options: ExecOptions | undefined;
}

function probeTransport(reply: (call: Call) => Partial<ExecResult> | Error, start = true) {
  const calls: Call[] = [];
  const transport: Transport = stubTransport({
    exec: async (command: string, options?: ExecOptions): Promise<ExecResult> => {
      const call = { command, options };
      calls.push(call);
      if (start) {
        options?.onStart?.();
      }
      const answer = reply(call);
      if (answer instanceof Error) {
        throw answer;
      }
      return exit(answer);
    },
  });
  return { transport, calls };
}

describe("usage probe output", () => {
  test("keeps the last rate info and the last error result, like the old probe reader", () => {
    const stdout = [
      "not json",
      line({ type: "system", subtype: "init" }),
      rateEvent(0.2),
      "[1, 2]",
      line({ type: "rate_limit_event", rate_limit_info: [1] }),
      rateEvent(0.31),
      line({ type: "result", is_error: true, subtype: "error_during_execution", result: "" }),
      line({ type: "result", is_error: false, result: "OK" }),
      "",
    ].join("\n");
    const read = readUsageOutput(stdout);
    expect(read.info).toMatchObject({ unifiedWindows: { five_hour: { utilization: 0.31 } } });
    expect(read.error).toBe("error_during_execution");
    expect(readUsageOutput(line({ type: "result", is_error: true }))).toEqual({
      info: null,
      error: "claude reported an error",
    });
    expect(readUsageOutput("")).toEqual({ info: null, error: null });
  });

  test("failure text hides tokens and keeps only the last line, at most 300 characters", () => {
    expect(cleanProbeError(`first line\n\n  failed for ${TOKEN} here  \n\n`)).toBe(
      "failed for sk-ant-… here",
    );
    expect(cleanProbeError("key sk-ant-api03-abc_DEF-123 rejected")).toBe("key sk-ant-… rejected");
    expect(cleanProbeError("x".repeat(400))).toHaveLength(300);
    expect(cleanProbeError(" \r\n ")).toBe("unknown error");
  });

  test("rate info wins over an error, and failures fall back to stderr and then the exit code", () => {
    expect(usageFrom(exit({ code: 1, stdout: `${rateEvent(1, "rejected")}\n` }))).toMatchObject({
      ok: true,
      info: { status: "rejected" },
    });
    expect(
      usageFrom(
        exit({ code: 1, stdout: line({ type: "result", is_error: true, result: "Invalid API key" }) }),
      ),
    ).toEqual({ ok: false, error: "Invalid API key" });
    expect(usageFrom(exit({ code: 127, stderr: `sh: 1: exec: claude: not found\n` }))).toEqual({
      ok: false,
      error: "sh: 1: exec: claude: not found",
    });
    expect(usageFrom(exit({ code: 3 }))).toEqual({ ok: false, error: "claude exited with code 3" });
    expect(usageFrom(exit({ code: 0 }))).toEqual({ ok: false, error: "claude sent no usage figures" });
    expect(() => usageFrom(exit({ code: 67 }))).toThrow(expect.objectContaining({ code: "missing" }));
    expect(() => usageFrom(exit({ code: 64 }))).toThrow(expect.objectContaining({ code: "invalid" }));
  });
});

describe("Vault.usage", () => {
  test("quotes the slot and the command, keeps the token off the command line and bounds the run", async () => {
    const { transport, calls } = probeTransport(() => ({ stdout: rateEvent(0.42) }));
    const probe = await new Vault(transport, "hub1").usage("acc1", ["bun", "/opt/claude it's"]);
    expect(probe).toMatchObject({ ok: true, info: { unifiedWindows: { five_hour: { utilization: 0.42 } } } });
    expect(calls[0]?.command).toEndWith(` apex 'hub1' 'acc1' 'bun' '/opt/claude it'\\''s'`);
    expect(calls[0]?.command).toContain("--no-session-persistence");
    expect(calls[0]?.command).not.toContain(TOKEN);
    expect(calls[0]?.options).toMatchObject({
      timeoutMs: USAGE_TIMEOUT_MS,
      maxOutputBytes: USAGE_OUTPUT_BYTES,
    });
    expect(calls[0]?.options?.stdin).toBeUndefined();
    const vault = new Vault(transport, "hub1");
    await expect(vault.usage("../x", ["claude"])).rejects.toMatchObject({ code: "invalid" });
    await expect(vault.usage("acc1", [])).rejects.toMatchObject({ code: "invalid" });
    expect(calls).toHaveLength(1);
  });

  test("a machine that cannot start the probe throws, while one that stops it mid-run gives failure text", async () => {
    const offline = probeTransport(() => new SshError("unreachable", "dev box did not answer"), false);
    await expect(new Vault(offline.transport, "hub1").usage("acc1", ["claude"])).rejects.toMatchObject({
      code: "unreachable",
    });
    const slow = probeTransport(() => new SshError("timeout", "command did not finish in 120000 ms"));
    expect(await new Vault(slow.transport, "hub1").usage("acc1", ["claude"])).toEqual({
      ok: false,
      error: "the usage probe timed out",
      cut: "no_answer",
    });
    const noisy = probeTransport(() => new SshError("invalid", "command output passed 1048576 bytes"));
    expect(await new Vault(noisy.transport, "hub1").usage("acc1", ["claude"])).toEqual({
      ok: false,
      error: "command output passed 1048576 bytes",
    });
    const missing = probeTransport(() => ({ code: 67 }));
    await expect(new Vault(missing.transport, "hub1").usage("acc1", ["claude"])).rejects.toMatchObject({
      code: "missing",
    });
    const absent = probeTransport(() => ({ code: 68 }));
    await expect(new Vault(absent.transport, "hub1").usage("acc1", ["claude"])).rejects.toMatchObject({
      code: "failed",
      message: "claude was not found on this machine",
    });
  });
});

describe("the fake claude print mode", () => {
  async function print(env: Record<string, string>, args: readonly string[] = USAGE_PROBE_ARGS) {
    const cwd = await mkdtemp(join(tmpdir(), "apex-print-"));
    const inherited = Object.entries(process.env).filter(
      ([name]) => name !== "CLAUDE_CODE_OAUTH_TOKEN" && name !== "FAKE_CLAUDE_RATE_INFO",
    );
    try {
      const child = Bun.spawn([process.execPath, FAKE_MAIN, ...args], {
        cwd,
        env: { ...Object.fromEntries(inherited), HOME: cwd, USERPROFILE: cwd, ...env },
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
      });
      const [stdout, stderr, code] = await Promise.all([
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
        child.exited,
      ]);
      return exit({ code, stdout, stderr });
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  }

  test("answers the probe with one turn and the default five-hour and seven-day figures", async () => {
    const result = await print({ CLAUDE_CODE_OAUTH_TOKEN: TOKEN });
    expect(result.code).toBe(0);
    const types = result.stdout
      .trim()
      .split("\n")
      .map((text) => Reflect.get(JSON.parse(text), "type"));
    expect(types).toEqual(["system", "rate_limit_event", "assistant", "result"]);
    const probe = usageFrom(result);
    expect(probe).toMatchObject({
      ok: true,
      info: {
        status: "allowed",
        unifiedWindows: {
          five_hour: { utilization: 0.12, status: "allowed" },
          seven_day: { utilization: 0.04, status: "allowed" },
        },
      },
    });
  });

  test("reports the rate info it is given and refuses a missing or revoked token", async () => {
    const rejected = { status: "rejected", rateLimitType: "seven_day", resetsAt: 1_800_000_000 };
    const given = await print({
      CLAUDE_CODE_OAUTH_TOKEN: TOKEN,
      FAKE_CLAUDE_RATE_INFO: JSON.stringify(rejected),
    });
    expect(usageFrom(given)).toEqual({ ok: true, info: rejected });
    const revoked = await print({ CLAUDE_CODE_OAUTH_TOKEN: `${TOKEN.slice(0, -4)}DEAD` });
    expect(revoked.code).toBe(1);
    expect(usageFrom(revoked)).toEqual({
      ok: false,
      error: "OAuth token has been revoked · Please run /login",
    });
    expect(usageFrom(await print({}))).toEqual({ ok: false, error: "Invalid API key · Please run /login" });
    const quiet = await print({ CLAUDE_CODE_OAUTH_TOKEN: TOKEN }, [
      "-p",
      "ok",
      "--output-format",
      "stream-json",
    ]);
    expect(usageFrom(quiet)).toEqual({
      ok: false,
      error: "Error: When using --print, --output-format=stream-json requires --verbose",
    });
  });
});
