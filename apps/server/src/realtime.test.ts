import { afterEach, describe, expect, test } from "bun:test";
import {
  ACCOUNTS_TOPIC,
  type HubFrame,
  HubFrameSchema,
  type Principal,
  SETTINGS_TOPIC,
  SessionStateSchema,
  type SessionStateWire,
  SPACES_TOPIC,
} from "@apex-hub/protocol";
import { USERS } from "@apex-hub/server-identity";
import { JOURNAL } from "@apex-hub/server-journal";
import { manualClock } from "@apex-hub/server-kernel";
import { REALTIME, type Realtime } from "@apex-hub/server-realtime";
import { RUNS } from "@apex-hub/server-runs";
import type { Hub, HubSocketData } from "./compose";
import {
  boot,
  cleanup,
  data,
  hubs,
  op,
  people,
  type SessionView,
  textsOf,
  until,
  uuid,
  type WindowItem,
  window,
  world,
} from "./test-support";

const servers: { stop(close?: boolean): Promise<void> }[] = [];
const sockets: WebSocket[] = [];

afterEach(async () => {
  for (const socket of sockets.splice(0)) {
    socket.close();
  }
  for (const server of servers.splice(0)) {
    await server.stop(true);
  }
  await cleanup();
});

function serve(hub: Hub): string {
  const server = Bun.serve<HubSocketData>({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (request, bunServer) =>
      new URL(request.url).pathname === "/ws" ? hub.upgrade(request, bunServer) : hub.fetch(request),
    websocket: hub.websocket,
  });
  servers.push(server);
  return `ws://127.0.0.1:${server.port}/ws`;
}

class Client {
  readonly frames: HubFrame[] = [];
  readonly closed: Promise<{ code: number; reason: string }>;
  private readonly socket: WebSocket;
  private readonly opened: Promise<void>;
  private waiters: (() => void)[] = [];

  constructor(url: string, user: string) {
    this.socket = new WebSocket(`${url}?test-user=${encodeURIComponent(user)}`);
    sockets.push(this.socket);
    this.opened = new Promise((resolve, reject) => {
      this.socket.addEventListener("open", () => resolve());
      this.socket.addEventListener("error", () => reject(new Error("socket error")));
    });
    this.closed = new Promise((resolve) => {
      this.socket.addEventListener("close", (event) => resolve({ code: event.code, reason: event.reason }));
    });
    this.socket.addEventListener("message", (event) => {
      this.frames.push(JSON.parse(String(event.data)) as HubFrame);
      for (const waiter of this.waiters.splice(0)) {
        waiter();
      }
    });
  }

  async send(frame: object): Promise<void> {
    await this.opened;
    this.socket.send(JSON.stringify(frame));
  }

  sendRaw(text: string): void {
    this.socket.send(text);
  }

  async waitFor<T extends HubFrame>(match: (frame: HubFrame) => frame is T, ms = 3000): Promise<T> {
    const started = Date.now();
    for (;;) {
      const found = this.frames.find(match);
      if (found !== undefined) {
        return found;
      }
      if (Date.now() - started > ms) {
        throw new Error(
          `no matching frame; got ${JSON.stringify(this.frames.map((f) => [f.t, "kind" in f ? f.kind : ""]))}`,
        );
      }
      await new Promise<void>((resolve) => {
        this.waiters.push(resolve);
        setTimeout(resolve, 50);
      });
    }
  }

  events(topic: string): WindowItem[] {
    const items: WindowItem[] = [];
    for (const frame of this.frames) {
      if (frame.t === "ev" && frame.topic === topic && (frame.kind === "events" || frame.kind === "window")) {
        const payload = frame.data as { items: WindowItem[] };
        items.push(...payload.items);
      }
    }
    return items;
  }
}

const isWelcome = (f: HubFrame): f is Extract<HubFrame, { t: "welcome" }> => f.t === "welcome";
const isRes =
  (id: number) =>
  (f: HubFrame): f is Extract<HubFrame, { t: "res" }> =>
    f.t === "res" && f.id === id;
const isEv =
  (topic: string, kind: string) =>
  (f: HubFrame): f is Extract<HubFrame, { t: "ev" }> =>
    f.t === "ev" && f.topic === topic && f.kind === kind;

async function untilFrames(check: () => boolean, what: string, ms = 3000): Promise<void> {
  const started = Date.now();
  while (!check()) {
    if (Date.now() - started > ms) {
      throw new Error(`timed out waiting for ${what}`);
    }
    await Bun.sleep(10);
  }
}

