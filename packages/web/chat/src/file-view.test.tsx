import { afterEach, describe, expect, test } from "bun:test";
import type { FileRef } from "@apex-hub/core-transcript";
import { HubError, type MachineFileView, refuse } from "@apex-hub/protocol";
import { createI18n, LOCALES, problemCatalog } from "@apex-hub/web-kit";
import { settleKit } from "@apex-hub/web-kit/testing";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { FileView } from "./file-view";
import { FILE_VIEW_STRINGS } from "./file-view-strings";
import { CHAT_STRINGS } from "./strings";

let root: Root | null = null;

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
});

const i18n = createI18n("tr");
for (const locale of LOCALES) {
  i18n.add("chat", locale, { ...CHAT_STRINGS[locale], ...FILE_VIEW_STRINGS[locale] });
  i18n.add("problem", locale, problemCatalog({ file_not_there: ["{path} yok.", "Claude'a sor."] }));
}

const ID = "11111111-2222-4333-8444-555555555555";

const viewOf = (path: string, some: Partial<MachineFileView> = {}): MachineFileView => {
  const text = some.text ?? "";
  return {
    id: ID,
    path,
    name: path.slice(path.lastIndexOf("/") + 1),
    size: text.length,
    kind: "text",
    text,
    cut: false,
    ...some,
  };
};

function open(
  files: Readonly<Record<string, MachineFileView | HubError>>,
  file: FileRef,
  wait?: Promise<void>,
  onClose: () => void = () => undefined,
) {
  const looked: string[] = [];
  const downloaded: string[] = [];
  const port = {
    async look(path: string): Promise<MachineFileView> {
      looked.push(path);
      await wait;
      const found = files[path] ?? refuse("file_not_there", { path, machine: "box", user: "dev" });
      if (found instanceof HubError) {
        throw found;
      }
      return found;
    },
    async download(path: string): Promise<void> {
      downloaded.push(path);
    },
  };
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() => root?.render(<FileView i18n={i18n} port={port} file={file} onClose={onClose} />));
  return { looked, downloaded };
}

const dialog = () => document.body.querySelector<HTMLElement>(".file-view");
const title = () => dialog()?.querySelector("h2")?.textContent;
const at = (path: string, line: number | null = null): FileRef => ({ path, line });

