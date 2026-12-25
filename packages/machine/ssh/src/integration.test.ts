import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { createHash, randomBytes } from "node:crypto";
import { appendFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ConnectionOptions, MachineConnection } from "./connection";
import type { HopRef, SshError } from "./errors";
import { hopKey, type PinnedKey } from "./hostkey";

interface TestEnv {
  readonly configPath: string;
  readonly identityFile: string;
  readonly innerIdentityFile: string;
  readonly marker: string;
  readonly pins: Readonly<Record<string, readonly PinnedKey[]>>;
  readonly hosts: { readonly m1: string; readonly m2: string; readonly jump: string };
}

const envPath = process.env.APEX_SSH_TEST_ENV;
const env: TestEnv | null = envPath === undefined ? null : JSON.parse(await readFile(envPath, "utf8"));
const LONG = 60_000;

const opened: MachineConnection[] = [];

afterEach(async () => {
  for (const connection of opened.splice(0)) {
    await connection.close();
  }
});

afterAll(async () => {
  if (env !== null) {
    await appendFile(env.marker, "machine-ssh\n");
  }
});

function pinsFrom(
  testEnv: TestEnv,
  override: (hop: HopRef) => readonly PinnedKey[] | undefined = () => undefined,
) {
  return (hop: HopRef): readonly PinnedKey[] => override(hop) ?? testEnv.pins[hopKey(hop)] ?? [];
}

function connect(
  testEnv: TestEnv,
  options: Partial<ConnectionOptions> & { alias: string },
): MachineConnection {
  const connection = new MachineConnection({
    configPath: testEnv.configPath,
    identityFile: testEnv.identityFile,
    pins: pinsFrom(testEnv),
    keepaliveIntervalMs: 1000,
    keepaliveCountMax: 2,
    backoffBaseMs: 200,
    backoffMaxMs: 1000,
    readyTimeoutMs: 8000,
    ...options,
  });
  opened.push(connection);
  return connection;
}

async function blackhole(host: string, on: boolean): Promise<void> {
  const resolved = Bun.spawnSync(["getent", "hosts", host]).stdout.toString().trim().split(/\s+/)[0];
  if (resolved === undefined || resolved === "") {
    throw new Error(`cannot resolve ${host}`);
  }
  const result = Bun.spawnSync(["ip", "route", on ? "add" : "del", "blackhole", resolved]);
  if (result.exitCode !== 0 && on) {
    throw new Error(`ip route failed: ${result.stderr.toString()}`);
  }
}

function waitFor(check: () => boolean, timeoutMs: number, what: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const tick = (): void => {
      if (check()) {
        resolve();
      } else if (Date.now() - started > timeoutMs) {
        reject(new Error(`timed out waiting for ${what}`));
      } else {
        setTimeout(tick, 50);
      }
    };
    tick();
  });
}

