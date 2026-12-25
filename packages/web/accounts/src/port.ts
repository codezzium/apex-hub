import type { AccountLogin, AccountRemoval } from "@apex-hub/protocol";

export interface AddAccountInput {
  readonly label?: string;
  readonly grantIds?: readonly string[];
}

export interface AccountsPort {
  addToken(token: string, input: AddAccountInput): Promise<{ readonly id: string }>;
  loginStart(grantId: string, input: AddAccountInput): Promise<AccountLogin>;
  loginState(loginId: string): Promise<AccountLogin>;
  loginCode(loginId: string, code: string): Promise<AccountLogin>;
  loginCancel(loginId: string): Promise<AccountLogin>;
  removeAccount(accountId: string): Promise<AccountRemoval>;
  reorderAccounts(accountIds: readonly string[]): Promise<void>;
  setCopies(accountId: string, grantIds: readonly string[]): Promise<void>;
}
