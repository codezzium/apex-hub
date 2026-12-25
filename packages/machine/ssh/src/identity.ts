import { chmod, mkdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { type CommandRunner, runCommand } from "./config";
import { SshError } from "./errors";

export interface HubIdentity {
  readonly privateKeyPath: string;
  readonly publicKey: string;
}

export const IDENTITY_FILE = "id_ed25519";

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

export async function ensureIdentity(
  dir: string,
  comment = "apex-hub",
  run: CommandRunner = runCommand,
): Promise<HubIdentity> {
  if (!/^[A-Za-z0-9@._-]{1,64}$/.test(comment)) {
    throw new SshError("invalid", "invalid key comment");
  }
  await mkdir(dir, { recursive: true });
  if (process.platform !== "win32") {
    await chmod(dir, 0o700);
  }
  const privateKeyPath = join(dir, IDENTITY_FILE);
  const publicKeyPath = `${privateKeyPath}.pub`;
  if (!(await exists(privateKeyPath))) {
    const result = await run("ssh-keygen", [
      "-q",
      "-t",
      "ed25519",
      "-N",
      "",
      "-C",
      comment,
      "-f",
      privateKeyPath,
    ]);
    if (result.code !== 0) {
      throw new SshError("config", `ssh-keygen failed: ${result.stderr.trim().slice(0, 300)}`);
    }
  }
  if (process.platform !== "win32") {
    await chmod(privateKeyPath, 0o600);
  }
  if (!(await exists(publicKeyPath))) {
    const result = await run("ssh-keygen", ["-y", "-f", privateKeyPath]);
    if (result.code !== 0) {
      throw new SshError("config", `cannot read the hub's public key: ${result.stderr.trim().slice(0, 300)}`);
    }
    return { privateKeyPath, publicKey: result.stdout.trim() };
  }
  return { privateKeyPath, publicKey: (await readFile(publicKeyPath, "utf8")).trim() };
}
