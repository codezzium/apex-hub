import { describe, expect, test } from "bun:test";
import {
  HubError,
  SEND_TEXT_LIMIT,
  type SessionItem,
  type SessionStateWire,
  type SessionSummary,
  type UploadedFile,
} from "@apex-hub/protocol";
import { createSyncClient } from "@apex-hub/web-sync";
import { FakeNet, type FakeSocket, welcome } from "@apex-hub/web-sync/testing";
import {
  createHubStore,
  type HubStore,
  type OutboxPort,
  type Outgoing,
  type StoreOptions,
  thinkingOf,
} from "./store";

const state = (sessionId: string, overrides: Partial<SessionStateWire> = {}): SessionStateWire => ({
  sessionId,
  status: "ready",
  looping: false,
  background: false,
  model: "opus",
  permissionMode: "default",
  effort: null,
  headSeq: 0,
  pending: [],
  tasks: [],
  compacting: false,
  mcp: [],
  context: null,
  lastActivityAt: 1,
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
  title: `title ${id}`,
  createdAt: 1,
  updatedAt: 2,
  archived: false,
  pinnedAt: null,
  pinnedInFolder: false,
  readOnly: false,
  state: state(id),
  ...overrides,
});

const event = (seq: number, overrides: Partial<SessionItem> = {}): SessionItem => ({
  seq,
  ts: seq * 1000,
  runId: "r1",
  stream: "out",
  kind: "assistant",
  subtype: null,
  lane: "main",
  visible: true,
  opId: null,
  payload: JSON.stringify({ type: "assistant", n: seq }),
  ...overrides,
});

interface Harness {
  readonly net: FakeNet;
  readonly store: HubStore;
  readonly socket: () => FakeSocket;
  readonly flush: () => void;
  readonly flushes: () => number;
  readonly invalid: string[];
  readonly close: () => void;
}

function memoryOutbox(initial: readonly Outgoing[] = []): OutboxPort & { entries(): Outgoing[] } {
  const saved = new Map(initial.map((entry) => [entry.opId, entry]));
  return {
    load: () => [...saved.values()],
    save: (entry) => {
      saved.set(entry.opId, entry);
      return true;
    },
    remove: (opId) => saved.delete(opId),
    entries: () => [...saved.values()],
  };
}

const outcome = (promise: Promise<void>): Promise<string> =>
  promise.then(
    () => "kept",
    () => "refused",
  );

function harness(keep?: number, keepBytes?: number, extra: Partial<StoreOptions> = {}): Harness {
  const net = new FakeNet();
  const pending: (() => void)[] = [];
  let count = 0;
  const invalid: string[] = [];
  const sync = createSyncClient({ url: "ws://hub.test/ws", build: "test", socket: net.factory });
  let ids = 0;
  const store = createHubStore({
    sync,
    newId: () => {
      ids += 1;
      return `op-${ids}`;
    },
    schedule: (flush) => pending.push(flush),
    ...(keep === undefined ? {} : { keep }),
    ...(keepBytes === undefined ? {} : { keepBytes }),
    draftMs: 0,
    onInvalid: (topic, kind) => invalid.push(`${topic}:${kind}`),
    ...extra,
  });
  store.subscribe(() => {
    count += 1;
  });
  sync.start();
  net.last.open();
  net.last.receive(welcome());
  return {
    net,
    store,
    socket: () => net.last,
    flush: () => {
      for (const run of pending.splice(0)) {
        run();
      }
    },
    flushes: () => count,
    invalid,
    close: () => sync.close(),
  };
}

