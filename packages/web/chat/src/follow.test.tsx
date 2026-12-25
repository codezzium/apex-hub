import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import type { ItemLike } from "@apex-hub/core-transcript";
import { createI18n, LOCALES } from "@apex-hub/web-kit";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { type ChatSession, type ChatTask, ChatView } from "./chat-view";
import { CHAT_STRINGS } from "./strings";

const VIEW = 400;
const LINE = 60;
const CARD = 340;

const observers = new Set<StubObserver>();
class StubObserver {
  readonly targets = new Set<Element>();
  constructor(readonly tell: (entries: ResizeObserverEntry[]) => void) {
    observers.add(this);
  }
  observe(target: Element): void {
    this.targets.add(target);
  }
  unobserve(target: Element): void {
    this.targets.delete(target);
  }
  disconnect(): void {
    observers.delete(this);
  }
}

const original = globalThis.ResizeObserver;
const VIEW_BOX = new DOMRect(0, 0, 800, VIEW);
let rowRect: ((row: Element) => DOMRect) | null = null;
let boxes: { mockRestore(): void } | null = null;
let root: Root | null = null;
let seq = 0;

beforeEach(() => {
  seq = 0;
  Reflect.set(globalThis, "ResizeObserver", StubObserver);
  boxes = spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
    this: HTMLElement,
  ) {
    return rowRect !== null && this.matches(".chat-list > li") ? rowRect(this) : VIEW_BOX;
  });
});

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
  observers.clear();
  rowRect = null;
  boxes?.mockRestore();
  Reflect.set(globalThis, "ResizeObserver", original);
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
    ts: 0,
    kind,
    subtype: null,
    lane: "main",
    visible: true,
    payload: JSON.stringify(payload),
    ...extra,
  };
};
const said = (text: string): ItemLike =>
  item("assistant", { message: { content: [{ type: "text", text }] } });
const call = (id: string, name: string, input: object): ItemLike =>
  item("assistant", { message: { content: [{ type: "tool_use", id, name, input }] } });
const begun = (taskId: string, toolUseId: string, type: string): ItemLike =>
  item(
    "system",
    {
      type: "system",
      subtype: "task_started",
      task_id: taskId,
      tool_use_id: toolUseId,
      task_type: type,
      is_backgrounded: true,
    },
    { subtype: "task_started", visible: false },
  );
const command = (id: string): ItemLike[] => [
  call(id, "Bash", { command: `npm run ${id}`, run_in_background: true }),
  begun(`task-${id}`, id, "local_bash"),
];
const agent = (id: string, steps = 0): ItemLike[] => [
  call(id, "Agent", { description: "say" }),
  begun(`task-${id}`, id, "local_agent"),
  ...Array.from({ length: steps }, (_, at) =>
    item(
      "assistant",
      {
        parent_tool_use_id: id,
        message: {
          content: [{ type: "tool_use", id: `${id}.${at}`, name: "Read", input: { file_path: `f${at}.ts` } }],
        },
      },
      { lane: "sub" },
    ),
  ),
];

const task = (id: string): ChatTask => ({
  taskId: `task-${id}`,
  type: "local_bash",
  description: `npm run ${id}`,
  owned: false,
  waiting: false,
  startedAt: null,
});

