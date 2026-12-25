import {
  ACCOUNTS_TOPIC,
  type ClientFrame,
  type HubFrame,
  negotiateProtocol,
  type Principal,
  parseClientFrame,
  type Realm,
  SETTINGS_TOPIC,
  SPACES_TOPIC,
  splitTopic,
} from "@apex-hub/protocol";
import type { Users } from "@apex-hub/server-identity";
import {
  type EventRow,
  type EventWindow,
  type HistoryBudget,
  historyCost,
  type Journal,
  READ_AHEAD_COST,
} from "@apex-hub/server-journal";
import type { Logger, OpResult, ServiceKey } from "@apex-hub/server-kernel";
import { serviceKey } from "@apex-hub/server-kernel";
import type { Projections, SessionState } from "@apex-hub/server-projections";
import type { Sessions } from "@apex-hub/server-sessions";

export interface SocketData {
  readonly principal: Principal;
  readonly socketId: number;
}

export interface Socket {
  readonly data: SocketData;
  send(text: string): number;
  getBufferedAmount(): number;
  close(code?: number, reason?: string): void;
}

export interface Realtime {
  open(socket: Socket): void;
  message(socket: Socket, raw: string | Uint8Array): Promise<void>;
  close(socket: Socket): void;
  sessionCommitted(sessionId: string, toSeq: number): void;
  sessionPartial(sessionId: string, delta: PartialDelta): void;
  sessionState(sessionId: string): void;
  sessionChanged(
    sessionId: string,
    change: "created" | "updated" | "archived" | "deleted",
    ownerId: string | null,
  ): void;
  socketCount(): number;
  closePrincipal(realm: Realm, principalId: string): void;
  accountsChanged(userId: string): void;
  spacesChanged(userIds: readonly string[]): void;
  settingsChanged(userId: string): void;
}

export interface PartialDelta {
  readonly message: string;
  readonly index: number;
  readonly text: string;
}

export const REALTIME: ServiceKey<Realtime> = serviceKey<Realtime>("realtime", "sockets");

export interface RealtimeOptions {
  readonly bufferLimit: number;
  readonly sidebarIntervalMs: number;
  readonly tailLimit: number;
}

export interface RealtimeDeps {
  readonly bootId: () => string;
  readonly dispatch: (principal: Principal, op: string, args: unknown, opId?: string) => Promise<OpResult>;
  readonly canSubscribe: (principal: Principal, topic: string) => Promise<boolean>;
  readonly journal: Journal;
  readonly budget: HistoryBudget;
  readonly projections: Projections;
  readonly sessions: Sessions;
  readonly users: Users;
  readonly log: Logger;
  readonly options: RealtimeOptions;
  readonly onFocus?: (userId: string, focused: boolean) => void;
  readonly onOpened?: (userId: string, sessionId: string) => void;
}

interface Subscription {
  readonly topic: string;
  readonly sessionId: string | null;
  lastSeq: number;
  behind: boolean;
  stateKey: string | null;
}

interface Pending {
  readonly events: unknown[];
  readonly partials: PartialDelta[];
  state: boolean;
}

interface Client {
  readonly socket: Socket;
  hello: boolean;
  paused: boolean;
  focused: boolean;
  readonly subs: Map<string, Subscription>;
  readonly queue: Map<string, Pending>;
  flushScheduled: boolean;
  readonly sidebar: Map<string, "upsert" | "remove">;
  sidebarTimer: ReturnType<typeof setTimeout> | null;
  lastSidebarFlush: number;
}

const BATCH = 500;
const MAX_REPLAY = 4 * BATCH;
const SUBSCRIBE_COST = 20;

const lastPerTopic = <T extends { readonly topic: string }>(subs: readonly T[]): readonly T[] => [
  ...new Map(subs.map((sub) => [sub.topic, sub])).values(),
];

const stateKey = (state: SessionState | null): string => {
  if (state === null) {
    return "null";
  }
  const { headSeq: _head, lastActivityAt: _activity, contentSeq: _content, said: _said, ...shown } = state;
  return JSON.stringify(shown);
};

