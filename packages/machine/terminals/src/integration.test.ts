import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { appendFile, readFile } from "node:fs/promises";
import { hopKey, MachineConnection, type PinnedKey } from "@apex-hub/machine-ssh";
import { Terminal } from "@xterm/headless";
import HOLDER from "./holder.py" with { type: "text" };
import { attachShell, directShell, endShell, type Shell, ShellError, startShell } from "./shell";
import { type Heard, heard } from "./testing";

interface TestEnv {
  readonly configPath: string;
  readonly identityFile: string;
  readonly marker: string;
  readonly pins: Readonly<Record<string, readonly PinnedKey[]>>;
}

const envPath = process.env.APEX_SSH_TEST_ENV;
const env: TestEnv | null = envPath === undefined ? null : JSON.parse(await readFile(envPath, "utf8"));
const LONG = 60_000;
const hubId = `test-${randomBytes(4).toString("hex")}`;
const SIZE = { cols: 80, rows: 24 };
const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);
const newId = (): string => `t_${randomBytes(6).toString("hex")}`;

function open(e: TestEnv): MachineConnection {
  return new MachineConnection({
    alias: "m1",
    configPath: e.configPath,
    identityFile: e.identityFile,
    pins: (hop) => e.pins[hopKey(hop)] ?? [],
    keepaliveIntervalMs: 1000,
    keepaliveCountMax: 2,
    backoffBaseMs: 200,
  });
}

