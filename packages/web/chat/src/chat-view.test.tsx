import { afterEach, describe, expect, jest, spyOn, test } from "bun:test";
import { type ItemLike, presentItems } from "@apex-hub/core-transcript";
import { HubError } from "@apex-hub/protocol";
import { createI18n, LOCALES, problemCatalog } from "@apex-hub/web-kit";
import { PHONE, settleKit, widthOf } from "@apex-hub/web-kit/testing";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { type ChatSession, ChatView, stabilizeRows } from "./chat-view";
import { ContextPanel } from "./context-panel";
import { CONTEXT_STRINGS } from "./context-strings";
import { type DraftPort, memoryDrafts } from "./drafts";
import { renderMarkdown } from "./markdown";
import type { ForkFrom } from "./message-menu";
import { ModePanel } from "./mode-panel";
import { type ChatModel, modelName } from "./options";
import { closest, type HubSlashCommand, type SlashCommandInfo, slashEntries } from "./slash-menu";
import { CHAT_STRINGS } from "./strings";

let root: Root | null = null;

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
  widthOf();
});

const i18n = (() => {
  const value = createI18n("tr");
  for (const l of LOCALES) {
    value.add("chat", l, { ...CHAT_STRINGS[l], ...CONTEXT_STRINGS[l] });
    value.add(
      "problem",
      l,
      problemCatalog({
        claude_missing: ["{machine} makinesinde Claude Code yok.", "Kur."],
        folder_gone: ["{folder} klasörü yok.", "Geri koy."],
        machine_lost: ["{machine} bağlantısı koptu."],
        claude_unwritable: [
          "Hub {machine} makinesindeki Claude'u görüyor ama ona yazamıyor.",
          "Hub yeniden bağlanmayı deniyor. Böyle kalırsa Durdur'a bas, sonra mesajını gönder; Claude yeniden başlar.",
        ],
      }),
    );
  }
  return value;
})();

let seq = 0;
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

const LEVELS = ["low", "medium", "high", "xhigh", "max"];
const MODELS: readonly ChatModel[] = [
  { value: "default", resolved: "claude-opus-5-5", label: "Default (recommended)", efforts: LEVELS },
  { value: "opus", resolved: "claude-opus-5-5", label: "Opus", efforts: LEVELS },
  { value: "sonnet", resolved: "claude-sonnet-5-5", label: "Sonnet", efforts: LEVELS },
  { value: "haiku", resolved: "claude-haiku-5-5", label: "Haiku", efforts: LEVELS },
];

const NO_TASKS: ChatSession["tasks"] = [];

const session = (overrides: Partial<ChatSession> = {}): ChatSession => ({
  id: "s1",
  title: "Deneme oturumu",
  machine: "dev-box",
  cwd: "~/proje",
  status: "ready",
  model: "opus",
  effort: null,
  appliedModel: "claude-opus-5-5",
  appliedEffort: null,
  models: MODELS,
  ultracode: false,
  ultracodeAvailable: null,
  permissionMode: "default",
  fileMode: null,
  archived: false,
  account: null,
  pending: new Set(),
  thinking: null,
  tasks: NO_TASKS,
  compacting: false,
  context: null,
  limits: null,
  ...overrides,
});

let calls: string[] = [];

const handlers = {
  onLoadOlder: () => {
    calls.push("older");
  },
  onSend: (text: string) => {
    calls.push(`send:${text}`);
  },
  onInterrupt: () => {
    calls.push("interrupt");
  },
  onStop: () => {
    calls.push("stop");
  },
  onAnswer: (id: string, allow: boolean, detail?: object) => {
    calls.push(`answer:${id}:${allow}${detail === undefined ? "" : `:${JSON.stringify(detail)}`}`);
  },
  onToggleSidebar: () => {
    calls.push("toggle");
  },
  onOptions: (options: object) => {
    calls.push(`options:${JSON.stringify(options)}`);
  },
  onRename: (title: string) => {
    calls.push(`rename:${title}`);
  },
  onArchive: (archived: boolean) => {
    calls.push(`archive:${archived}`);
  },
  onDelete: () => {
    calls.push("delete");
  },
  onAccount: (mode: string) => {
    calls.push(`account:${mode}`);
  },
};

const click = (element: Element | null | undefined): void => {
  act(() => (element as HTMLElement | null)?.click());
};

const press = (element: Element | null | undefined, key: string): void => {
  act(() => {
    element?.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
  });
};

const menuItems = (): HTMLButtonElement[] => [
  ...document.body.querySelectorAll<HTMLButtonElement>('[role="menu"] [role^="menuitem"]'),
];

const itemNamed = (name: string): HTMLButtonElement | undefined =>
  menuItems().find((button) => button.textContent === name);

function view(props: Partial<Parameters<typeof ChatView>[0]> = {}) {
  return (
    <ChatView
      modePanel={ModePanel}
      i18n={i18n}
      session={session()}
      items={[]}
      loaded={true}
      older="none"
      contextPanel={ContextPanel}
      {...handlers}
      {...props}
    />
  );
}

function render(props: Partial<Parameters<typeof ChatView>[0]> = {}) {
  calls = [];
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  act(() => root?.render(view(props)));
  return { container, calls };
}

