import { afterEach, describe, expect, test } from "bun:test";
import type { FoundMessage, FoundMessages } from "@apex-hub/protocol";
import { createI18n, LOCALES } from "@apex-hub/web-kit";
import { settleKit } from "@apex-hub/web-kit/testing";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { SidebarSession } from "./rows";
import { type Folds, relativeTime, Sidebar, type SidebarProps } from "./sidebar";
import { SIDEBAR_STRINGS } from "./strings";
import { SIDE_TOOL_STRINGS } from "./tool-strings";
import * as tools from "./tools";
import { DEFAULT_VIEW, type ListOrder, type ListView, NO_ORDER } from "./view";

let root: Root | null = null;

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
});

const i18n = (() => {
  const value = createI18n("tr");
  for (const l of LOCALES) {
    value.add("sidebar", l, { ...SIDEBAR_STRINGS[l], ...SIDE_TOOL_STRINGS[l] });
  }
  return value;
})();

const now = 1_765_000_000_000;
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

const row = (id: string, over: Partial<SidebarSession> = {}): SidebarSession => ({
  id,
  title: `Oturum ${id}`,
  gist: "",
  status: "ready",
  unread: false,
  looping: false,
  updatedAt: now,
  createdAt: now,
  archived: false,
  pin: null,
  machine: "dev-box",
  cwd: "/home/dev/shop",
  grantId: "g-1",
  ...over,
});

const infra = { cwd: "/srv/infra", machine: "build-server", grantId: "g-2" };

const mixed: readonly SidebarSession[] = [
  row("a", { title: "İndirim ışığı", unread: true, updatedAt: now - MINUTE }),
  row("b", { title: "Ödeme adımı", status: "busy", updatedAt: now - 2 * MINUTE }),
  row("c", { title: "Images page", updatedAt: now - 3 * MINUTE }),
  row("d", { title: "Deploy", status: "waiting", updatedAt: now - 4 * MINUTE, ...infra }),
];

const menuItems = (): HTMLElement[] => [
  ...document.body.querySelectorAll<HTMLElement>('[role="menu"] [role^="menuitem"]'),
];
const menuTexts = (): (string | null)[] => menuItems().map((item) => item.textContent);

const type = (field: HTMLInputElement | null, text: string): void => {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(field, text);
    field?.dispatchEvent(new Event("input", { bubbles: true }));
  });
};

function show(first: Partial<SidebarProps> = {}) {
  const done: string[] = [];
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  let extra = first;
  let view: ListView = first.view ?? DEFAULT_VIEW;
  let order: ListOrder = first.order ?? NO_ORDER;
  let folds: Folds = first.folds ?? { closed: new Set(), opened: new Set() };
  const paint = (): void =>
    act(() =>
      root?.render(
        <Sidebar
          i18n={i18n}
          sessions={mixed}
          currentId={null}
          live={true}
          now={now}
          tools={tools}
          onSelect={(id) => done.push(`open:${id}`)}
          onNew={() => done.push("new")}
          onNewIn={(group) => done.push(`new:${group.grantId}:${group.cwd}`)}
          onAnswer={(id, { requestId, question }, choice) =>
            done.push(`answer:${id}:${requestId}:${question}:${choice}`)
          }
          actions={{
            pin: (id, pin) => done.push(`pin:${id}:${pin}`),
            rename: (id, title) => done.push(`rename:${id}:${title}`),
            mark: (id, unread) => done.push(`mark:${id}:${unread}`),
            archive: (ids, archived) => done.push(`archive:${ids.join("+")}:${archived}`),
            remove: (id) => done.push(`delete:${id}`),
            removeArchived: (group) => done.push(`deleteArchived:${group.cwd}`),
            copyLink: (id) => done.push(`link:${id}`),
            copyPath: (path) => done.push(`path:${path}`),
            past: (group) => done.push(`past:${group.grantId}:${group.cwd}`),
          }}
          {...extra}
          view={view}
          onView={(next) => {
            view = next;
            paint();
          }}
          order={order}
          onOrder={(next) => {
            order = next;
            paint();
          }}
          folds={folds}
          onFold={(key, open) => {
            const { closed, opened } = folds;
            folds = {
              closed: new Set([...[...closed].filter((other) => other !== key), ...(open ? [] : [key])]),
              opened: new Set([...[...opened].filter((other) => other !== key), ...(open ? [key] : [])]),
            };
            paint();
          }}
        />,
      ),
    );
  paint();
  const all = (selector: string): HTMLElement[] => [...container.querySelectorAll<HTMLElement>(selector)];
  const texts = (selector: string): (string | null)[] => all(selector).map((found) => found.textContent);
  const press = (label: string): void =>
    act(() => container.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)?.click());
  const option = (label: string): HTMLInputElement | null | undefined =>
    [...document.body.querySelectorAll(".lview-opt")]
      .find((entry) => entry.textContent === label)
      ?.querySelector("input");
  const menuOf = (element: Element | undefined): (string | null)[] => {
    act(() => {
      element?.dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 40, clientY: 50 }),
      );
    });
    return menuTexts();
  };
  return {
    container,
    done,
    view: () => view,
    order: () => order,
    draw: (next: Partial<SidebarProps>): void => {
      extra = { ...extra, ...next };
      paint();
    },
    all,
    texts,
    titles: () => texts(".srow-t"),
    folders: () => texts(".sgroup-n"),
    name: () => container.querySelector(".stools-name")?.textContent,
    query: () => container.querySelector<HTMLInputElement>(".side-query"),
    press,
    option,
    choose: (...labels: string[]): void => {
      press("Sırala ve süz");
      for (const label of labels) {
        act(() => option(label)?.click());
      }
      press("Sırala ve süz");
    },
    menuOf,
    pick: async (element: Element | undefined, entry: string): Promise<void> => {
      menuOf(element);
      act(() =>
        menuItems()
          .find((item) => item.textContent === entry)
          ?.click(),
      );
      await settleKit();
    },
  };
}

