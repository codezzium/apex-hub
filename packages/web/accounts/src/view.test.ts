import { describe, expect, test } from "bun:test";
import { createI18n, LOCALES } from "@apex-hub/web-kit";
import { ACCOUNTS_PAGE_STRINGS } from "./page-strings";
import { intervalText, pageItems } from "./page-view";
import { ACCOUNTS_STRINGS } from "./strings";
import { DAY_MS, initials, lifetime, orderedUsage, span, windowView } from "./view";

const i18nFor = (locale: "en" | "tr") => {
  const value = createI18n(locale);
  for (const l of LOCALES) {
    value.add("accounts", l, ACCOUNTS_STRINGS[l]);
    value.add("accounts", l, ACCOUNTS_PAGE_STRINGS[l]);
  }
  return value;
};

const tr = i18nFor("tr");
const en = i18nFor("en");
const MIN = 60_000;
const HOUR = 60 * MIN;

describe("account view helpers", () => {
  test("spans read like the old page in both languages", () => {
    expect([0, 30_000, 59 * MIN].map((ms) => span(tr, ms))).toEqual(["1 dk", "1 dk", "59 dk"]);
    expect([HOUR, HOUR + 5 * MIN, 23 * HOUR + 59 * MIN].map((ms) => span(tr, ms))).toEqual([
      "1 sa",
      "1 sa 5 dk",
      "23 sa 59 dk",
    ]);
    expect([DAY_MS, DAY_MS + 3 * HOUR, 2 * DAY_MS].map((ms) => span(en, ms))).toEqual([
      "1 day",
      "1 day 3 h",
      "2 days",
    ]);
    expect(span(tr, -5000)).toBe("1 dk");
  });

  test("a window's level comes from its status first, then from 75 and 90 percent", () => {
    const now = 1_000_000;
    const at = (utilization: number | null, status = "allowed") =>
      windowView(
        tr,
        { window: "five_hour", utilization, resetsAt: now + HOUR, status, observedAt: now },
        now,
      );
    expect(
      [at(0.74), at(0.75), at(0.9), at(0.1, "allowed_warning"), at(0.1, "rejected"), at(null)].map(
        (w) => w.level,
      ),
    ).toEqual(["ok", "warn", "bad", "warn", "bad", "unknown"]);
    expect([at(1.04).percent, at(1.04).bar, at(-0.2).bar]).toEqual([104, 100, 0]);
    expect(at(0.5).note).toBe("1 sa sonra sıfırlanır");
    const passed = windowView(
      tr,
      { window: "seven_day", utilization: 0.9, resetsAt: now, status: "rejected", observedAt: now },
      now,
    );
    expect([passed.percent, passed.level, passed.note]).toEqual([
      null,
      "unknown",
      "sıfırlandı, yeni ölçüm bekleniyor",
    ]);
    expect(
      windowView(
        en,
        { window: "seven_day_xyz", utilization: 0.2, resetsAt: null, status: "allowed", observedAt: now },
        now,
      ).label,
    ).toBe("seven day xyz");
  });

  test("windows keep the old order, and a figure older than the newest measurement says when it was measured", () => {
    const row = (window: string, observedAt: number) => ({
      window,
      utilization: 0.1,
      resetsAt: null,
      status: "allowed",
      observedAt,
    });
    expect(
      orderedUsage([row("zeta", 1), row("seven_day_opus", 1), row("five_hour", 1), row("seven_day", 1)]).map(
        (item) => item.window,
      ),
    ).toEqual(["five_hour", "seven_day", "seven_day_opus", "zeta"]);
    const now = 10 * HOUR;
    const old = windowView(
      tr,
      {
        window: "five_hour",
        utilization: 0.6,
        resetsAt: now + HOUR,
        status: "allowed",
        observedAt: now - 2 * HOUR,
      },
      now,
      now - MIN,
    );
    expect([old.percent, old.note]).toEqual([60, "1 sa sonra sıfırlanır · 2 sa önce ölçüldü"]);
    const fresh = windowView(
      tr,
      { window: "seven_day", utilization: 0.2, resetsAt: null, status: "allowed", observedAt: now - MIN },
      now,
      now - MIN,
    );
    expect(fresh.note).toBeNull();
  });

  test("initials, token life, pages and the poll interval text", () => {
    expect([initials("iş hesabı"), initials("İş Hesabı"), initials("  "), initials("Solo")]).toEqual([
      "IH",
      "İH",
      "?",
      "S",
    ]);
    const created = 0;
    expect([
      lifetime(created, 300 * DAY_MS).level,
      lifetime(created, 340 * DAY_MS).level,
      lifetime(created, 360 * DAY_MS).level,
    ]).toEqual(["ok", "warn", "bad"]);
    expect(lifetime(created, 365 * DAY_MS).days).toBe(0);
    expect(lifetime(1000, 0).days).toBe(365);
    const pages = (count: number, current: number) =>
      pageItems(count, current).map((item) => (typeof item === "number" ? item : `…${item.after}`));
    expect(pages(3, 1)).toEqual([1, 2, 3]);
    expect(pages(12, 1)).toEqual([1, 2, "…2", 12]);
    expect(pages(12, 6)).toEqual([1, "…1", 5, 6, 7, "…7", 12]);
    expect(pages(12, 12)).toEqual([1, "…1", 11, 12]);
    expect([
      intervalText(tr, 10 * MIN),
      intervalText(en, MIN),
      intervalText(en, 30_000),
      intervalText(tr, 90_000),
    ]).toEqual(["10 dakikada bir", "every 1 minute", "every 30 seconds", "1,5 dakikada bir"]);
  });
});
