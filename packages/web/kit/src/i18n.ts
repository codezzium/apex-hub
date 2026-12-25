import { PROBLEM_STRINGS } from "./problems";

export const LOCALES = ["en", "tr"] as const;
export type Locale = (typeof LOCALES)[number];
export const FALLBACK_LOCALE: Locale = "en";

export type Catalog = Readonly<Record<string, string>>;
export type Params = Readonly<Record<string, string | number>>;

export interface I18n {
  readonly locale: Locale;
  add(owner: string, locale: Locale, catalog: Catalog): void;
  t(key: string, params?: Params): string;
  has(key: string, locale?: Locale): boolean;
  missing(locale: Locale): readonly string[];
  as(locale: Locale): I18n;
}

export function isLocale(value: string): value is Locale {
  return (LOCALES as readonly string[]).includes(value);
}

export function pickLocale(preferred: readonly string[]): Locale {
  for (const tag of preferred) {
    const base = tag.toLowerCase().split("-")[0] ?? "";
    if (isLocale(base)) {
      return base;
    }
  }
  return FALLBACK_LOCALE;
}

function interpolate(text: string, params: Params | undefined): string {
  if (params === undefined) {
    return text;
  }
  return text.replace(/\{([a-zA-Z0-9_]+)\}/g, (whole, name: string) =>
    Object.hasOwn(params, name) ? String(params[name]) : whole,
  );
}

export function createI18n(locale: Locale): I18n {
  const catalogs = new Map<Locale, Map<string, string>>(
    LOCALES.map((l) => [l, new Map(Object.entries(PROBLEM_STRINGS[l]))]),
  );
  const table = (l: Locale): Map<string, string> => {
    const found = catalogs.get(l);
    if (found === undefined) {
      throw new Error(`unknown locale "${l}"`);
    }
    return found;
  };
  const views = new Map<Locale, I18n>();
  const view = (current: Locale): I18n => {
    const known = views.get(current);
    if (known !== undefined) {
      return known;
    }
    const made: I18n = {
      locale: current,
      add(owner, l, catalog) {
        const target = table(l);
        for (const [key, value] of Object.entries(catalog)) {
          if (!key.startsWith(`${owner}.`)) {
            throw new Error(`module "${owner}" may only add strings named "${owner}.*", got "${key}"`);
          }
          if (target.has(key)) {
            throw new Error(`string "${key}" is already defined for "${l}"`);
          }
          target.set(key, value);
        }
      },
      t(key, params) {
        const text = table(current).get(key) ?? table(FALLBACK_LOCALE).get(key) ?? key;
        return interpolate(text, params);
      },
      has(key, l = current) {
        return table(l).has(key);
      },
      missing(l) {
        const target = table(l);
        return [...table(FALLBACK_LOCALE).keys()].filter((key) => !target.has(key)).sort();
      },
      as: view,
    };
    views.set(current, made);
    return made;
  };
  return view(locale);
}
