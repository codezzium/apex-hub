import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import type { ItemLike } from "@apex-hub/core-transcript";
import { createI18n, LOCALES, toast } from "@apex-hub/web-kit";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { type ChatSession, type ChatTask, ChatView, type OlderState } from "./chat-view";
import { CHAT_STRINGS } from "./strings";

let root: Root | null = null;
let seq = 0;

beforeEach(() => {
  seq = 0;
});

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
});

const i18n = (() => {
  const value = createI18n("tr");
  for (const l of LOCALES) {
    value.add("chat", l, CHAT_STRINGS[l]);
  }
  return value;
})();

const item = (kind: string, payload: object, extra: Partial<ItemLike> = {}): ItemLike => {
  seq += 1;
  return {
    seq,
    ts: Date.now(),
    kind,
    subtype: null,
    lane: "main",
    visible: true,
    payload: JSON.stringify({ type: kind, ...payload }),
    ...extra,
  };
};

const under = (parent: string | null) => ({
  payload: { parent_tool_use_id: parent },
  extra: parent === null ? {} : ({ lane: "sub" } as const),
});
const say = (content: object[], parent: string | null = null): ItemLike =>
  item("assistant", { ...under(parent).payload, message: { content } }, under(parent).extra);
const call = (id: string, name: string, input: object = {}, parent: string | null = null): ItemLike =>
  say([{ type: "tool_use", id, name, input }], parent);
const words = (text: string, parent: string | null = null): ItemLike => say([{ type: "text", text }], parent);
const answer = (id: string, content: string, parent: string | null = null, bad = false): ItemLike =>
  item(
    "user",
    {
      ...under(parent).payload,
      message: { content: [{ type: "tool_result", tool_use_id: id, content, is_error: bad }] },
    },
    under(parent).extra,
  );
const task = (subtype: string, payload: object): ItemLike =>
  item("system", { subtype, ...payload }, { subtype, visible: false });
const started = (taskId: string, toolUseId: string, extra: object = {}): ItemLike =>
  task("task_started", {
    task_id: taskId,
    tool_use_id: toolUseId,
    task_type: "local_agent",
    is_backgrounded: true,
    ...extra,
  });

const chatTask = (taskId: string, overrides: Partial<ChatTask> = {}): ChatTask => ({
  taskId,
  type: "local_agent",
  description: `İş ${taskId}`,
  owned: false,
  waiting: false,
  startedAt: null,
  ...overrides,
});

const session = (overrides: Partial<ChatSession> = {}): ChatSession => ({
  id: "s1",
  title: "Deneme oturumu",
  machine: "dev-box",
  cwd: "~/proje",
  status: "busy",
  model: null,
  effort: null,
  appliedModel: null,
  appliedEffort: null,
  models: [],
  ultracode: false,
  ultracodeAvailable: null,
  permissionMode: "default",
  fileMode: null,
  archived: false,
  account: null,
  pending: new Set(),
  thinking: null,
  tasks: [],
  compacting: false,
  context: null,
  limits: null,
  ...overrides,
});

const quiet = () => undefined;

interface Shown {
  readonly items: readonly ItemLike[];
  readonly tasks?: readonly ChatTask[];
  readonly older?: OlderState;
  readonly onLoadOlder?: () => void;
  readonly id?: string;
  readonly status?: ChatSession["status"];
  readonly onFollow?: (atBottom: boolean) => void;
  readonly more?: Partial<Parameters<typeof ChatView>[0]>;
}

const view = ({
  items,
  tasks = [],
  older = "none",
  onLoadOlder = quiet,
  id,
  status,
  onFollow,
  more,
}: Shown) => (
  <ChatView
    i18n={i18n}
    session={session({
      tasks,
      ...(id === undefined ? {} : { id }),
      ...(status === undefined ? {} : { status }),
    })}
    items={items}
    loaded
    older={older}
    onLoadOlder={onLoadOlder}
    {...(onFollow === undefined ? {} : { onFollow })}
    onSend={quiet}
    onInterrupt={quiet}
    onStop={quiet}
    onAnswer={quiet}
    onToggleSidebar={quiet}
    onOptions={quiet}
    onRename={quiet}
    onArchive={quiet}
    onDelete={quiet}
    onAccount={quiet}
    {...more}
  />
);

