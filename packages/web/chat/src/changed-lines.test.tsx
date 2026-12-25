import { afterEach, expect, test } from "bun:test";
import type { ItemLike } from "@apex-hub/core-transcript";
import { createI18n, LOCALES } from "@apex-hub/web-kit";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { type ChatSession, ChatView } from "./chat-view";
import { noticeLabel } from "./rows";
import { CHAT_STRINGS } from "./strings";

let root: Root | null = null;

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
});

const i18nIn = (locale: "tr" | "en") => {
  const value = createI18n(locale);
  for (const l of LOCALES) {
    value.add("chat", l, CHAT_STRINGS[l]);
  }
  return value;
};
const i18n = i18nIn("tr");

let seq = 0;
const item = (kind: string, payload: object): ItemLike => {
  seq += 1;
  return {
    seq,
    ts: 0,
    kind,
    subtype: null,
    lane: "main",
    visible: true,
    payload: JSON.stringify(payload),
  };
};
const say = (text: string) =>
  item("assistant", { type: "assistant", message: { content: [{ type: "text", text }] } });
const call = (id: string, name: string, input: object) =>
  item("assistant", { type: "assistant", message: { content: [{ type: "tool_use", id, name, input }] } });
const answer = (id: string, content: string, tool_use_result: unknown, is_error = false) =>
  item("user", {
    type: "user",
    message: { content: [{ type: "tool_result", tool_use_id: id, content, is_error }] },
    tool_use_result,
  });
const ask = (id: string, tool_name: string, input: object) =>
  item("control_request", {
    type: "control_request",
    request_id: id,
    request: { subtype: "can_use_tool", tool_name, input },
  });

const EDIT = { file_path: "/p/a.ts", old_string: "<b>old</b>", new_string: "<b>new</b>\nmore" };
const PATCH = {
  structuredPatch: [
    {
      oldStart: 7,
      oldLines: 2,
      newStart: 7,
      newLines: 3,
      lines: [" x", "-<b>old</b>", "+<b>new</b>", "+more"],
    },
  ],
};
const file = (count: number) => ({
  file_path: "/p/b.ts",
  content: Array.from({ length: count }, (_, index) => `line ${index}`).join("\n"),
});

const session: ChatSession = {
  id: "s1",
  title: "Deneme oturumu",
  machine: "dev-box",
  cwd: "~/proje",
  status: "ready",
  model: "opus",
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
  pending: new Set(),
  thinking: null,
  tasks: [],
  compacting: false,
  context: null,
  limits: null,
};
const nothing = () => undefined;

function view(items: readonly ItemLike[], some: Partial<ChatSession> = {}) {
  return (
    <ChatView
      i18n={i18n}
      session={{ ...session, ...some }}
      items={items}
      loaded={true}
      older="none"
      onLoadOlder={nothing}
      onSend={nothing}
      onInterrupt={nothing}
      onStop={nothing}
      onAnswer={nothing}
      onToggleSidebar={nothing}
      onOptions={nothing}
      onRename={nothing}
      onArchive={nothing}
      onDelete={nothing}
      onAccount={nothing}
    />
  );
}

function show(items: readonly ItemLike[], some: Partial<ChatSession> = {}): HTMLElement {
  const container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  act(() => root?.render(view(items, some)));
  return container;
}

const fold = (container: HTMLElement) => container.querySelector<HTMLDetailsElement>("li:last-child details");
const turn = (container: HTMLElement, open: boolean) =>
  act(() => {
    const details = fold(container);
    if (details === null) {
      throw new Error("no fold");
    }
    details.open = open;
    details.dispatchEvent(new Event("toggle"));
  });

