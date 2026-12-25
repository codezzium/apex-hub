import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { HubError, type TaskOutput } from "@apex-hub/protocol";
import { createI18n, LOCALES, type Locale, problemCatalog } from "@apex-hub/web-kit";
import { act, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { CHAT_STRINGS } from "./strings";
import { type TaskOutputPort, TaskOutputView } from "./task-output";

const LINE = 20;
const ROOM = 16 * LINE;
const SIGN = 8;
const WIDTH = 300;
const CUT = "Çıktının yalnızca sonu gösteriliyor.";

const linesIn = (text: string | null): string[] => (text ?? "").replace(/\n$/, "").split("\n");
const highOf = (pre: Element): number => linesIn(pre.textContent).length * LINE;
const endOf = (pre: Element): number => Math.max(0, highOf(pre) - ROOM);

const tops = new WeakMap<Element, number>();
const LAYOUT: PropertyDescriptorMap & ThisType<Element> = {
  scrollHeight: {
    configurable: true,
    get() {
      return highOf(this);
    },
  },
  clientHeight: {
    configurable: true,
    get() {
      return Math.min(ROOM, highOf(this));
    },
  },
  scrollWidth: {
    configurable: true,
    get() {
      return Math.max(WIDTH, ...linesIn(this.textContent).map((line) => line.length * SIGN));
    },
  },
  clientWidth: { configurable: true, get: () => WIDTH },
  scrollTop: {
    configurable: true,
    get() {
      return Math.min(tops.get(this) ?? 0, endOf(this));
    },
    set(top: number) {
      tops.set(this, Math.max(0, Math.min(top, endOf(this))));
    },
  },
};

interface Alarm {
  readonly at: number;
  readonly ring: () => void;
}

function handClock() {
  const real = { setTimeout, clearTimeout };
  const alarms = new Map<number, Alarm>();
  let now = 0;
  let last = 0;
  const due = (until: number): [number, Alarm] | undefined =>
    [...alarms].filter(([, { at }]) => at <= until).sort(([, a], [, b]) => a.at - b.at)[0];
  return {
    start: () => {
      Object.assign(globalThis, {
        setTimeout: (ring: () => void, ms: number) => {
          last += 1;
          alarms.set(last, { at: now + ms, ring });
          return last;
        },
        clearTimeout: (id: number) => {
          alarms.delete(id);
        },
      });
    },
    pass: (ms: number) => {
      const until = now + ms;
      for (let next = due(until); next !== undefined; next = due(until)) {
        const [id, { at, ring }] = next;
        alarms.delete(id);
        now = at;
        ring();
      }
      now = until;
    },
    waiting: () => alarms.size,
    stop: () => {
      Object.assign(globalThis, real);
      alarms.clear();
    },
  };
}

const clock = handClock();
let root: Root | null = null;
let container = document.createElement("div");
let count = 0;

const seePage = (state: DocumentVisibilityState): void => {
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
  act(() => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
};

beforeEach(() => {
  count += 1;
  clock.start();
  Object.defineProperties(HTMLPreElement.prototype, LAYOUT);
  container = document.createElement("div");
  document.body.append(container);
});

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  clock.stop();
  for (const name of Object.keys(LAYOUT)) {
    Reflect.deleteProperty(HTMLPreElement.prototype, name);
  }
  Reflect.deleteProperty(document, "visibilityState");
  document.body.innerHTML = "";
});

const i18nIn = (locale: Locale) => {
  const value = createI18n(locale);
  for (const l of LOCALES) {
    value.add("chat", l, CHAT_STRINGS[l]);
    value.add(
      "problem",
      l,
      problemCatalog({
        claude_at_rest: ["Claude çalışmıyor.", "Sonraki mesajla başlar."],
        claude_lacks_this: ["Bu Claude çok eski.", "Durdurup mesaj gönder."],
      }),
    );
  }
  return value;
};
const i18n = i18nIn("tr");
const refusal = (problem: string) => new HubError("conflict", "english words", false, { problem });

