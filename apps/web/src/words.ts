import type { Catalog, I18n, Locale } from "@apex-hub/web-kit";
import { useEffect, useState } from "react";

const WORDS: Readonly<Record<Locale, () => Promise<Catalog>>> = {
  en: () => import("@apex-hub/web-chat/words/en").then(({ CHAT_EN }) => CHAT_EN),
  tr: () => import("@apex-hub/web-chat/words/tr").then(({ CHAT_TR }) => CHAT_TR),
};
const KNOWN = "chat.status.ready";

export function warmLanguage(locale: Locale): void {
  WORDS[locale]().catch(() => undefined);
}

export async function loadLanguage(i18n: I18n, locale: Locale): Promise<void> {
  if (i18n.has(KNOWN, locale)) {
    return;
  }
  const catalog = await WORDS[locale]();
  if (!i18n.has(KNOWN, locale)) {
    i18n.add("chat", locale, catalog);
  }
}

export function useLanguage(i18n: I18n, wanted: Locale, onFailed: () => void): Locale {
  const [shown, setShown] = useState(i18n.has(KNOWN, wanted) ? wanted : i18n.locale);
  useEffect(() => {
    if (shown === wanted) {
      return;
    }
    let current = true;
    loadLanguage(i18n, wanted).then(
      () => (current ? setShown(wanted) : undefined),
      () => (current ? onFailed() : undefined),
    );
    return () => {
      current = false;
    };
  }, [i18n, wanted, shown, onFailed]);
  return i18n.has(KNOWN, wanted) ? wanted : shown;
}