describe("realtime over WebSocket", () => {
  test("hello gets a welcome with the boot id, and ops work over the socket", async () => {
    const w = await world();
    const hub = await boot(w);
    const { ayse, ayseGrant } = await people(hub);
    const client = new Client(serve(hub), ayse.id);
    await client.send({ t: "hello", proto: [1, 1], build: "test", subs: [] });
    const welcome = await client.waitFor(isWelcome);
    expect(welcome).toEqual({
      t: "welcome",
      proto: 1,
      bootId: hub.bootId,
      me: { realm: "user", id: ayse.id, locale: "en" },
      heads: {},
    });
    await client.send({
      t: "req",
      id: 1,
      op: "sessions.create",
      args: { grantId: ayseGrant.id, cwd: "~" },
      opId: uuid(),
    });
    const created = await client.waitFor(isRes(1));
    expect(created.ok).toBe(true);
    await client.send({ t: "req", id: 2, op: "sessions.nope", args: {} });
    const missing = await client.waitFor(isRes(2));
    expect(missing).toMatchObject({ ok: false, err: { code: "not_found" } });
  });

  test("a subscriber gets the backlog and then every new event exactly once and in order", async () => {
    const w = await world();
    const hub = await boot(w);
    const { ayse, ayseGrant } = await people(hub);
    const session = await data<SessionView>(
      hub,
      ayse.id,
      "sessions.create",
      { grantId: ayseGrant.id, cwd: "~" },
      uuid(),
    );
    await data(hub, ayse.id, "sessions.send", { sessionId: session.id, text: "say önce" }, uuid());
    const topic = `s:${session.id}`;
    const client = new Client(serve(hub), ayse.id);
    await client.send({ t: "hello", proto: [1, 1], build: "test", subs: [{ topic, after: 0 }] });
    await client.waitFor(isWelcome);
    await client.waitFor(isEv(topic, "state"));
    await data(hub, ayse.id, "sessions.send", { sessionId: session.id, text: "say sonra" }, uuid());
    await untilFrames(() => textsOf(client.events(topic)).includes("sonra"), "live reply");
    await Bun.sleep(100);
    const seqs = client.events(topic).map((item) => item.seq);
    expect(seqs).toEqual(Array.from({ length: seqs.length }, (_, i) => i + 1));
    expect(textsOf(client.events(topic))).toEqual(["önce", "sonra"]);
    const lastState = client.frames
      .filter((f) => f.t === "ev" && f.topic === topic && f.kind === "state")
      .at(-1);
    expect(lastState?.t === "ev" ? (lastState.data as { headSeq: number }).headSeq : -1).toBe(
      seqs.at(-1) ?? -2,
    );
  });

  test("streamed text arrives as partial frames before the reply and never enters the journal", async () => {
    const w = await world();
    const hub = await boot(w);
    const { ayse, ayseGrant } = await people(hub);
    const session = await data<SessionView>(
      hub,
      ayse.id,
      "sessions.create",
      { grantId: ayseGrant.id, cwd: "~" },
      uuid(),
    );
    const topic = `s:${session.id}`;
    const client = new Client(serve(hub), ayse.id);
    await client.send({ t: "hello", proto: [1, 1], build: "test", subs: [{ topic }] });
    await client.waitFor(isEv(topic, "state"));
    const reply = "bu cevap parça parça gelmeli ve sonunda tamamı tek satır olarak yazılmalı";
    await data(hub, ayse.id, "sessions.send", { sessionId: session.id, text: `say ${reply}` }, uuid());
    await untilFrames(() => textsOf(client.events(topic)).includes(reply), "the reply");
    const partials = client.frames.flatMap((frame, at) =>
      frame.t === "ev" && frame.topic === topic && frame.kind === "partial"
        ? (frame.data as { items: { message: string; index: number; text: string }[] }).items.map((item) => ({
            ...item,
            at,
          }))
        : [],
    );
    expect(partials.map((item) => item.text).join("")).toBe(reply);
    expect(new Set(partials.map((item) => `${item.message}:${item.index}`)).size).toBe(1);
    const replyAt = client.frames.findIndex(
      (frame) =>
        frame.t === "ev" &&
        frame.topic === topic &&
        frame.kind === "events" &&
        textsOf((frame.data as { items: WindowItem[] }).items).includes(reply),
    );
    expect(Math.max(...partials.map((item) => item.at))).toBeLessThan(replyAt);
    const { items } = await window(hub, ayse.id, session.id);
    expect(items.some((item) => item.kind === "stream_event")).toBe(false);
  });

  test("a state frame is sent only when something besides the head changes", async () => {
    const w = await world();
    const hub = await boot(w);
    const { ayse, ayseGrant } = await people(hub);
    const session = await data<SessionView>(
      hub,
      ayse.id,
      "sessions.create",
      { grantId: ayseGrant.id, cwd: "~" },
      uuid(),
    );
    const topic = `s:${session.id}`;
    const client = new Client(serve(hub), ayse.id);
    await client.send({ t: "hello", proto: [1, 1], build: "test", subs: [{ topic }] });
    await client.waitFor(isEv(topic, "state"));
    await data(hub, ayse.id, "sessions.send", { sessionId: session.id, text: "stream 30 10" }, uuid());
    await untilFrames(
      () => client.events(topic).filter((item) => item.kind === "result").length === 1,
      "the streamed turn",
    );
    await Bun.sleep(100);
    const states = client.frames
      .filter((f) => f.t === "ev" && f.topic === topic && f.kind === "state")
      .map((f) => (f.t === "ev" ? (f.data as { status: string }).status : ""));
    expect(client.events(topic).length).toBeGreaterThan(30);
    expect(states.length).toBeLessThanOrEqual(7);
    expect(states.at(-1)).toBe("ready");
    expect(states).toContain("busy");
  });

  test("a session's own choice for files reaches every open browser", async () => {
    const hub = await boot(await world());
    const { ayse, ayseGrant } = await people(hub);
    const url = serve(hub);
    const session = await data<SessionView>(
      hub,
      ayse.id,
      "sessions.create",
      { grantId: ayseGrant.id, cwd: "~" },
      uuid(),
    );
    const topic = `s:${session.id}`;
    const laptop = new Client(url, ayse.id);
    const phone = new Client(url, ayse.id);
    for (const client of [laptop, phone]) {
      await client.send({ t: "hello", proto: [1, 1], build: "test", subs: [{ topic }] });
    }
    const modes = (client: Client): unknown[] =>
      client.frames.flatMap((frame) =>
        frame.t === "ev" && frame.topic === topic && frame.kind === "state"
          ? [SessionStateSchema.parse(frame.data).fileMode]
          : [],
      );
    await untilFrames(() => modes(phone).length > 0 && modes(laptop).length > 0, "the first state");
    expect(modes(phone).at(-1)).toBeNull();
    for (const mode of ["message", "folder", null]) {
      await data(hub, ayse.id, "attachments.setMode", { sessionId: session.id, mode }, uuid());
      await untilFrames(
        () => modes(phone).at(-1) === mode && modes(laptop).at(-1) === mode,
        `the choice ${mode}`,
      );
    }
  });

  test("an open chat hears about Ultracode and the model Claude applies without reloading", async () => {
    const w = await world();
    const hub = await boot(w);
    const { ayse, ayseGrant } = await people(hub);
    const session = await data<SessionView>(
      hub,
      ayse.id,
      "sessions.create",
      { grantId: ayseGrant.id, cwd: "~" },
      uuid(),
    );
    const topic = `s:${session.id}`;
    const client = new Client(serve(hub), ayse.id);
    await client.send({ t: "hello", proto: [1, 1], build: "test", subs: [{ topic }] });
    await client.waitFor(isEv(topic, "state"));
    const latest = () => {
      const frame = client.frames
        .filter((f) => f.t === "ev" && f.topic === topic && f.kind === "state")
        .at(-1);
      return frame?.t === "ev" ? (frame.data as SessionView["state"]) : null;
    };
    await data(hub, ayse.id, "sessions.send", { sessionId: session.id, text: "say bir" }, uuid());
    await untilFrames(() => textsOf(client.events(topic)).includes("bir"), "the reply");
    await untilFrames(
      () => latest()?.ultracodeAvailable === true && latest()?.appliedModel === "claude-sonnet-5-5",
      "what claude applies",
    );
    await untilFrames(() => latest()?.status === "ready", "the turn end");
    await data(hub, ayse.id, "sessions.setOptions", { sessionId: session.id, ultracode: true }, uuid());
    await untilFrames(() => latest()?.ultracode === true, "ultracode on");
    await data(hub, ayse.id, "sessions.setOptions", { sessionId: session.id, model: "opus" }, uuid());
    await untilFrames(() => latest()?.appliedModel === "claude-opus-5-5", "the new model");
    await data(hub, ayse.id, "sessions.setOptions", { sessionId: session.id, ultracode: false }, uuid());
    await untilFrames(() => latest()?.ultracode === false, "ultracode off");
  });

  test("status changes outside the journal reach the open chat and the sidebar, and sent messages keep their opId", async () => {
    const w = await world();
    const hub = await boot(w);
    const { ayse, ayseGrant } = await people(hub);
    const session = await data<SessionView>(
      hub,
      ayse.id,
      "sessions.create",
      { grantId: ayseGrant.id, cwd: "~" },
      uuid(),
    );
    const topic = `s:${session.id}`;
    const client = new Client(serve(hub), ayse.id);
    await client.send({ t: "hello", proto: [1, 1], build: "test", subs: [{ topic }, { topic: "sidebar" }] });
    await client.waitFor(isEv(topic, "state"));
    const opId = uuid();
    await data(hub, ayse.id, "sessions.send", { sessionId: session.id, text: "say bir" }, opId);
    await untilFrames(() => textsOf(client.events(topic)).includes("bir"), "the reply");
    expect(client.events(topic).find((item) => item.kind === "user_input")?.opId).toBe(opId);
    const stateOf = () => {
      const frame = client.frames
        .filter((f) => f.t === "ev" && f.topic === topic && f.kind === "state")
        .at(-1);
      return frame?.t === "ev" ? (frame.data as { status: string }).status : null;
    };
    const sidebarOf = () => {
      const frame = client.frames
        .filter(
          (f) =>
            f.t === "ev" &&
            f.topic === "sidebar" &&
            f.kind === "upsert" &&
            (f.data as { id: string }).id === session.id,
        )
        .at(-1);
      return frame?.t === "ev" ? (frame.data as { state: { status: string } | null }).state?.status : null;
    };
    await untilFrames(() => stateOf() === "ready", "ready");
    await hub.service(RUNS).retire(session.id, 1000);
    await untilFrames(() => stateOf() === "stopped", "the open chat sees stopped");
    await untilFrames(() => sidebarOf() === "stopped", "the sidebar sees stopped");
  });

  test("subscribing without an offset gets the tail window", async () => {
    const w = await world();
    const hub = await boot(w, { realtime: { settings: { tailLimit: 2 } } });
    const { ayse, ayseGrant } = await people(hub);
    const session = await data<SessionView>(
      hub,
      ayse.id,
      "sessions.create",
      { grantId: ayseGrant.id, cwd: "~" },
      uuid(),
    );
    for (const word of ["a", "b"]) {
      await data(hub, ayse.id, "sessions.send", { sessionId: session.id, text: `say ${word}` }, uuid());
      await until(
        async () => textsOf((await window(hub, ayse.id, session.id)).items).includes(word),
        `reply ${word}`,
      );
    }
    const topic = `s:${session.id}`;
    const client = new Client(serve(hub), ayse.id);
    await client.send({ t: "hello", proto: [1, 1], build: "test", subs: [{ topic }] });
    const tail = await client.waitFor(isEv(topic, "window"));
    const payload = tail.data as { items: WindowItem[]; olderSeq: number | null };
    expect(payload.items.filter((i) => i.visible)).toHaveLength(2);
    expect(payload.olderSeq).not.toBeNull();
  });

  test("someone else's session is denied and the sidebar follows the owner's sessions", async () => {
    const w = await world();
    const hub = await boot(w, { realtime: { settings: { sidebarIntervalMs: 50 } } });
    const { ayse, mert, ayseGrant } = await people(hub);
    const url = serve(hub);
    const owner = new Client(url, ayse.id);
    await owner.send({ t: "hello", proto: [1, 1], build: "test", subs: [{ topic: "sidebar" }] });
    await owner.waitFor(isEv("sidebar", "list"));
    const session = await data<SessionView>(
      hub,
      ayse.id,
      "sessions.create",
      { grantId: ayseGrant.id, cwd: "~" },
      uuid(),
    );
    await owner.waitFor(
      (f): f is Extract<HubFrame, { t: "ev" }> =>
        f.t === "ev" && f.kind === "upsert" && (f.data as SessionView).id === session.id,
    );
    const stranger = new Client(url, mert.id);
    await stranger.send({
      t: "hello",
      proto: [1, 1],
      build: "test",
      subs: [{ topic: `s:${session.id}`, after: 0 }],
    });
    const welcome = await stranger.waitFor(isWelcome);
    expect(welcome.heads).toEqual({});
    await stranger.waitFor(isEv(`s:${session.id}`, "denied"));
    expect(stranger.events(`s:${session.id}`)).toEqual([]);
    await data(hub, ayse.id, "sessions.delete", { sessionId: session.id }, uuid());
    await owner.waitFor(isEv("sidebar", "remove"));
  });

  test("sockets without a user, from another origin, or speaking out of turn are refused", async () => {
    const w = await world();
    const hub = await boot(w);
    const { ayse } = await people(hub);
    const url = serve(hub);
    const httpUrl = url.replace("ws://", "http://");
    const anonymous = await fetch(httpUrl, { headers: { upgrade: "websocket", connection: "upgrade" } });
    expect(anonymous.status).toBe(401);
    const crossSite = await fetch(httpUrl, {
      headers: {
        upgrade: "websocket",
        connection: "upgrade",
        origin: "https://evil.test",
        "x-test-user": ayse.id,
      },
    });
    expect(crossSite.status).toBe(403);
    const early = new Client(url, ayse.id);
    await early.send({ t: "sub", topic: "sidebar" });
    expect((await early.closed).code).toBe(1008);
    const garbage = new Client(url, ayse.id);
    await garbage.send({ t: "hello", proto: [1, 1], build: "test", subs: [] });
    await garbage.waitFor(isWelcome);
    garbage.sendRaw("{not json");
    expect((await garbage.closed).code).toBe(1008);
    const future = new Client(url, ayse.id);
    await future.send({ t: "hello", proto: [7, 9], build: "test", subs: [] });
    await future.waitFor((f): f is Extract<HubFrame, { t: "reload" }> => f.t === "reload");
    expect((await future.closed).code).toBe(4000);
  });

  test("a slow socket is told it is behind instead of being flooded, and can catch up", async () => {
    const w = await world();
    const hub = await boot(w);
    const { ayse, ayseGrant } = await people(hub);
    const session = await data<SessionView>(
      hub,
      ayse.id,
      "sessions.create",
      { grantId: ayseGrant.id, cwd: "~" },
      uuid(),
    );
    const topic = `s:${session.id}`;
    const sent: HubFrame[] = [];
    let buffered = 0;
    const socket = {
      data: { principal: { realm: "user" as const, id: ayse.id }, socketId: 9999 },
      send: (text: string) => {
        sent.push(JSON.parse(text) as HubFrame);
        return text.length;
      },
      getBufferedAmount: () => buffered,
      close: () => undefined,
    };
    const realtime = hub.service(REALTIME);
    realtime.open(socket);
    await realtime.message(
      socket,
      JSON.stringify({ t: "hello", proto: [1, 1], build: "test", subs: [{ topic, after: 0 }] }),
    );
    buffered = 10 * 1024 * 1024;
    await data(hub, ayse.id, "sessions.send", { sessionId: session.id, text: "say yavaş" }, uuid());
    await untilFrames(() => sent.some((f) => f.t === "behind"), "behind frame");
    const behindIndex = sent.findIndex((f) => f.t === "behind");
    await Bun.sleep(100);
    expect(sent.slice(behindIndex + 1).filter((f) => f.t === "ev" && f.kind === "events")).toEqual([]);
    buffered = 0;
    await realtime.message(socket, JSON.stringify({ t: "sub", topic, after: 0 }));
    const items = sent
      .slice(behindIndex + 1)
      .flatMap((f) => (f.t === "ev" && f.kind === "events" ? (f.data as { items: WindowItem[] }).items : []));
    expect(textsOf(items)).toEqual(["yavaş"]);
    realtime.close(socket);
  });
});