function hub() {
  const asked: string[] = [];
  let open: PromiseWithResolvers<TaskOutput>[] = [];
  let most = 0;
  const port: TaskOutputPort = {
    output(sessionId, taskId) {
      asked.push(`${sessionId}/${taskId}`);
      const question = Promise.withResolvers<TaskOutput>();
      open = [...open, question];
      most = Math.max(most, open.length);
      return question.promise;
    },
  };
  const next = (): PromiseWithResolvers<TaskOutput> => {
    const [question, ...rest] = open;
    if (question === undefined) {
      throw new Error("nothing was asked");
    }
    open = rest;
    return question;
  };
  return {
    port,
    asked,
    most: () => most,
    answer: (text: string, cut = false) => act(async () => next().resolve({ text, cut })),
    fail: (error = new Error("offline")) => act(async () => next().reject(error)),
  };
}

interface Some {
  readonly running?: boolean;
  readonly taskId?: string;
  readonly sessionId?: string;
  readonly i18n?: typeof i18n;
  readonly strict?: boolean;
}

const taskId = (): string => `b${count}`;

async function show(port: TaskOutputPort, some: Some = {}): Promise<void> {
  const view = (
    <TaskOutputView
      i18n={some.i18n ?? i18n}
      port={port}
      sessionId={some.sessionId ?? "s1"}
      taskId={some.taskId ?? taskId()}
      running={some.running ?? true}
    />
  );
  root ??= createRoot(container);
  await act(async () => root?.render(some.strict === true ? <StrictMode>{view}</StrictMode> : view));
}

const close = (): void => {
  act(() => root?.unmount());
  root = null;
};
const pass = (ms: number): Promise<void> =>
  act(async () => {
    clock.pass(ms);
  });

const box = (): HTMLElement => {
  const pre = container.querySelector<HTMLElement>("pre");
  if (pre === null) {
    throw new Error("no output is shown");
  }
  return pre;
};
const text = (): string | null => box().textContent;
const note = (): string | null => container.querySelector("p")?.textContent ?? null;
const scroll = (top: number): void => {
  box().scrollTop = top;
  act(() => {
    box().dispatchEvent(new Event("scroll"));
  });
};
const firstSeen = (): string | undefined => linesIn(text())[box().scrollTop / LINE];
const lastSeen = (): string | undefined => linesIn(text())[(box().scrollTop + ROOM) / LINE - 1];
const numbered = (from: number, to: number): string =>
  Array.from({ length: to - from + 1 }, (_, index) => `line ${from + index}\n`).join("");

