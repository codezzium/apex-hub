import { afterEach, describe, expect, test } from "bun:test";
import type { Shell, ShellEnd, ShellEvents } from "@apex-hub/machine-terminals";
import { readTerminalTold, type TerminalTold } from "@apex-hub/protocol/terminals";
import { Terminal } from "@xterm/headless";
import { LiveTerminal } from "./live";
import { LAG_BYTES } from "./viewer";

const LOOK = { dark: true, foreground: "#ffffff", background: "#000000", cursor: "#ffffff" };
const SIZE = { cols: 80, rows: 24 };
const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);
const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 5));

class Machine {
  events: ShellEvents | null = null;
  offsets: number[] = [];
  typed = "";
  sizes: string[] = [];
  taken = 0;
  closed = 0;
  redraws = 0;
  record = "";
  refuses: Error | null = null;
  private mark = 0;
  private finish: (end: ShellEnd) => void = () => undefined;

  readonly open = async (offset: number, _size: unknown, events: ShellEvents): Promise<Shell> => {
    this.offsets.push(offset);
    if (this.refuses !== null) {
      throw this.refuses;
    }
    this.events = events;
    this.mark = 0;
    const all = bytes(this.record);
    const done = new Promise<ShellEnd>((resolve) => {
      this.finish = resolve;
    });
    events.hello({ gap: false, from: offset, end: all.length, ...SIZE });
    this.send(all.subarray(offset));
    return {
      kept: true,
      done,
      write: (data) => {
        this.typed += new TextDecoder().decode(data);
      },
      resize: ({ cols, rows }) => {
        this.sizes.push(`${cols}x${rows}`);
        events.size({ cols, rows });
      },
      taken: (mark) => {
        this.taken = mark;
      },
      redraw: () => {
        this.redraws += 1;
      },
      close: () => {
        this.closed += 1;
        this.finish({ kind: "exited", code: 129 });
      },
      leave: async () => this.finish({ kind: "lost" }),
    };
  };

  say(text: string): void {
    this.record += text;
    this.send(bytes(text));
  }

  end(end: ShellEnd): void {
    this.finish(end);
  }

  private send(data: Uint8Array): void {
    if (data.length > 0) {
      this.mark += data.length + 5;
      this.events?.output(data, this.mark);
    }
  }
}

const made: LiveTerminal[] = [];

function live(machine: Machine) {
  const over: string[] = [];
  const terminal = new LiveTerminal(
    { id: "t1", userId: "u1", grantId: "g1", cwd: "/srv", createdAt: Date.now() },
    SIZE,
    {
      now: () => Date.now(),
      attach: machine.open,
      isGone: (error) => error instanceof Error && error.message === "gone",
      machineName: () => "box",
      allowed: () => true,
      used: () => undefined,
      over: () => void over.push("over"),
      away: () => undefined,
    },
  );
  made.push(terminal);
  return { terminal, over };
}

function look(terminal: LiveTerminal, size = SIZE, take = true) {
  const told: TerminalTold[] = [];
  let output = "";
  let count = 0;
  let closed: number | null = null;
  const socket = terminal.viewer();
  socket.open({
    send: (data) => {
      if (typeof data === "string") {
        const one = readTerminalTold(data);
        if (one !== null) {
          told.push(one);
        }
      } else {
        output += new TextDecoder().decode(data);
        count += data.length;
      }
    },
    close: (code = 1005) => {
      closed = code;
    },
  });
  const say = (message: object): void => socket.message(JSON.stringify(message));
  say({ t: "hi", ...size, take, look: LOOK });
  return {
    socket,
    say,
    told,
    type: (text: string) => socket.message(bytes(text)),
    get output() {
      return output;
    },
    get count() {
      return count;
    },
    get closed() {
      return closed;
    },
    of: <K extends TerminalTold["t"]>(kind: K) =>
      told.filter((one): one is Extract<TerminalTold, { t: K }> => one.t === kind),
  };
}

afterEach(async () => {
  await Promise.all(made.splice(0).map((terminal) => terminal.leave()));
});