describe("history replay limits", () => {
  const long = async () => {
    const w = await world();
    const hub = await boot(w);
    const { ayse, ayseGrant } = await people(hub);
    const session = await data<SessionView>(
      hub,
      ayse.id,
      "sessions.create",
      { grantId: ayseGrant.id, cwd: "~" },
      uuid(),
    );
    const journal = hub.service(JOURNAL);
    const hidden = (count: number, payload = "{}") =>
      journal.append(
        session.id,
        Array.from({ length: count }, () => ({
          runId: null,
          stream: "hub" as const,
          offFrom: null,
          offTo: null,
          kind: "system",
          subtype: "status",
          lane: "main" as const,
          visible: false,
          opId: null,
          payload,
        })),
      );
    const topic = `s:${session.id}`;
    const realtime = hub.service(REALTIME);
    const rows = { sent: 0 };
    const frames: HubFrame[] = [];
    const closed: number[] = [];
    let socketId = 5000;
    const open = () => {
      socketId += 1;
      const socket = {
        data: { principal: { realm: "user" as const, id: ayse.id }, socketId },
        send: (text: string) => {
          const frame = JSON.parse(text) as HubFrame;
          frames.push(frame);
          if (frame.t === "ev" && (frame.kind === "events" || frame.kind === "window")) {
            rows.sent += (frame.data as { items: unknown[] }).items.length;
          }
          return text.length;
        },
        getBufferedAmount: () => 0,
        close: (code?: number) => {
          closed.push(code ?? 0);
        },
      };
      realtime.open(socket);
      return (frame: object) => realtime.message(socket, JSON.stringify(frame));
    };
    const hello = (subs: object[]) => ({ t: "hello", proto: [1, 1], build: "test", subs });
    const older = () => op(hub, ayse.id, "sessions.window", { sessionId: session.id, limit: 1 });
    return { journal, session, hidden, topic, open, hello, rows, frames, closed, older };
  };

  test("a gap within reach is replayed, and a longer one falls back to the latest window", async () => {
    const s = await long();
    s.hidden(1500);
    const say = s.open();
    await say(s.hello([{ topic: s.topic, after: 0 }]));
    expect(s.rows.sent).toBe(s.journal.head(s.session.id));
    s.hidden(1500);
    await Bun.sleep(5);
    s.frames.length = 0;
    s.rows.sent = 0;
    await say({ t: "sub", topic: s.topic, after: 0 });
    expect(s.frames).toEqual([{ t: "behind", topic: s.topic, head: s.journal.head(s.session.id) }]);
    await say({ t: "sub", topic: s.topic });
    expect(s.rows.sent).toBe(2000);
    expect(s.closed).toEqual([]);
  });

  test("repeated topics in one frame are answered once, and endless repeats end the connection", async () => {
    const s = await long();
    s.hidden(1900);
    const say = s.open();
    await say(s.hello(Array.from({ length: 256 }, () => ({ topic: s.topic, after: 0 }))));
    expect(s.rows.sent).toBeLessThan(2000);
    for (let index = 0; index < 256; index += 1) {
      await say({ t: "sub", topic: s.topic, after: 0 });
    }
    expect(s.closed).toEqual([1013]);
    expect(s.rows.sent).toBeLessThan(60_000);
    const sent = s.rows.sent;
    const again = s.open();
    await again(s.hello([{ topic: s.topic }]));
    expect(s.rows.sent - sent).toBeLessThanOrEqual(2000);
  });

  test("one large commit reaches an open chat whole, and a huge one asks it to reload", async () => {
    const s = await long();
    const say = s.open();
    await say(s.hello([{ topic: s.topic }]));
    s.rows.sent = 0;
    s.hidden(1800);
    await Bun.sleep(5);
    expect(s.rows.sent).toBe(1800);
    s.frames.length = 0;
    s.hidden(2500);
    await Bun.sleep(5);
    expect(s.frames).toEqual([{ t: "behind", topic: s.topic, head: s.journal.head(s.session.id) }]);
  });

  test("a window and a replay stop at 8 MB, but always carry at least one row", async () => {
    const s = await long();
    s.hidden(5, "x".repeat(3 * 1024 * 1024));
    const head = s.journal.head(s.session.id);
    const tail = await s.journal.window(s.session.id, { limit: 500 });
    expect(tail.items.map((item) => item.seq)).toEqual([head - 1, head]);
    expect(tail.olderSeq).toBe(head - 1);
    expect((await s.journal.after(s.session.id, head - 5, 500)).map((item) => item.seq)).toEqual([
      head - 4,
      head - 3,
    ]);
    s.hidden(1, "x".repeat(9 * 1024 * 1024));
    expect((await s.journal.window(s.session.id, { limit: 500 })).items).toHaveLength(1);
  });

  test("asking for older history again and again is throttled like a replay", async () => {
    const s = await long();
    s.hidden(2000);
    const answers: (string | undefined)[] = [];
    for (let index = 0; index < 40; index += 1) {
      answers.push((await s.older()).body.err?.code);
    }
    expect(answers[0]).toBeUndefined();
    expect(answers).toContain("throttled");
  });
});

