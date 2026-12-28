import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import type { FoundMessage, SessionItem, SessionStateWire, SessionSummary } from "@apex-hub/protocol";
import { CHAT_STRINGS } from "@apex-hub/web-chat";
import { createI18n, LOCALES } from "@apex-hub/web-kit";
import { SIDEBAR_STRINGS } from "@apex-hub/web-sidebar";
import { createHubStore } from "@apex-hub/web-store";
import { createSyncClient } from "@apex-hub/web-sync";
import { FakeNet, welcome } from "@apex-hub/web-sync/testing";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { CHAT_PANELS, LATER_PAGES, loadWords, SIDE_TOOLS } from "./late";
import { LiveApp } from "./live-app";
import { APP_STRINGS } from "./strings";

const VIEW = 500;
const ROW = 40;
const HEAD = 910;

const i18n = createI18n("tr");
for (const l of LOCALES) {
  i18n.add("chat", l, CHAT_STRINGS[l]);
  i18n.add("sidebar", l, SIDEBAR_STRINGS[l]);
  i18n.add("app", l, APP_STRINGS[l]);
}
await Promise.all([CHAT_PANELS.load(i18n), LATER_PAGES.load(i18n), SIDE_TOOLS.load(i18n), loadWords(i18n)]);

const isLog = (element: Element): boolean => element.classList.contains("log");
const gapOf = (element: Element | null | undefined): number =>
  element instanceof HTMLElement && element.classList.contains("log-gap")
    ? Number.parseFloat(element.style.height) || 0
    : 0;
const rowsOf = (log: Element): Element[] => [...log.querySelectorAll(".chat-list > [data-key]")];
const heightOf = (log: Element): number =>
  [...log.querySelectorAll(".log-gap")].reduce((sum, gap) => sum + gapOf(gap), rowsOf(log).length * ROW);
const tops = new WeakMap<Element, number>();
const lowest = (log: Element): number => Math.max(0, heightOf(log) - VIEW);
const topOf = (log: Element): number => Math.min(tops.get(log) ?? 0, lowest(log));
const box = (top: number, height: number): DOMRect => new DOMRect(0, top, 800, height);

const stubs: Readonly<Record<string, PropertyDescriptor>> = {
  clientHeight: {
    get(this: HTMLElement) {
      return isLog(this) ? VIEW : 0;
    },
  },
  scrollHeight: {
    get(this: HTMLElement) {
      return isLog(this) ? Math.max(VIEW, heightOf(this)) : 0;
    },
  },
  scrollTop: {
    get(this: HTMLElement) {
      return isLog(this) ? topOf(this) : 0;
    },
    set(this: HTMLElement, value: number) {
      const before = topOf(this);
      tops.set(this, Math.max(0, Math.min(value, lowest(this))));
      if (isLog(this) && topOf(this) !== before) {
        queueMicrotask(() => this.dispatchEvent(new Event("scroll")));
      }
    },
  },
  getBoundingClientRect: {
    value(this: HTMLElement) {
      const log = this.closest(".log");
      const list = this.parentElement;
      if (log === null || list?.classList.contains("chat-list") !== true) {
        return box(0, isLog(this) ? VIEW : 0);
      }
      const above = gapOf(list.previousElementSibling) + [...list.children].indexOf(this) * ROW;
      return box(above - topOf(log), ROW);
    },
  },
};
const originals = new Map<string, PropertyDescriptor | undefined>();

beforeAll(() => {
  for (const [name, stub] of Object.entries(stubs)) {
    originals.set(name, Object.getOwnPropertyDescriptor(HTMLElement.prototype, name));
    Object.defineProperty(HTMLElement.prototype, name, { configurable: true, ...stub });
  }
});

afterAll(() => {
  for (const [name, original] of originals) {
    Reflect.deleteProperty(HTMLElement.prototype, name);
    if (original !== undefined) {
      Object.defineProperty(HTMLElement.prototype, name, original);
    }
  }
});

let root: Root | null = null;

afterEach(async () => {
  await act(async () => root?.unmount());
  root = null;
  document.body.innerHTML = "";
  history.replaceState(null, "", "/");
});

const state = (sessionId: string, over: Partial<SessionStateWire> = {}): SessionStateWire => ({
  sessionId,
  status: "ready",
  looping: false,
  background: false,
  model: "opus",
  permissionMode: "default",
  effort: null,
  headSeq: 0,
  pending: [],
  tasks: [],
  compacting: false,
  mcp: [],
  context: null,
  lastActivityAt: 0,
  appliedModel: null,
  appliedEffort: null,
  ultracode: false,
  ultracodeAvailable: null,
  accountMode: "auto",
  fileMode: null,
  activeAccountId: null,
  contentSeq: 0,
  readSeq: 0,
  marked: false,
  asked: "",
  said: "",
  ...over,
});

