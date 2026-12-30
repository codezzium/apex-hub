import { afterEach, describe, expect, test } from "bun:test";
import { HubError, type PastConversation, type PastConversations } from "@apex-hub/protocol";
import { createI18n, LOCALES, problemCatalog, Toaster } from "@apex-hub/web-kit";
import { settleKit } from "@apex-hub/web-kit/testing";
import { SIDEBAR_STRINGS } from "@apex-hub/web-sidebar";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { LATER_STRINGS } from "./later-strings";
import { matching, PastDialog, type PastPort } from "./past-dialog";
import { REASON_WORDS } from "./reason-words";
import { APP_STRINGS } from "./strings";

const NOW = Date.parse("2026-12-27T12:00:00.000Z");
const HOUR = 3_600_000;
const SHOP = "/home/dev/shop";

let root: Root | null = null;

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
});

const i18n = (() => {
  const value = createI18n("tr");
  for (const l of LOCALES) {
    value.add("sidebar", l, SIDEBAR_STRINGS[l]);
    value.add("app", l, { ...APP_STRINGS[l], ...LATER_STRINGS[l] });
    value.add("problem", l, problemCatalog(REASON_WORDS[l]));
  }
  return value;
})();

const talk = (n: number, more: Partial<PastConversation> = {}): PastConversation => ({
  id: `0f0e0d0c-1111-4222-8333-${String(n).padStart(12, "0")}`,
  title: `İş ${n}`,
  asked: `mesaj ${n}`,
  folder: SHOP,
  startedIn: null,
  bytes: 2_300_000,
  at: NOW - n * HOUR,
  sessionId: null,
  elsewhere: null,
  ...more,
});

const listOf = (conversations: readonly PastConversation[], more: Partial<PastConversations> = {}) => ({
  conversations: [...conversations],
  older: 0,
  lost: 0,
  ...more,
});

async function show(port: Partial<PastPort>, query?: string) {
  const did: string[] = [];
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  let shown = true;
  const paint = (): void =>
    root?.render(
      <>
        {shown ? (
          <PastDialog
            i18n={i18n}
            port={{
              past: async () => listOf([]),
              bring: () => Promise.reject(new Error("not asked")),
              ...port,
            }}
            place={{
              grantId: "g1",
              folder: SHOP,
              machine: "dev-box",
              ...(query === undefined ? {} : { query }),
            }}
            now={NOW}
            onOpen={(id) => did.push(`open:${id}`)}
            onClose={() => did.push("close")}
          />
        ) : null}
        <Toaster closeLabel="Kapat" position="top-right" />
      </>,
    );
  await settleKit(paint);
  const all = (selector: string) => [...document.body.querySelectorAll<HTMLElement>(selector)];
  return {
    did,
    all,
    texts: (selector: string) => all(selector).map(({ textContent }) => textContent),
    search: () => all(".past-top input")[0] as HTMLInputElement,
    key: (target: Element | null | undefined, key: string) =>
      settleKit(() => target?.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }))),
    click: (element: HTMLElement | undefined) => settleKit(() => element?.click()),
    leave: () =>
      settleKit(() => {
        shown = false;
        paint();
      }),
  };
}