const render = (shown: Shown): HTMLElement => {
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  act(() => root?.render(view(shown)));
  return container;
};
const update = (shown: Shown): void => act(() => root?.render(view(shown)));

const click = (element: Element | null | undefined): void => {
  if (!(element instanceof HTMLElement)) {
    throw new Error("nothing to click");
  }
  act(() => element.click());
};

const fold = (element: Element | null | undefined, open: boolean): void => {
  if (!(element instanceof HTMLDetailsElement)) {
    throw new Error("nothing to fold");
  }
  act(() => {
    element.open = open;
    element.dispatchEvent(new Event("toggle"));
  });
};

const roomy = (container: HTMLElement, rows: number): HTMLElement => {
  const log = container.querySelector<HTMLElement>(".log");
  if (log === null) {
    throw new Error("no log");
  }
  Object.defineProperty(log, "clientHeight", { configurable: true, value: 400 });
  Object.defineProperty(log, "scrollHeight", { configurable: true, value: rows * 96 });
  log.scrollTop = rows * 96 - 400;
  act(() => log.dispatchEvent(new Event("scroll")));
  return log;
};

const openTray = (container: HTMLElement): HTMLButtonElement[] => {
  click(container.querySelector(".tray-head"));
  return [...container.querySelectorAll<HTMLButtonElement>("button.tray-name")];
};

const steps = (container: HTMLElement): string[] =>
  [...container.querySelectorAll(".agent-list > li")].map((line) => line.textContent ?? "");

describe("a command that takes long", () => {
  const command = { command: "sleep 14; echo over", description: "Wait, then print" };
  const slow = (extra: object = {}) =>
    started("b1", "t1", { task_type: "local_bash", is_backgrounded: false, ...extra });

  test("stays the small row when it is no background work, with its time beside the sign", () => {
    const first = call("t1", "Bash", command);
    const container = render({ items: [first] });
    const row = container.querySelector(".chat-list > li");
    expect(row?.querySelector(".tool-spin")).not.toBeNull();
    expect(row?.querySelector(".tool-time")).toBeNull();
    const running = [first, slow()];
    update({ items: running });
    expect(container.querySelector(".ev-task, .ev-agent")).toBeNull();
    expect(container.querySelector(".chat-list > li") === row).toBe(true);
    expect(row?.querySelector(".tool-spin + .tool-time")?.textContent).toMatch(/^[34] sn$/);
    const ended = task("task_notification", {
      task_id: "b1",
      tool_use_id: "t1",
      status: "completed",
      duration_ms: 14_008,
    });
    update({ items: [...running, ended, answer("t1", "over")] });
    expect(container.querySelector(".chat-list > li") === row).toBe(true);
    expect(row?.querySelector(".tool-time:not([data-running])")?.textContent).toMatch(/^\d+(,\d)? sn$/);
    expect(row?.querySelector(".tool-asked")?.textContent).toBe("sleep 14; echo over");
    expect(row?.querySelector(".tool-result")?.textContent).toBe("over");
  });

  test("is a card from its first moment when it was sent to the background", () => {
    const first = call("t1", "Bash", { ...command, run_in_background: true });
    const container = render({ items: [first] });
    const card = container.querySelector(".ev-task");
    expect(card).not.toBeNull();
    const items = [first, slow({ is_backgrounded: true }), answer("t1", "Command running in background")];
    update({ items });
    expect(container.querySelector(".ev-task") === card).toBe(true);
    expect(card?.getAttribute("data-task")).toBe("running");
  });

  test("says nothing about its state while it only waits for a permission, and stays a card when it is refused", () => {
    const items = [
      call("t1", "Bash", { ...command, run_in_background: true }),
      answer("t1", "refused", null, true),
    ];
    const container = render({ items: items.slice(0, 1) });
    const card = container.querySelector(".ev-task");
    expect(card?.querySelector(".agent-state")?.textContent).toBe("");
    update({ items });
    expect(container.querySelector(".ev-task") === card).toBe(true);
    expect(card?.getAttribute("data-task")).toBe("failed");
    expect(card?.querySelector(".tool-result")?.textContent).toBe("refused");
  });

  test("becomes a card when it was moved to the background while it ran", () => {
    const moved = item("user", {
      message: { content: [{ type: "tool_result", tool_use_id: "t1", content: "Moved" }] },
      tool_use_result: { backgroundTaskId: "b1" },
    });
    const container = render({ items: [call("t1", "Bash", command), slow(), moved] });
    expect(container.querySelector(".ev-task")).not.toBeNull();
  });
});