describe("the list", () => {
  test("groups sessions, marks the current one and reports clicks", () => {
    const side = show({ currentId: "d" });
    expect(side.folders()).toEqual(["shop", "infra"]);
    expect(side.texts(".sgroup-m")).toEqual(["· dev-box", "· build-server"]);
    expect(side.container.querySelector('[aria-current="page"] .srow-t')?.textContent).toBe("Deploy");
    expect(side.container.querySelector('[data-status="waiting"] .srow-pend')?.textContent).toBe("bekliyor");
    expect(side.texts(".srow-time")[1]).toBe("2 dk");
    act(() => side.all(".srow-a")[1]?.click());
    act(() => side.all(".side-new")[0]?.click());
    act(() => side.all(".sgroup-new")[1]?.click());
    expect(side.done).toEqual(["open:b", "new", "new:g-2:/srv/infra"]);
    expect(side.all(".srow-hl")).toHaveLength(1);
    expect(side.all(".srow").map((entry) => entry.style.getPropertyValue("--i"))).toEqual([
      "0",
      "1",
      "2",
      "3",
    ]);
  });

  test("a folder closes and opens, and its rows leave when it is closed", () => {
    const side = show();
    const wrap = side.all(".slist-wrap")[0];
    act(() => side.all(".sgroup-h")[0]?.click());
    expect([side.all(".sgroup")[0]?.hasAttribute("data-open"), wrap?.hasAttribute("inert")]).toEqual([
      false,
      true,
    ]);
    act(() => {
      const event = new Event("transitionend", { bubbles: true });
      Object.assign(event, { propertyName: "grid-template-rows" });
      wrap?.dispatchEvent(event);
    });
    expect(side.titles()).toEqual(["Deploy"]);
    act(() => side.all(".sgroup-h")[0]?.click());
    expect(side.titles()).toHaveLength(4);
  });

  test("one machine is not named on every folder", () => {
    const side = show({ sessions: [row("a"), row("b", { cwd: "/srv/web" })] });
    expect(side.texts(".sgroup-m")).toEqual([]);
  });

  test("eight rows at first, more on demand, and the ones that matter always", () => {
    const many = Array.from({ length: 20 }, (_, at) => row(`s${at}`, { updatedAt: now - at * MINUTE }));
    const marked = many.map((session, at) =>
      at === 15
        ? { ...session, unread: true }
        : at === 17
          ? { ...session, status: "waiting" as const }
          : session,
    );
    const side = show({ sessions: marked, currentId: "s19" });
    const more = () => side.texts(".sgroup-pager button");
    expect(side.titles().slice(8)).toEqual(["Oturum s15", "Oturum s17", "Oturum s19"]);
    expect([side.texts(".sgroup-c"), more()]).toEqual([["20"], ["8 tane daha göster"]]);
    act(() => side.all(".sgroup-pager button")[0]?.click());
    expect([side.titles().length, more()]).toEqual([18, ["2 tane daha göster", "8 tanesini gizle"]]);
    act(() => side.all(".sgroup-pager button")[1]?.click());
    expect(side.titles()).toHaveLength(11);
  });

  test("nothing shows before the lists arrive, and a mouse resting on a row warms that session", async () => {
    const warmed: string[] = [];
    const side = show({
      sessions: [],
      loaded: false,
      pending: true,
      currentId: "a",
      onPrefetch: (id) => warmed.push(id),
    });
    expect(side.all(".sidebar")[0]?.hasAttribute("data-pending")).toBe(true);
    expect(side.all(".side-empty")).toEqual([]);
    side.draw({ sessions: mixed, loaded: true, pending: false });
    expect(side.all(".sidebar")[0]?.hasAttribute("data-pending")).toBe(false);
    const [current, other] = side.all(".srow-a");
    const over = (element: Element | undefined, pointerType: string) =>
      act(() => {
        element?.dispatchEvent(new PointerEvent("pointerover", { bubbles: true, pointerType }));
      });
    over(current, "mouse");
    over(other, "touch");
    await act(async () => Bun.sleep(150));
    over(other, "mouse");
    act(() => {
      other?.dispatchEvent(new PointerEvent("pointerout", { bubbles: true, pointerType: "mouse" }));
    });
    await act(async () => Bun.sleep(150));
    expect(warmed).toEqual([]);
    over(other, "mouse");
    await act(async () => Bun.sleep(150));
    expect(warmed).toEqual(["b"]);
  });

  test("a row calls once when it starts to wait, not when the list opens or is sorted again", () => {
    const list = (statuses: readonly (readonly [string, SidebarSession["status"]])[]) => ({
      sessions: statuses.map(([id, status], at) => row(id, { status, updatedAt: now - at })),
    });
    const side = show(
      list([
        ["a", "waiting"],
        ["b", "busy"],
      ]),
    );
    const calls = (): (string | null)[] => side.all(".srow").map((entry) => entry.getAttribute("data-call"));
    const ends = (at: number, animationName: string): void => {
      const badge = side.all(".srow")[at]?.querySelector(".srow-badge");
      act(() => {
        badge?.dispatchEvent(new AnimationEvent("animationend", { bubbles: true, animationName }));
      });
    };
    expect(calls()).toEqual([null, null]);
    side.draw(
      list([
        ["b", "waiting"],
        ["a", "waiting"],
      ]),
    );
    expect(calls()).toEqual(["new", null]);
    ends(0, "kit-fade");
    side.draw(
      list([
        ["a", "waiting"],
        ["b", "waiting"],
      ]),
    );
    expect(calls()).toEqual([null, "ping"]);
    ends(1, "kit-ping");
    expect(calls()).toEqual([null, null]);
    side.draw(
      list([
        ["a", "ready"],
        ["b", "limited"],
      ]),
    );
    expect(calls()).toEqual([null, "new"]);
  });

  test("the dot of a finished session pops once when it comes, not again when rows change places", () => {
    const side = show({ sessions: mixed.slice(0, 3) });
    const pops = () => side.all(".srow-dot").map((dot) => dot.hasAttribute("data-arrives"));
    expect(pops()).toEqual([false]);
    const more = mixed
      .slice(0, 3)
      .map((session) => (session.id === "c" ? { ...session, unread: true } : session));
    side.draw({ sessions: more });
    expect(pops()).toEqual([false, true]);
    act(() => {
      side.container
        .querySelector(".srow-dot[data-arrives]")
        ?.dispatchEvent(new AnimationEvent("animationend", { bubbles: true, animationName: "kit-pop" }));
    });
    side.draw({ sessions: more.map((session, at) => ({ ...session, updatedAt: now + at })) });
    expect([side.titles()[0], pops()]).toEqual(["Images page", [false, false]]);
  });

  test("times: minutes, days, and the date after a week", () => {
    expect(relativeTime(i18n, now, now - 10_000)).toBe("şimdi");
    expect(relativeTime(i18n, now, now - 5 * MINUTE)).toBe("5 dk");
    expect(relativeTime(i18n, now, now - 2 * DAY)).toBe("2 g");
    expect(relativeTime(i18n, now, now - 9 * DAY)).toMatch(/^\d\d\.\d\d\.2025$/);
  });

  test("a short question is answered from its row", () => {
    const ask = { requestId: "r1", question: "Which colour?", choices: ["Green", "Blue"] };
    const side = show({ sessions: [row("a", { status: "waiting", ask }), row("b")] });
    expect(side.texts(".srow-ask button")).toEqual(["Green", "Blue"]);
    act(() => side.all(".srow-ask button")[1]?.click());
    expect(side.done).toEqual(["answer:a:r1:Which colour?:Blue"]);
  });
});

