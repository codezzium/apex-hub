import { afterEach, expect, test } from "bun:test";
import { createI18n, type I18n, type Locale } from "@apex-hub/web-kit";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { loadLanguage, useLanguage } from "./words";

let root: Root | null = null;
const seen: string[] = [];
const failed = (): void => {
  seen.push("failed");
};

function Page({ i18n, wanted }: { readonly i18n: I18n; readonly wanted: Locale }) {
  const locale = useLanguage(i18n, wanted, failed);
  const text = i18n.as(locale).t("chat.status.ready");
  seen.push(text);
  return <p>{text}</p>;
}

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
});

test("a language is loaded once and only when it is wanted", async () => {
  const i18n = createI18n("tr");
  expect(i18n.t("chat.status.ready")).toBe("chat.status.ready");
  await Promise.all([loadLanguage(i18n, "tr"), loadLanguage(i18n, "tr")]);
  expect(i18n.t("chat.status.ready")).toBe("hazır");
  expect(i18n.has("chat.status.ready", "en")).toBe(false);
});

test("the page keeps its language until the texts of the other one are there", async () => {
  const i18n = createI18n("tr");
  await loadLanguage(i18n, "tr");
  const host = document.createElement("div");
  root = createRoot(host);
  act(() => root?.render(<Page i18n={i18n} wanted="tr" />));
  await loadLanguage(createI18n("en"), "en");
  await act(async () => {
    root?.render(<Page i18n={i18n} wanted="en" />);
    await Bun.sleep(30);
  });
  expect(host.textContent).toBe("ready");
  await act(async () => {
    root?.render(<Page i18n={i18n} wanted="tr" />);
  });
  expect(host.textContent).toBe("hazır");
  expect(new Set(seen)).toEqual(new Set(["hazır", "ready"]));
});
