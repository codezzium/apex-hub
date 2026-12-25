import { describe, expect, test } from "bun:test";
import { HubError } from "@apex-hub/protocol";
import { createSyncClient, type SyncClient, type TopicHandler } from "./client";
import { FakeNet, FakeTimers, welcome } from "./testing";

interface Recorder extends TopicHandler {
  readonly seen: string[];
  cursor: number | undefined;
}

function recorder(cursor?: number): Recorder {
  const record: Recorder = {
    seen: [],
    cursor,
    after: () => record.cursor,
    event: (kind, data) => record.seen.push(`${kind}:${JSON.stringify(data)}`),
    behind: (head) => {
      record.seen.push(`behind:${head}`);
      record.cursor = undefined;
    },
    head: (head) => {
      record.seen.push(`head:${head}`);
      return false;
    },
  };
  return record;
}

function setup(): { net: FakeNet; timers: FakeTimers; client: SyncClient; reloads: string[] } {
  const net = new FakeNet();
  const timers = new FakeTimers();
  const reloads: string[] = [];
  const client = createSyncClient({
    url: "ws://hub.test/ws",
    build: "test",
    socket: net.factory,
    timers,
    backoff: (attempt) => 100 * (attempt + 1),
    mutationWaitMs: 5000,
    onReload: () => reloads.push("reload"),
  });
  return { net, timers, client, reloads };
}

