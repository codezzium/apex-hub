import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { appendFile, readFile } from "node:fs/promises";
import {
  hopKey,
  MachineConnection,
  type PinnedKey,
  relayTransport,
  type Transport,
} from "@apex-hub/machine-ssh";
import { HubError } from "@apex-hub/protocol";
import { readTerminalTold, type TerminalTold } from "@apex-hub/protocol/terminals";
import type { HostSocket, Logger } from "@apex-hub/server-kernel";
import { Unicode11Addon } from "@xterm/addon-unicode11";
import { type ITerminalAddon, Terminal } from "@xterm/headless";
import type { KeptRow, TerminalStore } from "./store";
import { createTerminals, type Terminals } from "./terminals";

interface TestEnv {
  readonly configPath: string;
  readonly identityFile: string;
  readonly marker: string;
  readonly pins: Readonly<Record<string, readonly PinnedKey[]>>;
}

const envPath = process.env.APEX_SSH_TEST_ENV;
const env: TestEnv | null = envPath === undefined ? null : JSON.parse(await readFile(envPath, "utf8"));
const LONG = 60_000;
const SIZE = { cols: 90, rows: 28 };
const LOOK = { dark: true, foreground: "#e5e5e5", background: "#0a0a0a", cursor: "#fafafa" };
const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);
const newId = (): string => `t_${randomBytes(6).toString("hex")}`;
const quiet: Logger = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  child: () => quiet,
} as unknown as Logger;

function dial(e: TestEnv): MachineConnection {
  return new MachineConnection({
    alias: "m1",
    configPath: e.configPath,
    identityFile: e.identityFile,
    pins: (hop) => e.pins[hopKey(hop)] ?? [],
    keepaliveIntervalMs: 1000,
    keepaliveCountMax: 2,
    backoffBaseMs: 100,
    backoffMaxMs: 500,
  });
}

function memoryStore(): TerminalStore & { readonly rows: Map<string, KeptRow> } {
  const rows = new Map<string, KeptRow>();
  return {
    rows,
    all: () => [...rows.values()],
    add: (row) => void rows.set(row.id, { ...row, usedAt: row.createdAt, closedAt: null }),
    used: (id, usedAt) => {
      const row = rows.get(id);
      if (row !== undefined) {
        rows.set(id, { ...row, usedAt });
      }
    },
    closed: (id, closedAt) => {
      const row = rows.get(id);
      if (row !== undefined) {
        rows.set(id, { ...row, closedAt });
      }
    },
    drop: (id) => void rows.delete(id),
  };
}

async function until(met: () => boolean, what: string, waitMs = 10_000): Promise<void> {
  const last = performance.now() + waitMs;
  while (!met()) {
    if (performance.now() > last) {
      throw new Error(`waited for ${what}`);
    }
    await Bun.sleep(10);
  }
}

class Window {
  readonly term: Terminal;
  readonly told: TerminalTold[] = [];
  readonly socket: HostSocket;
  received = 0;
  snaps = 0;
  acks = true;
  closed: number | null = null;
  private seen = 0;

  constructor(terminals: Terminals, id: string, size = SIZE, take = true, look = LOOK) {
    this.term = new Terminal({ ...size, scrollback: 5000, allowProposedApi: true });
    this.term.loadAddon(new Unicode11Addon() as unknown as ITerminalAddon);
    this.term.unicode.activeVersion = "11";
    this.socket = terminals.socket("me", id);
    this.socket.open({
      send: (data) => this.hear(data),
      close: (code = 1005) => {
        this.closed = code;
      },
    });
    this.say({ t: "hi", ...size, take, look });
  }

  say(message: object): void {
    this.socket.message(JSON.stringify(message));
  }

  type(text: string): void {
    this.socket.message(bytes(text));
  }

  get text(): string {
    const { active } = this.term.buffer;
    return Array.from({ length: active.length }, (_, at) => {
      const line = active.getLine(at);
      return `${line?.isWrapped === true || at === 0 ? "" : "\n"}${line?.translateToString(true) ?? ""}`;
    }).join("");
  }

