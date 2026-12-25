import { type FileHandle, mkdir, open, readdir, rm, rmdir, statfs } from "node:fs/promises";
import { join } from "node:path";
import { type HubError, refuse } from "@apex-hub/protocol";
import { type Detected, TypeProbe } from "./detect";

const SESSION_ID = /^[A-Za-z0-9_-]{1,128}$/;
const FULL: ReadonlySet<string> = new Set(["ENOSPC", "EDQUOT"]);
const MB = 1024 * 1024;
const LOOK_EVERY = 4 * MB;

export const FREE_RESERVE = 1024 * MB;

export type FreeSpace = (folder: string) => Promise<number>;

export const freeSpace: FreeSpace = async (folder) => {
  const { bavail, bsize } = await statfs(folder);
  return bavail * bsize;
};

export interface Received extends Detected {
  readonly part: string;
  readonly size: number;
}

export interface FileDisk {
  receive(
    sessionId: string,
    id: string,
    body: AsyncIterable<Uint8Array>,
    count: (bytes: number) => void,
  ): Promise<Received>;
  pathOf(sessionId: string, id: string): string;
  discard(path: string): Promise<void>;
  dropSession(sessionId: string): Promise<void>;
  sweep(known: (sessionId: string, name: string) => boolean): Promise<number>;
}

const codeOf = (error: unknown): unknown =>
  typeof error === "object" && error !== null && "code" in error ? error.code : null;

export const isDiskFull = (error: unknown): boolean => {
  const code = codeOf(error);
  return typeof code === "string" && FULL.has(code);
};

async function writeAll(handle: FileHandle, chunk: Uint8Array): Promise<void> {
  let done = 0;
  while (done < chunk.byteLength) {
    const { bytesWritten } = await handle.write(chunk, done, chunk.byteLength - done);
    done += bytesWritten;
  }
}

const hubFull = (): HubError => refuse("hub_full");

export function createFileDisk(root: string, free: FreeSpace = freeSpace): FileDisk {
  let counter = 0;
  const keepReserve = async (folder: string): Promise<void> => {
    if ((await free(folder).catch(() => FREE_RESERVE)) < FREE_RESERVE) {
      throw hubFull();
    }
  };
  const folderOf = (sessionId: string): string => {
    if (!SESSION_ID.test(sessionId)) {
      throw new Error(`invalid session id for a file: ${JSON.stringify(sessionId)}`);
    }
    return join(root, sessionId);
  };
  const openPart = async (folder: string, part: string): Promise<FileHandle> => {
    await mkdir(folder, { recursive: true, mode: 0o700 });
    return open(part, "wx", 0o600);
  };
  const discard = (path: string): Promise<void> => rm(path, { force: true }).catch(() => undefined);

  return {
    async receive(sessionId, id, body, count) {
      const folder = folderOf(sessionId);
      counter += 1;
      const part = join(folder, `${id}.${process.pid}.${counter}.part`);
      const probe = new TypeProbe();
      let size = 0;
      let looked = 0;
      try {
        const handle = await openPart(folder, part).catch(() => openPart(folder, part));
        try {
          await keepReserve(folder);
          for await (const chunk of body) {
            count(chunk.byteLength);
            if (size - looked >= LOOK_EVERY) {
              looked = size;
              await keepReserve(folder);
            }
            await writeAll(handle, chunk);
            probe.push(chunk);
            size += chunk.byteLength;
          }
          await handle.sync();
        } finally {
          await handle.close();
        }
      } catch (error) {
        await discard(part);
        await rmdir(folder).catch(() => undefined);
        if (isDiskFull(error)) {
          throw hubFull();
        }
        throw error;
      }
      return { part, size, ...probe.finish() };
    },
    pathOf(sessionId, id) {
      return join(folderOf(sessionId), id);
    },
    discard,
    async dropSession(sessionId) {
      await rm(folderOf(sessionId), { recursive: true, force: true });
    },
    async sweep(known) {
      let removed = 0;
      const sessions = await readdir(root, { withFileTypes: true }).catch(() => []);
      for (const session of sessions) {
        const folder = join(root, session.name);
        if (!session.isDirectory()) {
          continue;
        }
        for (const name of await readdir(folder)) {
          if (!known(session.name, name)) {
            await rm(join(folder, name), { recursive: true, force: true });
            removed += 1;
          }
        }
        await rmdir(folder).catch(() => undefined);
      }
      return removed;
    },
  };
}