describe("ChatView", () => {
  test("a session that runs in a loop says so beside its state", () => {
    const { container } = render({ session: session({ looping: true }) });
    const signs = () =>
      [...container.querySelectorAll(".topbar-meta [role=img]")].map((sign) =>
        sign.getAttribute("aria-label"),
      );
    expect(signs()).toEqual(["Döngüde çalışıyor"]);
    act(() => root?.render(view({ session: session() })));
    expect(signs()).toEqual([]);
  });

  test("shows the empty state in Turkish", () => {
    const { container } = render();
    expect(container.querySelector(".log-empty")?.textContent).toContain("Henüz mesaj yok");
    expect(container.querySelector(".topbar-title")?.textContent).toBe("Deneme oturumu");
    expect(container.querySelector(".state")?.textContent).toBe("hazır");
  });

  test("renders a turn and answers a pending permission", () => {
    seq = 0;
    const items = [
      item("user_input", { type: "user", message: { content: [{ type: "text", text: "listele" }] } }),
      item("assistant", {
        type: "assistant",
        message: {
          content: [
            { type: "text", text: "**Tamam**" },
            { type: "tool_use", id: "t1", name: "Bash", input: { command: "ls" } },
          ],
        },
      }),
      item("control_request", {
        type: "control_request",
        request_id: "r1",
        request: { subtype: "can_use_tool", tool_name: "Bash", input: { command: "rm x" } },
      }),
    ];
    const { container, calls } = render({
      items,
      session: session({ status: "waiting_answer", pending: new Set(["r1"]) }),
    });
    expect(container.querySelector(".bubble")?.textContent).toBe("listele");
    expect(container.querySelector(".typeset strong")?.textContent).toBe("Tamam");
    expect(container.querySelector(".fold-line b")?.textContent).toBe("Bash");
    expect(container.querySelector(".perm h2")?.textContent).toBe("Claude izin istiyor: Bash");
    const [allow, deny] = [...container.querySelectorAll<HTMLButtonElement>(".perm-actions button")];
    act(() => allow?.click());
    expect(allow?.disabled).toBe(true);
    act(() => deny?.click());
    expect(calls).toEqual(["answer:r1:true"]);
  });

  test("a card says what claude offers to keep, and the second button keeps it", () => {
    seq = 0;
    const rule = (ruleContent: string) => ({
      type: "addRules",
      rules: [{ toolName: "Bash", ruleContent }],
      behavior: "allow",
      destination: "localSettings",
    });
    const ask = (id: string, permission_suggestions: readonly object[]) =>
      item("control_request", {
        type: "control_request",
        request_id: id,
        request: {
          subtype: "can_use_tool",
          tool_name: "Bash",
          input: { command: "npm test" },
          permission_suggestions,
        },
      });
    const edits = { type: "setMode", mode: "acceptEdits", destination: "session" };
    const folder = { type: "addDirectories", directories: ["/var/log"], destination: "session" };
    const own = { type: "addDirectories", directories: ["/srv/shop"], destination: "session" };
    const { container, calls } = render({
      items: [ask("r1", [rule("npm *"), rule("node *"), edits, folder, own]), ask("r2", [])],
      session: session({
        cwd: "/srv/shop",
        status: "waiting_answer",
        pending: new Set(["r1", "r2"]),
      }),
    });
    const [first, second] = [...container.querySelectorAll(".perm")];
    expect([...(first?.querySelectorAll(".perm-keep") ?? [])].map((line) => line.textContent)).toEqual([
      "Bir daha sorma, bu oturumda: proje dosyalarını düzenleme, taşıma ve silme",
      "Bir daha sorma, Claude yeniden başlayana kadar: /var/log klasörü",
      "Bir daha sorma, bu makinede bu projenin her oturumunda: npm *node *",
    ]);
    const labels = (card: Element | undefined) =>
      [...(card?.querySelectorAll(".perm-actions button") ?? [])].map((button) => button.textContent);
    expect(labels(first)).toEqual(["İzin ver", "İzin ver, bir daha sorma", "Reddet"]);
    expect(labels(second)).toEqual(["İzin ver", "Reddet"]);
    expect(second?.querySelector(".perm-keep")).toBeNull();
    const keep = first?.querySelectorAll<HTMLButtonElement>(".perm-actions button")[1];
    const about = document.getElementById(keep?.getAttribute("aria-describedby") ?? "");
    expect(about?.textContent).toContain("npm *");
    act(() => keep?.click());
    expect(calls).toEqual(['answer:r1:true:{"always":true}']);
  });

  test("a card with a kept rule still names it, and plan mode does not offer to leave itself", () => {
    seq = 0;
    const ask = (id: string, suggestion: object) =>
      item("control_request", {
        type: "control_request",
        request_id: id,
        request: {
          subtype: "can_use_tool",
          tool_name: "Bash",
          input: { command: "npm test" },
          permission_suggestions: [suggestion],
        },
      });
    const rule = {
      type: "addRules",
      rules: [{ toolName: "Bash", ruleContent: "npm test" }],
      behavior: "allow",
      destination: "localSettings",
    };
    const edits = { type: "setMode", mode: "acceptEdits", destination: "session" };
    const items = [
      ask("r1", rule),
      item(
        "notice",
        { requestId: "r1", allow: true, always: true },
        { subtype: "permission_answer", visible: false },
      ),
      ask("r2", edits),
    ];
    const open = { status: "waiting_answer" as const, pending: new Set(["r2"]) };
    const { container } = render({ items, session: session(open) });
    const done = container.querySelector(".ev-perm-done");
    expect(done?.querySelector("b")?.textContent).toBe("Bash izni verildi, kural kaydedildi");
    expect(done?.querySelector(".perm-keep")?.textContent).toBe(
      "Bir daha sorma, bu makinede bu projenin her oturumunda: npm test",
    );
    const buttons = () => container.querySelectorAll(".perm-actions button").length;
    expect(buttons()).toBe(3);
    act(() => root?.render(view({ items, session: session({ ...open, permissionMode: "plan" }) })));
    expect([buttons(), container.querySelector(".perm .perm-keep")]).toEqual([2, null]);
  });

  test("a message in line says so and is taken back alone; one that was not sent says that", async () => {
    seq = 0;
    const said = (id: string) =>
      item("user_input", { message: { content: [{ type: "text", text: id }] } }, { opId: id });
    const life = (id: string, state: string) =>
      item("command_lifecycle", { command_uuid: id, state }, { visible: false });
    const items = [
      said("bir"),
      life("bir", "started"),
      said("iki"),
      life("iki", "queued"),
      said("üç"),
      life("üç", "queued"),
    ];
    let answer: () => void = () => undefined;
    const asked: (string | undefined)[] = [];
    const props = {
      session: session({ status: "busy" as const }),
      onTakeBack: (messageId?: string): Promise<void> => {
        asked.push(messageId);
        return new Promise((resolve) => {
          answer = resolve;
        });
      },
    };
    const { container } = render({ ...props, items });
    const marks = () =>
      [...container.querySelectorAll(".ev-user")].map((row) => row.querySelector(".ev-line"));
    expect(marks().map((mark) => mark?.textContent ?? null)).toEqual([
      null,
      "SıradaDüzenleSil",
      "SıradaDüzenleSil",
    ]);
    const button = marks()[1]?.querySelector("button");
    click(button);
    click(button);
    expect([asked, button?.disabled]).toEqual([["iki"], true]);
    await act(async () => answer());
    expect(button?.disabled).toBe(false);
    act(() => root?.render(view({ ...props, items: [...items, life("iki", "cancelled")] })));
    expect(marks().map((mark) => mark?.textContent ?? null)).toEqual([
      null,
      "Gönderilmedi",
      "SıradaDüzenleSil",
    ]);
  });

  test("a message in line waits below what Claude writes and thinks, and stays the same row when it is read", () => {
    seq = 0;
    const said = (id: string) =>
      item("user_input", { message: { content: [{ type: "text", text: id }] } }, { opId: id });
    const life = (id: string, state: string) =>
      item("command_lifecycle", { command_uuid: id, state }, { visible: false });
    const text = (words: string) =>
      item("assistant", { message: { content: [{ type: "text", text: words }] } });
    const busy = session({ status: "busy", thinking: { tokens: 10, seconds: 1 } });
    const first = [said("bir"), life("bir", "started"), text("ilk")];
    const going = { opId: "iki", text: "iki", accepted: true };
    const drafts = new Map([["m:x:0", "yazıyorum"]]);
    const { container } = render({ items: first, session: busy, outgoing: [going], drafts });
    const lines = () =>
      [...container.querySelectorAll(".chat-list > li")].map((row) =>
        row.className === "log-signs"
          ? "sign"
          : row.getAttribute("data-key") === "m:x:0"
            ? "draft"
            : (row.querySelector(".bubble, .typeset")?.textContent?.trim() ?? row.className),
      );
    expect(lines()).toEqual(["bir", "ilk", "draft", "sign", "iki"]);
    const row = container.querySelector('[data-key="u:iki"], [data-key$="iki"]');
    const draw = (items: readonly ItemLike[], more: Partial<Parameters<typeof view>[0]> = {}) =>
      act(() => root?.render(view({ items, session: busy, drafts, ...more })));
    const waits = [...first, said("iki"), life("iki", "queued")];
    draw(waits);
    expect(lines()).toEqual(["bir", "ilk", "draft", "sign", "iki"]);
    draw([...waits, text("sonra")], { drafts: new Map() });
    expect(lines()).toEqual(["bir", "ilk", "sonra", "sign", "iki"]);
    draw([...waits, text("sonra"), life("iki", "started"), text("okudum")], { drafts: new Map() });
    expect(lines()).toEqual(["bir", "ilk", "sonra", "iki", "okudum"]);
    expect(container.querySelector(".log-in > .log-thinking")).not.toBeNull();
    expect(row?.isConnected).toBe(true);
  });

  test("a text that Claude finished writing does not come back below the steps of a long turn", () => {
    seq = 0;
    const text = "Önce koda bakıyorum.";
    const steps = Array.from({ length: 60 }, (_, index) =>
      item("assistant", {
        message: {
          id: `msg_${index + 2}`,
          content: [{ type: "tool_use", id: `t${index}`, name: "Bash", input: { command: "ls" } }],
        },
      }),
    );
    const { container } = render({
      session: session({ status: "busy" }),
      items: [item("assistant", { message: { id: "msg_1", content: [{ type: "text", text }] } }), ...steps],
      drafts: new Map([
        ["m:msg_1:0", text],
        ["m:msg_99:0", "Şimdi yazıyorum"],
      ]),
    });
    const drafts = [...container.querySelectorAll<HTMLElement>(".ev-text[data-draft]")];
    expect(drafts.map((row) => row.dataset.key)).toEqual(["m:msg_99:0"]);
  });

  test("an opened step shows all that Claude asked for and what came back", () => {
    seq = 0;
    const command = `cd /srv/shop && python - <<'EOF'\n${"print(1)\n".repeat(30)}EOF`;
    const { container } = render({
      items: [
        item("assistant", {
          message: { content: [{ type: "tool_use", id: "t1", name: "Bash", input: { command } }] },
        }),
        item("user", { message: { content: [{ type: "tool_result", tool_use_id: "t1", content: "1" }] } }),
      ],
    });
    expect(container.querySelector(".tool-asked")?.textContent).toBe(command);
    expect(container.querySelector(".tool-result")?.textContent).toBe("1");
  });

  test("a row is renewed when only its mark, its price or its end changed", () => {
    const base = { key: "k", seq: 1 } as const;
    const step = {
      ...base,
      type: "tool",
      toolUseId: "s1",
      name: "advisor",
      summary: "",
      input: {},
      steps: 0,
    } as const;
    for (const [before, after] of [
      [
        { ...base, type: "user", text: "a", state: "queued" },
        { ...base, type: "user", text: "a" },
      ],
      [
        { ...base, type: "result", ok: true, durationMs: 1, costUsd: null, reason: null },
        { ...base, type: "result", ok: true, durationMs: 1, costUsd: 0.5, reason: null },
      ],
      [
        { ...step, result: null },
        { ...step, result: null, cut: true },
      ],
    ] as const) {
      const known = new Map([[before.key, before]]);
      expect(stabilizeRows(known, [after]).rows[0] === after).toBe(true);
      expect(stabilizeRows(known, [{ ...before }]).rows[0] === before).toBe(true);
    }
  });

  test("a picture that Claude looked at is drawn when the step is opened", () => {
    seq = 0;
    const source = { type: "base64", media_type: "image/png", data: "iVBO" };
    const { container } = render({
      items: [
        item("assistant", {
          message: { content: [{ type: "tool_use", id: "t1", name: "Read", input: { file_path: "a.png" } }] },
        }),
        item("user", {
          message: {
            content: [{ type: "tool_result", tool_use_id: "t1", content: [{ type: "image", source }] }],
          },
        }),
      ],
    });
    const details = container.querySelector("details");
    expect(container.querySelector(".tool-pics img")).toBeNull();
    act(() => {
      details?.setAttribute("open", "");
      details?.dispatchEvent(new Event("toggle"));
    });
    expect(container.querySelector(".tool-pics img")?.getAttribute("src")).toBe("data:image/png;base64,iVBO");
    expect(container.querySelector(".fold-note")).toBeNull();
  });

  test("an interrupt is told as one also in the middle of a command, a refusal names who refused", () => {
    seq = 0;
    const end = (reason: string) =>
      item("result", {
        is_error: true,
        terminal_reason: reason,
        duration_ms: 2000,
        num_turns: 1,
        result: "Prompt is too long",
      });
    const { container } = render({
      items: [
        item("assistant", {
          message: {
            content: [{ type: "tool_use", id: "t1", name: "Bash", input: { command: "rm -rf x" } }],
          },
        }),
        item(
          "system",
          { subtype: "permission_denied", tool_use_id: "t1", decision_reason_type: "classifier" },
          { subtype: "permission_denied", visible: false },
        ),
        end("aborted_tools"),
        end("aborted_streaming"),
        end("prompt_too_long"),
      ],
    });
    const ends = [...container.querySelectorAll(".ev-turn")];
    expect(
      ends.map((end) => end.querySelector(".marker")?.textContent?.replace(/ · [^·]*:\d\d(?= ·)/, "")),
    ).toEqual(["Tur kesildi · 2 sn", "Tur kesildi · 2 sn", "Tur hata verdi · 2 sn"]);
    expect(ends.map((end) => end.querySelector(".turn-why")?.textContent ?? null)).toEqual([
      null,
      null,
      "Prompt is too long",
    ]);
    expect(container.querySelector(".fold-line")?.textContent).toContain("Güvenlik denetimi izin vermedi");
  });

  test("the advisor has a row of its own while Claude waits for it and after", () => {
    seq = 0;
    const ask = item("assistant", {
      message: { id: "m1", content: [{ type: "server_tool_use", id: "s1", name: "advisor", input: {} }] },
    });
    const { container } = render({ items: [ask], session: session({ status: "busy" }) });
    const row = () => container.querySelector(".ev-step");
    expect(row()?.querySelector("b")?.textContent).toBe("Danışman");
    expect(row()?.querySelector(".fold-said")?.textContent).toBe("daha güçlü bir model yapılan işe bakıyor");
    expect(row()?.hasAttribute("data-pending")).toBe(true);
    const content = { type: "advisor_redacted_result", encrypted_content: "Eu" };
    const told = item(
      "assistant",
      { message: { id: "m1", content: [{ type: "advisor_tool_result", tool_use_id: "s1", content }] } },
      { ts: 94_000 },
    );
    act(() => root?.render(view({ items: [ask, told], session: session({ status: "busy" }) })));
    expect(row()?.querySelector(".fold-line")?.textContent).toBe(
      "DanışmanClaude'a görüşünü bildirdi1 dk 34 sn",
    );
    expect(row()?.querySelector(".fold-note")?.textContent).toContain("Yalnız Claude okuyabiliyor");
    const end = item("result", { is_error: true, terminal_reason: "aborted_streaming", duration_ms: 5 });
    act(() => root?.render(view({ items: [ask, end] })));
    expect(row()?.querySelector(".fold-said")?.textContent).toBe("cevap vermeden yarıda kaldı");
    expect([row()?.hasAttribute("data-pending"), row()?.querySelector(".tool-spin")]).toEqual([false, null]);
  });

  test("a pause at Anthropic is told with the reason and the time that is left, only while Claude works", () => {
    seq = 0;
    const paused = item(
      "system",
      { subtype: "api_retry", attempt: 3, max_retries: 10, retry_delay_ms: 60_000, error_status: 529 },
      { subtype: "api_retry", visible: false, ts: Date.now() - 48_000 },
    );
    const { container } = render({ items: [paused], session: session({ status: "busy" }) });
    expect(container.querySelector(".log-thinking")?.textContent).toMatch(
      /^Anthropic'in sunucuları dolu · Claude 1[12] sn sonra yeniden deneyecek \(3\/10\)$/,
    );
    act(() => root?.render(view({ items: [paused] })));
    expect(container.querySelector(".log-thinking")).toBeNull();
  });

  test("an answered request shows no buttons", () => {
    seq = 0;
    const items = [
      item("control_request", {
        type: "control_request",
        request_id: "r1",
        request: { subtype: "can_use_tool", tool_name: "Bash", input: { command: "ls" } },
      }),
    ];
    const { container } = render({ items });
    expect(container.querySelector(".perm")).toBeNull();
    expect(container.querySelector(".ev-perm-done")?.getAttribute("data-outcome")).toBe("withdrawn");
    const answered = render({
      items: [
        ...items,
        item("notice", { requestId: "r1", allow: false }, { subtype: "permission_answer", visible: false }),
      ],
    });
    expect(answered.container.querySelector(".ev-perm-done b")?.textContent).toBe("Bash reddedildi");
    expect(answered.container.querySelector(".ev-perm-done code")?.textContent).toBe("ls");
  });

  test("animates only rows that arrive after the session is shown", () => {
    seq = 0;
    const first = [
      item("user_input", { type: "user", message: { content: [{ type: "text", text: "bir" }] } }),
    ];
    const { container } = render({ items: first });
    expect(container.querySelector(".ev")?.hasAttribute("data-enter")).toBe(false);
    const second = [
      ...first,
      item("assistant", {
        type: "assistant",
        message: { content: [{ type: "tool_use", id: "t1", name: "Read", input: { file_path: "a.ts" } }] },
      }),
    ];
    act(() => root?.render(view({ items: second, session: session({ status: "busy" }) })));
    const rows = [...container.querySelectorAll(".ev")];
    expect(rows.map((row) => row.hasAttribute("data-enter"))).toEqual([false, true]);
    expect(container.querySelector(".chat")?.getAttribute("data-status")).toBe("busy");
    expect(rows[1]?.hasAttribute("data-pending")).toBe(true);
    expect(rows[1]?.querySelector(".tool-spin")).not.toBeNull();
    const third = [
      ...second,
      item("user", {
        type: "user",
        message: { content: [{ type: "tool_result", tool_use_id: "t1", content: "ok", is_error: false }] },
      }),
    ];
    act(() => root?.render(view({ items: third })));
    expect(container.querySelectorAll(".ev")[1]?.hasAttribute("data-pending")).toBe(false);
    expect(container.querySelector(".tool-spin")).toBeNull();
    act(() => root?.render(view({ items: third, session: session({ id: "s2" }) })));
    expect([...container.querySelectorAll(".ev")].some((row) => row.hasAttribute("data-enter"))).toBe(false);
  });

  test("keeps the newest output in view only while the reader is at the bottom", () => {
    const observers: { callback: (entries: ResizeObserverEntry[]) => void; targets: Element[] }[] = [];
    const original = globalThis.ResizeObserver;
    class StubObserver {
      private readonly entry: (typeof observers)[number];
      constructor(callback: (entries: ResizeObserverEntry[]) => void) {
        this.entry = { callback, targets: [] };
        observers.push(this.entry);
      }
      observe(target: Element): void {
        this.entry.targets.push(target);
      }
      unobserve(): void {}
      disconnect(): void {}
    }
    globalThis.ResizeObserver = StubObserver as unknown as typeof ResizeObserver;
    try {
      const { container } = render();
      const log = container.querySelector<HTMLElement>(".log");
      if (log === null) {
        throw new Error("no log");
      }
      const watcher = observers.find((observer) => observer.targets.includes(log));
      const callbacks = [() => watcher?.callback([])];
      Object.defineProperty(log, "clientHeight", { configurable: true, value: 400 });
      Object.defineProperty(log, "scrollHeight", { configurable: true, value: 1000 });
      act(() => callbacks[0]?.());
      expect(log.scrollTop).toBe(600);
      Object.defineProperty(log, "scrollHeight", { configurable: true, value: 900 });
      log.scrollTop = 500;
      act(() => callbacks[0]?.());
      Object.defineProperty(log, "scrollHeight", { configurable: true, value: 3000 });
      log.dispatchEvent(new Event("scroll"));
      act(() => callbacks[0]?.());
      expect(log.scrollTop).toBe(2600);
      Object.defineProperty(log, "scrollHeight", { configurable: true, value: 1000 });
      log.scrollTop = 600;
      act(() => callbacks[0]?.());
      log.scrollTop = 100;
      log.dispatchEvent(new Event("scroll"));
      Object.defineProperty(log, "scrollHeight", { configurable: true, value: 1200 });
      act(() => callbacks[0]?.());
      expect(log.scrollTop).toBe(100);
      log.scrollTop = 790;
      log.dispatchEvent(new Event("scroll"));
      act(() => callbacks[0]?.());
      expect(log.scrollTop).toBe(800);
    } finally {
      globalThis.ResizeObserver = original;
    }
  });

  test("a new row does not pull a reader who scrolled up, but sending or switching does", () => {
    seq = 0;
    const text = (value: string) =>
      item("user_input", { type: "user", message: { content: [{ type: "text", text: value }] } });
    const first = [text("bir")];
    const { container } = render({ items: first });
    const log = container.querySelector<HTMLElement>(".log");
    const area = container.querySelector("textarea");
    if (log === null || area === null) {
      throw new Error("no log");
    }
    Object.defineProperty(log, "clientHeight", { configurable: true, value: 400 });
    Object.defineProperty(log, "scrollHeight", { configurable: true, value: 2000 });
    log.scrollTop = 1600;
    log.dispatchEvent(new Event("scroll"));
    log.scrollTop = 300;
    log.dispatchEvent(new Event("scroll"));
    const second = [...first, text("iki")];
    act(() => root?.render(view({ items: second })));
    expect(log.scrollTop).toBe(300);
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
      setter?.call(area, "üç");
      area.dispatchEvent(new Event("input", { bubbles: true }));
    });
    act(() =>
      area.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true })),
    );
    const third = [...second, text("üç")];
    act(() => root?.render(view({ items: third })));
    expect(log.scrollTop).toBe(2000);
    log.scrollTop = 300;
    log.dispatchEvent(new Event("scroll"));
    act(() => root?.render(view({ items: [text("dört")], session: session({ id: "s2" }) })));
    expect(log.scrollTop).toBe(2000);
  });

  test("switching to a shorter session keeps following even when the browser clamps the scroll", () => {
    const original = globalThis.ResizeObserver;
    const callbacks: ((entries: ResizeObserverEntry[]) => void)[] = [];
    class StubObserver {
      constructor(callback: (entries: ResizeObserverEntry[]) => void) {
        callbacks.push(callback);
      }
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    }
    globalThis.ResizeObserver = StubObserver as unknown as typeof ResizeObserver;
    try {
      seq = 0;
      const text = (value: string) =>
        item("user_input", { type: "user", message: { content: [{ type: "text", text: value }] } });
      const { container } = render({ items: [text("bir")] });
      const log = container.querySelector<HTMLElement>(".log");
      if (log === null) {
        throw new Error("no log");
      }
      Object.defineProperty(log, "clientHeight", { configurable: true, value: 400 });
      Object.defineProperty(log, "scrollHeight", { configurable: true, value: 5400 });
      act(() => {
        for (const callback of callbacks) {
          callback([]);
        }
      });
      expect(log.scrollTop).toBe(5000);
      const other = [text("iki")];
      act(() => root?.render(view({ items: other, session: session({ id: "s2" }) })));
      log.scrollTop = 600;
      Object.defineProperty(log, "scrollHeight", { configurable: true, value: 3000 });
      log.dispatchEvent(new Event("scroll"));
      act(() => root?.render(view({ items: [...other, text("üç")], session: session({ id: "s2" }) })));
      act(() => {
        for (const callback of callbacks) {
          callback([]);
        }
      });
      expect(log.scrollTop).toBe(2600);
    } finally {
      globalThis.ResizeObserver = original;
    }
  });

  test("content growing above does not stop a reader at the bottom from following", () => {
    seq = 0;
    const text = (value: string) =>
      item("user_input", { type: "user", message: { content: [{ type: "text", text: value }] } });
    const first = [text("bir")];
    const { container } = render({ items: first });
    const log = container.querySelector<HTMLElement>(".log");
    if (log === null) {
      throw new Error("no log");
    }
    Object.defineProperty(log, "clientHeight", { configurable: true, value: 400 });
    Object.defineProperty(log, "scrollHeight", { configurable: true, value: 2000 });
    log.scrollTop = 1600;
    log.dispatchEvent(new Event("scroll"));
    Object.defineProperty(log, "scrollHeight", { configurable: true, value: 3000 });
    log.dispatchEvent(new Event("scroll"));
    act(() => root?.render(view({ items: [...first, text("iki")] })));
    expect(log.scrollTop).toBe(3000);
  });

  test("an open request is not inert and the waiting dot holds still", () => {
    seq = 0;
    const items = [
      item("control_request", {
        type: "control_request",
        request_id: "r1",
        request: { subtype: "can_use_tool", tool_name: "Bash", input: { command: "ls" } },
      }),
    ];
    const { container } = render({
      items,
      session: session({ status: "waiting_answer", pending: new Set(["r1"]) }),
    });
    expect(
      [...container.querySelectorAll<HTMLButtonElement>(".perm-actions button")].map(
        (button) => button.disabled,
      ),
    ).toEqual([false, false]);
    expect(container.querySelector(".state .sdot")?.classList.contains("ping")).toBe(false);
    expect(container.querySelector(".state")?.getAttribute("data-status")).toBe("waiting_answer");
  });

  test("Ctrl+Enter sends, an empty box shows interrupt while busy, and stop calls back", () => {
    const { container, calls } = render({
      session: session({ status: "busy", thinking: { tokens: 1500, seconds: 3 } }),
    });
    expect(container.querySelector(".log-thinking")?.textContent).toContain("Düşünüyor");
    const interrupt = container.querySelector<HTMLButtonElement>('button[data-tip="Kes"]');
    act(() => interrupt?.click());
    const area = container.querySelector("textarea");
    if (area === null) {
      throw new Error("no textarea");
    }
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
      setter?.call(area, "  merhaba  ");
      area.dispatchEvent(new Event("input", { bubbles: true }));
    });
    act(() => {
      area.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true }));
    });
    act(() => container.querySelector<HTMLButtonElement>(".btn-destructive")?.click());
    expect(calls).toEqual(["interrupt", "send:merhaba", "stop"]);
    expect(area.value).toBe("");
  });

  test("switching sessions does not replay the send button, only a real swap animates it, and loading marks the log busy", () => {
    const { container } = render({ loaded: false });
    expect(container.querySelector(".log")?.getAttribute("aria-busy")).toBe("true");
    const button = () => container.querySelector(".prompt-bar .btn-round");
    expect(button()?.hasAttribute("data-swap")).toBe(false);
    act(() => root?.render(view({ session: session({ id: "s2", title: "Başka" }) })));
    expect(container.querySelector(".log")?.hasAttribute("aria-busy")).toBe(false);
    expect(button()?.hasAttribute("data-swap")).toBe(false);
    act(() => root?.render(view({ session: session({ id: "s2", title: "Başka", status: "busy" }) })));
    expect(button()?.getAttribute("aria-label")).toBe("Kes");
    expect(button()?.hasAttribute("data-swap")).toBe(true);
    act(() =>
      root?.render(view({ session: session({ id: "s2", title: "Başka", status: "waiting_answer" }) })),
    );
    expect(button()?.getAttribute("aria-label")).toBe("Kes");
  });

  test("the chosen send key and width apply, and the gear opens the settings", () => {
    const key = (area: HTMLTextAreaElement, init: KeyboardEventInit): void =>
      act(() => {
        area.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, ...init }));
      });
    const write = (area: HTMLTextAreaElement, value: string): void =>
      act(() => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(area, value);
        area.dispatchEvent(new Event("input", { bubbles: true }));
      });
    const plain = render({ session: session({ id: "keys-plain" }) });
    const plainArea = plain.container.querySelector("textarea");
    if (plainArea === null) {
      throw new Error("no textarea");
    }
    expect(plain.container.querySelector(".chat")?.getAttribute("data-width")).toBe("normal");
    expect(plain.container.querySelector('[aria-label="Ayarlar"]') === null).toBe(true);
    write(plainArea, "bir");
    key(plainArea, {});
    expect(plain.calls).toEqual([]);
    act(() => root?.unmount());
    const tuned = render({
      session: session({ id: "keys-enter" }),
      sendKey: "enter",
      chatWidth: "wide",
      onSettings: () => calls.push("settings"),
    });
    const area = tuned.container.querySelector("textarea");
    if (area === null) {
      throw new Error("no textarea");
    }
    expect(tuned.container.querySelector(".chat")?.getAttribute("data-width")).toBe("wide");
    expect(area.placeholder).toContain("Enter gönderir, Shift+Enter yeni satır");
    write(area, "iki");
    key(area, { shiftKey: true });
    key(area, { isComposing: true });
    expect(tuned.calls).toEqual([]);
    key(area, {});
    write(area, "üç");
    key(area, { ctrlKey: true });
    click(tuned.container.querySelector('.topbar [aria-label="Ayarlar"]'));
    expect(tuned.calls).toEqual(["send:iki", "send:üç", "settings"]);
  });

  test("on a touch-only screen a suggestion has a button of its own that writes it into the box", () => {
    const real = window.matchMedia;
    window.matchMedia = (query) =>
      Object.defineProperty(real.call(window, query), "matches", { value: query === "(pointer: coarse)" });
    try {
      const { container } = render({
        ideas: true,
        session: session({ id: "idea-touch" }),
        items: [
          item("user_input", { message: { content: [{ type: "text", text: "düzelt" }] } }),
          item("result", { is_error: false }),
          item("prompt_suggestion", { suggestion: "testleri çalıştır" }, { visible: false }),
        ],
      });
      const area = container.querySelector<HTMLTextAreaElement>(".composer textarea");
      const use = () => container.querySelector<HTMLButtonElement>(".idea-use");
      expect([area?.placeholder, use()?.textContent]).toEqual(["testleri çalıştır", "Öneriyi kullan"]);
      expect(container.querySelector(".idea-take")).toBeNull();
      click(use());
      expect([area?.value, use()]).toEqual(["testleri çalıştır", null]);
    } finally {
      window.matchMedia = real;
    }
  });

  test("on a touch-only screen Enter keeps adding lines even when it is set to send", () => {
    const real = window.matchMedia;
    window.matchMedia = (query) =>
      Object.defineProperty(real.call(window, query), "matches", { value: query === "(pointer: coarse)" });
    try {
      const { container, calls } = render({ session: session({ id: "keys-touch" }), sendKey: "enter" });
      const area = container.querySelector("textarea");
      if (area === null) {
        throw new Error("no textarea");
      }
      expect(area.placeholder).toBe("Claude'a yaz…");
      act(() => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(area, "satır");
        area.dispatchEvent(new Event("input", { bubbles: true }));
      });
      act(() => {
        area.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      });
      expect(calls).toEqual([]);
    } finally {
      window.matchMedia = real;
    }
  });
});

