import { afterEach, expect, test } from "bun:test";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { AnswerSlot } from "./answer-slot";
import { createI18n, LOCALES } from "./i18n";
import { ProblemNote } from "./problem-note";
import { type Problem, problemCatalog, problemLine, problemText, reasonText } from "./problems";
import { settleKit } from "./testing";
import { Toaster, toastProblem } from "./toast";

let root: Root | null = null;

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
});

const mount = (node: ReactNode): HTMLElement => {
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  act(() => root?.render(node));
  return container;
};

const i18n = (() => {
  const value = createI18n("tr");
  for (const l of LOCALES) {
    value.add(
      "problem",
      l,
      problemCatalog({ pool_full: ["{host} dolu, sınır {limit}.", "Birini kaldır."], plain: ["Olmaz."] }),
    );
  }
  return value;
})();

test("a reason is told with its names, and without them the sentence of its code", () => {
  const refusal = (params?: Record<string, string | number>) => ({
    code: "conflict",
    message: "english",
    detail: { problem: "pool_full", ...(params === undefined ? {} : { params }) },
  });
  expect(problemText(i18n, refusal({ host: "ev", limit: 2 }))).toEqual({
    why: "ev dolu, sınır 2.",
    next: "Birini kaldır.",
    key: "pool_full",
  });
  const plain = i18n.t("problem.code.conflict");
  expect(problemText(i18n, refusal()).why).toBe(plain);
  expect(problemText(i18n, refusal({ host: "", limit: 2 })).why).toBe(plain);
  expect(problemText(i18n, { code: "not_a_code" }).why).toBe(i18n.t("problem.code.internal"));
  expect(problemText(i18n, null).why).toBe(i18n.t("problem.code.internal"));
  expect(problemLine(reasonText(i18n, { problem: "plain" }))).toBe("Olmaz.");
  expect(problemLine({ why: "Makine hata verdi: no space left", next: "Yer aç." })).toBe(
    "Makine hata verdi: no space left. Yer aç.",
  );
});

test("the note keeps its words for a moment while a new try runs, so a quick answer does not flash", async () => {
  const problem = { why: "Bir.", next: "İki." };
  const container = mount(<ProblemNote problem={problem} />);
  const shown = () => container.querySelector('[role="alert"]')?.textContent;
  expect(shown()).toBe("Bir.İki.");
  act(() => root?.render(<ProblemNote problem={null} trying />));
  expect(shown()).toBe("Bir.İki.");
  await act(async () => Bun.sleep(650));
  expect(shown()).toBeUndefined();
  act(() => root?.render(<ProblemNote problem={null} />));
  act(() => root?.render(<ProblemNote problem={null} trying />));
  expect(shown()).toBeUndefined();
});

test("a slow answer shows its waiting line late, then the problem, and says why a button is closed", async () => {
  const slot = (busy: boolean, problem: Problem | null, trouble: string | null = null) => (
    <AnswerSlot busy={busy} problem={problem} waiting="Bağlanılıyor…" trouble={trouble} />
  );
  const container = mount(slot(false, null, "Port yanlış."));
  const shown = () => container.querySelector(".answer-line, .problem")?.textContent;
  expect(shown()).toBe("Port yanlış.");
  act(() => root?.render(slot(true, null)));
  expect(shown()).toBeUndefined();
  await act(async () => Bun.sleep(650));
  expect(shown()).toBe("Bağlanılıyor…");
  act(() => root?.render(slot(false, { why: "Bulunamadı." })));
  expect(shown()).toBe("Bağlanılıyor…");
  await act(async () => Bun.sleep(550));
  expect(shown()).toBe("Bulunamadı.");
  act(() => root?.render(slot(true, null)));
  expect(shown()).toBe("Bulunamadı.");
  act(() => root?.render(slot(false, { why: "Yine yok." })));
  expect(shown()).toBe("Yine yok.");
});

test("a problem toast has the action, the reason and the next step, and a repeated one replaces the old one", async () => {
  mount(<Toaster closeLabel="Kapat" />);
  await settleKit(() => toastProblem("Ad değişmedi.", { why: "Bir.", next: "İki." }));
  await settleKit(() => toastProblem("Ad değişmedi.", { why: "Üç." }));
  const toasts = [...document.body.querySelectorAll(".toast-root")];
  expect(toasts.map((item) => item.querySelector(".toast-text")?.textContent)).toEqual(["Ad değişmedi.Üç."]);
});
