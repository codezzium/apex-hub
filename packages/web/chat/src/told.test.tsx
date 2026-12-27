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

describe("messages between sessions", () => {
  const heard = (body: string, name: string | undefined = "release notes") =>
    line({
      type: "user",
      message: { role: "user", content: "wrapped" },
      isReplay: true,
      isSynthetic: true,
      origin: { kind: "peer", from: "uds:/tmp/1.sock", name, body },
    });
  const sends = (input: object) =>
    line({
      type: "assistant",
      message: { content: [{ type: "tool_use", id: "t1", name: "SendMessage", input }] },
    });
  const answered = (outcome: object) =>
    line({
      type: "user",
      message: {
        content: [
          {
            type: "tool_result",
            tool_use_id: "t1",
            content: [{ type: "text", text: JSON.stringify(outcome) }],
          },
        ],
      },
    });
  const hold = (state: string, cause?: string) =>
    line({
      type: "system",
      subtype: "peer_message_hold",
      state,
      message_uuid: "p1",
      from_name: "release notes",
      cause,
    });
  const card = (container: HTMLElement) => {
    const found = container.querySelector(".ev-mail");
    return {
      title: found?.querySelector(".agent-title")?.textContent,
      about: found?.querySelector(".agent-sub")?.textContent,
      side: found?.querySelector(".agent-state")?.textContent,
      state: found?.getAttribute("data-task"),
      open: found?.querySelector("details")?.open,
      body: found?.querySelector(".agent-body")?.textContent?.trim(),
    };
  };

  test("a message that came says from whom, shows its first line, and holds the whole text folded", () => {
    const container = render([heard("The **build** is green.\n\n- one\n- two")]);
    expect(card(container)).toMatchObject({
      title: "Gelen mesaj · release notes",
      about: "The build is green.",
      state: null,
      open: false,
    });
    expect(container.querySelector(".ev-mail strong")?.textContent).toBe("build");
    expect(container.querySelectorAll(".ev-mail li")).toHaveLength(2);
    expect(card(container).side).toMatch(/\d\d:\d\d/);
  });

  test("what another session writes is never taken as markup of the page", () => {
    const container = render([heard("<img src=x onerror=alert(1)> <b>hi</b>", "<i>x</i>")]);
    expect(container.querySelector(".ev-mail img, .ev-mail b, .ev-mail i")).toBeNull();
    expect(card(container).title).toBe("Gelen mesaj · <i>x</i>");
  });

  test("a message without a name says so", () => {
    const container = render([
      line({
        type: "user",
        message: { content: "x" },
        isReplay: true,
        origin: { kind: "peer", body: "hello" },
      }),
    ]);
    expect(card(container)).toMatchObject({ title: "Gelen mesaj · başka bir oturum", about: "hello" });
  });

  test("a sent message goes from its way to sent", () => {
    const call = sends({ to: "docs", message: "Is it green?", summary: "Ask" });
    const container = render([call]);
    expect(card(container)).toMatchObject({
      title: "Giden mesaj · docs",
      about: "Is it green?",
      side: "",
      state: "running",
    });
    expect(container.querySelector(".ev-mail .tool-spin")).not.toBeNull();
    act(() => root?.unmount());
    expect(card(render([call, answered({ success: true, message: "on its way" })]))).toMatchObject({
      side: "gönderildi",
      state: "completed",
      body: "Is it green?",
    });
  });

  test("a message that did not get through shows why at once, and keeps its text", () => {
    const container = render([
      sends({ to: "docs", message: "Is it green?" }),
      answered({ success: false, message: "No agent named 'docs' is reachable." }),
    ]);
    expect(card(container)).toMatchObject({
      about: "No agent named 'docs' is reachable.",
      side: "gönderilemedi",
      state: "failed",
    });
    expect(card(container).body).toContain("Is it green?");
  });

  test("a message cut off by a stop is neither sent nor failed", () => {
    const container = render([
      sends({ to: "docs", message: "Is it green?" }),
      line({ type: "result", subtype: "error_during_execution", is_error: true, terminal_reason: "aborted" }),
    ]);
    expect(card(container)).toMatchObject({ side: "", state: null });
  });

  test("a held message says why it waits, then why it was lost, and goes when it comes through", () => {
    const wait = hold("held", "mode-mismatch");
    expect(said(render([wait]))).toEqual([
      "Bekletilen mesaj · release notes",
      "Gönderen oturum izin sormadan çalıştığı için Claude onu okumadı. O oturumun modunu değiştirip yeniden gönder.",
    ]);
    act(() => root?.unmount());
    document.body.replaceChildren();
    expect(said(render([wait, hold("dropped")]))[0]).toBe("Teslim edilmeyen mesaj · release notes");
    act(() => root?.unmount());
    document.body.replaceChildren();
    const through = render([wait, hold("released"), heard("now?")]);
    expect(through.querySelector(".chat-notice")).toBeNull();
    expect(card(through).about).toBe("now?");
    act(() => root?.unmount());
    document.body.replaceChildren();
    expect(said(render([hold("held")]))[1]).toBe(
      "Claude'un ayarı başka oturumlardan gelen mesajları bekletiyor.",
    );
  });

  test("what became of a sent message is a short line", () => {
    const container = render([
      line({
        type: "system",
        subtype: "informational",
        level: "warning",
        content:
          "Cross-session message held by the receiving session (recipient: @docs). Claude in that session…",
      }),
    ]);
    expect(container.querySelector(".ev-notice")?.textContent).toBe(
      "docs mesajı bekletiyor, oradaki Claude henüz okumadı",
    );
  });

  test("the notice changes in place while the page is open", () => {
    const wait = hold("held", "mode-mismatch");
    const container = render([wait]);
    const more = [wait, hold("dropped")];
    act(() =>
      root?.render(
        <ChatView
          i18n={i18n}
          session={session}
          items={more}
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
        />,
      ),
    );
    expect(said(container)[0]).toBe("Teslim edilmeyen mesaj · release notes");
  });
});
