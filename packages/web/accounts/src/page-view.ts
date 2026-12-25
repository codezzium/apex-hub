import type { I18n } from "@apex-hub/web-kit";
import type { AccountRow, Tag } from "./view";

export type Filter = "" | Tag;
export type PageItem = number | { readonly after: number };

export const FILTERS: readonly Filter[] = ["", "hot", "failed", "expiring"];
export const PAGE_SIZE = 15;

export function matches(row: AccountRow, filter: Filter, query: string, locale: string): boolean {
  if (filter !== "" && !row.tags.has(filter)) {
    return false;
  }
  const needle = query.trim().toLocaleLowerCase(locale);
  if (needle === "") {
    return true;
  }
  return [row.account.label, row.account.email ?? ""].some((text) =>
    text.toLocaleLowerCase(locale).includes(needle),
  );
}

export function pageItems(count: number, current: number): PageItem[] {
  if (count <= 9) {
    return Array.from({ length: count }, (_, index) => index + 1);
  }
  const keep = [...new Set([1, current - 1, current, current + 1, count])]
    .filter((page) => page >= 1 && page <= count)
    .sort((a, b) => a - b);
  const items: PageItem[] = [];
  let previous = 0;
  for (const page of keep) {
    if (page - previous > 1) {
      items.push({ after: previous });
    }
    items.push(page);
    previous = page;
  }
  return items;
}

export function intervalText(i18n: I18n, ms: number): string {
  const minutes = ms / 60_000;
  if (minutes < 1) {
    const n = Math.max(1, Math.round(minutes * 60));
    return i18n.t(n === 1 ? "accounts.every.second.one" : "accounts.every.second.other", { n });
  }
  if (Number.isInteger(minutes)) {
    return i18n.t(minutes === 1 ? "accounts.every.minute.one" : "accounts.every.minute.other", {
      n: minutes,
    });
  }
  return i18n.t("accounts.every.minute.other", {
    n: new Intl.NumberFormat(i18n.locale, { maximumFractionDigits: 1 }).format(minutes),
  });
}

export function resetMoment(i18n: I18n, at: number): string {
  return new Intl.DateTimeFormat(i18n.locale, {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(new Date(at));
}

export function endDay(i18n: I18n, at: number): string {
  return new Intl.DateTimeFormat(
    i18n.locale,
    i18n.locale === "tr" ? { day: "2-digit", month: "2-digit", year: "numeric" } : { dateStyle: "medium" },
  ).format(new Date(at));
}
