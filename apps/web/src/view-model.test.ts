import { describe, expect, test } from "bun:test";
import type { SessionItem, SessionStateWire, SessionSummary } from "@apex-hub/protocol";
import { CHAT_STRINGS } from "@apex-hub/web-chat";
import { SIDEBAR_STRINGS } from "@apex-hub/web-sidebar";
import { APP_STRINGS } from "./strings";
import {
  callingBack,
  chatSession,
  doneIds,
  gistOf,
  keepIds,
  lastCwd,
  sideRows,
  visibleFrom,
} from "./view-model";

const state = (overrides: Partial<SessionStateWire> = {}): SessionStateWire => ({
  sessionId: "x",
  status: "ready",
  looping: false,
  background: false,
  model: null,
  permissionMode: "plan",
  effort: "high",
  headSeq: 0,
  pending: [],
  tasks: [],
  compacting: false,
  mcp: [],
  context: null,
  lastActivityAt: 0,
  appliedModel: null,
  appliedEffort: null,
  ultracode: false,
  ultracodeAvailable: null,
  accountMode: "auto",
  fileMode: null,
  activeAccountId: null,
  contentSeq: 0,
  readSeq: 0,
  marked: false,
  asked: "",
  said: "",
  ...overrides,
});

const summary = (id: string, overrides: Partial<SessionSummary> = {}): SessionSummary => ({
  id,
  grantId: "g1",
  spaceId: "sp1",
  machineName: "dev-box",
  cwd: "/home/dev/shop",
  title: id,
  createdAt: 1,
  updatedAt: 10,
  archived: false,
  pinnedAt: null,
  pinnedInFolder: false,
  readOnly: false,
  state: state(),
  ...overrides,
});

