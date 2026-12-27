export type NoticeKind =
  | "away"
  | "busy"
  | "closed"
  | "first"
  | "foreign"
  | "gone"
  | "hidden"
  | "old"
  | "silent";

interface Words {
  readonly title: string;
  readonly text: string;
}

const EN: Readonly<Record<NoticeKind, Words>> = {
  away: { title: "The machine cannot be reached", text: "Try again when it is back." },
  busy: { title: "Too many people are here right now", text: "Try again in a moment." },
  closed: {
    title: "Nothing runs on port {port}",
    text: "The site is not started, or it stopped. Ask Claude to start it, then reload this page.",
  },
  first: {
    title: "Open this link from the hub first",
    text: "Press it once in the chat. After that it opens from anywhere you are signed in.",
  },
  foreign: { title: "This request came from another site", text: "The hub did not pass it on." },
  gone: { title: "There is nothing at this address", text: "The machine or your access to it was removed." },
  hidden: {
    title: "This page is not shared",
    text: "Ask the person who gave you the link to share it too.",
  },
  old: { title: "This link was already used", text: "Open the page again from the chat." },
  silent: { title: "The site on port {port} did not answer", text: "Reload this page to try again." },
};

const TR: Readonly<Record<NoticeKind, Words>> = {
  away: { title: "Makineye ulaşılamıyor", text: "Makine geri gelince yeniden dene." },
  busy: { title: "Şu an çok kişi bakıyor", text: "Birazdan yeniden dene." },
  closed: {
    title: "{port} portunda çalışan bir şey yok",
    text: "Site başlatılmamış ya da durmuş. Claude'a başlatmasını söyle, sonra sayfayı yenile.",
  },
  first: {
    title: "Bu linki önce hub'dan aç",
    text: "Sohbette bir kez bas. Sonra giriş yaptığın her yerden açılır.",
  },
  foreign: { title: "Bu istek başka bir siteden geldi", text: "Hub isteği iletmedi." },
  gone: { title: "Bu adreste bir şey yok", text: "Makine ya da makineye erişimin kaldırılmış." },
  hidden: { title: "Bu sayfa paylaşılmamış", text: "Linki veren kişiden bu sayfayı da paylaşmasını iste." },
  old: { title: "Bu link daha önce kullanılmış", text: "Sayfayı sohbetten yeniden aç." },
  silent: { title: "{port} portundaki site cevap vermedi", text: "Yeniden denemek için sayfayı yenile." },
};

const OWNER = { en: "It is mine, open it", tr: "Bu benim, aç" };
const STYLE =
  "color-scheme:light dark;body{margin:0;min-height:100dvh;display:grid;place-content:center;padding:1.5rem;box-sizing:border-box;font:16px/1.5 system-ui,sans-serif;background:Canvas;color:CanvasText}main{max-width:28rem}h1{margin:0 0 .5rem;font-size:1.25rem;line-height:1.3}p{margin:0;opacity:.75}a{display:inline-block;margin-top:1.25rem;color:inherit}";

const escaped = (text: string): string => text.replace(/[&<>"]/g, (sign) => `&#${sign.charCodeAt(0)};`);

const isTurkish = (languages: string | null): boolean => /^\s*tr\b/i.test(languages ?? "");

export interface NoticeOptions {
  readonly status: number;
  readonly languages: string | null;
  readonly port?: number;
  readonly owner?: string | null;
}

export function notice(kind: NoticeKind, options: NoticeOptions): Response {
  const turkish = isTurkish(options.languages);
  const fill = (text: string): string => escaped(text.replace("{port}", String(options.port ?? "")));
  const { title, text } = (turkish ? TR : EN)[kind];
  const own = options.owner ?? null;
  const link = own === null ? "" : `<a href="${escaped(own)}">${escaped(turkish ? OWNER.tr : OWNER.en)}</a>`;
  return new Response(
    `<!doctype html><html lang="${turkish ? "tr" : "en"}"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${fill(title)}</title><style>:root{${STYLE.slice(0, STYLE.indexOf(";"))}}${STYLE.slice(STYLE.indexOf(";") + 1)}</style><main><h1>${fill(title)}</h1><p>${fill(text)}</p>${link}</main></html>`,
    {
      status: options.status,
      headers: {
        "cache-control": "no-store",
        "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'self'",
        "content-type": "text/html; charset=utf-8",
        "referrer-policy": "no-referrer",
        "x-content-type-options": "nosniff",
        "x-robots-tag": "noindex, nofollow",
      },
    },
  );
}
