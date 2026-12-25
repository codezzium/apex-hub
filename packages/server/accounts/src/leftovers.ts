import type { VaultPort } from "@apex-hub/machine-vault";
import type { Fleet, Grant } from "@apex-hub/server-fleet";
import type { Logger } from "@apex-hub/server-kernel";
import type { Database } from "@apex-hub/server-store";

export const KEEP_ERASING_MS = 30 * 24 * 60 * 60 * 1000;

export interface LeftoversDeps {
  readonly db: Database;
  readonly fleet: Fleet;
  readonly now: () => number;
  readonly log: Logger;
  readonly vault: (grantId: string) => Pick<VaultPort, "remove">;
}

export interface CopyRow {
  readonly account_id: string;
  readonly grant_id: string;
}

export interface Leftovers {
  takeSlots(slots: readonly CopyRow[]): void;
  forget(accountId: string, grantId: string): void;
  copied(accountId: string, grant: Grant): void;
  writing<T>(accountId: string, grants: readonly Grant[], job: () => Promise<T>): Promise<T>;
  erase(accountId: string, grantId: string): Promise<void>;
  discard(accountId: string, grants: readonly Grant[]): Promise<void>;
  clear(which: (row: CopyRow) => boolean, patient?: boolean): Promise<string[]>;
  clearAll(): Promise<void>;
  machineDeleted(machineId: string): void;
  stop(): void;
}