describe("view model", () => {
  test("a row carries the place, the pin, the times and the status of its session", () => {
    const [plain, asks, gone, top, inside] = sideRows(
      [
        summary("a", { title: "", updatedAt: 40, createdAt: 4, state: state({ status: "starting" }) }),
        summary("b", { readOnly: true, state: state({ status: "waiting_answer" }) }),
        summary("c", { archived: true, state: null }),
        summary("d", { pinnedAt: 9 }),
        summary("e", { pinnedAt: 9, pinnedInFolder: true }),
      ],
      "Yeni oturum",
      new Set(["a"]),
    );
    expect(plain).toEqual({
      id: "a",
      title: "Yeni oturum",
      gist: "",
      status: "busy",
      unread: false,
      settling: true,
      looping: false,
      updatedAt: 40,
      createdAt: 4,
      archived: false,
      pin: null,
      machine: "dev-box",
      cwd: "/home/dev/shop",
      grantId: "g1",
    });
    expect([asks?.status, asks?.grantId]).toEqual(["waiting", null]);
    expect([gone?.archived, gone?.status]).toEqual([true, "stopped"]);
    expect([top?.pin, inside?.pin]).toEqual(["all", "folder"]);
  });

  test("a short question can be answered from the row, but not where the person only reads", () => {
    const pending = [
      {
        requestId: "r1",
        subtype: "can_use_tool",
        toolName: "AskUserQuestion",
        input: null,
        quick: { question: "Which?", choices: ["A", "B"] },
      },
    ];
    const asks = { state: state({ status: "waiting_answer", pending }) };
    const rows = sideRows([summary("a", asks), summary("b", { ...asks, readOnly: true })], "x");
    expect(rows.map(({ ask }) => ask)).toEqual([
      { requestId: "r1", question: "Which?", choices: ["A", "B"] },
      undefined,
    ]);
  });

  test("a row says the person's words while Claude works, Claude's when it is over and the question while it waits", () => {
    const words = { asked: "Testleri düzelt", said: "Hepsi geçti." };
    expect(gistOf(state({ ...words, status: "busy" }), "x")).toBe("Testleri düzelt");
    expect(gistOf(state({ ...words, status: "background" }), "x")).toBe("Testleri düzelt");
    expect(gistOf(state({ ...words, status: "ready" }), "x")).toBe("Hepsi geçti.");
    expect(gistOf(state({ ...words, status: "busy" }), "Testleri düzelt")).toBe("");
    const pending = [
      { requestId: "r", subtype: "can_use_tool", toolName: "Bash", input: null, about: "Bash: ls" },
    ];
    expect(gistOf(state({ ...words, status: "waiting_answer", pending }), "x")).toBe("Bash: ls");
    expect(gistOf(null, "x")).toBe("");
  });

  test("a session calls back when it waits or is really over with something unread, and never while it works", () => {
    const over = { contentSeq: 9, readSeq: 4 };
    const list = [
      summary("works", { state: state({ ...over, status: "busy" }) }),
      summary("behind", { state: state({ ...over, status: "background" }) }),
      summary("asks", { state: state({ status: "waiting_answer" }) }),
      summary("over", { state: state({ ...over, status: "ready" }) }),
      summary("read", { state: state({ contentSeq: 9, readSeq: 9 }) }),
      summary("marked", { state: state({ marked: true }) }),
      summary("limit", { state: state({ ...over, status: "limited" }) }),
      summary("away", { state: state({ ...over, status: "offline" }) }),
      summary("old", { archived: true, state: state(over) }),
    ];
    const calls = (here: string | null, settling: string[] = []) =>
      callingBack(list, new Set(here === null ? [] : [here]), new Set(settling)).map(({ id }) => id);
    expect(calls(null)).toEqual(["asks", "over", "marked"]);
    expect(calls(null, ["over"])).toEqual(["asks", "marked"]);
    expect(doneIds(list, new Set())).toEqual(["over", "marked"]);
    expect(calls("over")).toEqual(["asks", "marked"]);
    expect(calls("asks")).toEqual(["asks", "over", "marked"]);
    expect(sideRows([summary("a", { state: state(over) })], "x")[0]?.unread).toBe(true);
  });

  test("prefers the live feed state and keeps unknown parts empty", () => {
    const session = chatSession(
      summary("a"),
      state({ status: "busy", model: "opus" }),
      new Set(["r1"]),
      { tokens: 5, seconds: 2 },
      "Yeni oturum",
    );
    expect(session).toMatchObject({
      status: "busy",
      model: "opus",
      effort: "high",
      permissionMode: "plan",
      tasks: [],
      compacting: false,
      servers: [],
      context: null,
      limits: null,
    });
    expect(chatSession(summary("b", { state: null }), undefined, new Set(), null, "x").status).toBe(
      "stopped",
    );
  });

  test("a session says where its files go only when it was chosen for it", () => {
    const of = (live: SessionStateWire | null) =>
      chatSession(summary("a", { state: live }), undefined, new Set(), null, "Yeni oturum").fileMode;
    expect([of(state({ fileMode: "message" })), of(state()), of(null)]).toEqual(["message", null, null]);
  });

  test("keeps the same set while the ids stay the same", () => {
    const first = keepIds(new Set(), ["r1", "r2"]);
    expect(keepIds(first, ["r2", "r1"])).toBe(first);
    expect(keepIds(first, ["r1"])).not.toBe(first);
  });

  test("suggests the most recent folder on a machine", () => {
    const sessions = [
      summary("a", { cwd: "/old", updatedAt: 1 }),
      summary("b", { cwd: "/new", updatedAt: 9 }),
      summary("c", { machineName: "other", cwd: "/elsewhere", updatedAt: 99 }),
    ];
    expect(lastCwd(sessions, "dev-box")).toBe("/new");
    expect(lastCwd(sessions, "nowhere")).toBe("");
  });

  test("every string exists in English and Turkish", () => {
    for (const catalog of [APP_STRINGS, CHAT_STRINGS, SIDEBAR_STRINGS]) {
      expect(Object.keys(catalog.tr).sort()).toEqual(Object.keys(catalog.en).sort());
    }
  });
});

describe("visibleFrom", () => {
  const item = (seq: number, visible = true): SessionItem => ({
    seq,
    ts: 0,
    runId: null,
    stream: "out",
    kind: "assistant",
    subtype: null,
    lane: "main",
    visible,
    opId: null,
    payload: "{}",
  });

  test("adds only new visible items and keeps the list when nothing visible arrived", () => {
    const one = [item(1), item(2, false), item(3)];
    const first = visibleFrom({ source: [], visible: [] }, one);
    expect(first.visible.map((entry) => entry.seq)).toEqual([1, 3]);
    const hidden = visibleFrom(first, [...one, item(4, false)]);
    expect(hidden.visible).toBe(first.visible);
    const shown = visibleFrom(hidden, [...one, item(4, false), item(5)]);
    expect(shown.visible.map((entry) => entry.seq)).toEqual([1, 3, 5]);
    expect(shown.visible[0]).toBe(first.visible[0]);
  });

  test("starts over when older items arrive in front", () => {
    const newer = [item(5), item(6)];
    const first = visibleFrom({ source: [], visible: [] }, newer);
    const again = visibleFrom(first, [item(3), item(4, false), ...newer]);
    expect(again.visible.map((entry) => entry.seq)).toEqual([3, 5, 6]);
  });
});