describe("Claude's activity over the socket", () => {
  async function open(clock?: ReturnType<typeof manualClock>) {
    const w = await world();
    if (clock !== undefined) {
      w.machine.now = () => clock.now();
    }
    const hub = await boot(w, {}, clock);
    const { ayse, ayseGrant } = await people(hub);
    const session = await data<SessionView>(
      hub,
      ayse.id,
      "sessions.create",
      { grantId: ayseGrant.id, cwd: "~" },
      uuid(),
    );
    const topic = `s:${session.id}`;
    const client = new Client(serve(hub), ayse.id);
    await client.send({ t: "hello", proto: [1, 1], build: "test", subs: [{ topic }, { topic: "sidebar" }] });
    await client.waitFor(isEv(topic, "state"));
    const states = (): SessionStateWire[] =>
      client.frames.flatMap((f) =>
        f.t === "ev" && f.topic === topic && f.kind === "state" ? [f.data as SessionStateWire] : [],
      );
    const statuses = (): string[] =>
      states()
        .map((state) => state.status)
        .filter((status, index, list) => index === 0 || list[index - 1] !== status);
    const latest = (): SessionStateWire | undefined => states().at(-1);
    const results = (): number => client.events(topic).filter((item) => item.kind === "result").length;
    const readyTooEarly = (wanted: number): number[] => {
      let seen = 0;
      const early: number[] = [];
      let started = false;
      for (const f of client.frames) {
        if (f.t !== "ev" || f.topic !== topic) {
          continue;
        }
        if (f.kind === "events" || f.kind === "window") {
          seen += (f.data as { items: WindowItem[] }).items.filter((item) => item.kind === "result").length;
        } else if (f.kind === "state") {
          const status = (f.data as SessionStateWire).status;
          started ||= status === "background";
          if (started && status === "ready" && seen < wanted) {
            early.push(seen);
          }
        }
      }
      return early;
    };
    const send = (text: string) =>
      data(hub, ayse.id, "sessions.send", { sessionId: session.id, text }, uuid());
    return { w, hub, ayse, session, topic, client, states, statuses, latest, results, readyTooEarly, send };
  }

  const settledAfter = (list: readonly string[], from: string): string[] => {
    const start = list.indexOf(from);
    return start === -1 ? [] : list.slice(start);
  };

  test("a background agent keeps the session working in the background and it is ready only after the report turn", async () => {
    const { client, session, topic, statuses, latest, results, readyTooEarly, send } = await open();
    const sidebarSays = (status: string) =>
      client.frames.some(
        (f) =>
          f.t === "ev" &&
          f.topic === "sidebar" &&
          f.kind === "upsert" &&
          (f.data as { id: string; state: { status: string } | null }).id === session.id &&
          (f.data as { state: { status: string } | null }).state?.status === status,
      );
    await send("bg 240");
    await untilFrames(() => latest()?.status === "background", "the background phase");
    expect(latest()?.tasks).toMatchObject([
      {
        type: "local_agent",
        description: "Wait in the background",
        toolUseId: expect.stringMatching(/^toolu_/),
      },
    ]);
    expect(results()).toBe(1);
    await untilFrames(() => sidebarSays("background"), "the sidebar in the background");
    await untilFrames(() => results() === 2 && latest()?.status === "ready", "the report turn", 5000);
    expect(readyTooEarly(2)).toEqual([]);
    const after = settledAfter(statuses(), "background");
    expect(after.slice(0, after.lastIndexOf("background") + 1)).not.toContain("ready");
    expect(after.filter((status) => status === "ready")).toEqual(["ready"]);
    expect(after.at(-1)).toBe("ready");
    expect(latest()?.tasks).toEqual([]);
    expect(client.events(topic).some((item) => item.subtype === "task_notification")).toBe(true);
  });

  test("a monitor wakes Claude for each line and the session only ends when the monitor does", async () => {
    const { statuses, latest, results, readyTooEarly, send } = await open();
    await send("monitor 2");
    await untilFrames(() => results() === 4 && latest()?.status === "ready", "the monitor's turns", 5000);
    expect(readyTooEarly(4)).toEqual([]);
    const list = statuses();
    const first = list.indexOf("background");
    expect(first).toBeGreaterThan(-1);
    expect(list.slice(first).filter((status) => status === "ready")).toEqual(["ready"]);
  });

  test("stopping a background command from the hub ends it without a report turn", async () => {
    const clock = manualClock(Date.now());
    const { hub, ayse, session, latest, results, send } = await open(clock);
    await send("bgrun 100000");
    await untilFrames(() => latest()?.status === "background", "the background phase");
    const taskId = latest()?.tasks[0]?.taskId ?? "";
    const missing = await op(
      hub,
      ayse.id,
      "sessions.stopTask",
      { sessionId: session.id, taskId: "nope" },
      uuid(),
    );
    expect(missing.body.err?.code).toBe("not_found");
    await data(hub, ayse.id, "sessions.stopTask", { sessionId: session.id, taskId }, uuid());
    await untilFrames(() => latest()?.tasks.length === 0, "the task gone");
    expect(latest()?.status).toBe("background");
    clock.advance(3000);
    hub.service(RUNS).expireDue();
    await untilFrames(() => latest()?.status === "ready", "ready after the short wait");
    await Bun.sleep(50);
    expect(results()).toBe(1);
  });

  test("a report turn that never comes releases the session after the deadline", async () => {
    const clock = manualClock(Date.now());
    const { w, hub, session, latest, send } = await open(clock);
    await send("bgrun 100000");
    await untilFrames(() => latest()?.status === "background", "the background phase");
    const run = [...w.machine.runs.values()].at(-1);
    const taskId = latest()?.tasks[0]?.taskId ?? "";
    run?.emit({ type: "system", subtype: "task_notification", task_id: taskId, status: "completed" });
    await untilFrames(() => latest()?.status === "busy", "the expected report");
    clock.advance(29_000);
    hub.service(RUNS).expireDue();
    await Bun.sleep(30);
    expect(latest()?.status).toBe("busy");
    clock.advance(1000);
    hub.service(RUNS).expireDue();
    await untilFrames(() => latest()?.status === "ready", "released");
    expect(hub.service(RUNS).isLive(session.id)).toBe(true);
  });

  test("a background agent's question outlives a later turn and the agent finishes after the answer", async () => {
    const { hub, ayse, session, statuses, latest, results, send } = await open();
    await send("bgask 40");
    await untilFrames(() => latest()?.status === "waiting_answer", "the agent's question");
    const requestId = latest()?.pending[0]?.requestId ?? "";
    expect(requestId).not.toBe("");
    await send("merhaba");
    await untilFrames(() => results() === 2, "the second turn");
    await Bun.sleep(30);
    expect(latest()?.status).toBe("waiting_answer");
    expect(latest()?.pending.map((request) => request.requestId)).toEqual([requestId]);
    await data(hub, ayse.id, "sessions.answer", { sessionId: session.id, requestId, allow: true }, uuid());
    await untilFrames(() => results() === 3 && latest()?.status === "ready", "the report turn", 5000);
    const after = settledAfter(statuses(), "waiting_answer");
    expect(after.slice(0, 2)).toEqual(["waiting_answer", "background"]);
    expect(after.indexOf("ready")).toBe(after.length - 1);
    expect(latest()?.pending).toEqual([]);
  });

  test("stopping while an agent waits for an answer withdraws the question", async () => {
    const clock = manualClock(Date.now());
    const { hub, ayse, session, latest, send } = await open(clock);
    await send("bgask");
    await untilFrames(() => latest()?.status === "waiting_answer", "the agent's question");
    await data(hub, ayse.id, "sessions.interrupt", { sessionId: session.id }, uuid());
    await untilFrames(
      () => latest()?.pending.length === 0 && latest()?.tasks.length === 0,
      "the question gone",
    );
    clock.advance(3000);
    hub.service(RUNS).expireDue();
    await untilFrames(() => latest()?.status === "ready", "ready");
  });

  test("an agent that leaves its own command running waits for it, and both can be stopped", async () => {
    const clock = manualClock(Date.now());
    const { hub, ayse, session, latest, send } = await open(clock);
    await send("bgwait 100000");
    await untilFrames(
      () => latest()?.tasks.some((task) => task.waiting) === true && latest()?.status === "background",
      "the agent waiting on its command",
      5000,
    );
    const tasks = latest()?.tasks ?? [];
    const agent = tasks.find((task) => task.type === "local_agent");
    const command = tasks.find((task) => task.owned);
    expect(agent).toMatchObject({ waiting: true, owned: false });
    expect(command).toMatchObject({ parentTaskId: agent?.taskId, owned: true });
    await data(
      hub,
      ayse.id,
      "sessions.stopTask",
      { sessionId: session.id, taskId: agent?.taskId ?? "" },
      uuid(),
    );
    await untilFrames(() => latest()?.tasks.length === 0, "both gone");
    clock.advance(3000);
    hub.service(RUNS).expireDue();
    await untilFrames(() => latest()?.status === "ready", "ready");
  });

  test("stop while only background work runs ends that work", async () => {
    const clock = manualClock(Date.now());
    const { hub, ayse, session, latest, send } = await open(clock);
    await send("bgrun 100000");
    await untilFrames(() => latest()?.status === "background", "the background phase");
    await data(hub, ayse.id, "sessions.interrupt", { sessionId: session.id }, uuid());
    await untilFrames(() => latest()?.tasks.length === 0, "the task killed");
    clock.advance(3000);
    hub.service(RUNS).expireDue();
    await untilFrames(() => latest()?.status === "ready", "ready");
  });

  test("closing Claude with background work running leaves no task behind", async () => {
    const { hub, ayse, session, latest, send } = await open();
    await send("bgrun 100000");
    await untilFrames(() => latest()?.status === "background", "the background phase");
    await data(hub, ayse.id, "sessions.stop", { sessionId: session.id }, uuid());
    await untilFrames(() => latest()?.status === "stopped", "stopped");
    expect(latest()?.tasks).toEqual([]);
    expect(latest()?.background).toBe(false);
  });

  test("a restarted hub still knows the background work and ends it on the report", async () => {
    const w = await world();
    const first = await boot(w);
    const { ayse, ayseGrant } = await people(first);
    const session = await data<SessionView>(
      first,
      ayse.id,
      "sessions.create",
      { grantId: ayseGrant.id, cwd: "~" },
      uuid(),
    );
    await data(first, ayse.id, "sessions.send", { sessionId: session.id, text: "bg 60" }, uuid());
    await until(
      async () => (await window(first, ayse.id, session.id)).items.some((i) => i.kind === "result"),
      "launch",
    );
    await until(
      async () =>
        (await data<SessionView[]>(first, ayse.id, "sessions.list", {}, uuid())).some(
          (s) => s.id === session.id && s.state?.status === "background",
        ),
      "background before the restart",
    );
    await first.close();
    hubs.splice(hubs.indexOf(first), 1);
    const second = await boot(w);
    const statusNow = async () =>
      (await data<SessionView[]>(second, ayse.id, "sessions.list", {}, uuid())).find(
        (s) => s.id === session.id,
      )?.state?.status;
    await until(async () => second.service(RUNS).isLive(session.id), "reattached");
    expect(["background", "busy"]).toContain((await statusNow()) ?? "");
    await until(
      async () =>
        (await window(second, ayse.id, session.id)).items.filter((i) => i.kind === "result").length === 2,
      "the report turn",
      5000,
    );
    await until(async () => (await statusNow()) === "ready", "ready after the report");
  });

  test("compaction is shown while it runs and context usage arrives after a turn", async () => {
    const { latest, states, results, send } = await open();
    await send("say merhaba");
    await untilFrames(() => (latest()?.context?.used ?? 0) > 0, "context usage");
    expect(latest()?.context).toMatchObject({ max: 200_000, categories: expect.any(Array) });
    await send("/compact");
    await untilFrames(() => results() === 2 && latest()?.status === "ready", "the compaction");
    expect(states().some((state) => state.compacting)).toBe(true);
    expect(latest()?.compacting).toBe(false);
  });

  test("a message queued behind a running turn keeps the session busy between the two turns", async () => {
    const { hub, ayse, session, client, topic, statuses, latest, results, send } = await open();
    const inLine = () =>
      client
        .events(topic)
        .filter((item) => item.kind === "command_lifecycle" && item.payload.includes('"queued"')).length;
    await send("tool ls");
    await untilFrames(() => latest()?.status === "waiting_answer", "a question that holds the turn");
    const requestId = latest()?.pending[0]?.requestId ?? "";
    await send("say ikinci");
    await untilFrames(() => inLine() === 2, "the second message in line");
    await data(hub, ayse.id, "sessions.answer", { sessionId: session.id, requestId, allow: true }, uuid());
    await untilFrames(() => results() === 2 && latest()?.status === "ready", "both turns", 5000);
    const list = statuses();
    const firstBusy = list.indexOf("busy");
    expect(list.slice(firstBusy, -1)).not.toContain("ready");
  });
});