describe("the form", () => {
  test("has everything the old hub had and stays open while it is used", () => {
    const side = show();
    side.press("Sırala ve süz");
    const words = [...document.body.querySelectorAll(".lview-form legend, .lview-opt")].map(
      (entry) => entry.textContent,
    );
    expect(words).toEqual([
      "Görünüm",
      "Projeye göre",
      "Duruma göre",
      "Sırala",
      "Son mesaj",
      "Oluşturma tarihi",
      "Elle (sürükle bırak)",
      "Aktifler önce",
      "Göster",
      "Bütün oturumlar",
      "Yalnız aktif",
      "Yalnız arşiv",
      "Yalnız okunmamış",
      "Yalnız çalışan",
      "Makine",
      "Hepsi",
      "build-server",
      "dev-box",
    ]);
    const chosen = () =>
      [...document.body.querySelectorAll(".lview-opt")]
        .filter((entry) => entry.querySelector("input")?.checked === true)
        .map((entry) => entry.textContent);
    expect(chosen()).toEqual(["Projeye göre", "Son mesaj", "Aktifler önce", "Yalnız aktif", "Hepsi"]);
    const reset = () => document.body.querySelector<HTMLButtonElement>(".lview-form button");
    expect(reset()?.disabled).toBe(true);
    for (const label of [
      "Duruma göre",
      "Oluşturma tarihi",
      "Yalnız okunmamış",
      "Yalnız çalışan",
      "dev-box",
    ]) {
      act(() => side.option(label)?.click());
    }
    expect(side.view()).toEqual({
      ...DEFAULT_VIEW,
      layout: "status",
      sort: "created",
      unread: true,
      working: true,
      machine: "dev-box",
    });
    expect(side.all(".side-on")).toHaveLength(1);
    act(() => reset()?.click());
    expect([side.view(), side.all(".side-on")]).toEqual([DEFAULT_VIEW, []]);
  });

  test("a filter is named above the list and goes with one tap, the order stays", () => {
    const side = show();
    side.choose("Oluşturma tarihi", "Yalnız okunmamış");
    expect([side.name(), side.titles()]).toEqual(["Okunmamış", ["Deploy", "İndirim ışığı"]]);
    side.choose("build-server");
    expect([side.name(), side.titles()]).toEqual(["Okunmamış · build-server", ["Deploy"]]);
    side.choose("dev-box", "Yalnız çalışan");
    expect(side.titles()).toEqual([]);
    expect(side.texts(".side-empty p")).toEqual(["Eşleşen oturum yok."]);
    act(() => side.all(".side-empty button")[0]?.click());
    expect([side.name(), side.titles().length, side.view().sort]).toEqual(["Oturumlar", 4, "created"]);
  });

  test("by status, rows say where they are", () => {
    const side = show();
    side.choose("Duruma göre");
    expect(side.folders()).toEqual(["Seni bekleyen", "Çalışıyor", "Okunmamış", "Diğer"]);
    expect(side.texts(".srow-g")).toEqual([
      "infra · build-server",
      "shop · dev-box",
      "shop · dev-box",
      "shop · dev-box",
    ]);
    expect(side.menuOf(side.all(".sgroup-h")[0])).toEqual([]);
  });

  test("sessions in a loop and pinned ones stand apart from their folder and name it with its machine", () => {
    const loop = row("e", { title: "SEO", looping: true, gist: "Kurdum", ...infra });
    const pin = row("f", { title: "Mağaza", pin: "all" });
    const side = show({ sessions: [loop, pin, row("g", { gist: "Bitti" })] });
    expect(side.folders().slice(0, 2)).toEqual(["Döngüdekiler", "Sabitlenenler"]);
    expect(side.texts(".srow-g")).toEqual(["infra · build-server · Kurdum", "shop · dev-box", "Bitti"]);
    side.draw({ sessions: [{ ...loop, machine: "dev-box" }, pin] });
    expect(side.texts(".srow-g")).toEqual(["infra · Kurdum", "shop"]);
  });

  test("all sessions hide nothing, so there is nothing to clear", () => {
    const side = show();
    side.choose("Bütün oturumlar");
    expect([side.name(), side.all(".side-clear"), side.all(".side-on").length]).toEqual([
      "Bütün oturumlar",
      [],
      1,
    ]);
  });

  test("a machine that is not here filters nothing, and the empty archive says so", () => {
    expect(show({ view: { ...DEFAULT_VIEW, machine: "old-box" } }).titles()).toHaveLength(4);
    act(() => root?.unmount());
    const side = show({ view: { ...DEFAULT_VIEW, show: "archived" } });
    expect([side.name(), side.texts(".side-empty")]).toEqual(["Arşiv", ["Arşivde oturum yok."]]);
  });

  test("the number to mark as read counts what the filter hides, and never the archive", () => {
    const side = show({
      sessions: [...mixed, row("old", { archived: true, unread: true })],
      view: { ...DEFAULT_VIEW, show: "archived" },
      onReadAll: () => side.done.push("read"),
    });
    side.press("Tümünü okundu say (1)");
    expect(side.done).toEqual(["read"]);
  });
});

