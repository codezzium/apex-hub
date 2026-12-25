import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Server, type ServerChannel, type ServerConfig, utils } from "ssh2";
import type { CommandRunner } from "./config";
import { MachineConnection } from "./connection";
import { SshError } from "./errors";
import { fingerprint } from "./hostkey";
import { ensureIdentity, type HubIdentity } from "./identity";
import { Pacer } from "./process";

let dir = "";
let identity: HubIdentity;
let hostKey: Buffer;
const servers: Server[] = [];
const connections: MachineConnection[] = [];

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "apex-loop-"));
  identity = await ensureIdentity(join(dir, "ssh"));
  hostKey = await readFile(identity.privateKeyPath);
});

afterAll(async () => {
  await Promise.all(connections.map((connection) => connection.close()));
  for (const server of servers) {
    server.close();
  }
  await rm(dir, { recursive: true, force: true });
});

function listen(run: (command: string, channel: ServerChannel) => void, forwards: "ignored" | "refused") {
  return new Promise<number>((resolve) => {
    const server = new Server({ hostKeys: [hostKey] }, (client) => {
      client.on("error", () => undefined);
      client.on("authentication", (request) => request.accept());
      client.on("tcpip", (_accept, reject) => {
        if (forwards === "refused") {
          reject();
        }
      });
      client.on("session", (accept) => {
        accept().on("exec", (acceptRun, _reject, info) => run(info.command, acceptRun()));
      });
    });
    servers.push(server);
    server.listen(0, "127.0.0.1", () => {
      const address: unknown = server.address();
      resolve(
        typeof address === "object" && address !== null && "port" in address ? Number(address.port) : 0,
      );
    });
  });
}

function connect(
  ports: Readonly<Record<string, number>>,
  jump: string | null,
  readyTimeoutMs = 5000,
  known = true,
) {
  const pin = {
    type: "ssh-ed25519",
    fingerprint: fingerprint(Buffer.from(identity.publicKey.split(" ")[1] ?? "", "base64")),
  };
  const run: CommandRunner = async (_command, args) => {
    const alias = args.at(-1) ?? "";
    const lines = [
      "user dev",
      "hostname 127.0.0.1",
      `port ${ports[alias] ?? 1}`,
      `identityfile ${identity.privateKeyPath}`,
      ...(alias === "machine" && jump !== null ? [`proxyjump ${jump}`] : []),
    ];
    return { code: 0, stdout: args.includes("none") ? "" : `${lines.join("\n")}\n`, stderr: "" };
  };
  const connection = new MachineConnection({
    alias: "machine",
    configPath: "/c",
    pins: () => (known ? [pin] : []),
    identityFile: identity.privateKeyPath,
    run,
    reconnect: false,
    readyTimeoutMs,
  });
  connections.push(connection);
  return connection;
}

