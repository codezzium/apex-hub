import { afterEach, describe, expect, test } from "bun:test";
import type { SessionItem, SessionStateWire, SessionSummary } from "@apex-hub/protocol";
import { ACCOUNTS_STRINGS } from "@apex-hub/web-accounts";
import { CHAT_STRINGS } from "@apex-hub/web-chat";
import { createI18n, LOCALES } from "@apex-hub/web-kit";
import { SIDEBAR_STRINGS } from "@apex-hub/web-sidebar";
import { SPACES_STRINGS } from "@apex-hub/web-spaces";
import { createHubStore } from "@apex-hub/web-store";
import { createSyncClient } from "@apex-hub/web-sync";
import { FakeNet, welcome } from "@apex-hub/web-sync/testing";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { loadWords } from "./late";
import { LiveApp } from "./live-app";
import { nextFrame } from "./next-frame";
import { APP_STRINGS } from "./strings";

let root: Root | null = null;
let shown: DocumentVisibilityState = "visible";

Object.defineProperty(document, "visibilityState", { configurable: true, get: () => shown });

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  shown = "visible";
  document.body.innerHTML = "";
  history.replaceState(null, "", "/");
});

const i18n = (() => {
  const value = createI18n("tr");
  for (const l of LOCALES) {
    value.add("chat", l, CHAT_STRINGS[l]);
    value.add("sidebar", l, SIDEBAR_STRINGS[l]);
    value.add("app", l, APP_STRINGS[l]);
    value.add("accounts", l, ACCOUNTS_STRINGS[l]);
    value.add("spaces", l, SPACES_STRINGS[l]);
  }
  return value;
})();

await loadWords(i18n);

const state = (sessionId: string, overrides: Partial<SessionStateWire> = {}): SessionStateWire => ({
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
  ...overrides,
});

const summary = (id: string, overrides: Partial<SessionStateWire> = {}): SessionSummary => ({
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
  state: state(id, overrides),
});

const says = (seq: number, text: string): SessionItem => ({
  seq,
  ts: seq,
  runId: "r1",
  stream: "out",
  kind: "assistant",
  subtype: null,
  lane: "main",
  visible: true,
  opId: null,
  payload: JSON.stringify({
    type: "assistant",
    message: { id: `m${seq}`, content: [{ type: "text", text }] },
  }),
});

async function start(
  list: readonly SessionSummary[],
  options: { readonly schedule?: (flush: () => void) => void } = {},
) {
  const net = new FakeNet();
  const sync = createSyncClient({ url: "ws://hub.test/ws", build: "test", socket: net.factory });
  let ids = 0;
  const store = createHubStore({
    sync,
    newId: () => {
      ids += 1;
      return `op-${ids}`;
    },
    ...options,
  });
  sync.start();
  net.last.open();
  net.last.receive(welcome());
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root?.render(<LiveApp i18n={i18n} store={store} />));
  const send = (topic: string, kind: string, data: unknown) =>
    act(async () => net.last.receive({ t: "ev", topic, kind, data }));
  await send("sidebar", "list", list);
  const row = (id: string) =>
    [...container.querySelectorAll<HTMLElement>(".srow")].find((found) =>
      found.textContent?.includes(`Oturum ${id}`),
    );
  return {
    container,
    send,
    signs: (id: string) => ({
      works: row(id)?.querySelector(".srow-work") != null,
      done: row(id)?.querySelector(".srow-dot") != null,
      gist: row(id)?.querySelector(".srow-g")?.textContent ?? "",
    }),
    open: async (id: string, items: readonly SessionItem[], now: SessionStateWire) => {
      await act(async () => row(id)?.querySelector<HTMLElement>(".srow-a")?.click());
      await send(`s:${id}`, "window", { items, olderSeq: null });
      await send(`s:${id}`, "state", now);
    },
    agree: async (op: string) => {
      const frame = net.last
        .frames("req")
        .filter((candidate) => candidate.op === op)
        .at(-1);
      await act(async () => net.last.receive({ t: "res", id: frame?.id, ok: true, data: null }));
    },
    told: (op: string) =>
      net.last
        .frames("req")
        .filter((frame) => frame.op === op)
        .map((frame) => frame.args),
    look: async (next: DocumentVisibilityState) => {
      shown = next;
      await act(async () => document.dispatchEvent(new Event("visibilitychange")));
    },
  };
}

