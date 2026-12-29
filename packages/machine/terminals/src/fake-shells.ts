import { relayTransport, type Transport } from "@apex-hub/machine-ssh";
import { FrameReader, frame } from "./frames";

const FOR_TERMINALS = /\/terminals\/|holder\.py/;

export function withShell(machine: Transport, shell: Transport): Transport {
  return relayTransport(() => machine, {
    stream: (command, handlers, options) =>
      (FOR_TERMINALS.test(command ?? "") ? shell : machine).stream(command, handlers, options),
    exec: (command, options) => (FOR_TERMINALS.test(command) ? shell : machine).exec(command, options),
  });
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const PROMPT = "\x1b[1;32mdev@dev-box\x1b[m:\x1b[1;34m~/projects/shop\x1b[m$ ";
const FILES = "\x1b[1;34mapp\x1b[m  \x1b[1;34mtests\x1b[m  README.md  package.json  \x1b[1;32mrun.sh\x1b[m";

interface FakeShell {
  size: { cols: number; rows: number };
  record: Uint8Array[];
  line: string;
  program: "full" | "sleep" | "flood" | null;
  presses: number;
  flood: ReturnType<typeof setInterval> | null;
  tell: ((bytes: Uint8Array) => void) | null;
  over: ((code: number) => void) | null;
}

const wordsOf = (command: string): string[] =>
  [...command.slice(command.indexOf(" apex '")).matchAll(/'((?:[^'\\]|'\\'')*)'/g)].map(
    (found) => found[1] ?? "",
  );