describe("the file viewer", () => {
  test("shows a document as it reads and, on request, its source; it can be downloaded", async () => {
    const path = "/srv/shop/docs/plan.md";
    const { downloaded } = open(
      { [path]: viewOf(path, { text: "giriş\n\n# Plan\n\nbir\niki\n" }) },
      at(path),
    );
    expect(dialog()).toBeNull();
    await settleKit();
    expect(title()).toBe("plan.md");
    expect(dialog()?.querySelector(".fv-folder")?.textContent).toBe("/srv/shop/docs");
    expect(dialog()?.querySelector(".typeset h1")?.textContent).toBe("Plan");
    const source = [...(dialog()?.querySelectorAll<HTMLElement>(".seg-opt") ?? [])].find(
      ({ textContent }) => textContent === "Kaynak",
    );
    await settleKit(() => source?.click());
    expect(dialog()?.querySelectorAll(".fv-line")).toHaveLength(6);
    expect(dialog()?.querySelector(".fv-lines code")?.textContent).toBe("giriş\n\n# Plan\n\nbir\niki\n");
    await settleKit(() =>
      [...(dialog()?.querySelectorAll<HTMLElement>("button") ?? [])]
        .find(({ textContent }) => textContent === "İndir")
        ?.click(),
    );
    expect(downloaded).toEqual([path]);
  });

  test("a line that was named is marked in the source, one beyond the end is not", async () => {
    const path = "/srv/shop/README.md";
    const files = { [path]: viewOf(path, { text: "a\nb\nc" }) };
    open(files, at(path, 2));
    await settleKit();
    expect([...(dialog()?.querySelectorAll("[data-hit]") ?? [])].map((row) => row.textContent)).toEqual([
      "b\n",
    ]);
    act(() => root?.unmount());
    open(files, at(path, 9));
    await settleKit();
    expect(dialog()?.querySelector(".fv-lines")).not.toBeNull();
    expect(dialog()?.querySelector("[data-hit]")).toBeNull();
  });

  test("a file of very many lines stays light, and its line is marked too", async () => {
    const text = "x\n".repeat(12_000);
    open({ "/a.log": viewOf("/a.log", { text }) }, at("/a.log", 11_000));
    await settleKit();
    expect(dialog()?.querySelectorAll("span")?.length).toBeLessThan(20);
    expect(dialog()?.querySelector(".fv-numbers")?.textContent?.endsWith("\n12000")).toBe(true);
    expect(dialog()?.querySelector<HTMLElement>(".fv-hit")?.style.top).toBe("calc(10999 * 1lh)");
  });

  test("the text has the focus at once, so its keys scroll it and Escape closes the window", async () => {
    let closed = 0;
    const files = { "/a.txt": viewOf("/a.txt", { text: "x" }) };
    open(files, at("/a.txt"), undefined, () => {
      closed += 1;
    });
    await settleKit();
    const text = dialog()?.querySelector(".fv-body");
    expect(document.activeElement === text).toBe(true);
    await settleKit(() =>
      text?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })),
    );
    expect(closed).toBe(1);
  });

  test("pictures, empty files, other files and cut ones each say what they are", async () => {
    const seen = async (some: Partial<MachineFileView>): Promise<HTMLElement | null> => {
      act(() => root?.unmount());
      open({ "/a.x": viewOf("/a.x", some) }, at("/a.x"));
      await settleKit();
      return dialog();
    };
    const picture = (await seen({ kind: "image", size: 10 }))?.querySelector("img");
    expect([picture?.getAttribute("src"), picture?.alt]).toEqual([`/api/file/files/${ID}`, "a.x"]);
    expect((await seen({ kind: "empty" }))?.textContent).toContain("Bu dosya boş.");
    expect((await seen({ kind: "binary", size: 9 }))?.textContent).toContain("önizlemesi yok");
    const cut = await seen({ text: "<script>alert(1)</script>", cut: true });
    expect(cut?.textContent).toContain("Yalnız ilk 512 KB gösteriliyor.");
    expect(cut?.querySelector("script")).toBeNull();
    expect(cut?.querySelector(".fv-folder")?.textContent).toBe("/");
  });

  test("a link inside a document leads to its neighbour, and a refusal is told in words", async () => {
    const path = "/srv/shop/docs/plan.md";
    const next = "/srv/shop/docs/../src/total.ts";
    const { looked } = open(
      {
        [path]: viewOf(path, { text: "[kod](../src/total.ts:2) ve `src/none.ts`" }),
        [next]: viewOf("/srv/shop/src/total.ts", { text: "1\n2\n3" }),
        "src/none.ts": refuse("file_not_there", { path: "src/none.ts", machine: "box", user: "dev" }),
      },
      at(path),
    );
    await settleKit();
    await settleKit(() => dialog()?.querySelector<HTMLElement>("code[data-path]")?.click());
    expect(dialog()?.querySelector(".problem")?.textContent).toBe("src/none.ts yok.Claude'a sor.");
    expect(title()).toBe("none.ts");
    act(() => root?.unmount());
    open({ [path]: viewOf(path, { text: "[kod](../src/total.ts:2)" }), [next]: viewOf(next) }, at(path));
    await settleKit();
    await settleKit(() => dialog()?.querySelector<HTMLElement>("a[data-path]")?.click());
    expect(title()).toBe("total.ts");
    expect(looked).toEqual([path, "src/none.ts"]);
  });

  test("a slow machine gets a sign after a moment, a quick one none", async () => {
    let answer: () => void = () => undefined;
    const wait = new Promise<void>((resolve) => {
      answer = resolve;
    });
    open({ "/a.txt": viewOf("/a.txt", { text: "x" }) }, at("/a.txt"), wait);
    await settleKit();
    expect(dialog()).toBeNull();
    await act(async () => {
      await Bun.sleep(650);
    });
    expect(dialog()?.querySelector("[role=status]")?.textContent).toBe("Dosya açılıyor…");
    await act(async () => {
      answer();
      await Bun.sleep(600);
    });
    expect(dialog()?.querySelector("[role=status]")).toBeNull();
    expect(dialog()?.querySelector(".fv-lines code")?.textContent).toBe("x\n");
  });
});