describe("composer drafts", () => {
  function draftPort() {
    const texts = new Map<string, string>();
    const listeners = new Set<(sessionId: string, text: string) => void>();
    const log: string[] = [];
    const port: DraftPort & { other(sessionId: string, text: string): void } = {
      read: (sessionId: string) => texts.get(sessionId) ?? "",
      write: (sessionId: string, text: string) => {
        log.push(`${sessionId}=${text}`);
        if (text.trim() === "") {
          texts.delete(sessionId);
        } else {
          texts.set(sessionId, text);
        }
        for (const listener of [...listeners]) {
          listener(sessionId, text);
        }
      },
      watch: (listener: (sessionId: string, text: string) => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      other: (sessionId: string, text: string) => {
        if (text === "") {
          texts.delete(sessionId);
        } else {
          texts.set(sessionId, text);
        }
        act(() => {
          for (const listener of listeners) {
            listener(sessionId, text);
          }
        });
      },
    };
    return { port, texts, log };
  }

  const box = (container: ParentNode): HTMLTextAreaElement => {
    const area = container.querySelector("textarea");
    if (area === null) {
      throw new Error("no textarea");
    }
    return area;
  };

  const typeInto = (area: HTMLTextAreaElement, value: string): void =>
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(area, value);
      area.dispatchEvent(new Event("input", { bubbles: true }));
    });

  const ctrlEnter = (area: HTMLTextAreaElement): void =>
    act(() => {
      area.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true }));
    });

  test("every keystroke is kept, and the text comes back when the session opens again", () => {
    const { port, texts } = draftPort();
    const first = render({ composerDrafts: port });
    typeInto(box(first.container), "yarım kalan mesaj");
    expect(texts.get("s1")).toBe("yarım kalan mesaj");
    act(() => root?.unmount());
    root = null;
    const again = render({ composerDrafts: port });
    expect(box(again.container).value).toBe("yarım kalan mesaj");
    typeInto(box(again.container), "   ");
    expect(texts.has("s1")).toBe(false);
  });

  test("sending clears the kept text in the same moment, so closing the tab right after cannot bring it back", () => {
    const { port, texts, log } = draftPort();
    const saw: string[] = [];
    const first = render({
      composerDrafts: port,
      onSend: (text: string) => {
        saw.push(`${text}|draft=${texts.get("s1") ?? ""}`);
        return new Promise<void>(() => undefined);
      },
    });
    const area = box(first.container);
    typeInto(area, "  gönderilen  ");
    ctrlEnter(area);
    expect(saw).toEqual(["gönderilen|draft="]);
    expect(texts.has("s1")).toBe(false);
    expect(log.at(-1)).toBe("s1=");
    act(() => root?.unmount());
    root = null;
    const reopened = render({ composerDrafts: port });
    expect(box(reopened.container).value).toBe("");
  });

  test("a send the hub refuses brings its text back, in front of anything typed since", async () => {
    const { port, texts } = draftPort();
    let refuse: (error: Error) => void = () => undefined;
    const first = render({
      composerDrafts: port,
      onSend: () =>
        new Promise<void>((_, reject) => {
          refuse = reject;
        }),
    });
    const area = box(first.container);
    typeInto(area, "ilk");
    ctrlEnter(area);
    expect(area.value).toBe("");
    await act(async () => refuse(new Error("session archived")));
    expect(area.value).toBe("ilk");
    expect(texts.get("s1")).toBe("ilk");
    expect(first.container.querySelector(".cstatus-err")).not.toBeNull();

    ctrlEnter(area);
    typeInto(area, "yeni yazı");
    await act(async () => refuse(new Error("session archived")));
    expect(area.value).toBe("ilk\n\nyeni yazı");
    expect(texts.get("s1")).toBe("ilk\n\nyeni yazı");
  });

  test("a refusal that arrives after the session was left and opened again still brings the text back", async () => {
    const { port, texts } = draftPort();
    let refuse: (error: Error) => void = () => undefined;
    const props = {
      composerDrafts: port,
      onSend: () =>
        new Promise<void>((_, reject) => {
          refuse = reject;
        }),
    };
    const page = render(props);
    typeInto(box(page.container), "giden");
    ctrlEnter(box(page.container));
    act(() => root?.render(view({ ...props, session: session({ id: "s2", title: "Öteki" }) })));
    expect(box(page.container).value).toBe("");
    act(() => root?.render(view(props)));
    expect(box(page.container).value).toBe("");
    await act(async () => refuse(new Error("session archived")));
    expect(box(page.container).value).toBe("giden");
    expect(texts.get("s1")).toBe("giden");
    expect(texts.has("s2")).toBe(false);
  });

  test("a send that fails at once brings the text straight back", async () => {
    const { port, texts } = draftPort();
    const page = render({
      composerDrafts: port,
      onSend: () => {
        throw new Error("no hub");
      },
    });
    const area = box(page.container);
    typeInto(area, "geri gelmeli");
    ctrlEnter(area);
    await act(async () => undefined);
    expect(area.value).toBe("geri gelmeli");
    expect(texts.get("s1")).toBe("geri gelmeli");
    expect(page.container.querySelector(".cstatus-err")).not.toBeNull();
  });

  test("a keystroke that lands right after a refused text came back builds on it instead of replacing it", async () => {
    const { port, texts } = draftPort();
    let refuse: (error: Error) => void = () => undefined;
    const page = render({
      composerDrafts: port,
      onSend: () =>
        new Promise<void>((_, reject) => {
          refuse = reject;
        }),
    });
    const area = box(page.container);
    typeInto(area, "ilk mesaj");
    ctrlEnter(area);
    typeInto(area, "yeni");
    await act(async () => {
      refuse(new Error("session archived"));
      await Promise.resolve();
      await Promise.resolve();
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(
        area,
        `${area.value}!`,
      );
      area.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(area.value).toBe("ilk mesaj\n\nyeni!");
    expect(texts.get("s1")).toBe("ilk mesaj\n\nyeni!");
  });

  test("Ctrl+Enter while an input method is still composing does not send", () => {
    const { port } = draftPort();
    const sent: string[] = [];
    const page = render({
      composerDrafts: port,
      onSend: (text: string) => {
        sent.push(text);
      },
    });
    const area = box(page.container);
    typeInto(area, "日本");
    act(() => {
      area.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true, isComposing: true }),
      );
      area.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Process", ctrlKey: true, bubbles: true, keyCode: 229 }),
      );
      area.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true, keyCode: 229 }),
      );
    });
    expect(sent).toEqual([]);
    expect(area.value).toBe("日本");
    ctrlEnter(area);
    expect(sent).toEqual(["日本"]);
  });

  test("a message longer than the hub takes stays in the box with a note and is not sent", () => {
    const { port, texts } = draftPort();
    const sent: string[] = [];
    const page = render({
      composerDrafts: port,
      maxText: 10,
      onSend: (text: string) => {
        sent.push(text);
      },
    });
    const area = box(page.container);
    typeInto(area, " on bir harf ");
    ctrlEnter(area);
    expect(sent).toEqual([]);
    expect(area.value).toBe(" on bir harf ");
    expect(texts.get("s1")).toBe(" on bir harf ");
    expect(page.container.querySelector(".cstatus-err")?.textContent).toContain("10");
    typeInto(area, "kısa");
    expect(page.container.querySelector(".cstatus-err")).toBeNull();
    typeInto(area, "on harflik");
    ctrlEnter(area);
    expect(sent).toEqual(["on harflik"]);
    expect(page.container.querySelector(".cstatus-err")).toBeNull();
  });

  test("another tab sending or typing updates this composer, but never another session's", () => {
    const { port } = draftPort();
    const first = render({ composerDrafts: port });
    const area = box(first.container);
    typeInto(area, "iki sekmede açık");
    port.other("s1", "");
    expect(area.value).toBe("");
    port.other("s1", "öteki sekmeden");
    expect(area.value).toBe("öteki sekmeden");
    port.other("s2", "başka oturum");
    expect(area.value).toBe("öteki sekmeden");
  });
});

describe("the message box", () => {
  function writer(container: ParentNode) {
    const area = container.querySelector<HTMLTextAreaElement>(".composer textarea");
    if (area === null) {
      throw new Error("no message box");
    }
    const paths = (): (string | null)[] =>
      [...container.querySelectorAll(".slash-item")].map((row) => row.getAttribute("aria-label"));
    return {
      area,
      paths,
      pick: (path: string): void =>
        click([...container.querySelectorAll(".slash-item")][paths().indexOf(path)]),
      type: (value: string): Promise<void> =>
        act(async () => {
          Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(area, value);
          area.setSelectionRange(value.length, value.length);
          area.dispatchEvent(new Event("input", { bubbles: true }));
        }),
      key: async (name: string, init: KeyboardEventInit = {}): Promise<"page" | "browser"> => {
        const event = new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true, ...init });
        await act(async () => {
          area.dispatchEvent(event);
        });
        return event.defaultPrevented ? "page" : "browser";
      },
    };
  }

  function desk() {
    const open = new Map<string, (paths: readonly string[]) => void>();
    return {
      mentions: {
        files: (_sessionId: string, query: string) =>
          new Promise<readonly string[]>((resolve) => {
            open.set(query, resolve);
          }),
      },
      answer: async (query: string, ...paths: string[]): Promise<void> => {
        const tell = open.get(query);
        if (tell === undefined) {
          throw new Error(`nobody asked for "${query}"`);
        }
        open.delete(query);
        await act(async () => tell(paths));
      },
    };
  }

  const suggested = (): ItemLike[] => [
    item("user_input", { message: { content: [{ type: "text", text: "düzelt" }] } }),
    item("assistant", { message: { content: [{ type: "text", text: "Tamam." }] } }),
    item("result", { is_error: false }),
    item("prompt_suggestion", { suggestion: "testleri çalıştır" }, { visible: false }),
  ];

  test("Enter sends nothing while an @ list is open: it waits for the list that fits the last letters", async () => {
    const { mentions, answer } = desk();
    const { container, calls } = render({ mentions, sendKey: "enter", session: session({ id: "at-sent" }) });
    const { area, paths, type, key } = writer(container);
    await type("oku: @");
    await answer("", "apps/", "README.md");
    await type("oku: @READ");
    expect(paths()).toEqual(["apps/", "README.md"]);
    await key("Enter");
    expect([calls, area.value]).toEqual([[], "oku: @READ"]);
    await answer("READ", "README.md");
    await key("Enter");
    expect([calls, area.value]).toEqual([[], "oku: @README.md "]);
    await type("sor: @");
    await answer("", "apps/", "README.md");
    await type("sor: @ayşe");
    await key("Enter");
    expect([calls, area.value]).toEqual([[], "sor: @ayşe"]);
    await answer("ayşe");
    expect(paths()).toEqual([]);
    await key("Enter");
    expect([calls, area.value]).toEqual([["send:sor: @ayşe"], ""]);
  });

  test("an @ list from before the last letters gives nothing to Enter and Tab until the person goes into it, a click is taken", async () => {
    const { mentions, answer } = desk();
    const { container } = render({ mentions, session: session({ id: "at-old" }) });
    const { area, paths, pick, type, key } = writer(container);
    act(() => area.focus());
    await type("oku: @");
    await answer("", "apps/", "README.md");
    await type("oku: @READ");
    expect([await key("Tab"), area.value, document.activeElement === area]).toEqual([
      "page",
      "oku: @READ",
      true,
    ]);
    expect([await key("Enter"), area.value]).toEqual(["browser", "oku: @READ"]);
    expect(await key("Enter", { shiftKey: true })).toBe("browser");
    expect(paths()).toEqual(["apps/", "README.md"]);
    await key("ArrowDown");
    expect([await key("Enter"), area.value]).toEqual(["page", "oku: @README.md "]);
    await answer("READ", "README.md");
    await type("oku: @README.md @");
    await answer("", "apps/", "README.md");
    await type("oku: @README.md @READ");
    expect(paths()).toEqual(["apps/", "README.md"]);
    pick("apps/");
    expect(area.value).toBe("oku: @README.md @apps/");
  });

  test("an @ list that nobody answers for goes away, so that Enter can send, and a late answer opens it again", async () => {
    jest.useFakeTimers();
    try {
      const { mentions, answer } = desk();
      const props = { mentions, sendKey: "enter" as const, session: session({ id: "at-late" }) };
      const { container, calls } = render(props);
      const { area, paths, type, key } = writer(container);
      const pass = (ms: number): Promise<void> => act(async () => void jest.advanceTimersByTime(ms));
      await type("oku: @");
      await answer("", "apps/", "README.md");
      await pass(5000);
      await type("oku: @REA");
      await pass(1400);
      await key("Enter");
      expect([paths(), calls]).toEqual([["apps/", "README.md"], []]);
      await pass(200);
      expect(paths()).toEqual([]);
      await answer("REA", "README.md");
      expect(paths()).toEqual(["README.md"]);
      await type("oku: @READM");
      await pass(1600);
      await key("Enter");
      expect([calls, area.value]).toEqual([["send:oku: @READM"], ""]);
    } finally {
      jest.useRealTimers();
    }
  });

  test("the first row of an old @ list is taken too once the person came back to it with the arrows", async () => {
    const { mentions, answer } = desk();
    const { container, calls } = render({ mentions, sendKey: "enter", session: session({ id: "at-back" }) });
    const { area, type, key } = writer(container);
    await type("oku: @");
    await answer("", "apps/", "README.md");
    await type("oku: @READ");
    await key("ArrowDown");
    await key("ArrowUp");
    await key("Enter");
    expect([area.value, calls]).toEqual(["oku: @apps/", []]);
  });

  test("the entry the person went to stays marked when the list changes, or nothing is when it is gone", async () => {
    const { mentions, answer } = desk();
    const { container } = render({ mentions, sendKey: "enter", session: session({ id: "at-mark" }) });
    const { area, type, key } = writer(container);
    const marked = () =>
      container.querySelector(".slash-item[aria-selected=true]")?.getAttribute("aria-label") ?? null;
    await type("bak: @");
    await answer("", "apps/", "docs/", "README.md");
    await type("bak: @RE");
    await key("ArrowDown");
    await key("ArrowDown");
    expect(marked()).toBe("README.md");
    await answer("RE", "README.md", "docs/recipes.md", "docs/release.md");
    expect(marked()).toBe("README.md");
    await key("Enter");
    expect(area.value).toBe("bak: @README.md ");
    await type("bak: @README.md @");
    await answer("", "apps/", "docs/", "README.md");
    await type("bak: @README.md @d");
    await key("ArrowDown");
    await key("ArrowDown");
    await answer("d", "docs/", "docs/release.md");
    expect(marked()).toBe("docs/");
    await type("bak: @README.md @do");
    await key("ArrowDown");
    expect(marked()).toBe("docs/release.md");
    await answer("do", "docs/", "docs/recipes.md");
    await type("bak: @README.md @doc");
    await key("Enter");
    expect([marked(), area.value]).toEqual(["docs/", "bak: @README.md @doc"]);
  });

  test("Enter right after a folder was picked takes nothing from the list the folder was in", async () => {
    const { mentions, answer } = desk();
    const { container } = render({ mentions, session: session({ id: "at-folder" }) });
    const { area, paths, type, key } = writer(container);
    await type("@");
    await answer("", "apps/", "packages/", "README.md");
    await key("ArrowDown");
    expect([await key("Enter"), area.value]).toEqual(["page", "@packages/"]);
    expect(paths()).toEqual(["apps/", "packages/", "README.md"]);
    expect([await key("Enter"), area.value]).toEqual(["browser", "@packages/"]);
    await answer("packages/", "packages/web/", "packages/core/");
    expect([await key("Enter"), area.value]).toEqual(["page", "@packages/web/"]);
  });

  test("Escape closes the list for this @ only: the word goes on without it, the next @ opens it", async () => {
    const mentions = { files: async () => ["src/ayar.ts"] };
    const { container, calls } = render({
      mentions,
      sendKey: "enter",
      session: session({ id: "at-escape" }),
    });
    const { paths, type, key } = writer(container);
    await type("bunu @ay");
    expect(paths()).toEqual(["src/ayar.ts"]);
    await key("Escape");
    expect(paths()).toEqual([]);
    await type("bunu @ayş");
    await type("bunu @ayşe");
    expect(paths()).toEqual([]);
    await type("bunu @ayşe ve @s");
    expect(paths()).toEqual(["src/ayar.ts"]);
    await key("Escape");
    await type("bunu @ayşe ve ");
    await type("bunu @ayşe ve @");
    expect(paths()).toEqual(["src/ayar.ts"]);
    await key("Escape");
    await key("Enter");
    expect(calls).toEqual(["send:bunu @ayşe ve @"]);
  });

  test("an @ that starts the next message opens the list, also when the one before it was closed", async () => {
    const mentions = { files: async () => ["src/ayar.ts"] };
    const { container, calls } = render({ mentions, sendKey: "enter", session: session({ id: "at-next" }) });
    const { paths, type, key } = writer(container);
    await type("@ay");
    await key("Escape");
    await key("Enter");
    expect(calls).toEqual(["send:@ay"]);
    await type("@");
    expect(paths()).toEqual(["src/ayar.ts"]);
  });

  test("the @ list goes away when the person leaves the box, and the next letter brings it back", async () => {
    const mentions = { files: async () => ["src/ayar.ts"] };
    const { container } = render({ mentions, session: session({ id: "at-left" }) });
    const { area, paths, type } = writer(container);
    act(() => area.focus());
    await type("bak: @s");
    expect(paths()).toEqual(["src/ayar.ts"]);
    act(() => area.blur());
    expect(paths()).toEqual([]);
    act(() => area.focus());
    await type("bak: @sr");
    expect(paths()).toEqual(["src/ayar.ts"]);
  });

  test("a key that belongs to an input method does nothing else in the box", async () => {
    seq = 0;
    const ran: string[] = [];
    for (const [name, own] of Object.entries({
      composing: { isComposing: true },
      safari: { keyCode: 229 },
    })) {
      const { container, calls } = render({
        items: suggested(),
        ideas: true,
        mentions: { files: async () => ["src/a.ts", "src/b.ts"] },
        slashCommands: { list: async () => [] },
        onHubCommand: (command) => {
          ran.push(command);
        },
        sendKey: "enter",
        session: session({ id: `ime-${name}` }),
      });
      const { area, type, key } = writer(container);
      const press = async (): Promise<string[]> => {
        const did: string[] = [];
        for (const pressed of ["ArrowDown", "Enter", "Tab", "Escape"]) {
          did.push(await key(pressed, own));
        }
        did.push(await key("Tab", { ...own, shiftKey: true }), await key("Enter", { ...own, ctrlKey: true }));
        return did;
      };
      const marked = () =>
        container.querySelector(".slash-item[aria-selected=true] .slash-name")?.textContent;
      const untouched = Array.from({ length: 6 }, () => "browser");
      expect([await press(), area.value, area.placeholder]).toEqual([untouched, "", "testleri çalıştır"]);
      await type("@src");
      expect([await press(), area.value, marked()]).toEqual([untouched, "@src", "a.ts"]);
      await type("/c");
      expect([await press(), area.value, marked()]).toEqual([untouched, "/c", "/clear"]);
      expect([calls, ran]).toEqual([[], []]);
      act(() => root?.unmount());
    }
  });

  test("no suggestion stands in the box while a message is on its way, also without a connection", async () => {
    seq = 0;
    const props = { items: suggested(), ideas: true, session: session({ id: "idea-going" }) };
    const { container, calls } = render(props);
    const { area, type, key } = writer(container);
    expect(area.placeholder).toBe("testleri çalıştır");
    await type("yok, geri al");
    await key("Enter", { ctrlKey: true });
    const going = { opId: "op-1", text: "yok, geri al", accepted: false };
    for (const some of [{ outgoing: [going] }, { outgoing: [going], offline: true }]) {
      act(() => root?.render(view({ ...props, ...some })));
      expect(area.placeholder).toBe("Claude'a yaz… (Ctrl+Enter gönderir)");
      expect(container.querySelectorAll(".idea-take").length).toBe(0);
      expect([await key("Tab"), area.value]).toEqual(["browser", ""]);
    }
    expect(calls).toEqual(["send:yok, geri al"]);
  });

  test("the box is called the same with and without a suggestion in it", () => {
    seq = 0;
    const items = suggested();
    const { container } = render({ items, ideas: true, session: session({ id: "idea-name" }) });
    const { area } = writer(container);
    const named = () => [area.getAttribute("aria-label"), area.placeholder];
    expect(named()).toEqual(["Claude'a yaz…", "testleri çalıştır"]);
    act(() => root?.render(view({ items, session: session({ id: "idea-name" }) })));
    expect(named()).toEqual(["Claude'a yaz…", "Claude'a yaz… (Ctrl+Enter gönderir)"]);
  });
});

