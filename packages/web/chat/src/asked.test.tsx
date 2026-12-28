import { afterEach, describe, expect, test } from "bun:test";
import type { ItemLike } from "@apex-hub/core-transcript";
import { ANSWER_LIMITS } from "@apex-hub/protocol";
import { createI18n, LOCALES, type Locale } from "@apex-hub/web-kit";
import { settleKit } from "@apex-hub/web-kit/testing";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { answersTo, isLongPlan, isTooLong } from "./answers";
import { type ChatSession, ChatView, type ChatViewProps } from "./chat-view";
import { FormCard } from "./form-card";
import { type AnswerDetail, noticeLabel } from "./rows";
import { CHAT_STRINGS } from "./strings";

let root: Root | null = null;
let seq = 0;
let requests = 0;

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
});

function words(locale: Locale) {
  const value = createI18n(locale);
  for (const l of LOCALES) {
    value.add("chat", l, CHAT_STRINGS[l]);
  }
  return value;
}

const tr = words("tr");

const item = (kind: string, payload: object, extra: Partial<ItemLike> = {}): ItemLike => {
  seq += 1;
  return {
    seq,
    ts: 0,
    kind,
    subtype: null,
    lane: "main",
    visible: true,
    payload: JSON.stringify(payload),
    ...extra,
  };
};

const COLOUR = "Hangi renk?";
const FRUITS = "Hangi meyveler?";
const QUESTIONS = {
  questions: [
    {
      question: COLOUR,
      header: "Renk",
      multiSelect: false,
      options: [
        { label: "Kırmızı", description: "Sıcak" },
        { label: "Mavi", description: "Soğuk" },
      ],
    },
    {
      question: FRUITS,
      header: "Meyve",
      multiSelect: true,
      options: [
        { label: "Elma", description: "" },
        { label: "Armut", description: "" },
        { label: "Erik", description: "" },
      ],
    },
  ],
};

const newRequest = (): string => `q-${++requests}`;

const asking = (requestId: string, name: string, input: object, more: object = {}): ItemLike[] => [
  item("assistant", {
    type: "assistant",
    message: { content: [{ type: "tool_use", id: `t-${requestId}`, name, input }] },
    parent_tool_use_id: null,
  }),
  item("control_request", {
    type: "control_request",
    request_id: requestId,
    request: { subtype: "can_use_tool", tool_name: name, input, ...more },
  }),
];

const answered = (requestId: string, data: object): ItemLike =>
  item("notice", { requestId, ...data }, { subtype: "permission_answer", visible: false });

const toolResult = (requestId: string, text: string, isError: boolean): ItemLike =>
  item("user", {
    type: "user",
    message: {
      content: [{ type: "tool_result", tool_use_id: `t-${requestId}`, content: text, is_error: isError }],
    },
  });

const session = (id: string, pending: readonly string[], extra: Partial<ChatSession> = {}): ChatSession => ({
  id,
  title: "Deneme",
  machine: "dev-box",
  cwd: "~/proje",
  status: pending.length > 0 ? "waiting_answer" : "ready",
  model: null,
  effort: null,
  appliedModel: null,
  appliedEffort: null,
  models: [],
  ultracode: false,
  ultracodeAvailable: null,
  permissionMode: "default",
  fileMode: null,
  archived: false,
  account: null,
  pending: new Set(pending),
  thinking: null,
  tasks: [],
  compacting: false,
  context: null,
  limits: null,
  ...extra,
});

interface Said {
  readonly requestId: string;
  readonly allow: boolean;
  readonly detail: AnswerDetail | undefined;
}

let said: Said[] = [];
let settle: { resolve: () => void; reject: (error: Error) => void } | null = null;

const noop = (): void => undefined;
const onAnswer: ChatViewProps["onAnswer"] = (requestId, allow, detail) => {
  said.push({ requestId, allow, detail });
  return new Promise<void>((resolve, reject) => {
    settle = { resolve, reject };
  });
};