describe("the search", () => {
  test("opens closed folders, can close them for itself, and is over with Escape", () => {
    const folds = { closed: new Set(["dev-box\u0000/home/dev/shop"]), opened: new Set<string>() };
    const side = show({ folds });
    expect(side.titles()).toEqual(["Deploy"]);
    side.press("Ara (Ctrl+K)");
    expect(document.activeElement).toBe(side.query());
    type(side.query(), "odeme SHOP");
    expect(side.titles()).toEqual(["Ödeme adımı"]);
    act(() => side.all(".sgroup-h")[0]?.click());
    expect(side.all(".sgroup")[0]?.hasAttribute("data-open")).toBe(false);
    act(() => {
      side.query()?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    const shut = side.all(".sgroup").map((group) => !group.hasAttribute("data-open"));
    expect([side.query(), shut]).toEqual([null, [true, false]]);
  });

  const hit = (seq: number, over: Partial<FoundMessage> = {}): FoundMessage => ({
    sessionId: "a",
    seq,
    at: now - 5 * MINUTE,
    role: "user",
    title: "Eski ad",
    spaceId: "sp1",
    machine: "dev-box",
    cwd: "/srv",
    archived: false,
    parts: [
      { text: "…", hit: false },
      { text: "Işığı", hit: true },
      { text: " kapat", hit: false },
    ],
    ...over,
  });
  const LAG = 260;

  test("looks in the messages too, a moment after the last letter, and opens what was found", async () => {
    const asked: string[] = [];
    const opened: number[] = [];
    let answer: FoundMessages | Error = { hits: [], more: false, behind: true };
    const finder = {
      find: async (text: string) => {
        asked.push(text);
        if (answer instanceof Error) {
          throw answer;
        }
        return answer;
      },
      onHit: ({ seq }: FoundMessage) => opened.push(seq),
    };
    const side = show({ finder });
    const wait = () => act(() => Bun.sleep(LAG));
    const texts = (): (string | null)[] =>
      side.all(".side-hits h3, .side-hits-note").map(({ textContent }) => textContent);
    side.press("Ara (Ctrl+K)");
    type(side.query(), "ı");
    await wait();
    expect([asked, texts()]).toEqual([[], []]);
    type(side.query(), "ışık");
    type(side.query(), " ışık söndür ");
    await wait();
    expect(asked).toEqual(["ışık söndür"]);
    expect(texts()).toEqual(["Mesajlarda", "Mesajlarda bulunamadı.", "Eski mesajlar hâlâ okunuyor."]);
    answer = {
      hits: [hit(7), hit(3, { sessionId: "zz", role: "claude" }), hit(2, { sessionId: "zy", title: "" })],
      more: true,
      behind: false,
    };
    type(side.query(), "ışık");
    await wait();
    expect(texts()).toEqual(["Mesajlarda3+"]);
    expect(side.all(".side-hit").map(({ textContent }) => textContent)).toEqual([
      "İndirim ışığı5 dkSen: …Işığı kapat",
      "Eski ad5 dkClaude: …Işığı kapat",
      "Adsız oturum5 dkSen: …Işığı kapat",
    ]);
    expect(side.all(".side-hit mark").map(({ textContent }) => textContent)).toEqual([
      "Işığı",
      "Işığı",
      "Işığı",
    ]);
    act(() => side.all(".side-hit")[1]?.click());
    expect(opened).toEqual([3]);
    answer = new Error("away");
    type(side.query(), "ışıklar");
    expect(side.all(".side-hit")).toHaveLength(3);
    await wait();
    expect(texts()).toEqual(["Mesajlarda arama yapılamadı."]);
    type(side.query(), "");
    expect(texts()).toEqual([]);
  });

  test("an answer that comes late does not replace a newer one", async () => {
    const answers = new Map<string, (found: FoundMessages) => void>();
    const finder = {
      find: (text: string) => new Promise<FoundMessages>((done) => answers.set(text, done)),
      onHit: () => undefined,
    };
    const side = show({ finder });
    side.press("Ara (Ctrl+K)");
    for (const text of ["bir", "iki"]) {
      type(side.query(), text);
      await act(() => Bun.sleep(LAG));
    }
    await act(async () => answers.get("iki")?.({ hits: [hit(2)], more: false, behind: false }));
    await act(async () => answers.get("bir")?.({ hits: [], more: false, behind: false }));
    expect(side.all(".side-hit")).toHaveLength(1);
  });

  test("Ctrl+K opens it, also in a list that was closed, and picks what is written", () => {
    const side = show({ searchAsked: 0 });
    expect(side.query()).toBeNull();
    side.draw({ searchAsked: 1 });
    expect(document.activeElement).toBe(side.query());
    type(side.query(), "deploy");
    side.draw({ searchAsked: 2 });
    const field = side.query();
    expect([field?.value, field?.selectionStart, field?.selectionEnd]).toEqual(["deploy", 0, 6]);
    side.draw({ searchAsked: 0 });
    expect(side.query()?.value).toBe("deploy");
    act(() => root?.unmount());
    expect(show({ searchAsked: 3 }).query()?.value).toBe("");
  });

  test("another space starts without one", () => {
    const side = show({ scope: "one" });
    side.press("Ara (Ctrl+K)");
    type(side.query(), "deploy");
    side.draw({ scope: "two" });
    expect([side.query(), side.titles().length]).toEqual([null, 4]);
  });
});

describe("the menus", () => {
  test("a right click on a row offers what can be done with it", async () => {
    const side = show();
    const [first, second] = side.all(".srow-a");
    expect(side.menuOf(first)).toEqual([
      "Klasöründe sabitle",
      "En üste sabitle",
      "Yeniden adlandır",
      "Okundu say",
      "Bağlantıyı kopyala",
      "Arşivle",
      "Sil",
    ]);
    act(() => menuItems()[0]?.click());
    await settleKit();
    expect(menuItems()).toEqual([]);
    for (const entry of ["En üste sabitle", "Okunmadı say", "Bağlantıyı kopyala", "Arşivle", "Sil"]) {
      await side.pick(second, entry);
    }
    await side.pick(first, "Okundu say");
    expect(side.done).toEqual([
      "pin:a:folder",
      "pin:b:all",
      "mark:b:true",
      "link:b",
      "archive:b:true",
      "delete:b",
      "mark:a:false",
    ]);
  });

  test("a pinned row moves to the other pin or loses it, an archived one comes back", async () => {
    const side = show({
      sessions: [row("a", { pin: "folder" }), row("b", { pin: "all" }), row("old", { archived: true })],
      view: { ...DEFAULT_VIEW, show: "all" },
    });
    expect(side.titles()).toEqual(["Oturum b", "Oturum a", "Oturum old"]);
    const [top, inside, old] = side.all(".srow-a");
    expect(side.menuOf(top).slice(0, 2)).toEqual(["Klasöründe sabitle", "Sabitlemeyi kaldır"]);
    act(() => menuItems()[1]?.click());
    await settleKit();
    expect(side.menuOf(inside).slice(0, 2)).toEqual(["En üste sabitle", "Sabitlemeyi kaldır"]);
    act(() => menuItems()[0]?.click());
    await settleKit();
    await side.pick(old, "Arşivden çıkar");
    expect(side.done).toEqual(["pin:b:null", "pin:a:all", "archive:old:false"]);
  });

  test("a right click on a folder acts on the active rows in sight and says how many when some are hidden", async () => {
    const side = show({
      sessions: [...mixed, row("old", { archived: true })],
      view: { ...DEFAULT_VIEW, show: "all" },
    });
    const [shop, build] = side.all(".sgroup-h");
    expect(side.menuOf(shop)).toEqual([
      "Yeni oturum",
      "Eski konuşmalar",
      "Yolu kopyala",
      "Hepsini arşivle",
      "Arşivdekileri sil",
    ]);
    act(() => menuItems()[3]?.click());
    await settleKit();
    await side.pick(build, "Yeni oturum");
    await side.pick(build, "Eski konuşmalar");
    await side.pick(build, "Yolu kopyala");
    await side.pick(shop, "Arşivdekileri sil");
    side.choose("dev-box");
    await side.pick(side.all(".sgroup-h")[0], "Görünen 3 oturumu arşivle");
    expect(side.done).toEqual([
      "archive:a+b+c:true",
      "new:g-2:/srv/infra",
      "past:g-2:/srv/infra",
      "path:/srv/infra",
      "deleteArchived:/home/dev/shop",
      "archive:a+b+c:true",
    ]);
  });

  test("a name is changed in the row: Enter keeps it, Escape, no change and an empty name do not", async () => {
    const side = show();
    const second = side.all(".srow-a")[1];
    const field = () => side.container.querySelector<HTMLInputElement>(".srow-title");
    const end = (key: string): void =>
      act(() => {
        field()?.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
      });
    await side.pick(second, "Yeniden adlandır");
    expect([field()?.value, document.activeElement === field()]).toEqual(["Ödeme adımı", true]);
    type(field(), "  Kart ödemesi ");
    end("Enter");
    expect(field()).toBeNull();
    for (const [text, key] of [
      ["Vazgeçilen", "Escape"],
      ["Ödeme adımı", "Enter"],
      [" ", "Enter"],
    ] as const) {
      await side.pick(second, "Yeniden adlandır");
      type(field(), text);
      end(key);
    }
    expect([field(), side.done]).toEqual([null, ["rename:b:Kart ödemesi"]]);
  });

  test("the menus come with the later part of the page, the list works without it", () => {
    const side = show({ tools: null });
    expect(side.menuOf(side.all(".srow-a")[0])).toEqual([]);
    side.press("Sırala ve süz");
    expect(document.body.querySelector(".lview-form")).toBeNull();
    side.draw({ tools });
    expect(document.body.querySelector(".lview-form")).not.toBeNull();
  });
});

const pointer = (target: EventTarget | null | undefined, name: string, over: PointerEventInit = {}): void => {
  act(() => {
    target?.dispatchEvent(
      new PointerEvent(name, {
        bubbles: true,
        cancelable: true,
        pointerType: "touch",
        isPrimary: true,
        clientX: 60,
        clientY: 70,
        ...over,
      }),
    );
  });
};
const tap = (element: Element | undefined): void => {
  act(() => {
    element?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 }));
  });
};

