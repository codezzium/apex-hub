import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type CommandRunner, runCommand } from "./config";
import { backoffDelay, MachineConnection, withDeadline } from "./connection";
import type { SshError } from "./errors";
import { ensureIdentity, type HubIdentity } from "./identity";

let dir = "";
let identity: HubIdentity;
let encryptedKey = "";

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "apex-ssh-"));
  identity = await ensureIdentity(join(dir, "ssh"));
  encryptedKey = join(dir, "encrypted");
  const made = await runCommand("ssh-keygen", [
    "-q",
    "-t",
    "ed25519",
    "-N",
    "secret-words",
    "-f",
    encryptedKey,
  ]);
  if (made.code !== 0) {
    throw new Error(made.stderr);
  }
});

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

const reachableConfig =
  (counter: { calls: number }): CommandRunner =>
  async (_command, args) => {
    if (args.includes("none")) {
      return { code: 0, stdout: "", stderr: "" };
    }
    counter.calls += 1;
    return { code: 0, stdout: "user dev\nhostname 127.0.0.1\nport 1\nidentityfile /nope\n", stderr: "" };
  };

describe("ensureIdentity", () => {
  test("creates the hub key once, private to the hub, and returns its public half", async () => {
    expect(identity.publicKey).toMatch(/^ssh-ed25519 [A-Za-z0-9+/=]+ apex-hub$/);
    const derived = await runCommand("ssh-keygen", ["-y", "-f", identity.privateKeyPath]);
    expect(derived.stdout.trim().split(" ").slice(0, 2)).toEqual(identity.publicKey.split(" ").slice(0, 2));
    if (process.platform !== "win32") {
      expect((await stat(identity.privateKeyPath)).mode & 0o777).toBe(0o600);
      expect((await stat(join(dir, "ssh"))).mode & 0o777).toBe(0o700);
    }
    const before = await readFile(identity.privateKeyPath);
    const again = await ensureIdentity(join(dir, "ssh"));
    expect(again).toEqual(identity);
    expect(await readFile(identity.privateKeyPath)).toEqual(before);
  });

  test("refuses an unsafe key comment", async () => {
    await expect(ensureIdentity(join(dir, "other"), "bad comment")).rejects.toThrow("invalid key comment");
  });
});

describe("backoffDelay", () => {
  test("doubles from the base up to the cap with jitter of plus or minus 20 percent", () => {
    const mid = () => 0.5;
    expect([0, 1, 2, 3, 4, 5, 6].map((n) => backoffDelay(n, 1000, 30_000, mid))).toEqual([
      1000, 2000, 4000, 8000, 16000, 30000, 30000,
    ]);
    expect(backoffDelay(0, 1000, 30_000, () => 0)).toBe(800);
    expect(backoffDelay(0, 1000, 30_000, () => 0.999999)).toBe(1200);
    expect(backoffDelay(500, 1000, 30_000, mid)).toBe(30000);
  });
});

describe("withDeadline", () => {
  test("gives up on a channel that is never confirmed, and discards one that comes late", async () => {
    const discarded: string[] = [];
    const late: ((value: string) => void)[] = [];
    const failure: unknown = await withDeadline<string>(
      20,
      (opened) => late.push(opened),
      (value) => discarded.push(value),
    ).catch((error: unknown) => error);
    expect(failure).toMatchObject({ code: "timeout" });
    late[0]?.("channel");
    expect(discarded).toEqual(["channel"]);
  });

  test("passes the value or the refusal on when it comes in time", async () => {
    const discard = () => undefined;
    expect(await withDeadline<string>(1000, (opened) => opened("channel"), discard)).toBe("channel");
    await expect(
      withDeadline<string>(1000, (_opened, refused) => refused(new Error("refused")), discard),
    ).rejects.toThrow("refused");
    await expect(
      withDeadline<string>(
        1000,
        () => {
          throw new Error("not connected");
        },
        discard,
      ),
    ).rejects.toThrow("not connected");
  });
});

describe("MachineConnection without a reachable machine", () => {
  const failingConfig: CommandRunner = async () => ({ code: 255, stdout: "", stderr: "no such host" });

  test("a config failure marks the connection failed and stops retrying", async () => {
    const states: string[] = [];
    const connection = new MachineConnection({
      alias: "m1",
      configPath: "/nope",
      pins: () => [],
      run: failingConfig,
      backoffBaseMs: 10,
    });
    const told: string[] = [];
    connection.onDown((error) => told.push(error.code));
    connection.onState((state) => states.push(state));
    const error = (await connection.connect().catch((e: unknown) => e)) as SshError;
    expect(error.code).toBe("config");
    expect(told).toEqual(["config"]);
    expect(connection.state).toBe("failed");
    expect(states).toEqual(["connecting", "failed"]);
    await expect(connection.exec("true")).rejects.toThrow("ssh -G m1 failed");
    await Bun.sleep(40);
    expect(states).toEqual(["connecting", "failed"]);
    await connection.close();
    expect(connection.state).toBe("closed");
    await expect(connection.exec("true")).rejects.toThrow("closed");
  });

  test("an unreachable machine is retried with backoff and fails fast in between", async () => {
    const counter = { calls: 0 };
    const connection = new MachineConnection({
      alias: "m1",
      configPath: "/c",
      pins: () => [],
      identityFile: identity.privateKeyPath,
      run: reachableConfig(counter),
      backoffBaseMs: 200,
      readyTimeoutMs: 2000,
    });
    const first = (await connection.connect().catch((e: unknown) => e)) as SshError;
    expect(["unreachable", "timeout"]).toContain(first.code);
    expect(first.message).not.toContain("key");
    expect(connection.state).toBe("down");
    const before = counter.calls;
    let started = false;
    await expect(
      connection.exec("true", {
        onStart: () => {
          started = true;
        },
      }),
    ).rejects.toThrow();
    expect(started).toBe(false);
    expect(counter.calls).toBe(before);
    await Bun.sleep(600);
    expect(counter.calls).toBeGreaterThan(before);
    await connection.close();
    const afterClose = counter.calls;
    await Bun.sleep(400);
    expect(counter.calls).toBe(afterClose);
  });

  test("a key that cannot be used is a permanent config error", async () => {
    for (const keyFile of [import.meta.path, encryptedKey]) {
      const counter = { calls: 0 };
      const connection = new MachineConnection({
        alias: "m1",
        configPath: "/c",
        pins: () => [],
        identityFile: keyFile,
        run: reachableConfig(counter),
        backoffBaseMs: 10,
      });
      const error = (await connection.connect().catch((e: unknown) => e)) as SshError;
      expect(error.code).toBe("config");
      expect(error.message).toContain("cannot be used");
      expect(connection.state).toBe("failed");
      const calls = counter.calls;
      await Bun.sleep(60);
      expect(counter.calls).toBe(calls);
      await connection.close();
    }
  });

  test("forwarding only reaches loopback and valid ports", async () => {
    const connection = new MachineConnection({
      alias: "m1",
      configPath: "/c",
      pins: () => [],
      run: failingConfig,
    });
    await expect(connection.forward(80, "10.0.0.1")).rejects.toThrow("limited to loopback");
    await expect(connection.forward(0)).rejects.toThrow("invalid port");
    await expect(connection.forward(70000)).rejects.toThrow("invalid port");
    await expect(connection.stream(null, {})).rejects.toThrow("needs a PTY");
    await connection.close();
  });
});
