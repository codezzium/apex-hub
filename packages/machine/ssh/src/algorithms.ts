import type { Algorithms, CipherAlgorithm, KexAlgorithm, MacAlgorithm, ServerHostKeyAlgorithm } from "ssh2";
import {
  SUPPORTED_CIPHER,
  SUPPORTED_KEX,
  SUPPORTED_MAC,
  SUPPORTED_SERVER_HOST_KEY,
} from "ssh2/lib/protocol/constants.js";
import type { CommandRunner, SshGValues, Target } from "./config";
import { parseSshG, runCommand } from "./config";
import { SshError } from "./errors";

export interface Supported {
  readonly kex: readonly string[];
  readonly cipher: readonly string[];
  readonly mac: readonly string[];
  readonly hostKey: readonly string[];
}

export const SSH2_SUPPORTED: Supported = {
  kex: SUPPORTED_KEX,
  cipher: SUPPORTED_CIPHER,
  mac: SUPPORTED_MAC,
  hostKey: SUPPORTED_SERVER_HOST_KEY,
};

export interface AlgorithmPlan {
  readonly algorithms: Algorithms;
  readonly needsOpenSsh: boolean;
  readonly notes: readonly string[];
}

const same = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((value, index) => value === b[index]);

export function planAlgorithms(
  target: Target,
  defaults: SshGValues,
  supported: Supported = SSH2_SUPPORTED,
): AlgorithmPlan {
  const algorithms: Algorithms = {};
  const notes: string[] = [];
  let needsOpenSsh = false;
  const pick = <T extends string>(
    key: string,
    wanted: readonly string[],
    usableName: (name: string) => name is T,
  ): T[] | null => {
    const defaultList = (defaults[key]?.[0] ?? "").split(",").filter((part) => part.length > 0);
    if (wanted.length === 0 || same(wanted, defaultList)) {
      return null;
    }
    const usable = wanted.filter(usableName);
    if (usable.length === 0) {
      needsOpenSsh = true;
      notes.push(`${key}: none of ${wanted.join(",")} is supported`);
      return null;
    }
    notes.push(`${key}: ${usable.join(",")}`);
    return usable;
  };
  const isKex = (name: string): name is KexAlgorithm => supported.kex.includes(name);
  const isCipher = (name: string): name is CipherAlgorithm => supported.cipher.includes(name);
  const isMac = (name: string): name is MacAlgorithm => supported.mac.includes(name);
  const isHostKey = (name: string): name is ServerHostKeyAlgorithm => supported.hostKey.includes(name);
  const kex = pick("kexalgorithms", target.kex, isKex);
  if (kex !== null) {
    algorithms.kex = kex;
  }
  const cipher = pick("ciphers", target.ciphers, isCipher);
  if (cipher !== null) {
    algorithms.cipher = cipher;
  }
  const mac = pick("macs", target.macs, isMac);
  if (mac !== null) {
    algorithms.hmac = mac;
  }
  const hostKey = pick("hostkeyalgorithms", target.hostKeyAlgorithms, isHostKey);
  if (hostKey !== null) {
    algorithms.serverHostKey = hostKey;
  }
  return { algorithms, needsOpenSsh, notes };
}

export function preferHostKeys(algorithms: Algorithms, preferred: readonly string[]): Algorithms {
  if (preferred.length === 0 || algorithms.serverHostKey !== undefined) {
    return algorithms;
  }
  const usable = preferred.filter((name): name is ServerHostKeyAlgorithm =>
    SSH2_SUPPORTED.hostKey.includes(name),
  );
  if (usable.length === 0) {
    return algorithms;
  }
  return { ...algorithms, serverHostKey: usable };
}

let defaultsCache: Promise<SshGValues> | null = null;

export function opensshDefaults(run: CommandRunner = runCommand): Promise<SshGValues> {
  defaultsCache ??= (async () => {
    const result = await run("ssh", ["-G", "-F", "none", "apex-hub-defaults-probe"]);
    if (result.code !== 0) {
      defaultsCache = null;
      throw new SshError("config", `ssh -G for defaults failed: ${result.stderr.trim().slice(0, 300)}`);
    }
    return parseSshG(result.stdout);
  })();
  return defaultsCache;
}
