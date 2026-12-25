import { type AccountUsage, type ErrorDetail, ErrorDetailSchema } from "@apex-hub/protocol";
import type { Database } from "@apex-hub/server-store";

export interface MeasureError {
  readonly at: number;
  readonly message: string;
  readonly reason: ErrorDetail | null;
}

export interface UsageStore {
  record(accountId: string, info: object, at: number, mode: "replace" | "merge"): boolean;
  windows(accountId: string): AccountUsage[];
  measuredAt(accountId: string): number | null;
  measureError(accountId: string): MeasureError | null;
  lastAttempt(accountId: string): number | null;
  attempted(accountId: string, at: number): void;
  succeeded(accountId: string, grantId: string): void;
  failed(accountId: string, grantId: string | null, message: string, reason: ErrorDetail, at: number): void;
}

interface UsageRow {
  readonly window: string;
  readonly utilization: number | null;
  readonly resets_at: number | null;
  readonly status: string;
  readonly observed_at: number;
}

interface WindowValue {
  readonly name: string;
  readonly utilization: number | null;
  readonly resetsAt: number | null;
  readonly status: string;
}

export const WINDOW_NAME_LIMIT = 40;
const WINDOW_LIMIT = 16;
const LATEST_SECONDS = 1e11;

const isRecord = (value: unknown): value is object =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function parseReason(text: string | null): ErrorDetail | null {
  if (text === null) {
    return null;
  }
  try {
    const parsed = ErrorDetailSchema.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

function seconds(value: unknown): number | null {
  return typeof value === "number" && value > 0 && value < LATEST_SECONDS ? Math.floor(value * 1000) : null;
}

function windowValue(name: string, source: object): WindowValue {
  const utilization: unknown = Reflect.get(source, "utilization");
  const status: unknown = Reflect.get(source, "status");
  return {
    name:
      name
        .replace(/\p{Cc}/gu, "")
        .toWellFormed()
        .slice(0, WINDOW_NAME_LIMIT) || "unknown",
    utilization: typeof utilization === "number" && Number.isFinite(utilization) ? utilization : null,
    resetsAt: seconds(Reflect.get(source, "resetsAt")),
    status: typeof status === "string" ? status.slice(0, WINDOW_NAME_LIMIT) : "unknown",
  };
}

export function usageWindows(info: object): WindowValue[] {
  const unified: unknown = Reflect.get(info, "unifiedWindows");
  const listed = isRecord(unified)
    ? Object.entries(unified).flatMap(([name, window]): WindowValue[] =>
        isRecord(window) ? [windowValue(name, window)] : [],
      )
    : [];
  if (listed.length > 0) {
    return listed.slice(0, WINDOW_LIMIT);
  }
  const type: unknown = Reflect.get(info, "rateLimitType");
  return [windowValue(typeof type === "string" && type !== "" ? type : "unknown", info)];
}

export function createUsageStore(db: Database): UsageStore {
  const accountExists = db.query<{ id: string }, [string]>("SELECT id FROM accounts WHERE id = ?");
  const clearUsage = db.query<unknown, [string]>("DELETE FROM account_usage WHERE account_id = ?");
  const insertUsage = db.query<unknown, [string, string, number | null, number | null, string, number]>(
    "INSERT OR REPLACE INTO account_usage (account_id, window, utilization, resets_at, status, observed_at) VALUES (?, ?, ?, ?, ?, ?)",
  );
  const keepNewest = db.query<unknown, [string]>(
    `DELETE FROM account_usage WHERE account_id = ?1 AND window NOT IN (SELECT window FROM account_usage WHERE account_id = ?1 ORDER BY observed_at DESC, window LIMIT ${WINDOW_LIMIT})`,
  );
  const usageOf = db.query<UsageRow, [string]>(
    "SELECT window, utilization, resets_at, status, observed_at FROM account_usage WHERE account_id = ? ORDER BY window",
  );
  const newest = db.query<{ at: number | null }, [string]>(
    "SELECT max(observed_at) AS at FROM account_usage WHERE account_id = ?",
  );
  const probeOf = db.query<
    { attempted_at: number; failed_at: number | null; error: string | null; reason: string | null },
    [string]
  >("SELECT attempted_at, failed_at, error, reason FROM account_probes WHERE account_id = ?");
  const putAttempt = db.query<unknown, [string, number]>(
    "INSERT INTO account_probes (account_id, attempted_at) VALUES (?, ?) ON CONFLICT (account_id) DO UPDATE SET attempted_at = excluded.attempted_at",
  );
  const putSuccess = db.query<unknown, [string, string]>(
    "UPDATE account_probes SET failed_at = NULL, error = NULL, reason = NULL, grant_id = ? WHERE account_id = ?",
  );
  const putFailure = db.query<unknown, [number, string, string, string | null, string]>(
    "UPDATE account_probes SET failed_at = ?, error = ?, reason = ?, grant_id = ? WHERE account_id = ?",
  );

  const measuredAt = (accountId: string): number | null => newest.get(accountId)?.at ?? null;

  const write = (accountId: string, windows: readonly WindowValue[], at: number): void => {
    for (const window of windows) {
      insertUsage.run(accountId, window.name, window.utilization, window.resetsAt, window.status, at);
    }
  };
  const replace = db.transaction((accountId: string, windows: readonly WindowValue[], at: number) => {
    clearUsage.run(accountId);
    write(accountId, windows, at);
  });
  const merge = db.transaction((accountId: string, windows: readonly WindowValue[], at: number) => {
    write(accountId, windows, at);
    keepNewest.run(accountId);
  });

  return {
    record(accountId, info, at, mode) {
      if (accountExists.get(accountId) === null) {
        return false;
      }
      (mode === "replace" ? replace : merge)(accountId, usageWindows(info), at);
      return true;
    },
    windows(accountId) {
      return usageOf.all(accountId).map(
        (row): AccountUsage => ({
          window: row.window,
          utilization: row.utilization,
          resetsAt: row.resets_at,
          status: row.status,
          observedAt: row.observed_at,
        }),
      );
    },
    measuredAt,
    measureError(accountId) {
      const probe = probeOf.get(accountId);
      if (probe === null || probe.failed_at === null || probe.error === null) {
        return null;
      }
      const measured = measuredAt(accountId);
      return measured === null || probe.failed_at > measured
        ? { at: probe.failed_at, message: probe.error, reason: parseReason(probe.reason) }
        : null;
    },
    lastAttempt(accountId) {
      return probeOf.get(accountId)?.attempted_at ?? null;
    },
    attempted(accountId, at) {
      putAttempt.run(accountId, at);
    },
    succeeded(accountId, grantId) {
      putSuccess.run(grantId, accountId);
    },
    failed(accountId, grantId, message, reason, at) {
      putFailure.run(at, message, JSON.stringify(reason), grantId, accountId);
    },
  };
}
