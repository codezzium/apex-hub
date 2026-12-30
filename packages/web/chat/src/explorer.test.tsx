import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { ChangedFile, MachineFileView, SessionItem, Workspace } from "@apex-hub/protocol";
import type { Commit, CommitLog, Listing } from "@apex-hub/protocol/explorer";
import { createI18n, LOCALES } from "@apex-hub/web-kit";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { ChangesDock } from "./changes-dock";
import { CHANGES_PANEL_STRINGS } from "./changes-panel-strings";
import { EXPLORER_STRINGS } from "./explorer-strings";
import { loadIcons } from "./file-icons";
import { FILE_VIEW_STRINGS } from "./file-view-strings";
import type { SidePort } from "./side-port";
import { sidePortOf } from "./side-testing";
import type { KeptChanges } from "./side-views";
import { CHAT_STRINGS } from "./strings";

await loadIcons();

let root: Root | null = null;

beforeEach(() => localStorage.setItem("apex.side.v1", "files"));
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
  localStorage.clear();
});

const i18n = createI18n("tr");
for (const l of LOCALES) {
  i18n.add("chat", l, {
    ...CHAT_STRINGS[l],
    ...CHANGES_PANEL_STRINGS[l],
    ...FILE_VIEW_STRINGS[l],
    ...EXPLORER_STRINGS[l],
  });
}

const changed = (path: string, state: ChangedFile["state"] = "modified"): ChangedFile => ({
  path,
  from: null,
  state,
  part: "work",
  added: 1,
  removed: 1,
});
const treeOf = (files: readonly ChangedFile[], names: readonly string[] = [""]): Workspace => ({
  folder: "shop",
  more: 0,
  repos: names.map((name) => ({
    name,
    branch: "main",
    files: [...files],
    more: 0,
    inner: [],
    problem: null,
  })),
});
const listed = (folder: string, ...names: readonly string[]): Listing => ({
  folder,
  state: "ok",
  more: 0,
  entries: names.map((name) => ({
    name: name.replace("/", ""),
    kind: name.endsWith("/") ? "folder" : "file",
    link: false,
    ignored: false,
  })),
});
const textView = (path: string, text: string): MachineFileView => ({
  id: "11111111-2222-4333-8444-555555555555",
  path,
  name: path.slice(path.lastIndexOf("/") + 1),
  size: text.length,
  kind: "text",
  text,
  cut: false,
});
const hash = (at: number): string => String(at).padStart(40, "a");
const commit = (at: number, some: Partial<Commit> = {}): Commit => ({
  hash: hash(at),
  parents: 1,
  author: "Dev",
  at: Date.now() - at * 3_600_000,
  refs: [],
  subject: `Commit ${at}`,
  ...some,
});
const logOf = (commits: readonly Commit[], more = false): CommitLog => ({
  branch: "main",
  ahead: 2,
  behind: 0,
  commits: [...commits],
  more,
});
const turn = (seq: number): SessionItem => ({
  seq,
  ts: seq,
  runId: "r1",
  stream: "out",
  kind: "result",
  subtype: null,
  lane: "main",
  visible: true,
  opId: null,
  payload: "{}",
});

const kept = new Map<string, KeptChanges>();

function draw(port: SidePort, items: readonly SessionItem[] = [], sessionId = "a"): Promise<void> {
  if (root === null) {
    kept.clear();
    document.body.innerHTML =
      '<main class="workspace-main"><div class="chat"><textarea></textarea></div></main><div id="side"></div>';
    root = createRoot(document.querySelector("#side") ?? document.body);
  }
  return act(async () => {
    root?.render(
      <ChangesDock
        key="shop"
        i18n={i18n}
        port={port}
        sessionId={sessionId}
        cwd="/srv/shop"
        place="shop"
        kept={kept}
        items={items}
        paint={async () => null}
        onClose={() => undefined}
      />,
    );
    await Bun.sleep(5);
  });
}

const names = (): (string | null)[] =>
  [...document.querySelectorAll(".xp-files .changes-name")].map((name) => name.textContent);
const line = (name: string): HTMLElement | undefined =>
  [...document.querySelectorAll<HTMLElement>(".changes-line")].find(
    (one) => (one.querySelector(".changes-name, b")?.textContent ?? "") === name,
  );