function show(props: Pick<ChatViewProps, "session" | "items"> & Partial<ChatViewProps>): HTMLElement {
  if (root === null) {
    said = [];
    settle = null;
    const container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  }
  act(() =>
    root?.render(
      <ChatView
        formCard={FormCard}
        i18n={tr}
        loaded={true}
        older="none"
        onLoadOlder={noop}
        onSend={noop}
        onInterrupt={noop}
        onStop={noop}
        onAnswer={onAnswer}
        onToggleSidebar={noop}
        onOptions={noop}
        onRename={noop}
        onArchive={noop}
        onDelete={noop}
        onAccount={noop}
        {...props}
      />,
    ),
  );
  return document.body;
}

const one = (selector: string, text = ""): HTMLElement => {
  const found = [...document.querySelectorAll<HTMLElement>(selector)].find((element) =>
    (element.textContent ?? "").includes(text),
  );
  if (found === undefined) {
    throw new Error(`nothing here: ${selector} ${text}`);
  }
  return found;
};
const tap = (selector: string, text = ""): Promise<void> => settleKit(() => one(selector, text).click());
const button = (text: string): HTMLButtonElement => {
  const found = one(".perm-actions button", text);
  if (!(found instanceof HTMLButtonElement)) {
    throw new Error("not a button");
  }
  return found;
};
const fields = (): HTMLTextAreaElement[] => [
  ...document.querySelectorAll<HTMLTextAreaElement>(".perm textarea"),
];
const type = (field: HTMLTextAreaElement | undefined, text: string): void => {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(field, text);
    field?.dispatchEvent(new Event("input", { bubbles: true }));
  });
};
const press = (element: Element | undefined, key: string, more: KeyboardEventInit = {}): boolean => {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...more });
  act(() => {
    element?.dispatchEvent(event);
  });
  return event.defaultPrevented;
};
const checked = (): string[] =>
  [...document.querySelectorAll('.perm [aria-checked="true"]')].map((mark) => {
    const names = (mark.getAttribute("aria-labelledby") ?? "").split(" ");
    return (
      mark.getAttribute("aria-label") ?? names.map((id) => document.getElementById(id)?.textContent).join(" ")
    );
  });
const lines = (): (string | null)[] =>
  [...document.querySelectorAll(".ask-line")].map((line) => line.textContent);

