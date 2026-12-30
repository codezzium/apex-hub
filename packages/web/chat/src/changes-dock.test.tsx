import { afterEach, describe, expect, jest, test } from "bun:test";
import type { ChangedFile, FilePatch, Repo, SessionItem, Workspace } from "@apex-hub/protocol";
import { createI18n, LOCALES } from "@apex-hub/web-kit";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ChangesDock } from "./changes-dock";
import { CHANGES_PANEL_STRINGS } from "./changes-panel-strings";
import { type CodePaint, paintCode } from "./code-colors";
import type { PaintCode } from "./code-painter";
import { EXPLORER_STRINGS } from "./explorer-strings";
import { loadIcons } from "./file-icons";
import type { SidePort } from "./side-port";
import { sidePortOf } from "./side-testing";
import type { KeptChanges } from "./side-views";
import { CHAT_STRINGS } from "./strings";
import type { AskedChange } from "./use-tree";

await loadIcons();

let root: Root | null = null;

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
  jest.useRealTimers();
});

const i18n = createI18n("tr");
for (const l of LOCALES) {
  i18n.add("chat", l, CHAT_STRINGS[l]);
  i18n.add("chat", l, { ...CHANGES_PANEL_STRINGS[l], ...EXPLORER_STRINGS[l] });
}

const file = (path: string, added = 1): ChangedFile => ({
  path,
  from: null,
  state: "modified",
  part: "work",
  added,
  removed: 0,
});
const repo = (name: string, files: ChangedFile[], some: Partial<Repo> = {}): Repo => ({
  name,
  branch: "main",
  files,
  more: 0,
  inner: [],
  problem: null,
  ...some,
});
const tree = (files: ChangedFile[], ...others: Repo[]): Workspace => ({
  folder: "shop",
  repos: [repo("", files), ...others],
  more: 0,
});
const NO_GIT: Workspace = { folder: "shop", repos: [], more: 0 };
const patchOf = (path: string, now: string): FilePatch => ({
  path,
  patch: `@@ -6,3 +6,3 @@\n six\n-old line\n+${now} line\n eight\n`,
  cut: false,
  binary: false,
});
const item = (seq: number, kind: string): SessionItem => ({
  seq,
  ts: seq,
  runId: "r1",
  stream: "out",
  kind,
  subtype: null,
  lane: "main",
  visible: true,
  opId: null,
  payload: "{}",
});

interface Desk {
  readonly lists: PromiseWithResolvers<Workspace>[];
  readonly patches: PromiseWithResolvers<FilePatch>[];
  readonly asked: AskedChange[];
  closed: number;
  draw(items: readonly SessionItem[] | null, sessionId?: string, asking?: boolean, place?: string): void;
}

function desk(paint: PaintCode = async () => null): Desk {
  jest.useFakeTimers();
  const lists: Desk["lists"] = [];
  const patches: Desk["patches"] = [];
  const asked: AskedChange[] = [];
  const next = <T,>(all: PromiseWithResolvers<T>[]): Promise<T> => {
    const wait = Promise.withResolvers<T>();
    all.push(wait);
    return wait.promise;
  };
  const kept = new Map<string, KeptChanges>();
  const ports = new Map<string, SidePort>();
  const host = document.createElement("div");
  document.body.innerHTML =
    '<main class="workspace-main"><div class="chat"><textarea></textarea></div></main><button class="topbar-changes"></button>';
  document.body.append(host);
  document.querySelector("textarea")?.focus();
  root = createRoot(host);
  const made: Desk = {
    lists,
    patches,
    asked,
    closed: 0,
    draw(items, sessionId = "a", asking = false, place = sessionId) {
      const port =
        ports.get(sessionId) ??
        sidePortOf({
          list: () => next(lists),
          patch: (what: AskedChange) => {
            asked.push(what);
            return next(patches);
          },
        });
      ports.set(sessionId, port);
      act(() =>
        root?.render(
          <ChangesDock
            key={place}
            i18n={i18n}
            port={port}
            sessionId={sessionId}
            cwd="/srv/shop"
            place={place}
            kept={kept}
            items={items}
            asking={asking}
            paint={paint}
            onClose={onClose}
          />,
        ),
      );
    },
  };
  const onClose = (): void => {
    made.closed += 1;
  };
  return made;
}

