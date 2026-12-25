import { afterEach, describe, expect, test } from "bun:test";
import { HubError, type Rewind, RewindSchema } from "@apex-hub/protocol";
import {
  createI18n,
  type I18n,
  LOCALES,
  type Locale,
  problemCatalog,
  Toaster,
  toast,
} from "@apex-hub/web-kit";
import { settleKit } from "@apex-hub/web-kit/testing";
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { RewindDialog, type RewindPort } from "./rewind-dialog";
import { REWIND_STRINGS } from "./rewind-strings";
import { CHAT_STRINGS } from "./strings";

let root: Root | null = null;

afterEach(() => {
  act(() => {
    toast.dismiss();
    root?.unmount();
  });
  root = null;
  document.body.innerHTML = "";
});

const i18nIn = (locale: Locale) => {
  const value = createI18n(locale);
  for (const l of LOCALES) {
    value.add("chat", l, { ...CHAT_STRINGS[l], ...REWIND_STRINGS[l] });
    value.add(
      "problem",
      l,
      problemCatalog({
        no_copy: ["Claude kopya saklamamış.", "Sonraki mesajı dene."],
        rewind_changed: ["Dosyalar yeniden değişti.", "Yeni listeye bak."],
      }),
    );
  }
  return value;
};
const TR = i18nIn("tr");
const EN = i18nIn("en");

const THREE: Rewind = {
  files: ["src/cart/total.ts", "README.md", "/etc/shop/shop.conf"],
  more: 0,
  added: 12,
  removed: 3,
  mark: "three",
};
const TWO: Rewind = {
  files: ["src/cart/total.ts", "src/cart/names.ts"],
  more: 0,
  added: 4,
  removed: 9,
  mark: "two",
};
const NONE: Rewind = { files: [], more: 0, added: 0, removed: 0, mark: "none" };
const SAID = "  \n  Sepetin <b>toplamını</b> düzelt\nve testini de yaz";
const refusal = (problem: string) => new HubError("conflict", "english words", false, { problem });
const noCopy = () => refusal("no_copy");

interface Stage {
  readonly said: string;
  readonly i18n: I18n;
  readonly port: (round: number) => RewindPort;
  readonly calls: string[];
}

let drawAgain: () => void = () => undefined;
let leave: () => void = () => undefined;

function Page({ said, i18n, port, calls }: Stage) {
  const [shown, setShown] = useState(true);
  const [round, setRound] = useState(0);
  drawAgain = () => setRound(round + 1);
  leave = () => setShown(false);
  return (
    <>
      <Toaster closeLabel="Bildirimi kapat" />
      {shown ? (
        <RewindDialog
          i18n={i18n}
          port={port(round)}
          said={said}
          onClose={() => {
            calls.push("close");
            setShown(false);
          }}
          onDone={(view) => calls.push(`done ${view.files.length}`)}
        />
      ) : null}
    </>
  );
}

async function open({ said = SAID, i18n = TR }: Partial<Pick<Stage, "said" | "i18n">> = {}) {
  const calls: string[] = [];
  const marks: string[] = [];
  const previews: PromiseWithResolvers<Rewind>[] = [];
  const rewinds: PromiseWithResolvers<Rewind>[] = [];
  const asking = (questions: PromiseWithResolvers<Rewind>[]): Promise<Rewind> => {
    const question = Promise.withResolvers<Rewind>();
    questions.push(question);
    return question.promise;
  };
  const port = (round: number): RewindPort => ({
    preview: () => {
      calls.push(`preview ${round}`);
      return asking(previews);
    },
    rewind: (mark) => {
      calls.push(`rewind ${round}`);
      marks.push(mark);
      return asking(rewinds);
    },
  });
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await settleKit(() => root?.render(<Page said={said} i18n={i18n} port={port} calls={calls} />));
  return {
    calls,
    marks,
    answer: (view: Rewind) => settleKit(() => previews.at(-1)?.resolve(RewindSchema.parse(view))),
    refuse: (error: unknown) => settleKit(() => previews.at(-1)?.reject(error)),
    done: (view: Rewind) => settleKit(() => rewinds.at(-1)?.resolve(view)),
    fail: (error: unknown) => settleKit(() => rewinds.at(-1)?.reject(error)),
  };
}