describe("the question card", () => {
  test("a click only marks, Send waits for every question, and the answers go out by question text", async () => {
    const id = newRequest();
    show({ session: session("s1", [id]), items: asking(id, "AskUserQuestion", QUESTIONS) });
    expect(one(".asked > h2").textContent).toBe("Claude soruyor");
    expect(document.querySelectorAll(".ev-step")).toHaveLength(0);
    expect(button("Gönder").disabled).toBe(true);
    await tap(".ask-opt", "Kırmızı");
    await tap(".ask-opt", "Mavi");
    expect(checked()).toEqual(["Mavi"]);
    expect(button("Gönder").disabled).toBe(true);
    await tap(".ask-opt", "Erik");
    await tap(".ask-opt", "Elma");
    expect(said).toEqual([]);
    type(fields()[1], "  ayva, biraz  ");
    expect(checked()).toEqual(["Mavi", "Elma", "Erik", "Kendim yazayım"]);
    await tap(".perm-actions button", "Gönder");
    expect(said).toEqual([
      {
        requestId: id,
        allow: true,
        detail: { answers: { [COLOUR]: "Mavi", [FRUITS]: "Elma, Erik, ayva, biraz" } },
      },
    ]);
    expect(lines()).toEqual(["RenkMavi", "MeyveElma, Erik, ayva, biraz"]);
  });

  test("own text replaces a single choice, an empty one does not count, and a choice takes it back", async () => {
    const id = newRequest();
    const input = { questions: QUESTIONS.questions.slice(0, 1) };
    show({ session: session("s1", [id]), items: asking(id, "AskUserQuestion", input) });
    await tap(".ask-opt", "Mavi");
    type(fields()[0], "turkuaz");
    expect(checked()).toEqual(["Kendim yazayım"]);
    type(fields()[0], "   ");
    expect(button("Gönder").disabled).toBe(true);
    await tap(".ask-opt", "Mavi");
    expect(button("Gönder").disabled).toBe(false);
    type(fields()[0], "turkuaz");
    await tap(".perm-actions button", "Gönder");
    expect(said[0]?.detail).toEqual({ answers: { [COLOUR]: "turkuaz" } });
  });

  test("marks and text survive new rows, another session and an unmounted chat, and a refused send brings them back", async () => {
    const id = newRequest();
    const items = asking(id, "AskUserQuestion", QUESTIONS);
    show({ session: session("s1", [id]), items });
    await tap(".ask-opt", "Mavi");
    type(fields()[1], "kiraz");
    show({ session: session("s2", []), items: [] });
    expect(document.querySelector(".perm")).toBeNull();
    const more = [
      ...items,
      item("assistant", { message: { content: [{ type: "text", text: "Yeni satır" }] } }),
    ];
    show({ session: session("s1", [id]), items: more });
    expect(checked()).toEqual(["Mavi", "Kendim yazayım"]);
    act(() => root?.unmount());
    root = null;
    show({ session: session("s1", [id]), items: more });
    expect(fields()[1]?.value).toBe("kiraz");

    button("Gönder").focus();
    await tap(".perm-actions button", "Gönder");
    expect(document.querySelector(".perm")).toBeNull();
    expect(document.activeElement?.tagName).toBe("SUMMARY");
    await settleKit(() => settle?.reject(new Error("offline")));
    expect(checked()).toEqual(["Mavi", "Kendim yazayım"]);
    expect(fields()[1]?.value).toBe("kiraz");
    expect(document.activeElement?.textContent).toBe("Gönder");
    expect(button("Gönder").disabled).toBe(false);
  });

  test("skipping denies, leaves the words for Claude to the hub, and the folded lines say so", async () => {
    const id = newRequest();
    const items = asking(id, "AskUserQuestion", QUESTIONS);
    show({ session: session("s1", [id]), items });
    await tap(".perm-actions button", "Atla");
    expect(said).toEqual([{ requestId: id, allow: false, detail: undefined }]);
    expect(lines()).toEqual(["RenkAtlandı", "MeyveAtlandı"]);
    show({
      session: session("s1", []),
      items: [
        ...items,
        answered(id, { allow: false }),
        toolResult(id, "The user skipped the questions.", true),
      ],
    });
    expect(lines()).toEqual(["RenkAtlandı", "MeyveAtlandı"]);
    expect(document.querySelectorAll(".chat-list > li")).toHaveLength(1);
  });

  test("another browser and a reload show the chosen answers from the journal, without the tool's own row", () => {
    const id = newRequest();
    const answers = { [COLOUR]: "Mavi", [FRUITS]: "Elma, Erik" };
    show({
      session: session("s1", []),
      items: [
        ...asking(id, "AskUserQuestion", QUESTIONS),
        answered(id, { allow: true, answers }),
        toolResult(id, `The user answered: "${COLOUR}"="Mavi"`, false),
      ],
    });
    expect(lines()).toEqual(["RenkMavi", "MeyveElma, Erik"]);
    expect(document.querySelectorAll(".chat-list > li")).toHaveLength(1);
    expect(document.querySelector("details")?.open).toBe(false);
  });

  test("a request nobody answered says it was closed; one still on its way shows nothing yet", () => {
    const id = newRequest();
    const items = asking(id, "AskUserQuestion", QUESTIONS);
    show({ session: session("s1", [], { status: "busy" }), items });
    expect(document.querySelectorAll(".chat-list > li")).toHaveLength(0);
    show({ session: session("s1", [], { status: "stopped" }), items });
    expect(lines()).toEqual(["RenkCevaplanmadan kapandı", "MeyveCevaplanmadan kapandı"]);
  });

  test("arrow keys stay inside a group, Enter adds a line and Ctrl+Enter sends", async () => {
    const id = newRequest();
    show({ session: session("s1", [id]), items: asking(id, "AskUserQuestion", QUESTIONS) });
    const group = one('[role="radiogroup"]');
    expect(document.getElementById(group.getAttribute("aria-labelledby") ?? "")?.textContent).toBe(COLOUR);
    const boxes = one("fieldset");
    expect(document.getElementById(boxes.getAttribute("aria-labelledby") ?? "")?.textContent).toBe(FRUITS);
    const radios = [...group.querySelectorAll<HTMLElement>('[role="radio"]')];
    act(() => radios[0]?.focus());
    await settleKit(() => press(radios[0], "ArrowDown"));
    expect(document.activeElement).toBe(radios[1] ?? null);
    expect(checked()).toEqual(["Mavi"]);
    const marks = [...boxes.querySelectorAll<HTMLElement>('[role="checkbox"]')];
    act(() => marks[0]?.focus());
    press(marks[0], "ArrowUp");
    expect(document.activeElement).toBe(marks[3] ?? null);
    press(marks[3], "ArrowDown");
    expect(document.activeElement).toBe(marks[0] ?? null);
    expect(checked()).toEqual(["Mavi"]);
    type(fields()[1], "ilk satır");
    expect(press(fields()[1], "Enter")).toBe(false);
    expect(said).toEqual([]);
    expect(press(fields()[1], "Enter", { ctrlKey: true })).toBe(true);
    expect(said).toHaveLength(1);
  });

  test("a text that is too long stays whole, says so and is not sent", async () => {
    const id = newRequest();
    const input = { questions: QUESTIONS.questions.slice(0, 1) };
    show({ session: session("s1", [id]), items: asking(id, "AskUserQuestion", input) });
    const text = "x".repeat(ANSWER_LIMITS.chars + 1);
    type(fields()[0], text);
    expect(fields()[0]?.value).toBe(text);
    expect(one(".ask-long").textContent).toContain("en fazla 20.000 karakter");
    expect(button("Gönder").disabled).toBe(true);
    type(fields()[0], text.slice(1));
    expect(document.querySelector(".ask-long")).toBeNull();
    expect(button("Gönder").disabled).toBe(false);
  });

  test("a request with no readable question can only be skipped", () => {
    const id = newRequest();
    show({ session: session("s1", [id]), items: asking(id, "AskUserQuestion", { questions: "?" }) });
    expect(one(".perm-main > h2").textContent).toBe("Claude izin istiyor: AskUserQuestion");
    expect([...document.querySelectorAll(".perm-actions button")].map((entry) => entry.textContent)).toEqual([
      "Atla",
    ]);
  });
});