describe("focus and account changes", () => {
  let nextSocket = 80_000;

  function socketFor(realtime: Realtime, principal: Principal) {
    const sent: HubFrame[] = [];
    const socket = {
      data: { principal, socketId: nextSocket++ },
      send: (text: string) => {
        sent.push(HubFrameSchema.parse(JSON.parse(text)));
        return text.length;
      },
      getBufferedAmount: () => 0,
      close: () => undefined,
    };
    realtime.open(socket);
    const say = (frame: object) => realtime.message(socket, JSON.stringify(frame));
    return {
      socket,
      sent,
      hello: (topics: readonly string[]) =>
        say({ t: "hello", proto: [1, 1], build: "test", subs: topics.map((topic) => ({ topic })) }),
      focus: (on: boolean) => say({ t: "focus", on }),
      unsub: (topic: string) => say({ t: "unsub", topic }),
      changes: () => sent.filter(isEv(ACCOUNTS_TOPIC, "changed")).length,
    };
  }

  test("only a person's first focused tab and their last one are reported, and closing a tab drops its focus", async () => {
    const hub = await boot(await world());
    const { ayse, mert } = await people(hub);
    const seen: string[] = [];
    hub.registries.hooks.on("spy", "userFocus", (event) => {
      seen.push(`${event.userId === ayse.id ? "ayse" : "mert"} ${event.focused}`);
    });
    const realtime = hub.service(REALTIME);
    const one = socketFor(realtime, { realm: "user", id: ayse.id });
    const two = socketFor(realtime, { realm: "user", id: ayse.id });
    const other = socketFor(realtime, { realm: "user", id: mert.id });
    for (const tab of [one, two, other]) {
      await tab.hello([]);
    }
    const settled = async (count: number): Promise<void> => {
      await untilFrames(() => seen.length >= count, `${count} focus changes`);
      await Bun.sleep(20);
    };
    await one.focus(true);
    await one.focus(true);
    await two.focus(true);
    await one.focus(false);
    await settled(1);
    expect(seen).toEqual(["ayse true"]);
    realtime.close(two.socket);
    await settled(2);
    expect(seen).toEqual(["ayse true", "ayse false"]);
    await other.focus(true);
    await one.focus(true);
    realtime.closePrincipal("user", mert.id);
    realtime.close(one.socket);
    realtime.close(one.socket);
    await settled(6);
    expect(seen).toEqual(["ayse true", "ayse false", "mert true", "ayse true", "mert false", "ayse false"]);
    const late = socketFor(realtime, { realm: "user", id: ayse.id });
    await late.focus(true);
    await Bun.sleep(20);
    expect(seen).toHaveLength(6);
  });

  test("subscribing to the accounts topic asks for one reload, and a change reaches only that person's watching sockets", async () => {
    const hub = await boot(await world());
    const { ayse, mert } = await people(hub);
    const realtime = hub.service(REALTIME);
    const watching = socketFor(realtime, { realm: "user", id: ayse.id });
    const elsewhere = socketFor(realtime, { realm: "user", id: ayse.id });
    const other = socketFor(realtime, { realm: "user", id: mert.id });
    await watching.hello([ACCOUNTS_TOPIC]);
    await elsewhere.hello(["sidebar"]);
    await other.hello([ACCOUNTS_TOPIC]);
    expect([watching.changes(), elsewhere.changes(), other.changes()]).toEqual([1, 0, 1]);
    await hub.registries.hooks.emit("accountsChanged", { userId: ayse.id });
    expect([watching.changes(), elsewhere.changes(), other.changes()]).toEqual([2, 0, 1]);
    expect(watching.sent.find(isEv(ACCOUNTS_TOPIC, "changed"))?.data).toBeNull();
    await data(hub, mert.id, "accounts.reorder", { accountIds: [] }, uuid());
    expect([watching.changes(), other.changes()]).toEqual([2, 2]);
    await watching.unsub(ACCOUNTS_TOPIC);
    await hub.registries.hooks.emit("accountsChanged", { userId: ayse.id });
    expect(watching.changes()).toBe(2);
  });

  test("an invitation reaches the invited person's and the team's watching sockets as a reload hint", async () => {
    const hub = await boot(await world());
    const { ayse, mert } = await people(hub);
    const deniz = hub.service(USERS).create({ username: "deniz" });
    const realtime = hub.service(REALTIME);
    const owner = socketFor(realtime, { realm: "user", id: ayse.id });
    const invited = socketFor(realtime, { realm: "user", id: mert.id });
    const outside = socketFor(realtime, { realm: "user", id: deniz.id });
    for (const socket of [owner, invited, outside]) {
      await socket.hello([SPACES_TOPIC]);
    }
    const hints = (socket: typeof owner) => socket.sent.filter(isEv(SPACES_TOPIC, "changed")).length;
    expect([hints(owner), hints(invited), hints(outside)]).toEqual([1, 1, 1]);
    const team = await data<{ id: string }>(hub, ayse.id, "spaces.createTeam", { name: "Acme" }, uuid());
    expect([hints(owner), hints(invited), hints(outside)]).toEqual([2, 1, 1]);
    await data(hub, ayse.id, "spaces.invite", { spaceId: team.id, username: "mert" }, uuid());
    expect([hints(owner), hints(invited), hints(outside)]).toEqual([3, 2, 1]);
    await data(hub, mert.id, "spaces.respond", { spaceId: team.id, accept: false }, uuid());
    expect([hints(owner), hints(invited), hints(outside)]).toEqual([4, 3, 1]);
  });

  test("settings follow the person to every signed-in device and survive bad stored values", async () => {
    const hub = await boot(await world());
    const { ayse, mert } = await people(hub);
    const realtime = hub.service(REALTIME);
    const laptop = socketFor(realtime, { realm: "user", id: ayse.id });
    const phone = socketFor(realtime, { realm: "user", id: ayse.id });
    const other = socketFor(realtime, { realm: "user", id: mert.id });
    for (const socket of [laptop, phone, other]) {
      await socket.hello([SETTINGS_TOPIC]);
    }
    const hints = (socket: typeof laptop) => socket.sent.filter(isEv(SETTINGS_TOPIC, "changed")).length;
    expect([hints(laptop), hints(phone), hints(other)]).toEqual([1, 1, 1]);
    const defaults = {
      chatWidth: "normal",
      sendKey: "ctrlEnter",
      theme: "system",
      language: "system",
      fileMode: "folder",
      ideas: "on",
    };
    expect(await data(hub, ayse.id, "identity.settings", {})).toEqual(defaults);
    expect(await data(hub, ayse.id, "identity.changeSettings", { chatWidth: "wide" }, uuid())).toEqual({
      ...defaults,
      chatWidth: "wide",
    });
    expect([hints(laptop), hints(phone), hints(other)]).toEqual([2, 2, 1]);
    await data(hub, ayse.id, "identity.changeSettings", { sendKey: "enter" }, uuid());
    await data(
      hub,
      ayse.id,
      "identity.changeSettings",
      { theme: "dark", language: "tr", fileMode: "message" },
      uuid(),
    );
    expect(await data(hub, ayse.id, "identity.settings", {})).toEqual({
      chatWidth: "wide",
      sendKey: "enter",
      theme: "dark",
      language: "tr",
      fileMode: "message",
      ideas: "on",
    });
    expect(await data(hub, mert.id, "identity.settings", {})).toEqual(defaults);
    const bad = await op(hub, ayse.id, "identity.changeSettings", { chatWidth: "huge" }, uuid());
    expect(bad.body.err?.code).toBe("invalid");
    const empty = await op(hub, ayse.id, "identity.changeSettings", {}, uuid());
    expect(empty.body.err?.code).toBe("invalid");
    const unknown = await op(hub, ayse.id, "identity.changeSettings", { fontSize: 14 }, uuid());
    expect(unknown.body.err?.code).toBe("invalid");
    const neon = await op(hub, ayse.id, "identity.changeSettings", { theme: "neon" }, uuid());
    expect(neon.body.err?.code).toBe("invalid");
    const klingon = await op(hub, ayse.id, "identity.changeSettings", { language: "tlh" }, uuid());
    expect(klingon.body.err?.code).toBe("invalid");
    const attic = await op(hub, ayse.id, "identity.changeSettings", { fileMode: "attic" }, uuid());
    expect(attic.body.err?.code).toBe("invalid");
    const noOpId = await op(hub, ayse.id, "identity.changeSettings", { chatWidth: "full" });
    expect(noOpId.body.err?.code).toBe("invalid");
    expect(hints(laptop)).toBe(4);
    hub.db.run("UPDATE user_settings SET value = 'not json' WHERE key = 'chatWidth'");
    hub.db.run("UPDATE user_settings SET value = '\"sideways\"' WHERE key = 'sendKey'");
    hub.db.run("UPDATE user_settings SET value = '\"neon\"' WHERE key = 'theme'");
    hub.db.run("UPDATE user_settings SET value = '7' WHERE key = 'fileMode'");
    expect(await data(hub, ayse.id, "identity.settings", {})).toEqual({ ...defaults, language: "tr" });
    const deniz = hub.service(USERS).create({ username: "deniz" });
    await data(hub, deniz.id, "identity.changeSettings", { chatWidth: "full", sendKey: "enter" }, uuid());
    const stored = hub.db.query<{ n: number }, [string]>(
      "SELECT COUNT(*) AS n FROM user_settings WHERE user_id = ?",
    );
    expect(stored.get(deniz.id)?.n).toBe(2);
    hub.service(USERS).remove(deniz.id);
    expect(stored.get(deniz.id)?.n).toBe(0);
  });
});