const press = (element: Element | null | undefined): Promise<void> =>
  act(async () => {
    (element as HTMLElement | null | undefined)?.click();
    await Bun.sleep(10);
  });
const tab = (name: string): Promise<void> => press(document.querySelector(`[data-side="${name}"]`));
const view = (): Element | null => document.querySelector(".diff-view");

describe("the files beside the chat", () => {
  const folders: Readonly<Record<string, Listing>> = {
    "": listed("", "src/", "README.md"),
    src: listed("src", "cart/", "app.ts"),
    "src/cart": listed("src/cart", "total.ts"),
  };
  const port = (some: Partial<SidePort> = {}) => {
    const asked: string[] = [];
    const made = sidePortOf({
      list: async () => treeOf([changed("src/app.ts")]),
      listing: async (wanted) => {
        asked.push(wanted.join(","));
        return wanted.flatMap((folder) => folders[folder] ?? []);
      },
      ...some,
    });
    return { asked, made };
  };

  test("open folder by folder, and each folder is asked for when it is opened", async () => {
    const { asked, made } = port();
    await draw(made);
    expect(names()).toEqual(["src", "README.md"]);
    await press(line("src"));
    await press(line("cart"));
    expect(names()).toEqual(["src", "cart", "total.ts", "app.ts", "README.md"]);
    expect(asked).toEqual(["", "src", "src/cart"]);
    expect(
      [line("src"), line("app.ts")].map((one) =>
        one?.querySelector(".changes-name")?.getAttribute("data-state"),
      ),
    ).toEqual(["modified", "modified"]);
    await press(line("src"));
    expect(names()).toEqual(["src", "README.md"]);
    await press(document.querySelector(".xp-bar button"));
    expect(line("src")?.getAttribute("aria-expanded")).toBe("false");
  });

  test("stay as they are in another session of the folder and after another tab, and are read again after a turn", async () => {
    const { asked, made } = port();
    await draw(made, [turn(1)]);
    await press(line("src"));
    const row = line("app.ts");
    await draw(made, [turn(1)], "b");
    expect([line("app.ts") === row, asked]).toEqual([true, ["", "src"]]);
    await tab("changes");
    expect(names()).toEqual([]);
    expect(localStorage.getItem("apex.side.v1")).toBe("changes");
    await tab("files");
    expect(names()).toEqual(["src", "cart", "app.ts", "README.md"]);
    expect(asked.at(-1)).toBe(",src");
  });

  test("a changed file opens over the chat with its changed lines marked, and a mark opens the change", async () => {
    const patches: (string | boolean)[] = [];
    const { made } = port({
      look: async (path) => textView(path, "one\nTWO\nthree\n"),
      patch: async ({ path, whole }) => {
        patches.push(path, whole);
        return { path, patch: "@@ -1,3 +1,3 @@\n one\n-two\n+TWO\n three\n", cut: false, binary: false };
      },
    });
    await draw(made);
    await press(line("src"));
    await press(line("app.ts"));
    expect(view()?.querySelector("h2")?.textContent).toContain("app.ts");
    expect(view()?.querySelector(".dv-code")?.textContent).toBe("one\nTWO\nthree\n");
    const marks = [...(view()?.querySelectorAll<HTMLElement>(".cv-mark") ?? [])];
    expect(marks.map(({ dataset, title }) => [dataset.tone, title])).toEqual([
      ["changed", "Değişen satırlar"],
    ]);
    expect(document.querySelector<HTMLElement>(".chat")?.inert).toBe(true);
    await press(marks[0]);
    expect(view()?.querySelector(".dv-change")?.textContent).toContain("TWO");
    expect(patches).toEqual(["src/app.ts", false, "src/app.ts", true]);
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true }));
    });
    expect([view(), document.querySelector<HTMLElement>(".chat")?.inert]).toEqual([null, false]);
  });

  test("a file that cannot be opened says why, and a folder without git still shows its files", async () => {
    const { made } = port({
      list: async () => treeOf([], []),
      look: () => Promise.reject(new Error("no")),
    });
    await draw(made);
    await press(line("README.md"));
    expect(view()?.querySelector("h2")?.textContent).toContain("README.md");
    expect(view()?.querySelector(".problem")).not.toBeNull();
    await tab("history");
    expect(document.querySelector(".git-log")?.textContent).toContain("git deposu yok");
  });

  test("the arrow keys walk the tree and open and close its folders", async () => {
    const { made } = port();
    await draw(made);
    for (const row of document.querySelectorAll<HTMLElement>(".changes-line")) {
      Object.defineProperty(row, "offsetParent", { value: document.body, configurable: true });
    }
    const key = (name: string): Promise<void> =>
      act(async () => {
        document.activeElement?.dispatchEvent(
          new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true }),
        );
        await Bun.sleep(10);
      });
    line("src")?.focus();
    await key("ArrowRight");
    expect(line("src")?.getAttribute("aria-expanded")).toBe("true");
    await key("ArrowLeft");
    expect(line("src")?.getAttribute("aria-expanded")).toBe("false");
    await key("ArrowDown");
    expect(document.activeElement === line("README.md")).toBe(true);
  });
});

