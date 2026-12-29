import { readTerminalTold } from "@apex-hub/protocol/terminals";
import { Unicode11Addon } from "@xterm/addon-unicode11";
import { type ITerminalAddon, Terminal } from "@xterm/headless";
import { LAB_PORT } from "./hub";

const LOOK = { dark: true, foreground: "#e5e5e5", background: "#0a0a0a", cursor: "#fafafa" };

export class Watcher {
  readonly term = new Terminal({ cols: 80, rows: 24, scrollback: 5000, allowProposedApi: true });
  ended = false;
  cwd = "";
  name: string | null = null;
  busy = false;
  private seen = 0;
  private turn = 0;
  private readonly socket: WebSocket;

  constructor(id: string) {
    this.term.loadAddon(new Unicode11Addon() as unknown as ITerminalAddon);
    this.term.unicode.activeVersion = "11";
    this.socket = Reflect.construct(WebSocket, [
      `ws://127.0.0.1:${LAB_PORT}/ws/terminals/${id}`,
      { headers: { origin: `http://127.0.0.1:${LAB_PORT}` } },
    ]);
    this.socket.binaryType = "arraybuffer";
    this.socket.onopen = () =>
      this.socket.send(JSON.stringify({ t: "hi", cols: 80, rows: 24, take: false, look: LOOK }));
    this.socket.onmessage = ({ data }) => this.hear(data);
  }

  get text(): string {
    const { active } = this.term.buffer;
    return Array.from({ length: active.length }, (_, at) => active.getLine(at)?.translateToString(true) ?? "")
      .join("\n")
      .trimEnd();
  }

  get screen(): string {
    const { active } = this.term.buffer;
    return Array.from(
      { length: this.term.rows },
      (_, at) => active.getLine(active.baseY + at)?.translateToString(true) ?? "",
    ).join("\n");
  }

  get full(): boolean {
    return this.term.buffer.active.type === "alternate";
  }

  async until(met: (watcher: Watcher) => boolean, waitMs = 4000): Promise<boolean> {
    const last = performance.now() + waitMs;
    while (!met(this)) {
      if (performance.now() > last) {
        return false;
      }
      await new Promise((resolve) => setTimeout(resolve, 15));
    }
    return true;
  }

  close(): void {
    this.socket.close();
  }

  private hear(data: unknown): void {
    if (data instanceof ArrayBuffer) {
      const { turn } = this;
      this.term.write(new Uint8Array(data), () => {
        if (turn === this.turn) {
          this.seen += data.byteLength;
          this.socket.send(JSON.stringify({ t: "ack", n: this.seen }));
        }
      });
      return;
    }
    const told = typeof data === "string" ? readTerminalTold(data) : null;
    if (told?.t === "snap") {
      this.turn += 1;
      this.seen = 0;
      this.term.write("", () => {
        this.term.reset();
        this.term.resize(told.cols, told.rows);
      });
      this.term.write(told.data);
    } else if (told?.t === "size") {
      this.term.write("", () => this.term.resize(told.cols, told.rows));
    } else if (told?.t === "info") {
      this.cwd = told.cwd;
      this.name = told.name;
      this.busy = told.busy;
    } else if (told?.t === "end") {
      this.ended = true;
    }
  }
}