  get rows(): string[] {
    const { active } = this.term.buffer;
    return Array.from(
      { length: this.term.rows },
      (_, at) => active.getLine(active.baseY + at)?.translateToString(true) ?? "",
    );
  }

  get end(): TerminalTold | undefined {
    return this.told.find((one) => one.t === "end");
  }

  get info(): Extract<TerminalTold, { t: "info" }> | undefined {
    return this.told.findLast((one) => one.t === "info");
  }

  has(what: string | RegExp, waitMs?: number): Promise<void> {
    const met = (): boolean => (typeof what === "string" ? this.text.includes(what) : what.test(this.text));
    return until(
      met,
      `${String(what)} in:\n${this.text.trim().slice(0, 200)}\n…\n${this.text.trimEnd().slice(-400)}\n`,
      waitMs,
    );
  }

  private hear(data: string | Uint8Array): void {
    if (typeof data !== "string") {
      this.received += data.length;
      const { length } = data;
      const turn = this.snaps;
      this.term.write(data.slice(), () => {
        if (turn === this.snaps) {
          this.seen += length;
          this.ack();
        }
      });
      return;
    }
    const told = readTerminalTold(data);
    if (told === null) {
      throw new Error(`cannot read ${data.slice(0, 200)}`);
    }
    this.told.push(told.t === "snap" ? { ...told, data: "" } : told);
    if (told.t === "snap") {
      this.snaps += 1;
      this.seen = 0;
      this.term.write("\x1bc");
      this.term.resize(told.cols, told.rows);
      this.term.write(told.data);
    } else if (told.t === "size") {
      this.term.resize(told.cols, told.rows);
    }
  }

  ack(): void {
    if (this.acks) {
      this.say({ t: "ack", n: this.seen });
    }
  }
}