describe("a terminal of the hub", () => {
  test("a window gets the screen first, then only what is new", async () => {
    const machine = new Machine();
    const { terminal } = live(machine);
    machine.record = "old words\r\n";
    await terminal.connect();
    const window = look(terminal);
    await tick();
    expect(window.of("snap")).toHaveLength(1);
    expect(window.of("snap")[0]?.data).toContain("old words");
    machine.say("new words");
    expect(window.output).toBe("new words");
    window.type("ls\r");
    expect(machine.typed).toBe("ls\r");
  });

  test("a new size while a window waits for its picture reaches that window with the picture", async () => {
    const machine = new Machine();
    const { terminal } = live(machine);
    await terminal.connect();
    machine.say("before\r\n");
    const wide = { cols: 150, rows: 30 };
    const window = look(terminal, wide);
    machine.say(`\x1b[1;140Hfar`);
    const other = look(terminal, wide, false);
    await tick();
    for (const one of [window, other]) {
      const [snap, ...more] = one.of("snap");
      expect(more).toEqual([]);
      expect(snap).toMatchObject(wide);
      const term = new Terminal({ ...wide, allowProposedApi: true });
      await new Promise<void>((resolve) => term.write(`${snap?.data}${one.output}`, resolve));
      expect(term.buffer.active.getLine(0)?.translateToString(true)).toBe(`before${" ".repeat(133)}far`);
    }
  });

  test("a sign cut in two arrives whole", async () => {
    const machine = new Machine();
    const { terminal } = live(machine);
    await terminal.connect();
    const window = look(terminal);
    await tick();
    const [first, second] = [bytes("─").subarray(0, 2), bytes("─").subarray(2)];
    machine.events?.output(first, 10);
    machine.events?.output(second, 20);
    expect(window.output).toBe("─");
  });

  test("questions of a program are answered here once, and never those of a replay", async () => {
    const machine = new Machine();
    const { terminal } = live(machine);
    machine.record = "\x1b[6n";
    await terminal.connect();
    look(terminal);
    look(terminal, SIZE, false);
    await tick();
    expect(machine.typed).toBe("");
    machine.say("\x1b[6n");
    await tick();
    expect(machine.typed).toBe("\x1b[1;1R");
  });

  test("the size follows the window that is used", async () => {
    const machine = new Machine();
    const { terminal } = live(machine);
    await terminal.connect();
    const big = look(terminal, { cols: 120, rows: 40 });
    const small = look(terminal, { cols: 40, rows: 12 }, false);
    expect(machine.sizes).toEqual(["120x40"]);
    expect(small.of("size")).toEqual([]);
    small.type("x");
    expect(machine.sizes).toEqual(["120x40", "40x12"]);
    expect(big.of("size")).toEqual([{ t: "size", cols: 40, rows: 12 }]);
    small.socket.close(1001, "");
    expect(machine.sizes).toEqual(["120x40", "40x12", "120x40"]);
  });

  test("output is taken from the machine as the window draws it", async () => {
    const machine = new Machine();
    const { terminal } = live(machine);
    await terminal.connect();
    const window = look(terminal);
    await tick();
    machine.say("x".repeat(1000));
    await tick();
    expect(machine.taken).toBe(0);
    window.say({ t: "ack", n: 999 });
    expect(machine.taken).toBe(0);
    window.say({ t: "ack", n: 1000 });
    expect(machine.taken).toBe(1005);
    window.say({ t: "ack", n: 99_999 });
    expect(machine.taken).toBe(1005);
  });

  test("a long record is taken in full while nobody looks, only slower", async () => {
    const machine = new Machine();
    const { terminal } = live(machine);
    machine.record = "z".repeat(1_500_000);
    await terminal.connect();
    for (let tries = 0; tries < 400 && machine.taken < 1_500_000; tries += 1) {
      await tick();
    }
    expect(machine.taken).toBe(1_500_005);
  });

  test("a window far behind is let go and gets the whole screen when it is back", async () => {
    const machine = new Machine();
    const { terminal } = live(machine);
    await terminal.connect();
    const slow = look(terminal);
    const quick = look(terminal, SIZE, false);
    await tick();
    for (let at = 0; at < 20; at += 1) {
      machine.say(`${"y".repeat(99_998)}\r\n`);
      quick.say({ t: "ack", n: quick.count });
    }
    machine.say("THE END");
    await tick();
    expect(slow.count).toBeLessThan(LAG_BYTES + 200_000);
    expect(slow.output).not.toContain("THE END");
    slow.say({ t: "ack", n: slow.count });
    for (let tries = 0; tries < 200 && slow.of("snap").length < 2; tries += 1) {
      await tick();
    }
    expect(slow.of("snap")).toHaveLength(2);
    expect(slow.of("snap")[1]?.data).toContain("THE END");
    machine.say(" and more");
    expect(slow.output.endsWith(" and more")).toBe(true);
  });

  test("a lost line is taken up where it broke, and the windows know", async () => {
    const machine = new Machine();
    const { terminal } = live(machine);
    await terminal.connect();
    const window = look(terminal);
    await tick();
    machine.say("one ");
    machine.end({ kind: "lost" });
    await tick();
    expect(window.of("info").at(-1)?.up).toBe(false);
    machine.record += "two";
    await Bun.sleep(300);
    expect(machine.offsets).toEqual([0, 4]);
    expect(window.output).toBe("one two");
    expect(window.of("snap")).toHaveLength(1);
    expect(window.of("info").at(-1)?.up).toBe(true);
  });

  test("the end is told with its code, and a shell that is gone too", async () => {
    const first = new Machine();
    const one = live(first);
    await one.terminal.connect();
    const window = look(one.terminal);
    await tick();
    first.end({ kind: "exited", code: 3 });
    await tick();
    expect(window.of("end")).toEqual([{ t: "end", how: "exited", code: 3, quick: true }]);
    expect(window.closed).toBe(1000);
    expect(one.over).toEqual(["over"]);
    const late = look(one.terminal);
    expect(late.of("end")).toHaveLength(1);

    const second = new Machine();
    const two = live(second);
    await two.terminal.connect();
    const other = look(two.terminal);
    await tick();
    second.refuses = new Error("gone");
    second.end({ kind: "lost" });
    await Bun.sleep(300);
    expect(other.of("end")).toMatchObject([{ how: "gone" }]);
  });

  test("what is no terminal message closes the socket", async () => {
    const machine = new Machine();
    const { terminal } = live(machine);
    await terminal.connect();
    const early = terminal.viewer();
    let code = 0;
    early.open({
      send: () => undefined,
      close: (given = 0) => {
        code = given;
      },
    });
    early.message(bytes("rm -rf /\r"));
    expect(code).toBe(1008);
    expect(machine.typed).toBe("");
    const window = look(terminal);
    window.say({ t: "hi", ...SIZE, take: true, look: LOOK });
    expect(window.closed).toBe(1008);
    const wild = look(terminal);
    wild.say({ t: "size", cols: 1e9, rows: 0, take: true });
    expect(wild.closed).toBe(1008);
  });
});