const PLAN = "## Adımlar\n\n1. Dosyayı oluştur.\n2. <b>Kontrol</b> et.";

const FORM = {
  subtype: "elicitation",
  mcp_server_name: "bookings",
  message: "Hangi masa?",
  mode: "form",
  requested_schema: {
    type: "object",
    required: ["name", "guests"],
    properties: {
      name: { type: "string", title: "Ad", description: "Rezervasyon bu adla yapılır", maxLength: 40 },
      guests: { type: "integer", title: "Kişi", maximum: 8, default: 2 },
      window: { type: "boolean", title: "Cam kenarı", default: true },
      room: { type: "string", title: "Oda", enum: ["a", "b"], enumNames: ["Bahçe", "Salon"] },
      extras: { type: "array", title: "Ekler", items: { type: "string", enum: ["pasta", "müzik"] } },
    },
  },
};
const serverAsks = (requestId: string, request: object): ItemLike[] => [
  item("control_request", { type: "control_request", request_id: requestId, request }),
];
const inputs = (): HTMLInputElement[] => [
  ...document.querySelectorAll<HTMLInputElement>(".form-item input.input"),
];
const fill = (field: HTMLInputElement | undefined, text: string): void => {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(field, text);
    field?.dispatchEvent(new Event("input", { bubbles: true }));
  });
};
const faults = (): (string | null)[] =>
  [...document.querySelectorAll(".form-fault")].map((fault) => fault.textContent);
const cardLoaded = () => act(async () => Bun.sleep(30));

