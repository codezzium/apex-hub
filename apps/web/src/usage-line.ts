import type { AccountList } from "@apex-hub/protocol";
import { type Level, orderedUsage, windowView } from "@apex-hub/web-accounts";
import type { ChatLimits } from "@apex-hub/web-chat";
import type { I18n } from "@apex-hub/web-kit";

const ALWAYS_SHOWN: ReadonlySet<string> = new Set(["five_hour", "seven_day"]);
const RANK: Readonly<Record<Level, number>> = { unknown: 0, ok: 0, warn: 1, bad: 2 };

const LEVELS = ["ok", "warn", "bad"] as const;

export function usageLine(
  i18n: I18n,
  list: AccountList | null,
  active: string | null,
  now: number,
): ChatLimits | null {
  const account = active === null ? undefined : list?.accounts.find(({ id }) => id === active);
  const shown = orderedUsage(account?.usage ?? [])
    .map((usage) => windowView(i18n, usage, now))
    .flatMap((window) =>
      window.percent !== null && (ALWAYS_SHOWN.has(window.key) || RANK[window.level] > 0)
        ? [{ ...window, percent: window.percent }]
        : [],
    );
  if (shown.length === 0) {
    return null;
  }
  const part = ({ label, percent }: { readonly label: string; readonly percent: number }): string =>
    i18n.t("chat.limits.part", { window: label, percent });
  const top = Math.max(...shown.map(({ level }) => RANK[level]));
  return {
    text: shown.map(part).join(" · "),
    title: shown
      .map((window) => (window.note === null ? part(window) : `${part(window)}, ${window.note}`))
      .join(" · "),
    level: LEVELS[top] ?? "ok",
    windows: shown.map(({ key, label, percent, level, note }) => ({
      key,
      label,
      percent,
      level: LEVELS[RANK[level]] ?? "ok",
      note,
    })),
  };
}
