import type { Catalog, I18n, Locale, Params } from "./i18n";

export type ProblemWords = readonly [why: string, next?: string];

export type EagerProblem =
  | "hub_away"
  | "link_dropped"
  | "not_kept"
  | "hub_broken"
  | "database_away"
  | "unexpected";

type EagerWords = Readonly<Record<EagerProblem | `code.${string}`, ProblemWords>>;

const en: EagerWords = {
  hub_away: ["There is no connection to the hub.", "Try again in a moment."],
  link_dropped: [
    "The connection to the hub broke while this was on its way.",
    "It may have been done. Look first, then do it again if needed.",
  ],
  not_kept: [
    "There is no connection to the hub, and this browser has no room to keep the message.",
    "Your text is back in the box. Send it when the connection is back.",
  ],
  hub_broken: [
    "Something else answered instead of the hub.",
    "The hub may be restarting. Try again in a minute.",
  ],
  database_away: [
    "The hub cannot reach its database, so it may not have been saved.",
    "Try again in a moment. If it stays, whoever runs the hub has to start the database.",
  ],
  unexpected: ["Something went wrong in the hub.", "Try again. If it stays, look at the hub's log."],
  "code.unauthorized": ["You are signed out.", "Sign in again."],
  "code.forbidden": ["You may not do this.", "Ask the owner of the team or an admin of the hub."],
  "code.not_found": ["This no longer exists.", "It was removed meanwhile. Reload the page."],
  "code.invalid": ["The hub did not accept what was sent.", "Check what you wrote and try again."],
  "code.conflict": [
    "Something changed meanwhile, so this does not fit any more.",
    "Reload the page and look again.",
  ],
  "code.machine_offline": ["The machine cannot be reached.", "Check that it is on, then try again."],
  "code.delivery_failed": ["The connection broke while this was on its way.", "Try again in a moment."],
  "code.already_answered": ["This was already answered."],
  "code.limit_waiting": [
    "The Claude account is at its usage limit.",
    "The work goes on by itself when the limit opens.",
  ],
  "code.throttled": ["Too many tries in a short time.", "Wait a little and try again."],
  "code.unsupported": ["This hub cannot do that.", "The hub may need an update."],
  "code.internal": ["Something went wrong in the hub.", "Try again. If it stays, look at the hub's log."],
};

const tr: EagerWords = {
  hub_away: ["Hub'a bağlantı yok.", "Biraz sonra yeniden dene."],
  link_dropped: [
    "Bu iş yoldayken hub bağlantısı koptu.",
    "Yapılmış olabilir. Önce bak, gerekirse yeniden yap.",
  ],
  not_kept: [
    "Hub'a bağlantı yok, bu tarayıcıda da mesajı saklayacak yer yok.",
    "Yazın kutuya geri kondu. Bağlantı gelince gönder.",
  ],
  hub_broken: [
    "Hub yerine başka bir sunucu cevap verdi.",
    "Hub yeniden başlıyor olabilir. Bir dakika sonra yeniden dene.",
  ],
  database_away: [
    "Hub veritabanına ulaşamıyor, bu yüzden kaydedilmemiş olabilir.",
    "Biraz sonra yeniden dene. Sürerse hub'ı işleten kişi veritabanını başlatmalı.",
  ],
  unexpected: ["Hub'da bir şeyler ters gitti.", "Yeniden dene. Sürerse hub'ın loguna bak."],
  "code.unauthorized": ["Girişin kapanmış.", "Yeniden giriş yap."],
  "code.forbidden": ["Bunu yapma yetkin yok.", "Takımın sahibine ya da hub'ın bir adminine sor."],
  "code.not_found": ["Bu artık yok.", "Bu arada kaldırılmış. Sayfayı yenile."],
  "code.invalid": ["Hub gönderileni kabul etmedi.", "Yazdıklarına bakıp yeniden dene."],
  "code.conflict": ["Bu arada bir şey değişti, bu artık uymuyor.", "Sayfayı yenileyip yeniden bak."],
  "code.machine_offline": ["Makineye ulaşılamıyor.", "Açık olduğuna bak, sonra yeniden dene."],
  "code.delivery_failed": ["Bu iş yoldayken bağlantı koptu.", "Biraz sonra yeniden dene."],
  "code.already_answered": ["Bu zaten cevaplandı."],
  "code.limit_waiting": ["Claude hesabı kullanım limitinde.", "Limit açılınca iş kendiliğinden sürer."],
  "code.throttled": ["Kısa sürede çok fazla deneme oldu.", "Biraz bekleyip yeniden dene."],
  "code.unsupported": ["Bu hub bunu yapamıyor.", "Hub'ın güncellenmesi gerekebilir."],
  "code.internal": ["Hub'da bir şeyler ters gitti.", "Yeniden dene. Sürerse hub'ın loguna bak."],
};

