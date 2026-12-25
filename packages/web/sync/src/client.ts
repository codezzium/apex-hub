import { HubError, type HubFrame, PROTOCOL_RANGE, parseHubFrame, type Realm } from "@apex-hub/protocol";

export interface SocketHandlers {
  open(): void;
  message(text: string): void;
  close(code: number, reason: string): void;
}

export interface SocketPort {
  send(text: string): void;
  close(code?: number, reason?: string): void;
}

export type SocketFactory = (url: string, handlers: SocketHandlers) => SocketPort;

export interface Timers {
  after(ms: number, callback: () => void): () => void;
}

export type ConnectionStatus = "connecting" | "live" | "offline";

export interface Me {
  readonly realm: Realm;
  readonly id: string;
  readonly locale: string;
}

export interface TopicHandler {
  after(): number | undefined;
  event(kind: string, data: unknown): void;
  behind(head: number): void;
  head(head: number): boolean;
}

export interface SyncOptions {
  readonly url: string;
  readonly build: string;
  readonly socket: SocketFactory;
  readonly timers?: Timers;
  readonly backoff?: (attempt: number) => number;
  readonly onReload?: () => void;
  readonly mutationWaitMs?: number;
  readonly awayWaitMs?: number;
  readonly now?: () => number;
}

export interface RequestOptions {
  readonly opId?: string;
  readonly resend?: boolean;
  readonly patient?: boolean;
}

export interface SyncClient {
  readonly status: ConnectionStatus;
  readonly me: Me | null;
  readonly bootId: string | null;
  onStatus(listener: (status: ConnectionStatus) => void): () => void;
  request(op: string, args: unknown, options?: RequestOptions): Promise<unknown>;
  subscribe(topic: string, handler: TopicHandler): () => void;
  setFocus(focused: boolean): void;
  start(): void;
  retryNow(): void;
  close(): void;
}

interface Pending {
  readonly id: number;
  readonly op: string;
  readonly args: unknown;
  readonly opId: string | undefined;
  readonly resend: boolean;
  readonly patient: boolean;
  readonly resolve: (data: unknown) => void;
  readonly reject: (error: HubError) => void;
  sent: boolean;
  cancelWait: (() => void) | null;
}

const PROTOCOL_MISMATCH = 4000;
const AWAY_KNOWN_MS = 2500;

const defaultTimers: Timers = {
  after(ms, callback) {
    const handle = setTimeout(callback, ms);
    return () => clearTimeout(handle);
  },
};

export function defaultBackoff(attempt: number): number {
  const base = Math.min(8000, 250 * 2 ** attempt);
  return Math.round(base * (0.75 + Math.random() * 0.5));
}

export function browserSocket(url: string, handlers: SocketHandlers): SocketPort {
  const socket = new WebSocket(url);
  socket.onopen = () => handlers.open();
  socket.onmessage = (event) => {
    if (typeof event.data === "string") {
      handlers.message(event.data);
    }
  };
  socket.onclose = (event) => handlers.close(event.code, event.reason);
  return {
    send: (text) => socket.send(text),
    close: (code, reason) => socket.close(code, reason),
  };
}

function answerIn(text: string): number | null {
  try {
    const value: unknown = JSON.parse(text);
    const id: unknown = typeof value === "object" && value !== null ? Reflect.get(value, "id") : null;
    return typeof id === "number" ? id : null;
  } catch {
    return null;
  }
}