describe.skipIf(env === null)("terminals of the hub against real sshd", () => {
  const e = env as TestEnv;
  const hubId = `test-${randomBytes(4).toString("hex")}`;
  let connection: MachineConnection;
  let side: MachineConnection;
  let store: ReturnType<typeof memoryStore>;
  let terminals: Terminals;
  let through: (transport: Transport) => Transport = (transport) => transport;

  const hub = (): Terminals =>
    createTerminals({
      hubId,
      store,
      now: () => Date.now(),
      log: quiet,
      transport: () => through(connection),
      holds: (_user, grantId) => grantId === "g1",
      machineName: () => "m1",
      refusal: (_grant, error) =>
        error instanceof HubError ? error : new HubError("machine_offline", String(error)),
    });

  beforeAll(async () => {
    connection = dial(e);
    side = dial(e);
    await Promise.all([connection.connect(), side.connect()]);
    store = memoryStore();
    terminals = hub();
  });

  afterEach(async () => {
    through = (transport) => transport;
    await terminals.settleGrant("g1");
    expect(terminals.list("me")).toEqual([]);
    expect(store.all()).toEqual([]);
  });

  afterAll(async () => {
    expect(await say(`pgrep -c -f "[h]older.py start .*${hubId}" || true`)).toBe("0");
    await terminals.stop();
    await Promise.all([connection.close(), side.close()]);
    await appendFile(e.marker, "server-terminals\n");
  });

  const cutLine = (id: string): Promise<string> =>
    say(
      `for p in $(pgrep -f '[t]erminals/${id}/holder.py'); do q=$(ps -o ppid= -p "$p"); case $(ps -o args= -p $q) in sshd*) kill $q ;; esac; done`,
    );
  const say = async (command: string): Promise<string> => (await side.exec(command)).stdout.trim();
  const opened = async (size = SIZE): Promise<{ id: string; window: Window }> => {
    const id = newId();
    await terminals.open("me", id, { grantId: "g1", cwd: "~" }, size);
    const window = new Window(terminals, id, size);
    await window.has(/[$] $/m);
    return { id, window };
  };

  test(
    "a second window sees the same screen, and only its own person can open it",
    async () => {
      const { id, window } = await opened();
      window.type("printf '\\033[1;32myeşil\\033[m ışık 你好\\n'; echo one\r");
      await window.has("one\n");
      const second = new Window(terminals, id, SIZE, false);
      await second.has("one\n");
      expect(second.text).toBe(window.text);
      window.type("echo two\r");
      await second.has("two\n");
      expect(second.text).toBe(window.text);
      const stranger = terminals.socket("someone", id);
      const heardBy: string[] = [];
      stranger.open({ send: (data) => void heardBy.push(String(data)), close: () => undefined });
      stranger.message(JSON.stringify({ t: "hi", ...SIZE, take: true, look: LOOK }));
      stranger.message(bytes("echo stolen\r"));
      expect(heardBy).toEqual(['{"t":"end","how":"gone","code":null,"quick":false}']);
      expect(() => terminals.placeOf("someone", id)).toThrow();
    },
    LONG,
  );

  test(
    "what a program drew in a new size is the same after a hub restart",
    async () => {
      const { id, window } = await opened({ cols: 80, rows: 24 });
      let shown = window;
      for (const [cols, rows, name] of [
        [178, 18, "one"],
        [100, 30, "two"],
      ] as const) {
        shown.term.resize(cols, rows);
        shown.say({ t: "size", cols, rows, take: true });
        await Bun.sleep(300);
        shown.type(
          `printf '%*s\\r\\n' "$COLUMNS" '' | tr ' ' '='; printf '\\033[3;%dH<${name}\\r\\n' "$((COLUMNS - 9))"; echo o''k ${name}\r`,
        );
        await shown.has(`ok ${name}`);
        const before = shown.rows;
        expect(before).toContain("=".repeat(cols));
        expect(before.some((line) => line.indexOf(`<${name}`) === cols - 10)).toBe(true);
        await terminals.stop();
        terminals = hub();
        await terminals.start();
        shown = new Window(terminals, id, { cols, rows });
        await shown.has(`ok ${name}`);
        expect(shown.rows).toEqual(before);
        shown.type(`printf '%*s\\r\\n' "$COLUMNS" '' | tr ' ' '#'\r`);
        await shown.has("#".repeat(cols));
        const beside = new Window(terminals, id, { cols, rows }, false);
        await beside.has("#".repeat(cols));
        expect(beside.rows).toEqual(shown.rows);
        beside.socket.close(1001, "");
      }
      await terminals.close("me", id, true);
    },
    LONG,
  );

  test(
    "a full-screen program is the same after a reload, a hub restart and a lost line, keys included",
    async () => {
      await say(
        `cat >/tmp/keys.py <<'E'
import curses, locale
locale.setlocale(locale.LC_ALL, "")
def main(w):
    curses.mousemask(curses.ALL_MOUSE_EVENTS)
    curses.curs_set(0)
    n = 0
    while True:
        w.border()
        w.addstr(1, 2, "çerçeve %d x %d " % (curses.LINES, curses.COLS))
        w.refresh()
        k = w.getch()
        if k == ord("q"): return
        if k == curses.KEY_RESIZE:
            curses.update_lines_cols(); w.clear(); continue
        n += 1
        w.addstr(2 + n % 20, 2, "%d:%s        " % (n, curses.keyname(k).decode()))
curses.wrapper(main)
E`,
      );
      const { id, window } = await opened();
      window.type("LC_ALL=C.UTF-8 python3 /tmp/keys.py\r");
      await window.has("çerçeve 28 x 90");
      const press = async (from: Window, name: string, number: number): Promise<void> => {
        expect(from.term.modes.applicationCursorKeysMode).toBe(true);
        expect(from.term.modes.mouseTrackingMode).not.toBe("none");
        from.type(name === "KEY_DOWN" ? "\x1bOB" : "\x1b[21~");
        await from.has(`${number}:${name} `);
      };
      await press(window, "KEY_DOWN", 1);
      await press(window, "KEY_F(10)", 2);
      window.socket.close(1001, "");
      const reloaded = new Window(terminals, id);
      await reloaded.has("2:KEY_F(10)");
      await press(reloaded, "KEY_DOWN", 3);
      reloaded.socket.close(1001, "");

      await terminals.stop();
      terminals = hub();
      await terminals.start();
      const later = new Window(terminals, id);
      await later.has("3:KEY_DOWN");
      await press(later, "KEY_DOWN", 4);
      await press(later, "KEY_F(10)", 5);

      await cutLine(id);
      await until(() => later.info?.up === false, "the lost line");
      await until(() => later.info?.up === true, "the line to come back");
      await press(later, "KEY_DOWN", 6);
      expect(later.snaps).toBe(1);
      later.type("q");
      await later.has(/[$] $/m);
      expect(later.term.buffer.active.type).toBe("normal");
      expect(later.term.modes.applicationCursorKeysMode).toBe(false);
    },
    LONG,
  );

  test(
    "after more output than the machine keeps, a program still gets its keys and draws itself again",
    async () => {
      const { id, window } = await opened();
      await say(
        `cat >/tmp/busy.py <<'E'
import curses, os, sys, time
def main(w):
    w.nodelay(True)
    n = 0
    while not os.path.exists("/tmp/busy.go"):
        n += 1
        for y in range(1, 25):
            w.addstr(y, 1, "%06d " % n + "abcdefghij"[(n + y) % 10] * 70)
        w.refresh()
    w.nodelay(False)
    w.addstr(1, 1, "rested")
    w.refresh()
    while True:
        k = w.getch()
        if k == ord("q"): return
        w.addstr(1, 1, "got %s   " % curses.keyname(k).decode())
        w.refresh()
curses.wrapper(main)
E
rm -f /tmp/busy.go`,
      );
      window.type("python3 /tmp/busy.py\r");
      await window.has(/0000\d\d /);
      await terminals.stop();
      await Bun.sleep(1500);
      await say("touch /tmp/busy.go");
      await Bun.sleep(200);
      terminals = hub();
      await terminals.start();
      const later = new Window(terminals, id);
      await later.has("got KEY_RESIZE");
      await Bun.sleep(300);
      expect(later.term.buffer.active.type).toBe("alternate");
      expect(later.term.modes.applicationCursorKeysMode).toBe(true);
      later.type("\x1bOA");
      await later.has("got KEY_UP");
      later.type("q");
      await later.has(/[$] $/m);
    },
    LONG,
  );

  test(
    "every question of a program gets exactly one answer with two windows open, and none after a restart",
    async () => {
      const { id, window } = await opened();
      const second = new Window(terminals, id, SIZE, false);
      await second.has("$ ");
      await say(
        `cat >/tmp/ask.py <<'E'
import os, select, sys, termios, tty
old = termios.tcgetattr(0)
tty.setraw(0)
for q in (b"\\x1b[c", b"\\x1b[6n", b"\\x1b]11;?\\x07", b"\\x1b[?996n"):
    os.write(1, q)
    got = b""
    while select.select([0], [], [], 0.4)[0]:
        got += os.read(0, 100)
    sys.stdout.write("<%s>\\r\\n" % got.decode().replace("\\x1b", "^"))
    sys.stdout.flush()
termios.tcsetattr(0, termios.TCSADRAIN, old)
E`,
      );
      window.type("clear; python3 /tmp/ask.py; echo asked\r");
      await window.has("asked\n");
      expect(window.text).toContain("<^[?1;2c>");
      expect(window.text).toMatch(/<\^\[\d;1R>/);
      expect(window.text).toContain("<^]11;rgb:0a0a/0a0a/0a0a^\\>");
      expect(window.text).toContain("<^[?997;1n>");
      await terminals.stop();
      terminals = hub();
      await terminals.start();
      const later = new Window(terminals, id);
      await later.has("asked\n");
      await Bun.sleep(300);
      expect(later.text.trimEnd()).toBe(window.text.trimEnd());
    },
    LONG,
  );

  test(
    "a window that stops reading holds nobody up, and catches up with the whole screen",
    async () => {
      const { id, window } = await opened();
      const stuck = new Window(terminals, id, SIZE, false);
      await stuck.has("$ ");
      stuck.acks = false;
      const since = performance.now();
      window.type('seq 1 300000; echo E""ND\r');
      await window.has("END\n", 20_000);
      expect(performance.now() - since).toBeLessThan(15_000);
      expect(stuck.received).toBeLessThan(1_300_000);
      expect(stuck.text).not.toContain("END\n");
      stuck.acks = true;
      stuck.ack();
      await stuck.has("END\n");
      expect(stuck.text.slice(-4000)).toBe(window.text.slice(-4000));
      expect(window.snaps).toBe(1);
    },
    LONG,
  );

  test(
    "a program goes on when the only window sleeps, and when nobody looks",
    async () => {
      const { id, window } = await opened();
      window.acks = false;
      window.type("seq 1 200000 >/dev/tty; touch /tmp/slept-$$; echo $$ > /tmp/slept\r");
      await until(() => window.received > 100_000, "some output");
      await Bun.sleep(5500);
      expect(await say("ls /tmp/slept-$(cat /tmp/slept) >/dev/null && echo done")).toBe("done");
      window.socket.close(1006, "");
      const later = new Window(terminals, id);
      await later.has("200000\n");
      later.type("rm -f /tmp/slept*\r");
    },
    LONG,
  );

  test(
    "Ctrl+C stops a flood at once, and the terminal beside it stays quick",
    async () => {
      const { window } = await opened();
      const { window: other } = await opened();
      window.type("yes ışık ışık ışık ışık\r");
      await until(() => window.received > 1_000_000, "a flood");
      const waits: number[] = [];
      for (let at = 0; at < 10; at += 1) {
        const since = performance.now();
        other.type(`echo q$((${at}+100))\r`);
        await other.has(`\nq${at + 100}\n`);
        waits.push(performance.now() - since);
      }
      expect(Math.max(...waits)).toBeLessThan(250);
      const since = performance.now();
      window.type("\x03");
      await window.has(/\^C\n.*[$] $/m, 4000);
      expect(performance.now() - since).toBeLessThan(1500);
    },
    LONG,
  );

  test(
    "the window you use decides the size",
    async () => {
      const { id, window } = await opened();
      const small = new Window(terminals, id, { cols: 50, rows: 15 }, false);
      await small.has("$ ");
      window.type("clear; stty size\r");
      await window.has("28 90\n");
      small.type("clear; stty size\r");
      await small.has("15 50\n");
      await until(() => window.term.cols === 50, "the size in the other window");
      window.say({ t: "size", cols: 100, rows: 30, take: true });
      window.type("clear; stty size\r");
      await window.has("30 100\n");
      window.socket.close(1001, "");
      small.type("clear; stty size\r");
      await small.has("15 50\n");
    },
    LONG,
  );

  test(
    "closing asks first while a program runs, exit ends it, and a dead shell says so",
    async () => {
      const { id, window } = await opened();
      window.type("sleep 500\r");
      await until(() => window.info?.busy === true, "the program's name");
      expect(terminals.list("me")).toMatchObject([{ id, name: "sleep", busy: true, machineName: "m1" }]);
      expect(terminals.close("me", id, false)).toEqual({ busy: "sleep" });
      expect(window.closed).toBeNull();
      expect(terminals.close("me", id, true)).toEqual({ busy: null });
      expect(terminals.list("me")).toEqual([]);
      await until(() => window.end !== undefined, "the end");
      expect(window.end).toMatchObject({ how: "closed" });
      expect(window.closed).toBe(1000);
      const { window: other } = await opened();
      other.type("exit 5\r");
      await until(() => other.end !== undefined, "the end");
      expect(other.end).toMatchObject({ how: "exited", code: 5 });
      const { id: third, window: last } = await opened();
      await say(`pkill -KILL -f "${third}/holder.py start"`);
      await until(() => last.end !== undefined, "the end");
      expect(last.end).toMatchObject({ how: "gone" });
    },
    LONG,
  );

  test(
    "a terminal closed while its machine is away ends when the machine is back",
    async () => {
      const { id, window } = await opened();
      let away = true;
      through = (transport) =>
        relayTransport(() => transport, {
          stream: (...words) => (away ? Promise.reject(new Error("away")) : transport.stream(...words)),
          exec: (...words) => (away ? Promise.reject(new Error("away")) : transport.exec(...words)),
        });
      await cutLine(id);
      await until(() => window.info?.up === false, "the lost line");
      terminals.close("me", id, true);
      await until(() => window.end !== undefined, "the end");
      expect(store.all()).toMatchObject([{ id, closedAt: expect.any(Number) }]);
      expect(await say(`pgrep -c -f "[t]erminals/${id}/holder.py start"`)).toBe("1");
      away = false;
      await until(() => connection.state === "ready", "the machine");
      expect(await terminals.settleGrant("g1")).toBe(true);
      expect(await say(`pgrep -c -f "[t]erminals/${id}/holder.py start" || true`)).toBe("0");
    },
    LONG,
  );

  test(
    "a machine without python3 gets a plain shell that ends with the line",
    async () => {
      through = (transport) =>
        relayTransport(() => transport, {
          stream: (command, ...rest) =>
            transport.stream(command?.replaceAll("python3", "python-none") ?? null, ...rest),
        });
      const { id, window } = await opened();
      expect(window.info).toMatchObject({ kept: false, up: true });
      window.type("stty size; echo ışık\r");
      await window.has("28 90\nışık\n");
      window.say({ t: "size", cols: 70, rows: 20, take: true });
      window.type("clear; stty size\r");
      await window.has("20 70\n");
      expect(store.all()).toEqual([]);
      const second = new Window(terminals, id, { cols: 70, rows: 20 }, false);
      await second.has("20 70\n");
      terminals.close("me", id, true);
      await until(() => window.end !== undefined, "the end");
    },
    LONG,
  );

  test(
    "a terminal nobody used for two weeks is closed, a busy or watched one stays",
    async () => {
      const [idle, busy, watched] = [await opened(), await opened(), await opened()];
      busy.window.type("sleep 600\r");
      await until(() => busy.window.info?.busy === true, "the program");
      idle.window.socket.close(1001, "");
      busy.window.socket.close(1001, "");
      terminals.sweep();
      await Bun.sleep(200);
      expect(terminals.list("me")).toHaveLength(3);
      for (const { id } of [idle, busy, watched]) {
        store.used(id, Date.now() - 15 * 24 * 60 * 60 * 1000);
      }
      terminals.sweep();
      await until(() => store.all().length === 2, "the idle one to go");
      expect(terminals.list("me").map(({ id }) => id)).toEqual([busy.id, watched.id]);
    },
    LONG,
  );

  test(
    "a folder that is gone and too many terminals are refused",
    async () => {
      const lost = terminals.open("me", newId(), { grantId: "g1", cwd: "/no/such" }, SIZE);
      await expect(lost).rejects.toMatchObject({ detail: { problem: "folder_missing" } });
      expect(store.all()).toEqual([]);
      const id = newId();
      const twice = await Promise.all(
        [1, 2].map(() => terminals.open("me", id, { grantId: "g1", cwd: "~" }, SIZE)),
      );
      expect(twice[0]?.id).toBe(id);
      expect(terminals.list("me")).toHaveLength(1);
      await Promise.all(
        Array.from({ length: 15 }, () => terminals.open("me", newId(), { grantId: "g1", cwd: "~" }, SIZE)),
      );
      const more = terminals.open("me", newId(), { grantId: "g1", cwd: "~" }, SIZE);
      await expect(more).rejects.toMatchObject({ detail: { problem: "terminals_full" } });
    },
    LONG,
  );
});
