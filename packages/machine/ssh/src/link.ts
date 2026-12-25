import { type ChildProcess, spawn } from "node:child_process";
import type { EventEmitter } from "node:events";
import { Duplex } from "node:stream";
import { Client, type ClientChannel, type ConnectConfig, utils } from "ssh2";
import { planAlgorithms, preferHostKeys } from "./algorithms";
import { expandProxyCommand, type JumpSpec, type SshGValues, splitJumps, type Target } from "./config";
import { errorText, type HopRef, SshError } from "./errors";
import { hostKeyAlgorithmsFor, type PinLookup, type VerifyOutcome, verifyHostKey } from "./hostkey";

export interface LinkInput {
  readonly target: Target;
  readonly pins: PinLookup;
  readonly resolveHop: (spec: JumpSpec) => Promise<Target>;
  readonly readKey: (target: Target) => Promise<Buffer>;
  readonly defaults: SshGValues;
  readonly readyTimeoutMs: number;
  readonly keepaliveIntervalMs: number;
  readonly keepaliveCountMax: number;
}

export interface Link {
  readonly client: Client;
  readonly hops: readonly HopRef[];
  readonly closed: Promise<void>;
  close(): Promise<void>;
}

export function hopRef(target: Target): HopRef {
  return { alias: target.alias, name: target.hostKeyAlias ?? target.host, port: target.port };
}

function describe(hop: HopRef): string {
  return hop.port === 22 ? hop.name : `${hop.name}:${hop.port}`;
}

function levelOf(error: unknown): string | undefined {
  if (typeof error === "object" && error !== null && "level" in error && typeof error.level === "string") {
    return error.level;
  }
  return undefined;
}

export function classifyConnectError(
  error: unknown,
  outcome: VerifyOutcome,
  hop: HopRef,
  user?: string,
): SshError {
  const about = user === undefined ? { hop, cause: error } : { hop, user, cause: error };
  if (error instanceof SshError) {
    return error;
  }
  if (outcome.kind === "unknown") {
    return new SshError(
      "host_key_unknown",
      `the host key of ${describe(hop)} is not pinned yet (${outcome.presented.type} ${outcome.presented.fingerprint})`,
      { ...about, presented: outcome.presented },
    );
  }
  if (outcome.kind === "mismatch") {
    return new SshError(
      "host_key_mismatch",
      `the host key of ${describe(hop)} changed: it presented ${outcome.presented.type} ${outcome.presented.fingerprint}, which is not pinned`,
      { ...about, presented: outcome.presented },
    );
  }
  const level = levelOf(error);
  const text = errorText(error);
  if (level === "client-authentication") {
    return new SshError("auth_failed", `${describe(hop)} refused the hub's key: ${text}`, about);
  }
  if (level === "client-timeout" || /timed out/i.test(text)) {
    return new SshError("timeout", `${describe(hop)} did not answer in time: ${text}`, about);
  }
  return new SshError("unreachable", `cannot reach ${describe(hop)}: ${text}`, about);
}

export function checkPrivateKey(privateKey: Buffer, hop: HopRef): void {
  const parsed = utils.parseKey(privateKey);
  if (parsed instanceof Error) {
    throw new SshError("config", `the key for ${describe(hop)} cannot be used: ${parsed.message}`, { hop });
  }
}

function connectClient(
  target: Target,
  sock: Duplex | undefined,
  privateKey: Buffer,
  input: LinkInput,
): Promise<Client> {
  const hop = hopRef(target);
  try {
    checkPrivateKey(privateKey, hop);
  } catch (error) {
    return Promise.reject(error);
  }
  const pins = input.pins(hop);
  const plan = planAlgorithms(target, input.defaults);
  if (plan.needsOpenSsh) {
    return Promise.reject(
      new SshError("unsupported", `${describe(hop)} needs the OpenSSH client: ${plan.notes.join("; ")}`, {
        hop,
      }),
    );
  }
  const algorithms = preferHostKeys(plan.algorithms, hostKeyAlgorithmsFor(pins));
  let outcome: VerifyOutcome = { kind: "none" };
  return new Promise((resolve, reject) => {
    const client = new Client();
    let settled = false;
    const fail = (error: SshError): void => {
      if (settled) {
        return;
      }
      settled = true;
      client.destroy();
      reject(error);
    };
    client.on("ready", () => {
      if (settled) {
        client.end();
        return;
      }
      if (outcome.kind !== "matched") {
        fail(classifyConnectError(new Error("host key rejected"), outcome, hop, target.user));
        return;
      }
      settled = true;
      resolve(client);
    });
    client.on("handshake", () => {
      if (outcome.kind !== "matched") {
        fail(classifyConnectError(new Error("host key rejected"), outcome, hop, target.user));
        client.destroy();
      }
    });
    client.on("error", (error) => fail(classifyConnectError(error, { kind: "none" }, hop, target.user)));
    client.on("close", () =>
      fail(
        new SshError("unreachable", `connection to ${describe(hop)} closed before it was ready`, {
          hop,
          user: target.user,
        }),
      ),
    );
    const config: ConnectConfig = {
      host: target.host,
      port: target.port,
      username: target.user,
      privateKey,
      readyTimeout: input.readyTimeoutMs,
      keepaliveInterval: input.keepaliveIntervalMs,
      keepaliveCountMax: input.keepaliveCountMax,
      algorithms,
      hostVerifier: (key: Buffer): boolean => {
        outcome = verifyHostKey(key, pins);
        return true;
      },
    };
    if (sock !== undefined) {
      config.sock = sock;
    }
    try {
      client.connect(config);
    } catch (error) {
      fail(classifyConnectError(error, outcome, hop, target.user));
    }
  });
}

