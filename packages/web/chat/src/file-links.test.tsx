import { afterEach, describe, expect, test } from "bun:test";
import type { FileRef } from "@apex-hub/core-transcript";
import { createI18n, LOCALES } from "@apex-hub/web-kit";
import { settleKit } from "@apex-hub/web-kit/testing";
import { act, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { FileMenu } from "./file-links";
import { LinkedText } from "./linked-text";
import { Markdown, renderDocument, renderMarkdown } from "./markdown";
import { CHAT_STRINGS } from "./strings";

let root: Root | null = null;

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
});

const i18n = createI18n("tr");
for (const locale of LOCALES) {
  i18n.add("chat", locale, CHAT_STRINGS[locale]);
}

const inside = (html: string): HTMLElement => {
  const box = document.createElement("div");
  box.innerHTML = html;
  return box;
};
const refs = (html: string): [string | undefined, string | undefined, string][] =>
  [...inside(html).querySelectorAll<HTMLElement>("[data-path]")].map((element) => [
    element.dataset.path,
    element.dataset.line,
    element.tagName,
  ]);

describe("Claude's text", () => {
  test("a path in backticks and a link to a file are marked, commands and names are not", () => {
    const html = renderMarkdown(
      "Dosya: `/home/dev/ödeme planı.md`, `src/cart/total.ts:42` ve `git add a.py`, `total`.\n\n[plan](docs/plan.md#L7) [`total.ts`](/srv/shop/src/total.ts) ![çizim](/srv/shop/çizim.png)",
    );
    expect(refs(html)).toEqual([
      ["/home/dev/ödeme planı.md", undefined, "CODE"],
      ["src/cart/total.ts", "42", "CODE"],
      ["docs/plan.md", "7", "A"],
      ["/srv/shop/src/total.ts", undefined, "A"],
      ["/srv/shop/çizim.png", undefined, "A"],
    ]);
    expect(html).toContain("<code>git add a.py</code>");
    expect(html).toContain("<code>total.ts</code>");
    expect(html).not.toContain("href=");
  });

  test("a path cannot break out of its mark", () => {
    const html = renderMarkdown('[x](<a"onclick="alert(1)" b.md>) `/tmp/a"b.md`');
    expect(inside(html).querySelector("[onclick]")).toBeNull();
    expect(refs(html)).toEqual([['a"onclick="alert(1)" b.md', undefined, "A"]]);
  });

  test("an address in backticks is a link, and a Turkish suffix stays outside of a bare one", () => {
    const links = (text: string): string[] =>
      [...inside(renderMarkdown(text)).querySelectorAll("a")].map((a) => a.getAttribute("href") ?? "");
    expect(links("Aç: `https://example.com/a?b=1&c=2`")).toEqual(["https://example.com/a?b=1&c=2"]);
    expect(links("https://dev.example.com'te ve https://example.com/x’den, sonra")).toEqual([
      "https://dev.example.com",
      "https://example.com/x",
    ]);
    expect(links("**https://example.com'da**")).toEqual(["https://example.com"]);
    expect(links("https://en.wikipedia.org/wiki/Murphy's_law")).toHaveLength(1);
    expect(inside(renderMarkdown("https://a.example'ye bak")).textContent?.trim()).toBe(
      "https://a.example'ye bak",
    );
    expect(links("`https://example.com yeni`")).toEqual([]);
  });

  test("its single line breaks stay in the chat, and a document flows", () => {
    expect(renderMarkdown("**Durum:** iyi\n**Sonra:** test")).toContain("<br");
    expect(renderDocument("bir satır\nöbür satır")).not.toContain("<br");
  });
});

