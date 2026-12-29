import {
  readTerminalTold,
  TERMINAL_INPUT_BYTES,
  type TerminalFit,
  type TerminalLook,
  type TerminalTold,
  terminalSocketPath,
} from "@apex-hub/protocol/terminals";

const RETRY_MS = [100, 500, 1000, 2000, 4000, 8000] as const;
const ACK_BYTES = 32 * 1024;
const ANSWER_MS = 4000;
const QUIET_MS = 15_000;

export interface LinePort {
  readonly binaryType: BinaryType;
  send(data: string | Uint8Array<ArrayBuffer>): void;
  close(): void;
}

export interface LineHandlers {
  open(): void;
  message(data: unknown): void;
  close(): void;
}

export type LineFactory = (path: string, handlers: LineHandlers) => LinePort;

export interface LineEvents {
  told(told: TerminalTold): void;
  output(data: Uint8Array, seen: () => void): void;
  linked(on: boolean): void;
}

export interface LineStart {
  readonly size: TerminalFit;
  readonly take: boolean;
  readonly look: TerminalLook;
}

export interface Line {
  readonly linked: boolean;
  type(text: string): void;
  typeBytes(bytes: Uint8Array): void;
  size(size: TerminalFit, take: boolean): void;
  look(look: TerminalLook): void;
  check(): void;
  close(): void;
}

export function browserLine(path: string, handlers: LineHandlers): LinePort {
  const socket = new WebSocket(`${location.origin.replace(/^http/, "ws")}${path}`);
  socket.binaryType = "arraybuffer";
  socket.onopen = () => handlers.open();
  socket.onmessage = (event) => handlers.message(event.data);
  socket.onclose = () => handlers.close();
  return {
    binaryType: "arraybuffer",
    send: (data) => socket.send(data),
    close: () => socket.close(1000),
  };
}

export function openLine(
  id: string,
  start: () => LineStart,
  events: LineEvents,
  connect: LineFactory = browserLine,
): Line {
  const encoder = new TextEncoder();
  let port: LinePort | null = null;
  let linked = false;
  let turn = 0;
  let tries = 0;
  let retry: ReturnType<typeof setTimeout> | null = null;
  let over = false;
  let seen = 0;
  let acked = 0;
  let waiting = 0;
  let heardAt = 0;
  let doubt: ReturnType<typeof setTimeout> | null = null;

  const say = (message: object): void => {
    if (linked) {
      port?.send(JSON.stringify(message));
    }
  };
  const mark = (on: boolean): void => {
    if (linked !== on) {
      linked = on;
      events.linked(on);
    }
  };
  const ack = (): void => {
    if (seen > acked && (waiting === 0 || seen - acked >= ACK_BYTES)) {
      acked = seen;
      say({ t: "ack", n: seen });
    }
  };
  const hear = (data: unknown, mine: number): void => {
    if (data instanceof ArrayBuffer) {
      const bytes = new Uint8Array(data);
      const { epoch } = state;
      waiting += 1;
      events.output(bytes, () => {
        if (mine === turn && epoch === state.epoch) {
          waiting -= 1;
          seen += bytes.length;
          ack();
        }
      });
      return;
    }
    const told = typeof data === "string" ? readTerminalTold(data) : null;
    if (told === null) {
      return;
    }
    if (told.t === "snap") {
      state.epoch += 1;
      seen = 0;
      acked = 0;
      waiting = 0;
    } else if (told.t === "end") {
      over = true;
      if (retry !== null) {
        clearTimeout(retry);
        retry = null;
      }
    }
    events.told(told);
  };
  const state = { epoch: 0 };

  const trust = (): void => {
    heardAt = performance.now();
    if (doubt !== null) {
      clearTimeout(doubt);
      doubt = null;
    }
  };
  const check = (): void => {
    if (port === null) {
      if (!over) {
        tries = 0;
        dial();
      }
      return;
    }
    if (linked && doubt === null) {
      say({ t: "ping" });
      doubt = setTimeout(() => {
        doubt = null;
        const dead = port;
        mark(false);
        dial();
        dead?.close();
      }, ANSWER_MS);
    }
  };
  const quiet = setInterval(() => {
    if (linked && document.visibilityState === "visible" && performance.now() - heardAt > QUIET_MS) {
      check();
    }
  }, QUIET_MS);

  const dial = (): void => {
    trust();
    if (retry !== null) {
      clearTimeout(retry);
      retry = null;
    }
    turn += 1;
    const mine = turn;
    const current = (work: () => void) => () => (mine === turn ? work() : undefined);
    port = connect(terminalSocketPath(id), {
      open: current(() => {
        linked = true;
        const { size, take, look } = start();
        say({ t: "hi", ...size, take, look });
        events.linked(true);
      }),
      message: (data) => {
        if (mine === turn) {
          tries = 0;
          trust();
          hear(data, mine);
        }
      },
      close: () => {
        if (mine !== turn) {
          return;
        }
        port = null;
        trust();
        mark(false);
        if (!over) {
          const wait = RETRY_MS[Math.min(tries, RETRY_MS.length - 1)] ?? 8000;
          tries += 1;
          retry = setTimeout(dial, wait);
        }
      },
    });
  };
  dial();

  const typeBytes = (bytes: Uint8Array): void => {
    if (!linked) {
      return;
    }
    for (let at = 0; at < bytes.length; at += TERMINAL_INPUT_BYTES) {
      port?.send(bytes.slice(at, at + TERMINAL_INPUT_BYTES));
    }
    if (performance.now() - heardAt > ANSWER_MS) {
      check();
    }
  };

  return {
    get linked() {
      return linked;
    },
    type: (text) => typeBytes(encoder.encode(text)),
    typeBytes,
    size: (size, take) => say({ t: "size", ...size, take }),
    look: (look) => say({ t: "look", look }),
    check,
    close() {
      over = true;
      turn += 1;
      trust();
      clearInterval(quiet);
      if (retry !== null) {
        clearTimeout(retry);
      }
      port?.close();
      port = null;
      linked = false;
    },
  };
}
