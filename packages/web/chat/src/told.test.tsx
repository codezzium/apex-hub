import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { ItemLike } from "@apex-hub/core-transcript";
import { createI18n, LOCALES } from "@apex-hub/web-kit";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { type ChatSession, ChatView, type ChatViewProps } from "./chat-view";
import { CHAT_STRINGS } from "./strings";

let root: Root | null = null;
let seq = 0;

beforeEach(() => {
  seq = 0;
});

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.replaceChildren();
});

const i18n = (() => {
  const value = createI18n("tr");
  for (const l of LOCALES) {
    value.add("chat", l, CHAT_STRINGS[l]);
  }
  return value;
})();

const line = (json: Record<string, unknown>, visible = true): ItemLike => {
  seq += 1;
  return {
    seq,
    ts: Date.now(),
    kind: String(json.type),
    subtype: typeof json.subtype === "string" ? json.subtype : null,
    lane: "main",
    visible,
    payload: JSON.stringify(json),
  };
};

const session: ChatSession = {
  id: "s1",
  title: "Test",
  machine: "atlas",
  cwd: "~",
  status: "busy",
  fileMode: null,
  archived: false,
  permissionMode: "default",
  model: null,
  appliedModel: null,
  effort: null,
  appliedEffort: null,
  ultracode: false,
  ultracodeAvailable: null,
  models: [],
  account: null,
  pending: new Set(),
  thinking: null,
  tasks: [],
  compacting: false,
  context: null,
  limits: null,
};

const quiet = () => undefined;

const render = (items: readonly ItemLike[], more: Partial<ChatViewProps> = {}): HTMLElement => {
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  act(() =>
    root?.render(
      <ChatView
        i18n={i18n}
        session={session}
        items={items}
        loaded
        older="none"
        onLoadOlder={quiet}
        onSend={quiet}
        onInterrupt={quiet}
        onStop={quiet}
        onAnswer={quiet}
        onToggleSidebar={quiet}
        onOptions={quiet}
        onRename={quiet}
        onArchive={quiet}
        onDelete={quiet}
        onAccount={quiet}
        {...more}
      />,
    ),
  );
  return container;
};

const said = (container: HTMLElement): (string | null | undefined)[] => {
  const card = container.querySelector(".chat-notice");
  return [
    card?.querySelector(".alert-title")?.textContent,
    ...[...(card?.querySelectorAll(".alert-desc") ?? [])].map((part) => part.textContent),
  ];
};

const blocked = (reason: string, kept: boolean) =>
  line({
    type: "system",
    subtype: "informational",
    content: "words",
    level: "warning",
    prevent_continuation: true,
    prompt_submit_outcome: { prompt_kept: kept, reason },
  });

describe("what claude tells beside its answers", () => {
  test("a stopped message says who stopped it, why, and what to do", () => {
    expect(said(render([blocked("Prompt names a customer", false)]))).toEqual([
      "Mesajını makinedeki bir kural durdurdu",
      "Prompt names a customer",
      "Claude bu mesajı görmedi. Değiştirip yeniden gönder.",
    ]);
  });

  test("it stays a card when the conversation goes on, and a very long reason folds", () => {
    const long = "x".repeat(5000);
    const container = render([
      blocked(long, true),
      line({ type: "assistant", message: { content: [{ type: "text", text: "OK" }] } }),
    ]);
    expect(said(container)[1]).toHaveLength(401);
    expect(said(container)[2]).toBe("Claude cevap vermedi. Mesaj konuşmada duruyor.");
    expect(container.querySelector(".notice-more pre")?.textContent).toBe(long);
  });

  test("a compaction that failed without a reason still says what it means", () => {
    const container = render([
      line({ type: "system", subtype: "status", status: null, compact_result: "failed" }),
    ]);
    expect(said(container)).toEqual([
      "Sohbet sıkıştırılamadı",
      "Sohbet olduğu gibi sürüyor. Bağlam dolarsa /compact yaz ya da yeni oturum başlat.",
    ]);
  });

  test("a handover names both models in words, and one request is told apart from the session", () => {
    const change = (scope: string) =>
      line({
        type: "system",
        subtype: "model_refusal_fallback",
        direction: "retry",
        scope,
        original_model: "claude-fable-5-2",
        fallback_model: "claude-opus-5-6",
        content: "words",
      });
    expect(said(render([change("session")]))).toEqual([
      "Oturum Opus 5.6 ile sürüyor",
      "Fable 5.2 bunu güvenlik nedeniyle yanıtlamadı. Modeli mesaj kutusundan yeniden seçebilirsin.",
    ]);
    act(() => root?.unmount());
    document.body.replaceChildren();
    expect(said(render([change("local")]))[0]).toBe("Bir isteği Opus 5.6 yanıtladı");
  });

  test("a word from a hook is a quiet line", () => {
    const container = render([
      line({ type: "system", subtype: "informational", content: "Hook says hi", level: "notice" }),
    ]);
    expect(container.querySelector(".ev-notice")?.textContent).toBe("Hook says hi");
    expect(container.querySelector(".chat-notice")).toBeNull();
  });
});