describe("the window of past conversations", () => {
  test("shows each one with what tells it apart, and opens those that are already here", async () => {
    const page = await show({
      past: async () =>
        listOf(
          [
            talk(1, { at: NOW - 60_000 }),
            talk(2, { sessionId: "s_2", at: NOW - 60_000 }),
            talk(3, { title: "", startedIn: "/home/dev/old" }),
            talk(4, { title: "", asked: "" }),
          ],
          { older: 7, lost: 1 },
        ),
    });
    expect(page.texts(".past-name")).toEqual(["İş 1", "İş 2", "mesaj 3", "Adsız konuşma"]);
    expect(page.texts(".past-asked")).toEqual(["mesaj 1", "mesaj 2"]);
    expect(page.texts(".past-row .badge")).toEqual(["Hub'da"]);
    expect(page.texts(".past-fresh")).toEqual(["az önce değişti, başka yerde açık olabilir"]);
    expect(page.texts(".past-where")).toEqual(["/home/dev/old klasöründe başlamış"]);
    expect(page.texts(".past-note")).toEqual([
      "Daha eski 7 konuşma listelenmedi.",
      "1 konuşmanın klasörü değişmiş. Yeni oturum sayfasında klasörünü seçince görünür.",
    ]);
    await page.click(page.all(".past-row")[1]);
    expect(page.did).toEqual(["open:s_2"]);
  });

  test("one that the hub has in another folder says where, and comes here when it is chosen", async () => {
    const asked: object[] = [];
    let refuse: (error: unknown) => void = () => undefined;
    const page = await show({
      past: async () =>
        listOf([
          talk(1, { sessionId: "s_1", elsewhere: "/home/dev/village", startedIn: "/home/dev/village" }),
          talk(2, { sessionId: "s_2", elsewhere: "/srv/shop" }),
        ]),
      bring: (input) => {
        asked.push(input);
        return asked.length === 1
          ? new Promise((_resolve, reject) => {
              refuse = reject;
            })
          : Promise.resolve({ id: "s_1", title: "İş 1" } as never);
      },
    });
    expect(page.texts(".past-away")).toEqual([
      "şu an village klasöründe; seçersen buraya taşınır",
      "şu an /srv/shop klasöründe; seçersen buraya taşınır",
    ]);
    expect(page.all(".past-away")[0]?.title).toBe("/home/dev/village");
    expect(page.texts(".past-where")).toEqual([]);
    await page.click(page.all(".past-row")[0]);
    expect(page.texts(".past-coming")).toEqual(["Buraya taşınıyor…"]);
    await settleKit(() =>
      refuse(
        new HubError("conflict", "english", false, { problem: "record_older", params: { folder: SHOP } }),
      ),
    );
    expect(page.texts(".past .problem")[0]).toContain(
      "/home/dev/shop klasöründeki kopyası hub'dakinden eski",
    );
    expect(page.did).toEqual([]);
    await page.click(page.all(".past-row")[0]);
    expect(page.did).toEqual(["open:s_1"]);
    const input = { grantId: "g1", folder: SHOP, id: talk(1).id, move: true };
    expect(asked).toEqual([input, input]);
  });

  test("looks in one folder first and in all of them when asked", async () => {
    const asked: (string | undefined)[] = [];
    const page = await show({
      past: async (_grant, folder) => {
        asked.push(folder);
        return listOf(folder === undefined ? [talk(1, { folder: "/srv/api" })] : []);
      },
    });
    expect(page.texts(".past-note")).toEqual(["Bu klasörde eski konuşma yok.Bütün klasörlere bak"]);
    await page.click(page.all(".past-note button")[0]);
    expect(page.texts(".past-where")).toEqual(["/srv/api"]);
    await page.click(page.all(".seg-opt")[0]);
    await page.click(page.all(".seg-opt")[1]);
    expect(asked).toEqual([SHOP, undefined]);
  });

  test("finds by name, message, folder or number, whatever the letters' size", () => {
    const list = [talk(1, { title: "ÖDEME Işığı" }), talk(2, { asked: "kargo ücreti" }), talk(3)];
    const found = (query: string) =>
      matching(list, query).map(({ id }) => list.findIndex((t) => t.id === id) + 1);
    expect(found("")).toEqual([1, 2, 3]);
    expect(found("ödeme ışığı")).toEqual([1]);
    expect(found("ücreti kargo")).toEqual([2]);
    expect(found(talk(3).id)).toEqual([3]);
    expect(found("yok böyle")).toEqual([]);
  });

  test("the keys go from the search to the rows and back, and Enter takes the first", async () => {
    const page = await show(
      { past: async () => listOf([talk(1), talk(2, { sessionId: "s_2" }), talk(3, { sessionId: "s_3" })]) },
      "iş",
    );
    expect(page.search().value).toBe("iş");
    await page.key(page.search(), "ArrowDown");
    await page.key(document.activeElement, "ArrowDown");
    expect(document.activeElement).toBe(page.all(".past-row")[1] ?? null);
    await page.key(document.activeElement, "ArrowUp");
    await page.key(document.activeElement, "ArrowUp");
    expect(document.activeElement).toBe(page.search());
    await settleKit(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(page.search(), "iş 3");
      page.search().dispatchEvent(new Event("input", { bubbles: true }));
    });
    await page.key(page.search(), "Enter");
    expect(page.did).toEqual(["open:s_3"]);
  });

  test("one is brought in at a time, and a refusal stays in the window", async () => {
    const brought: string[] = [];
    let refuse: (error: unknown) => void = () => undefined;
    const page = await show({
      past: async () => listOf([talk(1), talk(2)]),
      bring: ({ id }) => {
        brought.push(id);
        return new Promise((_resolve, reject) => {
          refuse = reject;
        });
      },
    });
    await page.click(page.all(".past-row")[0]);
    expect(page.texts(".past-coming")).toEqual(["İçeri alınıyor…"]);
    await page.click(page.all(".past-row")[1]);
    expect(brought).toEqual([talk(1).id]);
    await settleKit(() =>
      refuse(new HubError("conflict", "english", false, { problem: "record_empty", params: {} })),
    );
    expect(page.texts(".past .problem")).toEqual(["Bu konuşmada hiçbir şey yazılmamış."]);
    expect(page.texts(".past-coming")).toEqual([]);
    expect(page.did).toEqual([]);
  });

  test("a closed window tells when the conversation is here", async () => {
    let finish: () => void = () => undefined;
    const page = await show({
      past: async () => listOf([talk(1)]),
      bring: () =>
        new Promise((resolve) => {
          finish = () => resolve({ id: "s_9", title: "İş 1" } as never);
        }),
    });
    await page.click(page.all(".past-row")[0]);
    await page.leave();
    await settleKit(() => finish());
    expect(page.texts(".toast-root")[0]).toContain("“İş 1” artık hub'da.");
    expect(page.did).toEqual([]);
    const open = page.all(".toast-root button").find(({ textContent }) => textContent === "Oturumu aç");
    await page.click(open);
    expect(page.did).toEqual(["open:s_9"]);
  });

  test("a machine that cannot be read says why and can be asked again", async () => {
    let times = 0;
    const page = await show({
      past: async () => {
        times += 1;
        if (times === 1) {
          throw new HubError("internal", "english", true, {
            problem: "no_past_list",
            params: { machine: "dev-box" },
          });
        }
        return listOf([talk(1)]);
      },
    });
    expect(page.texts(".past .problem")[0]).toContain("dev-box konuşmaların listesini göndermedi.");
    await page.click(page.all(".past-again")[0]);
    expect(page.texts(".past-name")).toEqual(["İş 1"]);
    expect(page.all(".past .problem")).toEqual([]);
  });
});