describe("asking for the output of a command", () => {
  test("happens at once and two seconds after each answer, never twice at a time", async () => {
    const { port, asked, most, answer } = hub();
    await show(port);
    expect(asked).toEqual([`s1/${taskId()}`]);
    await pass(10_000);
    expect(asked).toHaveLength(1);
    await answer("line 1\n");
    expect(text()).toBe("line 1\n");
    await pass(1999);
    expect(asked).toHaveLength(1);
    await pass(1);
    expect(asked).toHaveLength(2);
    await pass(10_000);
    await answer("line 1\nline 2\n");
    expect([text(), asked.length, most()]).toEqual(["line 1\nline 2\n", 2, 1]);
  });

  test("waits longer from answer to answer while nothing new comes, at most eight seconds", async () => {
    const { port, answer, asked: calls } = hub();
    await show(port);
    await answer("listening on 3000\n");
    for (const [pause, asked] of [
      [2000, 2],
      [4000, 3],
      [8000, 4],
      [8000, 5],
    ] as const) {
      await pass(pause - 1);
      expect(calls).toHaveLength(asked - 1);
      await pass(1);
      expect(calls).toHaveLength(asked);
      await answer("listening on 3000\n");
    }
    await pass(8000);
    await answer("listening on 3000\nGET /\n");
    await pass(2000);
    expect(calls).toHaveLength(7);
  });

  test("happens once more when the command ends, after the open question, and then never again", async () => {
    const { port, asked, most, answer } = hub();
    await show(port);
    await show(port, { running: false });
    expect(asked).toHaveLength(1);
    await answer("line 1\n");
    expect([asked.length, most()]).toEqual([2, 1]);
    await answer("line 1\nline 2\n\n[exited with code 0]\n");
    expect(text()).toBe("line 1\nline 2\n\n[exited with code 0]\n");
    await pass(60_000);
    expect(asked).toHaveLength(2);
  });

  test("does not wait for the two seconds when the command ends in them", async () => {
    const { port, asked, answer } = hub();
    await show(port);
    await answer("line 1\n");
    await pass(500);
    await show(port, { running: false });
    expect(asked).toHaveLength(2);
    await answer("line 1\nline 2\n");
    await pass(60_000);
    expect([text(), asked.length]).toEqual(["line 1\nline 2\n", 2]);
  });

  test("rests while nobody sees the page and goes on at once when it is back", async () => {
    const { port, asked, answer } = hub();
    await show(port);
    await answer("line 1\n");
    seePage("hidden");
    await pass(60_000);
    expect(asked).toHaveLength(1);
    seePage("visible");
    expect(asked).toHaveLength(2);
    await answer("line 1\nline 2\n");
    await pass(500);
    seePage("hidden");
    seePage("visible");
    expect(asked).toHaveLength(2);
    await pass(1500);
    expect(asked).toHaveLength(3);
  });

  test("goes on after an error and keeps what is shown", async () => {
    const { port, asked, answer, fail } = hub();
    await show(port);
    await fail();
    expect(text()).toBe("Hub'da bir şeyler ters gitti. Yeniden dene. Sürerse hub'ın loguna bak.");
    await pass(2000);
    await answer("line 1\n");
    for (let round = 0; round < 5; round += 1) {
      await pass(2000);
      await fail();
      expect(text()).toBe("line 1\n");
    }
    expect(asked).toHaveLength(7);
  });

  test("says in words why there is none, asks again, and puts the output in their place", async () => {
    const { port, asked, answer, fail } = hub();
    await show(port);
    for (const tried of [1, 2]) {
      expect(asked).toHaveLength(tried);
      await fail(refusal("claude_at_rest"));
      expect(text()).toBe("Claude çalışmıyor. Sonraki mesajla başlar.");
      await pass(2000);
    }
    await answer("line 1\n");
    expect([text(), asked.length]).toEqual(["line 1\n", 3]);
  });

  test("ends with the words of a Claude that is too old to be asked", async () => {
    const { port, asked, fail } = hub();
    await show(port);
    await fail(refusal("claude_lacks_this"));
    expect(text()).toBe("Bu Claude çok eski. Durdurup mesaj gönder.");
    await pass(60_000);
    seePage("hidden");
    seePage("visible");
    expect([asked.length, text()]).toEqual([1, "Bu Claude çok eski. Durdurup mesaj gönder."]);
  });

  test("asks an ended command that gives no answer three times", async () => {
    const { port, asked, fail } = hub();
    await show(port, { running: false });
    for (const tried of [1, 2, 3]) {
      expect(asked).toHaveLength(tried);
      await fail();
      await pass(2000);
    }
    await pass(60_000);
    expect(asked).toHaveLength(3);
    expect(container.innerHTML).toBe("");
  });

  test("stops when the card is closed, also when a question was open", async () => {
    const { port, asked, answer } = hub();
    await show(port);
    await answer("line 1\n");
    close();
    await pass(60_000);
    expect(asked).toHaveLength(1);
    await show(port);
    close();
    await answer("line 1\nline 2\n");
    seePage("visible");
    await pass(60_000);
    expect(asked).toHaveLength(2);
  });

  test("waits for the open question of a card that was closed and opened again", async () => {
    const { port, asked, most, answer, fail } = hub();
    await show(port);
    close();
    await show(port);
    close();
    await show(port);
    expect(asked).toHaveLength(1);
    await fail();
    expect(asked).toHaveLength(2);
    await answer("line 1\n");
    expect([text(), most()]).toEqual(["line 1\n", 1]);
    await pass(2000);
    expect(asked).toHaveLength(3);
  });

  test("leaves no timer and no listener behind", async () => {
    const heard = spyOn(document, "addEventListener");
    const left = spyOn(document, "removeEventListener");
    const turns = (spy: typeof heard | typeof left): number =>
      spy.mock.calls.filter(([name]) => name === "visibilitychange").length;
    try {
      const { port, answer } = hub();
      await show(port);
      await answer("line 1\n");
      expect([clock.waiting(), turns(heard) - turns(left)]).toEqual([1, 1]);
      close();
      expect([clock.waiting(), turns(heard) - turns(left)]).toEqual([0, 0]);
    } finally {
      heard.mockRestore();
      left.mockRestore();
    }
  });

  test("takes no notice of a new port object, and asks the new one next", async () => {
    const first = hub();
    const second = hub();
    await show(first.port);
    await show(second.port);
    expect([first.asked.length, second.asked.length]).toEqual([1, 0]);
    await first.answer("line 1\n");
    expect([first.asked.length, second.asked.length]).toEqual([1, 0]);
    await pass(2000);
    expect([first.asked.length, second.asked.length]).toEqual([1, 1]);
  });

  test("goes on when react starts every effect twice", async () => {
    const { port, asked, most, answer } = hub();
    await show(port, { strict: true });
    expect(asked).toHaveLength(1);
    await answer("line 1\n");
    expect(asked).toHaveLength(2);
    await answer("line 1\n");
    await pass(2000);
    expect([asked.length, most()]).toEqual([3, 1]);
  });
});