describe("the card of an MCP server", () => {
  test("shows the form with the server's names and values, says what is wrong, and sends typed values", async () => {
    const id = newRequest();
    show({ session: session("s1", [id]), items: serverAsks(id, FORM) });
    await cardLoaded();
    expect(one(".asked > h2").textContent).toBe("bookings sunucusu senden bilgi istiyor");
    expect(one(".form-says").textContent).toBe("Hangi masa?");
    expect([...document.querySelectorAll(".form-name")].map((name) => name.textContent)).toEqual([
      "Ad",
      "Kişi",
      "Oda (isteğe bağlı)",
      "Ekler (isteğe bağlı)",
    ]);
    expect(inputs().map(({ value }) => value)).toEqual(["", "2"]);
    expect(faults()).toEqual([]);
    await tap(".perm-actions button", "Gönder");
    expect(faults()).toEqual(["Bu alanı doldur"]);
    expect(document.activeElement).toBe(inputs()[0] ?? null);
    expect(said).toEqual([]);
    fill(inputs()[0], "Ada");
    fill(inputs()[1], "12");
    expect(faults()).toEqual(["En çok 8 olabilir"]);
    fill(inputs()[1], "3");
    expect(faults()).toEqual([]);
    await tap(".ask-opt", "Cam kenarı");
    await tap(".ask-opt", "Salon");
    await tap(".ask-opt", "müzik");
    press(inputs()[0], "Enter");
    expect(said).toEqual([
      {
        requestId: id,
        allow: true,
        detail: { form: { name: "Ada", guests: 3, window: false, room: "b", extras: ["müzik"] } },
      },
    ]);
    expect(one(".ev-asked summary").textContent).toBe("bookings sunucusuna cevap verildi");
    await settleKit(() => settle?.reject(new Error("offline")));
    expect(inputs().map(({ value }) => value)).toEqual(["Ada", "3"]);
    await tap(".perm-actions button", "Reddet");
    expect(said.at(-1)).toEqual({ requestId: id, allow: false, detail: undefined });
    show({ session: session("s1", []), items: [...serverAsks(id, FORM), answered(id, { allow: false })] });
    expect(one(".ev-asked summary").textContent).toBe("bookings sunucusunun isteği reddedildi");
  });

  test("a page opens in its own tab and only a web address becomes a link", async () => {
    const page = { subtype: "elicitation", mcp_server_name: "bookings", message: "Giriş yap", mode: "url" };
    const id = newRequest();
    show({ session: session("s1", [id]), items: serverAsks(id, { ...page, url: "https://example.org/a" }) });
    await cardLoaded();
    const link = one("a.form-page");
    expect([link.getAttribute("href"), link.getAttribute("target"), link.getAttribute("rel")]).toEqual([
      "https://example.org/a",
      "_blank",
      "noopener noreferrer",
    ]);
    await tap(".perm-actions button", "Tamamladım, devam et");
    expect(said).toEqual([{ requestId: id, allow: true, detail: undefined }]);
    const bad = newRequest();
    show({
      session: session("s1", [bad]),
      items: serverAsks(bad, { ...page, url: "javascript:alert(1)" }),
    });
    await cardLoaded();
    expect(document.querySelector("a.form-page")).toBeNull();
    expect([...document.querySelectorAll(".perm-actions button")].map((entry) => entry.textContent)).toEqual([
      "Reddet",
    ]);
  });
});