const pass = (ms: number): Promise<void> =>
  act(async () => {
    jest.advanceTimersByTime(ms);
  });
const settle = <T,>(wait: PromiseWithResolvers<T> | undefined, value: T | Error): Promise<void> =>
  act(async () => (value instanceof Error ? wait?.reject(value) : wait?.resolve(value)));
const head = (): string => document.querySelector(".changes-dock > .xp-bar")?.textContent ?? "";
const names = (): (string | null)[] =>
  [...document.querySelectorAll(".changes-file b")].map((name) => name.textContent);
const view = (): Element | null => document.querySelector(".workspace-main > .diff-view");
const rows = (): string[] => {
  const numbers = [...document.querySelectorAll(".dv-gutter pre")].flatMap(
    ({ textContent }) => textContent?.split("\n") ?? [],
  );
  return [...document.querySelectorAll(".dv-line")].map(
    ({ textContent }, at) => `${numbers[at]?.trim().replace(/\s+/g, " ")}|${textContent?.replace(/\n$/, "")}`,
  );
};
const press = (name: string): void =>
  act(() =>
    [...document.querySelectorAll<HTMLElement>(".changes-file")]
      .find(({ textContent }) => textContent?.includes(name))
      ?.click(),
  );
const pressEscape = (): void =>
  act(() => {
    document.body.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
  });
const said = (): string | null | undefined => document.querySelector(".changes-empty")?.textContent;
const button = (label: string): HTMLButtonElement | null =>
  document.querySelector<HTMLButtonElement>(`.changes-head button[aria-label="${label}"]`);
const away = (): Error => Object.assign(new Error("connect ETIMEDOUT"), { code: "machine_offline" });

