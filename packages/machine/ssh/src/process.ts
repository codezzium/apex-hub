import type { ClientChannel } from "ssh2";
import { SshError } from "./errors";

export interface ProcessExit {
  readonly code: number | null;
  readonly signal: string | null;
  readonly lost: boolean;
}

export interface ExecResult extends ProcessExit {
  readonly stdout: string;
  readonly stderr: string;
}

export interface StreamHandlers {
  readonly onStdout?: (chunk: Uint8Array) => void;
  readonly onStderr?: (chunk: Uint8Array) => void;
  readonly hold?: () => Promise<unknown> | null;
}

export type SignalName = "TERM" | "KILL" | "INT" | "HUP" | "QUIT" | "USR1" | "USR2";

export interface RemoteProcess {
  readonly done: Promise<ProcessExit>;
  write(data: string | Uint8Array): Promise<void>;
  end(): void;
  signal(name: SignalName): void;
  kill(): Promise<ProcessExit>;
  resize(cols: number, rows: number): void;
}

export interface OpenedChannel {
  readonly channel: ClientChannel;
  exit: { code: number | null; signal: string | null } | null;
  closed: boolean;
}

export function captureChannel(channel: ClientChannel): OpenedChannel {
  const opened: OpenedChannel = { channel, exit: null, closed: false };
  channel.on("exit", (code: number | null, signal?: string) => {
    opened.exit = { code: code ?? null, signal: signal ?? null };
  });
  channel.once("close", () => {
    opened.closed = true;
  });
  return opened;
}

const END_GRACE_MS = 1000;
const PACE_BURST_MS = 100;
const PACE_SHARE = 0.5;
const PACE_LIGHT_MS = 1;
const PACE_MOST_MS = 1000;
const KILL_GRACE_MS = 3000;

function ended(stream: NodeJS.ReadableStream & { readableEnded?: boolean }): Promise<void> {
  if (stream.readableEnded === true) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    stream.once("end", () => resolve());
    stream.once("close", () => resolve());
  });
}

function isObject(value: unknown): value is object {
  return typeof value === "object" && value !== null;
}

export function sendSignal(channel: ClientChannel, name: string): boolean {
  if (channel.writable) {
    channel.signal(name);
    return true;
  }
  const client: unknown = Reflect.get(channel, "_client");
  const protocol: unknown = isObject(client) ? Reflect.get(client, "_protocol") : undefined;
  const send: unknown = isObject(protocol) ? Reflect.get(protocol, "signal") : undefined;
  const outgoing: unknown = Reflect.get(channel, "outgoing");
  const id: unknown = isObject(outgoing) ? Reflect.get(outgoing, "id") : undefined;
  const state: unknown = isObject(outgoing) ? Reflect.get(outgoing, "state") : undefined;
  if (typeof send === "function" && typeof id === "number" && (state === "open" || state === "eof")) {
    send.call(protocol, id, name);
    return true;
  }
  return false;
}

export class Pacer {
  private left = PACE_BURST_MS;
  private at: number;

  constructor(private readonly now: () => number = () => performance.now()) {
    this.at = now();
  }

