import { isIP } from "node:net";
import { SshError } from "./errors";

export interface Target {
  readonly alias: string;
  readonly host: string;
  readonly port: number;
  readonly user: string;
  readonly identityFiles: readonly string[];
  readonly hostKeyAlias: string | null;
  readonly proxyJump: string | null;
  readonly proxyCommand: string | null;
  readonly serverAliveInterval: number;
  readonly serverAliveCountMax: number;
  readonly connectTimeout: number | null;
  readonly kex: readonly string[];
  readonly ciphers: readonly string[];
  readonly macs: readonly string[];
  readonly hostKeyAlgorithms: readonly string[];
}

export interface RunResult {
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

export type CommandRunner = (command: string, args: readonly string[]) => Promise<RunResult>;

export const runCommand: CommandRunner = async (command, args) => {
  const child = Bun.spawn([command, ...args], { stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  const timer = setTimeout(() => child.kill(), 15_000);
  try {
    const [stdout, stderr, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    return { code, stdout, stderr };
  } finally {
    clearTimeout(timer);
  }
};

export type SshGValues = Readonly<Record<string, readonly string[]>>;

export function parseSshG(stdout: string): SshGValues {
  const values: Record<string, string[]> = {};
  for (const line of stdout.split(/\r?\n/)) {
    const space = line.indexOf(" ");
    if (space <= 0) {
      continue;
    }
    const key = line.slice(0, space).toLowerCase();
    const value = line.slice(space + 1).trim();
    const list = values[key] ?? [];
    list.push(value);
    values[key] = list;
  }
  return values;
}

const optional = (value: string | undefined): string | null =>
  value === undefined || value === "none" ? null : value;

const listOf = (value: string | undefined): string[] =>
  (value ?? "").split(",").filter((part) => part.length > 0);

function integer(value: string | undefined, fallback: number, what: string, alias: string): number {
  if (value === undefined) {
    return fallback;
  }
  if (!/^\d+$/.test(value)) {
    throw new SshError("config", `ssh_config for "${alias}" has a bad ${what}: ${value}`);
  }
  return Number(value);
}

export function targetFromSshG(alias: string, values: SshGValues): Target {
  const one = (key: string): string | undefined => values[key]?.[0];
  const host = one("hostname");
  const user = one("user");
  if (host === undefined || user === undefined) {
    throw new SshError("config", `ssh_config for "${alias}" has no hostname or user`);
  }
  const port = integer(one("port"), 22, "port", alias);
  if (port < 1 || port > 65535) {
    throw new SshError("config", `ssh_config for "${alias}" has a bad port: ${port}`);
  }
  const timeout = optional(one("connecttimeout"));
  return {
    alias,
    host,
    port,
    user,
    identityFiles: values.identityfile ?? [],
    hostKeyAlias: optional(one("hostkeyalias")),
    proxyJump: optional(one("proxyjump")),
    proxyCommand: optional(one("proxycommand")),
    serverAliveInterval: integer(one("serveraliveinterval"), 0, "ServerAliveInterval", alias),
    serverAliveCountMax: integer(one("serveralivecountmax"), 3, "ServerAliveCountMax", alias),
    connectTimeout: timeout === null ? null : integer(timeout, 0, "ConnectTimeout", alias),
    kex: listOf(one("kexalgorithms")),
    ciphers: listOf(one("ciphers")),
    macs: listOf(one("macs")),
    hostKeyAlgorithms: listOf(one("hostkeyalgorithms")),
  };
}

export interface ResolveOptions {
  readonly configPath: string;
  readonly user?: string;
  readonly port?: number;
  readonly run?: CommandRunner;
}

const ALIAS = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const USER = /^[a-z_][a-z0-9_-]{0,31}\$?$/;
const LABEL = /^[A-Za-z0-9-]+$/;

export function isValidAlias(value: string): boolean {
  return ALIAS.test(value);
}

export function isValidUser(value: string): boolean {
  return USER.test(value);
}

export function isValidHost(value: string): boolean {
  if (value.length === 0 || value.length > 253) {
    return false;
  }
  if (isIP(value.startsWith("[") && value.endsWith("]") ? value.slice(1, -1) : value) !== 0) {
    return true;
  }
  const labels = (value.endsWith(".") ? value.slice(0, -1) : value).split(".");
  return labels.every((label) => LABEL.test(label) && !label.startsWith("-") && !label.endsWith("-"));
}

export async function resolveTarget(alias: string, options: ResolveOptions): Promise<Target> {
  if (!isValidAlias(alias) && !isValidHost(alias)) {
    throw new SshError("config", `invalid ssh alias "${alias}"`);
  }
  const args = ["-G", "-F", options.configPath];
  if (options.user !== undefined) {
    if (!isValidUser(options.user)) {
      throw new SshError("config", `invalid ssh user "${options.user}"`);
    }
    args.push("-l", options.user);
  }
  if (options.port !== undefined) {
    args.push("-p", String(options.port));
  }
  args.push(alias);
  const result = await (options.run ?? runCommand)("ssh", args);
  if (result.code !== 0) {
    throw new SshError("config", `ssh -G ${alias} failed: ${result.stderr.trim().slice(0, 500)}`);
  }
  return targetFromSshG(alias, parseSshG(result.stdout));
}

export interface JumpSpec {
  readonly user: string | null;
  readonly host: string;
  readonly port: number | null;
}

export function parseJumpSpec(spec: string): JumpSpec {
  const match = /^(?:([^@\s]+)@)?(\[[0-9A-Fa-f:.]+\]|[^:@\s[\]]+)(?::(\d{1,5}))?$/.exec(spec.trim());
  if (match === null || match[2] === undefined) {
    throw new SshError("config", `bad ProxyJump hop "${spec}"`);
  }
  const port = match[3] === undefined ? null : Number(match[3]);
  if (port !== null && (port < 1 || port > 65535)) {
    throw new SshError("config", `bad ProxyJump port in "${spec}"`);
  }
  const host = match[2].startsWith("[") ? match[2].slice(1, -1) : match[2];
  return { user: match[1] ?? null, host, port };
}

export function splitJumps(proxyJump: string): JumpSpec[] {
  return proxyJump.split(",").map(parseJumpSpec);
}

export function expandProxyCommand(command: string, target: Target): string {
  return command.replace(/%(.)/g, (whole, letter: string) => {
    switch (letter) {
      case "h":
        return target.host;
      case "p":
        return String(target.port);
      case "r":
        return target.user;
      case "n":
        return target.alias;
      case "%":
        return "%";
      default:
        return whole;
    }
  });
}

export interface HostEntry {
  readonly alias: string;
  readonly hostName: string;
  readonly port?: number;
  readonly user?: string;
  readonly proxyJump?: readonly string[];
  readonly identityFile: string;
}

const SAFE_PATH = /^[^"\\\0\r\n]+$/;

export function renderHostBlock(entry: HostEntry): string {
  if (!isValidAlias(entry.alias)) {
    throw new SshError("invalid", `invalid alias "${entry.alias}"`);
  }
  if (!isValidHost(entry.hostName)) {
    throw new SshError("invalid", `invalid host name "${entry.hostName}"`);
  }
  if (entry.port !== undefined && (!Number.isInteger(entry.port) || entry.port < 1 || entry.port > 65535)) {
    throw new SshError("invalid", `invalid port ${entry.port}`);
  }
  if (entry.user !== undefined && !isValidUser(entry.user)) {
    throw new SshError("invalid", `invalid user "${entry.user}"`);
  }
  if (!SAFE_PATH.test(entry.identityFile)) {
    throw new SshError("invalid", "invalid identity file path");
  }
  const jumps = entry.proxyJump ?? [];
  for (const hop of jumps) {
    if (/[\s,]/.test(hop)) {
      throw new SshError(
        "invalid",
        `a ProxyJump hop cannot contain spaces or commas: ${JSON.stringify(hop)}`,
      );
    }
    const spec = parseJumpSpec(hop);
    if (!isValidHost(spec.host) && !isValidAlias(spec.host)) {
      throw new SshError("invalid", `invalid ProxyJump hop "${hop}"`);
    }
    if (spec.user !== null && !isValidUser(spec.user)) {
      throw new SshError("invalid", `invalid ProxyJump user in "${hop}"`);
    }
  }
  const lines = [`Host ${entry.alias}`, `  HostName ${entry.hostName}`];
  if (entry.port !== undefined) {
    lines.push(`  Port ${entry.port}`);
  }
  if (entry.user !== undefined) {
    lines.push(`  User ${entry.user}`);
  }
  if (jumps.length > 0) {
    lines.push(`  ProxyJump ${jumps.join(",")}`);
  }
  lines.push(`  IdentityFile "${entry.identityFile}"`, "  IdentitiesOnly yes", "  BatchMode yes");
  return `${lines.join("\n")}\n`;
}
