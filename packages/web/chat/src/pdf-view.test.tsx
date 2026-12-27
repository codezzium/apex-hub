import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { createI18n, LOCALES } from "@apex-hub/web-kit";
import { settleKit } from "@apex-hub/web-kit/testing";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { FileTrouble } from "./file-trouble";
import { FILE_VIEW_STRINGS } from "./file-view-strings";
import { type OpenPdf, PdfView, scaleOf } from "./pdf-view";

const ROOM = 800;
const i18n = createI18n("tr");
for (const locale of LOCALES) {
  i18n.add("chat", locale, FILE_VIEW_STRINGS[locale]);
}

let root: Root | null = null;
let see: (numbers: readonly number[], seen: boolean) => void = () => undefined;
const kept = {
  observer: globalThis.IntersectionObserver,
  width: Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientWidth"),
};

class Watcher {
  constructor(tell: IntersectionObserverCallback) {
    const targets = this.targets;
    see = (numbers, isIntersecting) =>
      tell(
        targets
          .filter((target) => numbers.includes(Number(target.getAttribute("data-page"))))
          .map((target) => ({ target, isIntersecting }) as unknown as IntersectionObserverEntry),
        this as unknown as IntersectionObserver,
      );
  }
  readonly targets: Element[] = [];
  observe(target: Element): void {
    this.targets.push(target);
  }
  disconnect(): void {
    this.targets.length = 0;
  }
}

beforeAll(() => {
  globalThis.IntersectionObserver = Watcher as unknown as typeof IntersectionObserver;
  Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => ROOM });
});

afterAll(() => {
  globalThis.IntersectionObserver = kept.observer;
  if (kept.width === undefined) {
    Reflect.deleteProperty(HTMLElement.prototype, "clientWidth");
  } else {
    Object.defineProperty(HTMLElement.prototype, "clientWidth", kept.width);
  }
});

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
});

function show(count: number, trouble: FileTrouble | null = null) {
  const said: string[] = [];
  const open: OpenPdf = (url) => {
    said.push(`open ${url}`);
    return {
      done: Promise.resolve(
        trouble ?? {
          count,
          page: async (number) => ({
            width: number === 3 ? 1000 : 500,
            height: 700,
            draw(scale) {
              said.push(`draw ${number} at ${scale}`);
              const canvas = document.createElement("canvas");
              canvas.id = `${number}@${scale}`;
              return {
                canvas,
                text: document.createElement("div"),
                done: Promise.resolve(),
                stop: () => said.push(`stop ${number} at ${scale}`),
              };
            },
          }),
        },
      ),
      stop: () => said.push("close"),
    };
  };
  const load = async (): Promise<OpenPdf> => open;
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() =>
    root?.render(
      <PdfView i18n={i18n} name="plan.pdf" src="/f/1" onAgain={() => said.push("again")} load={load} />,
    ),
  );
  return { said, host };
}

const drawn = (host: HTMLElement): string[] => [...host.querySelectorAll("canvas")].map(({ id }) => id);

describe("a PDF", () => {
  test("its pages are drawn when they come near and dropped when they are far", async () => {
    const { said, host } = show(200);
    await settleKit();
    expect(host.querySelectorAll(".pdf-page")).toHaveLength(200);
    expect(host.querySelector(".fv-bar span")?.textContent).toBe("Sayfa 1 / 200");
    expect(drawn(host)).toEqual([]);
    await settleKit(() => see([1, 2], true));
    expect(drawn(host)).toEqual(["1@1.6", "2@1.6"]);
    await settleKit(() => {
      see([1], false);
      see([3], true);
    });
    expect(drawn(host)).toEqual(["2@1.6", "3@0.8"]);
    expect(said).toContain("stop 1 at 1.6");
    const sizes = [...host.querySelectorAll<HTMLElement>(".pdf-page")]
      .slice(1, 3)
      .map(({ style }) => `${style.width} ${style.height}`);
    expect(sizes).toEqual(["800px 1120px", "800px 560px"]);
    act(() => root?.unmount());
    expect(said.slice(-3).sort()).toEqual(["close", "stop 2 at 1.6", "stop 3 at 0.8"]);
  });

  test("zooming draws the near pages again and keeps the old picture until the new one is there", async () => {
    const { said, host } = show(1);
    await settleKit();
    await settleKit(() => see([1], true));
    const [out, into] = host.querySelectorAll<HTMLButtonElement>(".fv-bar button");
    act(() => into?.click());
    expect(drawn(host)).toEqual(["1@1.6"]);
    await settleKit();
    expect(drawn(host)).toEqual(["1@2"]);
    expect(said.filter((line) => line.startsWith("stop"))).toEqual(["stop 1 at 1.6"]);
    for (let at = 0; at < 3; at++) {
      await settleKit(() => out?.click());
    }
    expect([drawn(host), out?.disabled, into?.disabled]).toEqual([["1@0.8"], true, false]);
  });

  test("one with a password, a broken one and one that was cut off each say so", async () => {
    const textOf = async (trouble: FileTrouble): Promise<string | undefined> => {
      act(() => root?.unmount());
      const { said, host } = show(1, trouble);
      await settleKit();
      expect(host.querySelector(".fv-bar")).toBeNull();
      await settleKit(() => host.querySelector<HTMLElement>(".fv-none button")?.click());
      return `${host.querySelector(".fv-none")?.textContent} ${said.includes("again")}`;
    };
    expect(await textOf("locked")).toContain("parolayla açılıyor");
    expect(await textOf("unplayable")).toEndWith("indir. false");
    expect(await textOf("stopped")).toBe("Dosyanın devamı gelmedi.Tekrar dene true");
  });

  test("a page fills the room it has, but small ones do not grow without end", () => {
    expect(scaleOf({ width: 595, height: 842 }, 1000, 1)).toBeCloseTo(864 / 595);
    expect(scaleOf({ width: 595, height: 842 }, 374, 1)).toBeCloseTo(374 / 595);
    expect(scaleOf({ width: 960, height: 540 }, 1000, 1)).toBeCloseTo(1000 / 960);
    expect(scaleOf({ width: 200, height: 500 }, 1000, 1)).toBe(2);
    expect(scaleOf({ width: 200, height: 500 }, 1000, 3)).toBe(6);
  });
});