describe("sync client", () => {
  test("says hello with its topics and cursors, then sends queued requests after the welcome", async () => {
    const { net, client } = setup();
    const feed = recorder(41);
    client.subscribe("sidebar", recorder());
    client.subscribe("s:a", feed);
    const listed = client.request("sessions.list", { archived: false });
    client.start();
    expect(client.status).toBe("connecting");
    net.last.open();
    expect(net.last.sent).toEqual([
      {
        t: "hello",
        proto: [1, 1],
        build: "test",
        subs: [{ topic: "sidebar" }, { topic: "s:a", after: 41 }],
      },
    ]);
    net.last.receive(welcome({ "s:a": 45 }));
    expect(client.status).toBe("live");
    expect(client.me).toEqual({ realm: "user", id: "u1", locale: "tr" });
    expect(feed.seen).toEqual(["head:45"]);
    expect(net.last.frames("req")).toEqual([
      { t: "req", id: 1, op: "sessions.list", args: { archived: false } },
    ]);
    net.last.receive({ t: "res", id: 1, ok: true, data: ["x"] });
    expect(await listed).toEqual(["x"]);
    const failed = client.request("sessions.send", { sessionId: "a", text: "hi" }, { opId: "op-1" });
    expect(net.last.frames("req").at(-1)).toEqual({
      t: "req",
      id: 2,
      op: "sessions.send",
      args: { sessionId: "a", text: "hi" },
      opId: "op-1",
    });
    net.last.receive({ t: "res", id: 2, ok: false, err: { code: "machine_offline", retry: true } });
    const error = await failed.catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(HubError);
    expect(error instanceof HubError ? [error.code, error.retry] : null).toEqual(["machine_offline", true]);
  });

  test("an answer that cannot be read ends its request instead of leaving it open", async () => {
    const { net, client } = setup();
    client.start();
    net.last.open();
    net.last.receive(welcome());
    const refused = client.request("sessions.mcp", {}).then(
      () => "answered",
      (error: unknown) => (error instanceof HubError ? error.code : "?"),
    );
    const fine = client.request("sessions.list", {});
    const [first, second] = net.last.frames("req");
    net.last.receive({
      t: "res",
      id: first?.id,
      ok: false,
      err: { code: "conflict", retry: false, message: "x".repeat(2001) },
    });
    expect(await refused).toBe("internal");
    net.last.receive({ t: "res", id: 9999, ok: false, err: 7 });
    net.last.receive({ t: "res", id: second?.id, ok: true, data: ["a"] });
    expect(await fine).toEqual(["a"]);
  });

  test("routes events, re-subscribes after falling behind and unsubscribes", () => {
    const { net, client } = setup();
    client.start();
    net.last.open();
    net.last.receive(welcome());
    const feed = recorder(7);
    const stop = client.subscribe("s:a", feed);
    expect(net.last.frames("sub")).toEqual([{ t: "sub", topic: "s:a", after: 7 }]);
    net.last.receive({ t: "ev", topic: "s:a", kind: "events", data: { items: [] } });
    net.last.receive({ t: "ev", topic: "s:other", kind: "events", data: {} });
    net.last.receive({ t: "behind", topic: "s:a", head: 90 });
    expect(feed.seen).toEqual(['events:{"items":[]}', "behind:90"]);
    expect(net.last.frames("sub").at(-1)).toEqual({ t: "sub", topic: "s:a" });
    stop();
    expect(net.last.frames("unsub")).toEqual([{ t: "unsub", topic: "s:a" }]);
    net.last.receive({ t: "ev", topic: "s:a", kind: "state", data: {} });
    expect(feed.seen).toHaveLength(2);
  });

  test("a dropped socket fails requests unless they may be resent, and resumes from the cursors", async () => {
    const { net, timers, client } = setup();
    const statuses: string[] = [];
    client.onStatus((status) => statuses.push(status));
    const feed = recorder(3);
    client.subscribe("s:a", feed);
    client.start();
    net.last.open();
    net.last.receive(welcome());
    const plain = client.request("sessions.window", { sessionId: "a" });
    const answer = client.request("sessions.answer", { sessionId: "a" }, { opId: "op-8" });
    const keyed = client.request(
      "sessions.send",
      { sessionId: "a", text: "x" },
      { opId: "op-9", resend: true },
    );
    feed.cursor = 12;
    net.last.drop();
    expect(client.status).toBe("offline");
    for (const lost of [plain, answer]) {
      const error = await lost.catch((reason: unknown) => reason);
      expect(error instanceof HubError ? error.code : null).toBe("delivery_failed");
    }
    expect(timers.waiting).toEqual([5000, 100]);
    const late = recorder();
    client.subscribe("s:late", late);
    timers.fire(100);
    expect(net.sockets).toHaveLength(2);
    net.last.open();
    const hello = net.last.frames("hello")[0];
    expect(hello?.subs).toEqual([{ topic: "s:a", after: 12 }, { topic: "s:late" }]);
    const extra = recorder();
    client.subscribe("s:extra", extra);
    expect(net.last.frames("sub")).toEqual([]);
    net.last.receive(welcome());
    expect(net.last.frames("sub")).toEqual([{ t: "sub", topic: "s:extra" }]);
    expect(net.last.frames("req")).toEqual([
      { t: "req", id: 3, op: "sessions.send", args: { sessionId: "a", text: "x" }, opId: "op-9" },
    ]);
    net.last.receive({ t: "res", id: 3, ok: true, data: { seq: 13 } });
    expect(await keyed).toEqual({ seq: 13 });
    expect(statuses).toEqual(["connecting", "live", "offline", "connecting", "live"]);
  });

  test("backs off on repeated failures, retries at once on request, and stops when closed", async () => {
    const { net, timers, client } = setup();
    client.start();
    net.last.drop();
    expect(timers.waiting).toEqual([100]);
    timers.fire();
    net.last.drop();
    expect(timers.waiting).toEqual([200]);
    client.retryNow();
    expect(timers.waiting).toEqual([]);
    expect(net.sockets).toHaveLength(3);
    net.last.open();
    net.last.receive(welcome());
    net.last.drop();
    expect(timers.waiting).toEqual([100]);
    const queued = client.request("sessions.list", {});
    client.close();
    expect(timers.waiting).toEqual([]);
    const error = await queued.catch((reason: unknown) => reason);
    expect(error instanceof HubError ? error.code : null).toBe("delivery_failed");
    await expect(client.request("sessions.list", {})).rejects.toBeInstanceOf(HubError);
    timers.fire();
    expect(net.sockets).toHaveLength(3);
  });

  test("once the hub is known to be away, a new request is answered after a moment, with the reason", async () => {
    const net = new FakeNet();
    const timers = new FakeTimers();
    let clock = 0;
    const client = createSyncClient({
      url: "ws://hub.test/ws",
      build: "test",
      socket: net.factory,
      timers,
      backoff: () => 100,
      mutationWaitMs: 5000,
      awayWaitMs: 700,
      now: () => clock,
    });
    client.start();
    net.last.open();
    net.last.receive(welcome());
    const cut = client.request("sessions.stop", {}, { opId: "op-1" });
    net.last.drop();
    client.request("sessions.rename", {}, { opId: "op-2" }).catch(() => undefined);
    expect(timers.waiting).toEqual([100, 5000]);
    clock = 3000;
    const late = client.request("sessions.folders", {});
    client.request("accounts.list", {}, { patient: true, resend: true }).catch(() => undefined);
    expect(timers.waiting).toEqual([100, 5000, 700]);
    timers.fire(700);
    const reasonOf = (error: unknown) => (error instanceof HubError ? error.detail?.problem : null);
    expect([await cut.catch(reasonOf), await late.catch(reasonOf)]).toEqual(["link_dropped", "hub_away"]);
  });

  test("a change waits only a short while for the hub, then fails so the screen can say so", async () => {
    const { net, timers, client } = setup();
    client.start();
    const early = client.request("sessions.send", { text: "a" }, { opId: "op-1", resend: true });
    const late = client.request("sessions.stop", {}, { opId: "op-2" });
    const read = client.request("sessions.grants", {}, { patient: true });
    expect(timers.waiting).toEqual([5000, 5000]);
    net.last.open();
    net.last.receive(welcome());
    expect(net.last.frames("req").map((frame) => frame.opId)).toEqual(["op-1", "op-2", undefined]);
    expect(timers.waiting).toEqual([]);
    net.last.drop();
    expect(timers.waiting).toEqual([5000, 100]);
    timers.fire(5000);
    const error = await early.catch((reason: unknown) => reason);
    expect(error instanceof HubError ? [error.code, error.retry] : null).toEqual(["delivery_failed", true]);
    for (const lost of [late, read]) {
      expect(await lost.catch((reason: unknown) => (reason instanceof HubError ? reason.code : null))).toBe(
        "delivery_failed",
      );
    }
    const offline = client.request("sessions.interrupt", {}, { opId: "op-3" });
    timers.fire(5000);
    await expect(offline).rejects.toBeInstanceOf(HubError);
    timers.fire(100);
    net.last.open();
    net.last.receive(welcome());
    expect(net.last.frames("req")).toEqual([]);
  });

  test("a patient message waits for the hub as long as it takes and goes out once it is back", async () => {
    const { net, timers, client } = setup();
    client.start();
    const message = client.request(
      "sessions.send",
      { text: "a" },
      { opId: "op-1", resend: true, patient: true },
    );
    expect(timers.waiting).toEqual([]);
    net.last.drop();
    timers.fire(100);
    net.last.open();
    net.last.receive(welcome());
    const [frame] = net.last.frames("req");
    expect(frame?.opId).toBe("op-1");
    net.last.drop();
    timers.fire(100);
    net.last.open();
    net.last.receive(welcome());
    const [again] = net.last.frames("req");
    expect(again?.opId).toBe("op-1");
    net.last.receive({ t: "res", id: again?.id, ok: true, data: { seq: 4 } });
    expect(await message).toEqual({ seq: 4 });
  });

  test("a topic trimmed after a restart subscribes again from its new cursor", () => {
    const { net, client } = setup();
    const feed = recorder(30);
    feed.head = (head) => {
      feed.cursor = head;
      return true;
    };
    client.subscribe("s:a", feed);
    client.start();
    net.last.open();
    net.last.receive(welcome({ "s:a": 20 }, "b2"));
    expect(net.last.frames("sub")).toEqual([{ t: "sub", topic: "s:a", after: 20 }]);
  });

  test("reloads the page on a reload frame or a protocol mismatch and ignores old sockets", () => {
    const { net, timers, client, reloads } = setup();
    client.start();
    const first = net.last;
    first.open();
    first.receive({ t: "reload" });
    expect(reloads).toEqual(["reload"]);
    first.drop(4000);
    expect(reloads).toEqual(["reload", "reload"]);
    expect(timers.waiting).toEqual([]);
    client.retryNow();
    const second = net.last;
    expect(second).not.toBe(first);
    first.receive(welcome());
    expect(client.status).toBe("connecting");
    first.drop();
    expect(timers.waiting).toEqual([]);
    second.receive({ t: "res", id: 99, ok: true, data: null });
    second.receive({ t: "bogus" });
    expect(client.status).toBe("connecting");
  });

  test("reports tab focus only while live, only on change, and again on each new socket", () => {
    const { net, timers, client } = setup();
    client.setFocus(true);
    client.start();
    net.last.open();
    expect(net.last.frames("focus")).toEqual([]);
    net.last.receive(welcome());
    expect(net.last.frames("focus")).toEqual([{ t: "focus", on: true }]);
    client.setFocus(true);
    client.setFocus(false);
    client.setFocus(false);
    expect(net.last.frames("focus")).toEqual([
      { t: "focus", on: true },
      { t: "focus", on: false },
    ]);
    net.last.drop();
    client.setFocus(true);
    timers.fire();
    net.last.open();
    net.last.receive(welcome());
    expect(net.last.frames("focus")).toEqual([{ t: "focus", on: true }]);
    net.last.drop();
    client.setFocus(false);
    timers.fire();
    net.last.open();
    net.last.receive(welcome());
    expect(net.last.frames("focus")).toEqual([]);
  });
});