describe("a session tells that it works and that it is done", () => {
  test("a session left alone turns, then says done in its row and in the tab title until it is opened", async () => {
    const app = await start([summary("a", { status: "busy", asked: "Testleri düzelt" }), summary("b")]);
    expect(app.signs("a")).toEqual({ works: true, done: false, gist: "Testleri düzelt" });
    expect(document.title).toBe("apex-hub");
    await app.send(
      "sidebar",
      "upsert",
      summary("a", { status: "background", contentSeq: 4, said: "Başlattım" }),
    );
    await act(async () => Bun.sleep(1050));
    expect(app.signs("a")).toMatchObject({ works: true, done: false });
    expect(document.title).toBe("apex-hub");
    const over = { status: "ready", contentSeq: 9, headSeq: 9, said: "Hepsi geçti." } as const;
    await app.send("sidebar", "upsert", summary("a", over));
    await act(async () => Bun.sleep(1050));
    expect(app.signs("a")).toEqual({ works: false, done: true, gist: "Hepsi geçti." });
    expect(document.title).toBe("1 oturum cevap bekliyor · apex-hub");
    await app.open("a", [says(9, "Hepsi geçti.")], state("a", over));
    expect(app.signs("a").done).toBe(false);
    expect(document.title).toBe("Oturum a · apex-hub");
    expect(app.told("sessions.read")).toEqual([{ sessionId: "a", seq: 9 }]);
    await act(async () => app.container.querySelectorAll<HTMLElement>(".srow-a")[1]?.click());
    expect(app.signs("a").done).toBe(false);
  });

  test("a session open in a tab nobody looks at calls from the tab title, and is read when the person is back", async () => {
    const app = await start([summary("a", { status: "busy" })]);
    await app.open("a", [says(1, "Bakıyorum")], state("a", { status: "busy", contentSeq: 1, headSeq: 1 }));
    expect(app.told("sessions.read")).toEqual([{ sessionId: "a", seq: 1 }]);
    await app.look("hidden");
    const over = { status: "ready", contentSeq: 3, headSeq: 3, said: "Bitti." } as const;
    await app.send("s:a", "events", { items: [says(3, "Bitti.")] });
    await app.send("s:a", "state", state("a", over));
    await act(async () => Bun.sleep(850));
    expect(document.title).toBe("1 oturum cevap bekliyor · Oturum a · apex-hub");
    expect(app.signs("a").done).toBe(false);
    await app.look("visible");
    expect(document.title).toBe("Oturum a · apex-hub");
  });

  test("a tab in the back, which draws no frames, still calls from its title", async () => {
    const app = await start([summary("a", { status: "busy" })], { schedule: nextFrame });
    await act(async () => Bun.sleep(100));
    const { requestAnimationFrame: ask } = globalThis;
    globalThis.requestAnimationFrame = () => 0;
    try {
      await app.look("hidden");
      const over = { status: "ready", contentSeq: 3, headSeq: 3, said: "Bitti." } as const;
      await app.send("sidebar", "upsert", summary("a", over));
      await act(async () => Bun.sleep(1500));
      expect(document.title).toBe("1 oturum cevap bekliyor · apex-hub");
      await app.send("sidebar", "upsert", summary("a", { ...over, readSeq: 3 }));
      await act(async () => Bun.sleep(600));
      expect(document.title).toBe("apex-hub");
    } finally {
      globalThis.requestAnimationFrame = ask;
    }
  });

  test("an end that is read on another device within a moment never shows here", async () => {
    const app = await start([summary("a", { status: "busy" }), summary("b")]);
    const seen: string[] = [];
    const look = () => seen.push(`${document.title} ${JSON.stringify(app.signs("a"))}`);
    await act(async () => Bun.sleep(1050));
    look();
    await app.send("sidebar", "upsert", summary("a", { contentSeq: 4, headSeq: 4 }));
    look();
    await act(async () => Bun.sleep(500));
    look();
    await app.send("sidebar", "upsert", summary("a", { contentSeq: 4, readSeq: 4, headSeq: 4 }));
    await act(async () => Bun.sleep(900));
    look();
    const works = JSON.stringify({ works: true, done: false, gist: "" });
    const still = JSON.stringify({ works: false, done: false, gist: "" });
    expect(seen).toEqual([
      `apex-hub ${works}`,
      `apex-hub ${works}`,
      `apex-hub ${works}`,
      `apex-hub ${still}`,
    ]);
  });

  test("a mark that comes from another window is not read away by the open session", async () => {
    const over = { status: "ready", contentSeq: 2, headSeq: 2 } as const;
    const app = await start([summary("a", over), summary("b")]);
    await app.open("a", [says(2, "Tamam")], state("a", over));
    expect(app.told("sessions.read")).toHaveLength(1);
    await app.agree("sessions.read");
    await act(async () => Bun.sleep(1100));
    await app.send("sidebar", "upsert", summary("a", { ...over, readSeq: 2, marked: true }));
    expect(app.told("sessions.read")).toHaveLength(1);
    await act(async () => app.container.querySelectorAll<HTMLElement>(".srow-a")[1]?.click());
    await act(async () => Bun.sleep(850));
    expect(app.signs("a").done).toBe(true);
    await act(async () => app.container.querySelectorAll<HTMLElement>(".srow-a")[0]?.click());
    expect(app.told("sessions.read")).toHaveLength(2);
    expect(app.signs("a").done).toBe(false);
  });

  test("a session marked as unread stays so while it is open, until Claude writes again", async () => {
    const over = { status: "ready", contentSeq: 2, readSeq: 2, headSeq: 2 } as const;
    const app = await start([summary("a", over)]);
    await app.open("a", [says(2, "Tamam")], state("a", over));
    expect(app.told("sessions.read")).toEqual([]);
    await act(async () =>
      app.container
        .querySelector<HTMLElement>('[aria-label="Oturum işlemleri"], .topbar [aria-haspopup]')
        ?.click(),
    );
    const entry = [...document.body.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
      (item) => item.textContent === "Okunmadı say",
    );
    await act(async () => entry?.click());
    expect(app.told("sessions.unread")).toEqual([{ sessionId: "a" }]);
    await app.send("sidebar", "upsert", summary("a", { ...over, marked: true }));
    expect(app.told("sessions.read")).toEqual([]);
    await app.send("s:a", "events", { items: [says(5, "Bir şey daha")] });
    await app.send("s:a", "state", state("a", { ...over, marked: true, contentSeq: 5, headSeq: 5 }));
    expect(app.told("sessions.read")).toEqual([{ sessionId: "a", seq: 5 }]);
  });
});
