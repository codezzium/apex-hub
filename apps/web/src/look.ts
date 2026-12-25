import { type Language, LanguageSchema, type Theme, ThemeSchema } from "@apex-hub/protocol";
import { type Locale, pickLocale } from "@apex-hub/web-kit";

export interface Look {
  readonly theme: Theme;
  readonly language: Language;
}

export interface Appearance {
  locale(language: Language): Locale;
  apply(look: Look): void;
}

export interface Watched {
  readonly matches: boolean;
  addEventListener(type: "change", listener: () => void): void;
}

const LOOK_KEY = "apex.look.v1";

export function readLook(storage: Pick<Storage, "getItem">): Look {
  let stored: unknown = null;
  try {
    stored = JSON.parse(storage.getItem(LOOK_KEY) ?? "null");
  } catch {
    stored = null;
  }
  const field = (name: string): unknown =>
    typeof stored === "object" && stored !== null ? Reflect.get(stored, name) : undefined;
  return {
    theme: ThemeSchema.catch("system").parse(field("theme")),
    language: LanguageSchema.catch("system").parse(field("language")),
  };
}

export function localeFor(language: Language, system: readonly string[]): Locale {
  return language === "system" ? pickLocale(system) : language;
}

export function browserAppearance({
  root,
  dark,
  storage,
  systemLanguages,
  systemTheme,
}: {
  readonly root: HTMLElement;
  readonly dark: Watched;
  readonly storage: Pick<Storage, "setItem">;
  readonly systemLanguages: readonly string[];
  readonly systemTheme: "light" | "dark" | null;
}): Appearance {
  let theme: Theme = "system";
  const paint = (): void => {
    const shown = theme === "system" ? (systemTheme ?? (dark.matches ? "dark" : "light")) : theme;
    root.classList.toggle("dark", shown === "dark");
  };
  dark.addEventListener("change", paint);
  return {
    locale: (language) => localeFor(language, systemLanguages),
    apply(look) {
      theme = look.theme;
      paint();
      root.lang = localeFor(look.language, systemLanguages);
      try {
        storage.setItem(LOOK_KEY, JSON.stringify({ theme: look.theme, language: look.language }));
      } catch {
        return;
      }
    },
  };
}