describe("a finger", () => {
  test("held on a row opens its menu once and opens no session when it lifts", async () => {
    const side = show();
    const first = side.all(".srow-a")[0];
    pointer(first, "pointerdown");
    await act(async () => Bun.sleep(560));
    expect(menuItems()).toHaveLength(7);
    act(() => {
      first?.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 60 }));
    });
    pointer(first, "pointerup");
    const lifted = new TouchEvent("touchend", { bubbles: true, cancelable: true });
    act(() => {
      first?.dispatchEvent(lifted);
    });
    expect(lifted.defaultPrevented).toBe(true);
    tap(first);
    expect([menuItems().length, side.done]).toEqual([7, []]);
    pointer(first, "pointerdown");
    pointer(first, "pointerup");
    const quick = new TouchEvent("touchend", { bubbles: true, cancelable: true });
    act(() => {
      first?.dispatchEvent(quick);
    });
    expect(quick.defaultPrevented).toBe(false);
    tap(first);
    expect(side.done).toEqual(["open:a"]);
  });

  test("that scrolls or taps opens no menu", async () => {
    const side = show();
    const first = side.all(".srow-a")[0];
    pointer(first, "pointerdown");
    pointer(first, "pointermove", { clientY: 95 });
    await act(async () => Bun.sleep(560));
    pointer(first, "pointerdown");
    pointer(window, "pointercancel");
    await act(async () => Bun.sleep(560));
    expect(menuItems()).toEqual([]);
  });
});

