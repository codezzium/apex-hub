import { afterEach, beforeEach, expect, test } from "bun:test";
import type { ItemLike } from "@apex-hub/core-transcript";
import { createI18n, LOCALES } from "@apex-hub/web-kit";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { type ChatSession, ChatView, type ChatViewProps } from "./chat-view";
import { FileMenu } from "./file-menu";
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

const call = (name: string, input: object): ItemLike =>
  line({
    type: "assistant",
    message: { id: `m${seq}`, content: [{ type: "tool_use", id: "t1", name, input }] },
  });
const result = (text: string, isError = false): ItemLike =>
  line({
    type: "user",
    message: {
      role: "user",
      content: [{ type: "tool_result", tool_use_id: "t1", content: text, is_error: isError }],
    },
  });

for (const name of ["mcp__apex-hub__send_files", "SendUserFile"]) {
  test(`files that claude sends with ${name} stand by name, and a press opens the viewer without a menu`, () => {
    const opened: unknown[] = [];
    const host = render(
      [
        call(name, {
          files: ["D:\\Oyun\\02-üç yol.jpg", "/srv/rapor.pdf", "/srv/rapor.pdf"],
          caption: " Yeni sürümden ",
        }),
        result("2 files shown to the user."),
      ],
      {
        fileActions: { view: (file) => opened.push(file), download: quiet },
        fileMenu: FileMenu,
      },
    );
    const row = host.querySelector(".ev-sent");
    expect(row?.querySelector(".sent-names")?.textContent).toBe("Send 02-üç yol.jpg, rapor.pdf");
    expect(row?.querySelector(".sent-say")?.textContent).toBe("Yeni sürümden");
    expect(row?.hasAttribute("data-pending")).toBe(false);
    const [first] = host.querySelectorAll<HTMLElement>(".sent-file");
    act(() => first?.click());
    expect(opened).toEqual([{ path: "/d/Oyun/02-üç yol.jpg", line: null }]);
    expect(document.body.querySelector("[role=menu]")).toBeNull();
  });
}

test("a row waits while the hub looks for the files", () => {
  const host = render([call("mcp__apex-hub__send_files", { files: ["/srv/a.png"] })]);
  expect(host.querySelector(".ev-sent[data-pending] .tool-spin")).not.toBeNull();
  expect(host.querySelectorAll(".sent-say")).toHaveLength(0);
});

test("files that could not be sent say why and open nothing", () => {
  const host = render([
    call("mcp__apex-hub__send_files", { files: ["/srv/yok.png"] }),
    result("Nothing was shown: /srv/yok.png is not on shop, or ayse may not open it", true),
  ]);
  const row = host.querySelector(".ev-sent[data-failed]");
  expect(row?.querySelector(".sent-names")?.textContent).toBe("Send yok.png");
  expect(row?.querySelector(".sent-say")?.textContent).toContain("/srv/yok.png is not on shop");
  expect(row?.querySelector("[data-path]")).toBeNull();
});

test("a call without files is shown like any other tool", () => {
  const host = render([call("SendUserFile", { files: [] })]);
  expect(host.querySelector(".ev-sent")).toBeNull();
  expect(host.querySelector(".ev-step .fold-line b")?.textContent).toBe("SendUserFile");
});
