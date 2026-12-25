import type { Account, AccountUsage } from "@apex-hub/protocol";
import { type I18n, type Problem, type ProblemReason, reasonText } from "@apex-hub/web-kit";

export type Level = "ok" | "warn" | "bad" | "unknown";
export type Tag = "hot" | "failed" | "expiring";

export const DAY_MS = 86_400_000;
export const TOKEN_LIFE_MS = 365 * DAY_MS;
const STALE_MS = 60_000;
const WINDOW_ORDER: readonly string[] = ["five_hour", "seven_day", "seven_day_opus", "seven_day_sonnet"];

export interface WindowView {
  readonly key: string;
  readonly label: string;
  readonly percent: number | null;
  readonly bar: number;
  readonly level: Level;
  readonly note: string | null;
}

export interface Lifetime {
  readonly days: number;
  readonly endsAt: number;
  readonly level: "ok" | "warn" | "bad";
}

export interface AccountRow {
  readonly account: Account;
  readonly rank: number;
  readonly initials: string;
  readonly hint: string | null;
  readonly fiveHour: WindowView | null;
  readonly sevenDay: WindowView | null;
  readonly extras: readonly WindowView[];
  readonly measured: boolean;
  readonly measuredAt: number | null;
  readonly problem: Problem | null;
  readonly lifetime: Lifetime;
  readonly expired: boolean;
  readonly blockedUntil: number | null;
  readonly tags: ReadonlySet<Tag>;
}

export interface Summary {
  readonly total: number;
  readonly hot: number;
  readonly failed: number;
  readonly expiring: number;
}