const session = (overrides: Partial<ChatSession>): ChatSession => ({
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

const quiet = (): void => undefined;

function chat(before: readonly ItemLike[], tasks: readonly ChatTask[] = []) {
  let items = [...before];
  let seen: boolean | null = null;
  const container = document.createElement("div");
  document.body.append(container);
  const made = createRoot(container);
  root = made;
  const draw = (): void =>
    act(() =>
      made.render(
        <ChatView
          i18n={i18n}
          session={session({ tasks: [...tasks] })}
          items={items}
          loaded={true}
          older="none"
          onLoadOlder={quiet}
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
          onStopTask={quiet}
          onFollow={(at) => {
            seen = at;
          }}
        />,
      ),
    );
  draw();
  const log = container.querySelector<HTMLElement>(".log");
  if (log === null) {
    throw new Error("no log");
  }
  const rows = (): Element[] => [...log.querySelectorAll(".chat-list > li")];
  const heightOf = (row: Element): number => {
    const steps = row.querySelectorAll(".agent-list > li").length;
    const open = row.querySelector<HTMLDetailsElement>("details")?.open === true;
    return !open ? LINE : steps === 0 ? CARD : 100 + 5 * steps;
  };
  const undrawn = (side: "previousElementSibling" | "nextElementSibling"): number => {
    const gap = log.querySelector(".chat-list")?.[side];
    return gap instanceof HTMLElement && gap.classList.contains("log-gap")
      ? Number.parseFloat(gap.style.height)
      : 0;
  };
  const height = (): number =>
    rows().reduce(
      (sum, row) => sum + heightOf(row),
      undrawn("previousElementSibling") + undrawn("nextElementSibling"),
    );
  const end = (): number => Math.max(0, height() - VIEW);
  let top = 0;
  let scrolled = false;
  const move = (to: number): void => {
    const next = Math.max(0, Math.min(to, end()));
    scrolled ||= next !== top;
    top = next;
  };
  Object.defineProperties(log, {
    clientHeight: { configurable: true, value: VIEW },
    scrollHeight: { configurable: true, get: () => Math.max(VIEW, height()) },
    scrollTop: {
      configurable: true,
      get: () => {
        move(top);
        return top;
      },
      set: move,
    },
  });
  const rect = (from: number, tall: number): DOMRect => new DOMRect(0, from, 800, tall);
  rowRect = (row) => {
    move(top);
    const above = rows().slice(0, rows().indexOf(row));
    const from = above.reduce((sum, other) => sum + heightOf(other), undrawn("previousElementSibling"));
    return rect(from - top, heightOf(row));
  };
  const settle = (): void => {
    for (let round = 0; round < 6; round++) {
      if (scrolled) {
        scrolled = false;
        act(() => log.dispatchEvent(new Event("scroll")));
      }
      act(() => {
        for (const { tell, targets } of [...observers]) {
          tell(
            [...targets].map((target) =>
              Object.assign(Object.create(null), {
                target,
                borderBoxSize: [{ blockSize: target.matches("li") ? heightOf(target) : 0, inlineSize: 0 }],
              }),
            ),
          );
        }
      });
    }
  };
  settle();
  const cards = (): HTMLDetailsElement[] => [
    ...log.querySelectorAll<HTMLDetailsElement>(".ev-task details, .ev-agent details"),
  ];
  return {
    place: () => ({ atEnd: top === end(), top, seen }),
    seat: (): number | null => {
      const row = cards()
        .find((card) => card.open)
        ?.closest("li");
      return row === null || row === undefined ? null : row.getBoundingClientRect().top;
    },
    write: (...texts: string[]): void => {
      for (const text of texts) {
        items = [...items, said(text)];
        draw();
        settle();
      }
    },
    turn: (index: number, open: boolean): void => {
      const card = cards().at(index);
      if (card === undefined) {
        throw new Error("no such card");
      }
      act(() => {
        card.open = open;
        card.dispatchEvent(new Event("toggle"));
      });
      settle();
    },
    scroll: (to: number): void => {
      move(to);
      settle();
    },
    end,
    earlier: (): void => {
      act(() => log.querySelector<HTMLElement>(".agent-earlier")?.click());
      settle();
    },
    jump: async (index = 0): Promise<boolean> => {
      if (container.querySelector(".tray-name") === null) {
        act(() => container.querySelector<HTMLElement>(".tray-head")?.click());
      }
      await act(async () => container.querySelectorAll<HTMLElement>(".tray-name")[index]?.click());
      act(() => {
        for (const card of cards()) {
          card.dispatchEvent(new Event("toggle"));
        }
      });
      settle();
      return cards().some((card) => card.open);
    },
  };
}

const lines = (count: number): ItemLike[] => Array.from({ length: count }, (_, at) => said(`satır ${at}`));

describe("while the card of a running command is open", () => {
  test("the chat stands still, and follows again from the moment the card is closed", () => {
    const { place, turn, write } = chat([...lines(12), ...command("dev")]);
    expect(place()).toEqual({ atEnd: true, top: 380, seen: true });
    turn(0, true);
    write("bir", "iki", "üç");
    expect(place()).toEqual({ atEnd: false, top: 380, seen: false });
    turn(0, false);
    expect(place()).toEqual({ atEnd: true, top: 560, seen: true });
    write("dört");
    expect(place()).toEqual({ atEnd: true, top: 620, seen: true });
  });

  test("it stands still in a chat that is shorter than the window too", () => {
    const { place, turn, write } = chat(command("dev"));
    turn(0, true);
    write(..."abcdefgh");
    expect(place()).toEqual({ atEnd: false, top: 0, seen: false });
    turn(0, false);
    expect(place().atEnd).toBe(true);
    write("son");
    expect(place()).toEqual({ atEnd: true, top: 200, seen: true });
  });

  test("a card the tray opened lets the chat follow again as well", async () => {
    for (const kind of ["command", "agent"]) {
      const work = kind === "command" ? command("dev") : agent("dev");
      const { place, turn, write, jump } = chat([...work, ...lines(12)], [task("dev")]);
      expect(place()).toEqual({ atEnd: true, top: 380, seen: true });
      expect(await jump()).toBe(true);
      write("bir");
      expect([kind, place().atEnd, place().seen]).toEqual([kind, false, false]);
      turn(0, false);
      expect([kind, place().atEnd, place().seen]).toEqual([kind, true, true]);
      write("iki");
      expect([kind, place().atEnd]).toEqual([kind, true]);
      act(() => root?.unmount());
    }
  });

  test("with two of them open it waits for the last one", () => {
    const { place, turn, write } = chat([...lines(12), ...command("dev"), ...command("test")]);
    turn(0, true);
    turn(1, true);
    write("bir");
    turn(0, false);
    write("iki");
    expect(place().atEnd).toBe(false);
    turn(1, false);
    expect(place().atEnd).toBe(true);
  });

  test("an open card far out of sight does not count, nor that the person had scrolled up before", async () => {
    const far = chat([...command("dev"), ...lines(20), ...command("test")], [task("dev"), task("test")]);
    expect(await far.jump(0)).toBe(true);
    expect(await far.jump(1)).toBe(true);
    far.turn(-1, false);
    far.write("bir", "iki");
    expect(far.place()).toMatchObject({ atEnd: true, seen: true });
    act(() => root?.unmount());
    const above = chat([...lines(20), ...command("dev"), ...lines(2)], [task("dev")]);
    above.scroll(above.end() - 120);
    expect(above.place().seen).toBe(false);
    expect(await above.jump()).toBe(true);
    above.turn(0, false);
    above.write("bir", "iki");
    expect(above.place()).toMatchObject({ atEnd: true, seen: true });
  });

  test("a card at the very end that the tray opened is not pushed out by what comes next", async () => {
    const { place, seat, write, jump } = chat([...lines(20), ...command("dev")], [task("dev")]);
    await jump();
    const before = seat();
    write(..."abcdefgh");
    expect(place()).toMatchObject({ atEnd: false, seen: false });
    expect([before, seat()]).toEqual([60, 60]);
  });

  for (const way of ["they are hidden", "the card is closed"]) {
    test(`the card of an agent goes along with the chat, but its earlier steps hold it until ${way}`, () => {
      const { place, seat, turn, write, earlier } = chat([...lines(12), ...agent("dev", 52)]);
      turn(0, true);
      write("bir");
      expect([place().atEnd, seat()]).toEqual([true, 40]);
      earlier();
      write(..."iki üç dört beş altı yedi sekiz".split(" "));
      expect([place().atEnd, seat()]).toEqual([false, 40]);
      if (way === "the card is closed") {
        turn(0, false);
      } else {
        earlier();
      }
      expect(place()).toMatchObject({ atEnd: true, seen: true });
    });
  }

  test("the earlier steps of an agent hold the chat also when another card is closed", () => {
    const { place, seat, turn, write, earlier } = chat([
      ...lines(12),
      ...command("test"),
      ...agent("dev", 52),
    ]);
    turn(1, true);
    earlier();
    turn(0, true);
    turn(0, false);
    const before = seat();
    write("bir", "iki");
    expect([place().atEnd, seat()]).toEqual([false, before]);
    turn(1, false);
    expect(place()).toMatchObject({ atEnd: true, seen: true });
  });

  test("who scrolled meanwhile stays there, and who went to the end is taken along again", () => {
    const { place, turn, write, scroll } = chat([...lines(12), ...command("dev"), ...command("test")]);
    turn(0, true);
    scroll(100);
    turn(0, false);
    write("bir");
    expect(place()).toEqual({ atEnd: false, top: 100, seen: false });
    turn(0, true);
    scroll(100_000);
    write("iki");
    expect(place().atEnd).toBe(true);
    turn(1, true);
    write("üç");
    expect(place().atEnd).toBe(false);
    turn(1, false);
    write("dört");
    expect(place().atEnd).toBe(true);
  });
});
