import { EXIT, isSafeId, remoteCommand } from "@apex-hub/machine-scripts";
import type { RemoteProcess, Transport } from "@apex-hub/machine-ssh";
import { FrameReader, frame } from "./frames";
import HOLDER from "./holder.py" with { type: "text" };

export interface TerminalSize {
  readonly cols: number;
  readonly rows: number;
}

export interface ShellInfo {
  readonly busy: boolean;
  readonly name: string | null;
  readonly cwd: string | null;
}

export interface ShellHello extends TerminalSize {
  readonly gap: boolean;
  readonly from: number;
  readonly end: number;
}

export interface ShellEvents {
  hello(hello: ShellHello): void;
  modes(sequence: Uint8Array): void;
  output(data: Uint8Array, mark: number): void;
  size(size: TerminalSize): void;
  info(info: ShellInfo): void;
}

export type ShellEnd =
  | { readonly kind: "exited"; readonly code: number | null }
  | { readonly kind: "gone" }
  | { readonly kind: "lost" };

export interface Shell {
  readonly kept: boolean;
  readonly done: Promise<ShellEnd>;
  write(data: Uint8Array): void;
  resize(size: TerminalSize): void;
  taken(mark: number): void;
  redraw(): void;
  close(): void;
  leave(): Promise<void>;
}

export interface ShellPlace {
  readonly id: string;
  readonly cwd: string;
}

export type ShellErrorCode = "folder" | "no_python" | "gone" | "failed";

export class ShellError extends Error {
  readonly code: ShellErrorCode;

  constructor(code: ShellErrorCode, message: string) {
    super(message);
    this.name = "ShellError";
    this.code = code;
  }
}

const ACK_BYTES = 32 * 1024;
const DIRECT_FLIGHT_BYTES = 256 * 1024;
const HELLO_WAIT_MS = 30_000;
const END_WAIT_MS = 15_000;
const FIRST_WORD_MS = 3000;
const LEAST = { cols: 2, rows: 1 } as const;
const MOST = { cols: 1000, rows: 500 } as const;

const PLACE = `case $1 in "~") w=$HOME ;; "~/"*) w=$HOME/\${1#"~/"} ;; /*) w=$1 ;; *) exit ${EXIT.badArguments} ;; esac
cd -- "$w" 2>/dev/null || exit ${EXIT.cwdFailed}`;

const HELD = `m=$(umask)
set -u
umask 077
h="$HOME/.local/state/apex-hub/$1"
d="$h/terminals/$2"
alive() {
  [ -S "$d/s" ] || return 1
  p=$(cat "$d/pid" 2>/dev/null)
  [ -n "$p" ] && kill -0 "$p" 2>/dev/null && tr '\\000' ' ' <"/proc/$p/cmdline" 2>/dev/null | grep -q -- "$2"
}`;

const START_SCRIPT = `${HELD}
alive "$@" && exec python3 -IS "$d/holder.py" attach "$d"
python3 -IS -c 'import fcntl, pty, pwd, termios' 2>/dev/null || exit ${EXIT.missingTools}
c=$4 r=$5 o=$6
set -- "$3"
${PLACE}
w=$(pwd)
rm -rf -- "$d"
mkdir -p -- "$h/terminals" && chmod 700 -- "$h" "$h/terminals" && mkdir -m 700 -- "$d" || exit ${EXIT.setupFailed}
printf '%s' "$o" >"$d/holder.py" || exit ${EXIT.setupFailed}
exec python3 -IS "$d/holder.py" start "$d" "$w" "$c" "$r" "$m"`;

const ATTACH_SCRIPT = `${HELD}
alive "$@" && exec python3 -IS "$d/holder.py" attach "$d"
rm -rf -- "$d"
exit ${EXIT.notRunning}`;

const END_SCRIPT = `${HELD}
if alive "$@"; then
  kill -TERM "$p" 2>/dev/null
  i=0
  while kill -0 "$p" 2>/dev/null && [ "$i" -lt 80 ]; do i=$((i+1)); sleep 0.1; done
  kill -0 "$p" 2>/dev/null && exit ${EXIT.stillRunning}
fi
rm -rf -- "$d"
exit 0`;