test("a finished edit is open and shows its lines, a running one stays as it was", () => {
  seq = 0;
  const running = [call("t1", "Edit", EDIT)];
  const container = show(running, { status: "busy" });
  expect(fold(container)?.open).toBe(false);
  expect(container.querySelector(".changes, .change-count")).toBeNull();
  act(() => root?.render(view([...running, answer("t1", "updated", PATCH)])));
  expect(fold(container)?.open).toBe(true);
  expect(container.querySelector(".fold-line")?.textContent).toBe("Edit/p/a.ts+2−1");
  expect(container.querySelector(".changes")?.getAttribute("aria-label")).toBe("Değişiklikler: /p/a.ts");
  expect(
    [...container.querySelectorAll<HTMLElement>(".changes code > *")].map((run) => [
      run.tagName,
      run.dataset.margin,
      run.textContent,
    ]),
  ).toEqual([
    ["SPAN", "7  ", "x"],
    ["DEL", "8 -", "<b>old</b>"],
    ["INS", "8 +\n9 +", "<b>new</b>\nmore"],
  ]);
});

test("a long change stays closed and says how many lines it leaves out", () => {
  seq = 0;
  const container = show([call("t1", "Write", file(450)), answer("t1", "created", { type: "create" })]);
  expect(fold(container)?.open).toBe(false);
  expect(container.querySelector(".change-count")?.textContent).toBe("+450");
  expect(container.querySelector(".changes > p")?.textContent).toBe("Gösterilmeyen satır: 50");
});

test("a failed edit shows its error and stays closed", () => {
  seq = 0;
  const container = show([call("t1", "Edit", EDIT), answer("t1", "not found", "Error: not found", true)]);
  expect(fold(container)?.open).toBe(false);
  expect(container.querySelector(".changes, .change-count")).toBeNull();
  expect(container.querySelector(".tool-asked")?.textContent).toContain("file_path: /p/a.ts");
  expect(container.querySelector(".tool-result")?.textContent).toBe("not found");
});

test("what a person closes stays closed, also when the row went out of sight or the edit came back", () => {
  seq = 0;
  const items = [
    ...Array.from({ length: 300 }, (_, index) => say(`satır ${index}`)),
    call("t1", "Edit", EDIT),
    answer("t1", "updated", PATCH),
  ];
  const container = show(items);
  const log = container.querySelector<HTMLElement>(".log");
  if (log === null) {
    throw new Error("no log");
  }
  Object.defineProperty(log, "clientHeight", { configurable: true, value: 400 });
  Object.defineProperty(log, "scrollHeight", { configurable: true, value: 30_000 });
  const scroll = (top: number) => {
    log.scrollTop = top;
    act(() => log.dispatchEvent(new Event("scroll")));
  };
  scroll(29_600);
  expect(fold(container)?.open).toBe(true);
  turn(container, false);
  scroll(0);
  expect(container.querySelector(".chat-list details")).toBeNull();
  scroll(29_600);
  expect(fold(container)?.open).toBe(false);
  turn(container, true);
  scroll(0);
  scroll(29_600);
  expect(fold(container)?.open).toBe(true);
});

test("a row closed while the tool ran does not open by itself", () => {
  seq = 0;
  const running = [call("t1", "Edit", EDIT)];
  const container = show(running, { status: "busy" });
  turn(container, true);
  turn(container, false);
  act(() => root?.render(view([...running, answer("t1", "updated", PATCH)])));
  expect(container.querySelector(".changes")).not.toBeNull();
  expect(fold(container)?.open).toBe(false);
});

test("a permission for an edit shows the change at once, before and after the answer", () => {
  seq = 0;
  const asking = [ask("r1", "Edit", EDIT)];
  const container = show(asking, { status: "waiting_answer", pending: new Set(["r1"]) });
  expect(container.querySelector(".perm details")).toBeNull();
  expect(container.querySelector(".perm .changes del")?.textContent).toBe("<b>old</b>");
  expect(container.querySelector(".perm .changes ins")?.textContent).toBe("<b>new</b>\nmore");
  act(() => root?.render(view(asking)));
  expect(container.querySelector(".ev-perm-done .fold-line")?.textContent).toBe(
    "Edit isteği kapandı/p/a.ts+2−1",
  );
  expect(container.querySelector(".ev-perm-done .changes del")?.textContent).toBe("<b>old</b>");
});