export function problemCatalog(words: Readonly<Record<string, ProblemWords>>): Catalog {
  const catalog: Record<string, string> = {};
  for (const [key, [why, next]] of Object.entries(words)) {
    catalog[`problem.${key}`] = why;
    if (next !== undefined) {
      catalog[`problem.${key}.next`] = next;
    }
  }
  return catalog;
}

export const PROBLEM_STRINGS: Readonly<Record<Locale, Catalog>> = {
  en: problemCatalog(en),
  tr: problemCatalog(tr),
};

export interface Problem {
  readonly why: string;
  readonly next?: string;
  readonly key?: string;
}

export interface ProblemReason {
  readonly problem: string;
  readonly params?: Params | undefined;
}

function field(value: unknown, name: string): unknown {
  return typeof value === "object" && value !== null ? Reflect.get(value, name) : undefined;
}

function paramsOf(value: unknown): Params {
  const params: Record<string, string | number> = {};
  if (typeof value === "object" && value !== null) {
    for (const [name, given] of Object.entries(value)) {
      if (typeof given === "string" || typeof given === "number") {
        params[name] = given;
      }
    }
  }
  return params;
}

export function reasonOf(value: unknown): ProblemReason | null {
  const problem = field(value, "problem");
  return typeof problem === "string" ? { problem, params: paramsOf(field(value, "params")) } : null;
}

export function problemKey(error: unknown): string | null {
  return reasonOf(field(error, "detail"))?.problem ?? null;
}

function filled(i18n: I18n, key: string, params: Params): string | null {
  if (!i18n.has(key)) {
    return null;
  }
  const named = i18n.t(key).matchAll(/\{([a-zA-Z0-9_]+)\}/g);
  for (const [, name = ""] of named) {
    if (!Object.hasOwn(params, name) || params[name] === "") {
      return null;
    }
  }
  return i18n.t(key, params);
}

function said(i18n: I18n, key: string, params: Params): Problem | null {
  const why = filled(i18n, `problem.${key}`, params);
  if (why === null) {
    return null;
  }
  const next = filled(i18n, `problem.${key}.next`, params);
  return next === null ? { why } : { why, next };
}

export function reasonText(i18n: I18n, reason: ProblemReason, code = "internal"): Problem {
  const { problem: key, params = {} } = reason;
  const known = said(i18n, key, params) ?? said(i18n, `code.${code}`, params) ?? said(i18n, "unexpected", {});
  return { ...(known ?? { why: "" }), key };
}

export function problemText(i18n: I18n, error: unknown): Problem {
  const code = field(error, "code");
  const known = typeof code === "string" && i18n.has(`problem.code.${code}`) ? code : "internal";
  const reason = reasonOf(field(error, "detail"));
  if (reason !== null) {
    return reasonText(i18n, reason, known);
  }
  return said(i18n, `code.${known}`, {}) ?? { why: "" };
}

export function problemLine({ why, next }: Problem): string {
  return next === undefined ? why : `${/[.?!:…]$/.test(why) ? why : `${why}.`} ${next}`;
}
