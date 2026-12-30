import { readFile } from "node:fs/promises";
import { type HopRef, SshError, type SshErrorDetails, type Transport } from "@apex-hub/machine-ssh";
import { stubTransport } from "@apex-hub/machine-ssh/testing";
import { MemoryVault, scriptedSetupToken, type VaultPort } from "@apex-hub/server-accounts/testing";
import { type ConnectTarget, type Fleet, routeOf } from "@apex-hub/server-fleet";
import type { RunHostPort } from "@apex-hub/server-runs";
import type { MemoryHost } from "@apex-hub/server-runs/testing";

export const FAIL_ADDRESSES = {
  "nohost.fail": "no machine has this name",
  "refused.fail": "nothing answers on the port",
  "silent.fail": "no answer, 3 seconds long",
  "noway.fail": "no way to this address",
  "closed.fail": "closes the connection at once",
  "oldssh.fail": "its SSH server speaks only old algorithms",
  "nokey.fail": "does not take the hub's key",
  "newkey.fail": "shows a host key the hub has not seen",
  "changed.fail": "shows another host key after the first one was trusted",
  "noclaude.fail": "Claude is not installed",
  "oldclaude.fail": "Claude 1.0.30 is installed",
  "noweb.fail": "cannot reach claude.ai, so accounts there cannot be measured",
  "stuck.fail": "a Claude there does not end when it is stopped",
  "blocked.fail": "as a jump server: does not pass connections on",
  "blind.fail": "as a jump server: does not know the machine's name",
  "narrow.fail": "as a jump server: the machine behind it refuses the port",
} as const;

export const FAIL_FOLDER = "gone-fail";
export const DEAD_TOKEN = "DEAD";
export const LOST_TOKEN = "GONE";

const SILENT_MS = 3000;
const LOST_MS = 300;
const REBOOT_MS = 5000;
const FIRST_KEY = {
  type: "ssh-ed25519",
  fingerprint: "SHA256:DevHubFirstHostKey0000000000000000000000000",
  key: "AAAAC3NzaC1lZDI1NTE5AAAAIDevHubFirstHostKey00000000000000000000",
};
const NEXT_KEY = {
  type: "ssh-ed25519",
  fingerprint: "SHA256:DevHubOtherHostKey0000000000000000000000000",
  key: "AAAAC3NzaC1lZDI1NTE5AAAAIDevHubOtherHostKey00000000000000000000",
};

type Pins = ConnectTarget["pins"];

const caused = (code: string, message: string): Error => Object.assign(new Error(message), { code });

const unreachable = (host: string, cause: Error, details: SshErrorDetails): SshError =>
  new SshError("unreachable", `cannot reach ${host}: ${cause.message}`, { ...details, cause });

async function meet(address: string, hop: HopRef, user: string, pins: Pins): Promise<void> {
  const about = { hop, user };
  const at = `${address}:${hop.port}`;
  switch (address) {
    case "nohost.fail":
      throw unreachable(address, caused("ENOTFOUND", `getaddrinfo ENOTFOUND ${address}`), about);
    case "refused.fail":
      throw unreachable(address, caused("ECONNREFUSED", `connect ECONNREFUSED ${at}`), about);
    case "noway.fail":
      throw unreachable(address, caused("EHOSTUNREACH", `connect EHOSTUNREACH ${at}`), about);
    case "silent.fail":
      await Bun.sleep(SILENT_MS);
      throw new SshError(
        "timeout",
        `${address} did not answer in time: Timed out while waiting for handshake`,
        about,
      );
    case "closed.fail":
      throw new SshError("unreachable", `connection to ${address} closed before it was ready`, about);
    case "oldssh.fail":
      throw new SshError(
        "unsupported",
        `${address} needs the OpenSSH client: its key exchange is old`,
        about,
      );
    case "nokey.fail":
      throw new SshError(
        "auth_failed",
        `${address} refused the hub's key: All configured authentication methods failed`,
        about,
      );
    default:
      meetKey(address, hop, user, pins);
  }
}

function meetKey(address: string, hop: HopRef, user: string, pins: Pins): void {
  if (address !== "newkey.fail" && address !== "changed.fail") {
    return;
  }
  const known = pins(hop).map((pin) => pin.fingerprint);
  const presented = address === "changed.fail" && known.length > 0 ? NEXT_KEY : FIRST_KEY;
  if (known.includes(presented.fingerprint)) {
    return;
  }
  throw known.length === 0
    ? new SshError("host_key_unknown", `the host key of ${address} is not pinned yet`, {
        hop,
        user,
        presented,
      })
    : new SshError("host_key_mismatch", `the host key of ${address} changed`, { hop, user, presented });
}