export function createLeftovers(deps: LeftoversDeps): Leftovers {
  const { db, fleet, log } = deps;
  const put = db.query<unknown, [string, string, number]>(
    "INSERT INTO account_leftovers (account_id, grant_id, since) VALUES (?, ?, ?) ON CONFLICT (account_id, grant_id) DO UPDATE SET since = excluded.since",
  );
  const drop = db.query<unknown, [string, string]>(
    "DELETE FROM account_leftovers WHERE account_id = ? AND grant_id = ?",
  );
  const rowOf = db.query<CopyRow, [string, string]>(
    "SELECT account_id, grant_id FROM account_leftovers WHERE account_id = ? AND grant_id = ?",
  );
  const every = db.query<CopyRow, []>("SELECT account_id, grant_id FROM account_leftovers ORDER BY since");
  const forgetOld = db.query<unknown, [number]>("DELETE FROM account_leftovers WHERE since <= ?");
  const forgetMachine = db.query<unknown, [string]>(
    "DELETE FROM account_leftovers WHERE grant_id IN (SELECT id FROM grants WHERE machine_id = ?)",
  );
  const written = db.query<{ grant_id: string }, [string]>(
    "SELECT grant_id FROM account_slots WHERE account_id = ? AND state = 'written'",
  );
  const strayed = db.query<CopyRow, []>(
    "SELECT s.account_id, s.grant_id FROM account_slots s JOIN grants g ON g.id = s.grant_id WHERE g.removed_at IS NOT NULL",
  );
  const deleteSlot = db.query<unknown, [string, string]>(
    "DELETE FROM account_slots WHERE account_id = ? AND grant_id = ?",
  );
  const writes = new Set<{
    readonly accountId: string;
    readonly grants: readonly Grant[];
    readonly over: Promise<void>;
  }>();
  const erasures = new Set<{
    readonly accountId: string;
    readonly grant: Grant;
    readonly over: Promise<void>;
  }>();
  let stopped = false;

  const sameFile = (a: Grant, b: Grant): boolean =>
    a.osUser === b.osUser &&
    (a.machineId === b.machineId || fleet.sameHost(a.machineId).includes(b.machineId));

  const held = (accountId: string, grant: Grant): boolean =>
    written.all(accountId).some((slot) => {
      const holder = fleet.grant(slot.grant_id);
      return holder !== null && holder.removedAt === null && sameFile(holder, grant);
    });

  const underWay = (accountId: string, grant: Grant): Promise<void> | undefined =>
    (
      [...writes].find(
        (write) => write.accountId === accountId && write.grants.some((target) => sameFile(target, grant)),
      ) ?? [...erasures].find((erasure) => erasure.accountId === accountId && erasure.grant.id === grant.id)
    )?.over;

  const stillStands = (machineId: string): boolean =>
    fleet.machines().some((host) => fleet.leftoversOn(host.id).some((left) => left.id === machineId));

  const keep = db.transaction((accountId: string, grants: readonly Grant[]): void => {
    for (const grant of grants) {
      if (fleet.grant(grant.id) !== null) {
        put.run(accountId, grant.id, deps.now());
      }
    }
  });

  const takeSlots = db.transaction((slots: readonly CopyRow[]): void => {
    for (const slot of slots) {
      put.run(slot.account_id, slot.grant_id, deps.now());
      deleteSlot.run(slot.account_id, slot.grant_id);
    }
  });

  const eraseFile = async (accountId: string, grant: Grant): Promise<void> => {
    const job = (async () => {
      await deps.vault(grant.id).remove(accountId);
      if (!stopped) {
        drop.run(accountId, grant.id);
      }
    })();
    const erasure = { accountId, grant, over: job.catch(() => undefined) };
    erasures.add(erasure);
    try {
      await job;
    } finally {
      erasures.delete(erasure);
    }
  };

  const clearRow = async (row: CopyRow, patient: boolean): Promise<string | null> => {
    const { account_id, grant_id } = row;
    const grant = stopped || rowOf.get(account_id, grant_id) === null ? null : fleet.grant(grant_id);
    if (grant === null) {
      return null;
    }
    const before = underWay(account_id, grant);
    if (before !== undefined) {
      if (!patient) {
        return null;
      }
      await before;
      return clearRow(row, patient);
    }
    const gone = fleet.machine(grant.machineId) === null;
    if (gone && stillStands(grant.machineId)) {
      return grant.machineName;
    }
    if (gone || held(account_id, grant)) {
      drop.run(account_id, grant_id);
      return null;
    }
    try {
      await eraseFile(account_id, grant);
      return null;
    } catch {
      log.warn("a token copy stays on a machine", { accountId: account_id, grantId: grant_id });
      return grant.machineName;
    }
  };

  const clearRows = async (rows: readonly CopyRow[], patient: boolean): Promise<string[]> => {
    const left: string[] = [];
    for (const row of rows) {
      const name = await clearRow(row, patient);
      if (name !== null) {
        left.push(name);
      }
    }
    return left;
  };

  const clear = async (which: (row: CopyRow) => boolean, patient = true): Promise<string[]> => {
    if (stopped) {
      return [];
    }
    const machines = Map.groupBy(every.all().filter(which), (row) => row.grant_id);
    const left = [...machines].map(([grantId, rows]) =>
      fleet.cleaning(grantId, () => clearRows(rows, patient)),
    );
    return (await Promise.all(left)).flat();
  };

  return {
    takeSlots,
    forget(accountId, grantId) {
      drop.run(accountId, grantId);
    },
    copied(accountId, grant) {
      for (const row of every.all()) {
        const old = row.account_id === accountId ? fleet.grant(row.grant_id) : null;
        if (old !== null && sameFile(old, grant)) {
          drop.run(accountId, old.id);
        }
      }
    },
    async writing(accountId, grants, job) {
      const work = (async () => {
        await Promise.all(
          [...erasures]
            .filter(
              (erasure) =>
                erasure.accountId === accountId && grants.some((grant) => sameFile(grant, erasure.grant)),
            )
            .map((erasure) => erasure.over),
        );
        keep(accountId, grants);
        return job();
      })();
      const write = {
        accountId,
        grants,
        over: work.then(
          () => undefined,
          () => undefined,
        ),
      };
      writes.add(write);
      try {
        return await work;
      } finally {
        writes.delete(write);
      }
    },
    erase(accountId, grantId) {
      return fleet.cleaning(grantId, async () => {
        const grant = fleet.grant(grantId);
        if (grant !== null && !held(accountId, grant)) {
          await eraseFile(accountId, grant);
        }
      });
    },
    async discard(accountId, grants) {
      await clear((row) => row.account_id === accountId && grants.some((grant) => grant.id === row.grant_id));
    },
    clear,
    async clearAll() {
      if (stopped) {
        return;
      }
      takeSlots(strayed.all());
      forgetOld.run(deps.now() - KEEP_ERASING_MS);
      await clear(() => true, false);
    },
    machineDeleted(machineId) {
      forgetMachine.run(machineId);
    },
    stop() {
      stopped = true;
    },
  };
}