export function createSyncClient(options: SyncOptions): SyncClient {
  const timers = options.timers ?? defaultTimers;
  const backoff = options.backoff ?? defaultBackoff;
  const mutationWaitMs = options.mutationWaitMs ?? 10_000;
  const awayWaitMs = options.awayWaitMs ?? 1500;
  const now = options.now ?? Date.now;
  const listeners = new Set<(status: ConnectionStatus) => void>();
  const topics = new Map<string, TopicHandler>();
  const pending = new Map<number, Pending>();
  let status: ConnectionStatus = "offline";
  let me: Me | null = null;
  let bootId: string | null = null;
  let socket: SocketPort | null = null;
  let generation = 0;
  let attempt = 0;
  let cancelRetry: (() => void) | null = null;
  let nextId = 1;
  let welcomed = new Set<string>();
  let started = false;
  let closed = false;
  let focused = false;
  let sentFocus = false;
  let lostAt: number | null = null;

  const setStatus = (next: ConnectionStatus): void => {
    if (status !== next) {
      status = next;
      for (const listener of listeners) {
        listener(next);
      }
    }
  };

  const write = (frame: object): void => {
    socket?.send(JSON.stringify(frame));
  };

  const sendFocus = (): void => {
    if (status === "live" && sentFocus !== focused) {
      sentFocus = focused;
      write({ t: "focus", on: focused });
    }
  };

  const subscription = (topic: string, handler: TopicHandler): { topic: string; after?: number } => {
    const after = handler.after();
    return after === undefined ? { topic } : { topic, after };
  };

  const armWait = (entry: Pending): void => {
    if (entry.patient || entry.sent || entry.cancelWait !== null) {
      return;
    }
    const longAway = lostAt !== null && now() - lostAt >= AWAY_KNOWN_MS;
    entry.cancelWait = timers.after(longAway ? awayWaitMs : mutationWaitMs, () => {
      entry.cancelWait = null;
      if (!entry.sent && pending.delete(entry.id)) {
        entry.reject(
          new HubError("delivery_failed", "the hub is not reachable", true, { problem: "hub_away" }),
        );
      }
    });
  };

  const sendRequest = (entry: Pending): void => {
    entry.cancelWait?.();
    entry.cancelWait = null;
    entry.sent = true;
    write(
      entry.opId === undefined
        ? { t: "req", id: entry.id, op: entry.op, args: entry.args }
        : { t: "req", id: entry.id, op: entry.op, args: entry.args, opId: entry.opId },
    );
  };

  const scheduleRetry = (): void => {
    if (closed || cancelRetry !== null) {
      return;
    }
    const wait = backoff(attempt);
    attempt += 1;
    cancelRetry = timers.after(wait, () => {
      cancelRetry = null;
      connect();
    });
  };

  const dropSocket = (): void => {
    lostAt ??= now();
    generation += 1;
    socket = null;
    welcomed = new Set();
    sentFocus = false;
    for (const entry of [...pending.values()]) {
      if (!entry.sent) {
        continue;
      }
      if (!entry.resend) {
        pending.delete(entry.id);
        entry.reject(
          new HubError("delivery_failed", "the connection to the hub dropped", true, {
            problem: "link_dropped",
          }),
        );
      } else {
        entry.sent = false;
        armWait(entry);
      }
    }
  };

  const onWelcome = (frame: Extract<HubFrame, { t: "welcome" }>): void => {
    me = frame.me;
    bootId = frame.bootId;
    attempt = 0;
    lostAt = null;
    const trimmed = new Set<string>();
    for (const [topic, head] of Object.entries(frame.heads)) {
      if (topics.get(topic)?.head(head) === true) {
        trimmed.add(topic);
      }
    }
    setStatus("live");
    for (const topic of trimmed) {
      const handler = topics.get(topic);
      if (handler !== undefined && welcomed.has(topic)) {
        write({ t: "sub", ...subscription(topic, handler) });
      }
    }
    for (const [topic, handler] of topics) {
      if (!welcomed.has(topic)) {
        welcomed.add(topic);
        write({ t: "sub", ...subscription(topic, handler) });
      }
    }
    sendFocus();
    for (const entry of pending.values()) {
      if (!entry.sent) {
        sendRequest(entry);
      }
    }
  };

  const giveUpOn = (text: string): void => {
    const id = answerIn(text);
    const entry = id === null ? undefined : pending.get(id);
    if (id !== null && entry !== undefined) {
      pending.delete(id);
      entry.reject(new HubError("internal", "the answer of the hub could not be read", false));
    }
  };

  const onFrame = (frame: HubFrame): void => {
    switch (frame.t) {
      case "welcome":
        onWelcome(frame);
        return;
      case "res": {
        const entry = pending.get(frame.id);
        if (entry === undefined) {
          return;
        }
        pending.delete(frame.id);
        if (frame.ok) {
          entry.resolve(frame.data);
        } else {
          entry.reject(HubError.fromWire(frame.err));
        }
        return;
      }
      case "ev":
        topics.get(frame.topic)?.event(frame.kind, frame.data);
        return;
      case "behind": {
        const handler = topics.get(frame.topic);
        if (handler !== undefined) {
          handler.behind(frame.head);
          write({ t: "sub", ...subscription(frame.topic, handler) });
        }
        return;
      }
      case "reload":
        options.onReload?.();
        return;
    }
  };

  const connect = (): void => {
    if (closed) {
      return;
    }
    generation += 1;
    const mine = generation;
    setStatus("connecting");
    const current = (): boolean => mine === generation;
    const handlers: SocketHandlers = {
      open: () => {
        if (!current()) {
          return;
        }
        welcomed = new Set(topics.keys());
        write({
          t: "hello",
          proto: [PROTOCOL_RANGE[0], PROTOCOL_RANGE[1]],
          build: options.build,
          subs: [...topics].map(([topic, handler]) => subscription(topic, handler)),
        });
      },
      message: (text) => {
        if (!current()) {
          return;
        }
        const frame = parseHubFrame(text);
        if (frame !== null) {
          onFrame(frame);
        } else {
          giveUpOn(text);
        }
      },
      close: (code) => {
        if (!current()) {
          return;
        }
        dropSocket();
        setStatus("offline");
        if (code === PROTOCOL_MISMATCH) {
          options.onReload?.();
          return;
        }
        scheduleRetry();
      },
    };
    try {
      socket = options.socket(options.url, handlers);
    } catch {
      dropSocket();
      setStatus("offline");
      scheduleRetry();
    }
  };

  return {
    get status() {
      return status;
    },
    get me() {
      return me;
    },
    get bootId() {
      return bootId;
    },
    onStatus(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    request(op, args, requestOptions = {}) {
      if (closed) {
        return Promise.reject(new HubError("delivery_failed", "the hub client is closed", false));
      }
      return new Promise((resolve, reject) => {
        const entry: Pending = {
          id: nextId,
          op,
          args,
          opId: requestOptions.opId,
          resend: requestOptions.resend === true,
          patient: requestOptions.patient === true,
          resolve,
          reject,
          sent: false,
          cancelWait: null,
        };
        nextId += 1;
        pending.set(entry.id, entry);
        if (status === "live") {
          sendRequest(entry);
        } else {
          armWait(entry);
        }
      });
    },
    subscribe(topic, handler) {
      topics.set(topic, handler);
      if (status === "live") {
        welcomed.add(topic);
        write({ t: "sub", ...subscription(topic, handler) });
      }
      return () => {
        if (topics.get(topic) !== handler) {
          return;
        }
        topics.delete(topic);
        if (welcomed.has(topic)) {
          write({ t: "unsub", topic });
        }
        welcomed.delete(topic);
      };
    },
    setFocus(next) {
      focused = next;
      sendFocus();
    },
    start() {
      if (!started) {
        started = true;
        connect();
      }
    },
    retryNow() {
      if (closed || !started || status !== "offline") {
        return;
      }
      cancelRetry?.();
      cancelRetry = null;
      attempt = 0;
      connect();
    },
    close() {
      if (closed) {
        return;
      }
      closed = true;
      cancelRetry?.();
      cancelRetry = null;
      const open = socket;
      dropSocket();
      open?.close(1000, "closed");
      for (const entry of pending.values()) {
        entry.cancelWait?.();
        entry.reject(new HubError("delivery_failed", "the hub client is closed", false));
      }
      pending.clear();
      setStatus("offline");
    },
  };
}
