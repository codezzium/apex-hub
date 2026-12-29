import { afterEach, beforeEach, describe, expect, jest, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { classifyLine } from "@apex-hub/core-transcript";
import {
  DEFAULT_SETTINGS,
  type ErrorDetail,
  type SessionItem,
  type SessionStateWire,
  type SessionSummary,
  type SpaceSummary,
  type UploadedFile,
} from "@apex-hub/protocol";
import { ACCOUNTS_STRINGS } from "@apex-hub/web-accounts";
import type { AdminApi } from "@apex-hub/web-admin";
import {
  CHAT_STRINGS,
  createFiles,
  type DraftPort,
  type FileKeep,
  type FilePort,
  memoryDrafts,
  restoreDraft,
} from "@apex-hub/web-chat";
import { createI18n, LOCALES } from "@apex-hub/web-kit";
import { PHONE, pickFiles, settleKit, widthOf } from "@apex-hub/web-kit/testing";
import { DEFAULT_VIEW, SIDEBAR_STRINGS } from "@apex-hub/web-sidebar";
import { SPACES_STRINGS } from "@apex-hub/web-spaces";
import { createHubStore, type OutboxPort, type StoreOptions } from "@apex-hub/web-store";
import { createSyncClient } from "@apex-hub/web-sync";
import { FakeNet, type FakeSocket, welcome } from "@apex-hub/web-sync/testing";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { claudeAsks } from "./claude-asks";
import { browserDrafts } from "./drafts";
import { browserFiles } from "./kept-files";
import {
  ACCOUNTS_PAGE,
  ADMIN_PAGE,
  CHAT_PANELS,
  DESK_TOOLS,
  LATER_PAGES,
  loadSignIn,
  loadWords,
  SIDE_TOOLS,
  SPACES_PAGE,
} from "./late";
import { LiveApp, type Signed } from "./live-app";
import type { Appearance, Look } from "./look";
import { browserOutbox } from "./outbox";
import { type LayoutPrefs, memoryPrefs } from "./prefs";
import { comeBack } from "./returned";
import { settingsSource } from "./settings";
import { spacesSource } from "./spaces";
import { APP_STRINGS } from "./strings";

let root: Root | null = null;

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
  history.replaceState(null, "", "/");
  localStorage.clear();
  sessionStorage.clear();
  if (jest.isFakeTimers()) {
    jest.advanceTimersByTime(1);
    jest.useRealTimers();
  }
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

await Promise.all([
  ACCOUNTS_PAGE.load(i18n),
  ADMIN_PAGE.load(i18n),
  CHAT_PANELS.load(i18n),
  DESK_TOOLS.load(i18n),
  LATER_PAGES.load(i18n),
  SIDE_TOOLS.load(i18n),
  SPACES_PAGE.load(i18n),
  loadSignIn(i18n),
  loadWords(i18n),
]);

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

const summary = (id: string, overrides: Partial<SessionSummary> = {}): SessionSummary => ({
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
  state: state(id),
  ...overrides,
});

const userItem = (seq: number, text: string): SessionItem => ({
  seq,
  ts: seq,
  runId: null,
  stream: "hub",
  kind: "user_input",
  subtype: null,
  lane: "main",
  visible: true,
  opId: null,
  payload: JSON.stringify({ type: "user", message: { role: "user", content: [{ type: "text", text }] } }),
});

const takenItem = (seq: number, id: string): SessionItem => ({
  ...userItem(seq, ""),
  stream: "out",
  kind: "command_lifecycle",
  visible: false,
  payload: JSON.stringify({ type: "command_lifecycle", command_uuid: id, state: "started" }),
});

const HIDDEN_KINDS = new Set([
  "system",
  "command_lifecycle",
  "rate_limit_event",
  "control_response",
  "control_cancel_request",
]);

function claudeItems(name: string, from = 1): SessionItem[] {
  return readFileSync(
    join(
      import.meta.dir,
      "..",
      "..",
      "..",
      "packages",
      "core",
      "transcript",
      "fixtures",
      "claude-2.1.346",
      `${name}.jsonl`,
    ),
    "utf8",
  )
    .split("\n")
    .filter(Boolean)
    .map((line, index) => {
      const classified = classifyLine(line);
      return {
        seq: from + index,
        ts: from + index,
        runId: "r1",
        stream: "out" as const,
        kind: classified.kind,
        subtype: classified.subtype,
        lane: classified.lane,
        visible: !HIDDEN_KINDS.has(classified.kind),
        opId: null,
        payload: line,
      };
    });
}

interface App {
  readonly container: HTMLElement;
  readonly socket: () => FakeSocket;
  receive(frame: object): Promise<void>;
  click(element: Element | null): Promise<void>;
  reply(op: string, data: unknown): Promise<Record<string, unknown>>;
  fail(op: string, code: string, detail?: ErrorDetail): Promise<void>;
}

interface Kept {
  readonly outbox?: OutboxPort;
  readonly drafts?: DraftPort;
  readonly files?: FilePort;
  readonly onReturned?: StoreOptions["onReturned"];
  readonly onExpired?: StoreOptions["onExpired"];
  readonly now?: () => number;
  readonly spaces?: boolean;
  readonly settings?: boolean;
  readonly appearance?: Appearance;
  readonly admin?: AdminApi;
  readonly asks?: boolean;
}

async function start(signed?: Signed, prefs?: LayoutPrefs, kept: Kept = {}): Promise<App> {
  const net = new FakeNet();
  const sync = createSyncClient({ url: "ws://hub.test/ws", build: "test", socket: net.factory });
  let ids = 0;
  const store = createHubStore({
    sync,
    newId: () => {
      ids += 1;
      return `op-${ids}`;
    },
    ...(kept.outbox === undefined ? {} : { outbox: kept.outbox }),
    ...(kept.onReturned === undefined ? {} : { onReturned: kept.onReturned }),
    ...(kept.onExpired === undefined ? {} : { onExpired: kept.onExpired }),
    ...(kept.now === undefined ? {} : { now: kept.now }),
  });
  sync.start();
  net.last.open();
  net.last.receive(welcome());
  const container = document.createElement("div");
  document.body.append(container);
  const { admin } = kept;
  root = createRoot(container);
  await act(async () =>
    root?.render(
      <LiveApp
        i18n={i18n}
        store={store}
        {...(signed === undefined ? {} : { signed })}
        {...(prefs === undefined ? {} : { prefs })}
        {...(kept.drafts === undefined ? {} : { drafts: kept.drafts })}
        {...(kept.files === undefined ? {} : { files: kept.files })}
        {...(kept.spaces === true ? { spaces: spacesSource(sync, () => "space-op") } : {})}
        {...(kept.settings === true ? { settings: settingsSource(sync, () => "settings-op") } : {})}
        {...(kept.appearance === undefined ? {} : { appearance: kept.appearance })}
        {...(admin === undefined ? {} : { admin: () => admin })}
        {...(kept.asks === true ? { asks: claudeAsks(sync, () => "ask-op") } : {})}
      />,
    ),
  );
  const answered = new Set<unknown>();
  const request = (op: string) => {
    const frame = net.last
      .frames("req")
      .find((candidate) => candidate.op === op && !answered.has(candidate.id));
    if (frame === undefined) {
      throw new Error(`no ${op} request`);
    }
    answered.add(frame.id);
    return frame;
  };
  const receive = async (frame: object) => {
    await act(async () => net.last.receive(frame));
  };
  return {
    container,
    socket: () => net.last,
    receive,
    click: async (element) => {
      if (!(element instanceof HTMLElement)) {
        throw new Error("nothing to click");
      }
      await act(async () => element.click());
    },
    reply: async (op, data) => {
      const frame = request(op);
      await receive({ t: "res", id: frame.id, ok: true, data });
      return frame;
    },
    fail: async (op, code, detail) => {
      const frame = request(op);
      await receive({ t: "res", id: frame.id, ok: false, err: { code, retry: true, detail } });
    },
  };
}

const composerOf = (app: App): HTMLTextAreaElement => {
  const area = app.container.querySelector("textarea");
  if (area === null) {
    throw new Error("no composer");
  }
  return area;
};

const typeInto = async (app: App, text: string): Promise<void> => {
  const area = composerOf(app);
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(area, text);
    area.dispatchEvent(new Event("input", { bubbles: true }));
  });
};

const pressSend = async (app: App): Promise<void> => {
  const area = composerOf(app);
  await act(async () => {
    area.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true }));
  });
};

const sends = (app: App) =>
  app
    .socket()
    .frames("req")
    .filter((frame) => frame.op === "sessions.send")
    .map((frame) => [frame.args, frame.opId]);

const keptKeys = () =>
  Object.keys(localStorage)
    .filter((key) => key.startsWith("apex.draft.") || key.startsWith("apex.outbox."))
    .sort();

const pickFrom = async (app: App, trigger: Element | null | undefined, text: string): Promise<string[]> => {
  await act(async () => {
    if (trigger instanceof HTMLElement) {
      trigger.click();
    }
    await new Promise((resolve) => setTimeout(resolve, 30));
  });
  const items = [...document.body.querySelectorAll<HTMLElement>(".select-item")];
  const shown = items.map((item) => item.textContent ?? "");
  await act(async () => {
    items.find((item) => item.textContent?.startsWith(text))?.click();
    await new Promise((resolve) => setTimeout(resolve, 30));
  });
  expect(app.container.querySelector(".ns-card")).not.toBeNull();
  return shown;
};

const timePasses = (ms: number): Promise<void> =>
  act(async () => {
    jest.advanceTimersByTime(ms);
  });

const goBackTo = async (hash: string): Promise<void> => {
  location.hash = hash;
  await timePasses(1);
};

const choose = async (app: App, trigger: Element | null | undefined, label: string): Promise<void> => {
  await app.click(trigger ?? null);
  const entry = [...document.body.querySelectorAll('[role="menu"] [role^="menuitem"]')].find(
    ({ textContent }) => textContent === label,
  );
  await app.click(entry ?? null);
};

const menuOfMessage = (app: App, at: number) => app.container.querySelectorAll(".msg-more")[at];

const menuOfSession = (app: App) => app.container.querySelector('.topbar-actions [aria-haspopup="menu"]');

const linkOf = (app: App, name: string) =>
  [...app.container.querySelectorAll(".srow-a, .side-link")].find((link) =>
    link.textContent?.includes(name),
  ) ?? null;

const askedFor = (app: App, op: string) =>
  app
    .socket()
    .frames("req")
    .filter((frame) => frame.op === op)
    .map((frame) => frame.args);

const chatTitle = (app: App) => app.container.querySelector(".topbar-title")?.textContent;

const windowTitle = () => document.body.querySelector('[role="dialog"] h2')?.textContent ?? null;

const toasts = () => [...document.body.querySelectorAll(".toast-text")].map((item) => item.textContent);

const arrive = async (app: App, id: string, items: readonly SessionItem[] = []): Promise<void> => {
  await app.receive({ t: "ev", topic: `s:${id}`, kind: "window", data: { items, olderSeq: null } });
  await app.receive({ t: "ev", topic: `s:${id}`, kind: "state", data: state(id) });
};

const TAKE_BACK = "Dosyaları buraya geri al…";

const ONE_FILE = { files: ["README.md"], more: 0, added: 1, removed: 1, mark: "one" };

async function twoSessions(prefs?: LayoutPrefs): Promise<App> {
  history.replaceState(null, "", "#/s/a");
  await new Promise((resolve) => setTimeout(resolve, 0));
  jest.useFakeTimers();
  const app = await start(undefined, prefs, { drafts: memoryDrafts(), asks: true });
  await app.receive({ t: "ev", topic: "sidebar", kind: "list", data: [summary("a"), summary("b")] });
  await arrive(app, "a", [
    { ...userItem(1, "ilk iş"), opId: "m1" },
    takenItem(2, "m1"),
    { ...userItem(3, "ikinci iş"), opId: "m2" },
    takenItem(4, "m2"),
  ]);
  return app;
}

const rowTitles = (container: HTMLElement) =>
  [...container.querySelectorAll(".srow-t")].map((element) => element.textContent);

function fakeAdmin(calls: string[]): AdminApi {
  return {
    overview: async () => {
      calls.push("overview");
      return {
        hubId: "hub1",
        people: [
          {
            id: "u1",
            username: "ayse",
            displayName: "Ayşe",
            admin: true,
            hasPassword: true,
            grants: 0,
            teams: 0,
          },
        ],
        spaces: [],
      };
    },
    setAdmin: async () => undefined,
    markHubHost: async () => undefined,
    refreshMachine: async () => undefined,
    removeMachine: async () => [],
    createPerson: async () => {
      throw new Error("not used");
    },
    resetLink: async () => "x",
    deletePerson: async () => [],
    removeGrant: async () => [],
    deleteTeam: async () => [],
    preview: async () => ({ busy: 0, looping: 0, idle: 0 }),
    log: async () => [],
    setPool: async () => undefined,
    stopPool: async () => undefined,
    hostCheck: async () => {
      throw new Error("not used");
    },
    hostRun: async () => undefined,
    containerTargets: async () => ({ people: [], teams: [] }),
    createContainer: async (input) => input.name,
    claudeUpdates: async () => ({
      latest: null,
      checkedAt: null,
      error: null,
      running: false,
      everyMinutes: 60,
      targets: [],
    }),
    checkClaudeUpdates: async () => ({
      latest: null,
      checkedAt: null,
      error: null,
      running: true,
      everyMinutes: 60,
      targets: [],
    }),
  };
}