test("a permission that cannot show everything keeps the details, and other tools keep theirs", () => {
  seq = 0;
  const waiting = { status: "waiting_answer", pending: new Set(["r1", "r2"]) } as const;
  const container = show([ask("r1", "Write", file(401)), ask("r2", "Bash", { command: "ls" })], waiting);
  const [write, bash] = container.querySelectorAll(".perm");
  expect(write?.querySelector(".changes > p")?.textContent).toBe("Gösterilmeyen satır: 1");
  expect(write?.querySelector("details .code-block")?.textContent).toContain("line 400");
  expect(bash?.querySelector(".changes")).toBeNull();
  expect(bash?.querySelector("details .code-block")?.textContent).toContain('"command": "ls"');
});

test("a permission to replace every place in a file says so, and gives no count of one place", () => {
  for (const replace_all of [true, "true", false]) {
    seq = 0;
    const asking = [ask("r1", "Edit", { ...EDIT, replace_all })];
    const said = replace_all === false ? undefined : "Bu yazı dosyada geçtiği her yerde değişir.";
    const container = show(asking, { status: "waiting_answer", pending: new Set(["r1"]) });
    expect(container.querySelector(".perm .changes > p")?.textContent).toBe(said);
    act(() => root?.render(view(asking)));
    expect(container.querySelector(".ev-perm-done .changes > p")?.textContent).toBe(said);
    expect(container.querySelector(".ev-perm-done .change-count")?.textContent).toBe(
      replace_all === false ? "+2−1" : undefined,
    );
    act(() => root?.unmount());
  }
});

test("the whole path stands on the open card, on the answered one and on the finished row", () => {
  seq = 0;
  const file_path = `/home/dev/projects/shop/${"packages/very/long/folder/name/".repeat(5)}settings/secrets.env`;
  const waiting = { status: "waiting_answer", pending: new Set(["r1", "r2"]) } as const;
  const container = show(
    [ask("r1", "Edit", { ...EDIT, file_path }), ask("r2", "Write", { file_path, content: "a\n" })],
    waiting,
  );
  expect([...container.querySelectorAll(".perm .perm-t")].map((shown) => shown.textContent)).toEqual([
    file_path,
    file_path,
  ]);
  act(() =>
    root?.render(
      view([
        call("t1", "Edit", { ...EDIT, file_path }),
        ask("r1", "Edit", { ...EDIT, file_path }),
        answer("t1", "updated", PATCH),
      ]),
    ),
  );
  expect([...container.querySelectorAll(".fold-line > code")].map((shown) => shown.textContent)).toEqual([
    file_path,
    file_path,
  ]);
});

test("an answered permission to write a file leaves the count to the row that knows the old file", () => {
  seq = 0;
  const asking = [ask("r1", "Write", file(3))];
  const container = show(asking, { status: "waiting_answer", pending: new Set(["r1"]) });
  act(() => root?.render(view(asking)));
  expect(container.querySelector(".ev-perm-done .fold-line")?.textContent).toBe(
    "Write isteği kapandı/p/b.ts",
  );
  expect(container.querySelector(".ev-perm-done .changes ins")?.textContent).toBe("line 0\nline 1\nline 2");
});

test("a Claude that was closed after a long quiet time says so", () => {
  expect(noticeLabel(i18n, "run_ended", { reason: "idle" })).toBe(CHAT_STRINGS.tr["chat.run.idle"]);
  expect(noticeLabel(i18nIn("en"), "run_ended", { reason: "idle" })).toBe(CHAT_STRINGS.en["chat.run.idle"]);
  expect(noticeLabel(i18n, "run_ended", { reason: null })).toBe("Claude kapandı");
});