describe("the steps of an agent", () => {
  const agent = () => call("a1", "Agent", { description: "Dosyaları say" });

  test("show the agent's words and thoughts between its tools", () => {
    const items = [
      agent(),
      started("t-a1", "a1"),
      say([{ type: "thinking", thinking: "Nereden başlasam" }], "a1"),
      words("Önce **listeye** bakıyorum", "a1"),
      call("s1", "Bash", { command: "ls" }, "a1"),
    ];
    const container = render({ items });
    expect(steps(container)).toEqual(["Düşündü", "Önce listeye bakıyorum\n", "Bashls"]);
    expect(container.querySelector(".agent-said strong")?.textContent).toBe("listeye");
    click(container.querySelector(".agent-list > li button"));
    expect(container.querySelector(".agent-list .thinking-body")?.textContent).toBe("Nereden başlasam");
  });

  test("do not say the report a second time", () => {
    const items = [
      agent(),
      started("t-a1", "a1"),
      call("s1", "Bash", { command: "ls" }, "a1"),
      words("Üç dosya var.", "a1"),
      task("task_notification", {
        task_id: "t-a1",
        tool_use_id: "a1",
        status: "completed",
        summary: "Üç dosya var.",
      }),
    ];
    const container = render({ items });
    expect(steps(container)).toEqual(["Bashls"]);
    expect(container.querySelector(".agent-report")?.textContent).toContain("Üç dosya var.");
  });

  test("do not repeat the report that stands below them", () => {
    const report = "İki dosya var.";
    const items = [
      agent(),
      started("t-a1", "a1"),
      call("s1", "Bash", { command: "ls" }, "a1"),
      answer("s1", "a b", "a1"),
      item(
        "assistant",
        { message: { content: [{ type: "text", text: report }] }, parent_tool_use_id: "a1" },
        { lane: "sub" },
      ),
      call("s2", "SubagentHandback", { text: report }, "a1"),
      answer("s2", "ok", "a1"),
      task("task_notification", {
        task_id: "t-a1",
        tool_use_id: "a1",
        status: "completed",
        handback: "send",
        handback_report: { text: report },
      }),
    ];
    const container = render({ items });
    expect(steps(container)).toEqual(["Bashls"]);
    expect(container.querySelector(".agent-report")?.textContent).toContain(report);
  });

  test("open what the tool answered, first the input while it still works", () => {
    const running = [agent(), started("t-a1", "a1"), call("s1", "Bash", { command: "ls" }, "a1")];
    const container = render({ items: running });
    const line = container.querySelector(".agent-step");
    const head = () => line?.querySelector("button");
    expect(head()?.getAttribute("aria-expanded")).toBe("false");
    expect(line?.querySelector("pre")).toBeNull();
    click(head());
    expect(head()?.getAttribute("aria-expanded")).toBe("true");
    expect(line?.querySelector("pre")?.textContent).toBe("ls");
    update({ items: [...running, answer("s1", "a.ts\nb.ts", "a1")] });
    expect(container.querySelector(".agent-step") === line).toBe(true);
    expect(line?.hasAttribute("data-done")).toBe(true);
    expect(line?.querySelector(".tool-result")?.textContent).toBe("a.ts\nb.ts");
    click(head());
    expect(line?.querySelector("pre")).toBeNull();
  });

  test("open the changed lines of an edit, and the text of one that failed", () => {
    const edit = { file_path: "/p/a.ts", old_string: "old", new_string: "new" };
    const container = render({
      items: [
        agent(),
        call("s1", "Edit", edit, "a1"),
        answer("s1", "The file was updated", "a1"),
        call("s2", "Edit", edit, "a1"),
        answer("s2", "String not found", "a1", true),
      ],
    });
    const [good, bad] = [...container.querySelectorAll(".agent-step")];
    click(good?.querySelector("button"));
    click(bad?.querySelector("button"));
    expect(good?.querySelector(".changes del")?.textContent).toBe("old");
    expect(good?.querySelector(".changes ins")?.textContent).toBe("new");
    expect(bad?.querySelector(".changes")).toBeNull();
    expect(bad?.querySelector(".tool-result")?.textContent).toBe("String not found");
  });

  test("offer the earlier ones and hide them again, the shown lines stay the same elements", () => {
    const reads = (from: number, to: number) =>
      Array.from({ length: to - from }, (_, index) => [
        call(`s${from + index}`, "Read", { file_path: `f${from + index}.ts` }, "a1"),
        answer(`s${from + index}`, "ok", "a1"),
      ]).flat();
    const items = [agent(), started("t-a1", "a1"), ...reads(0, 52)];
    const container = render({ items });
    fold(container.querySelector("details.agent"), true);
    const button = () => container.querySelector<HTMLButtonElement>(".agent-earlier");
    expect(button()?.textContent).toBe("Önceki 12 adımı göster");
    const last = container.querySelector(".agent-list > li:last-child");
    click(button());
    expect(steps(container)).toHaveLength(52);
    expect(steps(container)[0]).toBe("Readf0.ts");
    expect(container.querySelector(".agent-list > li:last-child") === last).toBe(true);
    expect(button()?.textContent).toBe("Önceki adımları gizle");
    const more = [...items, ...reads(52, 55)];
    update({ items: more });
    expect(steps(container)).toHaveLength(55);
    click(button());
    expect(steps(container)).toHaveLength(40);
    expect(button()?.textContent).toBe("Önceki 15 adımı göster");
  });

  test("do not slide away at the top of an open card while the agent goes on", () => {
    const reads = (count: number) =>
      Array.from({ length: count }, (_, index) =>
        call(`s${index}`, "Read", { file_path: `f${index}` }, "a1"),
      );
    const head = [agent(), started("t-a1", "a1")];
    const all = reads(44);
    const container = render({ items: [...head, ...all.slice(0, 40)] });
    fold(container.querySelector("details.agent"), true);
    const first = container.querySelector(".agent-list > li");
    update({ items: [...head, ...all] });
    expect(container.querySelector(".agent-list > li") === first).toBe(true);
    expect(steps(container)).toHaveLength(44);
    expect(container.querySelector(".agent-earlier")).toBeNull();
    fold(container.querySelector("details.agent"), false);
    expect(steps(container)).toHaveLength(40);
  });
});