describe("live app", () => {
  test("shows the sidebar, opens a session from a click and renders its window", async () => {
    const app = await start();
    await app.receive({
      t: "ev",
      topic: "sidebar",
      kind: "list",
      data: [summary("a"), summary("b", { machineName: "build", cwd: "/srv", updatedAt: 1 })],
    });
    expect(rowTitles(app.container)).toEqual(["Oturum a", "Oturum b"]);
    expect(app.container.querySelectorAll(".sgroup")).toHaveLength(2);
    expect(app.container.querySelector(".notice-view")?.textContent).toContain("Bir oturum seç");
    expect(app.container.querySelector(".conn")?.hasAttribute("data-live")).toBe(true);

    await app.click(app.container.querySelector(".srow-a"));
    expect(location.hash).toBe("#/s/a");
    expect(app.socket().frames("sub")).toEqual([{ t: "sub", topic: "s:a" }]);
    expect(app.container.querySelector(".topbar-title")?.textContent).toBe("Oturum a");
    expect(app.container.querySelector(".log-empty")).toBeNull();

    await app.receive({
      t: "ev",
      topic: "s:a",
      kind: "window",
      data: { items: [userItem(1, "merhaba")], olderSeq: null },
    });
    await app.receive({ t: "ev", topic: "s:a", kind: "state", data: state("a", { status: "busy" }) });
    expect([...app.container.querySelectorAll(".ev")].map((row) => row.textContent)).toEqual(["merhaba"]);
    expect(app.container.querySelector(".ev[data-enter]")).toBeNull();
    expect(app.container.querySelector(".state")?.textContent).toBe("çalışıyor");
  });

  test("sends with an opId and shows a short notice when an action fails", async () => {
    history.replaceState(null, "", "#/s/a");
    const app = await start();
    await app.receive({ t: "ev", topic: "sidebar", kind: "list", data: [summary("a")] });
    expect(app.socket().frames("sub")).toEqual([{ t: "sub", topic: "s:a" }]);
    await app.receive({ t: "ev", topic: "s:a", kind: "window", data: { items: [], olderSeq: null } });
    await app.receive({ t: "ev", topic: "s:a", kind: "state", data: state("a", { status: "busy" }) });
    const area = app.container.querySelector("textarea");
    if (area === null) {
      throw new Error("no textarea");
    }
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(area, "selam");
      area.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      area.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true }));
    });
    const sent = await app.reply("sessions.send", { seq: 1 });
    expect([sent.args, sent.opId]).toEqual([{ sessionId: "a", text: "selam" }, "op-1"]);
    await app.click(app.container.querySelector('button[data-tip="Kes"]'));
    await app.fail("sessions.interrupt", "machine_offline");
    await act(async () => Bun.sleep(30));
    expect(document.body.querySelector(".toast-root")?.textContent).toBe(
      "Claude kesilemedi.Makineye ulaşılamıyor. Açık olduğuna bak, sonra yeniden dene.",
    );
  });

  test("an interrupt that only got the waiting message back gives the text back and says that Claude goes on", async () => {
    const app = await twoSessions();
    await app.receive({ t: "ev", topic: "s:a", kind: "state", data: state("a", { status: "busy" }) });
    const interrupt = () => app.click(app.container.querySelector('button[data-tip="Kes"]'));
    await interrupt();
    await app.reply("sessions.interrupt", { opIds: ["m2"], failed: { problem: "claude_no_answer" } });
    await timePasses(30);
    expect(composerOf(app).value).toBe("ikinci iş");
    const [said] = toasts();
    expect(said).toStartWith("Claude kesilemedi.");
    expect(said).not.toContain("claude_no_answer");
  });

  test("a message in line is taken back with its own button and returns to the message box", async () => {
    history.replaceState(null, "", "#/s/a");
    const app = await start(undefined, undefined, { drafts: memoryDrafts() });
    await app.receive({ t: "ev", topic: "sidebar", kind: "list", data: [summary("a")] });
    const life = (seq: number, id: string, step: string): SessionItem => ({
      ...userItem(seq, ""),
      kind: "command_lifecycle",
      visible: false,
      payload: JSON.stringify({ type: "command_lifecycle", command_uuid: id, state: step }),
    });
    const items = [
      { ...userItem(1, "ilk iş"), opId: "m1" },
      life(2, "m1", "started"),
      { ...userItem(3, "ikinci iş"), opId: "m2" },
      life(4, "m2", "queued"),
      { ...userItem(5, "üçüncü iş"), opId: "m3" },
      life(6, "m3", "queued"),
    ];
    await app.receive({ t: "ev", topic: "s:a", kind: "window", data: { items, olderSeq: null } });
    await app.receive({ t: "ev", topic: "s:a", kind: "state", data: state("a", { status: "busy" }) });
    const buttons = (name: string) =>
      [...app.container.querySelectorAll(".ev-line-act")].filter(({ textContent }) => textContent === name);
    expect(["Şimdi gönder", "Düzenle", "Sil"].map((name) => buttons(name).length)).toEqual([2, 2, 2]);
    await app.click(buttons("Şimdi gönder")[1] ?? null);
    expect(buttons("Sil")).toHaveLength(1);
    await app.fail("sessions.sendNow", "conflict", { problem: "answer_first" });
    await act(async () => Bun.sleep(30));
    expect(document.body.querySelector(".toast-root")?.textContent).toStartWith("Mesaj hemen gönderilemedi.");
    expect(buttons("Sil")).toHaveLength(2);
    await app.click(document.body.querySelector(".toast-close"));
    await app.click(buttons("Sil")[1] ?? null);
    expect((await app.reply("sessions.takeBack", { opIds: ["m3"] })).args).toMatchObject({ messageId: "m3" });
    expect(composerOf(app).value).toBe("");
    await app.click(buttons("Düzenle")[0] ?? null);
    const asked = await app.reply("sessions.takeBack", { opIds: ["m2"] });
    expect(asked.args).toEqual({ sessionId: "a", messageId: "m2" });
    expect(composerOf(app).value).toBe("ikinci iş");
    await app.click(buttons("Düzenle")[1] ?? null);
    await app.fail("sessions.takeBack", "conflict", { problem: "message_taken" });
    await act(async () => Bun.sleep(30));
    expect(document.body.querySelector(".toast-root")?.textContent).toBe(
      "Mesaj geri alınamadı.Claude bu mesajı okumaya başladı. İşini durdurmak istersen Kes'e bas.",
    );
    expect(composerOf(app).value).toBe("ikinci iş");
    await app.click(buttons("Şimdi gönder")[0] ?? null);
    expect((await app.reply("sessions.sendNow", null)).args).toEqual({ sessionId: "a", messageId: "m2" });
    expect(buttons("Sil")).toHaveLength(1);
  });

  test("a new session from a message opens with that message in its box, and a refusal says why", async () => {
    history.replaceState(null, "", "#/s/a");
    const app = await start(undefined, undefined, { drafts: memoryDrafts() });
    await app.receive({ t: "ev", topic: "sidebar", kind: "list", data: [summary("a", { title: "Sepet" })] });
    const items = [
      { ...userItem(1, "ilk iş"), opId: "m1" },
      takenItem(2, "m1"),
      { ...userItem(3, "ikinci iş"), opId: "m2" },
      takenItem(4, "m2"),
    ];
    await app.receive({ t: "ev", topic: "s:a", kind: "window", data: { items, olderSeq: null } });
    const pick = async (at: number) => {
      await act(async () => {
        app.container.querySelectorAll<HTMLElement>(".msg-more")[at]?.click();
        await Bun.sleep(20);
      });
      const entry = [...document.body.querySelectorAll('[role="menu"] [role^="menuitem"]')].find(
        ({ textContent }) => textContent === "Buradan yeni oturum aç",
      );
      await app.click(entry ?? null);
    };
    await pick(0);
    await app.fail("sessions.fork", "conflict", { problem: "nothing_to_fork" });
    await act(async () => Bun.sleep(30));
    expect(document.body.querySelector(".toast-root")?.textContent).toBe(
      "Kopya açılamadı.Claude bu noktadan önce bir şey yanıtlamamış. Bunun yerine yeni oturum aç.",
    );
    await pick(1);
    const copy = summary("b", { title: "Sepet (kopya)" });
    const asked = await app.reply("sessions.fork", { session: copy, text: "ikinci iş" });
    expect(asked.args).toEqual({ sessionId: "a", messageId: "m2", title: "Sepet (kopya)" });
    await act(async () => Bun.sleep(20));
    expect(location.hash).toBe("#/s/a");
    await app.receive({ t: "ev", topic: "s:b", kind: "window", data: { items: [], olderSeq: null } });
    await app.receive({ t: "ev", topic: "s:b", kind: "state", data: state("b") });
    await act(async () => Bun.sleep(20));
    expect(location.hash).toBe("#/s/b");
    expect(app.container.querySelector(".topbar-title")?.textContent).toBe("Sepet (kopya)");
    expect(composerOf(app).value).toBe("ikinci iş");
  });

  test("/resume lists the past conversations of the folder and opens the picked one", async () => {
    history.replaceState(null, "", "#/s/a");
    const app = await start();
    await app.receive({ t: "ev", topic: "sidebar", kind: "list", data: [summary("a", { title: "Sepet" })] });
    await app.receive({ t: "ev", topic: "s:a", kind: "window", data: { items: [], olderSeq: null } });
    await typeInto(app, "/resume kargo");
    await pressSend(app);
    expect(composerOf(app).value).toBe("");
    expect(sends(app)).toEqual([]);
    const talk = {
      id: "0f0e0d0c-1111-4222-8333-444455556666",
      title: "Kargo ücreti",
      asked: "bitir",
      folder: "/home/dev/shop",
      startedIn: null,
      bytes: 2048,
      at: 1,
      sessionId: null,
    };
    const other = { ...talk, id: "0f0e0d0c-1111-4222-8333-444455557777", title: "Başka iş" };
    const asked = await app.reply("sessions.past", { conversations: [talk, other], older: 0, lost: 0 });
    expect(asked.args).toEqual({ grantId: "g1", folder: "/home/dev/shop" });
    const rows = () => [...document.body.querySelectorAll<HTMLElement>(".past-row")];
    expect(rows().map((row) => row.querySelector(".past-name")?.textContent)).toEqual(["Kargo ücreti"]);
    await app.click(rows()[0] ?? null);
    const brought = await app.reply("sessions.bring", summary("b", { title: "Kargo ücreti" }));
    expect(brought.args).toEqual({ grantId: "g1", folder: "/home/dev/shop", id: talk.id });
    await app.receive({ t: "ev", topic: "s:b", kind: "window", data: { items: [], olderSeq: null } });
    await app.receive({ t: "ev", topic: "s:b", kind: "state", data: state("b") });
    await act(async () => Bun.sleep(30));
    expect(location.hash).toBe("#/s/b");
    expect(rows()).toEqual([]);
    expect(app.container.querySelector(".topbar-title")?.textContent).toBe("Kargo ücreti");
  });

  test("messages written outside are asked for in the session's menu, and the answer is told in words", async () => {
    history.replaceState(null, "", "#/s/a");
    const app = await start();
    await app.receive({ t: "ev", topic: "sidebar", kind: "list", data: [summary("a", { title: "Sepet" })] });
    await app.receive({ t: "ev", topic: "s:a", kind: "window", data: { items: [], olderSeq: null } });
    const pick = async () => {
      await app.click(app.container.querySelector('.topbar-actions [aria-label="Diğer"]'));
      await act(async () => Bun.sleep(20));
      const entry = [...document.body.querySelectorAll('[role="menu"] [role^="menuitem"]')].find(
        ({ textContent }) => textContent === "Dışarıda yazılanları al",
      );
      await app.click(entry ?? null);
      await act(async () => Bun.sleep(20));
    };
    const told = async () => {
      await act(async () => Bun.sleep(30));
      return document.body.querySelector(".toast-root")?.textContent ?? "";
    };
    const nothing = { messages: 0, working: false, older: false, apart: 0 };
    await pick();
    const asked = await app.reply("sessions.takeOutside", { ...nothing, messages: 3 });
    expect(asked.args).toEqual({ sessionId: "a" });
    expect(await told()).toContain("3 mesaj eklendi.");
    await pick();
    await app.reply("sessions.takeOutside", { ...nothing, apart: 2 });
    expect(await told()).toContain("Claude onları bilmiyor.");
    await pick();
    await app.fail("sessions.takeOutside", "conflict", { problem: "outside_busy" });
    expect(await told()).toContain("Bitince yeniden dene.");
    const card = () => app.container.querySelector(".out-card");
    expect(card()).toBeNull();
    await app.receive({
      t: "ev",
      topic: "s:a",
      kind: "state",
      data: state("a", { outside: { messages: 2, working: false } }),
    });
    expect(card()?.textContent).toContain("2 mesaj burada görünmüyor.");
    const get = () => card()?.querySelector<HTMLButtonElement>(".out-get") ?? null;
    await app.click(get());
    expect(get()?.disabled).toBe(true);
    await app.reply("sessions.takeOutside", { ...nothing, messages: 2 });
    await app.receive({
      t: "ev",
      topic: "s:a",
      kind: "state",
      data: state("a", { outside: { messages: 0, working: true } }),
    });
    expect(card()?.textContent).toContain("şu an hub'ın dışında çalışıyor");
    expect(get()).toBeNull();
    await app.click(card()?.querySelector(".out-close") ?? null);
    expect(card()).toBeNull();
    await app.receive({ t: "ev", topic: "s:a", kind: "state", data: state("a") });
    expect(card()).toBeNull();
  });

  test("a copy that takes long says so, and a second choice meanwhile makes no second copy", async () => {
    const app = await twoSessions();
    await choose(app, menuOfMessage(app, 1), "Buradan yeni oturum aç");
    await choose(app, menuOfMessage(app, 0), "Buradan yeni oturum aç");
    await timePasses(590);
    expect(toasts()).toEqual([]);
    await timePasses(20);
    expect(toasts()).toEqual(["Oturum kopyalanıyor…"]);
    await choose(app, menuOfSession(app), "Kopyasını aç");
    const title = "Oturum a (kopya)";
    expect(askedFor(app, "sessions.fork")).toEqual([{ sessionId: "a", messageId: "m2", title }]);
    await app.reply("sessions.fork", { session: summary("c", { title }), text: "ikinci iş" });
    await arrive(app, "c");
    await timePasses(400);
    expect(toasts()).toEqual(["Oturum kopyalanıyor…"]);
    await timePasses(200);
    expect(toasts()).toEqual([]);
    expect([location.hash, chatTitle(app), composerOf(app).value]).toEqual(["#/s/c", title, "ikinci iş"]);
    await choose(app, menuOfSession(app), "Kopyasını aç");
    expect(askedFor(app, "sessions.fork")).toHaveLength(2);
  });

  test("a copy that fails takes its sign away, says why, and can be asked for again", async () => {
    const app = await twoSessions();
    await choose(app, menuOfSession(app), "Kopyasını aç");
    await timePasses(2000);
    expect(toasts()).toEqual(["Oturum kopyalanıyor…"]);
    await app.fail("sessions.fork", "machine_offline");
    expect(toasts()).toEqual([
      "Kopya açılamadı.Makineye ulaşılamıyor. Açık olduğuna bak, sonra yeniden dene.",
    ]);
    expect(location.hash).toBe("#/s/a");
    await choose(app, menuOfSession(app), "Kopyasını aç");
    expect(askedFor(app, "sessions.fork")).toHaveLength(2);
    await app.reply("sessions.fork", { session: summary("c"), text: null });
    await arrive(app, "c");
    expect(location.hash).toBe("#/s/c");
  });

  const startToWrite = async (app: App) => {
    await arrive(app, "b");
    await typeInto(app, "yarım kalan");
    composerOf(app).focus();
  };
  const waysToLeave: readonly (readonly [string, string, (app: App) => Promise<void>])[] = [
    [
      "to another session",
      "#/s/b",
      async (app) => {
        await app.click(linkOf(app, "Oturum b"));
        await startToWrite(app);
      },
    ],
    [
      "with the browser's Back",
      "#/s/b",
      async (app) => {
        await goBackTo("#/s/b");
        await startToWrite(app);
      },
    ],
    ["to another page", "#/accounts", (app) => app.click(linkOf(app, "Claude hesapları"))],
    [
      "to a window over the chat",
      "#/s/a",
      async (app) => {
        await choose(app, menuOfSession(app), "MCP sunucuları");
        await app.reply("sessions.mcp", { servers: [] });
        await timePasses(50);
        expect(windowTitle()).toBe("MCP sunucuları");
      },
    ],
    [
      "to the question before deleting the session",
      "#/s/a",
      async (app) => {
        await choose(app, menuOfSession(app), "Sil");
        await timePasses(50);
        expect(document.querySelector(".dialog h2")?.textContent).toBe("Oturum silinsin mi?");
      },
    ],
    [
      "to the title of the session",
      "#/s/a",
      async (app) => {
        await choose(app, menuOfSession(app), "Yeniden adlandır");
        await timePasses(50);
        expect(document.activeElement?.className).toBe("topbar-title-input");
      },
    ],
    [
      "to another message, which is sent already",
      "#/s/a",
      async (app) => {
        await typeInto(app, "üçüncü iş");
        await pressSend(app);
        composerOf(app).focus();
      },
    ],
    [
      "to the next message",
      "#/s/a",
      async (app) => {
        await typeInto(app, "yarım kal");
        composerOf(app).focus();
      },
    ],
  ];
  for (const [how, place, leave] of waysToLeave) {
    test(`a copy that is ready after the person went on ${how} waits behind a button`, async () => {
      const app = await twoSessions();
      await choose(app, menuOfMessage(app, 1), "Buradan yeni oturum aç");
      await leave(app);
      const seen = () => [location.hash, chatTitle(app), app.container.querySelector("textarea")?.value];
      const before = seen();
      const inUse = document.activeElement;
      expect(before[0]).toBe(place);
      const title = "Oturum a (kopya)";
      await app.reply("sessions.fork", { session: summary("c", { title }), text: "ikinci iş" });
      await arrive(app, "c");
      expect(seen()).toEqual(before);
      expect(document.activeElement === inUse).toBe(true);
      expect(toasts()).toEqual([`“${title}” hazır.`]);
      const button = document.body.querySelector(".toast-action");
      expect(button?.textContent).toBe("Oturumu aç");
      await app.click(button);
      expect(seen()).toEqual(["#/s/c", title, "ikinci iş"]);
      expect(toasts()).toEqual([]);
    });
  }

  test("what is asked or typed about a session goes when another one takes its place", async () => {
    const app = await twoSessions();
    const open: readonly (readonly [string, () => Promise<void>, string])[] = [
      ["delete", () => choose(app, menuOfSession(app), "Sil"), ".dialog"],
      ["rename", () => choose(app, menuOfSession(app), "Yeniden adlandır"), ".topbar-title-input"],
      ["menu", () => app.click(menuOfSession(app)), '[role="menu"]'],
    ];
    for (const [what, start, place] of open) {
      const there = () => document.querySelector(place) !== null;
      await start();
      await timePasses(50);
      expect([what, there()]).toEqual([what, true]);
      await goBackTo("#/s/b");
      await timePasses(300);
      expect([what, chatTitle(app), there()]).toEqual([what, "Oturum b", false]);
      await goBackTo("#/s/a");
      await timePasses(300);
      expect([what, there()]).toEqual([what, false]);
    }
    expect([...askedFor(app, "sessions.delete"), ...askedFor(app, "sessions.rename")]).toEqual([]);
  });

  test("a long chat stays on screen while the mouse rests on another session and while its copy is made ready", async () => {
    const app = await twoSessions();
    const data = "A".repeat(2_100_000);
    const content = [{ type: "image", source: { type: "base64", media_type: "image/png", data } }];
    const message = { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content }] };
    const picture: SessionItem = {
      ...userItem(5, ""),
      stream: "out",
      kind: "user",
      payload: JSON.stringify({ type: "user", message }),
    };
    await app.receive({ t: "ev", topic: "s:a", kind: "events", data: { items: [picture] } });
    const chat = () =>
      [...app.container.querySelectorAll(".ev-user")].map((row) => row.querySelector(".bubble")?.textContent);
    const opened = () => app.socket().frames("sub").at(-1)?.topic;
    const whole = ["ilk iş", "ikinci iş"];
    expect([opened(), chat()]).toEqual(["s:a", whole]);
    act(() => {
      linkOf(app, "Oturum b")?.dispatchEvent(
        new PointerEvent("pointerover", { bubbles: true, pointerType: "mouse" }),
      );
    });
    await timePasses(200);
    expect([opened(), chat()]).toEqual(["s:b", whole]);
    await choose(app, menuOfSession(app), "Kopyasını aç");
    await app.reply("sessions.fork", { session: summary("c"), text: null });
    expect([opened(), chat()]).toEqual(["s:c", whole]);
  });

  test("a server that wants something has a sign under the box, and its window asks the hub and closes with the session", async () => {
    history.replaceState(null, "", "#/s/a");
    const app = await start(undefined, undefined, { asks: true });
    await app.receive({ t: "ev", topic: "sidebar", kind: "list", data: [summary("a"), summary("b")] });
    await app.receive({ t: "ev", topic: "s:a", kind: "window", data: { items: [], olderSeq: null } });
    const sign = () => app.container.querySelector<HTMLElement>(".cstatus-servers");
    expect(sign()).toBeNull();
    const mcp = [
      { name: "tracker", state: "needs-auth" as const },
      { name: "db", state: "failed" as const },
    ];
    await app.receive({ t: "ev", topic: "s:a", kind: "state", data: state("a", { mcp: mcp.slice(0, 1) }) });
    expect(sign()?.textContent).toBe("tracker giriş istiyor");
    await app.receive({ t: "ev", topic: "s:a", kind: "state", data: state("a", { mcp }) });
    expect(sign()?.textContent).toBe("2 MCP sunucusu seni bekliyor");
    await app.click(sign());
    const servers = [
      { name: "db", state: "failed", scope: "project", tools: null, error: "no such command" },
    ];
    const asked = await app.reply("sessions.mcp", { servers });
    expect(asked.args).toEqual({ sessionId: "a" });
    expect(document.body.querySelector(".mcp-row")?.textContent).toContain("no such command");
    await act(async () => {
      location.hash = "#/s/b";
      window.dispatchEvent(new Event("hashchange"));
      await Bun.sleep(20);
    });
    expect(document.body.querySelector(".mcp-row")).toBeNull();
  });

  test("files are taken back to the message picked last, also when the list of an earlier pick was still on its way", async () => {
    const app = await twoSessions();
    await choose(app, menuOfMessage(app, 0), TAKE_BACK);
    await choose(app, menuOfMessage(app, 1), TAKE_BACK);
    expect(askedFor(app, "sessions.rewindPreview")).toEqual([
      { sessionId: "a", messageId: "m1" },
      { sessionId: "a", messageId: "m2" },
    ]);
    const files = ["src/a.ts", "src/b.ts", "src/c.ts"];
    await app.reply("sessions.rewindPreview", { files, more: 0, added: 0, removed: 90, mark: "three" });
    expect(windowTitle()).toBeNull();
    await app.reply("sessions.rewindPreview", ONE_FILE);
    const shown = document.body.querySelector(".rewind-body");
    expect(shown?.querySelector(".rewind-said")?.textContent).toBe("ikinci iş");
    expect([...(shown?.querySelectorAll("li") ?? [])].map((row) => row.textContent)).toEqual(["README.md"]);
    await app.click(shown?.querySelector(".btn-primary") ?? null);
    expect(askedFor(app, "sessions.rewind")).toEqual([{ sessionId: "a", messageId: "m2", mark: "one" }]);
  });

  test("a window over the chat goes with its session and does not come back by itself", async () => {
    const app = await twoSessions();
    const windows = [
      {
        open: () => choose(app, menuOfSession(app), "MCP sunucuları"),
        op: "sessions.mcp",
        answer: { servers: [] },
        title: "MCP sunucuları",
      },
      {
        open: () => choose(app, menuOfSession(app), "Değişen dosyalar"),
        op: "sessions.worktree",
        answer: { folder: "shop", repos: [], more: 0 },
        title: "Değişiklikler",
      },
      {
        open: () => choose(app, menuOfMessage(app, 0), TAKE_BACK),
        op: "sessions.rewindPreview",
        answer: ONE_FILE,
        title: "Dosya değişikliklerini geri al",
      },
    ];
    for (const { open, op, answer, title } of windows) {
      await open();
      await app.reply(op, answer);
      expect(windowTitle()).toBe(title);
      await goBackTo("#/s/b");
      expect([chatTitle(app), windowTitle()]).toEqual(["Oturum b", null]);
      await goBackTo("#/s/a");
      await timePasses(1000);
      expect([chatTitle(app), windowTitle()]).toEqual(["Oturum a", null]);
      expect(askedFor(app, op)).toHaveLength(1);
    }
  });

  const pressEscape = async (target: Element | null | undefined, more: KeyboardEventInit = {}) => {
    const event = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true, ...more });
    await act(async () => {
      target?.dispatchEvent(event);
      await Bun.sleep(30);
    });
    return event.defaultPrevented;
  };

  test("Escape closes the chat, but first what is open above it, and what was written stays", async () => {
    history.replaceState(null, "", "#/s/a");
    const drafts = memoryDrafts();
    const app = await start(undefined, undefined, { drafts });
    await app.receive({ t: "ev", topic: "sidebar", kind: "list", data: [summary("a"), summary("b")] });
    await arrive(app, "a");
    const menu = () => document.body.querySelector('[role="menu"]:not([data-closed])');
    await app.click(menuOfSession(app));
    await act(async () => Bun.sleep(30));
    expect(menu()).not.toBeNull();
    await pressEscape(menu());
    expect([menu(), location.hash]).toEqual([null, "#/s/a"]);
    await typeInto(app, "/");
    expect(app.container.querySelector(".slash")).not.toBeNull();
    await pressEscape(composerOf(app));
    expect([app.container.querySelector(".slash"), location.hash]).toEqual([null, "#/s/a"]);
    await typeInto(app, "yarım kalan");
    for (const more of [{ repeat: true }, { isComposing: true }, { shiftKey: true }, { ctrlKey: true }]) {
      await pressEscape(composerOf(app), more);
      expect([more, location.hash]).toEqual([more, "#/s/a"]);
    }
    expect(await pressEscape(composerOf(app))).toBe(true);
    expect([location.hash, chatTitle(app)]).toEqual(["", undefined]);
    expect(app.container.querySelector(".notice-view")).not.toBeNull();
    expect(await pressEscape(document.body)).toBe(false);
    await app.click(linkOf(app, "Oturum a"));
    expect(composerOf(app).value).toBe("yarım kalan");
    expect(await pressEscape(document.body)).toBe(true);
    expect(location.hash).toBe("");
    expect(
      app
        .socket()
        .frames("req")
        .some(({ op }) => op === "sessions.interrupt" || op === "sessions.stop"),
    ).toBe(false);
  });

  test("Escape in another field stays with that field, and on the new session page it cancels", async () => {
    history.replaceState(null, "", "#/s/a");
    const app = await start();
    await app.receive({ t: "ev", topic: "sidebar", kind: "list", data: [summary("a")] });
    await arrive(app, "a");
    await act(async () => {
      app.container
        .querySelector(".topbar-title")
        ?.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    });
    const field = () => app.container.querySelector(".topbar-title-input");
    expect(field()).not.toBeNull();
    await pressEscape(field());
    expect([field(), location.hash]).toEqual([null, "#/s/a"]);
    await app.reply("sessions.grants", [
      {
        id: "g1",
        spaceId: "sp1",
        machineName: "dev-box",
        osUser: "dev",
        claudeVersion: "2.1.346",
        checkedAt: 1,
      },
    ]);
    await act(async () => Bun.sleep(30));
    history.replaceState(null, "", "/");
    await act(async () => Bun.sleep(30));
    await app.click(app.container.querySelector(".side-new"));
    const card = () => app.container.querySelector(".ns-card");
    expect(card()).not.toBeNull();
    await app.click(app.container.querySelector(".ns-change"));
    expect(app.container.querySelector(".ns-browser")).not.toBeNull();
    await pressEscape(document.body);
    expect([app.container.querySelector(".ns-browser"), card() === null]).toEqual([null, false]);
    await pickFrom(app, app.container.querySelector(".ns-card .select-trigger"), "dev-box");
    await pressEscape(app.container.querySelector(".ns-name"));
    expect(card()).toBeNull();
  });

  test("with room beside the chat the changed files stay open there, for every session, until they are closed", async () => {
    const real = window.matchMedia;
    let room = true;
    window.matchMedia = (query) =>
      Object.defineProperty(real.call(window, query), "matches", {
        value: query.startsWith("(min-width") && room,
      });
    try {
      const prefs = memoryPrefs();
      const app = await twoSessions(prefs);
      const button = () => app.container.querySelector<HTMLElement>(".topbar-changes");
      const side = () => app.container.querySelector(".changes-side");
      const files = () =>
        [...(side()?.querySelectorAll(".changes-file b") ?? [])].map((name) => name.textContent);
      const answer = (path: string) =>
        app.reply("sessions.worktree", {
          folder: "shop",
          repos: [
            {
              name: "",
              branch: "main",
              files: [{ path, from: null, state: "modified", part: "work", added: 1, removed: 0 }],
              more: 0,
              inner: [],
              problem: null,
            },
          ],
          more: 0,
        });
      expect([side(), button()?.getAttribute("aria-expanded"), prefs.changes()]).toEqual([
        null,
        "false",
        false,
      ]);
      await app.click(menuOfSession(app));
      expect(document.body.querySelector('[role="menu"]')?.textContent).toContain("MCP sunucuları");
      expect(document.body.querySelector('[role="menu"]')?.textContent).not.toContain("Değişen dosyalar");
      await app.click(menuOfSession(app));
      expect(askedFor(app, "sessions.worktree")).toEqual([]);
      await app.click(button());
      expect((await answer("a.ts")).args).toEqual({ sessionId: "a" });
      expect([files(), button()?.getAttribute("aria-expanded"), prefs.changes()]).toEqual([
        ["a.ts"],
        "true",
        true,
      ]);
      const row = side()?.querySelector(".changes-file");
      await goBackTo("#/s/b");
      expect([chatTitle(app), files(), side()?.querySelector(".changes-file") === row]).toEqual([
        "Oturum b",
        ["a.ts"],
        true,
      ]);
      expect((await answer("b.ts")).args).toEqual({ sessionId: "b" });
      expect(files()).toEqual(["b.ts"]);
      await app.receive({
        t: "ev",
        topic: "sidebar",
        kind: "upsert",
        data: summary("c", { cwd: "/home/dev/web" }),
      });
      await goBackTo("#/s/c");
      expect([chatTitle(app), files()]).toEqual(["Oturum c", []]);
      expect((await answer("c.ts")).args).toEqual({ sessionId: "c" });
      expect(files()).toEqual(["c.ts"]);
      await goBackTo("#/s/b");
      expect(files()).toEqual(["b.ts"]);
      await answer("b.ts");
      act(() => {
        side()
          ?.querySelector(".changes-file")
          ?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
      });
      expect([side(), chatTitle(app), prefs.changes()]).toEqual([null, "Oturum b", false]);
      await app.click(button());
      await answer("b.ts");
      expect(files()).toEqual(["b.ts"]);
      await app.receive({
        t: "ev",
        topic: "sidebar",
        kind: "upsert",
        data: summary("b", { readOnly: true }),
      });
      expect([side(), button()]).toEqual([null, null]);
      await goBackTo("#/new");
      expect(side()).toBeNull();
      await goBackTo("#/s/a");
      expect(files()).toEqual(["b.ts"]);
      await app.click(side()?.querySelector('button[aria-label="Kapat"]') ?? null);
      expect([side(), button()?.getAttribute("aria-expanded"), prefs.changes()]).toEqual([
        null,
        "false",
        false,
      ]);
      prefs.setChanges(true);
      room = false;
      act(() => root?.unmount());
      jest.advanceTimersByTime(1);
      jest.useRealTimers();
      const again = await twoSessions(prefs);
      expect([again.container.querySelector(".changes-side"), windowTitle()]).toEqual([null, null]);
      expect(askedFor(again, "sessions.worktree")).toEqual([]);
      expect(prefs.changes()).toBe(true);
    } finally {
      window.matchMedia = real;
    }
  });

  test("a path in Claude's text opens its file, and a download asks the hub first and tells why it cannot", async () => {
    const app = await twoSessions();
    const text = "Hazır: `docs/ödeme planı.md`";
    await app.receive({
      t: "ev",
      topic: "s:a",
      kind: "events",
      data: {
        items: [
          {
            ...userItem(5, ""),
            kind: "assistant",
            payload: JSON.stringify({
              type: "assistant",
              message: { role: "assistant", content: [{ type: "text", text }] },
            }),
          },
        ],
      },
    });
    const file = {
      id: "11111111-2222-4333-8444-555555555555",
      path: "/srv/docs/ödeme planı.md",
      name: "ödeme planı.md",
      size: 7,
    };
    const path = () => app.container.querySelector("[data-path]");
    await choose(app, path(), "Görüntüle");
    await app.reply("files.look", { ...file, kind: "text", text: "# Plan", cut: false });
    expect(windowTitle()).toBe("ödeme planı.md");
    const asked = { sessionId: "a", path: "docs/ödeme planı.md" };
    expect(askedFor(app, "files.look")).toEqual([asked]);
    await app.click(document.body.querySelector(".file-view .dialog-x"));
    expect(windowTitle()).toBeNull();

    const saved: string[] = [];
    const click = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function (this: HTMLAnchorElement) {
      saved.push(`${this.getAttribute("href")} ${this.download}`);
    };
    try {
      await choose(app, path(), "İndir");
      expect(saved).toEqual([]);
      await app.reply("files.offer", file);
    } finally {
      HTMLAnchorElement.prototype.click = click;
    }
    expect(saved).toEqual([`/api/file/files/${file.id} ödeme planı.md`]);
    expect(askedFor(app, "files.offer")).toEqual([asked]);
  });

  test("the end of a restore whose window was closed leaves the window that is open now", async () => {
    const app = await twoSessions();
    const restoreAndClose = async () => {
      await choose(app, menuOfMessage(app, 0), TAKE_BACK);
      await app.reply("sessions.rewindPreview", ONE_FILE);
      await app.click(document.body.querySelector(".rewind .btn-primary"));
      await app.click(document.body.querySelector(".rewind .dialog-x"));
      expect(windowTitle()).toBeNull();
    };
    const restoreEnds = async () => {
      await app.reply("sessions.rewind", ONE_FILE);
      await timePasses(1000);
    };
    await restoreAndClose();
    await choose(app, menuOfMessage(app, 1), TAKE_BACK);
    await app.reply("sessions.rewindPreview", ONE_FILE);
    await restoreEnds();
    expect(document.body.querySelector(".rewind-said")?.textContent).toBe("ikinci iş");
    await app.click(document.body.querySelector(".rewind .dialog-x"));
    await restoreAndClose();
    await choose(app, menuOfSession(app), "MCP sunucuları");
    await app.reply("sessions.mcp", { servers: [] });
    await restoreEnds();
    expect(windowTitle()).toBe("MCP sunucuları");
  });

  test("a new session starts in the home folder at once and is created there without waiting for the machine", async () => {
    const app = await start();
    await app.receive({
      t: "ev",
      topic: "sidebar",
      kind: "list",
      data: [summary("a", { cwd: "/home/dev/api" })],
    });
    await app.click(app.container.querySelector(".side-new"));
    expect(app.container.querySelector(".topbar-title")?.textContent).toBe("Yeni oturum");
    expect(app.container.querySelector(".ns-card, .ns-empty, .ns-wait")).toBeNull();
    await app.reply("sessions.grants", [
      { id: "g1", spaceId: "sp1", machineName: "dev-box", osUser: "dev" },
      { id: "g2", spaceId: "sp1", machineName: "build", osUser: "deploy" },
    ]);
    expect(app.container.querySelector(".ns-path")?.textContent).toBe("~");
    expect(app.container.querySelector(".ns-tag")?.textContent).toBe("ev klasörü");
    expect(app.container.querySelector(".ns-browser")).toBeNull();
    await app.click(app.container.querySelector('.ns-card button[type="submit"]'));
    const created = await app.reply("sessions.create", summary("n", { cwd: "~", title: "" }));
    expect([created.args, created.opId]).toEqual([{ grantId: "g1", cwd: "~" }, "op-1"]);
    expect(location.hash).toBe("#/s/n");
    expect(app.container.querySelector(".topbar-title")?.textContent).toBe("Yeni oturum");
    expect(app.socket().frames("sub").at(-1)).toEqual({ t: "sub", topic: "s:n" });
    await act(async () => {
      history.replaceState(null, "", "/");
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    });
    await app.click(app.container.querySelector(".side-new"));
    const again = app.container.querySelector<HTMLButtonElement>(".ns-card .select-trigger");
    expect(again?.hasAttribute("data-disabled")).toBe(false);
    expect(again?.textContent).toContain("dev-box");
  });

  test("a person without a machine never sees the form, only what to do next", async () => {
    const app = await start();
    await app.receive({ t: "ev", topic: "sidebar", kind: "list", data: [] });
    await app.click(app.container.querySelector(".side-new"));
    expect(app.container.querySelector(".ns-card, .ns-empty, .ns-wait")).toBeNull();
    await act(async () => Bun.sleep(650));
    expect(app.container.querySelector(".ns-card, .ns-empty")).toBeNull();
    expect(app.container.querySelector(".ns-wait")).not.toBeNull();
    await app.reply("sessions.grants", []);
    await act(async () => Bun.sleep(550));
    expect(app.container.querySelector(".ns-wait, .ns-card")).toBeNull();
    const steps = [...app.container.querySelectorAll(".step")];
    expect(steps.map((step) => step.querySelector("strong")?.textContent)).toEqual([
      "Makine ekle",
      "Claude hesabı ekle",
      "Oturum aç",
    ]);
    expect([...app.container.querySelectorAll(".steps .btn")].map((item) => item.textContent)).toEqual([
      "Makine ekle",
    ]);
  });

  test("the first steps follow what is really there: a machine, an account, then the first session", async () => {
    const app = await start();
    await app.receive({ t: "ev", topic: "sidebar", kind: "list", data: [] });
    expect(app.container.querySelector(".steps, .notice-view")).toBeNull();
    await app.reply("sessions.grants", []);
    const marks = () =>
      [...app.container.querySelectorAll<HTMLElement>(".step")].map((step) =>
        step.dataset.done !== undefined ? "done" : step.dataset.next !== undefined ? "next" : "later",
      );
    const buttons = () =>
      [...app.container.querySelectorAll(".steps .btn")].map((item) => [
        item.textContent,
        item.classList.contains("btn-primary"),
      ]);
    expect(marks()).toEqual(["next", "later", "later"]);
    expect(buttons()).toEqual([["Makine ekle", true]]);
    await app.click(app.container.querySelector(".side-new"));
    await app.reply("sessions.grants", [
      { id: "g1", spaceId: "sp1", machineName: "ev", osUser: "dev", problem: { problem: "claude_missing" } },
    ]);
    await act(async () => {
      history.replaceState(null, "", "/");
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    });
    await app.reply("accounts.list", { accounts: [], soleGrants: [] });
    expect(marks()).toEqual(["next", "later", "later"]);
    expect(app.container.querySelector(".step")?.textContent).toContain(
      "Claude Code orada henüz hazır değil",
    );
    expect(buttons()).toEqual([
      ["Makineleri aç", true],
      ["Hesap ekle", false],
      ["Yeni oturum", false],
    ]);
    await app.click(app.container.querySelector(".steps .btn-primary + *, .step:nth-child(2) .btn"));
    expect(document.body.querySelector('[role="dialog"] h2')?.textContent).toBe("Hesap ekle");
  });

  test("a step is ticked only when it works: not for a machine that is away or an account Claude refuses", async () => {
    const app = await start();
    await app.receive({ t: "ev", topic: "sidebar", kind: "list", data: [] });
    const away = { problem: "machine_refused_key", params: { machine: "ev", host: "ev", user: "dev" } };
    await app.reply("sessions.grants", [
      { id: "g1", spaceId: "sp1", machineName: "ev", osUser: "dev", problem: away },
    ]);
    const refused = {
      id: "a1",
      label: "İş",
      email: null,
      plan: null,
      position: 0,
      limitedUntil: null,
      limitedWindow: null,
      createdAt: 1,
      copies: [],
      usage: [],
      measuredAt: null,
      measureError: { at: 2, message: "x", reason: { problem: "measure_token_refused" } },
    };
    await app.reply("accounts.list", { accounts: [refused], soleGrants: [] });
    expect(app.container.querySelector(".step[data-done]")).toBeNull();
    expect([...app.container.querySelectorAll(".step p")].map((line) => line.textContent)).toEqual([
      "ev eklendi ama hub şu an ona ulaşamıyor. Ne yapacağın Makineler sayfasında yazıyor.",
      "İş hesabının jetonunu Claude kabul etmiyor. Hesabı silip yeniden ekle.",
      "Makinede bir klasör seç ve ilk mesajını yaz.",
    ]);
    expect([...app.container.querySelectorAll(".steps .btn")].map((item) => item.textContent)).toEqual([
      "Makineleri aç",
      "Claude hesapları",
      "Yeni oturum",
    ]);
  });

  test("a message taken back goes into the message box again, and a choice kept for later says so", async () => {
    history.replaceState(null, "", "#/s/a");
    const drafts = memoryDrafts();
    const app = await start(undefined, undefined, { drafts });
    const waiting = state("a", { status: "message_waiting" });
    await app.receive({
      t: "ev",
      topic: "sidebar",
      kind: "list",
      data: [summary("a", { state: waiting })],
    });
    const items = [{ ...userItem(1, "orada mısın"), opId: "o1" }];
    await app.receive({ t: "ev", topic: "s:a", kind: "window", data: { items, olderSeq: null } });
    await app.click(app.container.querySelector(".topbar-actions .btn-destructive"));
    await app.reply("sessions.stop", { opIds: ["o1"], unreached: { problem: "machine_away" } });
    expect(drafts.read("a")).toBe("orada mısın");
    expect(document.body.querySelector(".toast-root")).toBeNull();
    const box = composerOf(app);
    await act(async () =>
      box.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", shiftKey: true, bubbles: true })),
    );
    await app.reply("sessions.setOptions", { ...summary("a"), later: { problem: "machine_away" } });
    await settleKit();
    expect(document.body.querySelector(".toast-root .toast-text")?.textContent).toBe(
      "Seçim kaydedildi.Makine dönünce Claude'a iletilir.",
    );
  });

  test("a message refused after its chat was left is told, with the way to its text", async () => {
    history.replaceState(null, "", "#/s/a");
    const drafts = memoryDrafts();
    const app = await start(undefined, undefined, { drafts });
    await app.receive({
      t: "ev",
      topic: "sidebar",
      kind: "list",
      data: [summary("a"), summary("b")],
    });
    await app.receive({ t: "ev", topic: "s:a", kind: "window", data: { items: [], olderSeq: null } });
    const box = composerOf(app);
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(box, "önemli");
      box.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => box.form?.requestSubmit());
    await app.click(
      [...app.container.querySelectorAll(".side-link")].find((item) =>
        item.textContent?.includes("Claude hesapları"),
      ) ?? null,
    );
    await app.fail("sessions.send", "conflict", { problem: "session_archived" });
    await settleKit();
    expect(drafts.read("a")).toBe("önemli");
    const toast = document.body.querySelector(".toast-root");
    expect(toast?.querySelector(".toast-text")?.textContent).toBe(
      "Bekleyen bir mesajın gönderilmedi.Bu oturum arşivde. Yazın o oturumun mesaj kutusunda duruyor.",
    );
    expect(toast?.querySelector(".toast-action")?.textContent).toBe("Oturumu aç");
  });

  test("a message refused by a session that is read-only now is said to be kept below it", async () => {
    history.replaceState(null, "", "#/s/a");
    const drafts = memoryDrafts();
    const app = await start(undefined, undefined, { drafts });
    await app.receive({ t: "ev", topic: "sidebar", kind: "list", data: [summary("a")] });
    await app.receive({ t: "ev", topic: "s:a", kind: "window", data: { items: [], olderSeq: null } });
    await typeInto(app, "önemli");
    await pressSend(app);
    await app.receive({
      t: "ev",
      topic: "sidebar",
      kind: "upsert",
      data: { ...summary("a"), readOnly: true },
    });
    await app.fail("sessions.send", "forbidden", { problem: "session_read_only" });
    await settleKit();
    expect(document.body.querySelector(".toast-text")?.textContent).toBe(
      "Bekleyen bir mesajın gönderilmedi.Bu oturum salt okunur: makinesine erişimin kaldırıldı. Yazın oturumun altında duruyor, kopyalayabilirsin.",
    );
    expect(app.container.querySelector(".kept-text code")?.textContent).toBe("önemli");
  });

  test("going from a chat to another page can be undone with Back", async () => {
    history.replaceState(null, "", "#/s/a");
    const app = await start();
    await app.receive({ t: "ev", topic: "sidebar", kind: "list", data: [summary("a")] });
    const before = history.length;
    await app.click(
      [...app.container.querySelectorAll(".side-link")].find((item) =>
        item.textContent?.includes("Claude hesapları"),
      ) ?? null,
    );
    expect(location.hash).toBe("#/accounts");
    expect(history.length).toBe(before + 1);
    expect(app.container.querySelector(".topbar-back")).toBeNull();
  });

  test("a hub that is away is told on every page after a moment, and goes away with the connection", async () => {
    history.replaceState(null, "", "#/s/a");
    const app = await start();
    await app.receive({ t: "ev", topic: "sidebar", kind: "list", data: [summary("a")] });
    await app.receive({ t: "ev", topic: "s:a", kind: "window", data: { items: [], olderSeq: null } });
    const line = () => app.container.querySelector(".away-line")?.textContent;
    await act(async () => app.socket().drop());
    expect(line()).toBeUndefined();
    await act(async () => Bun.sleep(2600));
    expect(line()).toStartWith("Hub'a bağlantı yok. Yeniden deneniyor…");
    expect(app.container.querySelector(".state-text")?.textContent).toBe("hub'a bağlantı yok");
    await act(async () => {
      app.socket().open();
      app.socket().receive(welcome());
      await Bun.sleep(1100);
    });
    expect(line()).toBeUndefined();
  });

  test("the folder picker lists, filters and opens folders on the machine and the session starts in the chosen one", async () => {
    const app = await start();
    await app.receive({
      t: "ev",
      topic: "sidebar",
      kind: "list",
      data: [summary("a", { cwd: "/srv/infra", grantId: "g1" })],
    });
    await app.click(app.container.querySelector(".side-new"));
    await app.reply("sessions.grants", [
      { id: "g1", spaceId: "sp1", machineName: "dev-box", osUser: "dev" },
      { id: "g2", spaceId: "sp1", machineName: "build", osUser: "deploy" },
    ]);
    const listing = (path: string, folders: string[], status = "ok") => ({
      home: "/home/dev",
      status,
      path,
      folders,
      total: folders.length,
    });
    const first = await app.reply("sessions.folders", listing("/home/dev", [".config", "api", "shop"]));
    expect(first.args).toEqual({ grantId: "g1", path: "~" });
    const acts = app.container.querySelector(".ns-acts");
    const change = [...app.container.querySelectorAll<HTMLButtonElement>(".ns-change")][0];
    await app.click(change ?? null);
    const names = () => [...app.container.querySelectorAll(".ns-item span")].map((item) => item.textContent);
    expect(names()).toEqual(["api", "shop"]);
    expect(app.container.querySelector(".ns-acts")).toBe(acts);
    expect([...app.container.querySelectorAll(".ns-chip")].map((chip) => chip.textContent)).toEqual([
      "/srv/infra",
    ]);
    const filter = app.container.querySelector<HTMLInputElement>(".ns-filter");
    const write = async (value: string) => {
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(filter, value);
        filter?.dispatchEvent(new Event("input", { bubbles: true }));
      });
    };
    const press = async (key: string) => {
      await act(async () => {
        filter?.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
      });
    };
    await write("SH");
    expect(names()).toEqual(["shop"]);
    await press("Enter");
    const into = await app.reply("sessions.folders", listing("/home/dev/shop", ["src"]));
    expect(into.args).toEqual({ grantId: "g1", path: "/home/dev/shop" });
    expect(app.container.querySelector(".ns-path")?.textContent).toBe("~/shop");
    expect([...app.container.querySelectorAll(".ns-crumb-btn")].map((crumb) => crumb.textContent)).toEqual([
      "~",
      "shop",
    ]);
    expect(app.container.querySelector(".ns-tag")).toBeNull();
    await press("Backspace");
    expect(app.container.querySelector(".ns-path")?.textContent).toBe("~");
    expect(names()).toEqual(["api", "shop"]);
    await app.click(app.container.querySelector('[aria-pressed="false"][aria-label^="Gizli"]'));
    expect(names()).toEqual([".config", "api", "shop"]);
    await write("/srv/nope");
    await press("Enter");
    await app.reply("sessions.folders", listing("/srv", ["infra"], "moved"));
    expect(app.container.querySelector(".ns-moved")?.textContent).toContain("Bu klasör yok");
    expect(app.container.querySelector(".ns-path")?.textContent).toBe("/srv");
    await app.click(app.container.querySelector(".ns-item"));
    await app.reply("sessions.folders", listing("/srv/infra", []));
    expect(app.container.querySelector(".ns-state")?.textContent).toBe("İçinde klasör yok.");
    await app.click(app.container.querySelector('.ns-card button[type="submit"]'));
    const created = await app.reply("sessions.create", summary("n", { cwd: "/srv/infra" }));
    expect(created.args).toEqual({ grantId: "g1", cwd: "/srv/infra" });
  });

  test("a past conversation of the picked folder opens straight from the new session page", async () => {
    const app = await start();
    await app.receive({ t: "ev", topic: "sidebar", kind: "list", data: [] });
    await app.click(app.container.querySelector(".side-new"));
    await app.reply("sessions.grants", [{ id: "g1", spaceId: "sp1", machineName: "dev-box", osUser: "dev" }]);
    const listing = (path: string, folders: string[]) => ({
      home: "/home/dev",
      status: "ok",
      path,
      folders,
      total: folders.length,
    });
    await app.reply("sessions.folders", listing("/home/dev", ["shop"]));
    await app.click(app.container.querySelector(".ns-change"));
    await app.click(app.container.querySelector(".ns-item"));
    await app.reply("sessions.folders", listing("/home/dev/shop", []));
    const load = app.container.querySelector<HTMLButtonElement>(".ns-acts .ns-past");
    expect(load?.textContent).toBe("Geçmiş konuşma yükle");
    await app.click(load);
    const talk = {
      id: "0f0e0d0c-1111-4222-8333-444455556666",
      title: "Kargo ücreti",
      asked: "bitir",
      folder: "/home/dev/shop",
      startedIn: null,
      bytes: 2048,
      at: 1,
      sessionId: null,
    };
    const asked = await app.reply("sessions.past", { conversations: [talk], older: 0, lost: 0 });
    expect(asked.args).toEqual({ grantId: "g1", folder: "/home/dev/shop" });
    await app.click(document.body.querySelector(".past-row"));
    const brought = await app.reply("sessions.bring", summary("b", { title: "Kargo ücreti" }));
    expect(brought.args).toEqual({ grantId: "g1", folder: "/home/dev/shop", id: talk.id });
    await app.receive({ t: "ev", topic: "s:b", kind: "window", data: { items: [], olderSeq: null } });
    await app.receive({ t: "ev", topic: "s:b", kind: "state", data: state("b") });
    await act(async () => Bun.sleep(30));
    expect(location.hash).toBe("#/s/b");
    expect(document.body.querySelector(".past")).toBeNull();
    expect(app.container.querySelector(".ns-card")).toBeNull();
  });

  test("a new session can pick an account that is on the machine and take a name", async () => {
    const app = await start();
    await app.receive({ t: "ev", topic: "sidebar", kind: "list", data: [] });
    const account = (id: string, label: string, grantId: string, extra: object = {}) => ({
      id,
      label,
      email: null,
      plan: null,
      position: 0,
      limitedUntil: null,
      limitedWindow: null,
      createdAt: 1,
      copies: [{ grantId, machineName: "dev-box", osUser: "dev", state: "written" }],
      usage: [],
      ...extra,
    });
    await app.reply("accounts.list", {
      accounts: [
        account("acc1", "Ana", "g1", {
          usage: [
            { window: "five_hour", utilization: 0.42, resetsAt: null, status: "allowed", observedAt: 1 },
          ],
        }),
        account("acc2", "Yedek", "g1", { limitedUntil: Date.now() + 3_600_000 }),
        account("acc3", "Başka", "g2"),
      ],
      soleGrants: ["g1"],
    });
    await app.click(app.container.querySelector(".side-new"));
    await app.reply("sessions.grants", [
      { id: "g1", spaceId: "sp1", machineName: "dev-box", osUser: "dev" },
      { id: "g2", spaceId: "sp1", machineName: "build", osUser: "deploy" },
    ]);
    await app.reply("sessions.folders", {
      home: "/home/dev",
      status: "ok",
      path: "/home/dev",
      folders: [],
      total: 0,
    });
    const [, accountBox] = [...app.container.querySelectorAll(".ns-card .select-trigger")];
    expect(accountBox?.textContent).toBe("Otomatik");
    expect(await pickFrom(app, accountBox, "Ana")).toEqual([
      "Otomatiksıradaki uygun hesap",
      "Ana5 saat %42 dolu",
      "Yedeklimitte",
      "Makinenin kendi Claude girişi",
    ]);
    expect(accountBox?.textContent).toBe("Ana");
    const name = app.container.querySelector<HTMLInputElement>(".ns-name");
    expect(name?.placeholder).toBe("İlk mesajdan alınır");
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(
        name,
        "  Ödeme hatası  ",
      );
      name?.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await app.click(app.container.querySelector('.ns-card button[type="submit"]'));
    const created = await app.reply("sessions.create", summary("n", { cwd: "/home/dev" }));
    expect(created.args).toEqual({
      grantId: "g1",
      cwd: "/home/dev",
      title: "Ödeme hatası",
      accountMode: "acc1",
    });
  });

  test("another machine starts again in its home folder, and an unreachable machine offers a retry", async () => {
    const app = await start();
    await app.receive({ t: "ev", topic: "sidebar", kind: "list", data: [] });
    await app.click(app.container.querySelector(".side-new"));
    await app.reply("sessions.grants", [
      { id: "g1", spaceId: "sp1", machineName: "dev-box", osUser: "dev" },
      { id: "g2", spaceId: "sp1", machineName: "build", osUser: "deploy" },
    ]);
    await app.reply("sessions.folders", {
      home: "/home/dev",
      status: "ok",
      path: "/home/dev",
      folders: ["a"],
      total: 1,
    });
    await app.click(app.container.querySelector(".ns-change"));
    await app.click(app.container.querySelector(".ns-item"));
    await app.reply("sessions.folders", {
      home: "/home/dev",
      status: "ok",
      path: "/home/dev/a",
      folders: [],
      total: 0,
    });
    expect(app.container.querySelector(".ns-path")?.textContent).toBe("~/a");
    await pickFrom(app, app.container.querySelector(".ns-card .select-trigger"), "build");
    expect(app.container.querySelector(".ns-path")?.textContent).toBe("~");
    await app.fail("sessions.folders", "machine_offline");
    expect(app.container.querySelector('.ns-list-box [role="alert"]')?.textContent).toContain(
      "Makineye ulaşılamıyor",
    );
    await app.click(app.container.querySelector(".ns-retry"));
    const again = await app.reply("sessions.folders", {
      home: "/home/deploy",
      status: "ok",
      path: "/home/deploy",
      folders: ["app"],
      total: 1,
    });
    expect(again.args).toEqual({ grantId: "g2", path: "~" });
    expect(app.container.querySelector(".ns-path")?.textContent).toBe("~");
    await app.click(app.container.querySelector('.ns-card button[type="submit"]'));
    const created = await app.reply("sessions.create", summary("n", { cwd: "/home/deploy" }));
    expect(created.args).toEqual({ grantId: "g2", cwd: "/home/deploy" });
  });

  test("a new session's bar shows the remembered choices from the create reply, and the browser sends none of them", async () => {
    const app = await start();
    await app.receive({ t: "ev", topic: "sidebar", kind: "list", data: [summary("a")] });
    await app.click(app.container.querySelector(".side-new"));
    await app.reply("sessions.grants", [{ id: "g1", spaceId: "sp1", machineName: "dev-box", osUser: "dev" }]);
    await app.click(app.container.querySelector('.ns-card button[type="submit"]'));
    const created = await app.reply(
      "sessions.create",
      summary("n", {
        title: "",
        state: state("n", { permissionMode: "plan", model: "claude-opus-5-5", effort: "high" }),
      }),
    );
    expect(created.args).toEqual({ grantId: "g1", cwd: "~" });
    expect(app.container.querySelector(".pill-end .pill-label")?.textContent).toBe("Plan");
    expect(app.container.querySelector(".pill-name")?.textContent).toBe("Opus 5.5");
    expect(app.container.querySelector(".pill-suffix")?.textContent).toBe("Yüksek");
  });

  test("answers and a plan reach the hub, a refusal brings the card back, and the mode follows the session", async () => {
    history.replaceState(null, "", "#/s/a");
    const app = await start();
    const line = (
      seq: number,
      kind: string,
      payload: object,
      extra: Partial<SessionItem> = {},
    ): SessionItem => ({
      ...userItem(seq, ""),
      stream: "out",
      kind,
      payload: JSON.stringify(payload),
      ...extra,
    });
    const asks = (seq: number, id: string, toolName: string, input: object) =>
      line(seq, "control_request", {
        type: "control_request",
        request_id: id,
        request: { subtype: "can_use_tool", tool_name: toolName, input },
      });
    const waitsFor = (requestId: string, toolName: string) =>
      state("a", {
        status: "waiting_answer",
        permissionMode: "plan",
        pending: [{ requestId, subtype: "can_use_tool", toolName, input: null }],
      });
    const send = (kind: string, data: object) => app.receive({ t: "ev", topic: "s:a", kind, data });
    const question = {
      question: "Hangi renk?",
      header: "Renk",
      multiSelect: false,
      options: [{ label: "Mavi", description: "" }],
    };
    await app.receive({ t: "ev", topic: "sidebar", kind: "list", data: [summary("a")] });
    await send("window", {
      items: [userItem(1, "sor"), asks(2, "ask-1", "AskUserQuestion", { questions: [question] })],
      olderSeq: null,
    });
    await send("state", waitsFor("ask-1", "AskUserQuestion"));
    await app.click(app.container.querySelector(".ask-opt"));
    const primary = () => app.container.querySelector<HTMLButtonElement>(".perm-actions .btn-primary");
    await app.click(primary());
    expect(app.container.querySelector(".ask-line")?.textContent).toBe("RenkMavi");
    await app.fail("sessions.answer", "machine_offline");
    await act(async () => Bun.sleep(30));
    expect(document.body.querySelector(".toast-root")?.textContent).toContain(
      "Cevabın gönderilemedi.Makineye ulaşılamıyor.",
    );
    expect(app.container.querySelector('.perm [aria-checked="true"]')).not.toBeNull();
    await app.click(primary());
    const answer = await app.reply("sessions.answer", null);
    expect(answer.args).toEqual({
      sessionId: "a",
      requestId: "ask-1",
      allow: true,
      answers: { "Hangi renk?": "Mavi" },
    });
    const hubNote = (seq: number, data: object) =>
      line(seq, "notice", data, { stream: "hub", subtype: "permission_answer", visible: false });
    await send("events", {
      items: [
        hubNote(3, { requestId: "ask-1", allow: true, answers: { "Hangi renk?": "Mavi" } }),
        asks(4, "plan-1", "ExitPlanMode", { plan: "1. Yap" }),
      ],
    });
    await send("state", waitsFor("plan-1", "ExitPlanMode"));
    expect(app.container.querySelector(".ask-line")?.textContent).toBe("RenkMavi");
    const mode = () => app.container.querySelector(".pill-end .pill-label")?.textContent;
    expect(mode()).toBe("Plan");
    await app.click(primary());
    const approval = await app.reply("sessions.answer", null);
    expect(approval.args).toEqual({
      sessionId: "a",
      requestId: "plan-1",
      allow: true,
      mode: "acceptEdits",
    });
    await send("events", { items: [hubNote(5, { requestId: "plan-1", allow: true, mode: "acceptEdits" })] });
    await send("state", state("a", { status: "busy", permissionMode: "acceptEdits" }));
    expect(mode()).toBe("Düzenlemeleri kabul et");
    expect([...app.container.querySelectorAll(".ev-asked summary")].map((row) => row.textContent)).toEqual([
      "RenkMavi",
      "Plan onaylandı:Düzenlemeleri kabul et",
    ]);
  });

  test("a session whose machine access is gone is read-only, and its folder offers no new session", async () => {
    history.replaceState(null, "", "#/s/a");
    const app = await start();
    await app.receive({ t: "ev", topic: "sidebar", kind: "list", data: [summary("a", { readOnly: true })] });
    await app.receive({ t: "ev", topic: "s:a", kind: "window", data: { items: [], olderSeq: null } });
    expect(app.container.querySelector("textarea, .sgroup-new")).toBeNull();
    expect(app.container.querySelector(".archived-bar span")?.textContent).toBe(
      "Bu oturum salt okunur: dev-box erişimin kaldırıldı.",
    );
  });

  test("a refused creation stays in the form, and a refused action elsewhere is one toast that names it", async () => {
    const app = await start();
    await app.receive({ t: "ev", topic: "sidebar", kind: "list", data: [summary("a")] });
    const gone = { problem: "access_gone" };
    for (let time = 0; time < 2; time++) {
      await app.click(app.container.querySelector(".sgroup-new"));
      await app.fail("sessions.create", "not_found", gone);
      await act(async () => Bun.sleep(30));
    }
    const toasts = [...document.body.querySelectorAll(".toast-root")].map((item) => item.textContent);
    expect(toasts).toHaveLength(1);
    expect(toasts[0]).toStartWith("Oturum açılamadı.Bu makineye erişimin artık yok. ");
    await app.click(app.container.querySelector(".side-new"));
    await app.reply("sessions.grants", [{ id: "g1", spaceId: "sp1", machineName: "ev", osUser: "dev" }]);
    await app.click(app.container.querySelector('.ns-card button[type="submit"]'));
    await app.fail("sessions.create", "not_found", gone);
    expect(app.container.querySelector('.ns-card [role="alert"]')?.textContent).toStartWith(
      "Bu makineye erişimin artık yok.",
    );
    expect(document.body.querySelectorAll(".toast-root")).toHaveLength(1);
  });

  test("a session the hub refuses shows a not-found notice", async () => {
    history.replaceState(null, "", "#/s/gone");
    const app = await start();
    await app.receive({ t: "ev", topic: "sidebar", kind: "list", data: [] });
    await app.receive({ t: "ev", topic: "s:gone", kind: "denied", data: null });
    expect(app.container.querySelector(".notice-view")?.textContent).toContain("Oturum bulunamadı");
    expect(app.container.querySelector(".sidebar")).not.toBeNull();
  });

  const rowOf = (app: App, title: string): Element | null | undefined =>
    [...app.container.querySelectorAll(".srow-a")].find(
      (row) => row.querySelector(".srow-t")?.textContent === title,
    );
  const rightClick = async (app: App, element: Element | null | undefined, entry: string): Promise<void> => {
    await act(async () => {
      element?.dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 9, clientY: 9 }),
      );
    });
    const item = [...document.body.querySelectorAll('[role="menu"] [role^="menuitem"]')].find(
      ({ textContent }) => textContent === entry,
    );
    await app.click(item ?? null);
    await settleKit();
  };
  const chooseView = async (app: App, label: string): Promise<void> => {
    const button = app.container.querySelector('.stools [aria-label="Sırala ve süz"]');
    await app.click(button);
    const option = [...document.body.querySelectorAll(".lview-opt")].find(
      ({ textContent }) => textContent === label,
    );
    await app.click(option?.querySelector("input") ?? null);
    await app.click(button);
  };
  const toastText = () =>
    [...document.body.querySelectorAll(".toast-root .toast-text")].map((toast) => toast.textContent);
  const inToast = async (app: App, label: string): Promise<void> => {
    const button = [...document.body.querySelectorAll(".toast-root button")].find(
      ({ textContent }) => textContent === label,
    );
    await app.click(button ?? null);
    await settleKit();
  };
  const asked = () => document.body.querySelector('[role="alertdialog"]');
  const answer = async (app: App, at: number): Promise<void> => {
    await app.click([...(asked()?.querySelectorAll("button") ?? [])].at(at) ?? null);
    await settleKit();
  };
  const opened = async (rows: readonly SessionSummary[], kept: Kept = {}): Promise<App> => {
    history.replaceState(null, "", "#/s/a");
    const app = await start(undefined, undefined, kept);
    await app.receive({ t: "ev", topic: "sidebar", kind: "list", data: rows });
    return app;
  };

  test("a session archived from its row leaves without a question, and Undo brings it back", async () => {
    const app = await opened([summary("a"), summary("b")]);
    await rightClick(app, rowOf(app, "Oturum b"), "Arşivle");
    expect(asked()).toBeNull();
    const sent = await app.reply("sessions.archive", summary("b", { archived: true }));
    await settleKit();
    expect(sent.args).toEqual({ sessionId: "b", archived: true });
    expect([rowTitles(app.container), toastText()]).toEqual([
      ["Oturum a"],
      ["“Oturum b” arşive kaldırıldı."],
    ]);
    await inToast(app, "Geri al");
    const back = await app.reply("sessions.archive", summary("b"));
    expect(back.args).toEqual({ sessionId: "b", archived: false });
    expect(rowTitles(app.container).sort()).toEqual(["Oturum a", "Oturum b"]);
    expect(location.hash).toBe("#/s/a");
  });

  test("a session in which Claude works is archived only after a yes", async () => {
    const app = await opened([summary("a"), summary("b", { state: state("b", { status: "busy" }) })]);
    await rightClick(app, rowOf(app, "Oturum b"), "Arşivle");
    expect(asked()?.querySelector("h2")?.textContent).toBe("Oturum arşivlensin mi?");
    await answer(app, 0);
    expect([
      asked(),
      app
        .socket()
        .frames("req")
        .some(({ op }) => op === "sessions.archive"),
    ]).toEqual([null, false]);
    await rightClick(app, rowOf(app, "Oturum b"), "Arşivle");
    await answer(app, -1);
    await app.reply("sessions.archive", summary("b", { archived: true }));
    expect(rowTitles(app.container)).toEqual(["Oturum a"]);
  });

  test("a session without a name keeps none when its row is only looked at", async () => {
    const app = await opened([summary("a"), summary("b", { title: "" })]);
    const field = () => app.container.querySelector<HTMLInputElement>(".srow-title");
    for (const leave of [
      () => field()?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })),
      () => field()?.blur(),
    ]) {
      await rightClick(app, rowOf(app, "Yeni oturum"), "Yeniden adlandır");
      expect(field()?.value).toBe("Yeni oturum");
      await act(async () => {
        leave();
      });
      expect(field()).toBeNull();
    }
    expect(
      app
        .socket()
        .frames("req")
        .some(({ op }) => op === "sessions.rename"),
    ).toBe(false);
  });

  test("a message that waits is not lost without a question", async () => {
    const waiting = state("b", { status: "message_waiting" });
    const app = await opened([summary("a"), summary("b", { state: waiting })]);
    await rightClick(app, rowOf(app, "Oturum b"), "Arşivle");
    expect(asked()).not.toBeNull();
  });

  test("a whole folder is archived at once, says what stayed, and Undo takes only what went", async () => {
    const far = { cwd: "/srv/infra" };
    const app = await opened([summary("a"), summary("b", far), summary("c", far), summary("d", far)]);
    const folder = app.container.querySelectorAll(".sgroup-h")[1];
    await rightClick(app, folder, "Hepsini arşivle");
    const sent = await app.reply("sessions.archiveMany", {
      done: ["b", "d"],
      problem: { problem: "machine_lost", params: { machine: "dev-box" } },
    });
    await settleKit();
    expect(sent.args).toEqual({ sessionIds: ["b", "c", "d"], archived: true });
    expect(rowTitles(app.container)).toEqual(["Oturum a", "Oturum c"]);
    expect(toastText()[0]).toStartWith("1 oturum arşivlenemedi.");
    await inToast(app, "Geri al");
    const back = await app.reply("sessions.archiveMany", { done: ["b", "d"] });
    expect(back.args).toEqual({ sessionIds: ["b", "d"], archived: false });
    expect(rowTitles(app.container).sort()).toEqual(["Oturum a", "Oturum b", "Oturum c", "Oturum d"]);
  });

  test("deleting another session leaves the open one, deleting the open one leaves its page", async () => {
    const drafts = memoryDrafts();
    drafts.write("b", "yarım");
    const app = await opened([summary("a"), summary("b")], { drafts });
    await rightClick(app, rowOf(app, "Oturum b"), "Sil");
    expect(asked()?.querySelector("p")?.textContent).toStartWith("“Oturum b” geçmişi");
    await answer(app, -1);
    const sent = await app.reply("sessions.delete", null);
    expect([sent.args, location.hash, drafts.read("b")]).toEqual([{ sessionId: "b" }, "#/s/a", ""]);
    await rightClick(app, rowOf(app, "Oturum a"), "Sil");
    await answer(app, -1);
    await app.reply("sessions.delete", null);
    expect(location.hash).toBe("");
  });

  test("the archived sessions of a folder are counted before they are deleted", async () => {
    const app = await opened([summary("a")]);
    const folder = () => app.container.querySelector(".sgroup-h");
    await rightClick(app, folder(), "Arşivdekileri sil");
    await app.reply("sessions.list", [summary("x", { archived: true, cwd: "/elsewhere" })]);
    await settleKit();
    expect([asked(), toastText()]).toEqual([null, ["shop klasörünün arşivde oturumu yok."]]);
    await rightClick(app, folder(), "Arşivdekileri sil");
    const archived = [
      summary("x", { archived: true, cwd: "/elsewhere" }),
      summary("y", { archived: true }),
      summary("z", { archived: true }),
    ];
    await app.reply("sessions.list", archived);
    await settleKit();
    expect(asked()?.querySelector("h2")?.textContent).toBe("Arşivdeki 2 oturum silinsin mi?");
    await answer(app, -1);
    const sent = await app.reply("sessions.deleteArchived", { done: ["y", "z"] });
    expect(sent.args).toEqual({ sessionIds: ["y", "z"] });
    expect(rowTitles(app.container)).toEqual(["Oturum a"]);
  });

  test("all sessions bring the archive below the active ones, and the browser keeps the choice", async () => {
    const prefs = memoryPrefs();
    history.replaceState(null, "", "#/s/a");
    const app = await start(undefined, prefs);
    await app.receive({ t: "ev", topic: "sidebar", kind: "list", data: [summary("a")] });
    await chooseView(app, "Bütün oturumlar");
    expect(rowTitles(app.container)).toEqual(["Oturum a"]);
    await app.reply("sessions.list", [summary("old", { archived: true, updatedAt: 99 })]);
    expect(rowTitles(app.container)).toEqual(["Oturum a", "Oturum old"]);
    expect(
      app
        .socket()
        .frames("req")
        .filter(({ op }) => op === "sessions.list"),
    ).toHaveLength(1);
    act(() => root?.unmount());
    document.body.innerHTML = "";

    const again = await start(undefined, prefs);
    await again.receive({ t: "ev", topic: "sidebar", kind: "list", data: [summary("a")] });
    expect(rowTitles(again.container)).toEqual([]);
    await again.reply("sessions.list", [summary("old", { archived: true })]);
    expect(rowTitles(again.container)).toEqual(["Oturum a", "Oturum old"]);
  });

  test("when the archive cannot be read at the start, the active sessions are shown", async () => {
    const prefs = memoryPrefs();
    prefs.setView({ ...DEFAULT_VIEW, show: "all" });
    history.replaceState(null, "", "#/s/a");
    const app = await start(undefined, prefs);
    await app.receive({ t: "ev", topic: "sidebar", kind: "list", data: [summary("a")] });
    await app.fail("sessions.list", "internal", undefined);
    await settleKit();
    expect(rowTitles(app.container)).toEqual(["Oturum a"]);
    expect(toastText()[0]).toStartWith("Arşiv yüklenemedi.");
    expect(prefs.view().show).toBe("all");
  });

  test("a question is answered from the list, without opening its session", async () => {
    const quick = { question: "Which?", choices: ["A", "B"] };
    const pending = [
      { requestId: "r1", subtype: "can_use_tool", toolName: "AskUserQuestion", input: null, quick },
    ];
    const app = await opened([
      summary("a"),
      summary("b", { state: state("b", { status: "waiting_answer", pending }) }),
    ]);
    await app.click([...app.container.querySelectorAll(".srow-ask button")][1] ?? null);
    const sent = await app.reply("sessions.answer", null);
    expect(sent.args).toEqual({ sessionId: "b", requestId: "r1", allow: true, answers: { "Which?": "B" } });
    expect(location.hash).toBe("#/s/a");
  });

  test("links and paths are copied, and what cannot be copied is shown", async () => {
    const copied: string[] = [];
    const clipboard = navigator.clipboard;
    const put = (writeText: (text: string) => Promise<void>) =>
      Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    try {
      put(async (text) => {
        copied.push(text);
      });
      const app = await opened([summary("a")]);
      await rightClick(app, rowOf(app, "Oturum a"), "Bağlantıyı kopyala");
      expect(toastText()).toEqual(["Bağlantı kopyalandı."]);
      await rightClick(app, app.container.querySelector(".sgroup-h"), "Yolu kopyala");
      expect(copied).toEqual(["https://hub.test/#/s/a", "/home/dev/shop"]);
      put(() => Promise.reject(new Error("no")));
      await rightClick(app, app.container.querySelector(".sgroup-h"), "Yolu kopyala");
      expect(toastText()).toEqual(["Tarayıcı kopyalamaya izin vermedi./home/dev/shop"]);
    } finally {
      Object.defineProperty(navigator, "clipboard", { configurable: true, value: clipboard });
    }
  });

  test("a row is pinned on top, renamed and marked from its menu", async () => {
    const app = await opened([summary("a", { updatedAt: 9 }), summary("b")]);
    await rightClick(app, rowOf(app, "Oturum b"), "En üste sabitle");
    const sent = await app.reply("sessions.pin", summary("b", { pinnedAt: 5 }));
    expect(sent.args).toEqual({ sessionId: "b", pinned: true, inFolder: false });
    expect(rowTitles(app.container)).toEqual(["Oturum b", "Oturum a"]);
    expect(app.container.querySelector(".sgroup-n")?.textContent).toBe("Sabitlenenler");
    await rightClick(app, rowOf(app, "Oturum b"), "Yeniden adlandır");
    const field = app.container.querySelector<HTMLInputElement>(".srow-title");
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(field, "Kart");
      field?.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      field?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    const named = await app.reply("sessions.rename", summary("b", { pinnedAt: 5, title: "Kart" }));
    expect(named.args).toEqual({ sessionId: "b", title: "Kart" });
    await rightClick(app, rowOf(app, "Kart"), "Okunmadı say");
    expect((await app.reply("sessions.unread", summary("b"))).args).toEqual({ sessionId: "b" });
  });

  test("on a phone a tap beside the side bar closes it, unless nothing else is on the page", async () => {
    widthOf(PHONE);
    try {
      history.replaceState(null, "", "#/s/a");
      const app = await start();
      await app.receive({ t: "ev", topic: "sidebar", kind: "list", data: [summary("a")] });
      const bar = () => app.container.querySelector(".sidebar");
      const beside = () => app.container.querySelector(".side-scrim");
      expect([bar(), beside()]).toEqual([null, null]);
      await app.click(app.container.querySelector(".topbar button"));
      expect(bar()).not.toBeNull();
      expect(beside()?.getAttribute("aria-label")).toBe("Kenar çubuğunu kapat");
      await app.click(beside());
      expect([bar(), beside()]).toEqual([null, null]);
      expect(location.hash).toBe("#/s/a");
      await settleKit(() => {
        location.hash = "#/";
      });
      expect(bar()).not.toBeNull();
      expect(beside()).toBeNull();
    } finally {
      widthOf();
    }
  });

  test("changes options, archives and brings back the open session, then deletes it", async () => {
    history.replaceState(null, "", "#/s/a");
    const app = await start();
    await app.receive({ t: "ev", topic: "sidebar", kind: "list", data: [summary("a"), summary("b")] });
    await app.receive({ t: "ev", topic: "s:a", kind: "window", data: { items: [], olderSeq: null } });
    await app.receive({ t: "ev", topic: "s:a", kind: "state", data: state("a") });
    await app.reply("sessions.models", {
      models: [
        { value: "opus", resolved: "claude-opus-5-5", label: "Opus", efforts: ["low", "medium", "high"] },
        {
          value: "sonnet",
          resolved: "claude-sonnet-5-5",
          label: "Sonnet",
          efforts: ["low", "medium", "high"],
        },
      ],
    });
    const pick = async (trigger: Element | null, name: string) => {
      await app.click(trigger);
      const item = [...document.body.querySelectorAll('[role="menu"] [role^="menuitem"]')].find(
        (element) => element.textContent === name,
      );
      await app.click(item ?? null);
    };
    const modelPill = app.container.querySelector(".prompt-bar .pill");
    await pick(modelPill, "Sonnet 5.5");
    const options = await app.reply(
      "sessions.setOptions",
      summary("a", { state: state("a", { model: "sonnet" }) }),
    );
    expect([options.args, options.opId]).toEqual([{ sessionId: "a", model: "sonnet" }, "op-1"]);
    await app.receive({ t: "ev", topic: "s:a", kind: "state", data: state("a", { model: "sonnet" }) });
    expect(app.container.querySelector(".prompt-bar .pill")?.textContent).toBe("Sonnet 5.5");

    const more = app.container.querySelector('.topbar-actions [aria-haspopup="menu"]');
    await pick(more, "Arşivle");
    await app.reply("sessions.archive", summary("a", { archived: true }));
    expect(rowTitles(app.container)).toEqual(["Oturum b"]);
    expect(app.container.querySelector("textarea")).toBeNull();
    expect(app.container.querySelector(".archived-bar")?.textContent).toContain("Bu oturum arşivde.");

    await chooseView(app, "Yalnız arşiv");
    const listed = await app.reply("sessions.list", [summary("a", { archived: true })]);
    expect(listed.args).toEqual({ archived: true });
    expect(app.container.querySelector(".stools > span")?.textContent).toBe("Arşiv");
    expect(rowTitles(app.container)).toEqual(["Oturum a"]);

    await app.click(app.container.querySelector(".archived-bar button"));
    await app.reply("sessions.archive", summary("a"));
    expect(app.container.querySelector("textarea")).not.toBeNull();
    expect(app.container.querySelector(".side-empty")?.textContent).toBe("Arşivde oturum yok.");
    await app.click(app.container.querySelector(".side-clear"));
    expect(rowTitles(app.container).sort()).toEqual(["Oturum a", "Oturum b"]);

    await pick(more, "Sil");
    const confirm = [...document.body.querySelectorAll('[role="alertdialog"] button')].at(-1);
    await app.click(confirm ?? null);
    const removed = await app.reply("sessions.delete", null);
    expect(removed.args).toEqual({ sessionId: "a" });
    expect(location.hash).toBe("");
    expect(app.container.querySelector(".notice-view")?.textContent).toContain("Bir oturum seç");
    expect(rowTitles(app.container)).toEqual(["Oturum b"]);
    expect(app.socket().frames("unsub")).toEqual([{ t: "unsub", topic: "s:a" }]);
  });

  test("the composer bar shows Claude's model and changes mode, effort and Ultracode through the hub", async () => {
    history.replaceState(null, "", "#/s/a");
    const app = await start();
    const applied = {
      appliedModel: "claude-sonnet-5-5",
      appliedEffort: "medium",
      ultracodeAvailable: true,
    };
    await app.receive({ t: "ev", topic: "sidebar", kind: "list", data: [summary("a")] });
    await app.receive({ t: "ev", topic: "s:a", kind: "window", data: { items: [], olderSeq: null } });
    await app.receive({
      t: "ev",
      topic: "s:a",
      kind: "state",
      data: state("a", { model: null, ...applied }),
    });
    const levels = ["low", "medium", "high", "xhigh", "max"];
    await app.reply("sessions.models", {
      models: [
        { value: "default", resolved: "claude-sonnet-5-5", label: "Default (recommended)", efforts: levels },
        { value: "opus", resolved: "claude-opus-5-5", label: "Opus", efforts: levels },
        { value: "sonnet", resolved: "claude-sonnet-5-5", label: "Sonnet", efforts: levels },
      ],
    });
    const pills = () =>
      [...app.container.querySelectorAll(".prompt-bar .pill")].map((pill) => pill.textContent);
    expect(pills()).toEqual(["Sonnet 5.5Orta", "Elle onay"]);

    await app.click(app.container.querySelector(".pill-end .pill"));
    const ultracode = () => document.body.querySelector('.mode-panel [role="switch"]');
    expect(ultracode()?.getAttribute("aria-checked")).toBe("false");
    await app.click(ultracode());
    const on = await app.reply(
      "sessions.setOptions",
      summary("a", { state: state("a", { ...applied, ultracode: true }) }),
    );
    expect(on.args).toEqual({ sessionId: "a", ultracode: true });
    await app.receive({
      t: "ev",
      topic: "s:a",
      kind: "state",
      data: state("a", { model: null, ...applied, ultracode: true }),
    });
    expect(ultracode()?.getAttribute("aria-checked")).toBe("true");

    const log = app.container.querySelector(".log");
    await act(async () => log?.dispatchEvent(new Event("scroll", { bubbles: false })));
    expect(document.body.querySelector(".mode-panel")).not.toBeNull();

    const high = document.body.querySelector('.mode-panel .effort-dot[aria-label="Yüksek"]');
    await app.click(high);
    const effort = await app.reply("sessions.setOptions", summary("a"));
    expect(effort.args).toEqual({ sessionId: "a", effort: "high" });
    await app.receive({
      t: "ev",
      topic: "s:a",
      kind: "state",
      data: state("a", { model: null, effort: "high", ...applied, appliedEffort: "high", ultracode: true }),
    });
    expect(document.body.querySelector('.mode-panel [role="slider"]')?.getAttribute("aria-valuetext")).toBe(
      "Yüksek",
    );
    expect(pills()[0]).toBe("Sonnet 5.5Yüksek");

    const plan = [...document.body.querySelectorAll(".mode-panel .mode-item")].find(
      (item) => item.querySelector(".mode-label")?.textContent === "Plan",
    );
    await app.click(plan ?? null);
    const mode = await app.reply("sessions.setOptions", summary("a"));
    expect(mode.args).toEqual({ sessionId: "a", permissionMode: "plan" });
    expect(document.body.querySelector(".mode-panel")).toBeNull();
    await app.receive({
      t: "ev",
      topic: "s:a",
      kind: "state",
      data: state("a", { model: null, effort: "high", permissionMode: "plan", ...applied, ultracode: true }),
    });
    expect(pills()[1]).toBe("Plan");
  });

  test("a link to an archived session looks it up and opens it", async () => {
    history.replaceState(null, "", "#/s/old");
    const app = await start();
    await app.receive({ t: "ev", topic: "sidebar", kind: "list", data: [summary("a")] });
    expect(app.container.querySelector(".topbar")).toBeNull();
    const asked = await app.reply("sessions.get", summary("old", { archived: true, title: "Eski iş" }));
    expect(asked.args).toEqual({ sessionId: "old" });
    expect(app.container.querySelector(".topbar-title")?.textContent).toBe("Eski iş");
    expect(app.container.querySelector(".archived-bar")).not.toBeNull();
    expect(rowTitles(app.container)).toEqual(["Oturum a"]);
  });

  test("opens the accounts page from the sidebar and picks a session's account from the composer", async () => {
    history.replaceState(null, "", "#/s/a");
    const app = await start();
    await app.receive({ t: "ev", topic: "sidebar", kind: "list", data: [summary("a")] });
    await app.receive({ t: "ev", topic: "s:a", kind: "window", data: { items: [], olderSeq: null } });
    await app.receive({
      t: "ev",
      topic: "s:a",
      kind: "state",
      data: state("a", { activeAccountId: "acc1" }),
    });
    await app.reply("sessions.models", {
      models: [{ value: "opus", resolved: "claude-opus-5-5", label: "Opus", efforts: ["low", "medium"] }],
    });
    const accounts = {
      accounts: [
        {
          id: "acc1",
          label: "Ana",
          email: null,
          plan: null,
          position: 0,
          limitedUntil: null,
          limitedWindow: null,
          createdAt: 1,
          copies: [{ grantId: "g1", machineName: "dev-box", osUser: "dev", state: "written" }],
          usage: [],
        },
      ],
      soleGrants: [],
    };
    await app.reply("accounts.list", accounts);
    const pills = () =>
      [...app.container.querySelectorAll(".prompt-bar .pill")].map((pill) => pill.textContent);
    expect(pills()).toEqual(["Opus 5.5", "Otomatik · Ana", "Elle onay"]);
    await app.click(app.container.querySelectorAll(".prompt-bar .pill")[1] ?? null);
    const item = [...document.body.querySelectorAll('[role="menu"] [role^="menuitem"]')].find(
      (element) => element.textContent === "Ana",
    );
    await app.click(item ?? null);
    const used = await app.reply("accounts.useInSession", null);
    expect([used.args, used.opId]).toEqual([{ sessionId: "a", mode: "acc1" }, "op-1"]);

    await app.click(app.container.querySelector(".side-link"));
    expect(location.hash).toBe("#/accounts");
    expect(app.container.querySelector(".acc-page .topbar-title")?.textContent).toBe("Hesaplar");
    expect(app.container.querySelector(".acc-intro h2")?.textContent).toBe("Claude hesapları");
    await app.reply("sessions.grants", [{ id: "g1", spaceId: "sp1", machineName: "dev-box", osUser: "dev" }]);
    await app.reply("accounts.list", accounts);
    const names = () =>
      [...app.container.querySelectorAll("tbody tr[data-account] .acc-name")].map((el) => el.textContent);
    expect(names()).toEqual(["Ana"]);
    await app.receive({ t: "ev", topic: "accounts", kind: "changed", data: null });
    await act(async () => Bun.sleep(300));
    await app.reply("accounts.list", {
      ...accounts,
      accounts: [
        ...accounts.accounts,
        {
          ...accounts.accounts[0],
          id: "acc2",
          label: "Yedek",
          position: 1,
          createdAt: Date.now(),
          usage: [
            {
              window: "five_hour",
              utilization: 0.95,
              resetsAt: Date.now() + 3_600_000,
              status: "allowed",
              observedAt: Date.now(),
            },
          ],
        },
      ],
    });
    expect(names()).toEqual(["Ana", "Yedek"]);
    const alerts = [...app.container.querySelectorAll(".side-link .side-pill")];
    expect(alerts.map((pill) => [pill.textContent, pill.getAttribute("data-tone")])).toEqual([
      ["1", "bad"],
      ["1", "warn"],
    ]);
    expect(alerts[0]?.getAttribute("data-tip")).toBe("1 hesabın kullanımı sınıra yakın");
    expect(app.container.querySelector(".side-link")?.getAttribute("aria-current")).toBe("page");

    await act(async () => {
      history.replaceState(null, "", "#/s/a");
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    });
    expect(app.container.querySelector(".topbar-title")?.textContent).toBe("Oturum a");
    await app.receive({
      t: "ev",
      topic: "s:a",
      kind: "state",
      data: state("a", { activeAccountId: "acc-new" }),
    });
    const again = await app.reply("accounts.list", {
      accounts: [{ ...accounts.accounts[0], id: "acc-new", label: "Yeni" }],
      soleGrants: [],
    });
    expect(again.args).toEqual({});
    expect(pills()[1]).toBe("Otomatik · Yeni");
  });

  test("an admin gets the admin link in the sidebar, and it opens the admin page inside the app", async () => {
    const calls: string[] = [];
    const admin = fakeAdmin(calls);
    const signed: Signed = {
      me: {
        id: "u1",
        username: "ayse",
        displayName: "Ayşe",
        locale: "tr",
        admin: true,
        settings: DEFAULT_SETTINGS,
      },
      api: {
        state: async () => null,
        needsFirstRun: async () => false,
        firstRun: async () => undefined,
        login: async () => undefined,
        linkInfo: async () => ({ username: "ayse", displayName: "Ayşe", purpose: "setup" }),
        redeemLink: async () => undefined,
        changePassword: async () => undefined,
        logout: async () => undefined,
      },
      onSignedOut: () => undefined,
    };
    const app = await start(signed, undefined, { admin });
    await app.receive({ t: "ev", topic: "sidebar", kind: "list", data: [] });
    const link = [...app.container.querySelectorAll(".side-link")].find(
      (element) => element.textContent === "Yönetim",
    );
    expect(link).toBeDefined();
    await app.click(link ?? null);
    for (let tries = 0; tries < 50 && app.container.querySelector(".adm-page") === null; tries++) {
      await act(async () => Bun.sleep(10));
    }
    await act(async () => Bun.sleep(5));
    expect(location.hash).toBe("#/admin");
    expect(app.container.querySelector(".adm-page h1")?.textContent).toBe("Yönetim");
    expect(calls).toEqual(["overview"]);
    const follow = async (hash: string) => {
      await act(async () => {
        location.hash = hash;
        window.dispatchEvent(new Event("hashchange"));
      });
    };
    await follow("#/admin/people");
    expect(location.hash).toBe("#/admin/people");
    expect(app.container.querySelector(".adm-page")?.textContent).toContain("@ayse · sen");
    await follow("#/admin/people/u1");
    expect(location.hash).toBe("#/admin/people/u1");
    expect(app.container.querySelector(".adm-page h1")?.textContent).toBe("Ayşe");
    expect(link?.getAttribute("aria-current")).toBe("page");
    await app.click(link ?? null);
    expect(location.hash).toBe("#/admin");
    expect(app.container.querySelector(".adm-page h1")?.textContent).toBe("Yönetim");
    await follow("#/admin/people/u1/../../x");
    expect(app.container.querySelector(".adm-page")).toBeNull();
    expect(calls).toEqual(["overview"]);
    act(() => root?.unmount());
    root = null;
    document.body.innerHTML = "";
    const plain = await start();
    await plain.receive({ t: "ev", topic: "sidebar", kind: "list", data: [] });
    expect(
      [...plain.container.querySelectorAll(".side-link")].some(
        (element) => element.textContent === "Yönetim",
      ),
    ).toBe(false);
    expect(plain.container.querySelector(".adm-page")).toBeNull();
  });

  test("someone made admin while the page is open gets the admin link without reloading, and loses it the same way", async () => {
    let admin = false;
    const me = {
      id: "u1",
      username: "ayse",
      displayName: "Ayşe",
      locale: "tr",
      admin: false,
      settings: DEFAULT_SETTINGS,
    };
    const signed: Signed = {
      me,
      api: {
        state: async () => ({ ...me, admin }),
        needsFirstRun: async () => false,
        firstRun: async () => undefined,
        login: async () => undefined,
        linkInfo: async () => ({ username: "ayse", displayName: "Ayşe", purpose: "setup" }),
        redeemLink: async () => undefined,
        changePassword: async () => undefined,
        logout: async () => undefined,
      },
      onSignedOut: () => undefined,
    };
    const app = await start(signed, memoryPrefs(), { spaces: true, admin: fakeAdmin([]) });
    const personal: SpaceSummary = {
      id: "sp1",
      kind: "personal",
      name: "Ayşe",
      role: "owner",
      status: "active",
      invitedBy: null,
      members: 1,
    };
    await app.reply("spaces.list", [personal]);
    await app.receive({ t: "ev", topic: "sidebar", kind: "list", data: [] });
    const link = () =>
      [...app.container.querySelectorAll(".side-link")].some((element) => element.textContent === "Yönetim");
    await act(async () => Bun.sleep(5));
    expect(link()).toBe(false);
    admin = true;
    await app.receive({ t: "ev", topic: "spaces", kind: "changed", data: null });
    await app.reply("spaces.list", [personal]);
    await act(async () => Bun.sleep(5));
    expect(link()).toBe(true);
    const acme: SpaceSummary = { ...personal, id: "acme", kind: "team", name: "Acme" };
    await app.receive({ t: "ev", topic: "spaces", kind: "changed", data: null });
    await app.reply("spaces.list", [personal, acme]);
    for (const space of ["Acme", "Ayşe (kişisel)", "Ayşe (kişisel)"]) {
      await act(async () => {
        location.hash = "#/admin/people";
        window.dispatchEvent(new Event("hashchange"));
      });
      for (let tries = 0; tries < 50 && app.container.querySelector(".adm-page") === null; tries++) {
        await act(async () => Bun.sleep(10));
      }
      expect(app.container.querySelector(".adm-page")).not.toBeNull();
      await app.click(app.container.querySelector(`.sp-rail-item[aria-label="${space}"]`));
      expect([space, location.hash, app.container.querySelector(".adm-page") === null]).toEqual([
        space,
        "",
        true,
      ]);
    }
    admin = false;
    await app.receive({ t: "ev", topic: "spaces", kind: "changed", data: null });
    await app.reply("spaces.list", [personal]);
    await act(async () => Bun.sleep(5));
    expect(link()).toBe(false);
  });

  test("the user menu signs out and changes the password", async () => {
    const calls: string[] = [];
    const app = await start({
      me: {
        id: "u1",
        username: "ayse",
        displayName: "Ayşe",
        locale: "tr",
        admin: false,
        settings: DEFAULT_SETTINGS,
      },
      api: {
        state: async () => null,
        needsFirstRun: async () => false,
        firstRun: async () => undefined,
        login: async () => undefined,
        linkInfo: async () => ({ username: "ayse", displayName: "Ayşe", purpose: "setup" }),
        redeemLink: async () => undefined,
        changePassword: async () => undefined,
        logout: async () => {
          calls.push("logout");
        },
      },
      onSignedOut: () => calls.push("signed out"),
    });
    await app.receive({ t: "ev", topic: "sidebar", kind: "list", data: [] });
    const me = app.container.querySelector(".side-me");
    expect(me?.textContent).toBe("Ayşe");
    const pick = async (name: string) => {
      await app.click(me);
      const item = [...document.body.querySelectorAll('[role="menu"] [role^="menuitem"]')].find(
        (element) => element.textContent === name,
      );
      await app.click(item ?? null);
    };
    await pick("Parolayı değiştir");
    expect(document.body.querySelector(".dialog h2")?.textContent).toBe("Parolayı değiştir");
    await act(async () => {
      document.body
        .querySelector(".dialog input")
        ?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      await Bun.sleep(30);
    });
    expect(document.body.querySelector(".dialog")).toBeNull();
    await pick("Çıkış yap");
    await act(async () => Bun.sleep(1));
    expect(calls).toEqual(["logout", "signed out"]);
  });

  test("settings open from the gear and the user menu, apply at once and follow the other devices", async () => {
    history.replaceState(null, "", "#/s/a");
    const signed: Signed = {
      me: {
        id: "u1",
        username: "ayse",
        displayName: "Ayşe",
        locale: "tr",
        admin: false,
        settings: { ...DEFAULT_SETTINGS, chatWidth: "wide" },
      },
      api: {
        state: async () => null,
        needsFirstRun: async () => false,
        firstRun: async () => undefined,
        login: async () => undefined,
        linkInfo: async () => ({ username: "ayse", displayName: "Ayşe", purpose: "setup" }),
        redeemLink: async () => undefined,
        changePassword: async () => undefined,
        logout: async () => undefined,
      },
      onSignedOut: () => undefined,
    };
    const app = await start(signed, undefined, { settings: true });
    await app.receive({ t: "ev", topic: "sidebar", kind: "list", data: [summary("a")] });
    const width = () => app.container.querySelector(".chat")?.getAttribute("data-width");
    expect(width()).toBe("wide");
    await app.receive({ t: "ev", topic: "settings", kind: "changed", data: null });
    await app.reply("identity.settings", { chatWidth: "normal", sendKey: "ctrlEnter" });
    expect(width()).toBe("normal");
    await app.click(app.container.querySelector('.topbar [aria-label="Ayarlar"]'));
    await act(async () => Bun.sleep(10));
    const dialog = document.body.querySelector(".dialog.settings");
    expect(dialog?.querySelector("h2")?.textContent).toBe("Ayarlar");
    const option = (name: string) =>
      [...(dialog?.querySelectorAll<HTMLElement>(".seg-opt") ?? [])].find(
        (element) => element.textContent === name,
      ) ?? null;
    await app.click(option("Tam"));
    expect(width()).toBe("full");
    const write = app
      .socket()
      .frames("req")
      .find((frame) => frame.op === "identity.changeSettings");
    expect(write?.args).toEqual({ chatWidth: "full" });
    expect(write?.opId).toBe("settings-op");
    await app.receive({ t: "ev", topic: "settings", kind: "changed", data: null });
    await app.reply("identity.settings", { chatWidth: "normal", sendKey: "ctrlEnter" });
    expect(width()).toBe("full");
    await app.reply("identity.changeSettings", { chatWidth: "full", sendKey: "ctrlEnter" });
    expect(width()).toBe("full");
    await app.click(option("Enter"));
    expect(composerOf(app).placeholder).toContain("Enter gönderir");
    expect(dialog?.querySelector(".settings-about")?.textContent).toContain("Shift+Enter");
    await app.fail("identity.changeSettings", "internal");
    await app.reply("identity.settings", { chatWidth: "full", sendKey: "ctrlEnter" });
    expect(composerOf(app).placeholder).toContain("Ctrl+Enter");
    await act(async () => {
      dialog?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      await Bun.sleep(30);
    });
    expect(document.body.querySelector(".dialog.settings") === null).toBe(true);
    await app.click(app.container.querySelector(".side-me"));
    const item = [...document.body.querySelectorAll('[role="menu"] [role^="menuitem"]')].find(
      (element) => element.textContent === "Ayarlar",
    );
    await app.click(item ?? null);
    await act(async () => Bun.sleep(10));
    expect(document.body.querySelector(".dialog.settings") === null).toBe(false);
  });

  test("theme and language follow the account, start from the system and switch the screen at once", async () => {
    history.replaceState(null, "", "#/s/a");
    const looks: Look[] = [];
    const appearance: Appearance = {
      locale: (language) => (language === "system" ? "tr" : language),
      apply: (look) => {
        looks.push(look);
      },
    };
    const signed: Signed = {
      me: {
        id: "u1",
        username: "ayse",
        displayName: "Ayşe",
        locale: "tr",
        admin: false,
        settings: DEFAULT_SETTINGS,
      },
      api: {
        state: async () => null,
        needsFirstRun: async () => false,
        firstRun: async () => undefined,
        login: async () => undefined,
        linkInfo: async () => ({ username: "ayse", displayName: "Ayşe", purpose: "setup" }),
        redeemLink: async () => undefined,
        changePassword: async () => undefined,
        logout: async () => undefined,
      },
      onSignedOut: () => undefined,
    };
    const app = await start(signed, undefined, { settings: true, appearance });
    await app.receive({ t: "ev", topic: "sidebar", kind: "list", data: [summary("a")] });
    expect(looks.at(-1)).toEqual({ theme: "system", language: "system" });
    await app.click(app.container.querySelector('.topbar [aria-label="Ayarlar"]'));
    await act(async () => Bun.sleep(10));
    const dialog = () => document.body.querySelector(".dialog.settings");
    const option = (name: string) =>
      [...(dialog()?.querySelectorAll<HTMLElement>(".seg-opt") ?? [])].find(
        (element) => element.textContent === name,
      ) ?? null;
    expect(option("Sistem") === null).toBe(false);
    await app.click(option("Koyu"));
    expect(looks.at(-1)).toEqual({ theme: "dark", language: "system" });
    const write = app
      .socket()
      .frames("req")
      .find((frame) => frame.op === "identity.changeSettings");
    expect(write?.args).toEqual({ theme: "dark" });
    await app.reply("identity.changeSettings", { ...DEFAULT_SETTINGS, theme: "dark" });
    await app.click(option("English"));
    expect(dialog()?.querySelector("h2")?.textContent).toBe("Settings");
    expect(app.container.querySelector('.topbar [aria-label="Settings"]') === null).toBe(false);
    expect(looks.at(-1)).toEqual({ theme: "dark", language: "en" });
    await app.reply("identity.changeSettings", { ...DEFAULT_SETTINGS, theme: "dark", language: "en" });
    await app.receive({ t: "ev", topic: "settings", kind: "changed", data: null });
    await app.reply("identity.settings", { ...DEFAULT_SETTINGS, theme: "light", language: "tr" });
    expect(dialog()?.querySelector("h2")?.textContent).toBe("Ayarlar");
    expect(looks.at(-1)).toEqual({ theme: "light", language: "tr" });
  });

  test("background work, agent cards, a stop per task and the context reach the screen", async () => {
    history.replaceState(null, "", "#/s/a");
    const app = await start();
    const all = claudeItems("agents");
    const launched = all.findIndex((item) => item.kind === "result") + 1;
    await app.receive({ t: "ev", topic: "sidebar", kind: "list", data: [summary("a")] });
    await app.receive({
      t: "ev",
      topic: "s:a",
      kind: "window",
      data: { items: all.slice(0, launched), olderSeq: null },
    });
    const task = {
      taskId: "ad3b87698c9c848ca",
      type: "local_agent",
      description: "Run sleep in background",
      toolUseId: "toolu_01NiPCDmmofbSANQz8r9snuH",
      parentTaskId: null,
      owned: false,
      subagentType: "general-purpose",
      startedAt: Date.now() - 5000,
      waiting: false,
    };
    await app.receive({
      t: "ev",
      topic: "s:a",
      kind: "state",
      data: state("a", {
        status: "background",
        background: true,
        tasks: [task],
        context: { used: 20_000, max: 1_000_000, percent: 2, categories: [] },
      }),
    });
    expect(app.container.querySelector(".state")?.textContent).toBe("arka planda çalışıyor· 1 ajan");
    const cards = () => [...app.container.querySelectorAll(".ev-agent")];
    expect(cards().map((card) => card.getAttribute("data-task"))).toEqual(["completed", "running"]);
    expect(cards()[0]?.textContent).toContain("general-purpose");
    expect(cards()[0]?.querySelectorAll(".agent-step")).toHaveLength(1);
    expect(app.container.querySelector(".tray-label")?.textContent).toBe("Arka planda · 1 ajan");
    expect(app.container.querySelector(".tray-list")).toBeNull();
    await app.click(app.container.querySelector(".tray-head"));
    expect(app.container.querySelector(".tray-name")?.textContent).toBe("Run sleep in background");
    expect(app.container.querySelector(".prompt-bar .btn-round")?.getAttribute("data-tip")).toBe("Gönder");
    expect(app.container.querySelector(".cstatus-ctx")?.textContent).toBe("%2 bağlam");

    await app.click(app.container.querySelector(".tray-stop"));
    const stop = await app.reply("sessions.stopTask", null);
    expect(stop.args).toEqual({ sessionId: "a", taskId: "ad3b87698c9c848ca" });

    await app.receive({ t: "ev", topic: "s:a", kind: "events", data: { items: all.slice(launched) } });
    await app.receive({ t: "ev", topic: "s:a", kind: "state", data: state("a", { status: "ready" }) });
    expect(cards().map((card) => card.getAttribute("data-task"))).toEqual(["completed", "completed"]);
    expect(app.container.querySelector(".tray")).toBeNull();
    expect([...app.container.querySelectorAll(".ev-notice")].map((row) => row.textContent)).toContain(
      "Arka plan işi bitti: Run sleep in background",
    );
    expect(app.container.querySelector(".state")?.textContent).toBe("hazır");
  });

  test("an agent's question, its runaway command and the agent waiting on it are all on screen", async () => {
    history.replaceState(null, "", "#/s/a");
    const app = await start();
    const all = claudeItems("stuckloop");
    const asked = all.findIndex((item) => item.kind === "control_request");
    const request = JSON.parse(all[asked]?.payload ?? "{}");
    await app.receive({ t: "ev", topic: "sidebar", kind: "list", data: [summary("a")] });
    await app.receive({
      t: "ev",
      topic: "s:a",
      kind: "window",
      data: { items: all.slice(0, asked + 1), olderSeq: null },
    });
    await app.receive({
      t: "ev",
      topic: "s:a",
      kind: "state",
      data: state("a", {
        status: "waiting_answer",
        pending: [
          {
            requestId: request.request_id,
            subtype: "can_use_tool",
            toolName: "Bash",
            input: request.request.input,
          },
        ],
      }),
    });
    expect(app.container.querySelector(".perm h2")?.textContent).toBe(
      "40 saniye bekleyen ajan izin istiyor: Bash",
    );
    expect(app.container.querySelector(".perm-why")?.textContent).toContain("Quoted text");
    const allow = () => app.container.querySelector<HTMLButtonElement>(".perm-actions .btn-primary");
    await app.click(allow());
    expect(allow()?.disabled).toBe(true);
    await app.fail("sessions.answer", "internal");
    await act(async () => Bun.sleep(1));
    expect(allow()?.disabled).toBe(false);
    await app.click(allow());
    const answer = await app.reply("sessions.answer", null);
    expect(answer.args).toMatchObject({ sessionId: "a", requestId: request.request_id, allow: true });

    const answered = {
      seq: all.length + 1,
      ts: all.length + 1,
      runId: "r1",
      stream: "hub" as const,
      kind: "notice",
      subtype: "permission_answer",
      lane: "main" as const,
      visible: false,
      opId: null,
      payload: JSON.stringify({ requestId: request.request_id, allow: true }),
    };
    await app.receive({
      t: "ev",
      topic: "s:a",
      kind: "events",
      data: {
        items: [
          ...all.slice(
            asked + 1,
            all.findIndex((item) => item.payload.includes('"status":"stopped"')),
          ),
          answered,
        ],
      },
    });
    const owner = "a380898f0489dc225";
    await app.receive({
      t: "ev",
      topic: "s:a",
      kind: "state",
      data: state("a", {
        status: "background",
        background: true,
        tasks: [
          {
            taskId: "b38sxij9q",
            type: "local_bash",
            description: "Wait until background sleep finishes",
            toolUseId: null,
            parentTaskId: owner,
            owned: true,
            subagentType: null,
            startedAt: Date.now() - 125_000,
            waiting: false,
          },
          {
            taskId: owner,
            type: "local_agent",
            description: "40 saniye bekleyen ajan",
            toolUseId: "toolu_01YDgxJDzzWudWztWfo1FSDs",
            parentTaskId: null,
            owned: false,
            subagentType: "general-purpose",
            startedAt: Date.now() - 140_000,
            waiting: true,
          },
        ],
      }),
    });
    expect(app.container.querySelector(".perm")).toBeNull();
    expect(app.container.querySelector(".ev-perm-done b")?.textContent).toBe("Bash izni verildi");
    expect(app.container.querySelector(".ev-agent")?.getAttribute("data-task")).toBe("waiting");
    expect([...app.container.querySelectorAll(".ev-notice")].map((row) => row.textContent)).toContain(
      "Arka plan ajanı rapor verdi, komutlarını bekliyor: 40 saniye bekleyen ajan",
    );
    expect(app.container.querySelector(".ev-agent .agent-title")?.textContent).toBe(
      "40 saniye bekleyen ajan",
    );
    expect(app.container.querySelector(".state")?.textContent).toBe("arka planda çalışıyor· 1 ajan, 1 komut");
    expect(app.container.querySelector(".tray-label")?.textContent).toBe("Arka planda · 1 ajan, 1 komut");
    await app.click(app.container.querySelector(".tray-head"));
    const items = [...app.container.querySelectorAll(".tray-item")];
    expect(
      items.map((item) => [item.querySelector(".tray-name")?.textContent, item.hasAttribute("data-depth")]),
    ).toEqual([
      ["40 saniye bekleyen ajan", false],
      ["Wait until background sleep finishes", true],
    ]);
    expect(items[0]?.querySelector(".tray-meta")?.textContent).toBe("komutlarını bekliyor");
    expect(items[1]?.querySelector(".tray-meta")?.textContent).toMatch(/^2 dk \d+ sn$/);
    await app.click(items[1]?.querySelector(".tray-stop") ?? null);
    const stop = await app.reply("sessions.stopTask", null);
    expect(stop.args).toEqual({ sessionId: "a", taskId: "b38sxij9q" });
    expect(items[1]?.querySelector<HTMLButtonElement>(".tray-stop")?.disabled).toBe(true);
  });

  test("a closed sidebar and a closed folder stay closed after the page is reloaded", async () => {
    const prefs = memoryPrefs();
    history.replaceState(null, "", "#/s/a");
    const open = async () => {
      const app = await start(undefined, prefs);
      await app.receive({ t: "ev", topic: "sidebar", kind: "list", data: [summary("a")] });
      await app.receive({ t: "ev", topic: "s:a", kind: "window", data: { items: [], olderSeq: null } });
      return app;
    };
    const toggle = (app: App) =>
      app.container.querySelector<HTMLElement>('.topbar button[data-tip="Kenar çubuğunu aç veya kapat"]');
    const first = await open();
    expect(first.container.querySelector(".sgroup-h")?.getAttribute("aria-expanded")).toBe("true");
    await first.click(first.container.querySelector(".sgroup-h"));
    expect(first.container.querySelector(".sgroup-h")?.getAttribute("aria-expanded")).toBe("false");
    await first.click(toggle(first));
    expect(first.container.querySelector(".sgroup-h")).toBeNull();
    expect([prefs.sidebar(), [...prefs.folds().closed]]).toEqual([false, ["dev-box\u0000/home/dev/shop"]]);

    act(() => root?.unmount());
    document.body.innerHTML = "";
    const again = await open();
    expect(again.container.querySelector(".sgroup-h")).toBeNull();
    await again.click(toggle(again));
    expect(again.container.querySelector(".sgroup-h")?.getAttribute("aria-expanded")).toBe("false");
    expect(prefs.sidebar()).toBe(true);
  });

  test("unsent text survives a reload and another tab, and a message sent just before the tab closes neither comes back nor goes out twice", async () => {
    history.replaceState(null, "", "#/s/a");
    const open = async () => {
      const app = await start(undefined, undefined, {
        outbox: browserOutbox(localStorage, "u1"),
        drafts: browserDrafts(localStorage, "u1", window),
      });
      await app.receive({ t: "ev", topic: "sidebar", kind: "list", data: [summary("a")] });
      await app.receive({ t: "ev", topic: "s:a", kind: "window", data: { items: [], olderSeq: null } });
      return app;
    };
    const closeTab = () => {
      act(() => root?.unmount());
      document.body.innerHTML = "";
    };

    const first = await open();
    await typeInto(first, "yarım kalan");
    expect(keptKeys()).toEqual(["apex.draft.v1:u1:a"]);
    closeTab();

    const second = await open();
    expect(composerOf(second).value).toBe("yarım kalan");
    const elsewhere = JSON.stringify({ text: "öteki sekmeden", at: Date.now() });
    localStorage.setItem("apex.draft.v1:u1:a", elsewhere);
    await act(async () => {
      window.dispatchEvent(new StorageEvent("storage", { key: "apex.draft.v1:u1:a", newValue: elsewhere }));
    });
    expect(composerOf(second).value).toBe("öteki sekmeden");
    await typeInto(second, "son hali");
    await pressSend(second);
    expect(composerOf(second).value).toBe("");
    expect(sends(second)).toEqual([[{ sessionId: "a", text: "son hali" }, "op-1"]]);
    expect(keptKeys()).toEqual(["apex.outbox.v1:u1:op-1"]);
    closeTab();

    const third = await open();
    expect(composerOf(third).value).toBe("");
    expect(sends(third)).toEqual([[{ sessionId: "a", text: "son hali" }, "op-1"]]);
    await third.reply("sessions.send", { seq: 1 });
    await third.receive({
      t: "ev",
      topic: "s:a",
      kind: "events",
      data: { items: [{ ...userItem(1, "son hali"), opId: "op-1" }] },
    });
    expect([...third.container.querySelectorAll(".ev")].map((row) => row.textContent)).toEqual(["son hali"]);
    expect(composerOf(third).value).toBe("");
    expect(keptKeys()).toEqual([]);
  });

  test("a message sent just before the tab closed that the hub refuses after the reload comes back into its composer", async () => {
    history.replaceState(null, "", "#/s/a");
    const open = async () => {
      const drafts = browserDrafts(localStorage, "u1", window);
      const app = await start(undefined, undefined, {
        outbox: browserOutbox(localStorage, "u1"),
        drafts,
        onReturned: comeBack(
          drafts,
          createFiles(
            { upload: () => () => undefined, discard: () => undefined, warm: () => undefined },
            () => "f_1",
          ),
          () => i18n,
        ).onReturned,
      });
      await app.receive({ t: "ev", topic: "sidebar", kind: "list", data: [summary("a")] });
      await app.receive({ t: "ev", topic: "s:a", kind: "window", data: { items: [], olderSeq: null } });
      return app;
    };
    const first = await open();
    await typeInto(first, "kapanırken giden");
    await pressSend(first);
    expect(keptKeys()).toEqual(["apex.outbox.v1:u1:op-1"]);
    act(() => root?.unmount());
    document.body.innerHTML = "";

    const again = await open();
    expect(composerOf(again).value).toBe("");
    expect(sends(again)).toEqual([[{ sessionId: "a", text: "kapanırken giden" }, "op-1"]]);
    await again.fail("sessions.send", "conflict", { problem: "session_archived" });
    expect(composerOf(again).value).toBe("kapanırken giden");
    await act(async () => Bun.sleep(30));
    expect([...document.body.querySelectorAll(".toast-text")].at(0)?.textContent).toBe(
      "Bekleyen bir mesajın gönderilmedi.Bu oturum arşivde. Yazın o oturumun mesaj kutusunda duruyor.",
    );
    expect(keptKeys()).toEqual(["apex.draft.v1:u1:a"]);
    expect(again.container.querySelectorAll(".ev")).toHaveLength(0);
  });

  test("a message sent offline just before the tab closed comes back into its composer when the page opens a day later and the hub never got it", async () => {
    history.replaceState(null, "", "#/s/a");
    let clock = Date.now();
    const open = async () => {
      const drafts = browserDrafts(localStorage, "u1", window);
      const app = await start(undefined, undefined, {
        outbox: browserOutbox(localStorage, "u1"),
        drafts,
        onReturned: (entry) => restoreDraft(drafts, entry.sessionId, entry.text),
        now: () => clock,
      });
      await app.receive({ t: "ev", topic: "sidebar", kind: "list", data: [summary("a")] });
      await app.receive({ t: "ev", topic: "s:a", kind: "window", data: { items: [], olderSeq: null } });
      return app;
    };
    const first = await open();
    act(() => first.socket().drop());
    await typeInto(first, "uçakta yazılan");
    await pressSend(first);
    expect(composerOf(first).value).toBe("");
    expect(keptKeys()).toEqual(["apex.outbox.v1:u1:op-1"]);
    act(() => root?.unmount());
    document.body.innerHTML = "";

    clock += 25 * 3_600_000;
    const again = await open();
    expect(sends(again)).toEqual([]);
    expect(composerOf(again).value).toBe("");
    const asked = await again.reply("sessions.held", { held: [] });
    expect(asked.args).toEqual({ sessionId: "a", opIds: ["op-1"] });
    expect(composerOf(again).value).toBe("uçakta yazılan");
    expect(keptKeys()).toEqual(["apex.draft.v1:u1:a"]);
  });

  test("a message the hub refuses comes back into the composer and is still there after a reload", async () => {
    history.replaceState(null, "", "#/s/a");
    const open = async () => {
      const app = await start(undefined, undefined, {
        outbox: browserOutbox(localStorage, "u1"),
        drafts: browserDrafts(localStorage, "u1", window),
      });
      await app.receive({ t: "ev", topic: "sidebar", kind: "list", data: [summary("a")] });
      await app.receive({ t: "ev", topic: "s:a", kind: "window", data: { items: [], olderSeq: null } });
      return app;
    };
    const first = await open();
    await typeInto(first, "geri dönecek");
    await pressSend(first);
    expect(composerOf(first).value).toBe("");
    await first.fail("sessions.send", "conflict");
    expect(composerOf(first).value).toBe("geri dönecek");
    expect(first.container.querySelector(".cstatus-err")).not.toBeNull();
    expect(keptKeys()).toEqual(["apex.draft.v1:u1:a"]);
    act(() => root?.unmount());
    document.body.innerHTML = "";

    const again = await open();
    expect(composerOf(again).value).toBe("geri dönecek");
    expect(sends(again)).toEqual([]);
  });

  const uploaded: UploadedFile = {
    id: "0d9f8c1e-1111-4222-8333-444455556666",
    name: "rapor.pdf",
    size: 2048,
    mediaType: "application/pdf",
    image: false,
  };
  const filePort = (keep?: FileKeep): FilePort =>
    createFiles(
      {
        upload: ({ id, name }, events) => {
          events.finished({ ...uploaded, id, name });
          return () => undefined;
        },
        discard: () => undefined,
        warm: () => undefined,
      },
      () => uploaded.id,
      keep,
    );
  const openWithFiles = async (keep = false, now?: () => number) => {
    const files = filePort(keep ? browserFiles(localStorage, sessionStorage, "u1", window) : undefined);
    const drafts = browserDrafts(localStorage, "u1", window);
    const app = await start(undefined, undefined, {
      outbox: browserOutbox(localStorage, "u1"),
      drafts,
      files,
      ...comeBack(drafts, files, () => i18n),
      ...(now === undefined ? {} : { now }),
    });
    await app.receive({ t: "ev", topic: "sidebar", kind: "list", data: [summary("a"), summary("b")] });
    await app.receive({ t: "ev", topic: "s:a", kind: "window", data: { items: [], olderSeq: null } });
    return app;
  };
  const closePage = (): void => {
    act(() => root?.unmount());
    document.body.innerHTML = "";
  };
  const waiting = (app: App) =>
    [...app.container.querySelectorAll<HTMLElement>(".composer .file")].map(
      (chip) => `${chip.querySelector(".file-name")?.textContent} ${chip.dataset.state}`,
    );
  const add = (app: App, name: string): void =>
    pickFiles(app.container.querySelector('.composer input[type="file"]'), [new File(["x"], name)]);

  test("a file goes out with its message, shows in the chat, and after a reload a refusal brings both back", async () => {
    history.replaceState(null, "", "#/s/a");
    const first = await openWithFiles();
    add(first, "rapor.pdf");
    expect(waiting(first)).toEqual(["rapor.pdf ready"]);
    await typeInto(first, "buna bak");
    await pressSend(first);
    expect(sends(first)).toEqual([[{ sessionId: "a", text: "buna bak", files: [uploaded.id] }, "op-1"]]);
    expect(waiting(first)).toEqual([]);
    expect(first.container.querySelector(".ev-user a.file")?.getAttribute("href")).toBe(
      `/api/file/attachments/${uploaded.id}`,
    );
    closePage();

    const again = await openWithFiles();
    expect(sends(again)).toEqual([[{ sessionId: "a", text: "buna bak", files: [uploaded.id] }, "op-1"]]);
    await again.fail("sessions.send", "conflict");
    expect(composerOf(again).value).toBe("buna bak");
    expect(waiting(again)).toEqual(["rapor.pdf ready"]);
    expect(again.container.querySelector(".ev-user")).toBeNull();
    closePage();

    const once = await openWithFiles();
    add(once, "rapor.pdf");
    await pressSend(once);
    closePage();
    const last = await openWithFiles();
    await last.fail("sessions.send", "not_found", { problem: "gone", ids: [uploaded.id] });
    expect(waiting(last)).toEqual(["rapor.pdf failed"]);
    expect(last.container.querySelector(".cstatus-err")?.textContent).toBe(
      "1 dosya hub'da yok: çıkarıp yeniden ekle.",
    );
  });

  test("a file that waits to be sent is still there after a reload, and is forgotten once it was sent or its session deleted", async () => {
    history.replaceState(null, "", "#/s/a");
    const first = await openWithFiles(true);
    add(first, "rapor.pdf");
    await typeInto(first, "yarın");
    closePage();

    const second = await openWithFiles(true);
    expect([composerOf(second).value, waiting(second)]).toEqual(["yarın", ["rapor.pdf ready"]]);
    await pressSend(second);
    expect(sends(second)).toEqual([[{ sessionId: "a", text: "yarın", files: [uploaded.id] }, "op-1"]]);
    await second.reply("sessions.send", { seq: 1 });
    closePage();

    const third = await openWithFiles(true);
    expect([composerOf(third).value, waiting(third)]).toEqual(["", []]);
    add(third, "silinecek.pdf");
    expect(Object.keys(localStorage)).toContain(`apex.file.v1:u1:a:${uploaded.id}`);
    await third.click(third.container.querySelector('.topbar-actions [aria-haspopup="menu"]'));
    const item = [...document.body.querySelectorAll('[role="menu"] [role^="menuitem"]')].find(
      (element) => element.textContent === "Sil",
    );
    await third.click(item ?? null);
    await third.click([...document.body.querySelectorAll('[role="alertdialog"] button')].at(-1) ?? null);
    await third.reply("sessions.delete", null);
    expect(Object.keys(localStorage).filter((name) => name.startsWith("apex.file."))).toEqual([]);
  });

  test("a message that waited for over a day without its files being sent is told by their names, and leads to its session", async () => {
    history.replaceState(null, "", "#/s/a");
    let clock = Date.now();
    const first = await openWithFiles(true);
    act(() => first.socket().drop());
    add(first, "rapor.pdf");
    await pressSend(first);
    expect(waiting(first)).toEqual([]);
    closePage();

    clock += 25 * 3_600_000;
    history.replaceState(null, "", "#/s/b");
    const again = await openWithFiles(true, () => clock);
    expect(sends(again)).toEqual([]);
    await again.reply("sessions.held", { held: [] });
    await settleKit();
    const note = document.body.querySelector(".toast-root");
    expect(note?.querySelector(".toast-title")?.textContent).toBe("Gönderilmedi: rapor.pdf");
    expect(note?.querySelector(".toast-desc")?.textContent).toBe(
      "Bir günden uzun bekleyen dosya hub'dan silinir. Yeniden ekle.",
    );
    const open = note?.querySelector<HTMLElement>(".toast-action");
    expect(open?.textContent).toBe("Oturumu aç");
    await settleKit(() => open?.click());
    expect(location.hash).toBe("#/s/a");
    await settleKit(() => document.body.querySelector<HTMLElement>(".toast-close")?.click());
  });

  test("where files go is a personal setting, and one session can differ from it", async () => {
    history.replaceState(null, "", "#/s/a");
    const app = await start(undefined, undefined, { settings: true });
    await app.receive({ t: "ev", topic: "sidebar", kind: "list", data: [summary("a")] });
    await app.click(app.container.querySelector('.topbar [aria-label="Ayarlar"]'));
    await act(async () => Bun.sleep(10));
    const dialog = document.body.querySelector(".dialog.settings");
    const row = [...(dialog?.querySelectorAll(".settings-row") ?? [])].at(-1);
    expect(row?.querySelector(".settings-label")?.textContent).toBe("Dosyalar");
    expect(row?.querySelector(".settings-about")?.textContent).toContain(".tmp içine konur");
    const inMessage = [...(row?.querySelectorAll(".seg-opt") ?? [])].at(-1);
    expect(inMessage?.textContent).toBe("Mesajın içinde");
    await app.click(inMessage ?? null);
    const change = await app.reply("identity.changeSettings", { fileMode: "message" });
    expect(change.args).toEqual({ fileMode: "message" });
    await act(async () => {
      dialog?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      await Bun.sleep(30);
    });
    await app.click(app.container.querySelector(".pill-end .pill"));
    await act(async () => Bun.sleep(30));
    const files = [...document.body.querySelectorAll('.mode-panel [role="switch"]')].find((element) =>
      element.textContent?.includes("Dosyaları klasöre kaydet"),
    );
    expect(files?.getAttribute("aria-checked")).toBe("false");
    await app.click(files ?? null);
    const set = await app.reply("attachments.setMode", null);
    expect(set.args).toEqual({ sessionId: "a", mode: "folder" });
    await app.receive({ t: "ev", topic: "s:a", kind: "state", data: state("a", { fileMode: "folder" }) });
    expect(files?.getAttribute("aria-checked")).toBe("true");
    expect(
      app
        .socket()
        .frames("req")
        .some((frame) => frame.op === "sessions.setOptions"),
    ).toBe(false);
  });

  test("compaction shows while it runs, then as a divider with a folded summary", async () => {
    history.replaceState(null, "", "#/s/a");
    const app = await start();
    const all = claudeItems("compact");
    await app.receive({ t: "ev", topic: "sidebar", kind: "list", data: [summary("a")] });
    const started = all.findIndex((item) => item.payload.includes('"status":"compacting"')) + 1;
    await app.receive({
      t: "ev",
      topic: "s:a",
      kind: "window",
      data: { items: all.slice(0, started), olderSeq: null },
    });
    await app.receive({
      t: "ev",
      topic: "s:a",
      kind: "state",
      data: state("a", { status: "busy", compacting: true }),
    });
    expect(app.container.querySelector(".log-compacting")?.textContent).toBe("Sohbet sıkıştırılıyor…");
    await app.receive({ t: "ev", topic: "s:a", kind: "events", data: { items: all.slice(started) } });
    await app.receive({ t: "ev", topic: "s:a", kind: "state", data: state("a", { status: "ready" }) });
    expect(app.container.querySelector(".log-compacting")).toBeNull();
    const notes = [...app.container.querySelectorAll(".ev-notice")].map((row) => row.textContent ?? "");
    expect(notes.some((text) => text.startsWith("Sohbet sıkıştırıldı · "))).toBe(true);
    expect(app.container.querySelector(".summary-body")).not.toBeNull();
    expect(app.container.textContent).not.toContain("local-command-stdout");
  });

  test("a space rail switches the sidebar between spaces and answers an invitation", async () => {
    const prefs = memoryPrefs();
    const app = await start(undefined, prefs, { spaces: true });
    const space = (id: string, overrides: Partial<SpaceSummary> = {}): SpaceSummary => ({
      id,
      kind: "team",
      name: id,
      role: "owner",
      status: "active",
      invitedBy: null,
      members: 2,
      ...overrides,
    });
    await app.reply("spaces.list", [
      space("sp1", { kind: "personal", name: "Ayşe", members: 1 }),
      space("acme", { name: "Acme" }),
      space("lab", { name: "Lab", role: "member", status: "invited", invitedBy: "mert" }),
    ]);
    await app.receive({
      t: "ev",
      topic: "sidebar",
      kind: "list",
      data: [
        summary("mine"),
        summary("team", { spaceId: "acme", machineName: "build" }),
        summary("left", { spaceId: "gone", machineName: "old" }),
      ],
    });
    const rail = () =>
      [...app.container.querySelectorAll<HTMLButtonElement>(".sp-rail-item")].map((item) => [
        item.getAttribute("aria-label"),
        item.getAttribute("aria-current"),
      ]);
    expect(rail()).toEqual([
      ["Ayşe (kişisel)", "true"],
      ["Acme", null],
      ["Lab: davet bekliyor", null],
      ["Yeni takım", null],
    ]);
    expect(rowTitles(app.container)).toEqual(["Oturum mine", "Oturum left"]);
    expect(app.container.querySelector(".side-name small")?.textContent).toBe("Kişisel alan");

    await app.click(app.container.querySelector('[aria-label="Acme"]'));
    expect(rowTitles(app.container)).toEqual(["Oturum team"]);
    expect(app.container.querySelector(".side-name strong")?.textContent).toBe("Acme");
    expect(prefs.space()).toBe("acme");
    expect(
      [...app.container.querySelectorAll(".side-link")].map((link) => link.textContent?.replace(/\d+$/, "")),
    ).toEqual(["Makineler", "Takım", "Claude hesapları"]);

    await app.click(app.container.querySelector('[aria-label="Ayşe (kişisel)"]'));
    await app.click(app.container.querySelector(".srow-a"));
    await app.click(app.container.querySelector('[aria-label="Acme"]'));
    expect(location.hash).toBe("");

    await app.click(app.container.querySelector('[aria-label="Lab: davet bekliyor"]'));
    expect(app.container.querySelector(".sp-invite")?.textContent).toContain(
      "mert seni Lab takımına davet etti.",
    );
    const accept = [...app.container.querySelectorAll<HTMLButtonElement>(".sp-invite button")].find(
      (item) => item.textContent === "Kabul et",
    );
    await app.click(accept ?? null);
    const answered = await app.reply("spaces.respond", space("lab", { name: "Lab", role: "member" }));
    expect(answered.args).toEqual({ spaceId: "lab", accept: true });
    await app.reply("spaces.list", [
      space("sp1", { kind: "personal", name: "Ayşe", members: 1 }),
      space("acme", { name: "Acme" }),
      space("lab", { name: "Lab", role: "member" }),
    ]);
    expect(app.container.querySelector(".sp-invite")).toBeNull();
    expect(app.container.querySelector(".side-name strong")?.textContent).toBe("Lab");
  });

  test("with the sidebar closed, a reloaded session does not flash the sidebar while the lists are on their way", async () => {
    const closed = (): LayoutPrefs => {
      const prefs = memoryPrefs();
      prefs.setSidebar(false);
      return prefs;
    };
    const shown = (app: App): boolean => app.container.querySelector(".sidebar") !== null;
    const list = (app: App, data: readonly SessionSummary[]): Promise<void> =>
      app.receive({ t: "ev", topic: "sidebar", kind: "list", data });
    try {
      location.hash = "#/s/s1";
      const open = await start(undefined, closed());
      expect(shown(open)).toBe(false);
      await list(open, [summary("s1")]);
      expect([shown(open), open.container.querySelector(".topbar-title") === null]).toEqual([false, false]);
      act(() => root?.unmount());

      location.hash = "#/s/s1";
      const lost = await start(undefined, closed());
      await list(lost, []);
      expect(shown(lost)).toBe(true);
      act(() => root?.unmount());

      jest.useFakeTimers();
      location.hash = "#/s/s1";
      const late = await start(undefined, closed());
      expect(shown(late)).toBe(false);
      act(() => {
        jest.advanceTimersByTime(2000);
      });
      expect(shown(late)).toBe(true);
    } finally {
      jest.useRealTimers();
      location.hash = "";
    }
  });

  test("the rail and the session list wait for their data, and a switch shows the next space's machines at once", async () => {
    const app = await start(undefined, memoryPrefs(), { spaces: true });
    const space = (id: string, kind: "personal" | "team", name: string): SpaceSummary => ({
      id,
      kind,
      name,
      role: "owner",
      status: "active",
      invitedBy: null,
      members: 1,
    });
    const shell = app.container.querySelector(".side-shell");
    expect(shell?.querySelector(".sp-rail") === null).toBe(false);
    expect(shell?.querySelectorAll(".sp-rail-item").length).toBe(0);
    expect(app.container.querySelector(".sidebar")?.hasAttribute("data-pending")).toBe(true);
    await app.reply("spaces.list", [space("sp1", "personal", "Ayşe"), space("acme", "team", "Acme")]);
    expect(app.container.querySelector(".side-shell") === shell).toBe(true);
    expect(app.container.querySelector(".sidebar")?.hasAttribute("data-pending")).toBe(false);
    expect(app.container.querySelector(".side-empty") === null).toBe(true);
    await app.receive({ t: "ev", topic: "sidebar", kind: "list", data: [] });
    expect(app.container.querySelector(".side-empty")?.textContent).toBe("Henüz oturum yok.");
    const detail = (id: string, kind: "personal" | "team", name: string) => ({
      space: space(id, kind, name),
      canManage: true,
      publicKey: null,
      members: [],
      machines: [],
      pools: [],
    });
    const known = { sp1: detail("sp1", "personal", "Ayşe"), acme: detail("acme", "team", "Acme") };
    const answered = new Set<unknown>();
    const answerDetails = async () => {
      for (const frame of app.socket().frames("req")) {
        if (frame.op !== "spaces.detail" || answered.has(frame.id)) {
          continue;
        }
        answered.add(frame.id);
        const spaceId = (frame.args as { spaceId: "sp1" | "acme" }).spaceId;
        await app.receive({ t: "res", id: frame.id, ok: true, data: known[spaceId] });
      }
    };
    await answerDetails();
    expect(answered.size).toBe(2);
    await act(async () => {
      history.replaceState(null, "", "#/machines");
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    });
    expect(app.container.querySelector(".sp-page .sp-sub")?.textContent).toBe("Ayşe");
    expect(app.container.querySelector(".sp-loading") === null).toBe(true);
    await app.click(app.container.querySelector('[aria-label="Acme"]'));
    expect(app.container.querySelector(".sp-page .sp-sub")?.textContent).toBe("Acme");
    expect(app.container.querySelector(".sp-loading") === null).toBe(true);
    await answerDetails();
    expect(app.container.querySelector(".sp-page .sp-sub")?.textContent).toBe("Acme");
  });

  test("leaving an open session for another space stays there even when view transitions run later", async () => {
    Object.defineProperty(document, "startViewTransition", {
      configurable: true,
      value: (update: () => void) => {
        setTimeout(update, 5);
        const done = Promise.resolve();
        return { finished: done, ready: done, updateCallbackDone: done, skipTransition: () => undefined };
      },
    });
    try {
      location.hash = "#/s/team";
      const app = await start(undefined, memoryPrefs(), { spaces: true });
      const space = (id: string, kind: "personal" | "team", name: string): SpaceSummary => ({
        id,
        kind,
        name,
        role: "owner",
        status: "active",
        invitedBy: null,
        members: 1,
      });
      await app.reply("spaces.list", [space("sp1", "personal", "Ayşe"), space("acme", "team", "Acme")]);
      await app.receive({
        t: "ev",
        topic: "sidebar",
        kind: "list",
        data: [summary("mine"), summary("team", { spaceId: "acme", machineName: "build" })],
      });
      const current = () =>
        app.container.querySelector('.sp-rail-item[aria-current="true"]')?.getAttribute("aria-label");
      expect(current()).toBe("Acme");
      await app.click(app.container.querySelector('[aria-label="Ayşe (kişisel)"]'));
      await act(async () => Bun.sleep(30));
      expect(current()).toBe("Ayşe (kişisel)");
      expect(rowTitles(app.container)).toEqual(["Oturum mine"]);
      expect(location.hash).toBe("");
    } finally {
      Reflect.deleteProperty(document, "startViewTransition");
    }
  });
});