describe("a remote process over a loopback server", () => {
  test("an error while handling output ends that channel only and counts as lost", async () => {
    const port = await listen((command, channel) => {
      channel.write(`${command}\n`);
      if (command === "fine") {
        channel.exit(0);
        channel.end();
      }
    }, "refused");
    const connection = connect({ machine: port }, null);
    const seen: string[] = [];
    const broken = await connection.stream("bad", {
      onStdout: () => {
        throw new Error("cannot read this");
      },
    });
    expect(await broken.done).toMatchObject({ lost: true });
    const fine = await connection.stream("fine", { onStdout: (chunk) => seen.push(String(chunk)) });
    expect(await fine.done).toEqual({ code: 0, signal: null, lost: false });
    expect(seen.join("")).toBe("fine\n");
    expect(connection.state).toBe("ready");
  });

  test("a server that shows a key it does not hold is not taken for the owner of that key", async () => {
    const sign = await ensureIdentity(join(dir, "other"));
    const own = utils.parseKey(await readFile(sign.privateKeyPath));
    const shown = utils.parseKey(hostKey);
    if (own instanceof Error || shown instanceof Error) {
      throw new Error("no keys");
    }
    const seen: string[] = [];
    const ask = async (borrowed: boolean): Promise<unknown> => {
      const key = Object.create(shown, {
        sign: { value: (...args: Parameters<typeof own.sign>) => (borrowed ? own : shown).sign(...args) },
      });
      const config: ServerConfig = { hostKeys: [] };
      Reflect.set(config, "hostKeys", [{ key }]);
      const server = new Server(config, (client) => {
        client.on("error", () => undefined);
        client.on("authentication", (request) => {
          seen.push(request.username);
          request.accept();
        });
      });
      servers.push(server);
      const port = await new Promise<number>((resolve) => {
        server.listen(0, "127.0.0.1", () => {
          const address = server.address();
          resolve(typeof address === "object" && address !== null ? address.port : 0);
        });
      });
      return connect({ machine: port }, null, 3000, false)
        .connect()
        .catch((error: unknown) => error);
    };
    expect(await ask(false)).toMatchObject({
      code: "host_key_unknown",
      presented: { fingerprint: fingerprint(shown.getPublicSSH()) },
    });
    const liar = await ask(true);
    expect(liar).toMatchObject({ code: "unreachable" });
    expect(liar instanceof SshError ? (liar.presented ?? null) : "another error").toBeNull();
    expect(seen).toEqual([]);
  });

  test("output waits while the hub says so, and all of it comes afterwards", async () => {
    const size = 3_000_000;
    const port = await listen((_command, channel) => {
      channel.write(Buffer.alloc(size, 65));
      channel.exit(0);
      channel.end();
    }, "refused");
    const connection = connect({ machine: port }, null);
    let received = 0;
    let free: () => void = () => undefined;
    let waits = 0;
    const process = await connection.stream("flood", {
      onStdout: (chunk) => {
        received += chunk.byteLength;
      },
      hold: () => {
        waits += 1;
        return waits > 1
          ? null
          : new Promise<void>((resolve) => {
              free = resolve;
            });
      },
    });
    await Bun.sleep(700);
    expect(received).toBeGreaterThan(0);
    expect(received).toBeLessThan(size / 2);
    free();
    expect(await process.done).toEqual({ code: 0, signal: null, lost: false });
    expect(received).toBe(size);
  }, 20_000);

  test("nothing is handed over any more once a waiting channel was ended", async () => {
    const port = await listen((_command, channel) => {
      channel.write(Buffer.alloc(3_000_000, 65));
    }, "refused");
    const connection = connect({ machine: port }, null);
    let received = 0;
    let free: () => void = () => undefined;
    const process = await connection.stream("flood", {
      onStdout: (chunk) => {
        received += chunk.byteLength;
      },
      hold: () =>
        new Promise<void>((resolve) => {
          free = resolve;
        }),
    });
    await Bun.sleep(300);
    expect(await process.kill()).toMatchObject({ lost: true });
    const before = received;
    free();
    await Bun.sleep(300);
    expect(received).toBe(before);
  }, 20_000);

  test("slow handling rests between chunks, and nothing is lost when the channel closes meanwhile", async () => {
    const size = 600_000;
    const port = await listen((_command, channel) => {
      channel.write(Buffer.alloc(size, 65));
      channel.exit(0);
      channel.end();
    }, "refused");
    const connection = connect({ machine: port }, null);
    let received = 0;
    let chunks = 0;
    let ticks = 0;
    const timer = setInterval(() => {
      ticks += 1;
    }, 5);
    const process = await connection.stream("flood", {
      onStdout: (chunk) => {
        received += chunk.byteLength;
        chunks += 1;
        const until = performance.now() + 40;
        while (performance.now() < until) {}
      },
    });
    expect(await process.done).toEqual({ code: 0, signal: null, lost: false });
    clearInterval(timer);
    expect(received).toBe(size);
    expect(chunks * 40).toBeGreaterThan(400);
    expect(ticks).toBeGreaterThanOrEqual(chunks - 1);
  }, 20_000);

  test("a jump host that never answers the forward request is given up on", async () => {
    const jump = await listen(() => undefined, "ignored");
    const connection = connect({ jumphost: jump, machine: 22 }, "jumphost", 300);
    const started = performance.now();
    const failure: unknown = await connection.connect().catch((error: unknown) => error);
    expect(failure).toMatchObject({ code: "timeout" });
    expect(performance.now() - started).toBeLessThan(4000);
  });
});

describe("Pacer", () => {
  test("a burst is free, a machine that keeps the hub busy gets half its time, and light work never waits", () => {
    let now = 1000;
    const pacer = new Pacer(() => now);
    expect(pacer.charge(60)).toBe(0);
    expect(pacer.charge(60)).toBe(40);
    expect(pacer.charge(0.5)).toBe(0);
    now += 41;
    expect(pacer.charge(5)).toBe(10);
    now += 1000;
    expect(pacer.charge(90)).toBe(0);
    expect(pacer.charge(60_000)).toBe(1000);
  });
});
