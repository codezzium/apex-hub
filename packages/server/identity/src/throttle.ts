import { refuse } from "@apex-hub/protocol";

const BLOCK_BASE_MS = 30_000;
const BLOCK_MAX_MS = 15 * 60_000;
const MAX_ENTRIES = 20_000;
const KEPT_ENTRIES = 18_000;
const HARD_ENTRIES = 60_000;

export function budgetKey(name: string, client: string | null): string {
  return `${client ?? "*"} ${name}`;
}

export function clientBudgetKey(client: string): string {
  return `every:${client}`;
}

export interface Budget {
  readonly key: string;
  readonly free: number;
  readonly forgiveMs: number;
}

export interface Attempt {
  passed(): void;
}

export interface Throttle {
  begin(budgets: readonly Budget[]): Attempt;
  forget(name: string): void;
  readonly size: number;
}

interface Entry {
  failures: number;
  countedAt: number;
  blockedUntil: number;
  forgiveMs: number;
}

export function createThrottle(now: () => number): Throttle {
  const entries = new Map<string, Entry>();

  const settle = (key: string): Entry | null => {
    const entry = entries.get(key);
    if (entry === undefined) {
      return null;
    }
    const at = now();
    const forgiven = Math.floor((at - entry.countedAt) / entry.forgiveMs);
    if (forgiven > 0) {
      entry.failures = Math.max(0, entry.failures - forgiven);
      entry.countedAt += forgiven * entry.forgiveMs;
    }
    if (entry.failures <= 0 && entry.blockedUntil <= at) {
      entries.delete(key);
      return null;
    }
    return entry;
  };

  const count = (budget: Budget): void => {
    const at = now();
    const entry = settle(budget.key) ?? {
      failures: 0,
      countedAt: at,
      blockedUntil: 0,
      forgiveMs: budget.forgiveMs,
    };
    entry.failures += 1;
    if (entry.failures >= budget.free) {
      entry.blockedUntil = at + Math.min(BLOCK_MAX_MS, BLOCK_BASE_MS * 2 ** (entry.failures - budget.free));
    }
    entries.delete(budget.key);
    entries.set(budget.key, entry);
  };

  const trim = (): void => {
    if (entries.size <= MAX_ENTRIES) {
      return;
    }
    const at = now();
    for (const key of [...entries.keys()]) {
      const entry = settle(key);
      if (entry !== null && entry.failures <= 1 && entry.blockedUntil <= at && entries.size > KEPT_ENTRIES) {
        entries.delete(key);
      }
    }
    if (entries.size > HARD_ENTRIES) {
      for (const key of entries.keys()) {
        if (entries.size <= MAX_ENTRIES) {
          return;
        }
        entries.delete(key);
      }
    }
  };

  return {
    begin(budgets) {
      const at = now();
      for (const { key } of budgets) {
        const entry = settle(key);
        if (entry !== null && entry.blockedUntil > at) {
          throw refuse("too_many_tries", { seconds: Math.ceil((entry.blockedUntil - at) / 1000) });
        }
      }
      for (const budget of budgets) {
        count(budget);
      }
      trim();
      return {
        passed() {
          for (const [index, { key, free }] of budgets.entries()) {
            const entry = entries.get(key);
            if (entry === undefined) {
              continue;
            }
            entry.failures = index === 0 ? 0 : entry.failures - 1;
            if (entry.failures < free) {
              entry.blockedUntil = 0;
            }
            settle(key);
          }
        },
      };
    },
    forget(name) {
      for (const key of [...entries.keys()]) {
        if (key.includes(" ") && key.slice(key.indexOf(" ") + 1) === name) {
          entries.delete(key);
        }
      }
    },
    get size() {
      return entries.size;
    },
  };
}
