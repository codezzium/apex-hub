const EN = {
  ask: "Open the site on port {port} of {machine}?",
  askText: "Another page sent you here, and you have not opened this site before.",
  go: "Open",
  signIn: "Sign in to the hub first",
  signInText: "Then open the link again.",
  toHub: "To the hub",
  wrong: "This link leads to no site of yours",
  wrongText: "Open it from the chat, or sign in as the person who shared it.",
  away: "The hub does not answer",
  awayText: "Reload this page to try again.",
};
const TR: typeof EN = {
  ask: "{machine} makinesinde {port} portundaki site açılsın mı?",
  askText: "Seni buraya başka bir sayfa gönderdi ve bu siteyi daha önce açmadın.",
  go: "Aç",
  signIn: "Önce hub'a giriş yap",
  signInText: "Sonra linki yeniden aç.",
  toHub: "Hub'a git",
  wrong: "Bu link senin bir sitene gitmiyor",
  wrongText: "Linki sohbetten aç ya da paylaşan kişinin hesabıyla gir.",
  away: "Hub cevap vermiyor",
  awayText: "Yeniden denemek için sayfayı yenile.",
};

const fieldOf = (value: unknown, name: string): unknown =>
  typeof value === "object" && value !== null ? Reflect.get(value, name) : undefined;

export function linkIn(hash: string): string | null {
  try {
    const link = decodeURIComponent(hash.slice(1));
    return /^https?:\/\//i.test(link) && URL.canParse(link) ? link : null;
  } catch {
    return null;
  }
}

export const cameFromHub = (referrer: string, here: string): boolean =>
  URL.canParse(referrer) && new URL(referrer).origin === here;

function start(place: HTMLElement): void {
  const words = navigator.language.toLowerCase().startsWith("tr") ? TR : EN;
  document.documentElement.lang = words === TR ? "tr" : "en";

  const say = (title: string, text: string, act?: HTMLElement): void => {
    const head = document.createElement("h1");
    head.textContent = title;
    const line = document.createElement("p");
    line.textContent = text;
    place.replaceChildren(head, line, ...(act === undefined ? [] : [act]));
    act?.focus();
  };
  const toHub = (): HTMLElement => {
    const link = document.createElement("a");
    link.href = "/";
    link.textContent = words.toHub;
    return link;
  };
  const open = async (link: string, asked: boolean): Promise<void> => {
    const answer = await fetch("/api/op/previews.open", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ args: { link, asked, here: location.origin }, opId: crypto.randomUUID() }),
    });
    if (answer.status === 401) {
      say(words.signIn, words.signInText, toHub());
      return;
    }
    const data = fieldOf(await answer.json(), "data");
    const go = fieldOf(data, "go");
    const ask = fieldOf(data, "ask");
    if (typeof go === "string") {
      location.replace(go);
    } else if (ask !== undefined) {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = words.go;
      button.addEventListener("click", () => run(link, true), { once: true });
      const title = words.ask
        .replace("{port}", String(fieldOf(ask, "port")))
        .replace("{machine}", String(fieldOf(ask, "machine")));
      say(title, words.askText, button);
    } else {
      say(words.wrong, words.wrongText, toHub());
    }
  };
  const run = (link: string, asked: boolean): void => {
    open(link, asked).catch(() => say(words.away, words.awayText));
  };
  const link = linkIn(location.hash);
  if (link === null) {
    say(words.wrong, words.wrongText, toHub());
  } else {
    run(link, cameFromHub(document.referrer, location.origin));
  }
}

const place = document.getElementById("open");
if (place !== null) {
  start(place);
}