  charge(spentMs: number): number {
    const now = this.now();
    this.left = Math.min(PACE_BURST_MS, this.left + (now - this.at) * PACE_SHARE) - spentMs;
    this.at = now;
    return this.left >= 0 || spentMs < PACE_LIGHT_MS ? 0 : Math.min(PACE_MOST_MS, -this.left / PACE_SHARE);
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function createRemoteProcess(
  opened: OpenedChannel,
  handlers: StreamHandlers,
  pty: boolean,
  release: () => void,
  pacer: Pacer = new Pacer(),
): RemoteProcess {
  const { channel } = opened;
  let finished = false;
  let inputEnded = false;
  const stop = (): void => {
    try {
      sendSignal(channel, "KILL");
    } catch {}
    try {
      channel.close();
    } catch {}
  };
  let broken = false;
  let settled = false;
  let resting: ReturnType<typeof setTimeout> | null = null;
  let held = false;
  let activeAt = performance.now();
  const pause = (): void => {
    channel.pause();
    channel.stderr.pause();
  };
  const goOn = (): void => {
    activeAt = performance.now();
    if (resting === null && !held) {
      channel.resume();
      channel.stderr.resume();
    }
  };
  const take = (handler: ((chunk: Uint8Array) => void) | undefined, chunk: Buffer): void => {
    if (broken || settled || handler === undefined) {
      return;
    }
    const started = performance.now();
    try {
      handler(chunk);
    } catch {
      broken = true;
      finish(true);
      stop();
      return;
    }
    activeAt = performance.now();
    const rest = pacer.charge(activeAt - started);
    if (rest > 0 && resting === null) {
      pause();
      resting = setTimeout(() => {
        resting = null;
        goOn();
      }, rest);
    }
    const until = held ? null : (handlers.hold?.() ?? null);
    if (until !== null) {
      held = true;
      pause();
      const letGo = (): void => {
        held = false;
        goOn();
      };
      void until.then(letGo, letGo);
    }
  };
  let settle: (exit: ProcessExit) => void = () => undefined;
  const done = new Promise<ProcessExit>((resolve) => {
    settle = resolve;
  });
  const finish = (lost: boolean): void => {
    if (settled) {
      return;
    }
    settled = true;
    finished = true;
    release();
    settle({ code: opened.exit?.code ?? null, signal: opened.exit?.signal ?? null, lost });
  };
  const closed = opened.closed
    ? Promise.resolve()
    : new Promise<void>((resolve) => channel.once("close", () => resolve()));
  void closed.then(() => {
    finished = true;
  });
  const drained = async (): Promise<void> => {
    let open = true;
    const read = Promise.all([ended(channel), ended(channel.stderr)]).then(() => {
      open = false;
    });
    while (open && (resting !== null || held || performance.now() - activeAt < END_GRACE_MS)) {
      await Promise.race([read, delay(END_GRACE_MS)]);
    }
  };
  void closed
    .then(() => {
      activeAt = performance.now();
      return drained();
    })
    .then(() => finish(opened.exit === null));
  channel.on("data", (chunk: Buffer) => take(handlers.onStdout, chunk));
  channel.stderr.on("data", (chunk: Buffer) => take(handlers.onStderr, chunk));

  const process: RemoteProcess = {
    done,
    async write(data) {
      if (finished || opened.closed) {
        throw new SshError("closed", "the remote process is gone");
      }
      if (inputEnded) {
        throw new SshError("invalid", "input was already closed");
      }
      if (channel.write(data)) {
        return;
      }
      await new Promise<void>((resolve, reject) => {
        const onDrain = (): void => {
          channel.off("close", onClose);
          resolve();
        };
        const onClose = (): void => {
          channel.off("drain", onDrain);
          reject(new SshError("closed", "the remote process is gone"));
        };
        channel.once("drain", onDrain);
        channel.once("close", onClose);
      });
    },
    end() {
      if (inputEnded || finished) {
        return;
      }
      inputEnded = true;
      try {
        channel.end();
      } catch {}
    },
    signal(name) {
      if (finished) {
        return;
      }
      try {
        sendSignal(channel, name);
      } catch {}
    },
    async kill() {
      process.signal("KILL");
      if (!finished) {
        try {
          channel.close();
        } catch {}
      }
      const result = await Promise.race([done, delay(KILL_GRACE_MS).then(() => null)]);
      if (result === null) {
        finish(true);
      }
      return done;
    },
    resize(cols, rows) {
      if (!pty) {
        throw new SshError("invalid", "only PTY channels can be resized");
      }
      if (!Number.isInteger(cols) || !Number.isInteger(rows) || cols < 1 || rows < 1) {
        throw new SshError("invalid", `invalid terminal size ${cols}x${rows}`);
      }
      if (!finished) {
        channel.setWindow(rows, cols, 0, 0);
      }
    },
  };
  return process;
}
