import { randomBytes } from "node:crypto";
import { readTerminalTold } from "@apex-hub/protocol/terminals";
import { memoryLogger } from "@apex-hub/server-kernel";
import { createTerminals, type KeptRow, type Terminals } from "@apex-hub/server-terminals";
import { Unicode11Addon } from "@xterm/addon-unicode11";
import { type ITerminalAddon, Terminal } from "@xterm/headless";
import { labMachine } from "./hub";

type Size = readonly [cols: number, rows: number];

const FIRST: Size = [80, 24];
const WIDE: Size = [178, 40];
const SMALL: Size = [110, 30];
const LOOK = { dark: true, foreground: "#e5e5e5", background: "#0a0a0a", cursor: "#fafafa" };
const [UP, DOWN, F9, ESC, TAB] = ["\x1b[A", "\x1b[B", "\x1b[20~", "\x1b", "\t"];
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const PROGRAMS: readonly { readonly run: string; readonly keys: readonly string[] }[] = [
  { run: "htop -d 100", keys: [DOWN, DOWN] },
  { run: "top -d 60", keys: ["c"] },
  { run: "mc -x", keys: [DOWN, F9, DOWN] },
  { run: "vim -u NONE -N -n -c 'set ttm=20 noro' /etc/services", keys: ["\x06", "iışık ", ESC] },
  { run: "nano /etc/services", keys: ["\x16", DOWN, "ğ"] },
  { run: "less -N /etc/services", keys: [" ", DOWN] },
  { run: "whiptail --menu Pick 18 60 6 a one b two c three", keys: [DOWN] },
  { run: "dialog --checklist Pick 18 60 6 a one off b two on c three off", keys: [DOWN, " "] },
  { run: "tmux -L replay new-session 'seq 100; sh'", keys: ["\x02%", "seq 30\r"] },
  { run: "seq 500 | fzf --height 50%", keys: ["4", UP] },
  { run: "emacs -nw -Q /etc/services", keys: [DOWN, "\x16"] },
  { run: "man bash", keys: [" ", DOWN] },
  { run: "python3 -q", keys: ["for i in range(60): print(i, '─' * 90)\r\r"] },
  { run: "node", keys: ["Array.from({length: 200}, (_, i) => i)\r", "[1,2].", TAB] },
  { run: "ls -la --color=always /usr/bin | head -200", keys: ["echo son", UP, UP] },
];

class Window {
  readonly term: Terminal;
  private readonly socket;

  constructor(
    terminals: Terminals,
    id: string,
    private fit: Size,
  ) {
    const [cols, rows] = fit;
    this.term = new Terminal({ cols, rows, scrollback: 3000, allowProposedApi: true });
    this.term.loadAddon(new Unicode11Addon() as unknown as ITerminalAddon);
    this.term.unicode.activeVersion = "11";
    this.socket = terminals.socket("me", id);
    this.socket.open({ send: (data) => this.hear(data), close: () => undefined });
    this.say({ t: "hi", cols, rows, take: true, look: LOOK });
  }

  private seen = 0;

  private hear(data: string | Uint8Array): void {
    if (typeof data !== "string") {
      this.term.write(data.slice(), () => {
        this.seen += data.length;
        this.say({ t: "ack", n: this.seen });
      });
      return;
    }
    const told = readTerminalTold(data);
    if (told?.t === "snap") {
      this.seen = 0;
      this.term.resize(told.cols, told.rows);
      this.term.write(`\x1bc${told.data}`, () => this.term.resize(...this.fit));
    }
  }

  private say(message: object): void {
    this.socket.message(JSON.stringify(message));
  }

  type(text: string): void {
    this.socket.message(new TextEncoder().encode(text));
  }

  size(fit: Size): void {
    const [cols, rows] = fit;
    this.fit = fit;
    this.term.resize(cols, rows);
    this.say({ t: "size", cols, rows, take: true });
  }

  leave(): void {
    this.socket.close(1001, "");
  }

  look(): string[] {
    const { active } = this.term.buffer;
    const lines = Array.from({ length: this.term.rows }, (_, row) => {
      const line = active.getLine(active.baseY + row);
      let [words, paint, last] = ["", "", ""];
      for (let at = 0; at < this.term.cols; at += 1) {
        const cell = line?.getCell(at);
        const now = `${cell?.getFgColor()},${cell?.getBgColor()},${cell?.isInverse()},${cell?.isBold()}`;
        words += cell?.getWidth() === 0 ? "" : cell?.getChars() || " ";
        if (now !== last && (cell?.getChars() || cell?.getBgColor() !== -1)) {
          paint += ` ${at}:${now}`;
          last = now;
        }
      }
      return `${words.trimEnd()}\t${paint}`;
    });
    return [...lines, active.type, `${active.cursorX},${active.cursorY}`, JSON.stringify(this.term.modes)];
  }

  async still(): Promise<string[]> {
    let last = this.look();
    for (let quiet = 0, tries = 0; quiet < 5 && tries < 100; tries += 1) {
      await sleep(80);
      const now = this.look();
      quiet = now.join("\n") === last.join("\n") ? quiet + 1 : 0;
      last = now;
    }
    return last;
  }
}

const connection = await labMachine();
const only = process.argv[2];
const kept: KeptRow[] = [];
const drop = (id: string): void => {
  kept.splice(0, kept.length, ...kept.filter((row) => row.id !== id));
};
const hub = (): Terminals =>
  createTerminals({
    hubId: "replay-lab",
    store: {
      all: () => [...kept],
      add: (row) => void kept.push({ ...row, usedAt: row.createdAt, closedAt: null }),
      used: () => undefined,
      closed: drop,
      drop,
    },
    now: () => Date.now(),
    log: memoryLogger(),
    transport: () => connection,
    holds: () => true,
    machineName: () => "m1",
    refusal: (_grant, error) => {
      throw error;
    },
  });
let terminals = hub();
let bad = 0;

for (const { run, keys } of PROGRAMS.filter(({ run }) => only === undefined || run.startsWith(only))) {
  const id = `t_${randomBytes(6).toString("hex")}`;
  await terminals.open("me", id, { grantId: "g1", cwd: "~" }, { cols: FIRST[0], rows: FIRST[1] });
  let window = new Window(terminals, id, WIDE);
  await window.still();
  window.type(`${run}\r`);
  await window.still();
  const wrong: string[] = [];
  const again = async (when: string, size: Size): Promise<void> => {
    const before = await window.still();
    window.leave();
    await terminals.stop();
    terminals = hub();
    await terminals.start();
    window = new Window(terminals, id, size);
    const after = await window.still();
    const at = before.findIndex((line, row) => line !== after[row]);
    if (at >= 0) {
      wrong.push(`${when}, row ${at}\n  was ${before[at]}\n  now ${after[at]}`);
    }
  };
  await again("at once", WIDE);
  for (const key of keys) {
    window.type(key);
    await sleep(120);
  }
  await again("after keys", WIDE);
  window.size(SMALL);
  await again("in a new size", SMALL);
  window.type(keys[0] ?? "");
  await again("after a key in the new size", SMALL);
  console.log(`${run}: ${wrong.length === 0 ? "the same after every restart" : `BAD ${wrong.join("\n")}`}`);
  bad += wrong.length === 0 ? 0 : 1;
  await terminals.close("me", id, true);
}
await terminals.stop();
await connection.close();
process.exit(bad === 0 ? 0 : 1);