describe("the git history beside the chat", () => {
  beforeEach(() => localStorage.setItem("apex.side.v1", "history"));
  const subjects = (): (string | null)[] =>
    [...document.querySelectorAll(".git-line > .changes-name")].map((name) => name.textContent);

  test("lists the commits with their branches, and a press shows message and files; a file opens its change", async () => {
    const asked: unknown[] = [];
    const made = sidePortOf({
      list: async () => treeOf([]),
      commits: async () =>
        logOf([
          commit(1, {
            refs: [
              { kind: "head", name: "main" },
              { kind: "remote", name: "origin/main" },
            ],
          }),
          commit(2, { parents: 2 }),
        ]),
      commit: async (repo, of) => {
        asked.push([repo, of]);
        return { message: "Commit 1\n\nWhy it was done", files: [changed("src/app.ts")], more: 0 };
      },
      patch: async (what) => {
        asked.push(what);
        return { path: what.path, patch: "@@ -1 +1 @@\n-a\n+b\n", cut: false, binary: false };
      },
    });
    await draw(made);
    expect(subjects()).toEqual(["Commit 1", "Commit 2"]);
    expect([...document.querySelectorAll(".git-ref")].map((ref) => ref.textContent)).toEqual([
      "main",
      "origin/main",
    ]);
    expect(document.querySelector(".git-count")?.textContent).toBe("2");
    await press(document.querySelector(".git-line"));
    expect(document.querySelector(".git-text")?.textContent).toBe("Why it was done");
    await press(line("app.ts"));
    expect(view()?.querySelector("header")?.textContent).toContain(hash(1).slice(0, 7));
    expect(view()?.querySelector(".dv-change")).not.toBeNull();
    expect(asked).toEqual([
      ["", hash(1)],
      { repo: "", path: "src/app.ts", from: null, whole: true, commit: hash(1) },
    ]);
  });

  test("older commits come after the first page and stay when a new one is made", async () => {
    let first = [commit(1), commit(2)];
    const skips: number[] = [];
    const made = sidePortOf({
      list: async () => treeOf([]),
      commits: async (_repo, skip) => {
        skips.push(skip);
        return skip === 0 ? logOf(first, true) : logOf([commit(3)]);
      },
    });
    await draw(made);
    await act(async () => {
      await Bun.sleep(20);
    });
    expect([subjects(), skips, document.querySelector(".git-more")]).toEqual([
      ["Commit 1", "Commit 2", "Commit 3"],
      [0, 2],
      null,
    ]);
    first = [commit(0), commit(1), commit(2)];
    await tab("files");
    await tab("history");
    expect(subjects()).toEqual(["Commit 0", "Commit 1", "Commit 2", "Commit 3"]);
  });

  test("with several repositories one is chosen, and only its commits are read", async () => {
    const repos: string[] = [];
    const made = sidePortOf({
      list: async () => treeOf([], ["api", "web"]),
      commits: async (repo) => {
        repos.push(repo);
        return logOf([commit(1, { subject: `In ${repo}` })]);
      },
    });
    await draw(made);
    expect([subjects(), repos]).toEqual([["In api"], ["api"]]);
    expect(document.querySelector(".git-repo")?.textContent).toContain("api");
  });
});