const dialog = () => document.body.querySelector<HTMLElement>('[role="dialog"]');
const button = (label: string) =>
  [...(dialog()?.querySelectorAll("button") ?? [])].find((item) => item.textContent === label);
const labels = () =>
  [...(dialog()?.querySelectorAll(".dialog-acts button") ?? [])].map((item) => item.textContent);
const cross = () => dialog()?.querySelector<HTMLButtonElement>('.dialog-x[aria-label="Kapat"]');
const rows = () =>
  [...(dialog()?.querySelectorAll("li") ?? [])].map((row) => [
    row.firstChild?.nodeName === "#text" ? row.firstChild.textContent : null,
    row.querySelector(".muted")?.textContent?.trim() ?? null,
  ]);
const closer = () => dialog()?.querySelector<HTMLButtonElement>(".dialog-acts button");
const toasts = () => [...document.body.querySelectorAll(".toast-text")].map((item) => item.textContent);

async function focusReaches(wanted: () => Element | null | undefined): Promise<boolean> {
  for (let tries = 0; tries < 40; tries++) {
    if (document.activeElement === wanted()) {
      return true;
    }
    await settleKit();
  }
  return false;
}

describe("what the window shows", () => {
  test("nothing until the files are known, then everything at once, with the quiet button in focus", async () => {
    const { calls, answer } = await open();
    expect(dialog()).toBeNull();
    await answer(THREE);
    expect(calls).toEqual(["preview 0"]);
    expect(dialog()?.querySelector("h2")?.textContent).toBe("Dosya değişikliklerini geri al");
    expect(dialog()?.querySelector("blockquote")?.textContent).toBe("Sepetin <b>toplamını</b> düzelt");
    expect(rows()).toEqual([
      ["total.ts", "src/cart"],
      ["README.md", null],
      ["shop.conf", "/etc/shop"],
    ]);
    const counts = dialog()?.querySelector('[role="img"]');
    expect(counts?.textContent).toBe("+12−3");
    expect(counts?.getAttribute("aria-label")).toBe("Geri gelen satır: 12, silinen satır: 3");
    expect(labels()).toEqual(["Vazgeç", "3 dosyayı geri al"]);
    expect(await focusReaches(() => button("Vazgeç"))).toBe(true);
    const about = button("3 dosyayı geri al")?.getAttribute("aria-describedby")?.split(" ") ?? [];
    expect(about.map((id) => document.getElementById(id)?.textContent)).toEqual([
      "Dosyalar bu mesajdan önceki hâline döner.",
      "Komutların yaptığı değişiklikler geri alınmaz, sohbet de olduğu gibi kalır.",
    ]);
  });

  test("one file is named as one, and a side of the count that is zero is left out", async () => {
    const { answer } = await open({ i18n: EN, said: "" });
    await answer({ files: ["/notes.txt"], more: 0, added: 0, removed: 1, mark: "one" });
    expect(dialog()?.querySelector("blockquote")).toBeNull();
    expect(rows()).toEqual([["notes.txt", "/"]]);
    expect(dialog()?.querySelector('[role="img"]')?.textContent).toBe("−1");
    expect(labels()).toEqual(["Cancel", "Restore 1 file"]);
    expect(dialog()?.querySelector("ul")?.hasAttribute("tabindex")).toBe(false);
  });

  test("a name with a sign that would turn it around is drawn with a mark in its place", async () => {
    const { answer } = await open();
    await answer({ ...NONE, files: ["/src/fatura\u202egnp.exe"], added: 1, mark: "one" });
    expect(rows()).toEqual([["fatura\ufffdgnp.exe", "/src"]]);
  });

  test("a long list can be read with the keyboard, says what it leaves out, and the button counts all", async () => {
    const { answer } = await open();
    await answer({
      files: Array.from({ length: 200 }, (_, index) => `src/part-${index}.ts`),
      more: 45,
      added: 0,
      removed: 0,
      mark: "many",
    });
    const list = dialog()?.querySelector("ul");
    expect(rows()).toHaveLength(201);
    expect(rows().at(-1)).toEqual(["ve 45 dosya daha", null]);
    expect([list?.tabIndex, list?.getAttribute("aria-label")]).toEqual([0, "Eski hâline dönecek dosyalar"]);
    expect(dialog()?.querySelector('[role="img"]')).toBeNull();
    expect(labels()).toEqual(["Vazgeç", "245 dosyayı geri al"]);
    expect(await focusReaches(() => list)).toBe(true);
  });

  test("a slow answer is waited for in words, and the words do not flash", async () => {
    const { answer } = await open();
    await act(async () => Bun.sleep(650));
    expect(dialog()?.querySelector('[role="status"]')?.textContent).toBe("Dosyalara bakılıyor…");
    expect(dialog()?.querySelector("[aria-busy]")?.className).toBe("rewind-body");
    expect(labels()).toEqual([]);
    await answer(THREE);
    expect(dialog()?.querySelector('[role="status"]')).not.toBeNull();
    expect(rows()).toEqual([]);
    await act(async () => Bun.sleep(550));
    expect(dialog()?.querySelector('[role="status"], [aria-busy="true"]')).toBeNull();
    expect(rows()).toHaveLength(3);
  });

  test("a refusal says its reason and what to do, and there is nothing to confirm", async () => {
    const { calls, refuse } = await open();
    await refuse(noCopy());
    expect(dialog()?.querySelector('[role="alert"]')?.textContent).toBe(
      "Claude kopya saklamamış.Sonraki mesajı dene.",
    );
    expect(dialog()?.textContent).not.toContain("english");
    expect(dialog()?.querySelector("ul")).toBeNull();
    expect(labels()).toEqual(["Kapat"]);
    expect(await focusReaches(closer)).toBe(true);
    await settleKit(() => closer()?.click());
    expect(calls).toEqual(["preview 0", "close"]);
  });

  test("an answer without a file offers no button for zero files", async () => {
    const { answer } = await open();
    await answer(NONE);
    expect(dialog()?.querySelector('[role="alert"]')?.textContent).toBe(
      "Bu mesajdan beri geri alınacak bir değişiklik yok.",
    );
    expect(labels()).toEqual(["Kapat"]);
  });
});