describe.skipIf(env === null)("machine-ssh against real sshd", () => {
  const e = env as TestEnv;

  test(
    "runs commands with exit codes, stderr and stdin",
    async () => {
      const m1 = connect(e, { alias: "m1" });
      await m1.connect();
      expect(m1.state).toBe("ready");
      const who = await m1.exec('printf \'%s %s\' "$(hostname)" "$(id -un)"');
      expect(who).toMatchObject({
        code: 0,
        signal: null,
        lost: false,
        stdout: expect.stringMatching(/ dev$/),
      });
      const failing = await m1.exec("echo oops >&2; exit 7");
      expect(failing).toMatchObject({ code: 7, stderr: "oops\n", stdout: "" });
      const echoed = await m1.exec("cat", { stdin: "satır bir\nğüşıöç\n" });
      expect(echoed.stdout).toBe("satır bir\nğüşıöç\n");
      expect(m1.sessionCount).toBe(0);
    },
    LONG,
  );

  test(
    "a timed out or oversized command is killed on the machine",
    async () => {
      const m1 = connect(e, { alias: "m1" });
      const marker = `apex-timeout-${randomBytes(4).toString("hex")}`;
      let started = false;
      await expect(
        m1.exec(`exec sleep 300 # ${marker}`, {
          timeoutMs: 500,
          onStart: () => {
            started = true;
          },
        }),
      ).rejects.toThrow("did not finish");
      expect(started).toBe(true);
      await expect(m1.exec("head -c 200000 /dev/zero", { maxOutputBytes: 1000 })).rejects.toThrow(
        "output passed",
      );
      await Bun.sleep(300);
      const left = await m1.exec(`pgrep -f "[a]${marker.slice(1)}" || true`);
      expect(left.stdout.trim()).toBe("");
      expect(m1.sessionCount).toBe(0);
    },
    LONG,
  );

  test(
    "an unpinned host key is reported with its fingerprint and never retried",
    async () => {
      const m1 = connect(e, { alias: "m1", pins: pinsFrom(e, () => []) });
      const error = (await m1.connect().catch((x: unknown) => x)) as SshError;
      expect(error.code).toBe("host_key_unknown");
      const known = (e.pins[`${e.hosts.m1}:22`] ?? []).map((pin) => pin.fingerprint);
      expect(known).toContain(error.presented?.fingerprint ?? "");
      expect(error.hop?.name).toBe(e.hosts.m1);
      expect(m1.state).toBe("failed");
    },
    LONG,
  );

  test(
    "a changed host key is refused",
    async () => {
      const wrong = e.pins[`${e.hosts.jump}:22`] ?? [];
      const m1 = connect(e, {
        alias: "m1",
        pins: pinsFrom(e, (hop) => (hop.name === e.hosts.m1 ? wrong : undefined)),
      });
      const error = (await m1.connect().catch((x: unknown) => x)) as SshError;
      expect(error.code).toBe("host_key_mismatch");
      expect(m1.state).toBe("failed");
    },
    LONG,
  );

  test(
    "a refused key is an auth failure",
    async () => {
      const root = connect(e, { alias: "as-root" });
      const error = (await root.connect().catch((x: unknown) => x)) as SshError;
      expect(error.code).toBe("auth_failed");
      expect(root.state).toBe("failed");
    },
    LONG,
  );

  test(
    "reaches an inner machine through ProxyJump and checks every hop's key",
    async () => {
      const viaJump = connect(e, { alias: "via-jump" });
      const result = await viaJump.exec("hostname");
      expect(result.code).toBe(0);
      const direct = connect(e, { alias: "m1" });
      expect(result.stdout).toBe((await direct.exec("hostname")).stdout);
      const wrong = e.pins[`${e.hosts.m1}:22`] ?? [];
      const badJump = connect(e, {
        alias: "via-jump",
        pins: pinsFrom(e, (hop) => (hop.name === e.hosts.jump ? wrong : undefined)),
      });
      const error = (await badJump.connect().catch((x: unknown) => x)) as SshError;
      expect(error.code).toBe("host_key_mismatch");
      expect(error.hop?.name).toBe(e.hosts.jump);
      const innerDirect = connect(e, { alias: "inner-direct", reconnect: false });
      const unreachable = (await innerDirect.connect().catch((x: unknown) => x)) as SshError;
      expect(["unreachable", "timeout"]).toContain(unreachable.code);
    },
    LONG,
  );

  test(
    "signs in to the jumps with the jump key and to the last machine with its own key",
    async () => {
      const split = connect(e, {
        alias: "via-two-jumps",
        identityFile: e.innerIdentityFile,
        jumpIdentityFile: e.identityFile,
        reconnect: false,
      });
      const direct = connect(e, { alias: "m1" });
      expect((await split.exec("hostname")).stdout).toBe((await direct.exec("hostname")).stdout);
      await split.close();
      const innerEverywhere = connect(e, {
        alias: "via-two-jumps",
        identityFile: e.innerIdentityFile,
        reconnect: false,
      });
      const refused = (await innerEverywhere.connect().catch((x: unknown) => x)) as SshError;
      expect(refused.code).toBe("auth_failed");
      expect(refused.hop?.name).toBe(e.hosts.m2);
    },
    LONG,
  );

  test(
    "reaches an inner machine through two jumps and leaves no session behind when the last hop fails",
    async () => {
      const twoJumps = connect(e, { alias: "via-two-jumps" });
      const direct = connect(e, { alias: "m1" });
      expect((await twoJumps.exec("hostname")).stdout).toBe((await direct.exec("hostname")).stdout);
      await twoJumps.close();

      const jump = connect(e, { alias: "jump" });
      const sessions = async (): Promise<number> =>
        Number((await jump.exec('pgrep -c -u dev -f "[s]shd" || true')).stdout.trim() || "0");
      const wrong = e.pins[`${e.hosts.jump}:22`] ?? [];
      const before = await sessions();
      const badLast = connect(e, {
        alias: "via-two-jumps",
        reconnect: false,
        pins: pinsFrom(e, (hop) => (hop.name === "m1-inner" ? wrong : undefined)),
      });
      const error = (await badLast.connect().catch((x: unknown) => x)) as SshError;
      expect(error.code).toBe("host_key_mismatch");
      expect(error.hop?.name).toBe("m1-inner");
      await Bun.sleep(500);
      expect(await sessions()).toBe(before);
    },
    LONG,
  );

  test(
    "reaches an inner machine through ProxyCommand",
    async () => {
      const viaCommand = connect(e, { alias: "via-cmd" });
      const result = await viaCommand.exec("echo ok");
      expect(result.stdout).toBe("ok\n");
    },
    LONG,
  );

  test(
    "streams keep every line in order and pass input through",
    async () => {
      const m1 = connect(e, { alias: "m1" });
      let text = "";
      const counter = await m1.stream("seq 1 20000", {
        onStdout: (chunk) => (text += Buffer.from(chunk).toString()),
      });
      const exit = await counter.done;
      expect(exit).toEqual({ code: 0, signal: null, lost: false });
      const lines = text.trimEnd().split("\n");
      expect(lines).toHaveLength(20000);
      expect(lines.every((line, i) => line === String(i + 1))).toBe(true);

      let echoed = "";
      const cat = await m1.stream("cat", { onStdout: (chunk) => (echoed += Buffer.from(chunk).toString()) });
      const big = "x".repeat(1024 * 1024);
      await cat.write(`${big}\n`);
      await cat.write("son satır\n");
      cat.end();
      expect((await cat.done).code).toBe(0);
      expect(echoed).toBe(`${big}\nson satır\n`);
      await expect(cat.write("late")).rejects.toThrow("gone");
    },
    LONG,
  );

  test(
    "killing a stream ends the remote process and frees the slot, also after its input was closed",
    async () => {
      const m1 = connect(e, { alias: "m1" });
      for (const closeInput of [false, true]) {
        const marker = `apex-kill-${randomBytes(4).toString("hex")}`;
        const sleeper = await m1.stream(`exec sleep 300 # ${marker}`, {});
        expect(m1.sessionCount).toBe(1);
        if (closeInput) {
          sleeper.end();
        }
        const started = Date.now();
        const exit = await sleeper.kill();
        expect(Date.now() - started).toBeLessThan(2500);
        expect(exit.lost).toBe(false);
        expect(m1.sessionCount).toBe(0);
        await Bun.sleep(300);
        expect((await m1.exec(`pgrep -f "[a]${marker.slice(1)}" || true`)).stdout.trim()).toBe("");
      }
    },
    LONG,
  );

  test(
    "many streams spread over links and adapt to a lower server limit",
    async () => {
      const m1 = connect(e, { alias: "m1" });
      const many = await Promise.all(Array.from({ length: 20 }, () => m1.stream("sleep 2; echo done", {})));
      expect(m1.linkCount).toBe(3);
      expect(m1.sessionCount).toBe(20);
      expect((await Promise.all(many.map((p) => p.done))).every((x) => x.code === 0)).toBe(true);
      expect(m1.sessionCount).toBe(0);

      const limited = connect(e, { alias: "limited" });
      let output = 0;
      const few = await Promise.all(
        Array.from({ length: 9 }, () =>
          limited.stream("sleep 1; echo done", { onStdout: () => (output += 1) }),
        ),
      );
      expect(limited.linkCount).toBeGreaterThanOrEqual(3);
      expect((await Promise.all(few.map((p) => p.done))).every((x) => x.code === 0)).toBe(true);
      expect(output).toBe(9);
    },
    LONG,
  );

  test(
    "a PTY shell reports and follows its size",
    async () => {
      const m1 = connect(e, { alias: "m1" });
      let screen = "";
      const shell = await m1.stream(
        null,
        { onStdout: (chunk) => (screen += Buffer.from(chunk).toString()) },
        {
          pty: { cols: 80, rows: 24 },
        },
      );
      await shell.write("stty size\n");
      await waitFor(() => screen.includes("24 80"), 5000, "initial size");
      shell.resize(100, 40);
      await shell.write("stty size\n");
      await waitFor(() => screen.includes("40 100"), 5000, "resized size");
      await shell.write("exit 3\n");
      expect((await shell.done).code).toBe(3);
      expect(() => shell.resize(1, 1)).not.toThrow();
    },
    LONG,
  );

  test(
    "forwards to a loopback port on the machine",
    async () => {
      const m1 = connect(e, { alias: "m1" });
      const socket = await m1.forward(22);
      const banner = await new Promise<string>((resolve, reject) => {
        socket.once("data", (chunk: Buffer) => resolve(chunk.toString()));
        socket.once("error", reject);
      });
      socket.destroy();
      expect(banner.startsWith("SSH-2.0-OpenSSH")).toBe(true);
      expect(m1.sessionCount).toBe(0);
    },
    LONG,
  );

  test(
    "sftp reads, writes atomically, lists and transfers files",
    async () => {
      const m1 = connect(e, { alias: "m1" });
      const sftp = await m1.sftp();
      expect(m1.sessionCount).toBe(1);
      const dir = `/home/dev/apex-sftp-${randomBytes(4).toString("hex")}`;
      await m1.exec(`mkdir -p ${dir}`);
      await sftp.writeFile(`${dir}/a.txt`, "merhaba dünya");
      await sftp.writeFile(`${dir}/a.txt`, "ikinci yazım");
      expect(Buffer.from(await sftp.readFile(`${dir}/a.txt`)).toString()).toBe("ikinci yazım");
      expect((await sftp.stat(`${dir}/a.txt`))?.mode ?? 0).toBe(0o100600);
      expect(await sftp.stat(`${dir}/missing`)).toBeNull();
      expect((await sftp.list(dir)).map((entry) => entry.name)).toEqual(["a.txt"]);
      await expect(sftp.readFile(`${dir}/a.txt`, 3)).rejects.toThrow("byte limit");

      const local = await mkdtemp(join(tmpdir(), "apex-sftp-"));
      try {
        const payload = randomBytes(5 * 1024 * 1024);
        await writeFile(join(local, "up.bin"), payload);
        await sftp.upload(join(local, "up.bin"), `${dir}/big.bin`);
        await sftp.download(`${dir}/big.bin`, join(local, "down.bin"));
        const back = await readFile(join(local, "down.bin"));
        const hash = (data: Uint8Array) => createHash("sha256").update(data).digest("hex");
        expect(hash(back)).toBe(hash(payload));
      } finally {
        await rm(local, { recursive: true, force: true });
      }
      expect(await sftp.remove(`${dir}/a.txt`)).toBe(true);
      expect(await sftp.remove(`${dir}/a.txt`)).toBe(false);
      await sftp.close();
      expect(m1.sessionCount).toBe(0);
      await m1.exec(`rm -rf ${dir}`);
    },
    LONG,
  );

  test(
    "a dead network is detected, running streams are marked lost and the link comes back",
    async () => {
      const m1 = connect(e, { alias: "m1" });
      await m1.connect();
      const events: string[] = [];
      m1.onDown((error) => events.push(`down:${error.code}`));
      m1.onUp(() => events.push("up"));
      const sleeper = await m1.stream("sleep 300", {});
      const started = Date.now();
      await blackhole(e.hosts.m1, true);
      try {
        const exit = await sleeper.done;
        expect(exit.lost).toBe(true);
        await waitFor(() => events.includes("down:closed"), 10_000, "down event");
        expect(Date.now() - started).toBeLessThan(10_000);
        expect(m1.state).toBe("down");
      } finally {
        await blackhole(e.hosts.m1, false);
      }
      await waitFor(() => m1.state === "ready", 15_000, "reconnect");
      expect(events).toEqual(["down:closed", "up"]);
      expect((await m1.exec("echo back")).stdout).toBe("back\n");
    },
    LONG,
  );
});
