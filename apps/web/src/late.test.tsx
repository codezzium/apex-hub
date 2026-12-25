import { afterEach, expect, jest, test } from "bun:test";
import { createI18n, LOCALES } from "@apex-hub/web-kit";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { type LatePage, LatePlace, latePage, useLate } from "./late";
import { APP_STRINGS } from "./strings";

let root: Root | null = null;

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
  if (jest.isFakeTimers()) {
    jest.advanceTimersByTime(1);
    jest.useRealTimers();
  }
});

const i18n = (() => {
  const value = createI18n("tr");
  for (const l of LOCALES) {
    value.add("app", l, APP_STRINGS[l]);
  }
  return value;
})();

const words = () => ({ en: { "late.word": "Word" }, tr: { "late.word": "Kelime" } });

function Box({ late, live }: { readonly late: LatePage<{ readonly name: string }>; readonly live: boolean }) {
  const { page, failed, retry, open } = useLate(late, i18n, true, live);
  return (
    <>
      {page === null ? (
        <LatePlace i18n={i18n} failed={failed} onRetry={retry} onToggleSidebar={() => undefined} />
      ) : (
        <p className="page">{page.name}</p>
      )}
      <button type="button" className="open" onClick={() => void open().catch(() => undefined)}>
        open
      </button>
    </>
  );
}

const stage = async (answers: readonly boolean[]) => {
  let asked = 0;
  const late = latePage(
    async () => {
      const works = answers[asked] === true;
      asked += 1;
      if (!works) {
        throw new Error("no file");
      }
      return { name: "the page" };
    },
    "late",
    words,
  );
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  const show = (live: boolean) => act(async () => root?.render(<Box late={late} live={live} />));
  await show(true);
  return { container, show, asked: () => asked };
};

test("a page that did not come says so under a way to the menu, and is asked for again when the hub is back", async () => {
  const { container, show, asked } = await stage([false, true]);
  expect(container.querySelector(".topbar button")?.getAttribute("aria-label")).toBe(i18n.t("app.new.menu"));
  expect(container.querySelector(".problem")?.textContent).toContain(i18n.t("app.page.failed"));
  await show(false);
  expect(asked()).toBe(1);
  await show(true);
  expect([asked(), container.querySelector(".page")?.textContent]).toEqual([2, "the page"]);
});

test("asking for the page again takes nothing away that stands there", async () => {
  jest.useFakeTimers();
  let answer: () => void = () => undefined;
  const late = latePage(
    () =>
      new Promise<{ readonly name: string }>((_resolve, reject) => {
        answer = () => reject(new Error("no file"));
      }),
    "late",
    words,
  );
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root?.render(<Box late={late} live={true} />));
  await act(async () => answer());
  const drawn = () => [
    container.querySelector(".topbar") !== null,
    container.querySelector(".problem")?.textContent?.includes(i18n.t("app.page.failed")) === true,
  ];
  expect(drawn()).toEqual([true, true]);
  await act(async () => container.querySelector<HTMLElement>(".problem button")?.click());
  await act(async () => {
    jest.advanceTimersByTime(300);
  });
  expect(drawn()).toEqual([true, true]);
  await act(async () => answer());
  expect(drawn()).toEqual([true, true]);
});

test("what needs the page can load it itself after a failure", async () => {
  const { container, asked } = await stage([false, true]);
  await act(async () => container.querySelector<HTMLElement>(".open")?.click());
  expect([asked(), container.querySelector(".page")?.textContent]).toEqual([2, "the page"]);
});

test("a page on its way draws nothing at first, then the bar alone, and a failure tells at once with a way to ask again", async () => {
  jest.useFakeTimers();
  const file = Promise.withResolvers<{ readonly name: string }>();
  let asked = 0;
  const late = latePage(
    () => {
      asked += 1;
      return asked === 1 ? file.promise : Promise.resolve({ name: "the page" });
    },
    "late",
    words,
  );
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root?.render(<Box late={late} live={true} />));
  const wait = (ms: number) =>
    act(async () => {
      jest.advanceTimersByTime(ms);
    });
  const drawn = () => [
    container.querySelector(".topbar") !== null,
    container.querySelector(".problem")?.textContent ?? null,
  ];
  expect(drawn()).toEqual([false, null]);
  await wait(590);
  expect(drawn()).toEqual([false, null]);
  await wait(20);
  expect(drawn()).toEqual([true, null]);
  await act(async () => file.reject(new Error("no file")));
  expect(drawn()).toEqual([
    true,
    [i18n.t("app.page.failed"), i18n.t("app.page.failed.next"), i18n.t("app.boot.retry")].join(""),
  ]);
  await act(async () => container.querySelector<HTMLElement>(".problem button")?.click());
  expect([asked, container.querySelector(".page")?.textContent]).toEqual([2, "the page"]);
});