export function span(i18n: I18n, ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (seconds < 3600) {
    return i18n.t("accounts.span.m", { m: Math.max(1, Math.floor(seconds / 60)) });
  }
  if (seconds < 86_400) {
    const h = Math.floor(seconds / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    return m === 0 ? i18n.t("accounts.span.h", { h }) : i18n.t("accounts.span.hm", { h, m });
  }
  const d = Math.floor(seconds / 86_400);
  const h = Math.floor((seconds % 86_400) / 3600);
  const unit = d === 1 ? "one" : "other";
  return h === 0 ? i18n.t(`accounts.span.d.${unit}`, { d }) : i18n.t(`accounts.span.dh.${unit}`, { d, h });
}

export function windowLabel(i18n: I18n, key: string): string {
  const id = `accounts.window.${key}`;
  return i18n.has(id) ? i18n.t(id) : key.replaceAll("_", " ");
}

function levelOf(status: string, percent: number | null): Level {
  if (status === "rejected" || (percent !== null && percent >= 90)) {
    return "bad";
  }
  if (status === "allowed_warning" || (percent !== null && percent >= 75)) {
    return "warn";
  }
  return percent === null ? "unknown" : "ok";
}

export function windowView(
  i18n: I18n,
  usage: AccountUsage,
  now: number,
  newest = usage.observedAt,
): WindowView {
  const label = windowLabel(i18n, usage.window);
  if (usage.resetsAt !== null && usage.resetsAt <= now) {
    return {
      key: usage.window,
      label,
      percent: null,
      bar: 0,
      level: "unknown",
      note: i18n.t("accounts.meter.reset"),
    };
  }
  const percent = usage.utilization === null ? null : Math.round(usage.utilization * 100);
  const parts: string[] = [];
  if (usage.resetsAt !== null) {
    parts.push(i18n.t("accounts.meter.resets", { time: span(i18n, usage.resetsAt - now) }));
  }
  if (newest - usage.observedAt > STALE_MS) {
    parts.push(i18n.t("accounts.meter.seen", { time: span(i18n, now - usage.observedAt) }));
  }
  return {
    key: usage.window,
    label,
    percent,
    bar: Math.min(100, Math.max(0, percent ?? 0)),
    level: levelOf(usage.status, percent),
    note: parts.length === 0 ? null : parts.join(" · "),
  };
}

function windowRank(key: string): number {
  const index = WINDOW_ORDER.indexOf(key);
  return index === -1 ? WINDOW_ORDER.length : index;
}

export function orderedUsage(usage: readonly AccountUsage[]): AccountUsage[] {
  return [...usage].sort(
    (a, b) => windowRank(a.window) - windowRank(b.window) || a.window.localeCompare(b.window),
  );
}

export function initials(label: string): string {
  const letters = label
    .trim()
    .split(/\s+/)
    .filter((word) => word !== "")
    .slice(0, 2)
    .map((word) => word.charAt(0).toUpperCase());
  return letters.length === 0 ? "?" : letters.join("");
}

export function lifetime(createdAt: number, now: number): Lifetime {
  const endsAt = createdAt + TOKEN_LIFE_MS;
  const days = Math.ceil((endsAt - Math.max(now, createdAt)) / DAY_MS);
  return { days, endsAt, level: days <= 7 ? "bad" : days <= 30 ? "warn" : "ok" };
}

function planName(plan: string): string {
  return plan.charAt(0).toUpperCase() + plan.slice(1);
}

function hintOf(account: Account): string | null {
  const parts: string[] = [];
  if (account.email !== null && account.email !== account.label) {
    parts.push(account.email);
  }
  if (account.plan !== null && account.plan !== "") {
    parts.push(planName(account.plan));
  }
  return parts.length === 0 ? null : parts.join(" · ");
}

function measureProblem(i18n: I18n, reason: ProblemReason | undefined): Problem {
  return reason === undefined ? { why: i18n.t("accounts.measured.unknown") } : reasonText(i18n, reason);
}

const TOKEN_REFUSED: ReadonlySet<string | undefined> = new Set([
  "measure_token_refused",
  "measure_no_token",
  "account_refused",
]);

export function isRefusedAccount({ measureError, measuredAt }: Account): boolean {
  return (
    measureError !== null &&
    (measuredAt === null || measureError.at > measuredAt) &&
    TOKEN_REFUSED.has(measureError.reason?.problem)
  );
}

export function accountRow(i18n: I18n, account: Account, rank: number, now: number): AccountRow {
  const measuredAt =
    account.measuredAt ??
    (account.usage.length === 0 ? null : Math.max(...account.usage.map((usage) => usage.observedAt)));
  const windows = orderedUsage(account.usage).map((usage) =>
    windowView(i18n, usage, now, measuredAt ?? usage.observedAt),
  );
  const problem =
    account.measureError !== null && (measuredAt === null || account.measureError.at > measuredAt)
      ? measureProblem(i18n, account.measureError.reason)
      : null;
  const life = lifetime(account.createdAt, now);
  const tags = new Set<Tag>();
  if (windows.some((window) => window.level === "warn" || window.level === "bad")) {
    tags.add("hot");
  }
  if (problem !== null) {
    tags.add("failed");
  }
  if (life.level !== "ok") {
    tags.add("expiring");
  }
  return {
    account,
    rank,
    initials: initials(account.label),
    hint: hintOf(account),
    fiveHour: windows.find((window) => window.key === "five_hour") ?? null,
    sevenDay: windows.find((window) => window.key === "seven_day") ?? null,
    extras: windows.filter((window) => window.key !== "five_hour" && window.key !== "seven_day"),
    measured: account.usage.length > 0,
    measuredAt,
    problem,
    lifetime: life,
    expired: life.days <= 0,
    blockedUntil: account.limitedUntil !== null && account.limitedUntil > now ? account.limitedUntil : null,
    tags,
  };
}

export function accountRows(i18n: I18n, accounts: readonly Account[], now: number): AccountRow[] {
  return accounts.map((account, index) => accountRow(i18n, account, index + 1, now));
}

export function summarize(rows: readonly AccountRow[]): Summary {
  return {
    total: rows.length,
    hot: rows.filter((row) => row.tags.has("hot")).length,
    failed: rows.filter((row) => row.tags.has("failed")).length,
    expiring: rows.filter((row) => row.tags.has("expiring")).length,
  };
}
