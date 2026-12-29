import { describe, expect, test } from "bun:test";
import { Unicode11Addon } from "@xterm/addon-unicode11";
import { type ITerminalAddon, Terminal } from "@xterm/headless";
import { createScreen, FIRST_COLORS, type Screen } from "./screen";

const parsed = (screen: Screen, data: string): Promise<void> =>
  new Promise((resolve) => screen.write(data, resolve));

interface Mirror {
  readonly term: Terminal;
  read(data: string): Promise<void>;
  look(): unknown;
}

function mirror(firstCols: number, firstRows: number): Mirror {
  const term = new Terminal({ cols: firstCols, rows: firstRows, scrollback: 3000, allowProposedApi: true });
  term.loadAddon(new Unicode11Addon() as unknown as ITerminalAddon);
  term.unicode.activeVersion = "11";
  const read = (data: string): Promise<void> => new Promise((resolve) => term.write(data, resolve));
  return {
    term,
    read,
    look() {
      const core = Reflect.get(term, "_core") as {
        buffer: { scrollTop: number; scrollBottom: number };
        mouseStateService: { activeEncoding: string };
        coreService: { decPrivateModes: object };
      };
      const { cols, rows } = term;
      const { active } = term.buffer;
      const paint = Array.from({ length: rows * cols }, (_, at) => {
        const cell = active.getLine(active.baseY + Math.floor(at / cols))?.getCell(at % cols);
        const [chars, fg, bg] = [cell?.getChars() ?? "", cell?.getFgColor(), cell?.getBgColor()];
        const blank = chars === "" || (chars === " " && fg === -1 && cell?.isInverse() === 0);
        return blank
          ? `${bg}`
          : [
              chars === "" ? " " : chars,
              fg,
              bg,
              cell?.isInverse(),
              cell?.getUnderlineStyle(),
              cell?.isBold(),
            ].join();
      });
      const wraps = Array.from(
        { length: active.length },
        (_, at) => at > 0 && active.getLine(at)?.isWrapped === true,
      );
      const lines = Array.from({ length: active.length }, (_, at) =>
        active.getLine(at)?.translateToString(true, 0, cols).trimEnd(),
      );
      while (lines.at(-1) === "") {
        lines.pop();
      }
      return {
        lines,
        wraps,
        paint,
        screen: active.type,
        cursor: [active.cursorX, active.cursorY],
        modes: term.modes,
        own: core.coreService.decPrivateModes,
        mouse: core.mouseStateService.activeEncoding,
        region: [core.buffer.scrollTop, core.buffer.scrollBottom],
      };
    },
  };
}

async function same(stream: string, after = "", cols = 80, rows = 24): Promise<void> {
  const screen = createScreen({ cols, rows }, () => undefined);
  await parsed(screen, stream);
  const [whole, copy] = [mirror(cols, rows), mirror(cols, rows)];
  await whole.read(stream);
  await copy.read(await screen.snapshot());
  expect(copy.look()).toEqual(whole.look());
  if (after !== "") {
    await whole.read(after);
    await copy.read(after);
    expect(copy.look()).toEqual(whole.look());
  }
  screen.dispose();
}