function forwardOut(
  client: Client,
  host: string,
  port: number,
  hop: HopRef,
  timeoutMs: number,
): Promise<ClientChannel> {
  return new Promise((resolve, reject) => {
    let late = false;
    const timer = setTimeout(() => {
      late = true;
      reject(
        new SshError("timeout", `the jump host did not reach ${host}:${port} in ${timeoutMs} ms`, {
          hop,
          beyond: { host, port },
        }),
      );
    }, timeoutMs);
    client.forwardOut("127.0.0.1", 0, host, port, (error, stream) => {
      clearTimeout(timer);
      if (late) {
        stream?.destroy();
        return;
      }
      if (error) {
        reject(
          new SshError("unreachable", `the jump host cannot reach ${host}:${port}: ${error.message}`, {
            hop,
            beyond: { host, port },
            cause: error,
          }),
        );
      } else {
        resolve(stream);
      }
    });
  });
}

interface ProxyProcess {
  readonly sock: Duplex;
  kill(): void;
}

function spawnProxy(command: string, hop: HopRef): ProxyProcess {
  let child: ChildProcess;
  try {
    child = spawn("sh", ["-c", `exec ${command}`], { stdio: ["pipe", "pipe", "ignore"] });
  } catch (error) {
    throw new SshError("config", `cannot start ProxyCommand: ${errorText(error)}`, { hop, cause: error });
  }
  const stdin = child.stdin;
  const stdout = child.stdout;
  if (stdin === null || stdout === null) {
    child.kill("SIGKILL");
    throw new SshError("config", "ProxyCommand has no pipes", { hop });
  }
  const sock = new Duplex({
    read() {},
    write(chunk: Buffer, _encoding, callback) {
      stdin.write(chunk, (error) => callback(error ?? null));
    },
    final(callback) {
      stdin.end();
      callback();
    },
    destroy(error, callback) {
      child.kill("SIGTERM");
      callback(error);
    },
  });
  stdout.on("data", (chunk: Buffer) => sock.push(chunk));
  stdout.on("end", () => sock.push(null));
  child.on("error", (error) => sock.destroy(error));
  child.on("exit", () => sock.push(null));
  return {
    sock,
    kill: () => {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill("SIGTERM");
      }
    },
  };
}

export function whenGone(...emitters: readonly (EventEmitter | undefined)[]): Promise<void> {
  return new Promise((resolve) => {
    const done = (): void => resolve();
    for (const emitter of emitters) {
      emitter?.once("close", done);
      emitter?.once("end", done);
    }
  });
}

export function endClient(client: Client, timeoutMs = 3000): Promise<void> {
  return new Promise((resolve) => {
    let done = false;
    const finish = (): void => {
      if (!done) {
        done = true;
        clearTimeout(timer);
        resolve();
      }
    };
    const timer = setTimeout(() => {
      client.destroy();
      finish();
    }, timeoutMs);
    client.once("close", finish);
    try {
      client.end();
    } catch {
      client.destroy();
      finish();
    }
  });
}

export async function openLink(input: LinkInput): Promise<Link> {
  const target = input.target;
  const cleanups: (() => Promise<void> | void)[] = [];
  const gone: Promise<void>[] = [];
  const hops: HopRef[] = [];
  const cleanup = async (): Promise<void> => {
    for (const fn of cleanups.splice(0).reverse()) {
      await fn();
    }
  };
  try {
    let sock: Duplex | undefined;
    if (target.proxyJump !== null) {
      let previous: Client | null = null;
      let previousHop: HopRef | null = null;
      for (const spec of splitJumps(target.proxyJump)) {
        const hopTarget = await input.resolveHop(spec);
        let client: Client;
        if (previous === null || previousHop === null) {
          const first = await openLink({ ...input, target: hopTarget });
          hops.push(...first.hops);
          cleanups.push(() => first.close());
          gone.push(first.closed);
          client = first.client;
        } else {
          const stream = await forwardOut(
            previous,
            hopTarget.host,
            hopTarget.port,
            previousHop,
            input.readyTimeoutMs,
          );
          const key = await input.readKey(hopTarget);
          client = await connectClient(hopTarget, stream, key, input);
          gone.push(whenGone(client, stream));
          const opened = client;
          hops.push(hopRef(hopTarget));
          cleanups.push(() => endClient(opened));
        }
        previous = client;
        previousHop = hopRef(hopTarget);
      }
      if (previous === null || previousHop === null) {
        throw new SshError("config", `empty ProxyJump for "${target.alias}"`);
      }
      sock = await forwardOut(previous, target.host, target.port, previousHop, input.readyTimeoutMs);
    } else if (target.proxyCommand !== null) {
      const proxy = spawnProxy(expandProxyCommand(target.proxyCommand, target), hopRef(target));
      cleanups.push(() => proxy.kill());
      sock = proxy.sock;
    }
    const key = await input.readKey(target);
    const client = await connectClient(target, sock, key, input);
    hops.push(hopRef(target));
    const closed = Promise.race([...gone, whenGone(client, sock)]);
    void closed.then(cleanup);
    return {
      client,
      hops,
      closed,
      close: async () => {
        await endClient(client);
        await cleanup();
      },
    };
  } catch (error) {
    await cleanup();
    throw error;
  }
}
