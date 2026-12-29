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
  test("gives the keys back to the name that opened it", async () => {
    const opener = document.createElement("button");
    document.body.append(opener);
    opener.focus();
    open({ "/srv/a.md": viewOf("/srv/a.md", { text: "# Plan" }) }, at("/srv/a.md"));
    await settleKit(() => undefined);
    await act(() => Bun.sleep(40));
    expect(dialog()?.contains(document.activeElement)).toBe(true);
    await settleKit(() => root?.render(null));
    await act(() => Bun.sleep(40));
    expect(document.activeElement).toBe(opener);
  });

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

  test("a film and a sound play in place, and take the focus so that the space bar works", async () => {
    for (const kind of ["video", "audio"] as const) {
      open({ "/a.x": viewOf("/a.x", { kind, size: 10 }) }, at("/a.x"));
      await settleKit();
      const player = dialog()?.querySelector<HTMLMediaElement>(".fv-player");
      expect(player?.tagName).toBe(kind.toUpperCase());
      expect(player?.getAttribute("src")).toBe(`/api/file/files/${ID}`);
      expect([player?.controls, player?.getAttribute("aria-label")]).toEqual([true, "a.x"]);
      expect(document.activeElement === player).toBe(true);
      act(() => root?.unmount());
      expect(player?.hasAttribute("src")).toBe(false);
    }
  });

  test("what the browser cannot play says so, and a film that stopped goes on from its place", async () => {
    const film = viewOf("/a.mp4", { kind: "video", size: 10 });
    const files = { "/a.mp4": film };
    const { looked } = open(files, at("/a.mp4"));
    await settleKit();
    const player = () => dialog()?.querySelector<HTMLMediaElement>(".fv-player");
    const fail = (readyState: number, currentTime: number): Promise<void> => {
      const element = player();
      Object.defineProperty(element, "readyState", { value: readyState, configurable: true });
      Object.defineProperty(element, "currentTime", { value: currentTime, configurable: true });
      return settleKit(() => element?.dispatchEvent(new Event("error")));
    };
    await fail(2, 41);
    expect(dialog()?.querySelector(".fv-none")?.textContent).toBe("Dosyanın devamı gelmedi.Tekrar dene");
    expect(document.activeElement === dialog()?.querySelector(".fv-body")).toBe(true);
    files["/a.mp4"] = { ...film, id: ID.replace("1", "2") };
    await settleKit(() => dialog()?.querySelector<HTMLElement>(".fv-none button")?.click());
    expect(looked).toEqual(["/a.mp4", "/a.mp4"]);
    const next = player();
    const places: number[] = [];
    Object.defineProperty(next, "currentTime", { set: (at: number) => places.push(at), configurable: true });
    await settleKit(() => next?.dispatchEvent(new Event("loadedmetadata")));
    expect(places).toEqual([41]);
    act(() => root?.unmount());
    open({ "/a.avi": viewOf("/a.avi", { kind: "video", size: 10 }) }, at("/a.avi"));
    await settleKit();
    await fail(0, 0);
    expect(dialog()?.querySelector(".fv-none")?.textContent).toContain("Tarayıcın bu dosyayı gösteremedi.");
    expect(dialog()?.querySelector(".fv-none button")).toBeNull();
  });

  test("a drawing is shown as a picture that runs nothing, and as its source on request", async () => {
    const text = '<svg xmlns="http://www.w3.org/2000/svg"><script>alert("ş")</script></svg>';
    open({ "/a.svg": viewOf("/a.svg", { text }) }, at("/a.svg"));
    await settleKit();
    const picture = dialog()?.querySelector("img");
    expect(picture?.getAttribute("src")).toBe(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(text)}`);
    expect(dialog()?.querySelector(".fv-body script, .fv-body svg")).toBeNull();
    const ways = [...(dialog()?.querySelectorAll<HTMLElement>(".seg-opt") ?? [])];
    expect(ways.map(({ textContent }) => textContent)).toEqual(["Resim", "Kaynak"]);
    await settleKit(() => ways[1]?.click());
    expect(dialog()?.querySelector(".fv-lines code")?.textContent).toBe(`${text}\n`);
    act(() => root?.unmount());
    open({ "/a.svg": viewOf("/a.svg", { text, cut: true }) }, at("/a.svg"));
    await settleKit();
    expect([dialog()?.querySelector("img"), dialog()?.querySelector(".seg-opt")]).toEqual([null, null]);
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