describe("a snapshot is the screen itself", () => {
  test("a plain shell with colours, Turkish letters, wide signs and an unfinished line", () =>
    same(
      "$ ls\r\n\x1b[01;34mklasör\x1b[0m  ışık.txt 你好 🎉\r\n$ echo \x1b[7mters",
      " devam\x1b[m\r\nson\r\n",
    ));

  test("more lines than fit, with the cursor moved up", () =>
    same(
      `${Array.from({ length: 200 }, (_, at) => `line ${at} ${"x".repeat(at % 90)}`).join("\r\n")}\x1b[6A\x1b[10G`,
      "here\r\n\x1b[Knext",
    ));

  test("a full-screen program keeps its keys, mouse, region and hidden cursor, and leaves cleanly", () =>
    same(
      "$ prog\r\nbefore\x1b[?1049h\x1b[?1h\x1b=\x1b[?1002h\x1b[?1006h\x1b[?2004h\x1b[?1004h\x1b[?25l\x1b[5;20r\x1b[7;9H\x1b[31mX",
      "\x1b[20;1H\n\n\x1b[r\x1b[?1l\x1b>\x1b[?1002l\x1b[?1006l\x1b[?25h\x1b[?1049lafter\r\n$ ",
    ));

  test("origin mode, insert mode, no wrap, cursor shape and line drawing", async () => {
    await same("\x1b[4;18r\x1b[?6h\x1b[3;5Habc", "\x1b[1;1HX\x1b[?6l\x1b[rY");
    await same("abcdef\x1b[4h\x1b[3G", "ZZ\x1b[4l");
    await same("\x1b[?7l\x1b[78Gab", "cdefgh\x1b[?7h");
    await same("\x1b[5 q\x1b[?1000h\x1b[?1016h\x1b[?2031h");
    await same("top \x1b(0lqqk", "x x\x1b(Bdone");
  });

  test("a line that ends exactly at the edge wraps the next letter", async () => {
    await same("a".repeat(80), "b");
    await same(`${"a".repeat(78)}你`, "b");
    await same(`${"a".repeat(160)}`, "\r\nnext");
  });

  test("a new size keeps its place among output that still waits", async () => {
    const row = (cols: number, sign: string): string =>
      `\x1b[2J\x1b[H${sign.repeat(cols)}\x1b[3;${cols}H|\r\n`;
    const steps: readonly (string | readonly [number, number])[] = [
      [178, 18],
      "$ prog\r\n",
      row(178, "a"),
      [100, 40],
      `${row(100, "b")}\x1b[38;1Hlow`,
      [60, 20],
      `${"long ".repeat(30)}\r\n`,
      [140, 30],
      `\x1b[?1049h${row(140, "c")}`,
      [90, 24],
      `${row(90, "d")}end`,
    ];
    for (let count = 1; count <= steps.length; count += 1) {
      const some = steps.slice(0, count);
      const screen = createScreen({ cols: 80, rows: 24 }, () => undefined);
      const whole = mirror(80, 24);
      for (const step of some) {
        if (typeof step === "string") {
          screen.write(step);
        } else {
          screen.resize(...step);
        }
      }
      for (const step of some) {
        if (typeof step === "string") {
          await whole.read(step);
        } else {
          whole.term.resize(...step);
        }
      }
      const copy = mirror(whole.term.cols, whole.term.rows);
      await copy.read(await screen.snapshot());
      expect(copy.look()).toEqual(whole.look());
      screen.dispose();
    }
  });

  test("a hundred and fifty random streams, and what follows them", async () => {
    let seed = 20261229;
    const random = (below: number): number => {
      seed = (Math.imul(seed ^ (seed >>> 15), 2246822519) + 0x9e3779b9) >>> 0;
      return ((seed ^ (seed >>> 13)) >>> 0) % below;
    };
    const parts: (() => string)[] = [
      () => "word ğüşiöç ".slice(0, 1 + random(12)),
      () => "\r\n",
      () => "x".repeat(random(100)),
      () => `\x1b[${1 + random(24)};${1 + random(80)}H`,
      () => `\x1b[${random(3)}J`,
      () => `\x1b[${random(3)}K`,
      () => `\x1b[${[0, 1, 3, 7, 31, 42, 90, 104][random(8)]}m`,
      () => `\x1b[38;5;${random(256)}m`,
      () => `\x1b[48;2;${random(256)};${random(256)};${random(256)}m`,
      () => `\x1b[?${[1, 1000, 1002, 1003, 1004, 1006, 2004, 25][random(8)]}${random(2) === 0 ? "h" : "l"}`,
      () => (random(2) === 0 ? "\x1b=" : "\x1b>"),
      () => `\x1b[${1 + random(10)};${12 + random(12)}r`,
      () => "\x1b[r",
      () => `\x1b[${1 + random(5)}${["L", "M", "P", "@", "X", "S", "T"][random(7)]}`,
      () => (random(4) === 0 ? "\x1b[?1049h" : ""),
      () => (random(4) === 0 ? "\x1b[?1049l" : ""),
      () => "你好🎉",
      () => "\t\b\n",
    ];
    const stream = (length: number): string =>
      Array.from({ length }, () => (parts[random(parts.length)] ?? (() => ""))()).join("");
    for (let round = 0; round < 150; round += 1) {
      const first = stream(120);
      try {
        await same(first, stream(30));
      } catch (error) {
        throw new Error(`round ${round}: ${JSON.stringify(first)}\n${String(error)}`);
      }
    }
  });
});

describe("programs that ask", () => {
  test("get one answer about the terminal, the cursor and the colours", async () => {
    const said: string[] = [];
    const screen = createScreen({ cols: 80, rows: 24 }, (data) => said.push(data));
    await parsed(screen, "ab\x1b[c\x1b[6n\x1b]11;?\x07\x1b]10;?\x1b\\\x1b[?996n\x1b[?1$p");
    expect(said).toEqual([
      "\x1b[?1;2c",
      "\x1b[1;3R",
      "\x1b]11;rgb:0a0a/0a0a/0a0a\x1b\\",
      "\x1b]10;rgb:e5e5/e5e5/e5e5\x1b\\",
      "\x1b[?997;1n",
      "\x1b[?1;2$y",
    ]);
    said.length = 0;
    const light = { dark: false, foreground: "#171717", background: "#ffffff", cursor: "#0a0a0a" };
    screen.colors(light);
    expect(said).toEqual([]);
    screen.colors(FIRST_COLORS);
    await parsed(screen, "\x1b[?2031h");
    screen.colors(light);
    expect(said).toEqual(["\x1b[?997;2n"]);
    screen.dispose();
  });
});