const barsOf = (app: App) =>
  [...app.container.querySelectorAll<HTMLElement>("[data-pane]")].map((pane) => {
    const tabs = [...pane.querySelectorAll<HTMLElement>(".dtab")].map((tab) => {
      const name = tab.querySelector(".dtab-t")?.textContent?.replace("Oturum ", "");
      return `${tab.dataset.current === undefined ? "" : ">"}${name}${tab.dataset.look === undefined ? "" : "~"}`;
    });
    const shown = pane.querySelector(".topbar-title")?.textContent?.replace("Oturum ", "");
    return `${pane.dataset.active === undefined ? "" : "*"}${shown}: ${tabs.join(" ")}`.trim();
  });

const tabOf = (app: App, name: string) =>
  [...app.container.querySelectorAll(".dtab")].find(
    (tab) => tab.querySelector(".dtab-t")?.textContent === `Oturum ${name}`,
  );

const paneBox = (app: App, at: number): HTMLTextAreaElement => {
  const box = app.container.querySelectorAll("[data-pane]")[at]?.querySelector(".composer textarea");
  if (!(box instanceof HTMLTextAreaElement)) {
    throw new Error(`no message box in pane ${at}`);
  }
  return box;
};

const writeIn = (box: HTMLTextAreaElement, text: string): Promise<void> =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(box, text);
    box.dispatchEvent(new Event("input", { bubbles: true }));
  });