const DIRECT_SCRIPT = `${PLACE}
stty iutf8 2>/dev/null
[ -n "\${LC_ALL:-}\${LC_CTYPE:-}\${LANG:-}" ] || { LC_CTYPE=C.UTF-8; export LC_CTYPE; }
COLORTERM=truecolor CHERE_INVOKING=1 MSYS2_PATH_TYPE=inherit
export COLORTERM CHERE_INVOKING MSYS2_PATH_TYPE
exec "\${SHELL:-/bin/sh}" -l`;

const text = new TextDecoder();

function sized({ cols, rows }: TerminalSize): TerminalSize {
  const fit = (value: number, least: number, most: number): number =>
    Math.min(most, Math.max(least, Math.trunc(Number.isFinite(value) ? value : least)));
  return { cols: fit(cols, LEAST.cols, MOST.cols), rows: fit(rows, LEAST.rows, MOST.rows) };
}

function checked(hubId: string, id: string): void {
  if (!isSafeId(hubId) || !isSafeId(id)) {
    throw new ShellError("failed", "invalid terminal id");
  }
}

const field = (value: unknown, name: string): unknown =>
  typeof value === "object" && value !== null ? Reflect.get(value, name) : undefined;
const numberIn = (value: unknown, name: string): number => {
  const found = field(value, name);
  return typeof found === "number" ? found : 0;
};
const wordIn = (value: unknown, name: string): string | null => {
  const found = field(value, name);
  return typeof found === "string" && found !== "" ? found : null;
};

function failureOf(code: number | null, told: string): ShellError {
  const detail = told.trim().slice(0, 300);
  switch (code) {
    case EXIT.cwdFailed:
      return new ShellError("folder", "the folder cannot be opened");
    case EXIT.missingTools:
      return new ShellError("no_python", "python3 is missing");
    case EXIT.notRunning:
      return new ShellError("gone", "the terminal is not running");
    default:
      return new ShellError(
        "failed",
        `the terminal did not start (exit ${code ?? "lost"})${detail === "" ? "" : `: ${detail}`}`,
      );
  }
}