describe("ChatView with live data", () => {
  const text = (value: string) =>
    item("user_input", { type: "user", message: { content: [{ type: "text", text: value }] } });

  test("rows keep their identity until their content changes", () => {
    seq = 0;
    const call = item("assistant", {
      type: "assistant",
      message: { content: [{ type: "tool_use", id: "t1", name: "Read", input: { file_path: "a.ts" } }] },
    });
    const one = text("bir");
    const two = text("iki");
    const first = stabilizeRows(new Map(), presentItems([one, call]));
    const again = stabilizeRows(first.byKey, presentItems([one, call, two]));
    expect(again.rows[0]).toBe(first.rows[0]);
    expect(again.rows[1]).toBe(first.rows[1]);
    const result = item("user", {
      type: "user",
      message: { content: [{ type: "tool_result", tool_use_id: "t1", content: "ok", is_error: false }] },
    });
    const finished = stabilizeRows(again.byKey, presentItems([one, call, two, result]));
    expect(finished.rows[0]).toBe(first.rows[0]);
    expect(finished.rows[1]).not.toBe(first.rows[1]);
    expect(finished.rows[2]).toBe(again.rows[2]);
  });

  test("a session loads without the empty state or animation, then animates only new rows", () => {
    seq = 0;
    const { container } = render({ loaded: false });
    expect(container.querySelector(".log-empty")).toBeNull();
    const history = [text("bir"), text("iki")];
    act(() => root?.render(view({ loaded: false, items: history })));
    expect([...container.querySelectorAll(".ev")].some((row) => row.hasAttribute("data-enter"))).toBe(false);
    act(() => root?.render(view({ loaded: true, items: history })));
    expect([...container.querySelectorAll(".ev")].some((row) => row.hasAttribute("data-enter"))).toBe(false);
    act(() => root?.render(view({ loaded: true, items: [...history, text("üç")] })));
    expect([...container.querySelectorAll(".ev")].map((row) => row.hasAttribute("data-enter"))).toEqual([
      false,
      false,
      true,
    ]);
  });

  test("asks for older history near the top or when the log is short, with a spinner while loading", () => {
    seq = 0;
    const items = [text("bir")];
    const { container, calls } = render({ items, older: "more" });
    expect(calls).toEqual(["older"]);
    const log = container.querySelector<HTMLElement>(".log");
    if (log === null) {
      throw new Error("no log");
    }
    Object.defineProperty(log, "clientHeight", { configurable: true, value: 400 });
    Object.defineProperty(log, "scrollHeight", { configurable: true, value: 5000 });
    log.scrollTop = 3000;
    log.dispatchEvent(new Event("scroll"));
    expect(calls).toEqual(["older"]);
    log.scrollTop = 200;
    log.dispatchEvent(new Event("scroll"));
    expect(calls).toEqual(["older", "older"]);
    act(() => root?.render(view({ items, older: "loading" })));
    expect(container.querySelector(".log-older .spin")).not.toBeNull();
    log.dispatchEvent(new Event("scroll"));
    expect(calls).toEqual(["older", "older"]);
    act(() => root?.render(view({ items, older: "none" })));
    expect(container.querySelector(".log-older")).toBeNull();
  });

  test("keeps the reader's place when older rows arrive while scrolled to the very top", () => {
    seq = 10;
    const newer = [text("on bir"), text("on iki")];
    const { container } = render({ items: newer, older: "more" });
    const log = container.querySelector<HTMLElement>(".log");
    if (log === null) {
      throw new Error("no log");
    }
    Object.defineProperty(log, "clientHeight", { configurable: true, value: 400 });
    Object.defineProperty(log, "scrollHeight", { configurable: true, value: 1000 });
    log.scrollTop = 600;
    log.dispatchEvent(new Event("scroll"));
    log.scrollTop = 0;
    log.dispatchEvent(new Event("scroll"));
    act(() => root?.render(view({ items: newer, older: "loading" })));
    seq = 0;
    Object.defineProperty(log, "scrollHeight", { configurable: true, value: 1600 });
    act(() => root?.render(view({ items: [text("bir"), text("iki"), ...newer], older: "more" })));
    expect(log.scrollTop).toBe(600);
  });

  test("a long log mounts only the rows near the view and keeps a fold open across remounts", () => {
    seq = 0;
    const tool = (index: number) =>
      item("assistant", {
        type: "assistant",
        message: {
          content: [
            { type: "tool_use", id: `t${index}`, name: "Read", input: { file_path: `f${index}.ts` } },
          ],
        },
      });
    const items = [...Array.from({ length: 300 }, (_, index) => text(`satır ${index}`)), tool(1)];
    const { container } = render({ items });
    const log = container.querySelector<HTMLElement>(".log");
    if (log === null) {
      throw new Error("no log");
    }
    expect(container.querySelectorAll(".chat-list > li").length).toBeLessThanOrEqual(40);
    Object.defineProperty(log, "clientHeight", { configurable: true, value: 400 });
    Object.defineProperty(log, "scrollHeight", { configurable: true, value: 30_000 });
    log.scrollTop = 29_600;
    act(() => log.dispatchEvent(new Event("scroll")));
    const mounted = container.querySelectorAll(".chat-list > li").length;
    expect(mounted).toBeGreaterThan(4);
    expect(mounted).toBeLessThan(30);
    const gaps = [...container.querySelectorAll<HTMLElement>(".log-gap")];
    expect(gaps).toHaveLength(1);
    expect(Number.parseFloat(gaps[0]?.style.height ?? "0")).toBe((301 - mounted) * 96);
    const fold = () => container.querySelector<HTMLDetailsElement>(".chat-list > li:last-child details");
    act(() => {
      const details = fold();
      if (details !== null) {
        details.open = true;
        details.dispatchEvent(new Event("toggle"));
      }
    });
    log.scrollTop = 0;
    act(() => log.dispatchEvent(new Event("scroll")));
    expect(container.querySelector(".chat-list details")).toBeNull();
    expect(container.querySelector(".chat-list > li")?.textContent).toBe("satır 0");
    log.scrollTop = 29_600;
    act(() => log.dispatchEvent(new Event("scroll")));
    expect(fold()?.open).toBe(true);
  });

  test("a copy of a chat measures again the rows it shares with the chat it comes from", () => {
    const heightOf = (row: Element) => (row.textContent === "uzun" ? 1400 : 50);
    const observers = new Set<SizeObserver>();
    class SizeObserver {
      private readonly told = new Map<Element, number>();
      constructor(private readonly tell: (entries: ResizeObserverEntry[]) => void) {
        observers.add(this);
      }
      observe(target: Element): void {
        this.told.set(target, 0);
      }
      unobserve(target: Element): void {
        this.told.delete(target);
      }
      disconnect(): void {
        this.told.clear();
      }
      deliver(): void {
        const resized = [...this.told].filter(([target, before]) => heightOf(target) !== before);
        for (const [target] of resized) {
          this.told.set(target, heightOf(target));
        }
        if (resized.length > 0) {
          this.tell(
            resized.map(([target]) =>
              Object.assign(Object.create(null), {
                target,
                borderBoxSize: [{ blockSize: heightOf(target), inlineSize: 0 }],
              }),
            ),
          );
        }
      }
    }
    const original = globalThis.ResizeObserver;
    Reflect.set(globalThis, "ResizeObserver", SizeObserver);
    try {
      seq = 0;
      const intro = [...Array.from({ length: 5 }, (_, index) => text(`giriş ${index}`)), text("uzun")];
      const shared = Array.from({ length: 8 }, (_, index) => text(`ortak ${index}`));
      const { container } = render({ items: shared });
      const log = container.querySelector<HTMLElement>(".log");
      if (log === null) {
        throw new Error("no log");
      }
      Object.defineProperty(log, "clientHeight", { configurable: true, value: 400 });
      Object.defineProperty(log, "scrollHeight", { configurable: true, value: 400 });
      const settle = () =>
        act(() => {
          for (const observer of observers) {
            observer.deliver();
          }
        });
      settle();
      const copy = view({ items: [...intro, ...shared, text("kopya")], session: session({ id: "s2" }) });
      act(() => root?.render(copy));
      settle();
      act(() => root?.render(view({ ...copy.props, away: true })));
      const mounted = [...container.querySelectorAll(".chat-list > li")];
      expect(mounted.map((row) => row.textContent)).toEqual([
        "giriş 4",
        "uzun",
        ...shared.map((_, index) => `ortak ${index}`),
        "kopya",
      ]);
    } finally {
      Reflect.set(globalThis, "ResizeObserver", original);
    }
  });

  test("a live row animates once and not again when it scrolls back into view", () => {
    seq = 0;
    let now = 1000;
    const clock = spyOn(performance, "now").mockImplementation(() => now);
    try {
      const history = Array.from({ length: 300 }, (_, index) => text(`satır ${index}`));
      const { container } = render({ items: history });
      const log = container.querySelector<HTMLElement>(".log");
      if (log === null) {
        throw new Error("no log");
      }
      Object.defineProperty(log, "clientHeight", { configurable: true, value: 400 });
      Object.defineProperty(log, "scrollHeight", { configurable: true, value: 30_000 });
      log.scrollTop = 29_600;
      act(() => log.dispatchEvent(new Event("scroll")));
      now = 5000;
      const live = [...history, text("canlı")];
      act(() => root?.render(view({ items: live })));
      const last = () => container.querySelector(".chat-list > li:last-child");
      expect(last()?.textContent).toBe("canlı");
      expect(last()?.hasAttribute("data-enter")).toBe(true);
      log.scrollTop = 0;
      act(() => log.dispatchEvent(new Event("scroll")));
      expect(container.querySelector(".chat-list")?.textContent).not.toContain("canlı");
      now = 9000;
      log.scrollTop = 29_600;
      act(() => log.dispatchEvent(new Event("scroll")));
      expect(last()?.textContent).toBe("canlı");
      expect(last()?.hasAttribute("data-enter")).toBe(false);
    } finally {
      clock.mockRestore();
    }
  });

  test("streamed text shows as a draft row that the finished reply takes over in place", async () => {
    seq = 0;
    const question = text("selam");
    const busy = session({ status: "busy" });
    const { container } = render({ items: [question], session: busy });
    act(() =>
      root?.render(
        view({ items: [question], session: busy, drafts: new Map([["m:msg_9:0", "Merhaba, na"]]) }),
      ),
    );
    const draft = container.querySelector(".chat-list > li[data-draft]");
    expect(draft?.textContent).not.toContain("Merhaba, na");
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 300));
    });
    expect(draft?.textContent).toContain("Merhaba, na");
    const reply = item("assistant", {
      type: "assistant",
      message: { id: "msg_9", content: [{ type: "text", text: "Merhaba, nasılsın?" }] },
    });
    act(() =>
      root?.render(
        view({
          items: [question, reply],
          session: busy,
          drafts: new Map([["m:msg_9:0", "Merhaba, nasılsın?"]]),
        }),
      ),
    );
    const rows = [...container.querySelectorAll(".chat-list > li.ev-text")];
    expect(rows).toHaveLength(1);
    expect(rows[0] === draft).toBe(true);
    expect(rows[0]?.hasAttribute("data-draft")).toBe(false);
    expect(rows[0]?.textContent).toContain("Merhaba, nasılsın?");
  });

  test("a sent message shows at once, says when it waits for the link, and its journaled row takes it over", () => {
    seq = 0;
    const first = text("selam");
    const { container } = render({ items: [first] });
    const message = { opId: "op-7", text: "yeni mesaj", accepted: false };
    const outgoing = [message];
    act(() => root?.render(view({ items: [first], outgoing, offline: true })));
    const sent = container.querySelector('.chat-list > li[data-key="u:op-7"]');
    expect(sent?.textContent).toContain("yeni mesaj");
    expect(sent?.hasAttribute("data-waiting")).toBe(true);
    expect(sent?.querySelector(".ev-wait")?.textContent).toBe("Bağlantı bekleniyor; kendiliğinden gidecek");
    act(() => root?.render(view({ items: [first], outgoing, offline: false })));
    expect(sent?.hasAttribute("data-waiting")).toBe(false);
    expect(sent?.querySelector(".ev-wait")).toBeNull();
    seq += 1;
    const journaled: ItemLike = {
      seq,
      ts: 0,
      kind: "user_input",
      subtype: null,
      lane: "main",
      visible: true,
      opId: "op-7",
      payload: JSON.stringify({ type: "user", message: { content: [{ type: "text", text: "yeni mesaj" }] } }),
    };
    act(() => root?.render(view({ items: [first, journaled], outgoing: [{ ...message, accepted: true }] })));
    const users = [...container.querySelectorAll(".chat-list > li.ev-user")];
    expect(users.filter((row) => row.textContent?.includes("yeni mesaj"))).toHaveLength(1);
    expect(container.querySelector('.chat-list > li[data-key="u:op-7"]') === sent).toBe(true);
    act(() => root?.render(view({ items: [first, journaled] })));
    expect(container.querySelector('.chat-list > li[data-key="u:op-7"]') === sent).toBe(true);
  });

  test("a burst of new rows does not animate every row", () => {
    seq = 0;
    let now = 1000;
    const clock = spyOn(performance, "now").mockImplementation(() => now);
    try {
      const first = [text("bir")];
      const { container } = render({ items: first });
      const entering = () =>
        [...container.querySelectorAll(".ev")].map((row) => row.hasAttribute("data-enter"));
      now = 5000;
      const second = [...first, text("iki")];
      act(() => root?.render(view({ items: second })));
      expect(entering()).toEqual([false, true]);
      now = 5100;
      const third = [...second, text("üç")];
      act(() => root?.render(view({ items: third })));
      expect(entering()).toEqual([false, true, false]);
      now = 9000;
      act(() => root?.render(view({ items: [...third, text("dört")] })));
      expect(entering()).toEqual([false, false, false, true]);
    } finally {
      clock.mockRestore();
    }
  });

  test("keeps the reader's place when older rows arrive and the browser cannot anchor", () => {
    seq = 10;
    const original = Object.getOwnPropertyDescriptor(globalThis, "CSS");
    Object.defineProperty(globalThis, "CSS", { configurable: true, value: { supports: () => false } });
    try {
      const newer = [text("on bir"), text("on iki")];
      const { container } = render({ items: newer, older: "more" });
      const log = container.querySelector<HTMLElement>(".log");
      if (log === null) {
        throw new Error("no log");
      }
      Object.defineProperty(log, "clientHeight", { configurable: true, value: 400 });
      Object.defineProperty(log, "scrollHeight", { configurable: true, value: 1000 });
      log.scrollTop = 600;
      log.dispatchEvent(new Event("scroll"));
      log.scrollTop = 100;
      log.dispatchEvent(new Event("scroll"));
      act(() => root?.render(view({ items: newer, older: "loading" })));
      seq = 0;
      const older = [text("bir"), text("iki")];
      Object.defineProperty(log, "scrollHeight", { configurable: true, value: 1600 });
      act(() => root?.render(view({ items: [...older, ...newer], older: "more" })));
      expect(log.scrollTop).toBe(700);
    } finally {
      if (original !== undefined) {
        Object.defineProperty(globalThis, "CSS", original);
      }
    }
  });

  test("a failed send puts the text back and says so", async () => {
    let reject: (error: Error) => void = () => undefined;
    const { container } = render({
      session: session({ id: "failing" }),
      onSend: () =>
        new Promise<void>((_resolve, fail) => {
          reject = fail;
        }),
    });
    const area = container.querySelector("textarea");
    if (area === null) {
      throw new Error("no textarea");
    }
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
      setter?.call(area, "merhaba");
      area.dispatchEvent(new Event("input", { bubbles: true }));
    });
    act(() =>
      area.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true })),
    );
    expect(area.value).toBe("");
    await act(async () => {
      reject(new Error("offline"));
    });
    expect(area.value).toBe("merhaba");
    expect(container.querySelector(".cstatus-err")?.textContent).toContain("Gönderilemedi");
  });

  test("a suggestion waits in the empty box until it is taken, put away or no longer fits", () => {
    seq = 0;
    const ended = [
      item("user_input", { message: { content: [{ type: "text", text: "düzelt" }] } }),
      item("assistant", { message: { content: [{ type: "text", text: "Tamam." }] } }),
      item("result", { is_error: false }),
    ];
    const suggested = (text: string) =>
      item("prompt_suggestion", { type: "prompt_suggestion", suggestion: text }, { visible: false });
    const items = [...ended, suggested("testleri çalıştır")];
    const { container } = render({ items, ideas: true, session: session({ id: "idea-1" }) });
    const area = () => container.querySelector<HTMLTextAreaElement>(".composer textarea");
    const take = () => container.querySelector<HTMLButtonElement>(".idea-take");
    expect(area()?.placeholder).toBe("testleri çalıştır");
    expect(take()?.getAttribute("aria-label")).toBe("Öneriyi kutuya yaz: testleri çalıştır");
    const again = { items: [...items, suggested("commit et")], ideas: true };
    act(() => root?.render(view({ ...again, session: session({ id: "idea-1" }) })));
    expect(area()?.placeholder).toBe("commit et");
    press(area(), "Tab");
    expect([area()?.value, take()]).toEqual(["commit et", null]);
    expect(calls).toEqual([]);
    const hidden: readonly Partial<Parameters<typeof ChatView>[0]>[] = [
      { items, ideas: false },
      { items: [...items, item("user_input", {})], ideas: true },
      { items, ideas: true, session: session({ id: "idea-2", status: "busy" }) },
    ];
    for (const props of hidden) {
      act(() => root?.render(view({ session: session({ id: "idea-2" }), ...props })));
      expect([area()?.placeholder.startsWith("Claude'a yaz"), take()]).toEqual([true, null]);
    }
    act(() => root?.render(view({ items, ideas: true, session: session({ id: "idea-3" }) })));
    click(take());
    expect(area()?.value).toBe("testleri çalıştır");
  });

  test("a message that arrived has a menu of its own, one on its way has none", async () => {
    seq = 0;
    const said = (id: string) =>
      item("user_input", { message: { content: [{ type: "text", text: id }] } }, { opId: id });
    const life = (id: string, state: string) =>
      item("command_lifecycle", { command_uuid: id, state }, { visible: false });
    const items = [
      said("bir"),
      life("bir", "started"),
      said("iki"),
      life("iki", "queued"),
      item("user_input", { message: { content: [{ type: "text", text: "hub" }] } }),
    ];
    const asked: (readonly unknown[])[] = [];
    const props = {
      items,
      onFork: (from?: ForkFrom) => {
        asked.push(["fork", from]);
      },
      onRewind: (messageId: string, text: string) => {
        asked.push(["rewind", messageId, text]);
      },
    };
    const { container } = render({ ...props, session: session({ status: "busy" }) });
    const [more, ...others] = [...container.querySelectorAll(".msg-more")];
    expect([more?.closest(".bubble")?.textContent, others.length]).toEqual(["bir", 0]);
    await act(async () => {
      click(more);
      await Bun.sleep(20);
    });
    expect(menuItems().map((entry) => entry.textContent)).toEqual([
      "Mesajı kopyala",
      "Buradan yeni oturum aç",
      "Dosyaları buraya geri al…",
    ]);
    const bars = () =>
      [...container.querySelectorAll(".ev-user .msg-bar")].map((bar) =>
        [...bar.querySelectorAll("button")].map((button) => button.title),
      );
    expect(bars()).toEqual([["Mesajı kopyala", "Buradan yeni oturum aç", "Dosyaları buraya geri al…"]]);
    await act(async () => {
      itemNamed("Buradan yeni oturum aç")?.click();
      await Bun.sleep(20);
    });
    expect(asked).toEqual([["fork", { messageId: "bir" }]]);
    act(() => root?.render(view({ ...props, session: session({ status: "stopped" }) })));
    await act(async () => {
      click(container.querySelector(".msg-more"));
      await Bun.sleep(20);
    });
    expect(menuItems().map((entry) => entry.textContent)).toEqual([
      "Mesajı kopyala",
      "Buradan yeni oturum aç",
    ]);
    act(() => root?.render(view({ ...props, session: session({ readOnly: true, status: "stopped" }) })));
    expect(bars()).toEqual([["Mesajı kopyala"]]);
  });

  test("a message has no menu until Claude has taken it, so none shows for a moment while it goes in line", () => {
    seq = 0;
    const said = (id: string) =>
      item("user_input", { message: { content: [{ type: "text", text: id }] } }, { opId: id });
    const life = (id: string, state: string) =>
      item("command_lifecycle", { command_uuid: id, state }, { visible: false });
    const props = { session: session({ status: "busy" as const }), onFork: () => undefined };
    const first = [said("bir"), life("bir", "queued"), life("bir", "started")];
    const going = { opId: "iki", text: "iki", accepted: false };
    const { container } = render({ ...props, items: first, outgoing: [going] });
    const menus = () =>
      [...container.querySelectorAll(".ev-user")].map((row) => [
        row.querySelector(".bubble")?.textContent,
        row.querySelector(".msg-more") !== null,
      ]);
    expect(menus()).toEqual([
      ["bir", true],
      ["iki", false],
    ]);
    act(() => root?.render(view({ ...props, items: first, outgoing: [{ ...going, accepted: true }] })));
    expect(menus()[1]).toEqual(["iki", false]);
    const items = [...first];
    for (const [next, shown] of [
      [said("iki"), false],
      [item("assistant", { message: { content: [{ type: "text", text: "çalışıyorum" }] } }), false],
      [life("iki", "queued"), false],
      [life("iki", "started"), true],
    ] as const) {
      items.push(next);
      act(() => root?.render(view({ ...props, items: [...items] })));
      expect([next.kind, menus()[1]]).toEqual([next.kind, ["iki", shown]]);
    }
  });

  test("a message with only files has a menu too, and the window for its changes calls it by their names", async () => {
    seq = 0;
    const file = (id: number, name: string, image: boolean) => ({
      id: `0d9f8c1e-1111-4222-8333-44445555666${id}`,
      name,
      size: 2048,
      mediaType: image ? "image/png" : "application/pdf",
      image,
      place: image ? "inline" : "folder",
    });
    const sent = (opId: string, files: object[]) => [
      item("user_input", { message: { content: [] }, files }, { opId }),
      item("command_lifecycle", { command_uuid: opId, state: "started" }, { visible: false }),
    ];
    const asked: string[] = [];
    const { container } = render({
      items: [
        ...sent("resim", [file(1, "sepet.png", true)]),
        ...sent("ikisi", [file(2, "fiyatlar.pdf", false), file(3, "ekran.png", true)]),
      ],
      onRewind: (messageId: string, text: string) => {
        asked.push(`${messageId}: ${text}`);
      },
    });
    const menus = () => [...container.querySelectorAll(".ev-user .msg-more")];
    expect(menus().length).toBe(2);
    for (const at of [0, 1]) {
      await act(async () => {
        click(menus()[at]);
        await Bun.sleep(20);
      });
      await act(async () => {
        itemNamed("Dosyaları buraya geri al…")?.click();
        await Bun.sleep(20);
      });
    }
    expect(asked).toEqual(["resim: sepet.png", "ikisi: ekran.png, fiyatlar.pdf"]);
  });

  test("a line that names an account waits for the accounts, so it never calls one deleted that is not", () => {
    seq = 0;
    const items = [
      item("notice", { from: "a1", to: "a2", reason: "order" }, { subtype: "account_switch" }),
      item("notice", { sessionId: "s0", title: "Sepet" }, { subtype: "forked" }),
    ];
    const { container } = render({ items, accountsLoaded: false });
    const hidden = () =>
      [...container.querySelectorAll<HTMLElement>(".ev-notice")].map(
        (row) => row.dataset.unnamed !== undefined,
      );
    expect(hidden()).toEqual([true, false]);
    const names = new Map([["a2", "iş hesabı"]]);
    const account = { mode: "auto", activeLabel: null, choices: [], machineSignIn: false, names };
    act(() => root?.render(view({ items, session: session({ account }) })));
    expect(hidden()).toEqual([false, false]);
    expect(container.querySelector(".ev-notice")?.textContent).toContain("iş hesabı");
    act(() => root?.render(view({ items })));
    expect(container.querySelector(".ev-notice")?.textContent).toContain("silinmiş bir hesap");
  });

  test("a copied session says where its first part was written, and what still ran there has stopped", () => {
    seq = 0;
    const items = [
      item("assistant", {
        message: { content: [{ type: "tool_use", id: "t1", name: "Bash", input: { command: "sleep 9" } }] },
      }),
      item(
        "system",
        {
          subtype: "task_started",
          task_id: "b1",
          tool_use_id: "t1",
          task_type: "local_bash",
          is_backgrounded: true,
        },
        { subtype: "task_started", visible: false },
      ),
      item("notice", { sessionId: "s0", title: "Sepet" }, { subtype: "forked" }),
    ];
    const { container } = render({ items });
    expect(container.querySelector(".ev-notice")?.textContent).toBe(
      "“Sepet” oturumunun kopyası. Yukarıdakiler orada yazıldı. Aslını aç",
    );
    expect(container.querySelector<HTMLElement>(".ev-task")?.dataset.task).toBe("stopped");
  });

  test("a copied session asks for the files of its first message only until that message is sent", () => {
    seq = 0;
    const said = (text: string) => item("user_input", { message: { content: [{ type: "text", text }] } });
    const items = [
      said("ilk iş"),
      item("notice", { sessionId: "s0", title: "Sepet", files: true }, { subtype: "forked" }),
    ];
    const { container } = render({ items });
    const line = () => container.querySelector(".ev-notice")?.textContent;
    const from = "“Sepet” oturumunun kopyası. Yukarıdakiler orada yazıldı.";
    expect(line()).toBe(`${from} Dosyaları yeniden ekle. Aslını aç`);
    act(() => root?.render(view({ items: [...items, said("resimle birlikte")] })));
    expect(line()).toBe(`${from} Aslını aç`);
    expect(container.querySelector(".ev-notice a")?.getAttribute("href")).toBe("#/s/s0");
  });

  test("a step without an answer in a copied session waits for none, also while Claude works there", () => {
    seq = 0;
    const call = (id: string, name: string, input: object) =>
      item("assistant", { message: { content: [{ type: "tool_use", id, name, input }] } });
    const task = (subtype: string, payload: object) =>
      item(
        "system",
        { subtype, task_id: "b1", tool_use_id: "t2", ...payload },
        { subtype, visible: false, ts: Date.now() },
      );
    const { container } = render({
      session: session({ status: "busy" }),
      items: [
        call("t1", "Read", { file_path: "a.ts" }),
        call("t2", "Bash", { command: "npm test" }),
        task("task_started", { is_backgrounded: false }),
        call("t3", "Agent", { description: "Sepete bak" }),
        call("t4", "Bash", { command: "npm run dev", run_in_background: true }),
        item("notice", { sessionId: "s0", title: "Sepet" }, { subtype: "forked" }),
        call("t5", "Read", { file_path: "b.ts" }),
      ],
    });
    const steps = [...container.querySelectorAll<HTMLElement>(".ev-step")];
    expect(
      steps.map(({ dataset }) => dataset.task ?? (dataset.pending === undefined ? "over" : "waits")),
    ).toEqual(["over", "over", "stopped", "stopped", "waits"]);
    const clocks = [...container.querySelectorAll(".tool-time, .agent-time")];
    expect(clocks.map((clock) => clock.textContent)).toEqual([]);
  });

  test("an @ opens the files of the session's folder; a folder goes on, a file is written into the message", async () => {
    const asked: string[] = [];
    const known: Readonly<Record<string, readonly string[]>> = {
      "": ["src/", "README.md"],
      "src/": ["src/cart.ts", "src/ödeme planı.ts"],
    };
    const mentions = {
      files: async (sessionId: string, query: string) => {
        asked.push(`${sessionId}:${query}`);
        return known[query] ?? [];
      },
    };
    const { container } = render({ mentions, session: session({ id: "files" }) });
    const area = container.querySelector<HTMLTextAreaElement>(".composer textarea");
    if (area === null) {
      throw new Error("no message box");
    }
    const type = async (value: string, caret = value.length): Promise<void> => {
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(area, value);
        area.setSelectionRange(caret, caret);
        area.dispatchEvent(new Event("input", { bubbles: true }));
        await Bun.sleep(5);
      });
    };
    const key = async (name: string, init: KeyboardEventInit = {}): Promise<void> => {
      await act(async () => {
        area.dispatchEvent(
          new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true, ...init }),
        );
        await Bun.sleep(5);
      });
    };
    const names = () =>
      [...container.querySelectorAll(".slash-item")].map((row) => row.getAttribute("aria-label"));
    await type("bak: @ ve düzelt", 6);
    expect(names()).toEqual(["src/", "README.md"]);
    expect([area.getAttribute("aria-expanded"), area.getAttribute("aria-activedescendant")]).toEqual([
      "true",
      container.querySelector(".slash-item")?.id ?? "",
    ]);
    await key("Enter");
    expect([area.value, area.selectionStart, names()]).toEqual([
      "bak: @src/ ve düzelt",
      10,
      ["src/cart.ts", "src/ödeme planı.ts"],
    ]);
    await key("ArrowUp");
    await key("Tab");
    expect([area.value, names()]).toEqual(['bak: @"src/ödeme planı.ts" ve düzelt', []]);
    expect(asked).toEqual(["files:", "files:src/"]);
    await type("@");
    await key("Escape");
    expect(names()).toEqual([]);
    await type("bak: @src/");
    expect(names()).toHaveLength(2);
    await key("Enter", { ctrlKey: true });
    expect(calls).toEqual(["send:bak: @src/"]);
    await type("mail: a@b.test");
    expect(names()).toEqual([]);
  });

  test("the thinking sign bridges the two turns of a message sent at once, and else goes with the turn", async () => {
    seq = 0;
    const said = (id: string) =>
      item("user_input", { message: { content: [{ type: "text", text: id }] } }, { opId: id });
    const life = (id: string, step: string) =>
      item(
        "command_lifecycle",
        { type: "command_lifecycle", command_uuid: id, state: step },
        { visible: false },
      );
    const items = [said("a"), life("a", "started"), said("b"), life("b", "queued")];
    const busy = session({ status: "busy" });
    const thinks = session({ status: "busy", thinking: { tokens: 10, seconds: 1 } });
    const { container } = render({ items, session: thinks, onSendNow: () => {} });
    const draw = (next: ChatSession, more: readonly ItemLike[] = []) =>
      act(() => root?.render(view({ items: [...items, ...more], session: next, onSendNow: () => {} })));
    const signs = () => container.querySelectorAll(".log-thinking").length;
    expect(signs()).toBe(1);
    draw(busy);
    expect(signs()).toBe(0);
    draw(thinks);
    const now = [...container.querySelectorAll<HTMLButtonElement>(".ev-line-act")].find(
      ({ textContent }) => textContent === "Şimdi gönder",
    );
    await act(async () => now?.click());
    expect(container.querySelector(".ev-line")).toBeNull();
    draw(busy);
    expect(signs()).toBe(1);
    await act(async () => Bun.sleep(400));
    expect(signs()).toBe(0);
    draw(thinks);
    draw(busy, [
      item("assistant", { type: "assistant", message: { content: [{ type: "text", text: "tamam" }] } }),
    ]);
    expect(signs()).toBe(0);
  });

  test("a sign comes when Claude works and nothing else moves, and goes with the next row", async () => {
    seq = 0;
    const said = item("user_input", { message: { content: [{ type: "text", text: "yaz" }] } }, { opId: "a" });
    const { container } = render({ items: [said], session: session({ status: "busy" }) });
    const sign = () => container.querySelector("p[role=status]")?.textContent ?? null;
    expect(sign()).toBeNull();
    await act(async () => Bun.sleep(2600));
    expect(sign()).toBe("Claude sıradaki adımı hazırlıyor…");
    const call = item("assistant", {
      message: { content: [{ type: "tool_use", id: "t1", name: "Bash", input: { command: "ls" } }] },
    });
    act(() => root?.render(view({ items: [said, call], session: session({ status: "busy" }) })));
    expect(sign()).toBeNull();
  });

  test("the line under the box says how full the account is, and its card names every window", async () => {
    const limits = {
      text: "5 saat %76",
      title: "5 saat %76, 2 sa sonra sıfırlanır",
      level: "warn" as const,
      windows: [
        {
          key: "five_hour",
          label: "5 saat",
          percent: 76,
          level: "warn" as const,
          note: "2 sa sonra sıfırlanır",
        },
        { key: "seven_day", label: "7 gün", percent: 4, level: "ok" as const, note: null },
      ],
    };
    const { container } = render({ session: session({ limits }) });
    const line = container.querySelector<HTMLElement>(".cstatus-use");
    expect([line?.textContent, line?.querySelector("[data-level]")?.getAttribute("data-level")]).toEqual([
      "5 saat %76",
      "warn",
    ]);
    await settleKit(() => line?.click());
    expect([...document.body.querySelectorAll(".use-card li")].map((row) => row.textContent)).toEqual([
      "5 saat%762 sa sonra sıfırlanır",
      "7 gün%4",
    ]);
  });

  test("the context stays at the end of the line when the account's number comes, and its card names what fills it", async () => {
    const part = (id: string, tokens: number, kind = "used") => ({ id, name: `the ${id}`, tokens, kind });
    const context = {
      percent: 42,
      used: 84_001,
      max: 200_000,
      model: "claude-opus-5-6",
      categories: [
        part("system_prompt", 4000),
        part("system_tools_deferred", 19_431, "deferred"),
        part("messages", 80_000),
        part("new_thing", 1),
        part("autocompact_buffer", 33_000, "buffer"),
        part("free_space", 82_999, "free"),
      ],
      memory: [
        { path: "/home/dev/.claude/CLAUDE.md", tokens: 1900 },
        { path: "/home/dev/proje/docs/CLAUDE.md", tokens: 640 },
      ],
    };
    const limits = { text: "5 saat %76", title: "", level: "bad" as const, windows: [] };
    const { container } = render({ session: session({ context }) });
    const ring = container.querySelector<HTMLElement>(".cstatus-ctx");
    expect(ring?.textContent).toBe("%42 bağlam");
    act(() => root?.render(view({ session: session({ context, limits }) })));
    expect(container.querySelector(".cstatus")?.lastElementChild === ring).toBe(true);
    await settleKit(() => ring?.click());
    const card = document.body.querySelector<HTMLElement>(".ctx-card");
    const rowsOf = (table: Element | undefined): (string | null)[][] =>
      [...(table?.querySelectorAll("tbody tr") ?? [])].map((row) =>
        [...row.children].map((cell) => cell.textContent),
      );
    expect(card?.querySelector("p")?.textContent).toBe("Opus 5.684k / 200k token (%42)");
    const [parts, files] = card?.querySelectorAll("table") ?? [];
    expect(rowsOf(parts)).toEqual([
      ["Sistem talimatı", "4k", "%2"],
      ["Mesajlar", "80k", "%40"],
      ["the new_thing", "1", "<%0,1"],
      ["Boş alan", "83k", "%41,5"],
      ["Özetleme payı", "33k", "%16,5"],
    ]);
    expect(rowsOf(files)).toEqual([
      ["~/.claude/CLAUDE.md", "1,9k"],
      ["docs/CLAUDE.md", "640"],
    ]);
    expect(
      [...(card?.querySelectorAll<HTMLElement>(".ctx-bar i") ?? [])].map(({ dataset }) => dataset.part),
    ).toEqual(["system_prompt", "messages", "new_thing", "free_space", "autocompact_buffer"]);
  });

  test("the context card compacts the conversation like a typed /compact and says why it could not", async () => {
    const sent: string[] = [];
    let refuse = false;
    const context = { percent: 42, used: 84_000, max: 200_000, categories: [] };
    const { container } = render({
      session: session({ context }),
      onSend: async (text) => {
        sent.push(text);
        if (refuse) {
          throw new HubError("machine_offline", "the machine cannot be reached");
        }
      },
    });
    const compact = async (): Promise<void> => {
      await settleKit(() => container.querySelector<HTMLElement>(".cstatus-ctx")?.click());
      await settleKit(() => document.body.querySelector<HTMLElement>(".ctx-card button")?.click());
    };
    await compact();
    expect(sent).toEqual(["/compact"]);
    expect(document.body.querySelector(".ctx-card")).toBeNull();
    expect(container.querySelector(".cstatus-err")).toBeNull();
    refuse = true;
    await compact();
    expect(sent).toEqual(["/compact", "/compact"]);
    expect(container.querySelector(".cstatus-err")?.textContent).not.toBe("");
    act(() => root?.render(view({ session: session({ context, compacting: true }) })));
    await settleKit(() => container.querySelector<HTMLElement>(".cstatus-ctx")?.click());
    expect(document.body.querySelector(".ctx-card")).not.toBeNull();
    expect(document.body.querySelector(".ctx-card button")).toBeNull();
  });

  test("a slash opens our commands on top and Claude's below, filters as you type and picks with the keyboard", async () => {
    const claude: SlashCommandInfo[] = [
      { name: "compact", description: "Free up context", argumentHint: "<instructions>", aliases: [] },
      { name: "context", description: "Show current context usage", argumentHint: "", aliases: [] },
      { name: "usage", description: "Show usage", argumentHint: "", aliases: ["cost", "stats"] },
      { name: "clear", description: "Claude's own clear", argumentHint: "[name]", aliases: ["reset", "new"] },
      { name: "deploy", description: "Deploy (project)", argumentHint: "[env]", aliases: [] },
    ];
    const asked: string[] = [];
    const ran: [HubSlashCommand, string][] = [];
    const sent: string[] = [];
    const { container } = render({
      session: session({ id: "slashy" }),
      onSend: (text) => {
        sent.push(text);
      },
      slashCommands: {
        list: async (sessionId) => {
          asked.push(sessionId);
          return claude;
        },
      },
      onHubCommand: (name, args) => {
        ran.push([name, args]);
      },
    });
    const area = container.querySelector("textarea");
    if (area === null) {
      throw new Error("no textarea");
    }
    const type = async (value: string) => {
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(area, value);
        area.dispatchEvent(new Event("input", { bubbles: true }));
      });
    };
    const key = (name: string, extra: KeyboardEventInit = {}) =>
      act(() => {
        area.dispatchEvent(
          new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true, ...extra }),
        );
      });
    const names = () =>
      [...container.querySelectorAll(".slash-item .slash-name")].map((element) => element.textContent);
    const highlighted = () =>
      container.querySelector(".slash-item[data-highlighted] .slash-name")?.textContent;

    await type("/");
    expect(asked).toEqual(["slashy"]);
    expect(container.querySelector(".slash")?.getAttribute("role")).toBe("listbox");
    expect(
      [...container.querySelectorAll(".slash .menu-title")].map((element) => element.textContent),
    ).toEqual(["Hub", "Claude"]);
    expect(names()).toEqual([
      "/update-claude",
      "/clear",
      "/resume",
      "/compact",
      "/context",
      "/usage",
      "/deploy",
    ]);
    expect(container.querySelector(".slash-item .slash-desc")?.textContent).toBe(
      "Bu makinedeki Claude'u son sürüme güncelle",
    );
    expect(area.getAttribute("aria-expanded")).toBe("true");
    expect(highlighted()).toBe("/update-claude");

    await type("/co");
    expect(names()).toEqual(["/compact", "/context", "/usage"]);
    await type("/cost");
    expect(names()).toEqual(["/usage"]);
    await type("/c");
    expect(names()).toEqual(["/clear", "/update-claude", "/compact", "/context", "/usage"]);
    key("ArrowDown");
    key("ArrowDown");
    key("ArrowDown");
    expect(highlighted()).toBe("/context");
    key("ArrowUp");
    key("Enter", { ctrlKey: true });
    expect(area.value).toBe("/compact ");
    expect(container.querySelector(".slash")).toBeNull();
    expect(sent).toEqual([]);

    await type("/dep");
    key("Tab");
    expect(area.value).toBe("/deploy ");
    await type("/deploy staging");
    key("Enter", { ctrlKey: true });
    expect(sent).toEqual(["/deploy staging"]);

    await type("/u");
    key("Escape");
    expect(container.querySelector(".slash")).toBeNull();
    expect(area.value).toBe("/u");
    await type("/up");
    expect(names()).toEqual(["/update-claude"]);
    key("Enter");
    expect(ran).toEqual([["update-claude", ""]]);
    expect(area.value).toBe("");

    await type("/reset deneme 2");
    key("Enter", { ctrlKey: true });
    expect(ran).toEqual([
      ["update-claude", ""],
      ["clear", "deneme 2"],
    ]);
    await type("/res");
    expect(names()).toEqual(["/resume", "/clear"]);
    expect(highlighted()).toBe("/resume");
    const hints = [...container.querySelectorAll(".slash-item")].map((row) =>
      row.textContent?.includes("(/reset)"),
    );
    expect(hints).toEqual([false, true]);
    await type("/new");
    expect(highlighted()).toBe("/clear");
    await type("/resu");
    expect(names()).toEqual(["/resume"]);
    await type("/resume kargo ücreti");
    key("Enter", { ctrlKey: true });
    expect(ran.at(-1)).toEqual(["resume", "kargo ücreti"]);
    expect(sent).toEqual(["/deploy staging"]);
  });

  test("the command that fits best is marked, also when one with a fitting second name stands above it", () => {
    const own = (name: string, aliases: readonly string[] = []): SlashCommandInfo => ({
      name,
      description: "",
      argumentHint: "",
      aliases,
    });
    const claude = [own("deep-research"), own("newsletter"), own("release"), own("usage", ["cost", "stats"])];
    const marked = (query: string): string | undefined => {
      const { hub, claude: theirs } = slashEntries(i18n, query, claude);
      const all = [...hub, ...theirs];
      return all[closest(all)]?.command.name;
    };
    expect(
      ["", "r", "re", "res", "rese", "rel", "ne", "new", "news", "sea", "co", "cost", "stat", "zzz"].map(
        marked,
      ),
    ).toEqual([
      "update-claude",
      "resume",
      "resume",
      "resume",
      "clear",
      "release",
      "newsletter",
      "clear",
      "newsletter",
      "deep-research",
      "usage",
      "usage",
      "usage",
      undefined,
    ]);
  });

  test("a saved draft that starts with a slash does not open the menu until the person types", async () => {
    const drafts: DraftPort = { read: () => "/co", write: () => undefined, watch: () => () => undefined };
    const { container } = render({
      session: session({ id: "drafted" }),
      composerDrafts: drafts,
      slashCommands: { list: async () => [] },
      onHubCommand: () => undefined,
    });
    const area = container.querySelector("textarea");
    if (area === null) {
      throw new Error("no textarea");
    }
    expect(area.value).toBe("/co");
    expect(container.querySelector(".slash")).toBeNull();
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(area, "/c");
      area.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(container.querySelector(".slash")).not.toBeNull();
  });

  test("Claude's commands are read once when the session opens, and the menu never shows a loading state", async () => {
    let answer: (list: readonly SlashCommandInfo[] | null) => void = () => undefined;
    let asked = 0;
    const { container } = render({
      session: session({ id: "once" }),
      slashCommands: {
        list: () => {
          asked += 1;
          return new Promise((resolve) => {
            answer = resolve;
          });
        },
      },
      onHubCommand: () => undefined,
    });
    expect(asked).toBe(1);
    const area = container.querySelector("textarea");
    if (area === null) {
      throw new Error("no textarea");
    }
    const type = async (value: string) => {
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(area, value);
        area.dispatchEvent(new Event("input", { bubbles: true }));
      });
    };
    const titles = () =>
      [...container.querySelectorAll(".slash .menu-title")].map((element) => element.textContent);
    await type("/");
    expect(titles()).toEqual(["Hub"]);
    expect(container.querySelector(".slash-note")).toBeNull();
    await act(async () =>
      answer([{ name: "context", description: "Show current context usage", argumentHint: "", aliases: [] }]),
    );
    expect(titles()).toEqual(["Hub", "Claude"]);
    await type("");
    await type("/");
    await type("/zz");
    expect(container.querySelector(".slash-note")?.textContent).toBe("Eşleşen Claude komutu yok.");
    expect(asked).toBe(1);
  });

  test("hides Claude's interrupt marker and shows other text Claude writes as the user", () => {
    seq = 0;
    const userText = (value: string) =>
      item("user", { type: "user", message: { content: [{ type: "text", text: value }] } });
    const { container } = render({
      items: [userText("[Request interrupted by user]"), userText("Hook said hello")],
    });
    expect([...container.querySelectorAll(".ev-notice")].map((row) => row.textContent)).toEqual([
      "Hook said hello",
    ]);
  });

  test("a thinking update leaves the top bar alone, a title change does not", () => {
    let labels = 0;
    const counting = {
      ...i18n,
      t: (key: string, params?: Readonly<Record<string, string | number>>) => {
        if (key === "chat.status.busy") {
          labels += 1;
        }
        return i18n.t(key, params);
      },
    };
    const pending = new Set<string>();
    render({
      i18n: counting,
      session: session({ status: "busy", pending, thinking: { tokens: 10, seconds: 1 } }),
    });
    const before = labels;
    act(() =>
      root?.render(
        view({
          i18n: counting,
          session: session({ status: "busy", pending, thinking: { tokens: 20, seconds: 2 } }),
        }),
      ),
    );
    expect(labels).toBe(before);
    act(() =>
      root?.render(
        view({
          i18n: counting,
          session: session({
            status: "busy",
            pending,
            title: "Yeni ad",
            thinking: { tokens: 20, seconds: 2 },
          }),
        }),
      ),
    );
    expect(labels).toBe(before + 1);
  });

  test("a new item renders only its own row, and a state change with the same requests renders none", () => {
    seq = 0;
    let costs = 0;
    const counting = {
      ...i18n,
      t: (key: string, params?: Readonly<Record<string, string | number>>) => {
        if (key === "chat.turn.cost") {
          costs += 1;
        }
        return i18n.t(key, params);
      },
    };
    const pending = new Set<string>();
    const turn = item("result", { type: "result", is_error: false, duration_ms: 900, total_cost_usd: 0.02 });
    const first = [text("bir"), turn];
    const second = [...first, text("iki")];
    const { container } = render({ i18n: counting, items: first, session: session({ pending }) });
    expect(costs).toBe(1);
    act(() =>
      root?.render(view({ i18n: counting, items: second, session: session({ pending, status: "busy" }) })),
    );
    act(() => root?.render(view({ i18n: counting, items: [...second], session: session({ pending }) })));
    expect(container.querySelectorAll(".ev")).toHaveLength(3);
    expect(costs).toBe(1);
  });

  test("each session keeps its own draft, and a failed send goes back to its own session", async () => {
    let reject: (error: Error) => void = () => undefined;
    const onSend = () =>
      new Promise<void>((_resolve, fail) => {
        reject = fail;
      });
    const { container } = render({ onSend, session: session({ id: "d1" }) });
    const box = () => {
      const area = container.querySelector("textarea");
      if (area === null) {
        throw new Error("no textarea");
      }
      return area;
    };
    const type = (value: string) =>
      act(() => {
        const area = box();
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(area, value);
        area.dispatchEvent(new Event("input", { bubbles: true }));
      });
    const show = (id: string) => act(() => root?.render(view({ onSend, session: session({ id }) })));
    type("taslak A");
    show("d2");
    expect(box().value).toBe("");
    type("taslak B");
    show("d1");
    expect(box().value).toBe("taslak A");
    act(() =>
      box().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey: true, bubbles: true })),
    );
    expect(box().value).toBe("");
    show("d2");
    await act(async () => {
      reject(new Error("offline"));
    });
    expect(box().value).toBe("taslak B");
    show("d1");
    expect(box().value).toBe("taslak A");
  });

  test("shows the model and effort Claude uses when none was picked, and never a default label", () => {
    const { container } = render({
      session: session({ model: null, appliedModel: "claude-sonnet-5-5", appliedEffort: "medium" }),
    });
    const pill = container.querySelector(".prompt-bar .pill");
    expect(pill?.textContent).toBe("Sonnet 5.5Orta");
    click(pill);
    expect(
      menuItems()
        .filter((item) => item.getAttribute("aria-checked") === "true")
        .map((item) => item.textContent),
    ).toEqual(["Sonnet 5.5"]);
    expect(menuItems().some((item) => item.textContent?.includes("Varsayılan"))).toBe(false);
    click(container.querySelectorAll(".prompt-bar .pill")[1]);
    expect(document.body.querySelector('[role="slider"]')?.getAttribute("aria-valuetext")).toBe("Orta");
    press(document.activeElement, "Escape");
    act(() => root?.render(view({ session: session({ model: null, appliedModel: null }) })));
    expect(container.querySelector(".prompt-bar .pill")?.textContent).toBe("");
  });

  test("a model that is not known yet has its place kept, also when its name comes", () => {
    const { container } = render({
      session: session({ id: "new", model: null, appliedModel: null, models: [] }),
    });
    const place = () => container.querySelector(".prompt-bar .pill .pill-model");
    expect(place()?.textContent).toBe("");
    expect(place()?.hasAttribute("data-roomy")).toBe(true);
    act(() => root?.render(view({ session: session({ id: "new" }) })));
    expect(place()?.textContent).toBe("Opus 5.5");
    expect(place()?.hasAttribute("data-roomy")).toBe(true);
    act(() => root?.render(view({ session: session({ id: "known" }) })));
    expect(place()?.hasAttribute("data-roomy")).toBe(false);
  });

  test("the effort waits for the name of a model that was picked by a short name", () => {
    const { container } = render({
      session: session({
        id: "short",
        model: "sonnet",
        appliedModel: null,
        appliedEffort: "medium",
        models: [],
      }),
    });
    const pill = () => container.querySelector(".prompt-bar .pill")?.textContent;
    expect(pill()).toBe("");
    act(() =>
      root?.render(
        view({
          session: session({ id: "short", model: "sonnet", appliedModel: null, appliedEffort: "medium" }),
        }),
      ),
    );
    expect(pill()).toBe("Sonnet 5.5Orta");
  });

  test("names models by their version", () => {
    expect(
      modelName({ value: "haiku", resolved: "claude-haiku-4-5-20251001", label: "Haiku", efforts: [] }),
    ).toBe("Haiku 4.5");
    expect(
      modelName({
        value: "claude-fable-5-2[1m]",
        resolved: null,
        label: "Fable 5.2 (1M context)",
        efforts: [],
      }),
    ).toBe("Fable 5.2 (1M)");
    expect(modelName({ value: "custom", resolved: null, label: "Özel", efforts: [] })).toBe("Özel");
  });
});

