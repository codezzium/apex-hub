import { expect, test } from "bun:test";
import type { Account, AccountList, AccountUsage } from "@apex-hub/protocol";
import { ACCOUNTS_STRINGS } from "@apex-hub/web-accounts";
import { CHAT_STRINGS } from "@apex-hub/web-chat";
import { createI18n, LOCALES } from "@apex-hub/web-kit";
import { usageLine } from "./usage-line";

const NOW = 1_800_000_000_000;
const HOUR = 3_600_000;

const i18nFor = (locale: "en" | "tr") => {
  const value = createI18n(locale);
  for (const l of LOCALES) {
    value.add("accounts", l, ACCOUNTS_STRINGS[l]);
    value.add("chat", l, CHAT_STRINGS[l]);
  }
  return value;
};
const tr = i18nFor("tr");
const en = i18nFor("en");

const usage = (
  window: string,
  utilization: number | null,
  more: Partial<AccountUsage> = {},
): AccountUsage => ({
  window,
  utilization,
  resetsAt: NOW + 2 * HOUR,
  status: "allowed",
  observedAt: NOW,
  ...more,
});
const list = (rows: readonly AccountUsage[]): AccountList => {
  const account: Account = {
    id: "a1",
    label: "Work",
    email: null,
    plan: null,
    position: 0,
    limitedUntil: null,
    limitedWindow: null,
    createdAt: 1,
    copies: [],
    usage: [...rows],
    measuredAt: NOW,
    measureError: null,
  };
  return { accounts: [account], soleGrants: [], probeEveryMs: null };
};

test("the line names each window with its share, and the tip says when it starts again", () => {
  const both = list([usage("seven_day", 0.14, { resetsAt: NOW + 72 * HOUR }), usage("five_hour", 0.42)]);
  expect(usageLine(tr, both, "a1", NOW)).toEqual({
    text: "5 saat %42 · 7 gün %14",
    title: "5 saat %42, 2 sa sonra sıfırlanır · 7 gün %14, 3 gün sonra sıfırlanır",
    level: "ok",
    windows: [
      { key: "five_hour", label: "5 saat", percent: 42, level: "ok", note: "2 sa sonra sıfırlanır" },
      { key: "seven_day", label: "7 gün", percent: 14, level: "ok", note: "3 gün sonra sıfırlanır" },
    ],
  });
  expect(usageLine(en, both, "a1", NOW)?.text).toBe("5 hours 42% · 7 days 14%");
});

test("a window near its end gives the line its colour, also one that is not shown otherwise", () => {
  const near = list([
    usage("five_hour", 0.76),
    usage("seven_day_opus", 0.95),
    usage("seven_day_sonnet", 0.1),
  ]);
  expect(usageLine(tr, near, "a1", NOW)).toMatchObject({
    text: "5 saat %76 · 7 gün · Opus %95",
    level: "bad",
  });
  expect(usageLine(tr, list([usage("five_hour", 0.8)]), "a1", NOW)?.level).toBe("warn");
});

test("there is no line without a known account, a share, or a window that still runs", () => {
  const known = list([usage("five_hour", 0.42)]);
  expect(usageLine(tr, known, null, NOW)).toBeNull();
  expect(usageLine(tr, known, "a2", NOW)).toBeNull();
  expect(usageLine(tr, null, "a1", NOW)).toBeNull();
  expect(usageLine(tr, list([]), "a1", NOW)).toBeNull();
  expect(usageLine(tr, list([usage("five_hour", null)]), "a1", NOW)).toBeNull();
  expect(usageLine(tr, list([usage("five_hour", 0.9, { resetsAt: NOW - 1 })]), "a1", NOW)).toBeNull();
});