describe("the plan card", () => {
  test("shows the plan as Markdown without raw HTML, and approving folds it to one line that still opens", async () => {
    const id = newRequest();
    const items = asking(id, "ExitPlanMode", { plan: PLAN });
    show({ session: session("s1", [id], { permissionMode: "plan" }), items });
    expect(document.querySelectorAll(".plan ol > li")).toHaveLength(2);
    expect(document.querySelector(".plan b")).toBeNull();
    expect(one(".plan").textContent).toContain("<b>Kontrol</b>");
    expect(document.querySelector(".plan-more")).toBeNull();
    expect(document.querySelectorAll(".ev-step")).toHaveLength(0);
    await tap(".perm-actions button", "Onayla, bana sorsun");
    expect(said).toEqual([{ requestId: id, allow: true, detail: { mode: "default" } }]);
    expect(one(".ev-asked summary").textContent).toBe("Plan onaylandı:Elle onay");
    show({
      session: session("s1", []),
      items: [
        ...items,
        answered(id, { allow: true, mode: "default" }),
        toolResult(id, "User has approved your plan.", false),
      ],
    });
    expect(one(".ev-asked summary").textContent).toBe("Plan onaylandı:Elle onay");
    expect(one(".plan-read").textContent).toContain("Dosyayı oluştur.");
    expect(document.querySelectorAll(".chat-list > li")).toHaveLength(1);
  });

  test("Claude may go on by itself: in auto mode where the account has it, else by accepting edits", async () => {
    for (const [offered, mode, name] of [
      [true, "auto", "Otomatik"],
      [false, "acceptEdits", "Düzenlemeleri kabul et"],
    ] as const) {
      said.length = 0;
      const id = newRequest();
      const items = asking(id, "ExitPlanMode", { plan: PLAN }, { auto_mode_offered: offered });
      show({ session: session("s1", [id], { permissionMode: "plan" }), items });
      await tap(".perm-actions button", "Onayla, kendisi yapsın");
      expect(said).toEqual([{ requestId: id, allow: true, detail: { mode } }]);
      expect(one(".ev-asked summary").textContent).toBe(`Plan onaylandı:${name}`);
      act(() => root?.unmount());
      root = null;
    }
  });

  test("a plan answered in another way than on the card says only that it was approved", () => {
    const id = newRequest();
    const items = asking(id, "ExitPlanMode", { plan: PLAN });
    show({ session: session("s1", []), items: [...items, answered(id, { allow: true })] });
    expect(one(".ev-asked summary").textContent).toBe("Plan onaylandı");
  });

  test("a change request needs text, sends it as the denial and shows it in every browser", async () => {
    const id = newRequest();
    const items = asking(id, "ExitPlanMode", { plan: PLAN });
    show({ session: session("s1", [id]), items });
    await tap(".perm-actions button", "Düzelt");
    expect(document.activeElement).toBe(fields()[0] ?? null);
    expect(button("Gönder").disabled).toBe(true);
    type(fields()[0], "   ");
    press(fields()[0], "Enter", { ctrlKey: true });
    expect(said).toEqual([]);
    type(fields()[0], "x".repeat(ANSWER_LIMITS.messageChars + 1));
    press(fields()[0], "Enter", { ctrlKey: true });
    expect(said).toEqual([]);
    expect(one(".ask-long").textContent).toContain("Gönderilemeyecek kadar uzun");
    type(fields()[0], " Önce testleri yaz. ");
    await tap(".perm-actions button", "Gönder");
    expect(said).toEqual([{ requestId: id, allow: false, detail: { message: "Önce testleri yaz." } }]);
    expect(one(".ev-asked summary").textContent).toBe("Düzeltme istendi:Önce testleri yaz.");
    await settleKit(() => settle?.reject(new Error("offline")));
    expect(fields()[0]?.value).toBe(" Önce testleri yaz. ");
    act(() => root?.unmount());
    root = null;
    show({
      session: session("s1", []),
      items: [...items, answered(id, { allow: false, message: "Önce testleri yaz." })],
    });
    expect(one(".ev-asked summary").textContent).toBe("Düzeltme istendi:Önce testleri yaz.");
  });

  test("only a long plan is cut, and it opens in place", async () => {
    const id = newRequest();
    const plan = Array.from({ length: 30 }, (_, index) => `- adım ${index + 1}`).join("\n");
    show({ session: session("s1", [id]), items: asking(id, "ExitPlanMode", { plan }) });
    expect(one(".plan").dataset.cut).toBe("true");
    await tap(".plan-more", "Planın tamamını göster");
    expect(one(".plan").dataset.cut).toBeUndefined();
    expect(one(".plan-more").textContent).toBe("Daralt");
    expect(isLongPlan("a\n\n".repeat(20))).toBe(false);
    expect(isLongPlan("a".repeat(90 * 21))).toBe(true);
  });
});

test("a refused mode names both modes in the reader's words, and an unknown one stays out of the text", () => {
  expect(noticeLabel(tr, "mode_refused", { mode: "auto", now: "acceptEdits" })).toBe(
    'Claude "Otomatik" modunu kabul etmedi; mod "Düzenlemeleri kabul et" olarak kaldı',
  );
  expect(noticeLabel(tr, "mode_refused", { mode: "<b>", now: null })).toBe(
    'Claude "?" modunu kabul etmedi; mod "?" olarak kaldı',
  );
});

describe("answers", () => {
  const question = {
    question: "Q",
    header: "",
    multiSelect: true,
    options: [
      { label: "a", description: "" },
      { label: "b", description: "" },
    ],
  };
  test("the labels count for the length of an answer, and nothing chosen is no answer", () => {
    expect(answersTo([question], new Map())).toBeNull();
    const own = (text: string) => new Map([["Q", { labels: ["b", "a"], own: true, text }]]);
    const most = "x".repeat(ANSWER_LIMITS.chars - 6);
    expect(answersTo([question], own(most))).toEqual({ Q: `a, b, ${most}` });
    expect(isTooLong([question], own(most))).toBe(false);
    expect(answersTo([question], own(`${most}y`))).toBeNull();
    expect(isTooLong([question], own(`${most}y`))).toBe(true);
  });
});
