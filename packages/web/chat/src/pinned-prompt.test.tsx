import { afterEach, expect, test } from "bun:test";
import type { Row } from "@apex-hub/core-transcript";
import { createI18n, LOCALES } from "@apex-hub/web-kit";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { PinnedPrompt, promptAbove } from "./pinned-prompt";
import { CHAT_STRINGS } from "./strings";

const i18n = createI18n("tr");
for (const locale of LOCALES) {
  i18n.add("chat", locale, CHAT_STRINGS[locale]);
}
let root: Root | null = null;

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.replaceChildren();
});

const user = (key: string, more: object = {}): Row => ({ type: "user", key, seq: 1, text: key, ...more });
const answer = (key: string): Row => ({ type: "assistant", key, seq: 1, text: key });

test("the prompt above is the one that the answer in sight belongs to", () => {
  const rows = [
    user("a\n b"),
    answer("1"),
    user("c", { state: "queued" }),
    user("d", { untaken: true }),
    answer("2"),
  ];
  expect(promptAbove(rows, "1")).toEqual({ key: "a\n b", text: "a b" });
  expect(promptAbove(rows, "2")).toEqual({ key: "a\n b", text: "a b" });
  expect(promptAbove(rows, "a\n b")).toBeNull();
  expect(promptAbove(rows, "gone")).toBeNull();
  expect(promptAbove(rows, undefined)).toBeNull();
  expect(promptAbove([answer("1")], "1")).toBeNull();
});

test("a message of files only is named after them", () => {
  const file = { id: "f", name: "plan.pdf", size: 1, mediaType: "", image: false, place: "folder" as const };
  expect(promptAbove([user("", { files: [file] }), answer("1")], "1")?.text).toBe("plan.pdf");
});

test("the pin waits until it is steady, and a change that hides it for a moment does not blink it", async () => {
  const box = document.createElement("div");
  const log = document.createElement("div");
  const list = document.createElement("ol");
  const place = document.createElement("div");
  log.append(list);
  box.append(place, log);
  document.body.append(box);
  let seen = "answer";
  for (const key of ["ask", "answer"]) {
    const row = document.createElement("li");
    row.dataset.key = key;
    row.getBoundingClientRect = () => new DOMRect(0, 0, 100, key === seen ? 200 : 10);
    list.append(row);
  }
  let asked = "yaz";
  const rows = (): Row[] => [
    { type: "user", key: "ask", seq: 1, text: asked },
    { type: "assistant", key: "answer", seq: 2, text: "tamam" },
  ];
  root = createRoot(place);
  const draw = (sessionId = "a") =>
    act(() =>
      root?.render(
        <PinnedPrompt
          i18n={i18n}
          sessionId={sessionId}
          log={{ current: log }}
          list={{ current: list }}
          rows={rows()}
          onGo={() => {}}
        />,
      ),
    );
  const pin = () => place.querySelector(".pin")?.textContent ?? null;
  const later = (ms: number) => act(async () => Bun.sleep(ms));
  draw();
  expect(pin()).toBeNull();
  await later(400);
  expect(pin()).toBe("yaz");
  seen = "ask";
  draw();
  expect(pin()).toBe("yaz");
  seen = "answer";
  draw();
  await later(300);
  expect(pin()).toBe("yaz");
  seen = "ask";
  draw();
  await later(300);
  expect(pin()).toBeNull();
  seen = "answer";
  draw();
  await later(400);
  expect(pin()).toBe("yaz");
  draw("copy");
  expect(pin()).toBe("yaz");
  asked = "sil";
  draw("b");
  expect(pin()).toBeNull();
  await later(400);
  expect(pin()).toBe("sil");
});
