import { describe, expect, test } from "bun:test";
import { createI18n, pickLocale } from "./i18n";

describe("i18n", () => {
  test("translates with fallback to English and then to the key", () => {
    const i18n = createI18n("tr");
    i18n.add("chat", "en", { "chat.send": "Send", "chat.only-en": "Only English" });
    i18n.add("chat", "tr", { "chat.send": "Gönder" });
    expect(i18n.t("chat.send")).toBe("Gönder");
    expect(i18n.t("chat.only-en")).toBe("Only English");
    expect(i18n.t("chat.unknown")).toBe("chat.unknown");
    expect(i18n.missing("tr")).toEqual(["chat.only-en"]);
    expect(i18n.missing("en")).toEqual([]);
  });

  test("fills named parameters and keeps unknown ones visible", () => {
    const i18n = createI18n("tr");
    i18n.add("chat", "tr", { "chat.turns": "{count} tur, {user} için; {missing} kalır" });
    expect(i18n.t("chat.turns", { count: 3, user: "Işıl Çağrı Öztürk" })).toBe(
      "3 tur, Işıl Çağrı Öztürk için; {missing} kalır",
    );
  });

  test("keeps Turkish letters intact", () => {
    const i18n = createI18n("tr");
    const text = "İstanbul ışığı, ğ ü ş ö ç Ç Ğ İ Ö Ş Ü ı";
    i18n.add("kit", "tr", { "kit.sample": text });
    expect(i18n.t("kit.sample")).toBe(text);
  });

  test("modules may only add their own keys, once", () => {
    const i18n = createI18n("en");
    expect(() => i18n.add("chat", "en", { "sidebar.title": "x" })).toThrow(
      'may only add strings named "chat.*"',
    );
    i18n.add("chat", "en", { "chat.a": "A" });
    expect(() => i18n.add("chat", "en", { "chat.a": "B" })).toThrow('string "chat.a" is already defined');
    expect(i18n.has("chat.a")).toBe(true);
    expect(i18n.has("chat.a", "tr")).toBe(false);
  });

  test("picks the first supported browser language", () => {
    expect(pickLocale(["tr-TR", "en-US"])).toBe("tr");
    expect(pickLocale(["de-DE", "TR"])).toBe("tr");
    expect(pickLocale(["de-DE"])).toBe("en");
    expect(pickLocale([])).toBe("en");
  });

  test("another language reads the same strings, including ones added later", () => {
    const i18n = createI18n("en");
    i18n.add("chat", "en", { "chat.hi": "Hello" });
    i18n.add("chat", "tr", { "chat.hi": "Merhaba" });
    const turkish = i18n.as("tr");
    expect(turkish.locale).toBe("tr");
    expect(turkish.t("chat.hi")).toBe("Merhaba");
    expect(i18n.t("chat.hi")).toBe("Hello");
    expect(i18n.as("tr")).toBe(turkish);
    expect(turkish.as("en")).toBe(i18n);
    turkish.add("chat", "en", { "chat.bye": "Bye" });
    expect(turkish.t("chat.bye")).toBe("Bye");
    expect(i18n.t("chat.bye")).toBe("Bye");
  });
});
