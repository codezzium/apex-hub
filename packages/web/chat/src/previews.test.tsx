import { afterEach, describe, expect, test } from "bun:test";
import type { PreviewPage, PreviewShare, Previews, PreviewTrial } from "@apex-hub/protocol";
import { createI18n, LOCALES } from "@apex-hub/web-kit";
import { settleKit } from "@apex-hub/web-kit/testing";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { doorOf, previewLink } from "./preview-link";
import { type PreviewAsk, PreviewLinks } from "./previews";
import { PREVIEWS_STRINGS } from "./previews-strings";
import { CHAT_STRINGS } from "./strings";

let root: Root | null = null;

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
});

const ADDRESS = "https://box-*.preview.example.com";
const LINK = "https://box-8090.preview.example.com/games/x/?a=1";
const SHARE: PreviewShare = {
  id: "p_1",
  link: LINK,
  port: 8090,
  path: "/games/x/?a=1",
  scope: "page",
  patterns: ["/games/x/"],
  until: Date.UTC(2027, 0, 3, 12),
};

interface Answers {
  state?: Previews;
  page?: PreviewPage;
  trial?: PreviewTrial;
  share?: () => Promise<PreviewShare>;
}

async function show(answers: Answers = {}) {
  const i18n = createI18n("en");
  for (const locale of LOCALES) {
    i18n.add("chat", locale, CHAT_STRINGS[locale]);
    i18n.add("chat", locale, PREVIEWS_STRINGS[locale]);
  }
  const asked: { op: string; args: Record<string, unknown>; change: boolean }[] = [];
  const page: PreviewPage = answers.page ?? { link: LINK, opened: false, rules: [], mark: "m0" };
  const ask: PreviewAsk = async (op, args, change = false) => {
    asked.push({ op, args: { ...args }, change });
    switch (op) {
      case "state":
        return answers.state ?? { address: ADDRESS, hosts: ["10.0.0.7", "box"], shares: [] };
      case "page":
        return page;
      case "trial":
        return answers.trial ?? { problem: null, page: true, asked: 1, covered: 1, missing: [] };
      case "share":
        return answers.share?.() ?? SHARE;
      default:
        return undefined;
    }
  };
  document.body.innerHTML = `<section class="chat"><header id="bar"></header><div class="log">
    <li class="ev ev-user"><a id="mine" href="http://localhost:8090/games/x/?a=1" target="_blank">mine</a></li>
    <li class="ev ev-text"><div class="typeset"><a id="site" href="http://localhost:8090/games/x/?a=1" target="_blank" rel="noopener noreferrer">site</a>
    <a id="web" href="https://example.com/" target="_blank" rel="noopener noreferrer">web</a></div></li></div></section>`;
  const bar = document.querySelector("#bar");
  if (bar === null) {
    throw new Error("no place for the links");
  }
  root = createRoot(bar);
  await act(async () => root?.render(<PreviewLinks i18n={i18n} sessionId="s_1" ask={ask} />));
  await settle();
  const link = (id: string): HTMLAnchorElement => {
    const found = document.querySelector<HTMLAnchorElement>(`#${id}`);
    if (found === null) {
      throw new Error(`no link ${id}`);
    }
    return found;
  };
  const press = async (id: string, init: MouseEventInit = {}): Promise<boolean> => {
    let went = false;
    const stay = (event: Event): void => {
      went = !event.defaultPrevented;
      event.preventDefault();
    };
    window.addEventListener("click", stay, { once: true });
    await act(async () => {
      link(id).dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, ...init }));
    });
    window.removeEventListener("click", stay);
    await settle();
    return went;
  };
  return { asked, link, press };
}

const settle = async (): Promise<void> => {
  await act(async () => {
    await Bun.sleep(0);
  });
  await act(settleKit);
};
const items = (): string[] =>
  [...document.querySelectorAll("[role=menuitem]")].map((item) => item.textContent ?? "");
const choose = async (name: string): Promise<void> => {
  const item = [...document.querySelectorAll<HTMLElement>("[role=menuitem], button, label")].find(
    (element) => element.textContent?.startsWith(name) === true,
  );
  if (item === undefined) {
    throw new Error(`nothing says ${name}`);
  }
  await act(async () => item.click());
  await settle();
};
const text = (): string => document.querySelector("[role=dialog]")?.textContent ?? "";
const go = (): HTMLButtonElement | undefined =>
  [...document.querySelectorAll<HTMLButtonElement>("[role=dialog] button")].find(
    (button) => button.textContent === "Share and copy",
  );