const pressKey = (key: string, from: Element = document.activeElement ?? document.body): Promise<void> =>
  act(async () => {
    from.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  });

const menuPick = async (app: App, target: Element | null | undefined, label: string): Promise<void> => {
  await act(async () => {
    target?.dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 5, clientY: 5 }),
    );
  });
  const entry = [...document.body.querySelectorAll('[role="menuitem"]')].find(
    ({ textContent }) => textContent === label,
  );
  await app.click(entry ?? null);
};

async function openThree(prefs = memoryPrefs(), more: Kept = {}): Promise<App> {
  const app = await start(undefined, prefs, { drafts: memoryDrafts(), asks: true, ...more });
  const data = ["a", "b", "c"].map((id) => summary(id));
  await app.receive({ t: "ev", topic: "sidebar", kind: "list", data });
  return app;
}

async function besideEachOther(prefs?: LayoutPrefs): Promise<App> {
  const app = await openThree(prefs);
  await app.click(linkOf(app, "Oturum a"));
  await writeIn(paneBox(app, 0), "yarım");
  await menuPick(app, linkOf(app, "Oturum b"), "Yanda aç");
  await arrive(app, "a");
  await arrive(app, "b");
  return app;
}

const goBackHash = (hash: string): Promise<void> =>
  act(async () => {
    history.replaceState(null, "", hash);
    window.dispatchEvent(new HashChangeEvent("hashchange"));
  });

