import {
  readTerminalSay,
  TERMINAL_INPUT_BYTES,
  type TerminalFit,
  type TerminalLook,
  type TerminalTold,
} from "@apex-hub/protocol/terminals";
import type { HostLink, HostSocket } from "@apex-hub/server-kernel";

export const LAG_BYTES = 1024 * 1024;
export const STALL_MS = 3000;
const WAITING_BYTES = 4 * LAG_BYTES;

export interface ViewerHost {
  joined(viewer: Viewer, look: TerminalLook): void;
  sized(viewer: Viewer, take: boolean): void;
  looked(look: TerminalLook): void;
  typed(viewer: Viewer, data: Uint8Array): void;
  moved(viewer: Viewer): void;
  left(viewer: Viewer): void;
}

type ViewerState = "new" | "waiting" | "live" | "lagging" | "gone";

export class Viewer implements HostSocket {
  state: ViewerState = "new";
  size: TerminalFit | null = null;
  usedAt = 0;
  acked = 0;
  private sent = 0;
  private base = 0;
  private turn = 0;
  private movedAt = 0;
  private held: { readonly data: Uint8Array; readonly pos: number }[] = [];
  private heldBytes = 0;
  private link: HostLink | null = null;

  constructor(
    private readonly host: ViewerHost,
    private readonly now: () => number,
  ) {}

  open(link: HostLink): void {
    this.link = link;
  }

  message(data: string | Uint8Array): void {
    if (this.state === "gone") {
      return;
    }
    if (typeof data !== "string") {
      if (this.state === "new" || data.length > TERMINAL_INPUT_BYTES) {
        this.drop(1008, "bad input");
      } else {
        this.usedAt = this.now();
        this.host.typed(this, data);
      }
      return;
    }
    const said = readTerminalSay(data);
    if (said === null || (said.t === "hi") !== (this.state === "new")) {
      this.drop(1008, "bad frame");
      return;
    }
    switch (said.t) {
      case "hi":
        this.size = { cols: said.cols, rows: said.rows };
        this.state = "waiting";
        this.host.joined(this, said.look);
        this.host.sized(this, said.take);
        return;
      case "size":
        this.size = { cols: said.cols, rows: said.rows };
        this.host.sized(this, said.take);
        return;
      case "look":
        this.host.looked(said.look);
        return;
      case "ping":
        this.tell({ t: "pong" });
        return;
      case "ack": {
        const acked = Math.min(this.sent, this.base + said.n);
        if (acked > this.acked) {
          this.acked = acked;
          this.movedAt = this.now();
          this.host.moved(this);
        }
        return;
      }
    }
  }

  close(_code = 1005, _reason = ""): void {
    if (this.state !== "gone") {
      this.state = "gone";
      this.held = [];
      this.host.left(this);
    }
  }

  tell(told: TerminalTold): void {
    if (this.state !== "gone" && this.state !== "new") {
      this.link?.send(JSON.stringify(told));
    }
  }

  drop(code: number, reason: string): void {
    this.link?.close(code, reason);
    this.close();
  }

  wait(): number {
    this.state = "waiting";
    this.held = [];
    this.heldBytes = 0;
    this.turn += 1;
    return this.turn;
  }

  show(turn: number, pos: number, size: TerminalFit, data: string): void {
    if (this.state !== "waiting" || turn !== this.turn) {
      return;
    }
    this.base = pos;
    this.acked = pos;
    this.sent = pos;
    this.movedAt = this.now();
    this.tell({ t: "snap", ...size, data });
    this.state = "live";
    const held = this.held;
    this.held = [];
    this.heldBytes = 0;
    for (const { data: part, pos: at } of held) {
      this.give(part, at);
    }
  }

  give(data: Uint8Array, pos: number): void {
    if (this.state === "waiting") {
      this.heldBytes += data.length;
      if (this.heldBytes > WAITING_BYTES) {
        this.held = [];
        this.state = "lagging";
        this.acked = this.sent;
      } else {
        this.held.push({ data, pos });
      }
      return;
    }
    if (this.state !== "live") {
      return;
    }
    if (this.sent === this.acked) {
      this.movedAt = this.now();
    }
    this.link?.send(data);
    this.sent = pos;
    if (this.sent - this.acked > LAG_BYTES) {
      this.state = "lagging";
    }
  }

  get caughtUp(): boolean {
    return this.acked >= this.sent;
  }

  stalled(): boolean {
    if (this.state !== "live" || this.caughtUp || this.now() - this.movedAt < STALL_MS) {
      return false;
    }
    this.state = "lagging";
    return true;
  }
}