describe("renderMarkdown", () => {
  test("renders Markdown and escapes raw HTML, even without a sanitizer", () => {
    const html = renderMarkdown(
      'giriş\n\n## Başlık\n\n<script>alert(1)</script>\n\n<img src=x onerror="alert(2)">\n\nmetin <b onclick="x()">kalın</b> ve `kod`',
    );
    expect(html).toContain("Başlık</h2>");
    expect(html).toContain("<code>kod</code>");
    expect(html).not.toContain("<script");
    expect(html).not.toContain("<img");
    expect(html).not.toContain("<b ");
    expect(html).toContain("&lt;script&gt;");
  });

  test("fenced and indented code get a copy button, inline code does not", () => {
    const html = renderMarkdown("Şunu çalıştır `ls`:\n\n```bash\necho <a> & b\n```\n\n    girintili kod\n");
    expect(html.match(/class="code-wrap"/g)?.length).toBe(2);
    expect(html.match(/data-copy-code/g)?.length).toBe(2);
    expect(html).toContain('<pre><code class="language-bash">echo &lt;a&gt; &amp; b\n</code></pre><button');
    expect(html).toContain("<code>ls</code>");
  });

  test("the copy button copies the code, says so for a moment and is named in the page language", async () => {
    seq = 0;
    const copied: string[] = [];
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async (value: string) => {
          copied.push(value);
        },
      },
    });
    const { container } = render({
      items: [
        item("assistant", {
          type: "assistant",
          message: { content: [{ type: "text", text: "Şöyle:\n\n```ts\nconst a = 1;\nconst b = 2;\n```" }] },
        }),
      ],
    });
    const button = container.querySelector<HTMLButtonElement>(".code-copy");
    expect([button?.title, button?.getAttribute("aria-label")]).toEqual(["Kodu kopyala", "Kodu kopyala"]);
    await act(async () => {
      button?.click();
      await Bun.sleep(1);
    });
    expect(copied).toEqual(["const a = 1;\nconst b = 2;"]);
    expect(button?.hasAttribute("data-copied")).toBe(true);
    expect(button?.getAttribute("title")).toBe("Kopyalandı!");
  });

  test("keeps only safe links and turns images into links", () => {
    const html = renderMarkdown(
      "[iyi](https://example.com) [kötü](javascript:alert(1)) [veri](data:text/html,x) ![resim](https://example.com/a.png) ![iz](javascript:x)",
    );
    expect(html).toContain('<a href="https://example.com" target="_blank" rel="noopener noreferrer">iyi</a>');
    expect(html).not.toContain("javascript:");
    expect(html).not.toContain("data:text");
    expect(html).toContain("kötü");
    expect(html).toContain('href="https://example.com/a.png"');
    expect(html).not.toContain("<img");
  });

  test("the menus offer only what Claude reports for the account: no stand-in models, and no effort row for a model without efforts", async () => {
    const { container } = render({
      session: session({
        id: "account",
        model: null,
        appliedModel: "claude-mythos-1",
        models: [
          { value: "default", resolved: "claude-mythos-1", label: "Default", efforts: [] },
          { value: "mythos", resolved: "claude-mythos-1", label: "Mythos", efforts: [] },
          { value: "fable", resolved: "claude-fable-5-2", label: "Fable", efforts: LEVELS },
        ],
      }),
    });
    const [modelPill = null, modePill = null] = [
      ...container.querySelectorAll<HTMLButtonElement>(".prompt-bar .pill"),
    ];
    click(modelPill);
    await settleKit();
    expect(menuItems().map((button) => button.textContent)).toEqual(["Mythos 1", "Fable 5.2"]);
    click(itemNamed("Mythos 1"));
    await settleKit();
    click(modePill);
    await settleKit();
    expect(document.body.querySelector('.mode-panel [role="slider"]')).toBeNull();
    act(() => root?.unmount());
    root = null;

    const empty = render({
      session: session({ id: "empty", model: null, appliedModel: "claude-opus-5-5", models: [] }),
    });
    const pill = empty.container.querySelector<HTMLButtonElement>(".prompt-bar .pill");
    click(pill);
    await settleKit();
    expect(menuItems().map((button) => button.textContent)).toEqual(["Opus 5.5"]);
  });

  test("the model menu lists Claude's models and the mode panel sets mode, effort and Ultracode", async () => {
    const { container } = render();
    const [modelPill = null, modePill = null] = [
      ...container.querySelectorAll<HTMLButtonElement>(".prompt-bar .pill"),
    ];
    expect(modelPill?.getAttribute("aria-haspopup")).toBe("menu");
    click(modelPill);
    await settleKit();
    expect(modelPill?.getAttribute("aria-expanded")).toBe("true");
    expect(menuItems().map((button) => [button.textContent, button.getAttribute("aria-checked")])).toEqual([
      ["Opus 5.5", "true"],
      ["Sonnet 5.5", "false"],
      ["Haiku 5.5", "false"],
    ]);
    expect(document.activeElement?.textContent).toBe("Opus 5.5");
    press(document.activeElement, "ArrowDown");
    await settleKit();
    expect(document.activeElement?.textContent).toBe("Sonnet 5.5");
    click(itemNamed("Opus 5.5"));
    await settleKit();
    expect(menuItems()).toEqual([]);
    expect(document.activeElement).toBe(modelPill);
    click(modelPill);
    await settleKit();
    click(itemNamed("Sonnet 5.5"));
    await settleKit();

    expect(modePill?.getAttribute("aria-haspopup")).toBe("dialog");
    expect(modePill?.textContent).toBe("Elle onay");
    click(modePill);
    await settleKit();
    const panel = document.body.querySelector('[role="dialog"].mode-panel');
    expect(panel?.querySelector(".mode-h")?.textContent).toBe("Mod⇧ + tab ile değiştir");
    const modes = [...(panel?.querySelectorAll<HTMLButtonElement>(".mode-item") ?? [])];
    expect(
      modes.map((item) => [
        item.querySelector(".mode-label")?.textContent,
        item.getAttribute("aria-checked"),
      ]),
    ).toEqual([
      ["Elle onay", "true"],
      ["Düzenlemeleri kabul et", "false"],
      ["Plan", "false"],
      ["Otomatik", "false"],
    ]);
    expect(modes[3]?.querySelector(".mode-desc")?.textContent).toBe(
      "Düşük riskli gördüğünü yapar, gerisini engeller, nadiren sorar",
    );
    expect(document.activeElement === modes[0]).toBe(true);
    press(document.activeElement, "ArrowDown");
    expect(document.activeElement === modes[1]).toBe(true);
    expect(panel?.querySelector('[role="switch"]')).toBeNull();
    const dots = [...(panel?.querySelectorAll<HTMLButtonElement>(".effort-dot") ?? [])];
    expect(dots.map((dot) => dot.getAttribute("aria-label"))).toEqual([
      "Düşük",
      "Orta",
      "Yüksek",
      "Çok yüksek",
      "En yüksek",
    ]);
    click(dots[2]);
    press(document.activeElement, "Escape");
    await settleKit();
    expect(document.body.querySelector(".mode-panel")).toBeNull();
    expect(document.activeElement).toBe(modePill);
    click(modePill);
    await settleKit();
    click(document.body.querySelectorAll(".mode-item")[2]);
    await settleKit();
    expect(document.body.querySelector(".mode-panel")).toBeNull();

    act(() =>
      root?.render(view({ session: session({ model: null, effort: "xhigh", ultracodeAvailable: true }) })),
    );
    expect(modelPill?.textContent).toBe("Opus 5.5Çok yüksek");
    click(modePill);
    await settleKit();
    const slider = document.body.querySelector<HTMLElement>('[role="slider"]');
    expect(slider?.getAttribute("aria-valuetext")).toBe("Çok yüksek");
    expect(document.body.querySelector(".mode-row-note")?.textContent).toBe(" (Çok yüksek)");
    press(slider, "ArrowRight");
    click(document.body.querySelector(".mode-cycle"));
    const ultracode = document.body.querySelector('[role="switch"]');
    expect(ultracode?.getAttribute("aria-checked")).toBe("false");
    click(ultracode);
    await settleKit(() => {
      const outside = { bubbles: true, cancelable: true, button: 0, pointerType: "mouse", isPrimary: true };
      document.body.dispatchEvent(new PointerEvent("pointerdown", outside));
      document.body.dispatchEvent(new MouseEvent("mousedown", outside));
      document.body.dispatchEvent(new PointerEvent("pointerup", outside));
      document.body.dispatchEvent(new MouseEvent("mouseup", outside));
      document.body.dispatchEvent(new MouseEvent("click", outside));
    });
    expect(document.body.querySelector(".mode-panel") === null).toBe(true);

    const area = container.querySelector("textarea");
    for (let count = 0; count < 2; count++) {
      act(() =>
        area?.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", shiftKey: true, bubbles: true })),
      );
    }
    expect(calls).toEqual([
      'options:{"model":"sonnet"}',
      'options:{"effort":"high"}',
      'options:{"permissionMode":"plan"}',
      'options:{"effort":"max"}',
      'options:{"effort":"low"}',
      'options:{"ultracode":true}',
      'options:{"permissionMode":"acceptEdits"}',
      'options:{"permissionMode":"plan"}',
    ]);
  });

  test("Shift+Tab inside the mode panel switches mode, and a second Ultracode click before the hub answers turns it back off", async () => {
    const { container } = render({ session: session({ ultracodeAvailable: true }) });
    const modePill = container.querySelector(".pill-end .pill");
    click(modePill);
    await settleKit();
    act(() =>
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Tab", shiftKey: true, bubbles: true, cancelable: true }),
      ),
    );
    act(() =>
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Tab", shiftKey: true, bubbles: true, cancelable: true }),
      ),
    );
    const ultracode = document.body.querySelector('[role="switch"]');
    click(ultracode);
    click(ultracode);
    expect(calls).toEqual([
      'options:{"permissionMode":"acceptEdits"}',
      'options:{"permissionMode":"plan"}',
      'options:{"ultracode":true}',
      'options:{"ultracode":false}',
    ]);
  });

  test("on a phone Settings and Stop are in the session menu, on a wide screen in the top bar", () => {
    widthOf(PHONE);
    const onSettings = () => {
      calls.push("settings");
    };
    const busy = session({ status: "busy", cwd: "/home/dev/shop" });
    const { container } = render({ session: busy, onSettings });
    const bar = () =>
      [...container.querySelectorAll(".topbar button")].map((el) => el.getAttribute("aria-label"));
    const more = () => container.querySelector('.topbar-actions [aria-haspopup="menu"]');
    const path = () => container.querySelector(".topbar-path")?.textContent;
    const names = () => menuItems().map((button) => button.textContent);
    expect(bar()).toEqual(["Kenar çubuğunu aç veya kapat", "Diğer"]);
    expect(path()).toBe("shop");
    click(more());
    expect(names()).toEqual(["Yeniden adlandır", "Arşivle", "Claude'u durdur", "Ayarlar", "Sil"]);
    click(itemNamed("Claude'u durdur"));
    click(more());
    click(itemNamed("Ayarlar"));
    expect(calls).toEqual(["stop", "settings"]);

    act(() =>
      root?.render(view({ session: session({ status: "stopped", cwd: "/home/dev/shop" }), onSettings })),
    );
    click(more());
    expect(names()).toEqual(["Yeniden adlandır", "Arşivle", "Ayarlar", "Sil"]);
    click(more());

    act(() => root?.render(view({ session: busy, onSettings })));
    widthOf();
    expect(container.querySelector(".topbar-actions .btn-destructive")?.textContent).toBe("Durdur");
    expect(container.querySelector('.topbar-actions [aria-label="Ayarlar"]')).not.toBeNull();
    expect(path()).toBe("/home/dev/shop");
    click(more());
    expect(names()).toEqual(["Yeniden adlandır", "Arşivle", "Sil"]);
  });

  test("the session menu renames inline, archives and deletes", () => {
    const { container } = render();
    const more = container.querySelector<HTMLButtonElement>('.topbar-actions [aria-haspopup="menu"]');
    expect(more?.getAttribute("data-tip")).toBe("Diğer");
    click(more);
    expect(menuItems().map((button) => button.textContent)).toEqual(["Yeniden adlandır", "Arşivle", "Sil"]);
    click(itemNamed("Yeniden adlandır"));
    const input = container.querySelector<HTMLInputElement>(".topbar-title-input");
    expect(input?.value).toBe("Deneme oturumu");
    expect(document.activeElement).toBe(input);
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      setter?.call(input, "  Yeni ad  ");
      input?.dispatchEvent(new Event("input", { bubbles: true }));
    });
    press(input, "Enter");
    expect(container.querySelector(".topbar-title-input")).toBeNull();
    act(() =>
      container.querySelector(".topbar-title")?.dispatchEvent(new MouseEvent("dblclick", { bubbles: true })),
    );
    const second = container.querySelector<HTMLInputElement>(".topbar-title-input");
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      setter?.call(second, "Vazgeçilen ad");
      second?.dispatchEvent(new Event("input", { bubbles: true }));
    });
    press(second, "Escape");
    expect(container.querySelector(".topbar-title")?.textContent).toBe("Deneme oturumu");

    click(more);
    click(itemNamed("Arşivle"));
    click(more);
    click(itemNamed("Sil"));
    expect(calls).toEqual(["rename:Yeni ad", "archive:true", "delete"]);
  });

  test("an archived session shows a way back", () => {
    const { container } = render({ session: session({ archived: true, status: "stopped" }) });
    const more = container.querySelector<HTMLButtonElement>('.topbar-actions [aria-haspopup="menu"]');
    expect(container.querySelector("textarea")).toBeNull();
    expect(container.querySelector(".archived-bar span")?.textContent).toBe("Bu oturum arşivde.");
    click(container.querySelector(".archived-bar button"));
    click(more);
    click(itemNamed("Arşivden çıkar"));
    expect(calls).toEqual(["archive:false", "archive:false"]);
  });

  test("the account pill shows the account in use and switches between auto, accounts and the machine", async () => {
    const names = new Map([
      ["a1", "Ana"],
      ["a2", "Yedek"],
    ]);
    const account = {
      mode: "auto",
      activeLabel: "Ana",
      choices: [
        { id: "a1", label: "Ana", limited: false },
        { id: "a2", label: "Yedek", limited: true },
      ],
      machineSignIn: true,
      names,
    };
    const { container } = render({ session: session({ account }) });
    const pills = [...container.querySelectorAll<HTMLButtonElement>(".prompt-bar .pill")];
    expect(pills.map((pill) => pill.textContent)).toEqual(["Opus 5.5", "Otomatik · Ana", "Elle onay"]);
    click(pills[1]);
    expect(menuItems().map((item) => [item.textContent, item.getAttribute("aria-checked")])).toEqual([
      ["Otomatik (sırayla)", "true"],
      ["Ana", "false"],
      ["Yedek · limitte", "false"],
      ["Makinenin kendi girişi", "false"],
    ]);
    click(itemNamed("Yedek · limitte"));
    click(pills[1]);
    click(itemNamed("Otomatik (sırayla)"));
    expect(calls).toEqual(["account:a2"]);
    act(() =>
      root?.render(
        view({ session: session({ account: { ...account, mode: "machine", machineSignIn: false } }) }),
      ),
    );
    expect(container.querySelectorAll(".prompt-bar .pill")[1]?.textContent).toBe("Makinenin kendi girişi");
    click(container.querySelectorAll(".prompt-bar .pill")[1]);
    await settleKit();
    expect(itemNamed("Makinenin kendi girişi: başkasıyla ortak")?.hasAttribute("data-disabled")).toBe(true);
  });

  test("a refused sign-in says what to do and opens the accounts page", () => {
    seq = 0;
    const calls: string[] = [];
    const refused = item("assistant", {
      type: "assistant",
      message: { content: [{ type: "text", text: "Not logged in · Please run /login" }] },
      parent_tool_use_id: null,
      error: "authentication_failed",
    });
    const failed = item("result", { type: "result", is_error: true, duration_ms: 20, num_turns: 1 });
    const { container } = render({ items: [refused, failed], onFix: (fix) => calls.push(fix) });
    const row = container.querySelector(".ev-signin");
    expect(row?.textContent).toStartWith("Claude'a giriş yapılmamışHub'a bir Claude hesabı ekle");
    expect(container.textContent).not.toContain("Not logged in");
    expect(container.textContent).not.toContain("Tur hata verdi");
    row?.querySelector("button")?.click();
    expect(calls).toEqual(["addAccount"]);
  });

  test("a refused sign-in is no card while the hub still changes the account", () => {
    const refused = (seq = 0) => [
      item("assistant", {
        type: "assistant",
        message: { content: [{ type: "text", text: "Not logged in · Please run /login" }] },
        parent_tool_use_id: null,
        error: "authentication_failed",
      }),
      item("result", { type: "result", is_error: true, duration_ms: 20, num_turns: 1, seq }),
    ];
    seq = 0;
    const next = item("user_input", { text: "bir daha" });
    for (const status of ["busy", "starting", "ready"] as const) {
      const { container } = render({ items: refused(), session: session({ status }) });
      expect(container.querySelector(".ev-signin") !== null).toBe(status === "ready");
      expect(container.textContent).not.toContain("Tur hata verdi");
    }
    const { container } = render({ items: [...refused(), next], session: session({ status: "busy" }) });
    expect(container.querySelector(".ev-signin")).not.toBeNull();
  });

  test("the newest trouble is one card with a way out, older ones are quiet lines", () => {
    seq = 0;
    const fixes: string[] = [];
    const notice = (subtype: string, data: object) => ({ ...item("notice", data), subtype });
    const missing = {
      code: "conflict",
      message: "Claude is not installed on ev for dev",
      detail: { problem: "claude_missing", params: { machine: "ev", user: "dev" } },
    };
    const gone = {
      code: "conflict",
      message: "the folder ~/eski is missing",
      detail: { problem: "folder_gone", params: { folder: "~/eski", machine: "ev", user: "dev" } },
    };
    const said = (text: string) => item("user_input", { text });
    const retries = [notice("delivery_retry", missing), notice("delivery_retry", missing)];
    const problem = missing.detail;
    const { container } = render({
      items: [said("bir"), ...retries],
      session: session({ status: "message_waiting", problem }),
      onFix: (fix) => fixes.push(fix),
      onTakeBack: () => {
        fixes.push("take back");
      },
    });
    expect(container.querySelector(".state")?.getAttribute("data-status")).toBe("message_waiting");
    expect(container.querySelector(".state-text")?.textContent).toBe("mesaj bekliyor");
    const cards = () => [...container.querySelectorAll(".chat-notice")];
    expect(cards()).toHaveLength(1);
    expect(cards()[0]?.querySelector(".alert-title")?.textContent).toBe("ev makinesinde Claude Code yok.");
    expect(cards()[0]?.querySelector(".alert-desc")?.textContent).toBe(
      "Kur. Mesajın bekliyor, düzelince kendiliğinden gider.",
    );
    expect(cards()[0]?.querySelector(".copy-line code")?.textContent).toBe(
      "curl -fsSL https://claude.ai/install.sh | bash",
    );
    const acts = [...(cards()[0]?.querySelectorAll(".notice-acts .btn") ?? [])];
    expect(acts.map((button) => button.textContent)).toEqual(["Makineleri aç", "Mesajı geri al"]);
    acts.forEach(click);
    expect(fixes).toEqual(["machines", "take back"]);
    act(() =>
      root?.render(
        view({
          items: [said("bir"), ...retries, said("iki"), notice("delivery_failed", gone)],
          session: session({ status: "failed", problem: gone.detail }),
          onFix: (fix) => fixes.push(fix),
        }),
      ),
    );
    expect(cards()).toHaveLength(1);
    expect(cards()[0]?.querySelector(".alert-title")?.textContent).toBe("Mesajın Claude'a ulaşmadı.");
    expect(cards()[0]?.querySelector(".alert-desc")?.textContent).toBe(
      "~/eski klasörü yok. Geri koy. Sonra mesajını yeniden gönder.",
    );
    expect(container.querySelector(".ev-notice")).toBeNull();
  });

  const reasonNotice = (subtype: string, detail: object, more: object = {}) => ({
    ...item("notice", { code: "machine_offline", message: "x", detail, ...more }),
    subtype,
  });
  const answer = (text: string) =>
    item("assistant", {
      type: "assistant",
      message: { content: [{ type: "text", text }] },
      parent_tool_use_id: null,
    });
  const lines = (container: HTMLElement) =>
    [...container.querySelectorAll(".ev-notice")].map((row) => row.textContent);
  const quietly = { problem: "machine_away", params: { machine: "ev" } };

  test("a message that waited and went out leaves one line in the past, and the raw output is gone", () => {
    seq = 0;
    const missing = { problem: "claude_missing", params: { machine: "ev", user: "dev" } };
    const { container } = render({
      items: [
        item("user_input", { text: "bir" }),
        { ...item("stderr", {}), payload: "sh: claude: not found" },
        reasonNotice("delivery_retry", missing),
        answer("Merhaba"),
      ],
      session: session({ status: "ready" }),
    });
    expect(lines(container)).toEqual([
      "ev makinesinde Claude Code olmadığı için mesajın bekledi; artık gitti.",
    ]);
    expect(container.textContent).not.toContain("hata çıktısı");
    expect(container.textContent).not.toContain("not found");
  });

  test("what Claude writes after the message went out keeps its own row", () => {
    seq = 0;
    const missing = { problem: "claude_missing", params: { machine: "ev", user: "dev" } };
    const items = [
      item("user_input", { text: "bir" }),
      { ...item("stderr", {}), payload: "sh: claude: not found" },
      reasonNotice("delivery_retry", missing),
    ];
    const waiting = session({ status: "message_waiting", problem: missing });
    const { container } = render({ items, session: waiting });
    expect(container.querySelector(".ev-step")).toBeNull();
    expect(container.querySelector(".chat-notice pre")?.textContent).toBe("sh: claude: not found");
    const crashed = [
      ...items,
      { ...item("stderr", {}), payload: "Segmentation fault" },
      { ...item("notice", { exitCode: 139 }), subtype: "run_ended" },
    ];
    act(() => root?.render(view({ items: crashed, session: session({ status: "failed" }) })));
    expect([...container.querySelectorAll(".ev-step pre")].map((row) => row.textContent)).toEqual([
      "Segmentation fault",
    ]);
    expect(lines(container)).toEqual([
      "ev makinesinde Claude Code olmadığı için mesajın bekledi; artık gitti.",
      "Claude kapandı",
    ]);
    act(() => root?.unmount());
    const again = render({ items: crashed, session: session({ status: "failed" }) });
    expect(lines(again.container)).toHaveLength(2);
  });

  test("the card of the waiting message takes the place of the standing one at once", async () => {
    seq = 0;
    const away = { problem: "machine_away", params: { machine: "ev" } };
    const { container } = render({ items: [], session: session({ status: "offline", problem: away }) });
    await act(async () => Bun.sleep(1700));
    expect(container.querySelectorAll(".chat-notice")).toHaveLength(1);
    const told = [item("user_input", { text: "bir" }), reasonNotice("delivery_retry", away)];
    act(() =>
      root?.render(view({ items: told, session: session({ status: "message_waiting", problem: away }) })),
    );
    expect(container.querySelectorAll(".chat-notice")).toHaveLength(1);
    expect(container.querySelector(".log-problem")).toBeNull();
  });

  test("the line about a message that waited comes as soon as it is out, and never before", () => {
    seq = 0;
    const missing = { problem: "claude_missing", params: { machine: "ev", user: "dev" } };
    const sent = [item("user_input", { text: "bir" })];
    const told = [...sent, reasonNotice("delivery_retry", missing)];
    const { container } = render({ items: sent, session: session({ status: "busy" }) });
    act(() => root?.render(view({ items: told, session: session({ status: "busy" }) })));
    expect(lines(container)).toEqual([]);
    act(() =>
      root?.render(view({ items: told, session: session({ status: "message_waiting", problem: missing }) })),
    );
    expect(container.querySelectorAll(".chat-notice")).toHaveLength(1);
    expect(lines(container)).toEqual([]);
    act(() => root?.render(view({ items: told, session: session({ status: "busy" }) })));
    const line = "ev makinesinde Claude Code olmadığı için mesajın bekledi; artık gitti.";
    expect(container.querySelector(".chat-notice")).toBeNull();
    expect(lines(container)).toEqual([line]);
    act(() =>
      root?.render(view({ items: [...told, answer("Merhaba")], session: session({ status: "busy" }) })),
    );
    expect(lines(container)).toEqual([line]);
  });

  test("with two waiting messages the card still says that they wait and can take them back", () => {
    seq = 0;
    const missing = { problem: "claude_missing", params: { machine: "ev", user: "dev" } };
    let taken = 0;
    const items = [
      item("user_input", { text: "bir" }),
      reasonNotice("delivery_retry", missing),
      item("user_input", { text: "iki" }),
    ];
    const { container } = render({
      items,
      session: session({ status: "message_waiting", problem: missing }),
      onFix: () => undefined,
      onTakeBack: () => {
        taken += 1;
      },
    });
    const cards = [...container.querySelectorAll(".chat-notice")];
    expect(cards).toHaveLength(1);
    expect(cards[0]?.querySelector(".alert-desc")?.textContent).toBe(
      "Kur. Mesajın bekliyor, düzelince kendiliğinden gider.",
    );
    const acts = [...(cards[0]?.querySelectorAll(".notice-acts .btn") ?? [])];
    expect(acts.map((button) => button.textContent)).toEqual(["Makineleri aç", "Mesajı geri al"]);
    click(acts[1]);
    expect(taken).toBe(1);
    act(() => root?.render(view({ items: [...items, answer("Merhaba")], session: session() })));
    expect(container.querySelector(".chat-notice")).toBeNull();
    expect(lines(container)).toHaveLength(1);
  });

  test("a message taken back asks for its files again until the next one is sent", () => {
    seq = 0;
    const file = {
      id: "00000000-0000-4000-8000-000000000091",
      name: "rapor.pdf",
      size: 3,
      mediaType: "application/pdf",
    };
    const taken = [
      item(
        "user_input",
        {
          message: { content: [{ type: "text", text: "bir" }] },
          files: [{ ...file, image: false, place: "folder" }],
        },
        { opId: "o1" },
      ),
      { ...item("notice", { count: 1, opIds: ["o1"], because: "taken_back" }), subtype: "delivery_dropped" },
    ];
    const { container } = render({ items: taken, session: session({ status: "stopped" }) });
    expect(container.querySelector(".files-sent")).not.toBeNull();
    expect(lines(container)).toEqual(["Mesajın geri alındı, gönderilmeyecek. Dosyaları yeniden ekle."]);
    act(() => root?.render(view({ items: [...taken, item("user_input", { text: "iki" }, { opId: "o2" })] })));
    expect(lines(container)).toEqual(["Mesajın geri alındı, gönderilmeyecek."]);
  });

  test("the raw output of a failed start is folded inside its card", () => {
    seq = 0;
    const { container } = render({
      items: [
        item("user_input", { text: "bir" }),
        { ...item("stderr", {}), payload: "sh: 1: cd: can't cd to eski" },
        reasonNotice("delivery_failed", { problem: "folder_gone", params: { folder: "~/eski" } }),
      ],
      session: session({ status: "failed" }),
      onFix: () => undefined,
    });
    expect(container.querySelector(".ev-step")).toBeNull();
    const more = container.querySelector<HTMLDetailsElement>(".chat-notice details");
    expect(more?.open).toBe(false);
    expect(more?.querySelector("summary")?.textContent).toBe("Ayrıntılar");
    expect(more?.querySelector("pre")?.textContent).toBe("sh: 1: cd: can't cd to eski");
  });

  test("an account that Claude refuses is one quiet line when the next one goes on", () => {
    seq = 0;
    const refused = item("assistant", {
      type: "assistant",
      message: { content: [{ type: "text", text: "Not logged in · Please run /login" }] },
      parent_tool_use_id: null,
      error: "authentication_failed",
    });
    const names = new Map([
      ["a1", "Ana"],
      ["a2", "Yedek"],
    ]);
    const { container } = render({
      session: session({
        account: { mode: "auto", activeLabel: "Yedek", choices: [], machineSignIn: false, names },
      }),
      items: [
        item("user_input", { text: "bir" }),
        refused,
        item("result", { type: "result", is_error: true, duration_ms: 20, num_turns: 1 }),
        { ...item("notice", { from: "a1", to: "a2", reason: "refused" }), subtype: "account_switch" },
        answer("Merhaba"),
      ],
    });
    expect(lines(container)).toEqual(["Claude şu hesabı kabul etmiyor: Ana. Yedek ile sürüyor."]);
    expect(container.querySelector(".chat-notice")).toBeNull();
    expect(container.textContent).not.toContain("Tur hata verdi");
  });

  test("an old Claude is told as it was at the last check, before a message is sent", async () => {
    seq = 0;
    const problem = {
      problem: "claude_too_old",
      params: { machine: "ev", user: "dev", version: "2.0.0", least: "2.1.150" },
    };
    const { container } = render({
      items: [],
      session: session({ status: "stopped", problem, checkedAt: new Date(2026, 11, 13, 14, 30).getTime() }),
      onFix: () => undefined,
    });
    await act(async () => Bun.sleep(700));
    const card = container.querySelector(".log-problem");
    expect(card?.querySelector(".alert-title")?.textContent).toMatch(
      /^Son kontrolde \(.*14:30\) ev makinesinde Claude 2\.0\.0 vardı, bu çok eski\.$/,
    );
    expect(card?.querySelector(".alert-desc")?.textContent).toEndWith("Güncellediysen mesajını gönder.");
  });

  test("raw output that no card explains keeps its own row", () => {
    seq = 0;
    const { container } = render({
      items: [item("user_input", { text: "bir" }), { ...item("stderr", {}), payload: "warning" }],
    });
    expect(container.querySelector(".ev-step b")?.textContent).toBe("Claude'un hata çıktısı");
  });

  test("a restart is one line, without the waiting and the closing beside it", () => {
    seq = 0;
    const { container } = render({
      items: [
        item("user_input", { text: "bir" }),
        reasonNotice("delivery_retry", quietly),
        { ...item("notice", { exitCode: null }), subtype: "run_ended" },
        reasonNotice("work_cut", { problem: "machine_lost", params: { machine: "ev" } }),
      ],
      session: session({ status: "stopped" }),
    });
    expect(lines(container)).toEqual(["ev bağlantısı koptu."]);
  });

  test("a message taken back closes its card and says it in one line", async () => {
    seq = 0;
    const lost = { problem: "machine_lost", params: { machine: "ev" } };
    const { container } = render({
      items: [
        item("user_input", { text: "bir" }),
        reasonNotice("delivery_retry", lost),
        {
          ...item("notice", { count: 1, opIds: ["o1"], because: "stopped", unreached: lost }),
          subtype: "delivery_dropped",
        },
      ],
      session: session({ status: "offline", problem: lost }),
      onFix: () => undefined,
    });
    await act(async () => Bun.sleep(1700));
    expect(container.querySelector(".chat-notice")).toBeNull();
    expect(lines(container)).toEqual([
      "Mesajın geri alındı, gönderilmeyecek. ev makinesine şu an ulaşılamıyor; Claude orada hâlâ çalışıyorsa makine dönünce Durdur'a yeniden bas.",
    ]);
  });

  test("a message the hub gave up on is not said to be still on its way", () => {
    seq = 0;
    const { container } = render({
      items: [
        item("user_input", { text: "bir" }),
        reasonNotice("delivery_failed", { problem: "machine_lost", params: { machine: "ev" } }),
      ],
      session: session({ status: "failed" }),
    });
    const text = container.querySelector(".chat-notice .alert-desc")?.textContent;
    expect(text).toBe("ev bağlantısı koptu. Hub artık denemiyor. Makine dönünce yeniden gönder.");
  });

  test("a message the hub gave up on is the only card while the machine is away", async () => {
    seq = 0;
    const { container } = render({
      items: [
        item("user_input", { text: "bir" }),
        reasonNotice("delivery_failed", { problem: "message_given_up", params: { machine: "ev" } }),
      ],
      session: session({
        status: "offline",
        problem: { problem: "machine_lost", params: { machine: "ev" } },
      }),
    });
    await act(async () => Bun.sleep(1700));
    expect(
      [...container.querySelectorAll(".chat-notice")].map(
        (card) => card.querySelector(".alert-title")?.textContent,
      ),
    ).toEqual(["Mesajın Claude'a ulaşmadı."]);
  });

  test("a Claude that cannot be written to says what to do while the message waits and after it was given up", () => {
    seq = 0;
    const mute = { problem: "claude_unwritable", params: { machine: "ev" } };
    const next =
      "Hub yeniden bağlanmayı deniyor. Böyle kalırsa Durdur'a bas, sonra mesajını gönder; Claude yeniden başlar.";
    const sent = item("user_input", { text: "bir" });
    let taken = 0;
    const { container } = render({
      items: [sent, reasonNotice("delivery_retry", mute)],
      session: session({ status: "message_waiting", problem: mute }),
      onTakeBack: () => {
        taken += 1;
      },
    });
    const card = () => {
      const cards = [...container.querySelectorAll(".chat-notice")];
      expect(cards).toHaveLength(1);
      return [".alert-title", ".alert-desc"].map((part) => cards[0]?.querySelector(part)?.textContent);
    };
    expect(card()).toEqual([
      "Hub ev makinesindeki Claude'u görüyor ama ona yazamıyor.",
      `${next} Mesajın bekliyor, düzelince kendiliğinden gider.`,
    ]);
    click(container.querySelector(".chat-notice .notice-acts .btn") ?? undefined);
    expect(taken).toBe(1);
    act(() =>
      root?.render(
        view({
          items: [sent, reasonNotice("delivery_failed", mute, { gaveUp: true })],
          session: session({ status: "offline", problem: mute }),
        }),
      ),
    );
    expect(container.querySelector(".state-text")?.textContent).toBe("Claude'a yazılamıyor");
    expect(card()).toEqual([
      "Mesajın Claude'a ulaşmadı.",
      `Hub ev makinesindeki Claude'u görüyor ama ona yazamıyor. ${next}`,
    ]);
  });

  test("a member of a team is sent to the people who can confirm the key", async () => {
    seq = 0;
    const problem = { problem: "machine_key_changed", params: { machine: "ev" } };
    const { container } = render({
      items: [item("user_input", { text: "bir" })],
      session: session({ problem, member: true }),
      onFix: () => undefined,
    });
    await act(async () => Bun.sleep(700));
    expect(container.querySelector(".log-problem .alert-desc")?.textContent).toBe(
      "Bunu takımın sahibi ya da yöneticisi Makineler sayfasından düzeltebilir.",
    );
  });

  test("a refused message is told when its box is no longer on the page, and its text can be copied", async () => {
    const untold: string[] = [];
    let refuse: (error: Error) => void = () => undefined;
    const drafts = memoryDrafts();
    const props = {
      items: [],
      composerDrafts: drafts,
      onSend: () => new Promise<void>((_, reject) => (refuse = reject)),
      onUntold: (sessionId: string) => untold.push(sessionId),
      onFix: () => undefined,
    };
    const { container } = render({ ...props, session: session({ id: "gone" }) });
    const area = container.querySelector("textarea");
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(area, "önemli");
      area?.dispatchEvent(new Event("input", { bubbles: true }));
    });
    act(() => area?.form?.requestSubmit());
    act(() => root?.render(view({ ...props, session: session({ id: "gone", readOnly: true }) })));
    expect(container.querySelector(".kept-text")).toBeNull();
    await act(async () => refuse(new Error("refused")));
    expect(untold).toEqual(["gone"]);
    expect(container.querySelector(".kept-text span")?.textContent).toBe(
      "Son mesajın gönderilmedi. Buradan kopyalayabilirsin.",
    );
    expect(container.querySelector(".kept-text code")?.textContent).toBe("önemli");
    act(() => root?.render(view({ ...props, session: session({ id: "gone", archived: true }) })));
    expect(container.querySelector(".log-empty")?.textContent).toBe("Henüz mesaj yok");
    expect(container.querySelector(".archived-bar span")?.textContent).toContain("gönderilmedi");
  });

  test("a lost machine is told at the end of the chat only when it lasts", async () => {
    seq = 0;
    const lost = { problem: "machine_lost", params: { machine: "ev" } };
    const items = [item("user_input", { text: "bir" })];
    const { container } = render({ items, session: session({ status: "busy", problem: lost }) });
    expect(container.querySelector(".state-text")?.textContent).toBe("makineye ulaşılamıyor");
    expect(container.querySelector(".log-problem")).toBeNull();
    await act(async () => Bun.sleep(1600));
    expect(container.querySelector(".log-problem .alert-title")?.textContent).toBe("ev bağlantısı koptu.");
    act(() => root?.render(view({ items, session: session({ status: "busy", problem: null }) })));
    await act(async () => Bun.sleep(900));
    expect(container.querySelector(".log-problem")).toBeNull();
    act(() => root?.render(view({ items, away: true, session: session() })));
    expect(container.querySelector(".state-text")?.textContent).toBe("hub'a bağlantı yok");
  });

  test("a limit is one card with the time, without Claude's own English line", () => {
    seq = 0;
    const at = new Date(2026, 11, 13, 14, 30).getTime();
    const notice = (subtype: string, data: object) => ({ ...item("notice", data), subtype });
    const words = item("assistant", {
      type: "assistant",
      message: { content: [{ type: "text", text: "Claude AI usage limit reached" }] },
      parent_tool_use_id: null,
    });
    const failed = item("result", { type: "result", is_error: true, duration_ms: 20, num_turns: 1 });
    const { container } = render({
      items: [
        item("user_input", { text: "bir" }),
        words,
        failed,
        notice("account_limited", { account: "a1", window: "five_hour", resetsAt: at }),
        notice("accounts_exhausted", { resumeAt: at }),
      ],
      onFix: () => undefined,
    });
    expect(container.querySelector(".log")?.textContent).not.toContain("usage limit");
    expect(container.textContent).not.toContain("Tur hata verdi");
    const cards = [...container.querySelectorAll(".chat-notice")];
    expect(cards.map((card) => card.querySelector(".alert-title")?.textContent)).toEqual([
      "Claude kullanım limitinde.",
    ]);
    expect(cards[0]?.textContent).toContain("14:30");
    expect(container.querySelector(".ev-notice")).toBeNull();
  });

  test("two messages that hit the same limit are told once, before and after the next account goes on", () => {
    seq = 0;
    const at = new Date(2026, 11, 13, 14, 30).getTime();
    const notice = (subtype: string, data: object) => ({ ...item("notice", data), subtype });
    const said = (text: string) =>
      item("assistant", {
        type: "assistant",
        message: { content: [{ type: "text", text }] },
        parent_tool_use_id: null,
      });
    const cutOff = () => [
      said("Claude AI usage limit reached"),
      item("result", { type: "result", is_error: true, duration_ms: 20, num_turns: 1 }),
      notice("account_limited", { account: "a1", window: "five_hour", resetsAt: at }),
    ];
    const asked = [item("user_input", { text: "bir" }), item("user_input", { text: "iki" })];
    const exhausted = () => notice("accounts_exhausted", { resumeAt: at });
    const account = {
      mode: "auto",
      activeLabel: null,
      choices: [],
      machineSignIn: false,
      names: new Map([
        ["a1", "Ana"],
        ["a2", "Yedek"],
      ]),
    };
    const lines = (container: HTMLElement) =>
      [...container.querySelectorAll(".ev-notice, .ev-text, .chat-notice .alert-title")].map((row) =>
        row.textContent?.split(" · ")[0]?.trim(),
      );
    const moved = render({
      session: session({ account }),
      items: [
        ...asked,
        ...cutOff(),
        ...cutOff(),
        notice("account_switch", { from: "a1", to: "a2", reason: "limit" }),
        notice("limit_resume", { to: "a2" }),
        said("Devam ediyorum"),
      ],
    });
    expect(lines(moved.container)).toEqual([
      "Ana kullanım limitine takıldı (5 saatlik pencere)",
      "Yedek hesabına geçildi, iş sürüyor",
      "Limitin kestiği iş kendiliğinden sürüyor",
      "Devam ediyorum",
    ]);
    const stuck = render({
      session: session({ account }),
      items: [...asked, ...cutOff(), exhausted(), ...cutOff(), exhausted()],
      onFix: () => undefined,
    });
    expect(lines(stuck.container)).toEqual(["Claude kullanım limitinde."]);
  });

  test("a read-only session says why and offers a new one instead of the message box", () => {
    const fixes: string[] = [];
    const { container } = render({
      items: [],
      session: session({ readOnly: true, machine: "ev" }),
      onFix: (fix) => fixes.push(fix),
    });
    expect(container.querySelector("textarea")).toBeNull();
    expect(container.querySelector(".archived-bar span")?.textContent).toBe(
      "Bu oturum salt okunur: ev erişimin kaldırıldı.",
    );
    click(container.querySelector(".archived-bar button"));
    expect(fixes).toEqual(["newSession"]);
  });

  test("account notices name the accounts and the times", () => {
    seq = 0;
    const at = new Date(2026, 11, 13, 14, 30).getTime();
    const notice = (subtype: string, data: object) => ({
      ...item("notice", data),
      subtype,
    });
    const account = {
      mode: "auto",
      activeLabel: null,
      choices: [],
      machineSignIn: false,
      names: new Map([
        ["a1", "Ana"],
        ["a2", "Yedek"],
      ]),
    };
    const { container } = render({
      session: session({ account }),
      items: [
        notice("account_limited", { account: "a1", window: "five_hour", resetsAt: at }),
        notice("account_switch", { from: "a1", to: "a2", reason: "limit" }),
        notice("accounts_exhausted", { resumeAt: at }),
        notice("limit_resume", { to: "a1" }),
        notice("account_switch", { from: "a2", to: "gone", reason: "order" }),
        notice("run_ended", { exitCode: 92, reason: "secret" }),
      ],
    });
    const texts = [...container.querySelectorAll(".ev-notice")].map((row) => row.textContent ?? "");
    expect(texts[0]).toStartWith("Ana kullanım limitine takıldı (5 saatlik pencere) · açılış ");
    expect(texts[0]).toContain("14:30");
    expect(texts.slice(1)).toEqual([
      "Yedek hesabına geçildi, iş sürüyor",
      expect.stringContaining("Bütün hesaplar limitte"),
      "Limitin kestiği iş kendiliğinden sürüyor",
      "Sıradaki ilk boş hesaba dönüldü: silinmiş bir hesap",
      "Bu hesabın jetonu makinede yok, Claude başlamadı",
    ]);
  });
});
