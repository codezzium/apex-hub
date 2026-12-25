import { mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

const SESSION_ID = /^[A-Za-z0-9_-]{1,128}$/;
const MODULE_ID = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const BLOB_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/;

export interface BlobStore {
  put(sessionId: string, name: string, data: Uint8Array | string): Promise<void>;
  get(sessionId: string, name: string): Promise<Uint8Array | null>;
  list(sessionId: string): Promise<string[]>;
  remove(sessionId: string, name: string): Promise<boolean>;
}

export interface BlobRoot {
  forModule(moduleId: string): BlobStore;
  removeSession(sessionId: string): Promise<void>;
}

function checkSession(sessionId: string): void {
  if (!SESSION_ID.test(sessionId)) {
    throw new Error(`invalid session id for blob store: ${JSON.stringify(sessionId)}`);
  }
}

function checkName(name: string): void {
  if (!BLOB_NAME.test(name)) {
    throw new Error(`invalid blob name: ${JSON.stringify(name)}`);
  }
}

function isMissing(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}

export function createBlobRoot(root: string): BlobRoot {
  let counter = 0;
  const pending = new Map<string, Promise<void>>();
  const serialize = (key: string, task: () => Promise<void>): Promise<void> => {
    const previous = pending.get(key) ?? Promise.resolve();
    const next = previous.then(task, task);
    const settled = next.then(
      () => undefined,
      () => undefined,
    );
    pending.set(key, settled);
    void settled.then(() => {
      if (pending.get(key) === settled) {
        pending.delete(key);
      }
    });
    return next;
  };
  return {
    forModule(moduleId) {
      if (!MODULE_ID.test(moduleId)) {
        throw new Error(`invalid module id for blob store: ${JSON.stringify(moduleId)}`);
      }
      const dir = (sessionId: string): string => {
        checkSession(sessionId);
        return join(root, sessionId, moduleId);
      };
      return {
        async put(sessionId, name, data) {
          checkName(name);
          const folder = dir(sessionId);
          const target = join(folder, name);
          await serialize(target, async () => {
            await mkdir(folder, { recursive: true });
            counter += 1;
            const temp = join(folder, `.${name}.${process.pid}.${counter}.tmp`);
            await writeFile(temp, data);
            await rename(temp, target);
          });
        },
        async get(sessionId, name) {
          checkName(name);
          try {
            return new Uint8Array(await readFile(join(dir(sessionId), name)));
          } catch (error) {
            if (isMissing(error)) {
              return null;
            }
            throw error;
          }
        },
        async list(sessionId) {
          try {
            const names = await readdir(dir(sessionId));
            return names.filter((name) => BLOB_NAME.test(name)).sort();
          } catch (error) {
            if (isMissing(error)) {
              return [];
            }
            throw error;
          }
        },
        async remove(sessionId, name) {
          checkName(name);
          try {
            await rm(join(dir(sessionId), name));
            return true;
          } catch (error) {
            if (isMissing(error)) {
              return false;
            }
            throw error;
          }
        },
      };
    },
    async removeSession(sessionId) {
      checkSession(sessionId);
      await rm(join(root, sessionId), { recursive: true, force: true });
    },
  };
}