describe("the changes beside the chat", () => {
  test("is there before its answer, and leaves the focus where it was", async () => {
    const { draw, lists } = desk();
    draw([item(1, "user")]);
    expect([head(), names()]).toEqual(["", []]);
    expect(document.querySelector(".changes-dock")?.getAttribute("aria-busy")).toBe("true");
    await settle(lists[0], tree([file("src/a.ts", 4), file("b.ts")]));
    expect([head(), names()]).toEqual(["main2 dosya+5", ["a.ts", "b.ts"]]);
    expect(document.querySelector(".changes-dock")?.getAttribute("aria-busy")).toBeNull();
    expect(document.activeElement?.tagName).toBe("TEXTAREA");
    await pass(60_000);
    expect(lists).toHaveLength(1);
  });

  test("a finished tool and a finished turn read it again, words do not", async () => {
    const { draw, lists } = desk();
    draw(null);
    await settle(lists[0], tree([]));
    draw([item(1, "user"), item(2, "assistant")]);
    await pass(5000);
    draw([item(1, "user"), item(2, "assistant"), item(3, "assistant")]);
    await pass(5000);
    expect(lists).toHaveLength(1);
    draw([item(3, "assistant"), item(4, "user")]);
    await pass(500);
    expect(lists).toHaveLength(2);
    await settle(lists[1], tree([file("a.ts")]));
    expect(names()).toEqual(["a.ts"]);
    draw([item(4, "user"), item(5, "assistant"), item(6, "result")]);
    await pass(2100);
    await settle(lists[2], tree([]));
    expect([names(), said()]).toEqual([[], "Bu klasörde son commit'ten beri değişiklik yok."]);
  });

  test("a pressed file opens over the chat with its whole text, and Escape gives the chat back", async () => {
    const { draw, lists, patches, asked } = desk();
    draw([item(1, "user")]);
    await settle(lists[0], tree([file("src/a.ts")], repo("api", [file("src/a.ts")])));
    expect(view()).toBeNull();
    act(() => document.querySelectorAll<HTMLElement>(".changes-file")[1]?.click());
    expect(asked).toEqual([{ repo: "api", path: "src/a.ts", from: null, whole: true }]);
    expect(document.querySelectorAll(".changes-file[aria-current]")).toHaveLength(1);
    expect(document.querySelector(".chat")?.hasAttribute("inert")).toBe(true);
    await settle(patches[0], patchOf("src/a.ts", "new"));
    expect(view()?.querySelector("h2")?.textContent).toBe("a.tsMdeğişti");
    expect(view()?.querySelector("p")?.textContent).toBe("api/src+1−1");
    expect(rows()).toEqual(["6 6|six", "7 −|old line", "7+|new line", "8 8|eight"]);
    expect([...document.querySelectorAll("mark")].map((mark) => mark.textContent)).toEqual(["old", "new"]);
    expect(view()?.querySelector(".dv-code .dv-bar")?.textContent).toBe("5 satır aynı");
    expect(document.activeElement?.className).toBe("dv-body");
    pressEscape();
    expect([view(), document.querySelector(".chat")?.hasAttribute("inert")]).toEqual([null, false]);
    expect(document.activeElement?.className).toContain("changes-file");
    expect(document.querySelector("[aria-current]")).toBeNull();
  });

  test("the open file follows Claude without a waiting sign, and stays readable when its change is gone", async () => {
    const { draw, lists, patches } = desk();
    draw([item(1, "user")]);
    await settle(lists[0], tree([file("a.ts"), file("b.ts")]));
    press("a.ts");
    await settle(patches[0], patchOf("a.ts", "one"));
    await pass(3000);
    draw([item(2, "user")]);
    await pass(500);
    await pass(5000);
    expect(document.querySelector(".spin")).toBeNull();
    await settle(lists[1], tree([file("a.ts"), file("c.ts")]));
    expect([names(), rows()[2], patches.length]).toEqual([["a.ts", "c.ts"], "7+|one line", 2]);
    await pass(5000);
    expect(document.querySelector(".spin")).toBeNull();
    await settle(patches[1], patchOf("a.ts", "two"));
    expect(rows()[2]).toBe("7+|two line");
    await pass(25_000);
    draw([item(3, "user")]);
    await pass(500);
    await settle(lists[2], tree([file("c.ts")]));
    await settle(patches[2], { ...patchOf("a.ts", ""), patch: "" });
    expect([rows()[2], view()?.querySelector(".dv-gone")?.textContent]).toEqual([
      "7+|two line",
      "artık değişiklik yok",
    ]);
  });

  test("the next file takes the place of the last one when it is there, a slow one shows a waiting sign", async () => {
    const { draw, lists, patches } = desk();
    draw([]);
    await settle(lists[0], tree([file("a.ts"), file("b.ts"), file("p.png")]));
    press("a.ts");
    await settle(patches[0], patchOf("a.ts", "one"));
    press("b.ts");
    press("p.png");
    await settle(patches[1], patchOf("b.ts", "late"));
    await pass(500);
    expect([view()?.querySelector("h2 > b")?.textContent, rows()[2]]).toEqual(["a.ts", "7+|one line"]);
    await pass(200);
    expect([view()?.querySelector("h2 > b")?.textContent, rows()]).toEqual(["p.png", []]);
    expect(view()?.querySelector(".spin")).not.toBeNull();
    await settle(patches[2], { ...patchOf("p.png", ""), patch: "", binary: true });
    await pass(600);
    expect(view()?.querySelector(".dv-none")?.textContent).toContain("bu bir metin dosyası değil");
    expect(view()?.querySelector(".spin")).toBeNull();
  });

  test("code is coloured, also around what is marked, and a slow painter does not hold the text back", async () => {
    const sides = (now: string) => ["import os\ntotal = 1  # not", `import os\ntotal = ${now}  # not`];
    const paints = new Map<string, CodePaint>();
    for (const text of [...sides("25"), ...sides("30")]) {
      paints.set(text, await paintCode({ text, language: "python", theme: "light" }));
    }
    const slow = Promise.withResolvers<void>();
    const { draw, lists, patches } = desk(async ({ text }) => {
      if (text.includes("30")) {
        await slow.promise;
      }
      return paints.get(text) ?? null;
    });
    const patch = (now: string): FilePatch => ({
      ...patchOf("x.py", ""),
      patch: `@@ -1,2 +1,2 @@\n import os\n-total = 1  # not\n+total = ${now}  # not\n`,
    });
    const painted = () =>
      [...document.querySelectorAll(".dv-line span")].map(({ textContent }) => textContent);
    draw([]);
    await settle(lists[0], tree([file("a.py"), file("b.py")]));
    press("a.py");
    await settle(patches[0], patch("25"));
    await pass(1);
    expect(rows()).toEqual(["1 1|import os", "2 −|total = 1  # not", "2+|total = 25  # not"]);
    expect(painted()).toEqual(["import", "= ", "1", "  ", "# not", "= ", "25", "  ", "# not"]);
    expect([...document.querySelectorAll("mark")].map((mark) => mark.textContent)).toEqual(["1", "25"]);
    press("b.py");
    await settle(patches[1], patch("30"));
    await pass(250);
    expect([rows()[2], painted()]).toEqual(["2+|total = 30  # not", []]);
    await act(async () => slow.resolve());
    await pass(1);
    expect(painted()).toContain("30");
  });

  test("while Claude waits for an answer the open file says so, and a press gives the chat back", async () => {
    const { draw, lists, patches } = desk();
    draw([]);
    await settle(lists[0], tree([file("a.ts")]));
    press("a.ts");
    await settle(patches[0], patchOf("a.ts", "one"));
    const word = () => view()?.querySelector<HTMLElement>("[role=status] button") ?? null;
    expect(word()).toBeNull();
    draw([], "a", true);
    expect(word()?.textContent).toBe("Claude seni bekliyor");
    act(() => word()?.click());
    expect([view(), document.querySelector(".chat")?.hasAttribute("inert")]).toEqual([null, false]);
  });

  test("why a file cannot be read is said in its place, and goes with the next good answer", async () => {
    const { draw, lists, patches } = desk();
    draw([]);
    await settle(lists[0], tree([file("a.ts")]));
    press("a.ts");
    await settle(patches[0], away());
    expect(view()?.querySelector("[role=alert]")?.textContent).toContain("Makineye ulaşılamıyor.");
    act(() => button("Yenile")?.click());
    await pass(0);
    await settle(lists[1], tree([file("a.ts")]));
    await settle(patches[1], patchOf("a.ts", "new"));
    expect([view()?.querySelector("[role=alert]"), rows()[2]]).toEqual([null, "7+|new line"]);
  });

  test("a folded repository stays folded, also after another session", async () => {
    const { draw, lists } = desk();
    const both = tree([], repo("api", [file("a.ts")]), repo("web", [file("w.ts")]));
    draw([], "a");
    await settle(lists[0], both);
    act(() => document.querySelector<HTMLElement>("h3 button")?.click());
    expect(names()).toEqual(["w.ts"]);
    draw([], "b");
    await settle(lists[1], both);
    expect(names()).toEqual(["a.ts", "w.ts"]);
    draw([], "a");
    expect(names()).toEqual(["w.ts"]);
  });

  test("the button reads at once and shows that it waits", async () => {
    const { draw, lists } = desk();
    draw([]);
    await settle(lists[0], tree([file("a.ts")]));
    act(() => button("Yenile")?.click());
    act(() => button("Yenile")?.click());
    expect([lists.length, button("Yenile")?.getAttribute("aria-busy")]).toEqual([2, "true"]);
    await settle(lists[1], tree([file("b.ts")]));
    expect([names(), button("Yenile")?.getAttribute("aria-busy")]).toEqual([["b.ts"], null]);
  });

  test("a read that failed tells why, keeps the list and is tried again by itself", async () => {
    const { draw, lists } = desk();
    draw([item(1, "user")]);
    await settle(lists[0], tree([file("a.ts")]));
    draw([item(2, "result")]);
    await pass(2100);
    await settle(lists[1], away());
    expect(names()).toEqual(["a.ts"]);
    expect(document.querySelector("[role=alert]")?.textContent).toContain("Makineye ulaşılamıyor.");
    await pass(30_100);
    await settle(lists[2], tree([file("a.ts"), file("b.ts")]));
    expect([names(), document.querySelector("[role=alert]")]).toEqual([["a.ts", "b.ts"], null]);
  });

  test("why it cannot be read stands alone, and stays while it is tried again", async () => {
    const { draw, lists } = desk();
    draw([]);
    await settle(lists[0], tree([]));
    expect(said()).toBe("Bu klasörde son commit'ten beri değişiklik yok.");
    const why = () => document.querySelector("[role=alert]")?.textContent?.includes("Makineye ulaşılamıyor.");
    act(() => button("Yenile")?.click());
    await settle(lists[1], away());
    expect([said(), why()]).toEqual([undefined, true]);
    act(() => button("Yenile")?.click());
    await pass(5000);
    expect([said(), why(), lists.length]).toEqual([undefined, true, 3]);
    await settle(lists[2], tree([]));
    expect([said(), why()]).toEqual(["Bu klasörde son commit'ten beri değişiklik yok.", undefined]);
  });

  test("a session that was looked at before shows its files at once, never those of another", async () => {
    const { draw, lists } = desk();
    draw([], "a");
    await settle(lists[0], tree([file("a.ts")]));
    draw([], "b");
    expect([head(), names()]).toEqual(["", []]);
    await settle(lists[1], NO_GIT);
    expect([head(), said()]).toEqual(["", "Bu klasörde ve hemen altındaki klasörlerde git deposu yok."]);
    draw([], "a");
    expect(names()).toEqual(["a.ts"]);
    await settle(lists[2], tree([file("a2.ts")]));
    expect(names()).toEqual(["a2.ts"]);
  });

  test("another session of the same folder keeps the list as it stands while it is read again", async () => {
    const { draw, lists } = desk();
    draw([item(1, "user")], "a", false, "shop");
    await settle(lists[0], tree([file("src/a.ts"), file("b.ts")], repo("api", [file("x.ts")])));
    act(() => document.querySelector<HTMLElement>(".changes-folder")?.click());
    expect(names()).toEqual(["b.ts", "x.ts"]);
    const [list, last] = [document.querySelector(".changes-files"), document.querySelector(".changes-file")];
    const before = document.querySelector(".changes-head")?.outerHTML;
    draw(null, "b", false, "shop");
    draw([item(7, "result")], "b", false, "shop");
    expect(lists).toHaveLength(2);
    await pass(5000);
    expect([
      names(),
      document.querySelector(".changes-files") === list,
      document.querySelector(".changes-head")?.outerHTML === before,
      document.querySelector("[aria-busy], .spin"),
    ]).toEqual([["b.ts", "x.ts"], true, true, null]);
    await settle(lists[1], tree([file("src/a.ts"), file("b.ts")], repo("api", [file("y.ts")])));
    expect([names(), document.querySelector(".changes-file") === last]).toEqual([["b.ts", "y.ts"], true]);
    await pass(60_000);
    expect(lists).toHaveLength(2);
    draw([item(7, "result"), item(8, "user")], "b", false, "shop");
    await pass(500);
    expect(lists).toHaveLength(3);
  });

  test("an answer to the session that was left is not taken for the one that is open", async () => {
    const { draw, lists } = desk();
    draw([], "a", false, "shop");
    await settle(lists[0], tree([file("a.ts")]));
    draw([], "b", false, "shop");
    draw([], "a", false, "shop");
    await settle(lists[2], tree([file("now.ts")]));
    await settle(lists[1], away());
    expect([names(), document.querySelector("[role=alert]")]).toEqual([["now.ts"], null]);
  });

  test("an open file gives the chat back when another session of the folder is opened", async () => {
    const { draw, lists, patches } = desk();
    draw([], "a", false, "shop");
    await settle(lists[0], tree([file("a.ts")]));
    press("a.ts");
    await settle(patches[0], patchOf("a.ts", "one"));
    draw([], "b", false, "shop");
    expect([view(), document.querySelector(".chat")?.hasAttribute("inert"), names()]).toEqual([
      null,
      false,
      ["a.ts"],
    ]);
    draw([], "a", false, "shop");
    expect([view(), document.querySelector("[aria-current]")]).toEqual([null, null]);
  });

  test("closing hands the focus to the button that opens it", async () => {
    const made = desk();
    made.draw([]);
    await settle(made.lists[0], tree([]));
    act(() => button("Kapat")?.click());
    expect([made.closed, document.activeElement?.className]).toEqual([1, "topbar-changes"]);
  });
});
