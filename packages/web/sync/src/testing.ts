import type { SocketFactory, SocketHandlers, SocketPort, Timers } from "./client";

export class FakeSocket implements SocketPort {
  readonly sent: Record<string, unknown>[] = [];
  closed: { readonly code: number | undefined; readonly reason: string | undefined } | null = null;

  constructor(
    readonly url: string,
    private readonly handlers: SocketHandlers,
  ) {}

  send(text: string): void {
    const value: unknown = JSON.parse(text);
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      throw new Error(`the client sent a non-object frame: ${text}`);
    }
    this.sent.push({ ...value });
  }

  close(code?: number, reason?: string): void {
    this.closed = { code, reason };
  }

  open(): void {
    this.handlers.open();
  }

  receive(frame: object): void {
    this.handlers.message(JSON.stringify(frame));
  }

  drop(code = 1006): void {
    this.handlers.close(code, "");
  }

  frames(type: string): Record<string, unknown>[] {
    return this.sent.filter((frame) => frame.t === type);
  }
}

export class FakeNet {
  readonly sockets: FakeSocket[] = [];

  readonly factory: SocketFactory = (url, handlers) => {
    const socket = new FakeSocket(url, handlers);
    this.sockets.push(socket);
    return socket;
  };

  get last(): FakeSocket {
    const socket = this.sockets.at(-1);
    if (socket === undefined) {
      throw new Error("no socket was opened");
    }
    return socket;
  }
}

export class FakeTimers implements Timers {
  private readonly queue: { readonly ms: number; readonly run: () => void; cancelled: boolean }[] = [];

  after(ms: number, callback: () => void): () => void {
    const entry = { ms, run: callback, cancelled: false };
    this.queue.push(entry);
    return () => {
      entry.cancelled = true;
    };
  }

  get waiting(): readonly number[] {
    return this.queue.filter((entry) => !entry.cancelled).map((entry) => entry.ms);
  }

  fire(ms?: number): void {
    const due = this.queue.filter((entry) => !entry.cancelled && (ms === undefined || entry.ms === ms));
    for (const entry of due) {
      this.queue.splice(this.queue.indexOf(entry), 1);
      entry.run();
    }
  }
}

export function welcome(heads: Record<string, number> = {}, bootId = "b1"): object {
  return { t: "welcome", proto: 1, bootId, me: { realm: "user", id: "u1", locale: "tr" }, heads };
}