describe("a link to a site on the machine", () => {
  test("becomes the address the hub gives it", () => {
    const known = { address: ADDRESS, hosts: ["10.0.0.7", "Box"] };
    for (const host of ["localhost", "127.0.0.1", "10.0.0.7", "box"]) {
      expect(previewLink(known, `http://${host}:8090/games/x/?a=1`)).toBe(LINK);
    }
    for (const other of ["https://example.com/", "http://10.0.0.8:8090/", "http://box.example.com:8090/"]) {
      expect(previewLink(known, other)).toBeNull();
    }
    expect(doorOf(LINK)).toBe(`${location.origin}/open.html#${encodeURIComponent(LINK)}`);
  });

  test("shows a menu when it is pressed, and opens by itself with Ctrl", async () => {
    const { press, link } = await show();
    expect(await press("site")).toBe(false);
    expect(items()).toEqual(["Open in a new tabCtrl + click", "Share…", "Copy the address"]);
    expect(link("site").getAttribute("href")).toBe(doorOf(LINK));
    expect(link("site").rel).toBe("noopener");
    expect(await press("site", { ctrlKey: true })).toBe(true);
    expect(await press("site", { metaKey: true })).toBe(true);
  });

  test("stays as it is in my own message, on the web, and on a hub without an address", async () => {
    const first = await show();
    expect(await first.press("mine")).toBe(true);
    expect(first.link("mine").getAttribute("href")).toBe("http://localhost:8090/games/x/?a=1");
    expect(await first.press("web")).toBe(true);
    expect(items()).toEqual([]);
    act(() => root?.unmount());
    const second = await show({ state: { address: null, hosts: [], shares: [] } });
    expect(await second.press("site")).toBe(true);
    expect(second.link("site").getAttribute("href")).toBe("http://localhost:8090/games/x/?a=1");
  });
});

describe("sharing a link", () => {
  test("waits until the page was opened, then shows what opens with it", async () => {
    const unopened = await show();
    await unopened.press("site");
    await choose("Share…");
    expect(text()).toContain("Open the page once");
    expect(go()?.disabled).toBe(true);
    act(() => root?.unmount());

    const { press, asked } = await show({
      page: {
        link: LINK,
        opened: true,
        mark: "m1",
        rules: [
          { path: "/games/x/", folder: false, part: "page" },
          { path: "/play/x/", folder: true, part: "frame" },
        ],
      },
    });
    await press("site");
    await choose("Share…");
    expect([...document.querySelectorAll(".share-rules li")].map((line) => line.textContent)).toEqual([
      "/games/x/page",
      "/play/x/*embedded in it",
    ]);
    await act(async () => go()?.click());
    await act(async () => Bun.sleep(600));
    await settle();
    expect(asked.find(({ op }) => op === "share")).toEqual({
      op: "share",
      change: true,
      args: {
        sessionId: "s_1",
        link: LINK,
        here: location.origin,
        wish: { scope: "page", mark: "m1" },
        days: 7,
      },
    });
    expect(document.querySelector(".live-place")?.textContent).toContain("1 public link");
  });

  test("tells what a pattern leaves out, and does not share one that misses the page", async () => {
    const trial: PreviewTrial = { problem: null, page: false, asked: 3, covered: 1, missing: ["/games/x/"] };
    const { press, asked } = await show({ trial });
    await press("site");
    await choose("Share…");
    await choose("What fits a pattern");
    await act(async () => Bun.sleep(350));
    await settle();
    expect(asked.findLast(({ op }) => op === "trial")?.args).toMatchObject({
      regex: false,
      patterns: ["/games/*"],
    });
    expect(text()).toContain("The page itself does not open with this.");
    expect(go()?.disabled).toBe(true);
    await choose("The whole site");
    expect(text()).toContain("Sign-in and admin pages open too");
    expect(go()?.disabled).toBe(false);
  });

  test("says in words why it did not work, and the dialog stays", async () => {
    const { press } = await show({ share: () => Promise.reject(new Error("no")) });
    await press("site");
    await choose("Share…");
    await choose("The whole site");
    await act(async () => go()?.click());
    await act(async () => Bun.sleep(600));
    await settle();
    expect(document.querySelector("[role=dialog] .share")).not.toBeNull();
    expect(go()?.disabled).toBe(false);
    expect(document.querySelector(".live-place")?.textContent).toBe("");
  });

  test("is listed above the chat and closes from there", async () => {
    const other: PreviewShare = {
      ...SHARE,
      id: "p_2",
      scope: "pattern",
      patterns: ["/games/*"],
      until: null,
    };
    const { asked } = await show({
      state: { address: ADDRESS, hosts: ["10.0.0.7", "box"], shares: [SHARE, other] },
    });
    await choose("2 public links");
    expect([...document.querySelectorAll(".live-links li")].map((line) => line.textContent)).toEqual([
      "box-8090/games/x/?a=1Only this page · until January 3Close",
      "box-8090/games/*Pattern · no endClose",
    ]);
    await act(async () => document.querySelector<HTMLButtonElement>(".live-links .btn-xs")?.click());
    await settle();
    expect(asked.at(-1)).toEqual({ op: "close", change: true, args: { id: "p_1" } });
    expect(document.querySelectorAll(".live-links li")).toHaveLength(1);
  });
});
