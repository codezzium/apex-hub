import type { Transport } from "@apex-hub/machine-ssh";
import type { Logger } from "@apex-hub/server-kernel";
import type { Database } from "@apex-hub/server-store";
import { removeFromMachine } from "./machine";

const DAY = 24 * 60 * 60 * 1000;
export const KEEP_TRYING_MS = 30 * DAY;

const NAMES_AT_ONCE = 200;

export type Access = "open" | "blocked" | "gone";

export interface FoldersDeps {
  readonly db: Database;
  readonly now: () => number;
  readonly log: Logger;
  readonly access: (grantId: string) => Access;
  readonly transport: (grantId: string) => Transport;
}

export interface Folders {
  used(sessionId: string, grantId: string, cwd: string): void;
  alone<T>(sessionId: string, work: () => Promise<T>): Promise<T>;
  owners(): readonly string[];
  drop(sessionId: string): Promise<void>;
  dropFiles(sessionId: string, names: readonly string[]): Promise<boolean>;
  dropMissing(needed: (sessionId: string) => boolean): void;
  retry(): Promise<void>;
  stop(): void;
}

interface FolderRow {
  readonly session_id: string;
  readonly grant_id: string;
  readonly cwd: string;
  readonly dropped_at: number | null;
}

export function createFolders(deps: FoldersDeps): Folders {
  const { db } = deps;
  const byId = db.query<FolderRow, [string]>("SELECT * FROM attachment_folders WHERE session_id = ?");
  const keep = db.query<unknown, [string, string, string]>(
    "INSERT INTO attachment_folders (session_id, grant_id, cwd) VALUES (?, ?, ?) ON CONFLICT (session_id) DO NOTHING",
  );
  const mark = db.query<unknown, [number, string]>(
    "UPDATE attachment_folders SET dropped_at = ? WHERE session_id = ? AND dropped_at IS NULL",
  );
  const dropped = db.query<FolderRow, []>(
    "SELECT * FROM attachment_folders WHERE dropped_at IS NOT NULL ORDER BY dropped_at",
  );
  const inUse = db.query<FolderRow, []>("SELECT * FROM attachment_folders WHERE dropped_at IS NULL");
  const forget = db.query<unknown, [string]>("DELETE FROM attachment_folders WHERE session_id = ?");

  const chains = new Map<string, Promise<void>>();
  let stopped = false;

  const alone = async <T>(sessionId: string, work: () => Promise<T>): Promise<T> => {
    const before = chains.get(sessionId) ?? Promise.resolve();
    const job = before.then(work);
    const settled = job.then(
      () => undefined,
      () => undefined,
    );
    chains.set(sessionId, settled);
    try {
      return await job;
    } finally {
      if (chains.get(sessionId) === settled) {
        chains.delete(sessionId);
      }
    }
  };

  const clean = (sessionId: string): Promise<void> =>
    alone(sessionId, async () => {
      const row = stopped ? null : byId.get(sessionId);
      if (row === null || row.dropped_at === null) {
        return;
      }
      const access = deps.access(row.grant_id);
      if (access === "gone" || row.dropped_at <= deps.now() - KEEP_TRYING_MS) {
        forget.run(sessionId);
        return;
      }
      if (access === "blocked") {
        return;
      }
      try {
        const result = await removeFromMachine(deps.transport(row.grant_id), row.cwd, sessionId);
        if (!stopped && result !== "later") {
          forget.run(sessionId);
        }
        if (result !== "done") {
          deps.log.warn("files of a deleted session stay on a machine", { sessionId, result });
        }
      } catch (error) {
        deps.log.info("files of a deleted session are removed later", { sessionId, error });
      }
    });

  return {
    used(sessionId, grantId, cwd) {
      keep.run(sessionId, grantId, cwd);
    },
    alone,
    owners: () => inUse.all().map(({ session_id }) => session_id),
    async drop(sessionId) {
      if (mark.run(deps.now(), sessionId).changes > 0) {
        await clean(sessionId);
      }
    },
    dropFiles: (sessionId, names) =>
      alone(sessionId, async () => {
        const row = byId.get(sessionId);
        if (row === null || row.dropped_at !== null || deps.access(row.grant_id) === "gone") {
          return true;
        }
        if (stopped || deps.access(row.grant_id) === "blocked") {
          return false;
        }
        try {
          for (let at = 0; at < names.length; at += NAMES_AT_ONCE) {
            const part = names.slice(at, at + NAMES_AT_ONCE);
            const result = await removeFromMachine(deps.transport(row.grant_id), row.cwd, sessionId, part);
            if (result !== "done") {
              deps.log.warn("files of a deleted session stay on a machine", { sessionId, result });
            }
            if (result === "later") {
              return false;
            }
          }
          return true;
        } catch (error) {
          deps.log.info("files of a deleted session are removed later", { sessionId, error });
          return false;
        }
      }),
    dropMissing(needed) {
      for (const row of inUse.all()) {
        if (!needed(row.session_id)) {
          mark.run(deps.now(), row.session_id);
        }
      }
    },
    async retry() {
      const perGrant = Map.groupBy(dropped.all(), (row) => row.grant_id);
      await Promise.all(
        [...perGrant.values()].map(async (rows) => {
          for (const row of rows) {
            await clean(row.session_id);
          }
        }),
      );
    },
    stop() {
      stopped = true;
    },
  };
}