describe("the mouse", () => {
  const laid = (side: ReturnType<typeof show>): void => {
    const place = (element: HTMLElement, top: number, height: number): void => {
      element.getBoundingClientRect = () => new DOMRect(0, top, 200, height);
    };
    side.all(".side-scroll").forEach((list) => {
      place(list, 0, 1000);
    });
    side.all(".srow").forEach((entry, at) => {
      place(entry, 100 + at * 50, 50);
    });
    side.all(".sgroup").forEach((group, at) => {
      place(group, 100 + at * 200, 200);
    });
  };
  const drag = (from: Element | undefined, to: number): void => {
    pointer(from, "pointerdown", { pointerType: "mouse", clientY: 0 });
    pointer(window, "pointermove", { pointerType: "mouse", clientY: 3, buttons: 1 });
    pointer(window, "pointermove", { pointerType: "mouse", clientY: to, buttons: 1 });
    pointer(window, "pointerup", { pointerType: "mouse", clientY: to });
    tap(from);
  };

  test("moves a row in its folder, which turns the order to by hand and opens nothing", () => {
    const side = show();
    laid(side);
    drag(side.all(".srow-a")[2], 101);
    expect(side.titles()).toEqual(["Images page", "İndirim ışığı", "Ödeme adımı", "Deploy"]);
    expect([side.view().sort, side.done]).toEqual(["manual", []]);
    side.draw({ sessions: [...mixed, row("new", { title: "Yeni", updatedAt: now - DAY })] });
    expect(side.titles()).toEqual(["Yeni", "Images page", "İndirim ışığı", "Ödeme adımı", "Deploy"]);
    side.choose("Son mesaj");
    expect(side.titles()[0]).toBe("İndirim ışığı");
    side.choose("Elle (sürükle bırak)");
    expect(side.titles()[1]).toBe("Images page");
    tap(side.all(".srow-a")[0]);
    expect(side.done).toEqual(["open:new"]);
  });

  test("moves a folder, but no row to another folder", () => {
    const side = show();
    laid(side);
    drag(side.all(".srow-a")[0], 260);
    expect(side.titles()).toEqual(["Ödeme adımı", "Images page", "İndirim ışığı", "Deploy"]);
    laid(side);
    drag(side.all(".sgroup-h")[1], 110);
    expect(side.folders()).toEqual(["infra", "shop"]);
    expect(side.titles()).toEqual(["Deploy", "Ödeme adımı", "Images page", "İndirim ışığı"]);
  });

  test("Escape leaves the drag, and sections by status cannot be sorted", () => {
    const side = show();
    laid(side);
    const third = side.all(".srow-a")[2];
    pointer(third, "pointerdown", { pointerType: "mouse", clientY: 0 });
    pointer(window, "pointermove", { pointerType: "mouse", clientY: 101, buttons: 1 });
    expect(document.querySelector(".side-drop")).not.toBeNull();
    pointer(window, "pointermove", { pointerType: "mouse", clientY: 160 });
    expect(document.querySelector(".side-drop")).toBeNull();
    pointer(third, "pointerdown", { pointerType: "mouse", clientY: 0 });
    pointer(window, "pointermove", { pointerType: "mouse", clientY: 101, buttons: 1 });
    act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true }));
    });
    pointer(window, "pointerup", { pointerType: "mouse" });
    tap(third);
    expect([document.querySelector(".side-drop"), side.view().sort, side.done]).toEqual([null, "recent", []]);
    side.choose("Duruma göre");
    laid(side);
    drag(side.all(".srow-a")[3], 101);
    expect(side.view().sort).toBe("recent");
  });
});

