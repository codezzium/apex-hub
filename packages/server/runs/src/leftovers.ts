import type { Logger } from "@apex-hub/server-kernel";
import type { Database } from "@apex-hub/server-store";
import type { RunHostPort } from "./claude";

const DAY = 24 * 60 * 60 * 1000;
export const KEEP_CLEARING_MS = 30 * DAY;
export const KEEP_CLEARING_REMOVED_MS = DAY;

export type LeftoverAccess = "open" | "removed" | "gone";

export interface LeftoversDeps {
  readonly db: Database;
  readonly now: () => number;
  readonly log: Logger;
  readonly access: (grantId: string) => LeftoverAccess;
  readonly host: (grantId: string) => Pick<RunHostPort, "clear">;
  readonly inUse: (runId: string) => boolean;
  readonly starting: (runId: string) => boolean;
  readonly cleaning: (grantId: string, work: () => Promise<void>) => Promise<void>;
}

export interface Leftovers {
  mark(grantId: string): void;
  hold(grantId: string): (cleared: boolean) => void;
  clear(grantId: string): Promise<void>;
  clearAll(): Promise<void>;
  stop(): void;
}

export function createLeftovers(deps: LeftoversDeps): Leftovers {
  const { db } = deps;
  const byId = db.query<{ wanted_at: number }, [string]>(
    "SELECT wanted_at FROM run_leftovers WHERE grant_id = ?",
  );
  const keep = db.query<unknown, [string, number]>(
    "INSERT INTO run_leftovers (grant_id, wanted_at) VALUES (?, ?) ON CONFLICT (grant_id) DO UPDATE SET wanted_at = excluded.wanted_at",
  );
  const every = db.query<{ grant_id: string }, []>("SELECT grant_id FROM run_leftovers ORDER BY wanted_at");
  const drop = db.query<unknown, [string]>("DELETE FROM run_leftovers WHERE grant_id = ?");

  const clearing = new Map<string, Promise<void>>();
  const again = new Set<string>();
  const holds = new Map<string, number>();
  const onlyHeld = new Set<string>();
  let stopped = false;

  const once = async (grantId: string): Promise<boolean> => {
    again.delete(grantId);
    const row = stopped ? null : byId.get(grantId);
    if (row === null) {
      return false;
    }
    const access = deps.access(grantId);
    const patience = access === "removed" ? KEEP_CLEARING_REMOVED_MS : KEEP_CLEARING_MS;
    if (access === "gone" || row.wanted_at <= deps.now() - patience) {
      drop.run(grantId);
      return false;
    }
    let done = false;
    let held = false;
    try {
      await deps.host(grantId).clear((runId) => {
        const starting = deps.starting(runId);
        held ||= starting;
        return starting || deps.inUse(runId);
      });
      done = true;
    } catch (error) {
      deps.log.info("old runs on a machine are removed later", { grantId, error });
    }
    if (stopped) {
      return false;
    }
    if (done && !held && !again.has(grantId)) {
      drop.run(grantId);
    }
    return done && again.has(grantId);
  };

  const clear = (grantId: string): Promise<void> => {
    const running = clearing.get(grantId);
    if (running !== undefined) {
      again.add(grantId);
      return running;
    }
    const job = deps
      .cleaning(grantId, async () => {
        while (await once(grantId)) {}
      })
      .catch((error: unknown) => deps.log.error("clearing old runs failed", { grantId, error }))
      .finally(() => {
        clearing.delete(grantId);
        again.delete(grantId);
      });
    clearing.set(grantId, job);
    return job;
  };

  const mark = (grantId: string): void => {
    if (!stopped) {
      onlyHeld.delete(grantId);
      keep.run(grantId, deps.now());
    }
  };

  return {
    mark,
    hold(grantId) {
      if (stopped) {
        return () => undefined;
      }
      if (byId.get(grantId) === null) {
        mark(grantId);
        onlyHeld.add(grantId);
      }
      holds.set(grantId, (holds.get(grantId) ?? 0) + 1);
      return (cleared) => {
        const left = (holds.get(grantId) ?? 1) - 1;
        if (left > 0) {
          holds.set(grantId, left);
        } else {
          holds.delete(grantId);
        }
        if (!cleared) {
          mark(grantId);
        } else if (left === 0 && !stopped && onlyHeld.delete(grantId)) {
          drop.run(grantId);
        }
      };
    },
    clear,
    async clearAll() {
      await Promise.all(every.all().map(({ grant_id }) => clear(grant_id)));
    },
    stop() {
      stopped = true;
    },
  };
}