describe("tabs", () => {
  const width = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientWidth");
  const widen = (px: number) =>
    Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => px });

  beforeEach(() => {
    widen(1600);
  });

  afterEach(() => {
    Reflect.deleteProperty(HTMLElement.prototype, "clientWidth");
    if (width !== undefined) {
      Object.defineProperty(HTMLElement.prototype, "clientWidth", width);
    }
  });

  test("one chat has no bar; a chat that was written in keeps its tab, one that was only looked at gives way", async () => {
    const app = await openThree();
    await app.click(linkOf(app, "Oturum a"));
    await app.click(linkOf(app, "Oturum b"));
    expect(barsOf(app)).toEqual(["*b:"]);
    expect(document.activeElement === paneBox(app, 0)).toBe(true);
    await writeIn(paneBox(app, 0), "merhaba");
    await app.click(linkOf(app, "Oturum c"));
    expect(barsOf(app)).toEqual(["*c: b >c~"]);
    await app.click(linkOf(app, "Oturum a"));
    expect(barsOf(app)).toEqual(["*a: b >a~"]);
    await app.click(linkOf(app, "Oturum a"));
    await app.click(linkOf(app, "Oturum c"));
    expect(barsOf(app)).toEqual(["*c: b a >c~"]);
    await app.click(tabOf(app, "b")?.querySelector(".dtab-a") ?? null);
    expect([barsOf(app), paneBox(app, 0).value, location.hash]).toEqual([
      ["*b: >b a c~"],
      "merhaba",
      "#/s/b",
    ]);
    await pressKey("Escape");
    expect(barsOf(app)).toEqual(["*a: >a c~"]);
    await app.click(tabOf(app, "c")?.querySelector(".dtab-x") ?? null);
    expect(barsOf(app)).toEqual(["*a:"]);
    await pressKey("Escape");
    expect([barsOf(app), location.hash]).toEqual([[], ""]);
  });

  test("a page is a tab beside the chats, and a session in it is one step back", async () => {
    const app = await openThree();
    await app.click(linkOf(app, "Oturum a"));
    await writeIn(paneBox(app, 0), "yarım");
    await app.click(app.container.querySelector(".side-link"));
    expect(barsOf(app)).toEqual(["*Hesaplar: a >Claude hesapları~"]);
    await app.click(tabOf(app, "a")?.querySelector(".dtab-a") ?? null);
    expect([barsOf(app), paneBox(app, 0).value]).toEqual([["*a: >a Claude hesapları~"], "yarım"]);
  });

  test("two chats beside each other are both live, both read, and each has its own message box", async () => {
    const app = await besideEachOther();
    expect(barsOf(app)).toEqual(["a: >a", "*b: >b"]);
    expect(document.activeElement === paneBox(app, 1)).toBe(true);
    await writeIn(paneBox(app, 1), "sağdaki");
    expect([paneBox(app, 0).value, paneBox(app, 1).value]).toEqual(["yarım", "sağdaki"]);
    for (const id of ["a", "b"]) {
      await app.receive({
        t: "ev",
        topic: `s:${id}`,
        kind: "events",
        data: { items: [userItem(1, `selam ${id}`)] },
      });
      const over = { contentSeq: 1, readSeq: 0 };
      await app.receive({
        t: "ev",
        topic: "sidebar",
        kind: "upsert",
        data: summary(id, { state: state(id, over) }),
      });
    }
    await act(async () => Bun.sleep(5));
    expect(askedFor(app, "sessions.read")).toEqual([
      { sessionId: "a", seq: 1 },
      { sessionId: "b", seq: 1 },
    ]);
    await act(async () => paneBox(app, 0).focus());
    expect([barsOf(app), location.hash]).toEqual([["*a: >a", "b: >b"], "#/s/a"]);
    await app.click(linkOf(app, "Oturum c"));
    expect(barsOf(app)).toEqual(["*c: a >c~", "b: >b"]);
    await app.click(linkOf(app, "Oturum b"));
    expect(barsOf(app)).toEqual(["c: a >c~", "*b: >b"]);
  });

  test("what comes in one chat leaves the focus in the other, and letters are never lost", async () => {
    const app = await besideEachOther();
    const question = {
      question: "Hangi renk?",
      header: "Renk",
      multiSelect: false,
      options: [{ label: "Mavi", description: "" }],
    };
    const request = {
      subtype: "can_use_tool",
      tool_name: "AskUserQuestion",
      input: { questions: [question] },
    };
    const asked: SessionItem = {
      ...userItem(1, ""),
      runId: "r1",
      stream: "out",
      kind: "control_request",
      payload: JSON.stringify({ type: "control_request", request_id: "r1", request }),
    };
    const pending = [{ requestId: "r1", subtype: "can_use_tool", toolName: "AskUserQuestion", input: null }];
    const waits = state("a", { status: "waiting_answer", pending });
    await app.receive({ t: "ev", topic: "s:a", kind: "events", data: { items: [asked] } });
    await app.receive({ t: "ev", topic: "s:a", kind: "state", data: waits });
    await app.click(app.container.querySelector(".ask-opt"));
    const send = app.container.querySelector<HTMLElement>(".perm-actions .btn-primary");
    await act(async () => send?.focus());
    await app.click(send);
    await act(async () => paneBox(app, 1).focus());
    await app.reply("sessions.answer", null);
    await app.receive({ t: "ev", topic: "s:a", kind: "state", data: state("a", { status: "busy" }) });
    expect(document.activeElement === paneBox(app, 1)).toBe(true);
    await act(async () => app.container.querySelector<HTMLElement>(".srow-a")?.focus());
    await pressKey("ş");
    expect(document.activeElement === paneBox(app, 1)).toBe(true);
    await act(async () => app.container.querySelector<HTMLElement>(".srow-a")?.focus());
    await pressKey(" ");
    expect(document.activeElement?.className).toBe("srow-a");
  });

  test("work that ends late does not take over the side the person went to", async () => {
    const app = await besideEachOther();
    await act(async () => paneBox(app, 0).focus());
    await writeIn(paneBox(app, 0), "/clear");
    await act(async () => {
      paneBox(app, 0).dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true, cancelable: true }),
      );
    });
    await act(async () => paneBox(app, 1).focus());
    await app.reply("sessions.create", summary("n"));
    expect([barsOf(app), document.activeElement === paneBox(app, 1)]).toEqual([["n: >n", "*b: >b"], true]);
    await app.click(app.container.querySelector(".sgroup-new"));
    await writeIn(paneBox(app, 1), "yazıyorum");
    await app.reply("sessions.create", summary("m"));
    expect([barsOf(app), paneBox(app, 1).value]).toEqual([["n: >n", "*b: >b m"], "yazıyorum"]);
    await app.click(app.container.querySelector(".sgroup-new"));
    await app.reply("sessions.create", summary("o"));
    expect(barsOf(app)).toEqual(["n: >n", "*o: b >o m"]);
  });

  test("there is no split where two chats do not fit", async () => {
    widen(500);
    const app = await openThree();
    await app.click(linkOf(app, "Oturum a"));
    await writeIn(paneBox(app, 0), "yarım");
    await menuPick(app, linkOf(app, "Oturum b"), "Yanda aç");
    expect([barsOf(app), toasts()]).toEqual([["*a:"], ["Bölmek için burada yer yok."]]);
  });

  test("the desk is there again after a reload, without the sessions that are gone", async () => {
    const prefs = memoryPrefs();
    const before = await besideEachOther(prefs);
    await before.click(linkOf(before, "Oturum c"));
    expect(barsOf(before)).toEqual(["a: >a", "*c: b >c~"]);
    act(() => root?.unmount());
    document.body.innerHTML = "";
    const app = await start(undefined, prefs, { drafts: memoryDrafts() });
    expect(barsOf(app)).toHaveLength(2);
    await app.receive({ t: "ev", topic: "sidebar", kind: "list", data: [summary("a"), summary("c")] });
    expect(barsOf(app)).toEqual(["a: >a", "*c: b >c~"]);
    await app.fail("sessions.get", "not_found");
    expect(barsOf(app)).toEqual(["a: >a", "*c: >c~"]);
  });

  test("a phone keeps one chat and no bar", async () => {
    widthOf(PHONE);
    try {
      const app = await openThree();
      await app.click(linkOf(app, "Oturum a"));
      await writeIn(paneBox(app, 0), "yarım");
      await app.click(app.container.querySelector(".topbar button"));
      await app.click(linkOf(app, "Oturum b"));
      expect(barsOf(app)).toEqual(["*b:"]);
      await pressKey("Escape");
      expect(barsOf(app)).toEqual([]);
    } finally {
      widthOf();
    }
  });

  test("each space has its own desk", async () => {
    const app = await start(undefined, memoryPrefs(), { spaces: true, drafts: memoryDrafts() });
    const space = { role: "owner", status: "active", invitedBy: null } as const;
    await app.reply("spaces.list", [
      { id: "sp1", kind: "personal", name: "Ayşe", members: 1, ...space },
      { id: "acme", kind: "team", name: "Acme", members: 2, ...space },
    ]);
    const data = [summary("a"), summary("b"), summary("t", { spaceId: "acme" })];
    await app.receive({ t: "ev", topic: "sidebar", kind: "list", data });
    await app.click(linkOf(app, "Oturum a"));
    await writeIn(paneBox(app, 0), "yarım");
    await app.click(linkOf(app, "Oturum b"));
    await app.click(app.container.querySelector('[aria-label="Acme"]'));
    expect(barsOf(app)).toEqual([]);
    await app.click(linkOf(app, "Oturum t"));
    await app.click(app.container.querySelector('[aria-label="Ayşe (kişisel)"]'));
    expect(barsOf(app)).toEqual(["*b: a >b~"]);
    await goBackHash("#/s/t");
    expect(barsOf(app)).toEqual(["*t:"]);
    expect(rowTitles(app.container)).toEqual(["Oturum t"]);
  });
});