describe("moving running work to the background", () => {
  const tool = (name: string, input: object): ItemLike =>
    line({ type: "assistant", message: { content: [{ type: "tool_use", id: "t1", name, input }] } });
  const started = (background = false): ItemLike =>
    line(
      {
        type: "system",
        subtype: "task_started",
        task_id: "b1",
        tool_use_id: "t1",
        is_backgrounded: background,
      },
      false,
    );
  const button = (container: HTMLElement) => container.querySelector<HTMLButtonElement>(".to-back");
  const press = async (container: HTMLElement): Promise<void> => {
    await act(async () => button(container)?.click());
  };

  test("a command and an agent can be moved once they are known to run, and never twice at a time", async () => {
    for (const [name, input] of [
      ["Bash", { command: "make" }],
      ["Agent", { description: "Look" }],
    ] as const) {
      const asked: string[] = [];
      const never = new Promise<void>(() => undefined);
      const onBackground = (id: string) => {
        asked.push(id);
        return never;
      };
      const call = tool(name, input);
      expect(button(render([call], { onBackground }))).toBeNull();
      act(() => root?.unmount());
      const container = render([call, started()], { onBackground });
      expect(button(container)?.textContent).toBe("Arka plana al");
      expect(button(container)?.closest("summary")).toBeNull();
      await press(container);
      await press(container);
      expect(asked).toEqual(["t1"]);
      expect(button(container)?.disabled).toBe(true);
      expect(container.querySelector("details.fold")?.hasAttribute("open")).toBe(false);
      act(() => root?.unmount());
      document.body.replaceChildren();
    }
  });

  test("a refusal gives the button back", async () => {
    const container = render([tool("Bash", { command: "make" }), started()], {
      onBackground: () => Promise.reject(new Error("no")),
    });
    await press(container);
    expect(button(container)?.disabled).toBe(false);
  });

  test("there is no button for work behind, ended or cut work, a closed Claude or someone else's session", () => {
    const onBackground = quiet;
    const call = tool("Bash", { command: "make" });
    const none = (items: readonly ItemLike[], more: Partial<ChatViewProps> = {}): void => {
      expect(button(render(items, { onBackground, ...more }))).toBeNull();
      act(() => root?.unmount());
      document.body.replaceChildren();
    };
    none([call, started(true)]);
    none([
      call,
      started(),
      line(
        { type: "system", subtype: "task_updated", task_id: "b1", patch: { is_backgrounded: true } },
        false,
      ),
    ]);
    none([
      call,
      started(),
      line({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t1", content: "" }] } }),
    ]);
    none([call, started()], { session: { ...session, status: "stopped" } });
    none([call, started()], { session: { ...session, readOnly: true } });
  });
});