export function createRealtime(deps: RealtimeDeps): Realtime {
  const clients = new Map<number, Client>();
  const focusedSockets = new Map<string, number>();
  const { journal, projections, sessions, options } = deps;

  const setFocus = (client: Client, on: boolean): void => {
    const principal = client.socket.data.principal;
    if (principal.realm !== "user" || client.focused === on) {
      return;
    }
    client.focused = on;
    const count = (focusedSockets.get(principal.id) ?? 0) + (on ? 1 : -1);
    if (count > 0) {
      focusedSockets.set(principal.id, count);
    } else {
      focusedSockets.delete(principal.id);
    }
    if (count === (on ? 1 : 0)) {
      deps.onFocus?.(principal.id, on);
    }
  };

  const send = (client: Client, frame: HubFrame): number => {
    const text = JSON.stringify(frame);
    client.socket.send(text);
    return text.length;
  };

  const sessionOf = (topic: string): string | null => {
    const parts = splitTopic(topic);
    return parts !== null && parts.family === "s" ? parts.key : null;
  };

  const overLimit = (client: Client): boolean => client.socket.getBufferedAmount() > options.bufferLimit;

  const fallBehind = (client: Client, sub: Subscription, sessionId: string): void => {
    sub.behind = true;
    client.queue.delete(sub.topic);
    send(client, { t: "behind", topic: sub.topic, head: journal.head(sessionId) });
  };

  const markBehind = (client: Client): void => {
    for (const sub of client.subs.values()) {
      if (sub.sessionId !== null && !sub.behind) {
        fallBehind(client, sub, sub.sessionId);
      }
    }
  };

  const flush = (client: Client): void => {
    client.flushScheduled = false;
    if (!clients.has(client.socket.data.socketId)) {
      return;
    }
    for (const [topic, pending] of client.queue) {
      const sub = client.subs.get(topic);
      if (sub === undefined || sub.behind || client.paused) {
        continue;
      }
      if (overLimit(client)) {
        markBehind(client);
        break;
      }
      if (pending.partials.length > 0) {
        send(client, { t: "ev", topic, kind: "partial", data: { items: pending.partials } });
      }
      if (pending.events.length > 0) {
        send(client, { t: "ev", topic, kind: "events", data: { items: pending.events } });
      }
      if (pending.state && sub.sessionId !== null) {
        sendState(client, sub, sub.sessionId);
      }
    }
    client.queue.clear();
  };

  function sendState(client: Client, sub: Subscription, sessionId: string, always = false): void {
    const state = projections.get(sessionId);
    const key = stateKey(state);
    if (always || key !== sub.stateKey) {
      sub.stateKey = key;
      const updatedAt = sessions.peek(sessionId)?.updatedAt;
      send(client, {
        t: "ev",
        topic: sub.topic,
        kind: "state",
        data: state === null || updatedAt === undefined ? state : { ...state, updatedAt },
      });
    }
  }

  const schedule = (client: Client): void => {
    if (!client.flushScheduled) {
      client.flushScheduled = true;
      queueMicrotask(() => flush(client));
    }
  };

  const flushSidebar = (client: Client): void => {
    client.sidebarTimer = null;
    client.lastSidebarFlush = Date.now();
    if (!client.subs.has("sidebar") || client.paused) {
      client.sidebar.clear();
      return;
    }
    for (const [sessionId, change] of client.sidebar) {
      if (change === "remove") {
        send(client, { t: "ev", topic: "sidebar", kind: "remove", data: { sessionId } });
        continue;
      }
      const session = sessions.peek(sessionId);
      if (session === null || session.userId !== client.socket.data.principal.id) {
        send(client, { t: "ev", topic: "sidebar", kind: "remove", data: { sessionId } });
      } else {
        send(client, { t: "ev", topic: "sidebar", kind: "upsert", data: session });
      }
    }
    client.sidebar.clear();
  };

  const queueSidebar = (client: Client, sessionId: string, change: "upsert" | "remove"): void => {
    client.sidebar.set(sessionId, change);
    if (client.sidebarTimer === null) {
      const wait = Math.max(0, client.lastSidebarFlush + options.sidebarIntervalMs - Date.now());
      client.sidebarTimer = setTimeout(() => flushSidebar(client), wait);
    }
  };

  const drop = (client: Client, code: number, reason: string): void => {
    setFocus(client, false);
    if (client.sidebarTimer !== null) {
      clearTimeout(client.sidebarTimer);
      client.sidebarTimer = null;
    }
    clients.delete(client.socket.data.socketId);
    client.socket.close(code, reason);
  };

  const spend = (client: Client, cost: number): boolean => {
    if (!deps.budget.spend(client.socket.data.principal.id, cost)) {
      drop(client, 1013, "too much history at once");
      return false;
    }
    return true;
  };

  const loaded = async <T>(client: Client, work: Promise<T>): Promise<T | null> => {
    if (!spend(client, READ_AHEAD_COST)) {
      work.catch(() => undefined);
      return null;
    }
    try {
      return await work;
    } catch (error) {
      drop(client, 1013, "the history cannot be read now");
      throw error;
    } finally {
      deps.budget.spend(client.socket.data.principal.id, -READ_AHEAD_COST);
    }
  };

  const subscribe = async (client: Client, topic: string, after: number | undefined): Promise<void> => {
    const principal = client.socket.data.principal;
    const allowed = await deps.canSubscribe(principal, topic);
    if (!clients.has(client.socket.data.socketId)) {
      return;
    }
    if (!allowed) {
      send(client, { t: "ev", topic, kind: "denied", data: null });
      return;
    }
    if (!spend(client, SUBSCRIBE_COST)) {
      return;
    }
    const sessionId = sessionOf(topic);
    const sub: Subscription = { topic, sessionId, lastSeq: 0, behind: false, stateKey: null };
    client.subs.set(topic, sub);
    client.queue.delete(topic);
    if (sessionId === null) {
      if (topic === "sidebar") {
        const list = sessions.list(principal.id, false);
        spend(client, historyCost(list.length, send(client, { t: "ev", topic, kind: "list", data: list })));
      } else if (topic === ACCOUNTS_TOPIC || topic === SPACES_TOPIC || topic === SETTINGS_TOPIC) {
        send(client, { t: "ev", topic, kind: "changed", data: null });
      }
      return;
    }
    deps.onOpened?.(principal.id, sessionId);
    const current = (): boolean => clients.has(client.socket.data.socketId) && client.subs.get(topic) === sub;
    let head = journal.head(sessionId);
    if (after === undefined) {
      const found = journal.window(sessionId, { limit: options.tailLimit });
      let window: EventWindow;
      if (found instanceof Promise) {
        sub.behind = true;
        const read = await loaded(client, found);
        if (read === null || !current()) {
          return;
        }
        window = read;
        sub.behind = false;
      } else {
        window = found;
      }
      sub.lastSeq = window.items.at(-1)?.seq ?? head;
      const chars = send(client, { t: "ev", topic, kind: "window", data: window });
      if (!spend(client, historyCost(window.items.length, chars))) {
        return;
      }
    } else {
      sub.lastSeq = after;
      if (head - after > MAX_REPLAY) {
        fallBehind(client, sub, sessionId);
        return;
      }
    }
    head = journal.head(sessionId);
    while (sub.lastSeq < head) {
      if (overLimit(client)) {
        fallBehind(client, sub, sessionId);
        return;
      }
      const found = journal.after(sessionId, sub.lastSeq, BATCH);
      let items: readonly EventRow[];
      if (found instanceof Promise) {
        sub.behind = true;
        const read = await loaded(client, found);
        if (read === null || !current()) {
          return;
        }
        items = read;
        sub.behind = false;
        head = journal.head(sessionId);
      } else {
        items = found;
      }
      if (items.length === 0) {
        break;
      }
      const chars = send(client, { t: "ev", topic, kind: "events", data: { items } });
      sub.lastSeq = items.at(-1)?.seq ?? sub.lastSeq;
      if (!spend(client, historyCost(items.length, chars))) {
        return;
      }
    }
    sendState(client, sub, sessionId, true);
  };

  const handle = async (client: Client, frame: ClientFrame): Promise<void> => {
    const principal = client.socket.data.principal;
    switch (frame.t) {
      case "hello": {
        const proto = negotiateProtocol(frame.proto);
        if (proto === null) {
          send(client, { t: "reload" });
          client.socket.close(4000, "protocol mismatch");
          return;
        }
        client.hello = true;
        const heads: Record<string, number> = {};
        const subs = lastPerTopic(frame.subs);
        for (const sub of subs) {
          const sessionId = sessionOf(sub.topic);
          if (sessionId !== null && (await deps.canSubscribe(principal, sub.topic))) {
            heads[sub.topic] = journal.head(sessionId);
          }
        }
        send(client, {
          t: "welcome",
          proto,
          bootId: deps.bootId(),
          me: {
            realm: principal.realm,
            id: principal.id,
            locale: deps.users.get(principal.id)?.locale ?? "en",
          },
          heads,
        });
        for (const sub of subs) {
          await subscribe(client, sub.topic, sub.after);
        }
        return;
      }
      case "req": {
        const result = await deps.dispatch(principal, frame.op, frame.args, frame.opId);
        send(
          client,
          result.ok
            ? { t: "res", id: frame.id, ok: true, data: result.data }
            : { t: "res", id: frame.id, ok: false, err: result.err },
        );
        return;
      }
      case "sub":
        await subscribe(client, frame.topic, frame.after);
        return;
      case "unsub":
        client.subs.delete(frame.topic);
        client.queue.delete(frame.topic);
        return;
      case "pause":
        client.paused = true;
        return;
      case "focus":
        setFocus(client, frame.on);
        return;
      case "resume":
        client.paused = false;
        for (const sub of lastPerTopic(frame.subs)) {
          await subscribe(client, sub.topic, sub.after);
        }
        return;
    }
  };

  return {
    open(socket) {
      clients.set(socket.data.socketId, {
        socket,
        hello: false,
        paused: false,
        focused: false,
        subs: new Map(),
        queue: new Map(),
        flushScheduled: false,
        sidebar: new Map(),
        sidebarTimer: null,
        lastSidebarFlush: 0,
      });
    },
    async message(socket, raw) {
      const client = clients.get(socket.data.socketId);
      if (client === undefined) {
        return;
      }
      const frame = parseClientFrame(typeof raw === "string" ? raw : Buffer.from(raw).toString("utf8"));
      if (frame === null) {
        socket.close(1008, "bad frame");
        return;
      }
      if (!client.hello && frame.t !== "hello") {
        socket.close(1008, "hello first");
        return;
      }
      try {
        await handle(client, frame);
      } catch (error) {
        deps.log.error("socket frame failed", { frame: frame.t, error });
        if (frame.t === "req") {
          send(client, { t: "res", id: frame.id, ok: false, err: { code: "internal", retry: false } });
        }
      }
    },
    close(socket) {
      const client = clients.get(socket.data.socketId);
      if (client?.sidebarTimer !== null && client?.sidebarTimer !== undefined) {
        clearTimeout(client.sidebarTimer);
      }
      if (client !== undefined) {
        setFocus(client, false);
      }
      clients.delete(socket.data.socketId);
    },
    sessionCommitted(sessionId, toSeq) {
      const topic = `s:${sessionId}`;
      const owner = sessions.peek(sessionId)?.userId ?? null;
      for (const client of clients.values()) {
        const sub = client.subs.get(topic);
        if (sub !== undefined && !sub.behind && toSeq - sub.lastSeq > MAX_REPLAY) {
          fallBehind(client, sub, sessionId);
        } else if (sub !== undefined && !sub.behind && toSeq > sub.lastSeq) {
          const pending = client.queue.get(topic) ?? { events: [], partials: [], state: false };
          while (sub.lastSeq < toSeq) {
            const items = journal.after(sessionId, sub.lastSeq, BATCH);
            if (items instanceof Promise) {
              items.catch(() => undefined);
              fallBehind(client, sub, sessionId);
              break;
            }
            if (items.length === 0) {
              break;
            }
            pending.events.push(...items);
            sub.lastSeq = items.at(-1)?.seq ?? sub.lastSeq;
          }
          if (pending.events.length > 0 && !sub.behind) {
            pending.state = true;
            client.queue.set(topic, pending);
            schedule(client);
          }
        }
        if (owner !== null && client.socket.data.principal.id === owner && client.subs.has("sidebar")) {
          queueSidebar(client, sessionId, "upsert");
        }
      }
    },
    sessionPartial(sessionId, delta) {
      const topic = `s:${sessionId}`;
      for (const client of clients.values()) {
        const sub = client.subs.get(topic);
        if (sub === undefined || sub.behind || client.paused) {
          continue;
        }
        const pending = client.queue.get(topic) ?? { events: [], partials: [], state: false };
        const last = pending.partials.at(-1);
        if (last !== undefined && last.message === delta.message && last.index === delta.index) {
          pending.partials[pending.partials.length - 1] = { ...last, text: last.text + delta.text };
        } else {
          pending.partials.push({ message: delta.message, index: delta.index, text: delta.text });
        }
        client.queue.set(topic, pending);
        schedule(client);
      }
    },
    sessionState(sessionId) {
      const owner = sessions.peek(sessionId)?.userId ?? null;
      for (const client of clients.values()) {
        const sub = client.subs.get(`s:${sessionId}`);
        if (sub !== undefined && !sub.behind) {
          const pending = client.queue.get(sub.topic) ?? { events: [], partials: [], state: false };
          pending.state = true;
          client.queue.set(sub.topic, pending);
          schedule(client);
        }
        if (owner !== null && client.socket.data.principal.id === owner && client.subs.has("sidebar")) {
          queueSidebar(client, sessionId, "upsert");
        }
      }
    },
    sessionChanged(sessionId, change, ownerId) {
      for (const client of clients.values()) {
        if (ownerId !== null && client.socket.data.principal.id === ownerId && client.subs.has("sidebar")) {
          queueSidebar(client, sessionId, change === "deleted" ? "remove" : "upsert");
        }
        const sub = client.subs.get(`s:${sessionId}`);
        if (sub !== undefined && change === "deleted") {
          client.subs.delete(sub.topic);
          send(client, { t: "ev", topic: sub.topic, kind: "denied", data: null });
        } else if (sub !== undefined && !sub.behind) {
          const pending = client.queue.get(sub.topic) ?? { events: [], partials: [], state: false };
          pending.state = true;
          client.queue.set(sub.topic, pending);
          schedule(client);
        }
      }
    },
    socketCount() {
      return clients.size;
    },
    closePrincipal(realm, principalId) {
      for (const client of [...clients.values()]) {
        const principal = client.socket.data.principal;
        if (principal.realm === realm && principal.id === principalId) {
          drop(client, 4001, "signed out");
        }
      }
    },
    accountsChanged(userId) {
      for (const client of clients.values()) {
        if (client.socket.data.principal.id === userId && client.subs.has(ACCOUNTS_TOPIC) && !client.paused) {
          send(client, { t: "ev", topic: ACCOUNTS_TOPIC, kind: "changed", data: null });
        }
      }
    },
    spacesChanged(userIds) {
      const wanted = new Set(userIds);
      for (const client of clients.values()) {
        const principal = client.socket.data.principal;
        if (
          principal.realm === "user" &&
          wanted.has(principal.id) &&
          client.subs.has(SPACES_TOPIC) &&
          !client.paused
        ) {
          send(client, { t: "ev", topic: SPACES_TOPIC, kind: "changed", data: null });
        }
      }
    },
    settingsChanged(userId) {
      for (const client of clients.values()) {
        const principal = client.socket.data.principal;
        if (
          principal.realm === "user" &&
          principal.id === userId &&
          client.subs.has(SETTINGS_TOPIC) &&
          !client.paused
        ) {
          send(client, { t: "ev", topic: SETTINGS_TOPIC, kind: "changed", data: null });
        }
      }
    },
  };
}