function passOn(jump: string, hop: HopRef, host: string, port: number): void {
  const beyond = { hop, beyond: { host, port } };
  const refuse = (cause: Error): never => {
    throw new SshError("unreachable", `the jump host cannot reach ${host}:${port}: ${cause.message}`, {
      ...beyond,
      cause,
    });
  };
  if (jump === "blocked.fail") {
    refuse(Object.assign(new Error("(SSH) Channel open failure: open failed"), { reason: 1 }));
  } else if (jump === "blind.fail") {
    refuse(new Error("(SSH) Channel open failure: Temporary failure in name resolution"));
  } else if (jump === "narrow.fail") {
    refuse(new Error("(SSH) Channel open failure: Connection refused"));
  }
}

function spotOf(hop: string): { readonly user: string; readonly host: string; readonly port: number } {
  const [login = "", rest = ""] = hop.includes("@") ? hop.split("@") : ["dev", hop];
  const [host = "", port = "22"] = rest.split(":");
  return { user: login, host, port: Number(port) };
}

export class Outages {
  private readonly until = new Map<string, number>();
  private readonly waiting = new Map<string, Set<() => void>>();

  begin(machineId: string, ms: number): void {
    this.until.set(machineId, Date.now() + ms);
    for (const drop of this.waiting.get(machineId) ?? []) {
      drop();
    }
  }

  has(machineId: string): boolean {
    return (this.until.get(machineId) ?? 0) > Date.now();
  }

  watch(machineId: string, drop: () => void): () => void {
    const list = this.waiting.get(machineId) ?? new Set();
    this.waiting.set(machineId, list.add(drop));
    return () => list.delete(drop);
  }
}

export interface Troubles {
  readonly fleet: Fleet;
  readonly outages: Outages;
}

export async function reach(
  { fleet, outages }: Troubles,
  target: Pick<ConnectTarget, "machineId" | "alias" | "user" | "pins"> & { readonly configPath?: string },
): Promise<void> {
  const machine = fleet.machine(target.machineId);
  const config = target.configPath === undefined ? "" : await readFile(target.configPath, "utf8");
  const block = config.split(/^(?=Host )/m).find((entry) => entry.startsWith(`Host ${target.alias}\n`));
  const route = block === undefined ? machine : routeOf(block);
  const address = /^ {2}HostName (.+)$/m.exec(block ?? "")?.[1] ?? machine?.hostName ?? "";
  const port = route?.port ?? 22;
  const own: HopRef = { alias: target.alias, name: address, port };
  if (outages.has(target.machineId)) {
    throw unreachable(address, caused("ECONNREFUSED", `connect ECONNREFUSED ${address}:${port}`), {
      hop: own,
      user: target.user,
    });
  }
  const jumps = (machine?.kind === "container" ? [] : (route?.proxyJump ?? [])).map(spotOf);
  for (const [index, jump] of jumps.entries()) {
    const hop: HopRef = { alias: `jump-${jump.host}`, name: jump.host, port: jump.port };
    await meet(jump.host, hop, jump.user, target.pins);
    const next = jumps[index + 1];
    passOn(jump.host, hop, next?.host ?? address, next?.port ?? port);
  }
  await meet(address, own, target.user, target.pins);
}

const result = (code: number, stdout: string, stderr = "") => ({
  code,
  signal: null,
  lost: false,
  stdout,
  stderr,
});

export function troubledTransport(troubles: Troubles, target: ConnectTarget, inner: Transport): Transport {
  const address = troubles.fleet.machine(target.machineId)?.hostName ?? "";
  const ready = (): Promise<void> => reach(troubles, target);
  return {
    ...inner,
    get state() {
      return troubles.outages.has(target.machineId) ? "down" : inner.state;
    },
    connect: async () => {
      await ready();
      await inner.connect();
    },
    exec: async (command, options) => {
      await ready();
      if (command.includes("--version")) {
        if (address === "noclaude.fail") {
          return result(127, "", "claude: not found\n");
        }
        if (address === "oldclaude.fail") {
          return result(0, "1.0.30 (Claude Code)\n");
        }
      }
      return inner.exec(command, options);
    },
    stream: async (command, handlers, options) => {
      await ready();
      return inner.stream(command, handlers, options);
    },
  };
}

function askedOf(line: string): { readonly task: "unplug" | "reboot"; readonly seconds: number } | null {
  const match = /"text":"(unplug|reboot)(?: (\d{1,3}))?"/.exec(line);
  return match === null
    ? null
    : { task: match[1] === "reboot" ? "reboot" : "unplug", seconds: Number(match[2] ?? 20) };
}