async function held(
  transport: Transport,
  command: string,
  offset: number,
  events: ShellEvents,
): Promise<Shell> {
  let acked = 0;
  let ended: ShellEnd | null = null;
  let told = "";
  let greeted = (): void => undefined;
  const hello = new Promise<void>((resolve) => {
    greeted = resolve;
  });
  const reader = new FrameReader((kind, body, mark) => {
    switch (kind) {
      case "o":
        events.output(body, mark);
        return;
      case "m":
        events.modes(body);
        return;
      case "s": {
        const [cols = 0, rows = 0] = text.decode(body).split(" ").map(Number);
        events.size({ cols, rows });
        return;
      }
      case "h": {
        const value: unknown = JSON.parse(text.decode(body));
        events.hello({
          gap: field(value, "gap") === true,
          from: numberIn(value, "from"),
          end: numberIn(value, "end"),
          cols: numberIn(value, "cols"),
          rows: numberIn(value, "rows"),
        });
        greeted();
        return;
      }
      case "n": {
        const value: unknown = JSON.parse(text.decode(body));
        events.info({
          busy: field(value, "busy") === true,
          name: wordIn(value, "name"),
          cwd: wordIn(value, "cwd"),
        });
        return;
      }
      case "x": {
        const code = field(JSON.parse(text.decode(body)), "code");
        ended = { kind: "exited", code: typeof code === "number" ? code : null };
        return;
      }
    }
  });
  const process: RemoteProcess = await transport.stream(command, {
    onStdout: (chunk) => reader.push(chunk),
    onStderr: (chunk) => {
      told = `${told}${text.decode(chunk)}`.slice(-1000);
    },
  });
  const send = (bytes: Uint8Array): void => {
    process.write(bytes).catch(() => undefined);
  };
  send(frame("h", String(offset)));
  let failure: ShellError | null = null;
  const done = process.done.then((exit): ShellEnd => {
    failure = failureOf(exit.lost ? null : exit.code, told);
    return ended ?? (failure.code === "gone" ? { kind: "gone" } : { kind: "lost" });
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<"late">((resolve) => {
    timer = setTimeout(() => resolve("late"), HELLO_WAIT_MS);
  });
  const first = await Promise.race([hello, done, late]);
  clearTimeout(timer);
  if (first !== undefined) {
    void process.kill();
    throw failure ?? new ShellError("failed", "the terminal did not answer in time");
  }
  return {
    kept: true,
    done,
    write(data) {
      if (data.length > 0) {
        send(frame("i", data));
      }
    },
    resize(size) {
      const { cols, rows } = sized(size);
      send(frame("s", `${cols} ${rows}`));
    },
    taken(mark) {
      if (mark - acked >= ACK_BYTES) {
        acked = mark;
        send(frame("a", String(mark)));
      }
    },
    redraw: () => send(frame("r")),
    close: () => send(frame("k")),
    async leave() {
      await process.kill();
    },
  };
}

export function startShell(
  transport: Transport,
  hubId: string,
  place: ShellPlace,
  size: TerminalSize,
  events: ShellEvents,
): Promise<Shell> {
  checked(hubId, place.id);
  const { cols, rows } = sized(size);
  const words = [hubId, place.id, place.cwd, String(cols), String(rows), HOLDER];
  return held(transport, remoteCommand(START_SCRIPT, words), 0, events);
}

export function attachShell(
  transport: Transport,
  hubId: string,
  id: string,
  offset: number,
  events: ShellEvents,
): Promise<Shell> {
  checked(hubId, id);
  return held(transport, remoteCommand(ATTACH_SCRIPT, [hubId, id]), offset, events);
}

export async function endShell(transport: Transport, hubId: string, id: string): Promise<boolean> {
  checked(hubId, id);
  const result = await transport.exec(remoteCommand(END_SCRIPT, [hubId, id]), {
    timeoutMs: END_WAIT_MS,
    maxOutputBytes: 4096,
  });
  return result.code === 0;
}

export async function directShell(
  transport: Transport,
  cwd: string,
  size: TerminalSize,
  events: ShellEvents,
): Promise<Shell> {
  const first = sized(size);
  let received = 0;
  let acked = 0;
  let waiting: (() => void) | null = null;
  let closing = false;
  let spoke = (): void => undefined;
  const firstWord = new Promise<null>((resolve) => {
    spoke = () => resolve(null);
  });
  const process = await transport.stream(
    remoteCommand(DIRECT_SCRIPT, [cwd]),
    {
      onStdout: (chunk) => {
        spoke();
        received += chunk.length;
        events.output(chunk, received);
      },
      hold: () =>
        received - acked <= DIRECT_FLIGHT_BYTES
          ? null
          : new Promise<void>((resolve) => {
              waiting = resolve;
            }),
    },
    { pty: { ...first, term: "xterm-256color" } },
  );
  events.hello({ ...first, gap: false, from: 0, end: 0 });
  const done = process.done.then((exit): ShellEnd => {
    if (exit.lost && !closing) {
      return { kind: "lost" };
    }
    return { kind: "exited", code: exit.code };
  });
  const timer = setTimeout(spoke, FIRST_WORD_MS);
  const over = await Promise.race([process.done, firstWord]);
  clearTimeout(timer);
  if (over?.code === EXIT.cwdFailed) {
    throw failureOf(over.code, "");
  }
  return {
    kept: false,
    done,
    write(data) {
      if (data.length > 0) {
        process.write(data).catch(() => undefined);
      }
    },
    resize(size) {
      const next = sized(size);
      process.resize(next.cols, next.rows);
      events.size(next);
    },
    taken(mark) {
      acked = Math.max(acked, mark);
      if (received - acked <= DIRECT_FLIGHT_BYTES / 2) {
        waiting?.();
        waiting = null;
      }
    },
    redraw() {
      return undefined;
    },
    close() {
      closing = true;
      process.signal("HUP");
      void process.kill();
    },
    async leave() {
      closing = true;
      await process.kill();
    },
  };
}
