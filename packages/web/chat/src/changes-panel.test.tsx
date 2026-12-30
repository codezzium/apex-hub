import { afterEach, describe, expect, test } from "bun:test";
import type { ChangedFile, FilePatch, Repo, Workspace } from "@apex-hub/protocol";
import { createI18n, LOCALES, type Locale } from "@apex-hub/web-kit";
import { settleKit } from "@apex-hub/web-kit/testing";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ChangesPanel } from "./changes-panel";
import { CHANGES_PANEL_STRINGS } from "./changes-panel-strings";
import { EXPLORER_STRINGS } from "./explorer-strings";
import { sidePortOf } from "./side-testing";
import { CHAT_STRINGS } from "./strings";
import type { WorktreePort } from "./use-tree";

let root: Root | null = null;

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
});

const i18nIn = (locale: Locale) => {
  const value = createI18n(locale);
  for (const l of LOCALES) {
    value.add("chat", l, CHAT_STRINGS[l]);
    value.add("chat", l, { ...CHANGES_PANEL_STRINGS[l], ...EXPLORER_STRINGS[l] });
  }
  return value;
};

const file = (path: string, some: Partial<ChangedFile> = {}): ChangedFile => ({
  path,
  from: null,
  state: "modified",
  part: "work",
  added: 1,
  removed: 1,
  ...some,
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
const tree = (files: ChangedFile[], some: Partial<Repo> = {}): Workspace => ({
  folder: "shop",
  repos: [repo("", files, some)],
  more: 0,
});
const NO_GIT: Workspace = { folder: "shop", repos: [], more: 0 };
const patchOf = (path: string, now: string, some: Partial<FilePatch> = {}): FilePatch => ({
  path,
  patch: `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -7 +7 @@\n-old\n+${now}\n`,
  cut: false,
  binary: false,
  ...some,
});

interface Waiting<T> {
  readonly promise: Promise<T>;
  readonly settle: (value: T | Error) => Promise<void>;
}

function waiting<T>(): Waiting<T> {
  const { promise, resolve, reject } = Promise.withResolvers<T>();
  const settle = async (value: T | Error): Promise<void> => {
    await settleKit(() => (value instanceof Error ? reject(value) : resolve(value)));
    await settleKit();
  };
  return { promise, settle };
}

interface Desk {
  readonly port: WorktreePort;
  readonly lists: Waiting<Workspace>[];
  readonly patches: {
    readonly repo: string;
    readonly path: string;
    readonly from: string | null;
    readonly wait: Waiting<FilePatch>;
  }[];
}

function desk(): Desk {
  const lists: Desk["lists"] = [];
  const patches: Desk["patches"] = [];
  const port: WorktreePort = {
    list() {
      const wait = waiting<Workspace>();
      lists.push(wait);
      return wait.promise;
    },
    patch({ repo, path, from }) {
      const wait = waiting<FilePatch>();
      patches.push({ repo, path, from, wait });
      return wait.promise;
    },
  };
  return { port, lists, patches };
}

function mount(parts: WorktreePort, locale: Locale = "tr", onClose: () => void = () => undefined): void {
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  const port = sidePortOf(parts);
  act(() =>
    root?.render(
      <ChangesPanel
        i18n={i18nIn(locale)}
        port={port}
        cwd="/srv/shop"
        place="shop"
        kept={new Map()}
        onClose={onClose}
      />,
    ),
  );
}

async function shown(files: ChangedFile[], some: Partial<Repo> = {}, locale: Locale = "tr"): Promise<Desk> {
  const made = desk();
  mount(made.port, locale);
  await made.lists[0]?.settle(tree(files, some));
  return made;
}

const dialog = (): HTMLElement | null => document.body.querySelector<HTMLElement>("[role=dialog]");
const status = (): string => dialog()?.querySelector("[role=status]")?.textContent ?? "";
const refresh = (): HTMLButtonElement | null | undefined =>
  dialog()?.querySelector<HTMLButtonElement>(".changes-top button:not([role=tab])");
const folds = (): HTMLDetailsElement[] => [
  ...document.body.querySelectorAll<HTMLDetailsElement>(".changes-files details"),
];
const names = (): (string | null)[] => folds().map((fold) => fold.querySelector("b")?.textContent ?? null);
const inserted = (index = 0): string | null | undefined =>
  folds()[index]?.querySelector(".changes ins")?.textContent;
const counts = (): (string | null | undefined)[] =>
  folds().map((fold) => fold.querySelector(".change-count")?.textContent);
const notes = (): (string | null)[] =>
  [...document.body.querySelectorAll(":is(.changes-files, .changes-body) > p")].map(
    (note) => note.textContent,
  );
const folders = (): (string | null)[] =>
  [...document.body.querySelectorAll(".changes-folder .changes-name")].map((name) => name.textContent);
const turn = (index: number, open: boolean): void =>
  act(() => {
    const fold = folds()[index];
    if (fold === undefined) {
      throw new Error("no such file");
    }
    fold.open = open;
    fold.dispatchEvent(new Event("toggle"));
  });

const away = (): Error => Object.assign(new Error("connect ETIMEDOUT"), { code: "machine_offline" });

describe("the panel of changes", () => {
  test("opens with the branch, the totals and one row for every file", async () => {
    await shown([
      file("src/app/cart.ts", { added: 12, removed: 3 }),
      file("yeni ad.ts", { state: "renamed", from: "src/eski ad.ts", added: 0, removed: 0 }),
      file("logo.png", { state: "untracked", added: null, removed: null }),
      file("a/<b>x</b>.ts", { state: "conflict", added: 5, removed: 0 }),
      file("b/yeni.ts", { state: "added", added: 100, removed: 0 }),
      file("b/eski.ts", { state: "deleted", added: 0, removed: 8 }),
    ]);
    expect(dialog()?.querySelector("h2")?.textContent).toBe("Dosyalar ve git");
    expect(status()).toBe("main6 dosya+117−11");
    expect(
      folds().map((fold) => [
        fold.querySelector(".changes-state")?.textContent,
        fold.querySelector(".say")?.textContent,
        fold.querySelector("b")?.textContent,
        fold.querySelector("summary > code")?.textContent,
        fold.querySelector(".change-count")?.textContent,
        fold.open,
      ]),
    ).toEqual([
      ["!", "çakışıyor", "b>.ts", undefined, "+5", false],
      ["D", "silindi", "eski.ts", undefined, "−8", false],
      ["A", "yeni", "yeni.ts", undefined, "+100", false],
      ["M", "değişti", "cart.ts", undefined, "+12−3", false],
      ["U", "yeni, git'e eklenmedi", "logo.png", undefined, "", false],
      ["R", "adı değişti", "yeni ad.ts", "eski adı src/eski ad.ts", "", false],
    ]);
    expect(folders()).toEqual(["a/<b>x<", "b", "src/app"]);
    expect(dialog()?.querySelector(".changes-state")?.getAttribute("aria-hidden")).toBe("true");
    expect(dialog()?.contains(document.activeElement)).toBe(true);
  });

  test("a row asks for its patch each time it is opened, and draws it with line numbers", async () => {
    const { patches } = await shown([file("a.ts"), file("b.ts", { state: "renamed", from: "old/b.ts" })]);
    expect(patches).toHaveLength(0);
    turn(1, true);
    expect(patches.map(({ path, from }) => [path, from])).toEqual([["b.ts", "old/b.ts"]]);
    expect(folds()[1]?.querySelector("summary")?.nextElementSibling).toBeNull();
    expect(folds().map((fold) => fold.getAttribute("aria-busy"))).toEqual([null, "true"]);
    await patches[0]?.wait.settle(patchOf("b.ts", "<i>new</i>"));
    expect(folds()[1]?.getAttribute("aria-busy")).toBeNull();
    const figure = folds()[1]?.querySelector("summary + .changes");
    expect(figure?.getAttribute("aria-label")).toBe("Değişiklikler: b.ts");
    expect(
      [...(figure?.querySelectorAll<HTMLElement>("code > *") ?? [])].map((run) => [
        run.tagName,
        run.dataset.margin,
        run.textContent,
      ]),
    ).toEqual([
      ["DEL", "7 -", "old"],
      ["INS", "7 +", "<i>new</i>"],
    ]);
    turn(1, false);
    turn(1, true);
    expect([inserted(1), folds()[1]?.getAttribute("aria-busy")]).toEqual(["<i>new</i>", "true"]);
    await patches[1]?.wait.settle(patchOf("b.ts", "newer"));
    expect([inserted(1), folds()[1]?.getAttribute("aria-busy")]).toEqual(["newer", null]);
    turn(0, true);
    turn(0, false);
    await patches[2]?.wait.settle(patchOf("a.ts", "late"));
    turn(0, true);
    expect(inserted(0)).toBeUndefined();
    await patches[3]?.wait.settle(patchOf("a.ts", "now"));
    expect(inserted(0)).toBe("now");
    expect(patches.map(({ path }) => path)).toEqual(["b.ts", "b.ts", "a.ts", "a.ts"]);
  });

  test("the numbers of a row are those of the lines below it, once they are read", async () => {
    const { lists, patches } = await shown(["a.ts", "b.ts", "c.ts", "d.png"].map((path) => file(path)));
    const longer = "@@ -1 +1,3 @@\n-old\n+one\n+two\n+three\n";
    const answers: Partial<FilePatch>[] = [
      { patch: longer },
      { patch: "" },
      { patch: longer, cut: true },
      { patch: "Binary files a/d.png and b/d.png differ\n", binary: true },
    ];
    for (const [index, answer] of answers.entries()) {
      turn(index, true);
      expect(counts()[index]).toBe("+1−1");
      await patches[index]?.wait.settle(patchOf("x", "x", answer));
    }
    const read = ["+3−1", "", "+1−1", ""];
    expect([counts(), status()]).toEqual([read, "main4 dosya+4−2"]);
    turn(0, false);
    turn(0, true);
    await patches[4]?.wait.settle(away());
    expect([counts(), inserted(0)]).toEqual([read, "one\ntwo\nthree"]);
    expect(folds()[0]?.querySelector("[role=alert]")?.textContent).toContain("Makineye ulaşılamıyor.");
    turn(0, false);
    expect([counts(), status()]).toEqual([read, "main4 dosya+4−2"]);
    act(() => refresh()?.click());
    await lists[1]?.settle(tree(["a.ts", "b.ts"].map((path) => file(path, { added: 9 }))));
    expect([counts(), status()]).toEqual([["+9−1", "+9−1"], "main2 dosya+18−2"]);
    await patches[5]?.wait.settle(patchOf("b.ts", "back"));
    expect([counts(), status()]).toEqual([["+9−1", "+1−1"], "main2 dosya+10−2"]);
  });

  test("refresh keeps what is on screen until its replacement is there", async () => {
    const { lists, patches } = await shown([file("a.ts"), file("b.ts"), file("c.ts")]);
    turn(0, true);
    turn(1, true);
    await patches[0]?.wait.settle(patchOf("a.ts", "a1"));
    await patches[1]?.wait.settle(patchOf("b.ts", "b1"));
    turn(1, false);
    act(() => refresh()?.click());
    act(() => refresh()?.click());
    expect(lists).toHaveLength(2);
    expect([names(), status(), inserted(0)]).toEqual([["a.ts", "b.ts", "c.ts"], "main3 dosya+3−3", "a1"]);
    await lists[1]?.settle(tree([file("a.ts", { added: 2 }), file("b.ts")]));
    expect([names(), status(), inserted(0)]).toEqual([["a.ts", "b.ts"], "main2 dosya+3−2", "a1"]);
    expect(patches.map(({ path }) => path)).toEqual(["a.ts", "b.ts", "a.ts"]);
    await patches[2]?.wait.settle(patchOf("a.ts", "a2"));
    expect(inserted(0)).toBe("a2");
    turn(1, true);
    expect(folds()[1]?.querySelector(".changes")).toBeNull();
    await patches[3]?.wait.settle(patchOf("b.ts", "b2"));
    expect(inserted(1)).toBe("b2");
    act(() => refresh()?.click());
    await lists[2]?.settle(tree([file("a.ts"), file("b.ts")]));
    act(() => refresh()?.click());
    await lists[3]?.settle(tree([file("a.ts"), file("b.ts")]));
    await patches[6]?.wait.settle(patchOf("a.ts", "a4"));
    await patches[4]?.wait.settle(patchOf("a.ts", "a3"));
    expect(inserted(0)).toBe("a4");
  });

  test("says when there is nothing to list, and how many files are left out", async () => {
    await shown([]);
    expect([status(), dialog()?.querySelector(".changes-files")]).toEqual([
      "mainBu klasörde son commit'ten beri değişiklik yok.",
      null,
    ]);
    act(() => root?.unmount());
    const { port, lists } = desk();
    mount(port, "en");
    await lists[0]?.settle(NO_GIT);
    expect(status()).toBe("There is no git repository in this folder or right below it.");
    act(() => root?.unmount());
    await shown([], { more: 30 }, "en");
    expect([status(), notes()]).toEqual(["main30 files", ["Files not listed: 30"]]);
    act(() => root?.unmount());
    await shown([file("a.ts")], { more: 41, branch: null }, "en");
    expect([status(), notes()]).toEqual(["42 files", ["Files not listed: 41"]]);
    act(() => root?.unmount());
    await shown([file("a.ts")], {}, "en");
    expect([status(), notes()]).toEqual(["main1 file+1−1", []]);
  });

  test("folders with a repository of their own are named, also when nothing else changed", async () => {
    await shown([], { inner: ["lib/one", "two"] });
    expect([status(), folds(), notes()]).toEqual([
      "mainBu klasörde son commit'ten beri değişiklik yok.",
      [],
      ["Kendi git deposu olan klasörlere bakılmaz: lib/one, two"],
    ]);
    act(() => root?.unmount());
    const many = Array.from({ length: 20 }, (_, index) => `f${index}`);
    await shown([file("a.ts")], { inner: many, more: 3 }, "en");
    expect(notes()).toEqual([
      "Files not listed: 3",
      `Folders with a repository of their own are not looked into: ${many.join(", ")}, …`,
    ]);
  });

  test("a name is drawn with every sign in it that would hide or turn something", async () => {
    const odd = "çok\u202eiş/a\nb\t\u202egnp.exe";
    const { patches } = await shown([file(odd, { state: "renamed", from: "eski\u0007.exe" })], {
      branch: "fix\u202egnp",
      inner: ["i\u202eç"],
    });
    const drawn = "a␊b␉\ufffdgnp.exe";
    expect([names(), folders()]).toEqual([[drawn], ["çok\ufffdiş"]]);
    expect(folds()[0]?.querySelector("summary > code")?.textContent).toBe("eski adı eski␇.exe");
    expect(dialog()?.querySelector(".changes-branch")?.textContent).toBe("fix\ufffdgnp");
    expect(notes()[0]).toEndWith(": i\ufffdç");
    turn(0, true);
    expect(patches.map(({ path, from }) => [path, from])).toEqual([[odd, "eski\u0007.exe"]]);
    await patches[0]?.wait.settle(patchOf("x", "x"));
    expect(folds()[0]?.querySelector(".changes")?.getAttribute("aria-label")).toBe(
      `Değişiklikler: çok\ufffdiş/${drawn}`,
    );
  });

  test("a file without lines to show says why", async () => {
    const { patches } = await shown(["p.png", "run.sh", "long.ts", "min.js"].map((path) => file(path)));
    const lines = Array.from({ length: 2100 }, (_, index) => `+${index}`).join("\n");
    const answers: Partial<FilePatch>[] = [
      { patch: "Binary files a/p.png and b/p.png differ\n", binary: true },
      { patch: "diff --git a/run.sh b/run.sh\nold mode 100644\nnew mode 100755\n" },
      { patch: `@@ -0,0 +1,9999 @@\n${lines}\n`, cut: true },
      { patch: "diff --git a/min.js b/min.js\n", cut: true },
    ];
    for (const [index, answer] of answers.entries()) {
      turn(index, true);
      await patches[index]?.wait.settle(patchOf("x", "x", answer));
    }
    const long = "Değişiklik çok uzun, tamamı gösterilmiyor.";
    expect(folds().map((fold) => [...fold.querySelectorAll("p")].map((note) => note.textContent))).toEqual([
      ["Gösterilecek satır yok: bu bir metin dosyası değil ya da çok büyük."],
      ["Değişen satır yok."],
      [long],
      [long],
    ]);
    expect(folds().map((fold) => fold.querySelector(".changes") !== null)).toEqual([
      false,
      false,
      true,
      false,
    ]);
  });

  test("several repositories are listed one below the other, with what is staged and what clashes apart", async () => {
    const { port, lists, patches } = desk();
    mount(port);
    await lists[0]?.settle({
      folder: "projects",
      more: 2,
      repos: [
        repo("", [file("README.md")]),
        repo("api", [
          file("app/clash.py", { part: "merge", state: "conflict" }),
          file("README.md", { part: "staged", added: 4 }),
          file("new.py", { part: "staged", state: "added" }),
          file("app/work.py"),
        ]),
        repo("site", []),
        repo("infra", [], { branch: null, problem: { problem: "git_slow", params: { machine: "dev box" } } }),
      ],
    });
    expect(status()).toBe("6 depo5 dosya+8−5");
    const sections = () =>
      [...document.body.querySelectorAll(".changes-repo")].map((section) => [
        section.querySelector("h3")?.textContent,
        [...section.querySelectorAll("h4")].map((part) => part.textContent),
        [...section.querySelectorAll(".fold b")].map((name) => name.textContent),
      ]);
    expect(sections()).toEqual([
      ["projectsmain1", [], ["README.md"]],
      [
        "apimain4",
        ["Çakışanlar1", "Commit'e hazır2", "Değişenler1"],
        ["clash.py", "new.py", "README.md", "work.py"],
      ],
      ["sitemain", [], []],
      ["infra", [], []],
    ]);
    expect(notes()).toHaveLength(2);
    expect(notes()[0]).not.toBe("");
    expect(notes()[1]).toBe("Listede olmayan depo: 2");
    turn(0, true);
    turn(3, true);
    expect(patches.map(({ repo, path }) => [repo, path])).toEqual([
      ["", "README.md"],
      ["api", "README.md"],
    ]);
    await patches[1]?.wait.settle(patchOf("README.md", "from api"));
    await patches[0]?.wait.settle(patchOf("README.md", "from the top"));
    expect([inserted(0), inserted(3), counts()[0], counts()[3]]).toEqual([
      "from the top",
      "from api",
      "+1−1",
      "+1−1",
    ]);
    const fold = document.body.querySelectorAll<HTMLButtonElement>("h3 button")[1];
    act(() => fold?.click());
    expect([fold?.getAttribute("aria-expanded"), sections()[1]?.[2]]).toEqual(["false", []]);
    act(() => fold?.click());
    const press = (name: string) =>
      act(() =>
        [...document.body.querySelectorAll<HTMLButtonElement>(".changes-row > button")]
          .filter(({ textContent }) => textContent?.startsWith(name))
          .at(-1)
          ?.click(),
      );
    press("app");
    expect(sections()[1]?.[2]).toEqual(["clash.py", "new.py", "README.md"]);
    press("Commit'e hazır");
    expect(sections()[1]?.[2]).toEqual(["clash.py"]);
    press("Commit'e hazır");
    press("app");
    expect(sections()[1]?.[2]).toHaveLength(4);
  });

  test("a list that cannot be read tells why, and what was there stays", async () => {
    const { port, lists } = desk();
    mount(port);
    await lists[0]?.settle(away());
    expect(dialog()?.querySelector("[role=alert]")?.textContent).toContain("Makineye ulaşılamıyor.");
    expect(dialog()?.textContent).not.toContain("ETIMEDOUT");
    act(() => refresh()?.click());
    await lists[1]?.settle(tree([file("a.ts")]));
    expect([names(), dialog()?.querySelector("[role=alert]")]).toEqual([["a.ts"], null]);
    act(() => refresh()?.click());
    await lists[2]?.settle(away());
    expect(names()).toEqual(["a.ts"]);
    expect(dialog()?.querySelector("[role=alert]")?.textContent).toContain("Makineye ulaşılamıyor.");
  });

  test("a patch that cannot be read tells why and is asked for again when the row is opened again", async () => {
    const { patches } = await shown([file("a.ts")]);
    turn(0, true);
    await patches[0]?.wait.settle(away());
    expect(folds()[0]?.querySelector("[role=alert]")?.textContent).toContain("Makineye ulaşılamıyor.");
    turn(0, false);
    turn(0, true);
    expect([patches.length, folds()[0]?.querySelector("[role=alert]")]).toEqual([2, null]);
    await patches[1]?.wait.settle(patchOf("a.ts", "new"));
    expect(inserted(0)).toBe("new");
  });

  test("nothing is on screen until the answer is there; a slow one shows a waiting sign", async () => {
    const { port, lists } = desk();
    mount(port);
    await settleKit();
    expect(dialog()).toBeNull();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 620));
    });
    expect(dialog()?.querySelector(".changes-top .spin")).not.toBeNull();
    await lists[0]?.settle(tree([file("a.ts")]));
    expect([names(), dialog()?.querySelector(".changes-top .spin") !== null]).toEqual([[], true]);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 520));
    });
    expect([names(), dialog()?.querySelector(".changes-top .spin")]).toEqual([["a.ts"], null]);
  });

  test("closes with its button", async () => {
    const { port, lists } = desk();
    let closed = 0;
    mount(port, "en", () => {
      closed += 1;
    });
    await lists[0]?.settle(tree([]));
    await settleKit(() => dialog()?.querySelector<HTMLButtonElement>('button[aria-label="Close"]')?.click());
    expect(closed).toBe(1);
  });

  test("every text is there in both languages with the same gaps", () => {
    const { en, tr } = CHANGES_PANEL_STRINGS;
    const gaps = (texts: Readonly<Record<string, string>>) =>
      Object.entries(texts).map(([key, text]) => [key, (text.match(/\{\w+\}/g) ?? []).sort()]);
    expect(gaps(tr)).toEqual(gaps(en));
    expect(Object.keys(en).every((key) => /^chat\.(?:worktree|diff)\./.test(key))).toBe(true);
  });
});