describe("hub store", () => {
  test("keeps the sidebar from list, upsert and remove events and publishes once per frame", () => {
    const h = harness();
    const before = h.store.getSnapshot();
    h.socket().receive({
      t: "ev",
      topic: "sidebar",
      kind: "list",
      data: [summary("a"), summary("b"), summary("old", { archived: true })],
    });
    h.socket().receive({ t: "ev", topic: "sidebar", kind: "upsert", data: summary("c") });
    h.socket().receive({ t: "ev", topic: "sidebar", kind: "upsert", data: summary("a", { archived: true }) });
    h.socket().receive({ t: "ev", topic: "sidebar", kind: "remove", data: { sessionId: "b" } });
    expect(h.store.getSnapshot()).toBe(before);
    h.flush();
    const after = h.store.getSnapshot();
    expect([...after.sessions.keys()]).toEqual(["c"]);
    expect([...after.archived.keys()]).toEqual(["a"]);
    expect(after.archivedLoaded).toBe(false);
    expect(after.sidebarLoaded).toBe(true);
    expect(after.status).toBe("live");
    expect(h.flushes()).toBe(1);
    h.socket().receive({ t: "ev", topic: "sidebar", kind: "upsert", data: { id: "broken" } });
    expect(h.invalid).toEqual(["sidebar:upsert"]);
  });

  test("a feed loads from its window, ignores repeats, and resumes from its cursor", () => {
    const h = harness();
    h.socket().receive({ t: "ev", topic: "sidebar", kind: "list", data: [summary("a")] });
    h.store.open("a");
    expect(h.socket().frames("sub")).toEqual([{ t: "sub", topic: "s:a" }]);
    h.flush();
    expect(h.store.getSnapshot().feeds.get("a")?.loaded).toBe(false);
    h.socket().receive({
      t: "ev",
      topic: "s:a",
      kind: "window",
      data: { items: [event(4), event(5, { visible: false })], olderSeq: 3 },
    });
    h.socket().receive({ t: "ev", topic: "s:a", kind: "state", data: state("a", { status: "busy" }) });
    h.socket().receive({ t: "ev", topic: "s:a", kind: "events", data: { items: [event(5), event(6)] } });
    h.flush();
    const feed = h.store.getSnapshot().feeds.get("a");
    expect(feed?.items.map((item) => item.seq)).toEqual([4, 5, 6]);
    expect(feed?.olderSeq).toBe(3);
    expect(feed?.loaded).toBe(true);
    expect(feed?.state?.status).toBe("busy");
    expect(h.store.getSnapshot().sessions.get("a")?.state?.status).toBe("busy");
    const sidebar = h.store.getSnapshot().sessions;
    h.socket().receive({
      t: "ev",
      topic: "s:a",
      kind: "state",
      data: state("a", { status: "busy", headSeq: 9 }),
    });
    h.flush();
    expect(h.store.getSnapshot().sessions).toBe(sidebar);
    expect(h.store.getSnapshot().feeds.get("a")?.state?.headSeq).toBe(9);
  });

  test("reconnects with the cursor, trims above a lower head and reloads the tail after falling behind", () => {
    const net = new FakeNet();
    const sync = createSyncClient({
      url: "ws://hub.test/ws",
      build: "test",
      socket: net.factory,
      timers: {
        after: (_ms, run) => {
          run();
          return () => undefined;
        },
      },
    });
    const store = createHubStore({ sync, newId: () => "op", schedule: (flush) => flush() });
    sync.start();
    net.last.open();
    net.last.receive(welcome());
    store.open("a");
    net.last.receive({
      t: "ev",
      topic: "s:a",
      kind: "window",
      data: { items: [event(1), event(2)], olderSeq: null },
    });
    net.last.receive({ t: "ev", topic: "s:a", kind: "state", data: state("a") });
    net.last.receive({ t: "ev", topic: "s:a", kind: "events", data: { items: [event(3)] } });
    net.last.drop();
    net.last.open();
    expect(net.last.frames("hello")[0]?.subs).toEqual([
      { topic: "sidebar" },
      { topic: "accounts" },
      { topic: "s:a", after: 3 },
    ]);
    net.last.receive(welcome({ "s:a": 2 }, "b2"));
    expect(net.last.frames("sub")).toEqual([{ t: "sub", topic: "s:a", after: 2 }]);
    expect(
      store
        .getSnapshot()
        .feeds.get("a")
        ?.items.map((item) => item.seq),
    ).toEqual([1, 2]);
    net.last.receive({ t: "behind", topic: "s:a", head: 9 });
    expect(net.last.frames("sub").at(-1)).toEqual({ t: "sub", topic: "s:a" });
    net.last.receive({ t: "ev", topic: "s:a", kind: "events", data: { items: [event(8)] } });
    expect(
      store
        .getSnapshot()
        .feeds.get("a")
        ?.items.map((item) => item.seq),
    ).toEqual([1, 2]);
    net.last.receive({
      t: "ev",
      topic: "s:a",
      kind: "window",
      data: { items: [event(7), event(9)], olderSeq: 6 },
    });
    const feed = store.getSnapshot().feeds.get("a");
    expect(feed?.items.map((item) => item.seq)).toEqual([7, 9]);
    expect(feed?.olderSeq).toBe(6);
    expect(feed?.loaded).toBe(true);
  });

  test("streamed text builds drafts that end with the turn", () => {
    const h = harness();
    h.store.open("a");
    h.socket().receive({
      t: "ev",
      topic: "s:a",
      kind: "window",
      data: { items: [event(1)], olderSeq: null },
    });
    h.socket().receive({ t: "ev", topic: "s:a", kind: "state", data: state("a", { status: "busy" }) });
    const partial = (text: string) =>
      h.socket().receive({
        t: "ev",
        topic: "s:a",
        kind: "partial",
        data: { items: [{ message: "msg_1", index: 0, text }] },
      });
    partial("mer");
    partial("haba");
    h.flush();
    expect([...(h.store.getSnapshot().feeds.get("a")?.drafts ?? [])]).toEqual([["m:msg_1:0", "merhaba"]]);
    h.socket().receive({
      t: "ev",
      topic: "s:a",
      kind: "events",
      data: { items: [event(2, { kind: "result" })] },
    });
    h.flush();
    expect(h.store.getSnapshot().feeds.get("a")?.drafts.size).toBe(0);
    partial("yeni");
    h.flush();
    expect(h.store.getSnapshot().feeds.get("a")?.drafts.size).toBe(1);
    h.socket().receive({ t: "ev", topic: "s:a", kind: "state", data: state("a", { status: "ready" }) });
    h.flush();
    expect(h.store.getSnapshot().feeds.get("a")?.drafts.size).toBe(0);
  });

  test("keeps only the most recent feeds subscribed", () => {
    const h = harness(2);
    h.store.open("a");
    h.store.open("b");
    h.store.open("a");
    h.store.open("c");
    expect(h.socket().frames("unsub")).toEqual([{ t: "unsub", topic: "s:b" }]);
    h.flush();
    expect([...h.store.getSnapshot().feeds.keys()].sort()).toEqual(["a", "c"]);
  });

  test("drops older warm feeds once they hold too many bytes, but never the one being opened", () => {
    const h = harness(4, 1000);
    const big = (seq: number) =>
      event(seq, { payload: JSON.stringify({ type: "assistant", text: "x".repeat(600) }) });
    h.store.open("a");
    h.socket().receive({ t: "ev", topic: "s:a", kind: "window", data: { items: [big(1)], olderSeq: null } });
    h.store.open("b");
    h.socket().receive({ t: "ev", topic: "s:b", kind: "window", data: { items: [big(2)], olderSeq: null } });
    expect(h.socket().frames("unsub")).toEqual([]);
    h.store.open("c");
    expect(h.socket().frames("unsub")).toEqual([{ t: "unsub", topic: "s:a" }]);
    h.flush();
    expect([...h.store.getSnapshot().feeds.keys()].sort()).toEqual(["b", "c"]);
  });

  test("the session on screen stays when others are opened behind it, and may go once another one is shown", () => {
    const h = harness(2);
    const kept = () => {
      h.flush();
      return [...h.store.getSnapshot().feeds.keys()].sort();
    };
    h.store.show(["a"]);
    for (const other of ["b", "c", "d"]) {
      h.store.open(other);
      expect(kept()).toEqual(["a", other]);
    }
    h.store.show(["d"]);
    h.store.open("e");
    expect(kept()).toEqual(["d", "e"]);
    h.store.show([]);
    h.store.open("f");
    expect(kept()).toEqual(["e", "f"]);
    expect(h.socket().frames("unsub")).toEqual(
      ["b", "c", "a", "d"].map((id) => ({ t: "unsub", topic: `s:${id}` })),
    );
  });

  test("the session on screen stays however big it is, and its size does not push out the others", () => {
    const h = harness(4, 1000);
    const fill = (id: string, letters: number) => {
      const items = [event(1, { payload: JSON.stringify({ type: "assistant", text: "x".repeat(letters) }) })];
      h.socket().receive({ t: "ev", topic: `s:${id}`, kind: "window", data: { items, olderSeq: null } });
      h.flush();
    };
    const held = () => {
      h.flush();
      return [...h.store.getSnapshot().feeds.values()].map((feed) => [feed.sessionId, feed.items.length]);
    };
    h.store.show(["a"]);
    fill("a", 5000);
    h.store.open("b");
    fill("b", 600);
    h.store.open("c");
    fill("c", 600);
    expect(held()).toEqual([
      ["a", 1],
      ["b", 1],
      ["c", 1],
    ]);
    h.store.open("d");
    expect(held()).toEqual([
      ["a", 1],
      ["c", 1],
      ["d", 0],
    ]);
    h.store.show(["d"]);
    expect(held()).toEqual([
      ["c", 1],
      ["d", 0],
    ]);
  });

  test("loads older history once at a time and drops it if the feed was replaced meanwhile", async () => {
    const h = harness();
    h.store.open("a");
    h.socket().receive({ t: "ev", topic: "s:a", kind: "window", data: { items: [event(10)], olderSeq: 9 } });
    h.socket().receive({ t: "ev", topic: "s:a", kind: "state", data: state("a") });
    const first = h.store.loadOlder("a");
    const second = h.store.loadOlder("a");
    const requests = h.socket().frames("req");
    expect(requests).toEqual([
      { t: "req", id: 1, op: "sessions.window", args: { sessionId: "a", before: 10, limit: 150 } },
    ]);
    h.flush();
    expect(h.store.getSnapshot().feeds.get("a")?.loadingOlder).toBe(true);
    h.socket().receive({
      t: "res",
      id: 1,
      ok: true,
      data: { items: [event(8), event(9), event(10)], olderSeq: 2 },
    });
    await Promise.all([first, second]);
    h.flush();
    let feed = h.store.getSnapshot().feeds.get("a");
    expect(feed?.items.map((item) => item.seq)).toEqual([8, 9, 10]);
    expect(feed?.olderSeq).toBe(2);
    expect(feed?.loadingOlder).toBe(false);
    const late = h.store.loadOlder("a");
    h.socket().receive({ t: "ev", topic: "s:a", kind: "window", data: { items: [event(20)], olderSeq: 19 } });
    h.socket().receive({ t: "res", id: 2, ok: true, data: { items: [event(5)], olderSeq: null } });
    await late;
    h.flush();
    feed = h.store.getSnapshot().feeds.get("a");
    expect(feed?.items.map((item) => item.seq)).toEqual([20]);
    expect(feed?.olderSeq).toBe(19);
    expect(feed?.loadingOlder).toBe(false);
  });

  const seqs = (from: number, to: number): SessionItem[] =>
    Array.from({ length: to - from + 1 }, (_, index) => event(from + index));
  const settle = async (h: Harness): Promise<void> => {
    await Bun.sleep(0);
    h.flush();
  };
  const reply = async (
    h: Harness & { readonly answered: { count: number } },
    items: readonly SessionItem[],
    olderSeq: number | null = null,
  ) => {
    const answered = h.answered;
    const frame = h.socket().frames("req")[answered.count];
    answered.count += 1;
    h.socket().receive({ t: "res", id: frame?.id, ok: true, data: { items, olderSeq } });
    await settle(h);
    return frame?.args;
  };
  const distant = () => {
    const h = Object.assign(harness(), { answered: { count: 0 } });
    h.store.show(["a"]);
    h.socket().receive({
      t: "ev",
      topic: "s:a",
      kind: "window",
      data: { items: seqs(900, 910), olderSeq: 900 },
    });
    h.socket().receive({ t: "ev", topic: "s:a", kind: "state", data: state("a") });
    h.flush();
    const feed = () => h.store.getSnapshot().feeds.get("a");
    const past = (): number[] | null => {
      const items = feed()?.past?.items;
      return items === undefined ? null : [items[0]?.seq ?? 0, items.at(-1)?.seq ?? 0];
    };
    const tail = (): number[] => [feed()?.items[0]?.seq ?? 0, feed()?.items.at(-1)?.seq ?? 0];
    return { h, feed, past, tail };
  };

  test("goes to a distant message without the messages between, and pages both ways from there", async () => {
    const { h, feed, past, tail } = distant();
    const going = h.store.goTo("a", { seq: 300 });
    expect(await reply(h, seqs(241, 300), 241)).toEqual({ sessionId: "a", before: 301, limit: 60 });
    expect(past()).toBeNull();
    expect(await reply(h, seqs(301, 450), 301)).toEqual({ sessionId: "a", after: 300, limit: 150 });
    await going;
    expect([past(), feed()?.past?.olderSeq, feed()?.place, tail()]).toEqual([[241, 450], 241, 1, [900, 910]]);
    expect(feed()?.target).toEqual({ seq: 300 });
    const both = [h.store.loadOlder("a"), h.store.loadOlder("a"), h.store.loadNewer("a")];
    h.flush();
    expect(feed()?.past?.loading).toEqual({ older: true, newer: true });
    expect(await reply(h, seqs(91, 240), 91)).toEqual({ sessionId: "a", before: 241, limit: 150 });
    expect(feed()?.past?.loading).toEqual({ older: false, newer: true });
    expect(await reply(h, seqs(451, 600), 451)).toEqual({ sessionId: "a", after: 450, limit: 150 });
    await Promise.all(both);
    expect([past(), feed()?.past?.loading]).toEqual([[91, 600], { older: false, newer: false }]);
    await h.store.goTo("a", { seq: 100 });
    expect([h.socket().frames("req").length, feed()?.target]).toEqual([4, { seq: 100 }]);
    h.socket().receive({ t: "ev", topic: "s:a", kind: "events", data: { items: [event(911)] } });
    h.flush();
    expect([past(), tail()]).toEqual([
      [91, 600],
      [900, 911],
    ]);
    h.store.leavePast("a");
    h.flush();
    expect([feed()?.past, feed()?.place, tail(), feed()?.olderSeq]).toEqual([null, 2, [900, 911], 900]);
  });

  test("going on from the past reaches the newest messages without a jump", async () => {
    const { h, feed, past, tail } = distant();
    const going = h.store.goTo("a", { seq: 700 });
    await reply(h, seqs(641, 700), 641);
    await reply(h, seqs(701, 850), 701);
    await going;
    const newer = h.store.loadNewer("a");
    expect(await reply(h, seqs(851, 905), 851)).toEqual({ sessionId: "a", after: 850, limit: 150 });
    await newer;
    expect([past(), feed()?.place, tail(), feed()?.olderSeq]).toEqual([null, 1, [641, 910], 641]);
    expect(feed()?.items.map(({ seq }) => seq)).toEqual(seqs(641, 910).map(({ seq }) => seq));
  });

  test("a message near the end only brings the older ones, one in sight asks for nothing", async () => {
    const { h, feed, past, tail } = distant();
    await h.store.goTo("a", { seq: 905 });
    expect(h.socket().frames("req")).toEqual([]);
    const going = h.store.goTo("a", { seq: 880 });
    await reply(h, seqs(821, 880), 821);
    await reply(h, seqs(881, 910), 881);
    await going;
    expect([past(), feed()?.place, tail()]).toEqual([null, 0, [821, 910]]);
  });

  test("the last message asked for wins, and leaving the session leaves the past", async () => {
    const { h, feed, past } = distant();
    const first = h.store.goTo("a", { seq: 300 });
    const second = h.store.goTo("a", { seq: 500 });
    await reply(h, seqs(241, 300), 241);
    await reply(h, seqs(301, 450), 301);
    expect(past()).toBeNull();
    await reply(h, seqs(441, 500), 441);
    await reply(h, seqs(501, 650), 501);
    await Promise.all([first, second]);
    expect(past()).toEqual([441, 650]);
    h.store.show(["b"]);
    h.flush();
    expect(feed()?.past).toBeNull();
  });

  test("a page that fails is asked for again only after a pause", async () => {
    const h = Object.assign(harness(undefined, undefined, { retryMs: 40 }), { answered: { count: 0 } });
    h.store.show(["a"]);
    h.socket().receive({
      t: "ev",
      topic: "s:a",
      kind: "window",
      data: { items: seqs(900, 910), olderSeq: 900 },
    });
    h.socket().receive({ t: "ev", topic: "s:a", kind: "state", data: state("a") });
    const going = h.store.goTo("a", { seq: 300 });
    await reply(h, seqs(241, 300), 241);
    await reply(h, seqs(301, 450), 301);
    await going;
    const loading = () => h.store.getSnapshot().feeds.get("a")?.past?.loading.newer;
    const newer = h.store.loadNewer("a");
    const id = h.socket().frames("req").at(-1)?.id;
    h.socket().receive({ t: "res", id, ok: false, err: { code: "throttled", retry: false } });
    await newer;
    await h.store.loadNewer("a");
    h.flush();
    expect([h.socket().frames("req").length, loading()]).toEqual([3, true]);
    await Bun.sleep(60);
    h.flush();
    expect(loading()).toBe(false);
  });

  test("nothing opens for somebody who went on, and a session that has not arrived says so", async () => {
    const { h, past } = distant();
    const going = h.store.goTo("a", { seq: 300 }, () => false);
    await reply(h, seqs(241, 300), 241);
    await reply(h, seqs(301, 450), 301);
    await going;
    expect(past()).toBeNull();
    h.store.open("b");
    await expect(h.store.goTo("b", { seq: 3 })).rejects.toThrow("not arrived");
  });

  test("a search and a jump that fail say so", async () => {
    const { h, past } = distant();
    const looking = h.store.search("merhaba");
    const [frame] = h.socket().frames("req");
    expect([frame?.op, frame?.args]).toEqual(["search.messages", { text: "merhaba" }]);
    h.socket().receive({ t: "res", id: frame?.id, ok: true, data: { hits: "none" } });
    await expect(looking).rejects.toThrow();
    const going = outcome(h.store.goTo("a", { seq: 300 }));
    const failed = { code: "internal", retry: false };
    for (const { id } of h.socket().frames("req").slice(1)) {
      h.socket().receive({ t: "res", id, ok: false, err: failed });
    }
    expect(await going).toBe("refused");
    expect(past()).toBeNull();
  });

  test("gives every mutation a fresh opId and maps the session ops", async () => {
    const h = harness();
    const done = [
      h.store.send("a", "merhaba"),
      h.store.answer("a", "r1", false, { message: "sonra" }),
      h.store.interrupt("a"),
      h.store.stop("a"),
    ];
    const created = h.store.create({ grantId: "g1", cwd: "/srv" });
    const grants = h.store.grants();
    const requests = h.socket().frames("req");
    expect(requests.map((frame) => [frame.op, frame.args, frame.opId])).toEqual([
      ["sessions.send", { sessionId: "a", text: "merhaba" }, "op-1"],
      ["sessions.answer", { sessionId: "a", requestId: "r1", allow: false, message: "sonra" }, "op-2"],
      ["sessions.interrupt", { sessionId: "a" }, "op-3"],
      ["sessions.stop", { sessionId: "a" }, "op-4"],
      ["sessions.create", { grantId: "g1", cwd: "/srv" }, "op-5"],
      ["sessions.grants", {}, undefined],
    ]);
    for (const frame of requests.slice(0, 4)) {
      h.socket().receive({ t: "res", id: frame.id, ok: true, data: null });
    }
    h.socket().receive({ t: "res", id: 5, ok: true, data: summary("new") });
    h.socket().receive({
      t: "res",
      id: 6,
      ok: true,
      data: [{ id: "g1", spaceId: "sp1", machineName: "dev-box", osUser: "dev" }],
    });
    await Promise.all(done);
    expect((await created).id).toBe("new");
    expect(await grants).toEqual([{ id: "g1", spaceId: "sp1", machineName: "dev-box", osUser: "dev" }]);
    h.flush();
    expect(h.store.getSnapshot().sessions.has("new")).toBe(true);
  });

  test("a message shows at once, is kept until the hub has it, and its journaled item takes it over", async () => {
    const outbox = memoryOutbox();
    const h = harness(undefined, undefined, { outbox, now: () => 5000 });
    h.store.open("a");
    h.socket().receive({
      t: "ev",
      topic: "s:a",
      kind: "window",
      data: { items: [event(1)], olderSeq: null },
    });
    const sent = h.store.send("a", "merhaba");
    h.flush();
    expect(h.store.getSnapshot().outgoing.get("a")).toEqual([
      { opId: "op-1", text: "merhaba", accepted: false },
    ]);
    expect(outbox.entries()).toEqual([{ sessionId: "a", opId: "op-1", text: "merhaba", at: 5000 }]);
    expect(h.store.unsent().map((entry) => entry.opId)).toEqual(["op-1"]);
    const [frame] = h.socket().frames("req");
    expect(frame?.opId).toBe("op-1");
    h.socket().receive({ t: "res", id: frame?.id, ok: true, data: { seq: 2 } });
    await sent;
    h.flush();
    expect(h.store.getSnapshot().outgoing.get("a")).toEqual([
      { opId: "op-1", text: "merhaba", accepted: true },
    ]);
    expect(outbox.entries()).toEqual([]);
    expect(h.store.unsent()).toEqual([]);
    h.socket().receive({
      t: "ev",
      topic: "s:a",
      kind: "events",
      data: { items: [event(2, { kind: "user_input", stream: "hub", opId: "op-1" })] },
    });
    h.flush();
    expect(h.store.getSnapshot().outgoing.has("a")).toBe(false);
  });

  test("a sent message is on screen in the moment it is sent and gone in the moment it is refused, not a frame later", async () => {
    const h = harness();
    const shown = () =>
      h.store
        .getSnapshot()
        .outgoing.get("a")
        ?.map((entry) => entry.text);
    const sent = outcome(h.store.send("a", "hemen"));
    expect(shown()).toEqual(["hemen"]);
    expect(h.flushes()).toBe(1);
    h.flush();
    expect(h.flushes()).toBe(1);
    const [frame] = h.socket().frames("req");
    h.socket().receive({ t: "res", id: frame?.id, ok: false, err: { code: "conflict", retry: false } });
    await sent;
    expect(shown()).toBeUndefined();
  });

  test("a message the hub refuses comes back to the caller and is forgotten", async () => {
    const outbox = memoryOutbox();
    const h = harness(undefined, undefined, { outbox });
    const sent = h.store.send("a", "arşivde");
    const [frame] = h.socket().frames("req");
    h.socket().receive({
      t: "res",
      id: frame?.id,
      ok: false,
      err: { code: "conflict", message: "unarchive the session first", retry: false },
    });
    const error = await sent.catch((reason: unknown) => reason);
    expect(error instanceof HubError ? error.code : null).toBe("conflict");
    h.flush();
    expect(h.store.getSnapshot().outgoing.has("a")).toBe(false);
    expect(outbox.entries()).toEqual([]);
  });

  test("a message still on its way when the page's hub client closes is kept and is not reported as refused", async () => {
    const outbox = memoryOutbox();
    const h = harness(undefined, undefined, { outbox, now: () => 7000 });
    const sent = h.store.send("a", "kapanırken");
    expect(h.socket().frames("req")[0]?.opId).toBe("op-1");
    h.close();
    expect(await outcome(sent)).toBe("kept");
    expect(outbox.entries()).toEqual([{ sessionId: "a", opId: "op-1", text: "kapanırken", at: 7000 }]);
    expect(h.store.unsent().map((entry) => entry.opId)).toEqual(["op-1"]);
    const late = h.store.send("a", "kapandıktan sonra");
    expect(await outcome(late)).toBe("kept");
    expect(outbox.entries().map((entry) => entry.text)).toEqual(["kapanırken", "kapandıktan sonra"]);
  });

  test("a replayed message the hub refuses is handed back, one that is only stuck or accepted is not", async () => {
    const returned: string[] = [];
    const outbox = memoryOutbox([
      { sessionId: "a", opId: "op-x", text: "bir", at: 1000 },
      { sessionId: "a", opId: "op-y", text: "iki", at: 1001 },
      { sessionId: "b", opId: "op-z", text: "üç", at: 1002 },
    ]);
    const h = harness(undefined, undefined, {
      outbox,
      now: () => 2000,
      onReturned: (entry) => returned.push(`${entry.opId}:${entry.text}`),
    });
    const [x, y] = h.socket().frames("req");
    h.socket().receive({
      t: "res",
      id: x?.id,
      ok: false,
      err: { code: "conflict", message: "unarchive the session first", retry: false },
    });
    h.socket().receive({ t: "res", id: y?.id, ok: true, data: { seq: 3 } });
    h.close();
    await Bun.sleep(0);
    expect(returned).toEqual(["op-x:bir"]);
    expect(outbox.entries().map((entry) => entry.opId)).toEqual(["op-z"]);
  });

  test("messages an earlier page could not hand over go out again in order, ones older than a day do not", () => {
    const hour = 3_600_000;
    const outbox = memoryOutbox([
      { sessionId: "a", opId: "op-old", text: "bayat", at: 1000 },
      { sessionId: "a", opId: "op-x", text: "bir", at: 30 * hour },
      { sessionId: "b", opId: "op-y", text: "iki", at: 30 * hour + 1 },
    ]);
    const h = harness(undefined, undefined, { outbox, now: () => 31 * hour });
    h.flush();
    expect(
      h
        .socket()
        .frames("req")
        .filter((frame) => frame.op === "sessions.send")
        .map((frame) => [frame.args, frame.opId]),
    ).toEqual([
      [{ sessionId: "a", text: "bir" }, "op-x"],
      [{ sessionId: "b", text: "iki" }, "op-y"],
    ]);
    expect(outbox.entries().map((entry) => entry.opId)).toEqual(["op-old", "op-x", "op-y"]);
    expect(
      h.store
        .getSnapshot()
        .outgoing.get("a")
        ?.map((entry) => entry.text),
    ).toEqual(["bir"]);
  });

  test("a message older than a day is not sent again: the hub is asked, and only text it never got comes back", async () => {
    const hour = 3_600_000;
    const returned: string[] = [];
    const outbox = memoryOutbox([
      { sessionId: "a", opId: "op-held", text: "ulaşmış", at: 1000 },
      { sessionId: "a", opId: "op-lost", text: "ulaşmamış", at: 2000 },
      { sessionId: "b", opId: "op-gone", text: "silinmiş oturum", at: 3000 },
      { sessionId: "c", opId: "op-wait", text: "bağlantı koptu", at: 4000 },
      { sessionId: "d", opId: "op-old-hub", text: "eski hub", at: 5000 },
    ]);
    const h = harness(undefined, undefined, {
      outbox,
      now: () => 30 * hour,
      onReturned: (entry) => returned.push(entry.opId),
    });
    const asks = h.socket().frames("req");
    expect(asks.map((frame) => [frame.op, frame.args, frame.opId])).toEqual([
      ["sessions.held", { sessionId: "a", opIds: ["op-held", "op-lost"] }, undefined],
      ["sessions.held", { sessionId: "b", opIds: ["op-gone"] }, undefined],
      ["sessions.held", { sessionId: "c", opIds: ["op-wait"] }, undefined],
      ["sessions.held", { sessionId: "d", opIds: ["op-old-hub"] }, undefined],
    ]);
    h.socket().receive({ t: "res", id: asks[0]?.id, ok: true, data: { held: ["op-held"], gone: false } });
    h.socket().receive({ t: "res", id: asks[1]?.id, ok: true, data: { held: [], gone: true } });
    h.socket().receive({
      t: "res",
      id: asks[3]?.id,
      ok: false,
      err: { code: "not_found", message: 'unknown op "sessions.held"', retry: false },
    });
    h.socket().drop();
    await Bun.sleep(0);
    expect(returned).toEqual(["op-lost"]);
    expect(outbox.entries().map((entry) => entry.opId)).toEqual(["op-wait", "op-old-hub"]);
    expect(
      h
        .socket()
        .frames("req")
        .filter((frame) => frame.op === "sessions.send"),
    ).toEqual([]);
  });

  const report: UploadedFile = {
    id: "0d9f8c1e-1111-4222-8333-444455556666",
    name: "rapor.pdf",
    size: 2048,
    mediaType: "application/pdf",
    image: false,
  };

  test("a message carries its files: ids to the hub, the whole list to the screen, the outbox and whoever gets it back", async () => {
    const returned: Outgoing[] = [];
    const expired: Outgoing[] = [];
    const outbox = memoryOutbox([
      { sessionId: "a", opId: "op-x", text: "", files: [report], at: 4000 },
      { sessionId: "b", opId: "op-old", text: "bayat", files: [report], at: 4000 - 30 * 3_600_000 },
    ]);
    const h = harness(undefined, undefined, {
      outbox,
      now: () => 5000,
      onReturned: (entry) => returned.push(entry),
      onExpired: (entry) => expired.push(entry),
    });
    const [again, asked] = h.socket().frames("req");
    expect(again?.args).toEqual({ sessionId: "a", text: "", files: [report.id] });
    h.socket().receive({ t: "res", id: again?.id, ok: false, err: { code: "conflict", retry: false } });
    h.socket().receive({ t: "res", id: asked?.id, ok: true, data: { held: [] } });
    await Bun.sleep(0);
    expect(returned.map((entry) => [entry.opId, entry.text, entry.files]).sort()).toEqual([
      ["op-old", "bayat", undefined],
      ["op-x", "", [report]],
    ]);
    expect(expired.map((entry) => entry.opId)).toEqual(["op-old"]);
    const sent = h.store.send("a", "bak", [report]);
    const plain = h.store.send("a", "dosyasız", []);
    h.flush();
    expect(h.store.getSnapshot().outgoing.get("a")).toEqual([
      { opId: "op-1", text: "bak", files: [report], accepted: false },
      { opId: "op-2", text: "dosyasız", accepted: false },
    ]);
    expect(outbox.entries().map((entry) => entry.files)).toEqual([[report], undefined]);
    const frames = h.socket().frames("req").slice(-2);
    expect(frames.map((frame) => frame.args)).toEqual([
      { sessionId: "a", text: "bak", files: [report.id] },
      { sessionId: "a", text: "dosyasız" },
    ]);
    for (const frame of frames) {
      h.socket().receive({ t: "res", id: frame.id, ok: true, data: { seq: 1 } });
    }
    await Promise.all([sent, plain]);
  });

  test("files of a message older than a day are named to the person, unless the hub got it or the session is gone", async () => {
    const hour = 3_600_000;
    const expired: string[] = [];
    const returned: string[] = [];
    const old = (
      sessionId: string,
      opId: string,
      text: string,
      files?: readonly UploadedFile[],
    ): Outgoing => ({
      sessionId,
      opId,
      text,
      ...(files === undefined ? {} : { files }),
      at: 1000,
    });
    const outbox = memoryOutbox([
      old("a", "op-files", "", [report]),
      old("a", "op-both", "yazı", [report, { ...report, name: "ekran.png" }]),
      old("a", "op-held", "", [report]),
      old("a", "op-text", "yalnız yazı"),
      old("b", "op-gone", "", [report]),
    ]);
    const h = harness(undefined, undefined, {
      outbox,
      now: () => 30 * hour,
      onReturned: (entry) => returned.push(`${entry.opId}:${entry.text}:${entry.files?.length ?? 0}`),
      onExpired: (entry) =>
        expired.push(`${entry.sessionId}:${entry.files?.map((file) => file.name).join(",")}`),
    });
    const [a, b] = h.socket().frames("req");
    h.socket().receive({ t: "res", id: a?.id, ok: true, data: { held: ["op-held"], gone: false } });
    h.socket().receive({ t: "res", id: b?.id, ok: true, data: { held: [], gone: true } });
    await Bun.sleep(0);
    expect(expired).toEqual(["a:rapor.pdf", "a:rapor.pdf,ekran.png"]);
    expect(returned).toEqual(["op-files::0", "op-both:yazı:0", "op-text:yalnız yazı:0"]);
    expect(outbox.entries()).toEqual([]);
  });

  test("a replayed message comes back together with the hub's reason, so the files it names can be marked", async () => {
    const reasons: unknown[] = [];
    const h = harness(undefined, undefined, {
      outbox: memoryOutbox([{ sessionId: "a", opId: "op-x", text: "bak", files: [report], at: 4000 }]),
      now: () => 5000,
      onReturned: (_entry, refusal) =>
        reasons.push(refusal instanceof HubError ? refusal.detail : "no reason"),
    });
    const [frame] = h.socket().frames("req");
    const detail = { problem: "gone", ids: [report.id] };
    h.socket().receive({
      t: "res",
      id: frame?.id,
      ok: false,
      err: { code: "not_found", retry: false, detail },
    });
    await Bun.sleep(0);
    expect(reasons).toEqual([detail]);
  });

  test("the way files travel in a session is set through its own op", async () => {
    const h = harness();
    const done = h.store.setFileMode("a", null);
    const [frame] = h.socket().frames("req");
    expect([frame?.op, frame?.args, frame?.opId]).toEqual([
      "attachments.setMode",
      { sessionId: "a", mode: null },
      "op-1",
    ]);
    h.socket().receive({ t: "res", id: frame?.id, ok: true, data: null });
    await done;
  });

  test("a message longer than the hub takes is refused before it is kept or sent", async () => {
    const outbox = memoryOutbox();
    const h = harness(undefined, undefined, { outbox });
    const error = await h.store.send("a", "x".repeat(SEND_TEXT_LIMIT + 1)).catch((reason: unknown) => reason);
    expect(error instanceof HubError ? error.code : null).toBe("invalid");
    expect(h.socket().frames("req")).toEqual([]);
    expect(outbox.entries()).toEqual([]);
    expect(h.store.unsent()).toEqual([]);
  });

  test("a message the browser cannot keep is refused while the hub is away, but sent while it is there", async () => {
    const full = (): OutboxPort => ({ load: () => [], save: () => false, remove: () => undefined });
    const away = harness(undefined, undefined, { outbox: full() });
    away.socket().drop();
    expect(await outcome(away.store.send("a", "sığmadı"))).toBe("refused");
    expect(away.store.unsent()).toEqual([]);
    expect(away.store.getSnapshot().outgoing.has("a")).toBe(false);

    const there = harness(undefined, undefined, { outbox: full() });
    const sent = there.store.send("a", "sığmadı");
    const [frame] = there.socket().frames("req");
    expect(frame?.opId).toBe("op-1");
    there.socket().receive({ t: "res", id: frame?.id, ok: true, data: { seq: 1 } });
    expect(await outcome(sent)).toBe("kept");
  });

  test("keeps Claude's model list per session, asks again only when the account key changes, and shows what that account offers even when it is empty", async () => {
    const h = harness();
    const models = [{ value: "opus", resolved: "claude-opus-5-5", label: "Opus", efforts: ["low"] }];
    const asked = () =>
      h
        .socket()
        .frames("req")
        .filter((frame) => frame.op === "sessions.models");
    const answer = (data: object) => {
      const frame = asked().at(-1);
      expect(frame?.args).toEqual({ sessionId: "a" });
      h.socket().receive({ t: "res", id: frame?.id, ok: true, data });
    };
    const first = h.store.loadModels("a", "auto|acc1|1|claude-opus-5-5");
    answer({ models });
    await first;
    h.flush();
    expect(h.store.getSnapshot().catalogs.get("a")).toEqual(models);
    await h.store.loadModels("a", "auto|acc1|1|claude-opus-5-5");
    expect(asked()).toHaveLength(1);
    const second = h.store.loadModels("a", "auto|acc2|2|claude-opus-5-5");
    answer({ models: [] });
    await second;
    h.flush();
    expect(asked()).toHaveLength(2);
    expect(h.store.getSnapshot().catalogs.get("a")).toEqual([]);
  });

  test("a message sent again after a reload that the hub already had does not reappear at the bottom", async () => {
    const outbox = memoryOutbox([{ sessionId: "a", opId: "op-old", text: "eski", at: 1000 }]);
    const h = harness(undefined, undefined, { outbox, now: () => 2000 });
    h.store.open("a");
    h.socket().receive({
      t: "ev",
      topic: "s:a",
      kind: "window",
      data: { items: [event(200), event(201)], olderSeq: 199 },
    });
    const [frame] = h.socket().frames("req");
    expect(frame?.opId).toBe("op-old");
    h.socket().receive({ t: "res", id: frame?.id, ok: true, data: { seq: 40 } });
    await Bun.sleep(0);
    h.flush();
    expect(h.store.getSnapshot().outgoing.has("a")).toBe(false);
    expect(outbox.entries()).toEqual([]);
  });

  test("session changes move summaries between the live and archived lists", async () => {
    const h = harness();
    h.socket().receive({ t: "ev", topic: "sidebar", kind: "list", data: [summary("a"), summary("b")] });
    h.store.open("a");
    const steps = [
      h.store.setOptions("a", { model: "sonnet", effort: null }),
      h.store.rename("a", "yeni ad"),
      h.store.archive("a", true),
      h.store.loadArchived(),
    ];
    const requests = h.socket().frames("req");
    expect(requests.map((frame) => [frame.op, frame.args, frame.opId])).toEqual([
      ["sessions.setOptions", { sessionId: "a", model: "sonnet", effort: null }, "op-1"],
      ["sessions.rename", { sessionId: "a", title: "yeni ad" }, "op-2"],
      ["sessions.archive", { sessionId: "a", archived: true }, "op-3"],
      ["sessions.list", { archived: true }, undefined],
    ]);
    const optioned = summary("a", { state: state("a", { model: "sonnet" }) });
    h.socket().receive({ t: "res", id: requests[0]?.id, ok: true, data: optioned });
    h.socket().receive({ t: "res", id: requests[1]?.id, ok: true, data: { ...optioned, title: "yeni ad" } });
    h.socket().receive({
      t: "res",
      id: requests[2]?.id,
      ok: true,
      data: { ...optioned, title: "yeni ad", archived: true },
    });
    h.socket().receive({
      t: "res",
      id: requests[3]?.id,
      ok: true,
      data: [summary("a", { archived: true, title: "yeni ad" }), summary("z", { archived: true })],
    });
    await Promise.all(steps);
    h.flush();
    let snap = h.store.getSnapshot();
    expect([...snap.sessions.keys()]).toEqual(["b"]);
    expect([...snap.archived.keys()]).toEqual(["a", "z"]);
    expect(snap.archived.get("a")?.title).toBe("yeni ad");
    expect(snap.archivedLoaded).toBe(true);

    const back = h.store.archive("a", false);
    const unarchive = h.socket().frames("req").at(-1);
    h.socket().receive({ t: "res", id: unarchive?.id, ok: true, data: summary("a") });
    await back;
    h.flush();
    snap = h.store.getSnapshot();
    expect([...snap.archived.keys()]).toEqual(["z"]);
    expect(snap.sessions.has("a")).toBe(true);

    const removed = h.store.remove("a");
    const remove = h.socket().frames("req").at(-1);
    expect([remove?.op, remove?.args]).toEqual(["sessions.delete", { sessionId: "a" }]);
    h.socket().receive({ t: "res", id: remove?.id, ok: true, data: null });
    await removed;
    h.flush();
    snap = h.store.getSnapshot();
    expect(snap.sessions.has("a")).toBe(false);
    expect(snap.feeds.has("a")).toBe(false);
    expect(h.socket().frames("unsub")).toEqual([{ t: "unsub", topic: "s:a" }]);
  });

  test("looks up a session missing from both lists and ignores a gone one", async () => {
    const h = harness();
    h.socket().receive({ t: "ev", topic: "sidebar", kind: "list", data: [summary("a")] });
    const known = h.store.lookup("a");
    await known;
    expect(h.socket().frames("req")).toEqual([]);
    const found = h.store.lookup("old");
    const first = h.socket().frames("req").at(-1);
    expect([first?.op, first?.args]).toEqual(["sessions.get", { sessionId: "old" }]);
    h.socket().receive({ t: "res", id: first?.id, ok: true, data: summary("old", { archived: true }) });
    await found;
    const gone = h.store.lookup("gone");
    const second = h.socket().frames("req").at(-1);
    h.socket().receive({ t: "res", id: second?.id, ok: false, err: { code: "not_found", retry: false } });
    await gone;
    const broken = h.store.lookup("broken");
    const third = h.socket().frames("req").at(-1);
    h.socket().receive({ t: "res", id: third?.id, ok: false, err: { code: "internal", retry: false } });
    await expect(broken).rejects.toThrow();
    h.flush();
    expect([...h.store.getSnapshot().archived.keys()]).toEqual(["old"]);
  });

  test("keeps the account list and maps the account ops", async () => {
    const h = harness();
    const list = { accounts: [], soleGrants: ["g1"], probeEveryMs: 600_000 };
    const loaded = h.store.loadAccounts();
    const first = h.socket().frames("req").at(-1);
    expect([first?.op, first?.args, first?.opId]).toEqual(["accounts.list", {}, undefined]);
    h.socket().receive({ t: "res", id: first?.id, ok: true, data: list });
    await loaded;
    h.flush();
    expect(h.store.getSnapshot().accounts).toEqual(list);

    const reordered = h.store.reorderAccounts(["b", "a"]);
    const order = h.socket().frames("req").at(-1);
    expect([order?.op, order?.args, order?.opId]).toEqual([
      "accounts.reorder",
      { accountIds: ["b", "a"] },
      "op-1",
    ]);
    h.socket().receive({ t: "res", id: order?.id, ok: true, data: { accounts: [], soleGrants: [] } });
    await reordered;
    h.flush();
    expect(h.store.getSnapshot().accounts?.soleGrants).toEqual([]);

    const chosen = h.store.chooseAccount("s1", "machine");
    const use = h.socket().frames("req").at(-1);
    expect([use?.op, use?.args]).toEqual(["accounts.useInSession", { sessionId: "s1", mode: "machine" }]);
    h.socket().receive({ t: "res", id: use?.id, ok: true, data: null });
    await chosen;

    const login = h.store.loginStart("g1", { grantIds: ["g1"] });
    const start = h.socket().frames("req").at(-1);
    expect([start?.op, start?.args]).toEqual(["accounts.loginStart", { grantId: "g1", grantIds: ["g1"] }]);
    h.socket().receive({
      t: "res",
      id: start?.id,
      ok: true,
      data: { id: "l1", state: "starting", url: null, error: null, accountId: null },
    });
    expect((await login).state).toBe("starting");
  });

  test("a change pushed on the accounts topic reloads the list once, after a short pause", async () => {
    const h = harness();
    const before = h.socket().frames("req").length;
    h.socket().receive({ t: "ev", topic: "accounts", kind: "changed", data: null });
    h.socket().receive({ t: "ev", topic: "accounts", kind: "changed", data: null });
    h.socket().receive({ t: "ev", topic: "accounts", kind: "other", data: null });
    expect(h.socket().frames("req").length).toBe(before);
    await Bun.sleep(300);
    const reloads = h.socket().frames("req").slice(before);
    expect(reloads.map((frame) => frame.op)).toEqual(["accounts.list"]);
    h.socket().receive({
      t: "res",
      id: reloads[0]?.id,
      ok: true,
      data: { accounts: [], soleGrants: [], probeEveryMs: null },
    });
    await Bun.sleep(1);
    h.flush();
    expect(h.store.getSnapshot().accounts).toEqual({ accounts: [], soleGrants: [], probeEveryMs: null });
    h.store.dispose();
    h.socket().receive({ t: "ev", topic: "accounts", kind: "changed", data: null });
    await Bun.sleep(300);
    expect(h.socket().frames("req").length).toBe(before + 1);
  });

  test("a denied feed is dropped from the sidebar and stops listening", () => {
    const h = harness();
    h.socket().receive({ t: "ev", topic: "sidebar", kind: "list", data: [summary("a")] });
    h.store.open("a");
    h.socket().receive({ t: "ev", topic: "s:a", kind: "denied", data: null });
    h.flush();
    expect(h.store.getSnapshot().feeds.get("a")?.denied).toBe(true);
    expect(h.store.getSnapshot().sessions.has("a")).toBe(false);
    expect(h.socket().frames("unsub")).toEqual([{ t: "unsub", topic: "s:a" }]);
    h.socket().receive({
      t: "ev",
      topic: "s:a",
      kind: "window",
      data: { items: [event(1)], olderSeq: null },
    });
    h.flush();
    expect(h.store.getSnapshot().feeds.get("a")?.items).toEqual([]);
  });

  test("what is on the screen counts as read at once, is told once a second and never comes back from a late row", async () => {
    const h = harness();
    const said = (contentSeq: number, readSeq = 0) =>
      summary("a", { state: state("a", { contentSeq, readSeq, headSeq: contentSeq }) });
    const row = () => {
      h.flush();
      const found = h.store.getSnapshot().sessions.get("a")?.state;
      return found === null || found === undefined ? null : [found.contentSeq, found.readSeq, found.marked];
    };
    const upsert = (data: SessionSummary) =>
      h.socket().receive({ t: "ev", topic: "sidebar", kind: "upsert", data });
    const told = () =>
      h
        .socket()
        .frames("req")
        .filter((frame) => frame.op === "sessions.read")
        .map((frame) => frame.args);
    h.socket().receive({ t: "ev", topic: "sidebar", kind: "list", data: [said(5)] });
    h.store.seen("a");
    expect(told()).toEqual([]);
    h.store.open("a");
    h.socket().receive({
      t: "ev",
      topic: "s:a",
      kind: "window",
      data: { items: [event(3), event(4)], olderSeq: null },
    });
    h.store.seen("a");
    expect([row(), told()]).toEqual([[5, 0, false], []]);
    h.socket().receive({ t: "ev", topic: "s:a", kind: "events", data: { items: [event(5)] } });
    h.store.seen("a");
    h.store.seen("a");
    expect([row(), told()]).toEqual([[5, 5, false], [{ sessionId: "a", seq: 5 }]]);
    upsert(said(5));
    expect(row()).toEqual([5, 5, false]);
    h.socket().receive({ t: "ev", topic: "s:a", kind: "events", data: { items: [event(6), event(7)] } });
    upsert(said(7));
    expect(row()).toEqual([7, 5, false]);
    h.store.seen("a");
    expect([row(), told().length]).toEqual([[7, 7, false], 1]);
    const first = h
      .socket()
      .frames("req")
      .find((frame) => frame.op === "sessions.read");
    h.socket().receive({ t: "res", id: first?.id, ok: true, data: null });
    await Bun.sleep(1050);
    expect(told()).toEqual([
      { sessionId: "a", seq: 5 },
      { sessionId: "a", seq: 7 },
    ]);
    h.close();
  });

  test("a session marked as unread right after it was read stays unread, also when more was waiting to be told", async () => {
    const h = harness();
    const said = (contentSeq: number, readSeq: number, marked = false) =>
      summary("a", { state: state("a", { contentSeq, readSeq, marked }) });
    const upsert = (data: SessionSummary) =>
      h.socket().receive({ t: "ev", topic: "sidebar", kind: "upsert", data });
    const marked = () => {
      h.flush();
      return h.store.getSnapshot().sessions.get("a")?.state?.marked;
    };
    const asked = (op: string) =>
      h
        .socket()
        .frames("req")
        .filter((frame) => frame.op === op);
    const agree = (op: string) =>
      h.socket().receive({ t: "res", id: asked(op).at(-1)?.id, ok: true, data: null });
    h.socket().receive({ t: "ev", topic: "sidebar", kind: "list", data: [said(3, 0)] });
    h.store.open("a");
    h.socket().receive({
      t: "ev",
      topic: "s:a",
      kind: "window",
      data: { items: [event(3)], olderSeq: null },
    });
    expect(h.store.seen("a")).toBe(true);
    h.socket().receive({ t: "ev", topic: "s:a", kind: "events", data: { items: [event(5)] } });
    upsert(said(5, 3));
    expect(h.store.seen("a")).toBe(true);
    const marking = h.store.markUnread("a");
    agree("sessions.read");
    agree("sessions.unread");
    await marking;
    upsert(said(5, 3, true));
    expect(marked()).toBe(true);
    await Bun.sleep(1100);
    expect([marked(), asked("sessions.read").length]).toEqual([true, 1]);
    expect(h.store.seen("a")).toBe(true);
    expect(marked()).toBe(false);
    h.close();
  });

  test("reading along while Claude works draws nothing again, and the end is told without a wait", async () => {
    const h = harness();
    const at = (contentSeq: number, status: SessionStateWire["status"]) =>
      summary("a", { state: state("a", { contentSeq, status }) });
    const upsert = (data: SessionSummary) =>
      h.socket().receive({ t: "ev", topic: "sidebar", kind: "upsert", data });
    const told = () =>
      h
        .socket()
        .frames("req")
        .filter((frame) => frame.op === "sessions.read");
    h.socket().receive({ t: "ev", topic: "sidebar", kind: "list", data: [at(3, "busy")] });
    h.store.open("a");
    h.socket().receive({
      t: "ev",
      topic: "s:a",
      kind: "window",
      data: { items: [event(3)], olderSeq: null },
    });
    h.flush();
    const before = h.store.getSnapshot().sessions;
    expect(h.store.seen("a")).toBe(true);
    h.flush();
    expect(h.store.getSnapshot().sessions).toBe(before);
    h.socket().receive({ t: "res", id: told()[0]?.id, ok: true, data: null });
    h.socket().receive({ t: "ev", topic: "s:a", kind: "events", data: { items: [event(5)] } });
    upsert(at(5, "busy"));
    expect(h.store.seen("a")).toBe(true);
    await Bun.sleep(1200);
    expect(told()).toHaveLength(1);
    upsert(at(5, "ready"));
    await Bun.sleep(10);
    expect(told().map((frame) => frame.args)).toEqual([
      { sessionId: "a", seq: 3 },
      { sessionId: "a", seq: 5 },
    ]);
    h.flush();
    const now = h.store.getSnapshot().sessions.get("a")?.state;
    expect([now?.contentSeq, now?.readSeq]).toEqual([5, 5]);
    h.close();
  });

  test("an empty session can be read too", () => {
    const h = harness();
    const data = summary("a", { state: state("a", { marked: true }) });
    h.socket().receive({ t: "ev", topic: "sidebar", kind: "list", data: [data] });
    expect(h.store.seen("a")).toBe(false);
    h.store.open("a");
    h.socket().receive({ t: "ev", topic: "s:a", kind: "window", data: { items: [], olderSeq: null } });
    h.socket().receive({ t: "ev", topic: "s:a", kind: "state", data: state("a", { marked: true }) });
    expect(h.store.seen("a")).toBe(true);
    h.flush();
    expect(h.store.getSnapshot().sessions.get("a")?.state?.marked).toBe(false);
  });

  test("marking as unread and reading all change the rows when the hub agrees", async () => {
    const h = harness();
    const data = ["a", "b"].map((id) =>
      summary(id, { state: state(id, { contentSeq: 5, readSeq: id === "a" ? 5 : 1 }) }),
    );
    h.socket().receive({ t: "ev", topic: "sidebar", kind: "list", data });
    const rows = () => {
      h.flush();
      return [...h.store.getSnapshot().sessions.values()].map(({ state: now }) => [
        now?.readSeq,
        now?.marked,
      ]);
    };
    const answer = (op: string) => {
      const frame = h
        .socket()
        .frames("req")
        .find((candidate) => candidate.op === op);
      h.socket().receive({ t: "res", id: frame?.id, ok: true, data: null });
      return frame?.args;
    };
    const marking = h.store.markUnread("a");
    expect(rows()).toEqual([
      [5, false],
      [1, false],
    ]);
    answer("sessions.unread");
    await marking;
    expect(rows()).toEqual([
      [5, true],
      [1, false],
    ]);
    const reading = h.store.readAll(["a", "b"]);
    expect(answer("sessions.readAll")).toEqual({ sessionIds: ["a", "b"] });
    await reading;
    expect(rows()).toEqual([
      [5, false],
      [5, false],
    ]);
  });

  test("a session that starts to work takes its new place in the list in the same moment", () => {
    const h = harness();
    h.socket().receive({ t: "ev", topic: "sidebar", kind: "list", data: [summary("a")] });
    h.store.open("a");
    h.socket().receive({
      t: "ev",
      topic: "s:a",
      kind: "state",
      data: { ...state("a", { status: "starting", asked: "go on" }), updatedAt: 77 },
    });
    h.flush();
    const row = h.store.getSnapshot().sessions.get("a");
    expect([row?.state?.status, row?.updatedAt]).toEqual(["starting", 77]);
  });

  test("bad payloads are reported and change nothing", () => {
    const h = harness();
    h.store.open("a");
    h.flush();
    const before = h.store.getSnapshot();
    h.socket().receive({ t: "ev", topic: "s:a", kind: "window", data: { items: [{ seq: "x" }] } });
    h.socket().receive({ t: "ev", topic: "s:a", kind: "state", data: { status: "busy" } });
    h.flush();
    expect(h.invalid).toEqual(["s:a:window", "s:a:state"]);
    expect(h.store.getSnapshot()).toBe(before);
  });
});