test("addresses in the person's own message are links, and its text stays as it was written", () => {
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  const text =
    "Bak: https://example.com/a_(b), (https://example.com/c)! https://dev.example.com'te\nhttp:// boş <b>x</b>";
  act(() => root?.render(<LinkedText text={text} />));
  expect(host.textContent).toBe(text);
  expect([...host.querySelectorAll("a")].map((a) => [a.getAttribute("href"), a.rel])).toEqual([
    ["https://example.com/a_(b)", "noopener noreferrer"],
    ["https://example.com/c", "noopener noreferrer"],
    ["https://dev.example.com", "noopener noreferrer"],
  ]);
});

test("an endless address does not hold the page up", () => {
  const host = document.createElement("div");
  root = createRoot(host);
  const started = performance.now();
  const text = `https://a${")".repeat(7000)} https://b${")".repeat(90_000)} https://example.com/a?b=[1]].`;
  act(() => root?.render(<LinkedText text={text} />));
  expect(host.textContent).toBe(text);
  expect([...host.querySelectorAll("a")].map((a) => a.getAttribute("href"))).toEqual([
    "https://a",
    "https://example.com/a?b=[1]",
  ]);
  renderDocument("https://!".repeat(20_000));
  expect(performance.now() - started).toBeLessThan(3000);
});

const done: string[] = [];
const say =
  (what: string) =>
  ({ path, line }: FileRef): void => {
    done.push(`${what} ${path} ${line}`);
  };
const actions = { view: say("view"), download: say("download") };

function Page() {
  const box = useRef<HTMLDivElement>(null);
  return (
    <>
      <FileMenu i18n={i18n} box={box} actions={actions} />
      <div ref={box}>
        <Markdown text={"Hazır: `/srv/shop/plan.md:3`, `ls`"} />
        <details>
          <summary>
            Write <code data-path="/srv/shop/new.md">new.md</code>
          </summary>
        </details>
      </div>
    </>
  );
}

describe("the menu of a file", () => {
  const mount = (): HTMLElement => {
    done.length = 0;
    const host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    act(() => root?.render(<Page />));
    return host;
  };
  const items = () => [...document.body.querySelectorAll<HTMLElement>(".menu-item")];
  const pick = (label: string) =>
    settleKit(() =>
      items()
        .find((item) => item.textContent === label)
        ?.click(),
    );

  test("offers to see the file, to get it and to copy its path", async () => {
    const copied: string[] = [];
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: async (value: string) => void copied.push(value) },
    });
    const host = mount();
    const path = host.querySelector<HTMLElement>("code[data-path]");
    await settleKit(() => path?.click());
    expect(document.body.querySelector(".menu-title")?.textContent).toBe("plan.md");
    expect(items().map((item) => item.textContent)).toEqual(["Görüntüle", "İndir", "Yolu kopyala"]);
    await pick("Görüntüle");
    await settleKit(() => path?.click());
    await pick("İndir");
    await settleKit(() => path?.click());
    await pick("Yolu kopyala");
    expect(done).toEqual(["view /srv/shop/plan.md 3", "download /srv/shop/plan.md 3"]);
    expect(copied).toEqual(["/srv/shop/plan.md"]);
    expect(items()).toEqual([]);
  });

  test("opens from the keyboard, not from other code, and does not unfold the row it stands on", async () => {
    const host = mount();
    const [path, plain] = host.querySelectorAll<HTMLElement>(".typeset code");
    await settleKit(() => plain?.click());
    expect(items()).toHaveLength(0);
    await settleKit(() =>
      path?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })),
    );
    expect(items()).toHaveLength(3);
    await pick("Görüntüle");
    const click = new MouseEvent("click", { bubbles: true, cancelable: true });
    await settleKit(() => host.querySelector("summary code")?.dispatchEvent(click));
    expect(click.defaultPrevented).toBe(true);
    expect(document.body.querySelector(".menu-title")?.textContent).toBe("new.md");
    await pick("İndir");
    await settleKit(() =>
      path?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, ctrlKey: true })),
    );
    expect(items()).toHaveLength(0);
    expect(done).toEqual(["view /srv/shop/plan.md 3", "download /srv/shop/new.md null"]);
  });
});