const summary = (id: string, over: Partial<SessionStateWire> = {}): SessionSummary => ({
  id,
  grantId: "g1",
  spaceId: "sp1",
  machineName: "dev-box",
  cwd: "/home/dev/shop",
  title: `Oturum ${id}`,
  createdAt: 1,
  updatedAt: 2,
  archived: false,
  pinnedAt: null,
  pinnedInFolder: false,
  readOnly: false,
  state: state(id, over),
});

const said = (from: number, to: number): SessionItem[] =>
  Array.from({ length: Math.max(0, to - from + 1) }, (_, index) => ({
    seq: from + index,
    ts: from + index,
    runId: null,
    stream: "hub",
    kind: "user_input",
    subtype: null,
    lane: "main",
    visible: true,
    opId: null,
    payload: JSON.stringify({
      type: "user",
      message: { role: "user", content: [{ type: "text", text: `mesaj ${from + index}` }] },
    }),
  }));

const hit = (sessionId: string, seq: number): FoundMessage => ({
  sessionId,
  seq,
  at: 5,
  role: "user",
  title: `Oturum ${sessionId}`,
  spaceId: "sp1",
  machine: "dev-box",
  cwd: "/x",
  archived: false,
  parts: [{ text: `mesaj ${seq}`, hit: true }],
});

async function start() {
  history.replaceState(null, "", "#/s/a");
  const net = new FakeNet();
  const sync = createSyncClient({ url: "ws://hub.test/ws", build: "test", socket: net.factory });
  let ids = 0;
  const store = createHubStore({
    sync,
    newId: () => {
      ids += 1;
      return `op-${ids}`;
    },
    schedule: (flush) => {
      requestAnimationFrame(flush);
    },
  });
  sync.start();
  net.last.open();
  net.last.receive(welcome());
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root?.render(<LiveApp i18n={i18n} store={store} />));
  const receive = (frame: object) => act(async () => net.last.receive(frame));
  const wait = (ms = 40) => act(() => Bun.sleep(ms));
  const answered = new Set<unknown>();
  const open = (op: string) => net.last.frames("req").filter((f) => f.op === op && !answered.has(f.id));
  const answer = async (
    op: string,
    data: (args: { before?: number; after?: number; limit: number }) => unknown,
  ) => {
    const [frame] = open(op);
    answered.add(frame?.id);
    await receive({ t: "res", id: frame?.id, ok: true, data: data(frame?.args as never) });
  };
  const pages = async (): Promise<void> => {
    for (let turn = 0; turn < 20 && open("sessions.window").length > 0; turn++) {
      await answer("sessions.window", ({ before = 1, after, limit }) => {
        const items =
          after === undefined
            ? said(Math.max(1, before - limit), before - 1)
            : said(after + 1, Math.min(HEAD, after + limit));
        const first = items[0]?.seq ?? 1;
        return { items, olderSeq: first > 1 ? first : null };
      });
      await wait(5);
    }
    await wait();
  };
  const feed = async (id: string, over: Partial<SessionStateWire> = {}): Promise<void> => {
    await receive({
      t: "ev",
      topic: `s:${id}`,
      kind: "window",
      data: { items: said(890, HEAD), olderSeq: 890 },
    });
    await receive({ t: "ev", topic: `s:${id}`, kind: "state", data: state(id, over) });
    await wait();
  };
  const list = (over: Partial<SessionStateWire> = {}) =>
    receive({
      t: "ev",
      topic: "sidebar",
      kind: "list",
      data: [summary("a", over), summary("b"), summary("c")],
    });
  const find = async (...hits: readonly FoundMessage[]): Promise<void> => {
    if (container.querySelector(".side-query") === null) {
      await act(async () =>
        window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true })),
      );
    }
    const field = container.querySelector<HTMLInputElement>(".side-query");
    await act(async () => {
      const text = `mesaj ${hits.map(({ seq }) => seq).join(" ")}`;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(field, text);
      field?.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await wait(260);
    await answer("search.messages", () => ({ hits, more: false, behind: false }));
  };
  const click = (selector: string, index = 0) =>
    act(async () => container.querySelectorAll<HTMLElement>(selector)[index]?.click());
  const go = (hash: string) =>
    act(async () => {
      location.hash = hash;
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    });
  const log = () => container.querySelector<HTMLElement>(".log");
  await list();
  await feed("a");
  return {
    net,
    store,
    container,
    receive,
    wait,
    pages,
    feed,
    list,
    find,
    click,
    go,
    title: () => container.querySelector(".topbar-title")?.textContent,
    found: () => container.querySelector("[data-found] .bubble")?.textContent,
    notes: () => [...document.body.querySelectorAll(".toast-text")].map((note) => note.textContent),
    at: () => log()?.scrollTop,
    atEnd: () => {
      const element = log();
      return element !== null && element.scrollTop === lowest(element);
    },
    scroll: (top: number) =>
      act(async () => {
        const element = log();
        if (element !== null) {
          element.scrollTop = top;
        }
        await Bun.sleep(5);
      }),
    asked: (op: string) => net.last.frames("req").filter((f) => f.op === op),
  };
}