export function troubledHost(troubles: Troubles, grantId: string, host: MemoryHost): RunHostPort {
  const { fleet, outages } = troubles;
  const machineId = fleet.grant(grantId)?.machineId ?? "";
  const ready = (): Promise<void> =>
    reach(troubles, {
      machineId,
      alias: fleet.machine(machineId)?.sshAlias ?? "",
      user: fleet.grant(grantId)?.osUser ?? "dev",
      pins: () => [FIRST_KEY, NEXT_KEY],
    });
  return {
    reach: async () => {
      await ready();
      await host.reach();
    },
    start: async (spec) => {
      await ready();
      const started = await host.start(spec);
      const run = host.runs.get(spec.runId);
      if (fleet.machine(machineId)?.hostName === "stuck.fail") {
        host.stuck.add(spec.runId);
      }
      if (run !== undefined && spec.cwd.endsWith(FAIL_FOLDER)) {
        run.exitCode = 91;
        run.reason = "cwd";
      }
      return started;
    },
    inspect: async (runId) => {
      await ready();
      const info = await host.inspect(runId);
      return host.lost.has(runId) ? { ...info, state: "lost", exitCode: null, reason: null } : info;
    },
    attach: async (runId, offsets, onLines) => {
      await ready();
      const attachment = await host.attach(runId, offsets, onLines);
      const cut = Promise.withResolvers<void>();
      const leave = outages.watch(machineId, cut.resolve);
      const done = Promise.race([
        attachment.done,
        cut.promise.then(() => {
          setTimeout(() => void attachment.detach(), 0);
          return { kind: "lost" as const, offsets: attachment.offsets() };
        }),
      ]);
      void done.then(leave);
      return { ...attachment, done };
    },
    writer: async (runId) => {
      await ready();
      const writer = await host.writer(runId);
      return {
        ...writer,
        send: async (line) => {
          await ready();
          const asked = askedOf(line);
          if (asked === null) {
            return writer.send(line);
          }
          const { task, seconds } = asked;
          setTimeout(() => {
            outages.begin(machineId, task === "reboot" ? REBOOT_MS : seconds * 1000);
            if (task === "reboot") {
              setTimeout(() => host.lose(runId), LOST_MS);
            }
          }, LOST_MS);
          return writer.send(
            line.replace(/"text":"(?:unplug|reboot)[^"]*"/, `"text":"wait ${(seconds + 5) * 8}"`),
          );
        },
      };
    },
    stop: async (runId, reason) => {
      await ready();
      return host.stop(runId, reason);
    },
    forget: async (runId) => {
      await ready();
      return host.forget(runId);
    },
    clear: async (inUse) => {
      await ready();
      return host.clear(inUse);
    },
  };
}

export class DevVault extends MemoryVault {
  override reading(token: string): ReturnType<MemoryVault["reading"]> {
    return token.includes(DEAD_TOKEN)
      ? { code: 1, stdout: "", stderr: "OAuth token has been revoked\n" }
      : super.reading(token);
  }

  override tokenAt(path: string): string | null {
    const token = super.tokenAt(path);
    return token?.includes(LOST_TOKEN) === true ? null : token;
  }
}

export function troubledVault(troubles: Troubles, grantId: string, port: VaultPort): VaultPort {
  const grant = troubles.fleet.grant(grantId);
  const ready = async (): Promise<void> => {
    if (grant !== null) {
      await reach(troubles, {
        machineId: grant.machineId,
        alias: troubles.fleet.machine(grant.machineId)?.sshAlias ?? "",
        user: grant.osUser,
        pins: () => [FIRST_KEY, NEXT_KEY],
      });
    }
  };
  return {
    ...port,
    write: async (slotId, token) => {
      await ready();
      return port.write(slotId, token);
    },
    read: async (slotId) => {
      await ready();
      return port.read(slotId);
    },
    remove: async (slotId) => {
      await ready();
      return port.remove(slotId);
    },
    identify: async (slotId, command) => {
      await ready();
      return port.identify(slotId, command);
    },
    usage: async (slotId, command) => {
      await ready();
      const machine = grant === null ? null : troubles.fleet.machine(grant.machineId);
      return machine?.hostName === "noweb.fail"
        ? { ok: false, error: "API Error: Can't reach the API server — check your internet (EAI_AGAIN)" }
        : port.usage(slotId, command);
    },
  };
}

export function refusalOf(token: string | null): string | undefined {
  return token?.includes(DEAD_TOKEN) === true
    ? "OAuth token has been revoked · Please run /login"
    : undefined;
}

export function troubledSetupToken(troubles: Troubles, grantId: string, token: string): Transport {
  const grant = troubles.fleet.grant(grantId);
  const machine = grant === null ? null : troubles.fleet.machine(grant.machineId);
  const inner = scriptedSetupToken(token).transport;
  return stubTransport({
    stream: async (command, handlers, options) => {
      if (grant !== null && machine !== null) {
        await reach(troubles, {
          machineId: machine.id,
          alias: machine.sshAlias,
          user: grant.osUser,
          pins: () => [FIRST_KEY, NEXT_KEY],
        });
      }
      const process = await inner.stream(command, handlers, options);
      if (machine?.hostName !== "noclaude.fail") {
        return process;
      }
      await process.kill();
      return { ...process, done: Promise.resolve({ code: 127, signal: null, lost: false }) };
    },
  });
}
