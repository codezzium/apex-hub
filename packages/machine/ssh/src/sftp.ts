import { randomBytes } from "node:crypto";
import type { SFTPWrapper, Stats } from "ssh2";
import { errorText, SshError } from "./errors";

export interface RemoteStat {
  readonly size: number;
  readonly mode: number;
  readonly mtimeMs: number;
  readonly isDirectory: boolean;
  readonly isFile: boolean;
}

export interface RemoteEntry extends RemoteStat {
  readonly name: string;
}

export interface SftpSession {
  readFile(path: string, maxBytes?: number): Promise<Uint8Array>;
  writeFile(path: string, data: string | Uint8Array, mode?: number): Promise<void>;
  stat(path: string): Promise<RemoteStat | null>;
  list(path: string): Promise<RemoteEntry[]>;
  remove(path: string): Promise<boolean>;
  download(remotePath: string, localPath: string): Promise<void>;
  upload(localPath: string, remotePath: string): Promise<void>;
  close(): Promise<void>;
}

const NO_SUCH_FILE = 2;
const DEFAULT_MAX_READ = 64 * 1024 * 1024;

function codeOf(error: unknown): unknown {
  return typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
}

function fail(what: string, path: string, error: unknown): SshError {
  return new SshError("channel_failed", `sftp ${what} ${path} failed: ${errorText(error)}`, { cause: error });
}

function toStat(stats: Stats): RemoteStat {
  return {
    size: stats.size,
    mode: stats.mode,
    mtimeMs: stats.mtime * 1000,
    isDirectory: stats.isDirectory(),
    isFile: stats.isFile(),
  };
}

export function createSftpSession(sftp: SFTPWrapper, release: () => void): SftpSession {
  let closed = false;
  const finish = (): void => {
    if (!closed) {
      closed = true;
      release();
    }
  };
  sftp.once("close", finish);
  const call = <T>(
    what: string,
    path: string,
    run: (done: (error: unknown, value: T) => void) => void,
  ): Promise<T> => {
    if (closed) {
      return Promise.reject(new SshError("closed", "the sftp session is closed"));
    }
    return new Promise<T>((resolve, reject) => {
      try {
        run((error, value) => (error ? reject(fail(what, path, error)) : resolve(value)));
      } catch (error) {
        reject(fail(what, path, error));
      }
    });
  };
  const session: SftpSession = {
    async stat(path) {
      try {
        const stats = await call<Stats>("stat", path, (done) => sftp.stat(path, done));
        return toStat(stats);
      } catch (error) {
        if (error instanceof SshError && codeOf(error.cause) === NO_SUCH_FILE) {
          return null;
        }
        throw error;
      }
    },
    async readFile(path, maxBytes = DEFAULT_MAX_READ) {
      const stat = await session.stat(path);
      if (stat === null) {
        throw new SshError("invalid", `no such file: ${path}`);
      }
      if (stat.size > maxBytes) {
        throw new SshError("invalid", `${path} is ${stat.size} bytes, above the ${maxBytes} byte limit`);
      }
      const data = await call<Buffer>("read", path, (done) => sftp.readFile(path, done));
      return new Uint8Array(data);
    },
    async writeFile(path, data, mode = 0o600) {
      const temp = `${path}.apex-${randomBytes(6).toString("hex")}.tmp`;
      await call<void>("write", temp, (done) =>
        sftp.writeFile(temp, typeof data === "string" ? data : Buffer.from(data), { mode }, (error) =>
          done(error, undefined),
        ),
      );
      try {
        await call<void>("rename", path, (done) =>
          sftp.ext_openssh_rename(temp, path, (error) => done(error, undefined)),
        );
      } catch (error) {
        await session.remove(temp).catch(() => false);
        throw error;
      }
    },
    async list(path) {
      const entries = await call<{ filename: string; attrs: Stats }[]>("list", path, (done) =>
        sftp.readdir(path, done),
      );
      return entries
        .filter((entry) => entry.filename !== "." && entry.filename !== "..")
        .map((entry) => ({ name: entry.filename, ...toStat(entry.attrs) }))
        .sort((a, b) => a.name.localeCompare(b.name));
    },
    async remove(path) {
      try {
        await call<void>("remove", path, (done) => sftp.unlink(path, (error) => done(error, undefined)));
        return true;
      } catch (error) {
        if (error instanceof SshError && codeOf(error.cause) === NO_SUCH_FILE) {
          return false;
        }
        throw error;
      }
    },
    download(remotePath, localPath) {
      return call<void>("download", remotePath, (done) =>
        sftp.fastGet(remotePath, localPath, {}, (error) => done(error, undefined)),
      );
    },
    upload(localPath, remotePath) {
      return call<void>("upload", remotePath, (done) =>
        sftp.fastPut(localPath, remotePath, {}, (error) => done(error, undefined)),
      );
    },
    close() {
      if (closed) {
        return Promise.resolve();
      }
      return new Promise((resolve) => {
        const timer = setTimeout(() => {
          finish();
          resolve();
        }, 3000);
        sftp.once("close", () => {
          clearTimeout(timer);
          finish();
          resolve();
        });
        try {
          sftp.end();
        } catch {
          clearTimeout(timer);
          finish();
          resolve();
        }
      });
    },
  };
  return session;
}