const talk = (count: number) => Array.from({ length: count }, (_, index) => words(`satır ${index}`));
const card = (container: HTMLElement) => container.querySelector<HTMLElement>(".ev-agent, .ev-task");

describe("a jump from the background tray", () => {
  test("brings a card far above into view, opens it, marks it and stops following", () => {
    const items = [
      ...talk(20),
      call("a1", "Agent", { description: "Dosyaları say" }),
      started("t-a1", "a1"),
      ...talk(200),
    ];
    const tasks = [chatTask("t-a1")];
    const follows: boolean[] = [];
    const onFollow = (atBottom: boolean): void => {
      follows.push(atBottom);
    };
    const container = render({ items, tasks, onFollow });
    const log = roomy(container, 221);
    expect(card(container)).toBeNull();
    expect(follows.at(-1)).toBe(true);
    const [name] = openTray(container);
    expect(name?.textContent).toBe("İş t-a1");
    click(name);
    const found = card(container);
    expect(found?.querySelector("details")?.open).toBe(true);
    expect(found?.hasAttribute("data-found")).toBe(true);
    expect(document.activeElement === (found?.querySelector("summary") ?? null)).toBe(true);
    log.scrollTop = 20 * 96;
    act(() => log.dispatchEvent(new Event("scroll")));
    expect(follows.at(-1)).toBe(false);
  });

  test("a chat that fits the screen still counts as seen after a jump", () => {
    const items = [call("a1", "Agent", { description: "Dosyaları say" }), started("t-a1", "a1")];
    const follows: boolean[] = [];
    const container = render({
      items,
      tasks: [chatTask("t-a1")],
      onFollow: (atBottom: boolean) => void follows.push(atBottom),
    });
    click(openTray(container)[0]);
    expect(card(container)?.querySelector("details")?.open).toBe(true);
    update({ items: [...items, ...talk(1)] });
    expect(follows.at(-1)).toBe(true);
  });

  test("opens a card that is already in view", () => {
    const items = [
      call("b1", "Bash", { command: "sleep 20", run_in_background: true }),
      started("t-b1", "b1", { task_type: "local_bash" }),
      answer("b1", "Command running in background"),
    ];
    const container = render({ items, tasks: [chatTask("t-b1", { type: "local_bash" })] });
    const found = card(container);
    expect(found?.querySelector("details")?.open).toBe(false);
    click(openTray(container)[0]);
    expect(card(container) === found).toBe(true);
    expect(found?.querySelector("details")?.open).toBe(true);
  });

  test("goes to the agent above for work that a sub-agent started, also when that agent has ended", () => {
    const items = [
      call("a1", "Agent", { description: "Dosyaları say" }),
      started("t-a1", "a1"),
      call("s1", "Bash", { command: "sleep 18" }, "a1"),
      started("t-s1", "s1", { task_type: "local_bash", owned_by_subagent: true, parent_task_id: "t-a1" }),
    ];
    const tasks = [chatTask("t-s1", { type: "local_bash", owned: true, parentTaskId: "t-a1" })];
    const container = render({ items, tasks });
    click(openTray(container)[0]);
    expect(card(container)?.querySelector("details")?.open).toBe(true);
  });

  test("loads older pages until the card is there", () => {
    const pages = [[call("a1", "Agent"), started("t-a1", "a1"), ...talk(3)], talk(5), talk(5)];
    const tasks = [chatTask("t-a1")];
    let from = 2;
    let asked = 0;
    const shown = (): Shown => ({
      items: pages.slice(from).flat(),
      tasks,
      older: from === 0 ? "none" : "more",
      onLoadOlder: () => {
        asked += 1;
      },
    });
    const container = render(shown());
    asked = 0;
    click(openTray(container)[0]);
    for (const next of [1, 0]) {
      expect(asked).toBeGreaterThan(0);
      expect(container.querySelector(".tray-name")?.getAttribute("aria-busy")).toBe("true");
      update({ ...shown(), older: "loading" });
      from = next;
      asked = 0;
      update(shown());
    }
    expect(card(container)?.querySelector("details")?.open).toBe(true);
    expect(container.querySelector(".tray-name")?.hasAttribute("aria-busy")).toBe(false);
  });

  test("says in words that there is no card: no more pages, a page that does not come, forty pages", () => {
    const said = spyOn(toast, "info").mockImplementation(() => "toast");
    try {
      const tasks = [chatTask("t-gone")];
      const items = talk(3);
      const container = render({ items, tasks });
      click(openTray(container)[0]);
      expect(said.mock.calls).toEqual([["“İş t-gone” işinin kartı bu sohbette bulunamadı."]]);

      update({ items, tasks, older: "more" });
      click(container.querySelector(".tray-name"));
      update({ items, tasks, older: "loading" });
      expect(said).toHaveBeenCalledTimes(1);
      update({ items, tasks, older: "more" });
      expect(said).toHaveBeenCalledTimes(2);

      seq = 1000;
      let loaded = talk(1);
      const page = () => {
        seq = (loaded[0]?.seq ?? 0) - 2;
        loaded = [...talk(1), ...loaded];
      };
      update({ items: loaded, tasks, older: "more" });
      click(container.querySelector(".tray-name"));
      let turns = 0;
      while (said.mock.calls.length < 3 && turns < 100) {
        turns += 1;
        page();
        update({ items: loaded, tasks, older: "more" });
      }
      expect(turns).toBe(40);
      expect(container.querySelector(".tray-name")?.hasAttribute("aria-busy")).toBe(false);
    } finally {
      said.mockRestore();
    }
  });

  test("is forgotten when another session is shown", () => {
    const said = spyOn(toast, "info").mockImplementation(() => "toast");
    try {
      const tasks = [chatTask("t-gone")];
      const items = talk(3);
      const container = render({ items, tasks, older: "more" });
      click(openTray(container)[0]);
      update({ items, tasks, older: "none", id: "s2" });
      expect(said).not.toHaveBeenCalled();
    } finally {
      said.mockRestore();
    }
  });
});