describe("the output that is shown", () => {
  test("has its place from the start while the command runs, says when there is nothing yet, and leaves with the command", async () => {
    const { port, answer } = hub();
    await show(port);
    const first = box();
    expect([text(), note()]).toEqual(["", null]);
    await answer("");
    expect(text()).toBe("Henüz çıktı yok.");
    await pass(2000);
    await answer(" \n\n");
    expect(text()).toBe("Henüz çıktı yok.");
    await pass(2000);
    await answer("line 1\n");
    expect([text(), box() === first]).toEqual(["line 1\n", true]);
    close();
    const other = hub();
    await show(other.port, { taskId: "b-other", running: false });
    await other.answer("");
    expect(container.innerHTML).toBe("");
  });

  test("is there at once when the card is opened again, and no empty or failed answer takes it away", async () => {
    const { port, answer, fail } = hub();
    await show(port);
    await answer(numbered(1, 40), true);
    close();
    expect(container.innerHTML).toBe("");
    for (const reply of [() => answer(""), fail]) {
      await show(port, { running: false });
      expect([text(), note(), lastSeen()]).toEqual([numbered(1, 40), CUT, "line 40"]);
      await reply();
      expect([text(), note(), lastSeen()]).toEqual([numbered(1, 40), CUT, "line 40"]);
      close();
    }
  });

  test("is kept for the fifty tasks that answered last", async () => {
    const { port, answer } = hub();
    const id = (index: number): string => `${taskId()}-${index}`;
    const visit = async (index: number): Promise<void> => {
      await show(port, { taskId: id(index), running: false });
      await answer(`output ${index}\n`);
      close();
    };
    for (let index = 0; index < 50; index += 1) {
      await visit(index);
    }
    await visit(0);
    await visit(50);
    const never: TaskOutputPort = { output: () => new Promise(() => undefined) };
    const known: (string | null)[] = [];
    for (const index of [0, 1, 2, 50]) {
      await show(never, { taskId: id(index) });
      known.push(container.textContent);
      close();
    }
    expect(known).toEqual(["output 0\n", "", "output 2\n", "output 50\n"]);
  });

  test("is never the one of another session or task, also not when its answer comes late", async () => {
    const { port, answer } = hub();
    await show(port);
    await answer("mine\n");
    await show(port, { sessionId: "s2" });
    expect(text()).toBe("");
    await answer("of the other session\n");
    expect(text()).toBe("of the other session\n");
    await pass(2000);
    await show(port, { taskId: `${taskId()}-other` });
    expect(text()).toBe("");
    await answer("late, of the other session\n");
    expect(text()).toBe("");
    await answer("of the other task\n");
    expect(text()).toBe("of the other task\n");
    await show(port);
    expect(text()).toBe("mine\n");
  });

  test("is a quiet log with a name in both languages, and a stop for the keyboard once it scrolls", async () => {
    const { port, answer } = hub();
    await show(port);
    await answer("short\n", true);
    const named = (name: string): string | null => box().getAttribute(name);
    expect([box().className, named("role"), named("aria-live")]).toEqual(["code-block", "log", "off"]);
    expect([named("aria-label"), named("tabindex")]).toEqual(["Komutun çıktısı", null]);
    await pass(2000);
    await answer(`short\n${"wide ".repeat(20)}\n`, true);
    expect(named("tabindex")).toBe("0");
    await show(port, { i18n: i18nIn("en") });
    expect([named("aria-label"), note()]).toEqual([
      "Output of the command",
      "Only the end of the output is shown.",
    ]);
  });

  test("becomes a stop for the keyboard with its seventeenth line", async () => {
    const { port, answer } = hub();
    await show(port);
    await answer(numbered(1, 16));
    expect(box().hasAttribute("tabindex")).toBe(false);
    await pass(2000);
    await answer(numbered(1, 17));
    expect(box().getAttribute("tabindex")).toBe("0");
  });

  test("is text, whatever it looks like", async () => {
    const { port, answer } = hub();
    await show(port);
    await answer("<img src=x onerror=alert(1)>\n<b>bold</b>");
    expect(text()).toBe("<img src=x onerror=alert(1)>\n<b>bold</b>");
    expect(box().querySelector("code")?.childElementCount).toBe(0);
  });
});