export function fakeShells(): Transport {
  const shells = new Map<string, FakeShell>();
  const say = (shell: FakeShell, text: string): void => {
    const bytes = encoder.encode(text);
    shell.record.push(bytes);
    shell.tell?.(frame("o", bytes));
  };
  const inform = (shell: FakeShell): void => {
    const name = shell.program === null ? "bash" : shell.program === "full" ? "htop" : shell.program;
    shell.tell?.(
      frame("n", JSON.stringify({ busy: shell.program !== null, name, cwd: "/home/dev/projects/shop" })),
    );
  };
  const drawFull = (shell: FakeShell, last: string): void => {
    const { cols, rows } = shell.size;
    const lines = Array.from({ length: rows }, (_, row) => {
      const text =
        row === 0
          ? ` htop  ${cols}x${rows}  keys ${shell.presses}  last ${last} `
          : row === rows - 1
            ? " F1Help  F5Tree  F9Kill  F10Quit "
            : ` ${1000 + row} dev   20   0  ${(row * 37) % 97}.${row % 10}%  node server ${row}`;
      return `\x1b[${row + 1};1H${row === 0 || row === rows - 1 ? "\x1b[30;42m" : row === 3 ? "\x1b[30;46m" : ""}${text
        .slice(0, cols)
        .padEnd(cols)}\x1b[m`;
    });
    say(shell, lines.join(""));
  };
  const quit = (shell: FakeShell): void => {
    if (shell.flood !== null) {
      clearInterval(shell.flood);
      shell.flood = null;
    }
    if (shell.program === "full") {
      say(shell, "\x1b[?1l\x1b>\x1b[?25h\x1b[?1049l");
    }
    shell.program = null;
    inform(shell);
    say(shell, PROMPT);
  };
  const run = (shell: FakeShell, line: string): void => {
    const [name = "", ...rest] = line.trim().split(/\s+/);
    if (name === "exit") {
      say(shell, "logout\r\n");
      shell.tell?.(frame("x", JSON.stringify({ code: 0 })));
      shell.over?.(0);
      return;
    }
    if (name === "htop" || name === "full") {
      shell.program = "full";
      inform(shell);
      say(shell, "\x1b[?1049h\x1b[?1h\x1b=\x1b[?25l\x1b[2J");
      drawFull(shell, "-");
      return;
    }
    if (name === "sleep") {
      shell.program = "sleep";
      inform(shell);
      return;
    }
    if (name === "yes") {
      shell.program = "flood";
      inform(shell);
      shell.flood = setInterval(() => say(shell, "y ışık 0123456789\r\n".repeat(200)), 10);
      return;
    }
    const answers: Readonly<Record<string, string>> = {
      ls: FILES,
      pwd: "/home/dev/projects/shop",
      colors: Array.from(
        { length: 16 },
        (_, at) => `\x1b[${at < 8 ? 30 + at : 82 + at}m renk ${at} \x1b[m`,
      ).join(""),
      box: "┌──────┬──────┐\r\n│ ışık │ ğüşç │\r\n├──────┼──────┤\r\n│ ████ │ ▒▒▒▒ │\r\n└──────┴──────┘",
      link: "http://127.0.0.1:8090/page  https://example.com/a?b=1",
    };
    const known =
      name === "echo"
        ? rest.join(" ")
        : name === "seq"
          ? Array.from({ length: Number(rest[0] ?? 1) }, (_, at) => at + 1).join("\r\n")
          : answers[name];
    say(shell, `${name === "" ? "" : `${known ?? `bash: ${name}: command not found`}\r\n`}${PROMPT}`);
  };
  const typed = (shell: FakeShell, text: string): void => {
    if (shell.program === "full") {
      if (text === "q" || text === "\x1b[21~" || text === "\x03") {
        quit(shell);
        return;
      }
      shell.presses += 1;
      drawFull(shell, JSON.stringify(text));
      return;
    }
    if (shell.program !== null) {
      if (text.includes("\x03")) {
        say(shell, "^C\r\n");
        quit(shell);
      }
      return;
    }
    if (text.startsWith("\x1b")) {
      return;
    }
    for (const char of text) {
      if (char === "\r") {
        const { line } = shell;
        shell.line = "";
        say(shell, "\r\n");
        run(shell, line);
      } else if (char === "\x7f") {
        if (shell.line !== "") {
          shell.line = [...shell.line].slice(0, -1).join("");
          say(shell, "\b \b");
        }
      } else if (char === "\x03") {
        shell.line = "";
        say(shell, `^C\r\n${PROMPT}`);
      } else if (char >= " ") {
        shell.line += char;
        say(shell, char);
      }
    }
  };
  const make = (cols: number, rows: number): FakeShell => ({
    size: { cols, rows },
    record: [],
    line: "",
    program: null,
    presses: 0,
    flood: null,
    tell: null,
    over: null,
  });
  const nothing = { code: 0, signal: null, lost: false } as const;
  const transport: Transport = {
    state: "ready",
    connect: async () => undefined,
    close: async () => undefined,
    onUp: () => () => undefined,
    onDown: () => () => undefined,
    forward: () => Promise.reject(new Error("no ports here")),
    sftp: () => Promise.reject(new Error("no files here")),
    exec: async (command) => {
      const [, id = ""] = wordsOf(command);
      shells.delete(id);
      return { ...nothing, stdout: "", stderr: "" };
    },
    async stream(command, handlers) {
      const words = wordsOf(command ?? "");
      const starts = (command ?? "").includes('holder.py" start');
      const [, id = "", folder = "", cols = "80", rows = "24"] = words;
      let shell = shells.get(id);
      let end: (exit: { code: number | null; signal: null; lost: boolean }) => void = () => undefined;
      const done = new Promise<{ code: number | null; signal: null; lost: boolean }>((resolve) => {
        end = resolve;
      });
      if (starts && folder.includes("missing")) {
        end({ ...nothing, code: 91 });
      } else if (shell === undefined && !starts) {
        end({ ...nothing, code: 68 });
      } else if (shell === undefined) {
        shell = make(Number(cols), Number(rows));
        shells.set(id, shell);
        shell.record.push(encoder.encode(PROMPT));
      }
      const mine = shell;
      if (mine !== undefined) {
        mine.tell = (bytes) => handlers.onStdout?.(bytes);
        mine.over = (code) => {
          shells.delete(id);
          setTimeout(() => end({ ...nothing, code }), 5);
        };
      }
      const reader = new FrameReader((kind, body) => {
        if (mine === undefined) {
          return;
        }
        const text = decoder.decode(body);
        if (kind === "h") {
          const from = Number(text);
          const all = Buffer.concat(mine.record);
          const hello = { gap: false, from, end: all.length, ...mine.size };
          mine.tell?.(frame("h", JSON.stringify(hello)));
          mine.tell?.(frame("o", all.subarray(from)));
          inform(mine);
        } else if (kind === "i") {
          typed(mine, text);
        } else if (kind === "s") {
          const [nextCols = 80, nextRows = 24] = text.split(" ").map(Number);
          if (nextCols !== mine.size.cols || nextRows !== mine.size.rows) {
            mine.size = { cols: nextCols, rows: nextRows };
            mine.tell?.(frame("s", text));
            if (mine.program === "full") {
              drawFull(mine, "resize");
            }
          }
        } else if (kind === "k") {
          if (mine.flood !== null) {
            clearInterval(mine.flood);
          }
          mine.tell?.(frame("x", JSON.stringify({ code: 0 })));
          mine.over?.(0);
        }
      });
      return {
        done,
        write: async (data) => reader.push(typeof data === "string" ? encoder.encode(data) : data),
        end: () => undefined,
        signal: () => undefined,
        async kill() {
          end({ code: null, signal: null, lost: true });
          return done;
        },
        resize: () => undefined,
      };
    },
  };
  return transport;
}