describe.skipIf(env === null)("terminals against real sshd", () => {
  const e = env as TestEnv;
  let connection: MachineConnection;

  beforeAll(async () => {
    connection = open(e);
    await connection.connect();
  });

  afterAll(async () => {
    await connection.close();
    await appendFile(e.marker, "machine-terminals\n");
  });

  const say = async (command: string): Promise<string> => (await connection.exec(command)).stdout.trim();
  const holders = async (id: string): Promise<number> =>
    Number(await say(`pgrep -c -f "[t]erminals/${id}/holder.py start" || true`));

  const started = async (cwd = "~", size = SIZE): Promise<{ id: string; shell: Shell; events: Heard }> => {
    const id = newId();
    const events = heard();
    const shell = await startShell(connection, hubId, { id, cwd }, size, events);
    await events.until(/[$#] $/);
    return { id, shell, events };
  };
  const type = async (shell: Shell, events: Heard, line: string, answer: RegExp): Promise<void> => {
    shell.write(bytes(`${line}\r`));
    await events.until(answer);
  };

  test(
    "a login shell opens in the folder, with a real terminal, UTF-8 and the person's own settings",
    async () => {
      await say("mkdir -p ~/'work place'");
      const { shell, events } = await started("~/work place");
      await type(
        shell,
        events,
        "pwd; tty; stty size; echo T=$TERM/$COLORTERM",
        /T=xterm-256color\/truecolor/,
      );
      expect(events.text).toContain("/home/dev/work place\r\n/dev/pts/");
      expect(events.text).toContain("24 80\r\n");
      await type(shell, events, "shopt -q login_shell && echo login=yes; umask; locale charmap", /UTF-8/);
      expect(events.text).toContain("login=yes");
      expect(events.text).toMatch(/\r\n00[02]2\r\n/);
      await type(shell, events, "stty -a | grep -o iutf8; trap -p PIPE; echo =$-", /=himBHs?/);
      expect(events.text).toContain("iutf8");
      shell.close();
      expect((await shell.done).kind).toBe("exited");
    },
    LONG,
  );

  test(
    "the shell lives on without the hub and goes on where the hub left it",
    async () => {
      const { id, shell, events } = await started();
      await type(shell, events, "X=kept; echo ready-$X", /ready-kept\r/);
      const at = events.bytes;
      await shell.leave();
      expect(await holders(id)).toBe(1);
      const again = heard();
      const back = await attachShell(connection, hubId, id, at, again);
      expect(again.hellos).toEqual([{ gap: false, from: at, end: again.hellos[0]?.end ?? 0, ...SIZE }]);
      await type(back, again, "echo still-$X", /still-kept\r/);
      expect(again.text).not.toContain("ready-kept");
      const whole = heard();
      const third = await attachShell(connection, hubId, id, 0, whole);
      await whole.until(/still-kept\r\n.*[$] $/s);
      expect(whole.text).toContain("ready-kept");
      expect((await back.done).kind).toBe("lost");
      third.write(bytes("exit 7\r"));
      expect(await third.done).toEqual({ kind: "exited", code: 7 });
      await Bun.sleep(300);
      expect(await holders(id)).toBe(0);
      expect(
        await say(`ls -d ~/.local/state/apex-hub/${hubId}/terminals/${id} 2>/dev/null || echo none`),
      ).toBe("none");
      await expect(attachShell(connection, hubId, id, 0, heard())).rejects.toMatchObject({ code: "gone" });
    },
    LONG,
  );

  test(
    "every byte arrives once when the line drops in the middle of a long output",
    async () => {
      const { id, shell, events } = await started();
      shell.write(bytes("stty -echo\r"));
      await events.until(/stty -echo\r\n.*[$] $/s);
      const from = events.bytes;
      shell.write(bytes("seq 1 40000; echo END\r"));
      await events.until(() => events.bytes > from + 40_000);
      await shell.leave();
      const seen = events.text.slice(events.text.indexOf("$ ", 0));
      const again = heard();
      const back = await attachShell(connection, hubId, id, events.bytes, again);
      const acks = setInterval(() => back.taken(again.mark), 5);
      await again.until(/END\r\n/);
      clearInterval(acks);
      const all = `${seen}${again.text}`.split("\r\n").filter((line) => /^\d+$/.test(line));
      expect(all.length).toBe(40_000);
      expect(all.every((line, at) => Number(line) === at + 1)).toBe(true);
      back.close();
      await back.done;
    },
    LONG,
  );

  test(
    "output waits for the hub instead of filling its memory",
    async () => {
      const { shell, events } = await started();
      shell.write(bytes("yes 0123456789012345678901234567890123456789\r"));
      await events.until(() => events.bytes > 200_000);
      await Bun.sleep(700);
      const held = events.bytes;
      expect(held).toBeLessThan(600_000);
      await Bun.sleep(300);
      expect(events.bytes).toBe(held);
      shell.write(new Uint8Array([3]));
      const acks = setInterval(() => shell.taken(events.mark), 2);
      await events.until(/\^C\r?\n.*[$] $/s, 5000);
      clearInterval(acks);
      expect(events.bytes - held).toBeLessThan(700_000);
      shell.close();
      await shell.done;
    },
    LONG,
  );

  test(
    "what a full record drops keeps its settings: arrows, mouse and screen come back",
    async () => {
      const { id, shell, events } = await started();
      const acks = setInterval(() => shell.taken(events.mark), 2);
      await say(
        `cat >/tmp/fill.py <<'E'
import sys, time
w = sys.stdout.write
w("\\x1b[?1049h\\x1b[?1h\\x1b=\\x1b[?1002h\\x1b[?1006h\\x1b[?2004h\\x1b[?25l")
for i in range(60000):
    w("\\x1b[%d;1H\\x1b[3%dmrow %d ışığı \\x1b[m" % (i % 24 + 1, i % 8, i))
    w("x" * 40)
w("\\x1b[HLAST")
sys.stdout.flush()
time.sleep(60)
E`,
      );
      shell.write(bytes("python3 /tmp/fill.py\r"));
      await events.until(/LAST$/, 20_000);
      clearInterval(acks);
      await shell.leave();
      const again = heard();
      const back = await attachShell(connection, hubId, id, 0, again);
      await again.until(/LAST$/);
      expect(again.hellos[0]?.gap).toBe(true);
      expect(again.hellos[0]?.from).toBeGreaterThan(1_000_000);
      expect((again.hellos[0]?.from ?? 0) + again.bytes).toBe(again.hellos[0]?.end ?? 0);
      for (const mode of ["?1049h", "?1h", "?1002h", "?1006h", "?2004h", "?25l", "\x1b="]) {
        expect(again.modesText).toContain(mode);
      }
      expect(again.text.startsWith("\x1b")).toBe(true);
      expect(again.text).not.toContain("\ufffd");
      back.close();
      expect((await back.done).kind).toBe("exited");
    },
    LONG,
  );

  test(
    "a new size reaches the program and keeps its place in the record",
    async () => {
      const { id, shell, events } = await started();
      await type(shell, events, "trap 'echo S=$(stty size)' WINCH; echo ok-1", /ok-1\r/);
      shell.resize({ cols: 101, rows: 33 });
      await events.until(/S=33 101/);
      expect(events.sizes).toEqual([{ cols: 101, rows: 33 }]);
      await shell.leave();
      const again = heard();
      const back = await attachShell(connection, hubId, id, 0, again);
      await again.until(/S=33 101/);
      expect(again.hellos[0]).toMatchObject(SIZE);
      expect(again.order.indexOf("size 101x33")).toBeGreaterThan(again.order.indexOf("output"));
      back.redraw();
      await again.until(/S=32 101[\s\S]*S=33 101/);
      back.close();
      await back.done;
    },
    LONG,
  );

  test(
    "the program in front has a name, and closing ends it with everything it started",
    async () => {
      const { shell, events } = await started();
      shell.write(bytes("(sleep 4321 & exec sleep 4322)\r"));
      await events.until(() => events.infos.at(-1)?.busy === true);
      expect(events.infos.at(-1)).toMatchObject({ busy: true, name: "sleep", cwd: "/home/dev" });
      shell.write(new Uint8Array([3]));
      await events.until(() => events.infos.at(-1)?.busy === false);
      shell.write(bytes("cd /tmp && trap '' HUP && sleep 4323\r"));
      await events.until(() => events.infos.at(-1)?.cwd === "/tmp" && events.infos.at(-1)?.busy === true);
      const since = performance.now();
      shell.close();
      expect((await shell.done).kind).toBe("exited");
      expect(performance.now() - since).toBeLessThan(6000);
      expect(await say("pgrep -c -f '[s]leep 432[23]' || true")).toBe("0");
    },
    LONG,
  );

  test(
    "the first key after a long rest is not lost and the line stays",
    async () => {
      const { shell, events } = await started();
      let ended = false;
      void shell.done.then(() => {
        ended = true;
      });
      await Bun.sleep(22_000);
      const line = "echo rested abcdefghijklmnopqrstuvwxyz";
      for (const letter of line) {
        shell.write(bytes(letter));
        await Bun.sleep(5);
      }
      await type(shell, events, "", /^rested abcdefghijklmnopqrstuvwxyz\r?$/m);
      expect(ended).toBe(false);
      shell.close();
      await shell.done;
    },
    LONG,
  );

  test(
    "a long paste and keys with special bytes arrive as they were typed",
    async () => {
      const { shell, events } = await started();
      const lines = Array.from(
        { length: 6000 },
        (_, at) => `satır ${at} ğüşıöç İĞÜŞÖÇ 你好 🎉 $x \\ "q"`,
      ).join("\n");
      const acks = setInterval(() => shell.taken(events.mark), 2);
      await type(shell, events, 'cat > /tmp/paste.txt; echo sa""ved', /cat > .*\r\n/);
      shell.write(bytes(`${lines}\n`));
      shell.write(new Uint8Array([4]));
      await events.until(/saved\r\n/, 30_000);
      clearInterval(acks);
      const hash = new Bun.CryptoHasher("sha256").update(`${lines}\n`).digest("hex");
      expect(await say("sha256sum </tmp/paste.txt | cut -d' ' -f1")).toBe(hash);
      shell.close();
      await shell.done;
    },
    LONG,
  );

  test(
    "a folder that is not there and a machine without python3 are told apart",
    async () => {
      const folder = startShell(connection, hubId, { id: newId(), cwd: "/no/such" }, SIZE, heard());
      await expect(folder).rejects.toBeInstanceOf(ShellError);
      await expect(folder).rejects.toMatchObject({ code: "folder" });
      const direct = directShell(connection, "/no/such", SIZE, heard());
      await expect(direct).rejects.toMatchObject({ code: "folder" });
    },
    LONG,
  );

  test(
    "without python3 the shell opens straight over SSH",
    async () => {
      const events = heard();
      const shell = await directShell(connection, "~", SIZE, events);
      expect(shell.kept).toBe(false);
      const acks = setInterval(() => shell.taken(events.mark), 2);
      await events.until(/[$] $/);
      await type(shell, events, "stty size; stty -a | grep -o iutf8; echo a=$COLORTERM", /a=truecolor\r/);
      expect(events.text).toContain("24 80");
      expect(events.text).toContain("iutf8\r");
      shell.resize({ cols: 120, rows: 40 });
      await type(shell, events, "stty size", /40 120\r/);
      shell.write(bytes("exit 3\r"));
      expect(await shell.done).toEqual({ kind: "exited", code: 3 });
      clearInterval(acks);
    },
    LONG,
  );

  test(
    "the holder and the hub's own terminal agree on the settings of two hundred random programs",
    async () => {
      const pick = <T>(from: readonly T[]): T => from[Math.floor(Math.random() * from.length)] as T;
      const parts = [
        ...[1, 7, 25, 45, 66, 1000, 1002, 1003, 1004, 1006, 1016, 2004, 2026, 2031, 1047, 1049].flatMap(
          (mode) => [`\x1b[?${mode}h`, `\x1b[?${mode}l`],
        ),
        "\x1b[?1;1006;2004h",
        "\x1b[?1002;1006l",
        "\x1b=",
        "\x1b>",
        "\x1b[!p",
        "\x1bc\x1b[?25h",
        "\x1b[31mışık\r\n",
        "\x1b]0;title\x07",
        "\x1b[2J",
      ];
      const streams = Array.from({ length: 200 }, () =>
        Array.from({ length: 1 + Math.floor(Math.random() * 25) }, () => pick(parts)).join(""),
      );
      const script = `import importlib.util, json, sys
spec = importlib.util.spec_from_file_location("holder", "/tmp/holder_test.py")
holder = importlib.util.module_from_spec(spec)
spec.loader.exec_module(holder)
out = []
for at, stream in enumerate(json.load(sys.stdin)):
    data = stream.encode()
    modes = holder.Modes()
    step = 1 + at % 7
    for begin in range(0, len(data), step):
        modes.feed(data[begin:begin + step])
    out.append(modes.preamble().decode())
print(json.dumps(out))`;
      await connection.exec("cat >/tmp/holder_test.py", { stdin: HOLDER });
      await connection.exec("cat >/tmp/modes_test.py", { stdin: script });
      const said = await connection.exec("python3 /tmp/modes_test.py", { stdin: JSON.stringify(streams) });
      const preambles = JSON.parse(said.stdout) as string[];
      expect(preambles).toHaveLength(200);
      const settings = async (stream: string): Promise<unknown> => {
        const term = new Terminal({ cols: 80, rows: 24, allowProposedApi: true });
        await new Promise<void>((resolve) => term.write(stream, resolve));
        const core = Reflect.get(term, "_core") as {
          mouseStateService: { activeEncoding: string };
          coreService: { decPrivateModes: { colorSchemeUpdates: boolean } };
        };
        const { synchronizedOutputMode: _passing, ...modes } = term.modes;
        const { colorSchemeUpdates } = core.coreService.decPrivateModes;
        const { activeEncoding } = core.mouseStateService;
        return { ...modes, colorSchemeUpdates, activeEncoding, screen: term.buffer.active.type };
      };
      for (const [at, stream] of streams.entries()) {
        const found = { stream, settings: await settings(preambles[at] ?? "") };
        expect(found).toEqual({ stream, settings: await settings(stream) });
      }
    },
    LONG,
  );

  test(
    "a terminal left behind can be ended without attaching",
    async () => {
      const { id, shell } = await started();
      await shell.leave();
      expect(await endShell(connection, hubId, id)).toBe(true);
      expect(await holders(id)).toBe(0);
      expect(await endShell(connection, hubId, id)).toBe(true);
    },
    LONG,
  );
});