describe("new output", () => {
  test("is followed until the person scrolls up, comes below what he reads, and is followed again at the end", async () => {
    const { port, answer } = hub();
    await show(port);
    await answer(numbered(1, 40));
    expect(lastSeen()).toBe("line 40");
    await pass(2000);
    await answer(numbered(1, 50));
    expect(lastSeen()).toBe("line 50");
    scroll(200);
    expect(firstSeen()).toBe("line 11");
    await pass(2000);
    await answer(numbered(1, 60));
    expect([firstSeen(), text()]).toEqual(["line 11", numbered(1, 60)]);
    scroll(endOf(box()));
    await pass(2000);
    await answer(numbered(1, 70));
    expect(lastSeen()).toBe("line 70");
  });

  test("is still followed after a step of a few pixels, but not after a line", async () => {
    const { port, answer } = hub();
    await show(port);
    await answer(numbered(1, 40));
    scroll(endOf(box()) - 7);
    await pass(2000);
    await answer(numbered(1, 50));
    expect(lastSeen()).toBe("line 50");
    scroll(endOf(box()) - LINE);
    await pass(2000);
    await answer(numbered(1, 60));
    expect(lastSeen()).toBe("line 49");
  });

  test("lets lines leave at the front only when nobody reads there", async () => {
    const { port, answer } = hub();
    await show(port);
    await answer(numbered(1, 100));
    scroll(0);
    await pass(2000);
    await answer(`ne 31\n${numbered(32, 120)}`, true);
    expect([firstSeen(), text(), note()]).toEqual(["line 1", numbered(1, 120), null]);
    await pass(2000);
    await answer(`K of a colour\n${numbered(42, 130)}`, true);
    expect([firstSeen(), text(), note()]).toEqual(["line 1", numbered(1, 130), null]);
    scroll(endOf(box()));
    expect([lastSeen(), text(), note()]).toEqual(["line 130", numbered(1, 130), null]);
    await pass(2000);
    await answer(numbered(41, 140), true);
    expect([lastSeen(), text(), note()]).toEqual(["line 140", numbered(41, 140), CUT]);
  });

  test("changes only text nodes: the block, the lines that stay and what is marked in them are the same", async () => {
    const { port, answer } = hub();
    await show(port);
    await answer(`${numbered(1, 100)}get 10%`);
    const pre = box();
    const lines = pre.querySelector("code");
    if (lines === null) {
      throw new Error("no lines");
    }
    const before = [...lines.childNodes];
    await pass(2000);
    await answer(`${numbered(1, 100)}get 20%`);
    expect(box() === pre && [...lines.childNodes].every((node, index) => node === before[index])).toBe(true);
    expect(lines.lastChild?.textContent).toBe("get 20%");
    await pass(2000);
    await answer(`ne 31\n${numbered(32, 100)}get 100%\nbuilt\n`, true);
    const after = [...lines.childNodes];
    expect([box() === pre, after.length, note()]).toEqual([true, 72, CUT]);
    expect(after.slice(0, 71).every((node, index) => node === before[index + 30])).toBe(true);
    expect(after.slice(-2).map((node) => node.textContent)).toEqual(["get 100%\n", "built\n"]);
    await pass(2000);
    await answer(`${numbered(51, 100)}get 100%\nbuilt\nserved\n`, true);
    const later = [...lines.childNodes];
    expect(later).toHaveLength(53);
    expect(later.slice(0, 52).every((node, index) => node === after[index + 20])).toBe(true);
    scroll(200);
    await pass(2000);
    await answer(`${numbered(71, 100)}get 100%\nbuilt\nserved\nstopped\n`, true);
    expect(lines.childNodes).toHaveLength(54);
    expect(later.every((node, index) => node === lines.childNodes[index])).toBe(true);
    expect(lines.lastChild?.textContent).toBe("stopped\n");
  });

  test("never makes the block lower while it is open", async () => {
    Object.defineProperty(HTMLDivElement.prototype, "offsetHeight", {
      configurable: true,
      get(this: HTMLElement) {
        const own = this.querySelector("pre")?.clientHeight ?? 0;
        return Math.max(Number.parseFloat(this.style.minHeight) || 0, own);
      },
    });
    try {
      const { port, answer } = hub();
      const lowest = (): string | undefined => box().parentElement?.style.minHeight;
      const seen: (string | undefined)[] = [];
      await show(port);
      for (const lines of [3, 12, 5, 40, 2]) {
        await answer(numbered(1, lines), true);
        seen.push(lowest());
        await pass(2000);
      }
      expect(seen).toEqual(["60px", "240px", "240px", "320px", "320px"]);
      close();
      await show(port);
      expect(lowest()).toBe("40px");
    } finally {
      Reflect.deleteProperty(HTMLDivElement.prototype, "offsetHeight");
    }
  });

  test("finds its place also between lines that are all the same", async () => {
    const { port, answer } = hub();
    const same = (n: number): string => "ok\n".repeat(n);
    await show(port);
    await answer(`${same(50)}fail\n${same(49)}`);
    scroll(0);
    await pass(2000);
    await answer(`${same(40)}fail\n${same(49)}${"new\n".repeat(10)}`, true);
    expect(text()).toBe(`${same(50)}fail\n${same(49)}${"new\n".repeat(10)}`);
  });

  test("comes below the reader also when all of it is only a few letters", async () => {
    const { port, answer } = hub();
    await show(port);
    await answer("a\n".repeat(20));
    scroll(0);
    await pass(2000);
    await answer(`${"a\n".repeat(20)}b\n`);
    expect(text()).toBe(`${"a\n".repeat(20)}b\n`);
  });

  test("that fits again after some that did not is the one at the end", async () => {
    const { port, answer } = hub();
    await show(port);
    await answer(numbered(1, 100));
    scroll(200);
    await pass(2000);
    await answer(numbered(500, 600), true);
    await pass(2000);
    await answer(numbered(31, 130), true);
    expect(text()).toBe(numbered(1, 130));
    scroll(endOf(box()));
    expect(text()).toBe(numbered(1, 130));
  });

  test("that came too fast to join waits until the person is back at the end", async () => {
    const { port, answer } = hub();
    const read = `${numbered(1, 100)}\n`;
    await show(port);
    await answer(read);
    scroll(200);
    await pass(2000);
    await answer(`ne 499\n\n${numbered(500, 600)}`, true);
    expect([firstSeen(), text(), note()]).toEqual(["line 11", read, null]);
    await pass(2000);
    await answer(numbered(700, 800), true);
    expect([firstSeen(), text()]).toEqual(["line 11", read]);
    scroll(endOf(box()));
    expect([lastSeen(), text(), note()]).toEqual(["line 800", numbered(700, 800), CUT]);
  });

  test("does not pile up without end below the one who reads", async () => {
    const { port, answer } = hub();
    const wide = (from: number): string =>
      Array.from({ length: 300 }, (_, index) => `${String(from + index).padStart(99, ".")}\n`).join("");
    await show(port);
    await answer(wide(0), true);
    scroll(200);
    const read = firstSeen();
    for (let from = 250; from <= 2500; from += 250) {
      await pass(2000);
      await answer(wide(from), true);
      expect([firstSeen(), (text() ?? "").length <= 100_000]).toEqual([read, true]);
    }
    expect((text() ?? "").length).toBe(80_000);
    scroll(endOf(box()));
    expect(text()).toBe(wide(2500));
  });
});
