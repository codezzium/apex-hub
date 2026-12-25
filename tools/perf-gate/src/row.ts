import type budgets from "./budgets.json";

export type Budget = keyof typeof budgets;

export interface Row {
  readonly scenario: string;
  readonly name: string;
  readonly value: number;
  readonly unit: string;
  readonly budget?: Budget;
  readonly reportOnly?: boolean;
}