describe("opening a message that was found", () => {
  test("shows it in its session, and the way back leads to the newest", async () => {
    const app = await start();
    await app.find(hit("b", 300));
    await app.click(".side-hit");
    await app.feed("b");
    await app.pages();
    expect([app.title(), app.found(), app.notes()]).toEqual(["Oturum b", "mesaj 300", []]);
    expect(app.container.querySelector(".past-place")).not.toBeNull();
    await app.click(".past-place button");
    await app.wait();
    expect([app.container.querySelector(".past-place"), app.atEnd()]).toEqual([null, true]);
  });

  test("finds one among the newest while the past is shown", async () => {
    const app = await start();
    await app.find(hit("a", 300), hit("a", 905));
    await app.click(".side-hit");
    await app.pages();
    expect(app.found()).toBe("mesaj 300");
    await app.click(".side-hit", 1);
    await app.wait();
    expect([app.found(), app.notes()]).toEqual(["mesaj 905", []]);
  });

  test("another page and back keeps the place, without marking the hit again", async () => {
    const app = await start();
    await app.find(hit("a", 895));
    await app.click(".side-hit");
    await app.wait();
    expect(app.found()).toBe("mesaj 895");
    await app.go("#/accounts");
    await app.wait();
    await app.go("#/s/a");
    await app.wait();
    expect([app.found(), app.atEnd(), app.notes()]).toEqual([undefined, false, []]);
  });

  test("a chat is where it was left, but shows its end when an answer came in the meantime", async () => {
    const app = await start();
    await app.go("#/s/a");
    await app.wait();
    expect(app.atEnd()).toBe(true);
    await app.scroll(120);
    const at = app.at();
    await app.go("#/s/c");
    await app.wait();
    await app.go("#/s/a");
    expect([app.at(), app.atEnd()]).toEqual([at, false]);
    await app.go("#/s/c");
    await app.receive({ t: "ev", topic: "s:a", kind: "events", data: { items: said(911, 911) } });
    await app.go("#/s/a");
    await app.wait();
    expect(app.atEnd()).toBe(true);
  });

  test("who went on before it came is left alone, and finds that session at its end later", async () => {
    const app = await start();
    await app.find(hit("b", 300));
    await app.click(".side-hit");
    await app.go("#/s/c");
    await app.feed("c");
    await app.feed("b");
    await app.pages();
    expect(app.title()).toBe("Oturum c");
    await app.go("#/s/b");
    await app.wait();
    expect([app.title(), app.container.querySelector(".past-place"), app.atEnd()]).toEqual([
      "Oturum b",
      null,
      true,
    ]);
  });

  test("a session that takes long to arrive still opens at the message", async () => {
    const app = await start();
    await app.find(hit("b", 300));
    await app.click(".side-hit");
    await app.wait(2100);
    await app.feed("b");
    await app.pages();
    await app.wait(700);
    expect([app.title(), app.found()]).toEqual(["Oturum b", "mesaj 300"]);
  });

  test("messages below that nobody saw stay unread", async () => {
    const app = await start();
    await app.scroll(0);
    const unread = { contentSeq: HEAD, readSeq: 890 };
    await app.list(unread);
    await app.receive({ t: "ev", topic: "s:a", kind: "state", data: state("a", unread) });
    const before = app.asked("sessions.read").length;
    await app.find(hit("a", 300));
    await app.click(".side-hit");
    await app.pages();
    expect(app.found()).toBe("mesaj 300");
    await app.scroll(1e6);
    await app.pages();
    expect(app.asked("sessions.read").length).toBe(before);
  });
});
