import { type ServiceKey, serviceKey } from "@apex-hub/server-kernel";

const FULL = 40_000;
const REFILL_PER_MS = 2;
const COST_CHARS = 2048;
export const READ_AHEAD_COST = 2000;

export interface HistoryBudget {
  spend(person: string, cost: number): boolean;
}

export const HISTORY_BUDGET: ServiceKey<HistoryBudget> = serviceKey<HistoryBudget>("journal", "budget");

export const historyCost = (rows: number, chars: number): number => rows + Math.ceil(chars / COST_CHARS);

export function createHistoryBudget(now: () => number = Date.now): HistoryBudget {
  const people = new Map<string, { left: number; at: number }>();
  return {
    spend(person, cost) {
      const at = now();
      const budget = people.get(person) ?? { left: FULL, at };
      const refilled = Math.min(FULL, budget.left + (at - budget.at) * REFILL_PER_MS);
      budget.left = Math.min(FULL, refilled - cost);
      budget.at = at;
      people.set(person, budget);
      return budget.left >= 0;
    },
  };
}