describe("taking back", () => {
  test("two quick presses take back once, and the window closes once when it is done", async () => {
    const { calls, answer, done } = await open();
    await answer(THREE);
    const go = button("3 dosyayı geri al");
    await settleKit(() => {
      go?.click();
      go?.click();
    });
    await settleKit(() => go?.click());
    expect(calls).toEqual(["preview 0", "rewind 0"]);
    expect([go?.getAttribute("aria-disabled"), go?.getAttribute("aria-busy")]).toEqual(["true", "true"]);
    expect(button("Vazgeç")?.disabled).toBe(true);
    expect(rows()).toHaveLength(3);
    await done(THREE);
    expect(calls).toEqual(["preview 0", "rewind 0", "done 3", "close"]);
    expect(dialog()).toBeNull();
  });

  test("a sign that it works, once shown, stays long enough to be seen", async () => {
    const { calls, answer, done } = await open();
    await answer(THREE);
    const working = () => dialog()?.querySelector(".btn-primary .spin") ?? null;
    await settleKit(() => button("3 dosyayı geri al")?.click());
    expect(working()).toBeNull();
    await act(async () => Bun.sleep(650));
    expect(working()).not.toBeNull();
    await done(THREE);
    expect(calls).toEqual(["preview 0", "rewind 0"]);
    expect(working()).not.toBeNull();
    await act(async () => Bun.sleep(550));
    expect(calls).toEqual(["preview 0", "rewind 0", "done 3", "close"]);
  });

  test("a window closed while it works closes once, and what was done is still told", async () => {
    const { calls, answer, done } = await open();
    await answer(THREE);
    await settleKit(() => button("3 dosyayı geri al")?.click());
    const x = cross();
    await settleKit(() => {
      x?.click();
      x?.click();
    });
    expect(calls).toEqual(["preview 0", "rewind 0", "close"]);
    await done(THREE);
    expect(calls).toEqual(["preview 0", "rewind 0", "close", "done 3"]);
    expect(toasts()).toEqual([]);
  });

  test("a window the page took away while it works does not close whatever stands there now", async () => {
    const { calls, answer, done } = await open();
    await answer(THREE);
    await settleKit(() => button("3 dosyayı geri al")?.click());
    await settleKit(() => leave());
    await done(THREE);
    expect(calls).toEqual(["preview 0", "rewind 0", "done 3"]);
  });

  test("a failure takes the place of the files, and only closing is left", async () => {
    const { calls, answer, fail } = await open();
    await answer(THREE);
    await settleKit(() => button("3 dosyayı geri al")?.click());
    await fail(noCopy());
    expect(dialog()?.querySelector('[role="alert"]')?.textContent).toBe(
      "Claude kopya saklamamış.Sonraki mesajı dene.",
    );
    expect(dialog()?.querySelector("ul")).toBeNull();
    expect(labels()).toEqual(["Kapat"]);
    expect(await focusReaches(closer)).toBe(true);
    await settleKit(() => closer()?.click());
    expect(calls).toEqual(["preview 0", "rewind 0", "close"]);
    expect(toasts()).toEqual([]);
  });

  test("a list that no longer fits comes back new, with the reason above it, and the button takes back that one", async () => {
    const { calls, marks, answer, fail, done } = await open();
    await answer(THREE);
    await settleKit(() => button("3 dosyayı geri al")?.click());
    await fail(refusal("rewind_changed"));
    expect([calls, marks]).toEqual([["preview 0", "rewind 0", "preview 0"], ["three"]]);
    expect([rows().length, button("3 dosyayı geri al")?.getAttribute("aria-busy")]).toEqual([3, "true"]);
    await answer(TWO);
    const shown = dialog()?.querySelectorAll('[role="alert"], li') ?? [];
    expect([...shown].map((part) => part.textContent)).toEqual([
      "Dosyalar yeniden değişti.Yeni listeye bak.",
      "total.ts src/cart",
      "names.ts src/cart",
    ]);
    expect([labels(), button("Vazgeç")?.disabled]).toEqual([["Vazgeç", "2 dosyayı geri al"], false]);
    await settleKit(() => button("2 dosyayı geri al")?.click());
    await done(TWO);
    expect(marks).toEqual(["three", "two"]);
    expect(calls.slice(3)).toEqual(["rewind 0", "done 2", "close"]);
  });

  test("a new list that is empty or refused leaves only closing", async () => {
    for (const [look, words] of [
      ["answer", "Bu mesajdan beri geri alınacak bir değişiklik yok."],
      ["refuse", "Claude kopya saklamamış.Sonraki mesajı dene."],
    ] as const) {
      const { answer, fail, refuse } = await open();
      await answer(THREE);
      await settleKit(() => button("3 dosyayı geri al")?.click());
      await fail(refusal("rewind_changed"));
      await (look === "answer" ? answer(NONE) : refuse(noCopy()));
      expect(dialog()?.querySelector('[role="alert"]')?.textContent).toBe(words);
      expect([rows(), labels()]).toEqual([[], ["Kapat"]]);
      expect(await focusReaches(closer)).toBe(true);
      act(() => root?.unmount());
    }
  });

  test("a list that no longer fits is told outside of the window when it was closed before the new one came", async () => {
    const { calls, answer, fail } = await open();
    await answer(THREE);
    await settleKit(() => button("3 dosyayı geri al")?.click());
    await fail(refusal("rewind_changed"));
    await settleKit(() => cross()?.click());
    await answer(TWO);
    expect(toasts()).toEqual(["Dosya değişikliklerini geri alDosyalar yeniden değişti. Yeni listeye bak."]);
    expect(calls).toEqual(["preview 0", "rewind 0", "preview 0", "close"]);
  });

  test("a failure after the window was closed is told outside of it", async () => {
    const { calls, answer, fail } = await open();
    await answer(THREE);
    await settleKit(() => button("3 dosyayı geri al")?.click());
    await settleKit(() => cross()?.click());
    await fail(noCopy());
    expect(toasts()).toEqual(["Dosya değişikliklerini geri alClaude kopya saklamamış. Sonraki mesajı dene."]);
    expect(calls).toEqual(["preview 0", "rewind 0", "close"]);
  });

  test("the files are asked for once and taken back where they were asked, however often the page is drawn", async () => {
    const { calls, answer, done } = await open();
    await settleKit(() => drawAgain());
    await answer(THREE);
    await settleKit(() => drawAgain());
    await settleKit(() => button("3 dosyayı geri al")?.click());
    await done(THREE);
    expect(calls).toEqual(["preview 0", "rewind 0", "done 3", "close"]);
  });
});

test("every text of the window is there in both languages", () => {
  expect(Object.keys(REWIND_STRINGS.tr)).toEqual(Object.keys(REWIND_STRINGS.en));
  expect(Object.keys(REWIND_STRINGS.en).filter((key) => !key.startsWith("chat.rewind."))).toEqual([]);
});