describe("thinkingOf", () => {
  const thinking = (seq: number, tokens: number, lane: "main" | "sub" = "main") =>
    event(seq, {
      kind: "system",
      subtype: "thinking_tokens",
      visible: false,
      lane,
      payload: JSON.stringify({ type: "system", subtype: "thinking_tokens", estimated_tokens: tokens }),
    });

  test("counts the latest tokens and the time since the streak began", () => {
    const items = [event(1, { kind: "user_input" }), thinking(2, 10), thinking(3, 0, "sub"), thinking(4, 90)];
    expect(thinkingOf(items, "busy", 9_500)).toEqual({ tokens: 90, seconds: 7 });
    expect(thinkingOf(items, "ready", 9_500)).toBeNull();
  });

  test("goes on when a person writes meanwhile, and starts anew after a turn", () => {
    const written = event(3, { kind: "user_input" });
    expect(thinkingOf([thinking(1, 50), thinking(2, 60), written], "busy", 5_000)).toEqual({
      tokens: 60,
      seconds: 4,
    });
    const ended = event(3, { kind: "result" });
    expect(thinkingOf([thinking(1, 50), ended, event(4, { kind: "user_input" })], "busy", 5_000)).toBeNull();
  });

  test("ends at the next turn item and ignores sub-agent thinking", () => {
    expect(thinkingOf([thinking(1, 50), event(2)], "busy", 5_000)).toBeNull();
    expect(thinkingOf([event(1), thinking(2, 0, "sub")], "busy", 5_000)).toBeNull();
    expect(thinkingOf([thinking(1, 30)], "busy", 0)).toEqual({ tokens: 30, seconds: 0 });
  });
});