describe("the marks of a row", () => {
  const signs = (container: HTMLElement) => ({
    working: container.querySelector(".srow-work")?.getAttribute("aria-label") ?? null,
    done: container.querySelector(".srow-dot")?.getAttribute("aria-label") ?? null,
    bold: container.querySelector(".srow")?.hasAttribute("data-unread") ?? false,
  });
  const single = () => {
    const side = show({ sessions: [row("a")] });
    return {
      side,
      now: () => signs(side.container),
      is: (session: Partial<SidebarSession>, currentId: string | null = null) => {
        side.draw({ sessions: [row("a", session)], currentId });
        return signs(side.container);
      },
    };
  };
  const turning = { working: "Çalışıyor", done: null, bold: false };
  const still = { working: null, done: null, bold: false };

  test("a session turns while Claude or its background work goes on, and says done only when all of it is over", async () => {
    const { is, now: signsNow } = single();
    expect(is({ status: "busy", unread: true })).toEqual(turning);
    expect(is({ status: "background", unread: true })).toEqual(turning);
    expect(is({ status: "ready", unread: true })).toEqual(turning);
    await act(async () => Bun.sleep(1050));
    expect(signsNow()).toEqual({ working: null, done: "Bitti, henüz okunmadı", bold: true });
    expect(is({ status: "ready", unread: true }, "a")).toEqual(still);
    expect(is({ status: "ready", unread: false }).done).toBeNull();
    for (const status of ["waiting", "limited", "held", "offline"] as const) {
      expect([status, is({ status, unread: true }).done]).toEqual([status, null]);
    }
  });

  test("a row keeps turning until it is sure that the end was not read elsewhere", async () => {
    const { is, now: signsNow } = single();
    expect(is({ status: "busy" })).toEqual(turning);
    expect(is({ status: "ready", unread: true, settling: true })).toEqual(turning);
    await act(async () => Bun.sleep(1050));
    expect(signsNow()).toEqual(turning);
    expect(is({ status: "ready", unread: false })).toEqual(still);
    expect(is({ status: "ready", unread: true, settling: true })).toEqual(still);
    expect(is({ status: "ready", unread: true }).done).toBe("Bitti, henüz okunmadı");
  });

  test("a closed folder tells that a session in it is done", () => {
    const { side, is } = single();
    is({ unread: true });
    act(() => side.all(".sgroup-h")[0]?.click());
    expect(side.all(".sgroup-dot")[0]?.hasAttribute("data-done")).toBe(true);
    is({ unread: true }, "a");
    expect(side.all(".sgroup-dot")).toEqual([]);
  });
});