describe("a found message", () => {
  const found = (container: HTMLElement): string | null | undefined =>
    container.querySelector("[data-found]")?.textContent;

  test("is brought into sight and marked, in the part of the conversation it belongs to", () => {
    const near = talk(4);
    seq = 5000;
    const items = talk(3);
    const follows: boolean[] = [];
    const base = { items, onFollow: (end: boolean) => follows.push(end) };
    const container = render(base);
    expect(follows.at(-1)).toBe(true);
    let left = 0;
    const past = { place: 1, newer: "more" as const, onLoadNewer: quiet, onLeavePast: () => (left += 1) };
    const target = { seq: near[1]?.seq ?? 0 };
    update({
      ...base,
      items: near,
      status: "busy",
      more: { ...past, target, outgoing: [{ opId: "o", text: "yeni", accepted: false }] },
    });
    expect(found(container)).toContain("satır 1");
    expect(follows.at(-1)).toBe(false);
    expect(container.querySelector(".log-thinking")).toBeNull();
    expect(container.textContent).not.toContain("yeni");
    const back = container.querySelector(".past-place button");
    expect(back?.textContent).toBe("Son mesajlara dön");
    click(back);
    expect(left).toBe(1);
    update({ ...base, more: { place: 2, target } });
    expect(container.querySelector(".past-place")).toBeNull();
    expect(follows.at(-1)).toBe(true);
  });

  test("that is no longer in the chat is said, and the nearest one is shown", () => {
    const said = spyOn(toast, "info").mockImplementation(() => "toast");
    try {
      const items = talk(3);
      const last = items.at(-1)?.seq ?? 0;
      const container = render({ items });
      update({ items, more: { target: { seq: last + 40 } } });
      expect(said.mock.calls).toEqual([["Bu mesaj artık sohbette yok."]]);
      expect(found(container)).toBe(container.querySelector(".chat-list > li:last-child")?.textContent);
      update({ items: [...items, ...talk(1)], more: { target: { seq: last + 40 } } });
      expect(said).toHaveBeenCalledTimes(2);
    } finally {
      said.mockRestore();
    }
  });

  test("a card of the background work is looked for among the newest messages, not in the past", () => {
    const old = talk(4);
    seq = 5000;
    const tasks = [chatTask("t-a1")];
    const items = [call("a1", "Agent"), started("t-a1", "a1"), ...talk(3)];
    let left = 0;
    const container = render({
      items: old,
      tasks,
      more: { place: 1, newer: "more", onLeavePast: () => (left += 1) },
    });
    click(openTray(container)[0]);
    expect(left).toBe(1);
    update({ items, tasks, more: { place: 2 } });
    expect(card(container)?.querySelector("details")?.open).toBe(true);
  });
});
