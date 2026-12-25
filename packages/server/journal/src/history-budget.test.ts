import { expect, test } from "bun:test";
import { createHistoryBudget, READ_AHEAD_COST } from "./history-budget";

test("reads that are under way count before they are done, and what was put aside comes back", () => {
  const budget = createHistoryBudget(() => 1000);
  let open = 0;
  while (budget.spend("ayse", READ_AHEAD_COST)) {
    open += 1;
  }
  expect(open).toBe(20);
  expect(budget.spend("mert", 1)).toBe(true);
  for (let at = 0; at <= open; at++) {
    budget.spend("ayse", -READ_AHEAD_COST);
  }
  expect(budget.spend("ayse", 40_000)).toBe(true);
  expect(budget.spend("ayse", 1)).toBe(false);
  budget.spend("ayse", -1_000_000);
  expect(budget.spend("ayse", 40_001)).toBe(false);
});
