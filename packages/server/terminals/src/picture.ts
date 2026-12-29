import type { IBuffer, IBufferLine, Terminal } from "@xterm/headless";

interface Pen {
  isBold(): number;
  isDim(): number;
  isItalic(): number;
  isUnderline(): number;
  isBlink(): number;
  isInverse(): number;
  isInvisible(): number;
  isStrikethrough(): number;
  isOverline(): number;
  isFgRGB(): boolean;
  isBgRGB(): boolean;
  isFgPalette(): boolean;
  isBgPalette(): boolean;
  getFgColorMode(): number;
  getBgColorMode(): number;
  getFgColor(): number;
  getBgColor(): number;
  getUnderlineStyle(): number;
  getUnderlineColor(): number;
  isUnderlineColorRGB(): boolean;
  isUnderlineColorPalette(): boolean;
}

export const inside = (value: unknown, ...names: readonly string[]): unknown =>
  names.reduce<unknown>(
    (found, name) => (typeof found === "object" && found !== null ? Reflect.get(found, name) : undefined),
    value,
  );
const numberOr = (value: unknown, other: number): number => (typeof value === "number" ? value : other);
const isPen = (value: unknown): value is Pen => typeof inside(value, "getUnderlineStyle") === "function";

const SIXTEEN_COLORS = 0x1000000;
const PLAIN = "\x1b[m";
const FULL_SCREEN = "\x1b[?1049h";
const MOUSE = { x10: 9, vt200: 1000, drag: 1002, any: 1003 } as const;
const MOUSE_WAY: Readonly<Record<string, number>> = { SGR: 1006, SGR_PIXELS: 1016 };
const CURSOR_SHAPES: Readonly<Record<string, number>> = { block: 1, underline: 3, bar: 5 };

function painted(rgb: boolean, palette: boolean, value: number): readonly number[] {
  return rgb ? [2, (value >> 16) & 255, (value >> 8) & 255, value & 255] : palette ? [5, value] : [];
}

function penOf(pen: unknown): string {
  if (!isPen(pen)) {
    return PLAIN;
  }
  const words: string[] = [];
  const flag = (on: number, word: string): void => {
    if (on !== 0) {
      words.push(word);
    }
  };
  const color = (kind: number, parts: readonly number[], mode = 0): void => {
    const [, value = 0] = parts;
    if (mode === SIXTEEN_COLORS) {
      words.push(String(kind - 8 + (value < 8 ? value : value + 52)));
    } else if (parts.length > 0) {
      words.push([kind, ...parts].join(";"));
    }
  };
  flag(pen.isBold(), "1");
  flag(pen.isDim(), "2");
  flag(pen.isItalic(), "3");
  flag(pen.isBlink(), "5");
  flag(pen.isInverse(), "7");
  flag(pen.isInvisible(), "8");
  flag(pen.isStrikethrough(), "9");
  flag(pen.isOverline(), "53");
  color(38, painted(pen.isFgRGB(), pen.isFgPalette(), pen.getFgColor()), pen.getFgColorMode());
  color(48, painted(pen.isBgRGB(), pen.isBgPalette(), pen.getBgColor()), pen.getBgColorMode());
  const style = pen.getUnderlineStyle();
  if (pen.isUnderline() !== 0 && style > 0) {
    words.push(style > 1 ? `4:${style}` : "4");
    color(58, painted(pen.isUnderlineColorRGB(), pen.isUnderlineColorPalette(), pen.getUnderlineColor()));
  }
  return words.length === 0 ? PLAIN : `\x1b[0;${words.join(";")}m`;
}

function linesOf(term: Terminal, buffer: IBuffer, first: number): string {
  const { cols } = term;
  const cell = buffer.getNullCell();
  let out = "";
  let pen = PLAIN;
  const use = (next: string): void => {
    if (next !== pen) {
      out += next;
      pen = next;
    }
  };
  const blanks = (line: IBufferLine, from: number): number => {
    let at = from;
    while (at < cols) {
      const found = line.getCell(at, cell);
      if (found === undefined || found.getChars() !== "" || found.getWidth() === 0) {
        break;
      }
      const look = penOf(found);
      const begin = at;
      do {
        at += 1;
      } while (
        at < cols &&
        line.getCell(at, cell)?.getChars() === "" &&
        cell.getWidth() !== 0 &&
        penOf(cell) === look
      );
      if (look !== PLAIN) {
        use(look);
        out += `\x1b[${at - begin}X`;
      }
      if (at < cols) {
        out += `\x1b[${at - begin}C`;
      }
    }
    return at;
  };
  for (let row = first; row < buffer.length; row += 1) {
    const line = buffer.getLine(row);
    if (line === undefined) {
      continue;
    }
    let full = false;
    let at = 0;
    while (at < cols) {
      const found = line.getCell(at, cell);
      if (found === undefined) {
        break;
      }
      const [chars, width] = [found.getChars(), found.getWidth()];
      if (chars === "" && width !== 0) {
        full = false;
        at = blanks(line, at);
        continue;
      }
      if (width !== 0) {
        use(penOf(found));
        out += chars;
        full = at + width >= cols;
        if (at === 0 && line.isWrapped && !full && pen !== PLAIN) {
          use(PLAIN);
          out += "\x1b[K";
        }
      }
      at += Math.max(1, width);
    }
    const next = buffer.getLine(row + 1);
    if (row + 1 >= buffer.length || next === undefined) {
      break;
    }
    if (!next.isWrapped) {
      use(PLAIN);
      out += "\r\n";
    } else if (!full) {
      use(PLAIN);
      const last = penOf(line.getCell(cols - 1, cell));
      out += `\x1b[${cols}G  \x1b[A\x1b[${cols}G${last}\x1b[X${PLAIN}\x1b[B\r\x1b[X`;
    } else if (next.getCell(0, cell)?.getChars() === "") {
      use(PLAIN);
      out += " \r\x1b[X";
    }
  }
  use(PLAIN);
  return out;
}

function placeIn(term: Terminal, buffer: IBuffer): string {
  const { modes, cols, rows } = term;
  const away = buffer.type !== term.buffer.active.type;
  const own = inside(term, "_core", "_bufferService", "buffers", buffer.type === "normal" ? "normal" : "alt");
  const saved = {
    pen: penOf(inside(own, "savedCurAttrData")),
    x: Math.min(numberOr(inside(own, "savedX"), 0), cols - 1),
    y: Math.max(0, numberOr(inside(own, "savedY"), 0) - buffer.baseY),
    origin: inside(own, "savedOriginMode") === true,
    wrap: inside(own, "savedWraparoundMode") === false ? "\x1b[?7l" : "",
  };
  const { cursorX, cursorY, baseY } = buffer;
  const pen = away ? saved.pen : penOf(inside(term, "_core", "_inputHandler", "_curAttrData"));
  const origin = away ? saved.origin : modes.originMode;
  const top = numberOr(inside(own, "scrollTop"), 0);
  const bottom = numberOr(inside(own, "scrollBottom"), rows - 1);
  const start = [
    away
      ? ""
      : `${saved.origin ? "\x1b[?6h" : ""}${saved.wrap}${saved.pen}\x1b[${saved.y + 1};${saved.x + 1}H\x1b7\x1b[?6l\x1b[?7h`,
    top !== 0 || bottom !== rows - 1 ? `\x1b[${top + 1};${bottom + 1}r` : "",
    origin ? "\x1b[?6h" : "",
    `\x1b[${cursorY + 1 - (origin ? top : 0)};`,
  ].join("");
  const end = `${pen}${away ? saved.wrap : ""}`;
  if (cursorX < cols) {
    return `${start}${cursorX + 1}H${end}`;
  }
  const line = buffer.getLine(baseY + cursorY);
  const last = line?.getCell(cols - 1);
  const wide = last?.getWidth() === 0;
  const cell = wide ? line?.getCell(cols - 2) : last;
  return `${start}${cols - (wide ? 1 : 0)}H${penOf(cell)}${cell?.getChars() || " "}${end}`;
}

function settingsOf(term: Terminal): string {
  const { modes } = term;
  const core = inside(term, "_core");
  const own = inside(core, "coreService", "decPrivateModes");
  const way = MOUSE_WAY[String(inside(core, "mouseStateService", "activeEncoding"))];
  const shape = CURSOR_SHAPES[String(inside(own, "cursorStyle"))];
  const steady = inside(own, "cursorBlink") === false ? 1 : 0;
  return [
    modes.applicationCursorKeysMode ? "\x1b[?1h" : "",
    modes.applicationKeypadMode ? "\x1b=" : "",
    modes.bracketedPasteMode ? "\x1b[?2004h" : "",
    modes.sendFocusMode ? "\x1b[?1004h" : "",
    modes.reverseWraparoundMode ? "\x1b[?45h" : "",
    inside(own, "colorSchemeUpdates") === true ? "\x1b[?2031h" : "",
    modes.mouseTrackingMode === "none" ? "" : `\x1b[?${MOUSE[modes.mouseTrackingMode]}h`,
    way === undefined ? "" : `\x1b[?${way}h`,
    shape === undefined ? "" : `\x1b[${shape + steady} q`,
    placeIn(term, term.buffer.active),
    modes.wraparoundMode ? "" : "\x1b[?7l",
    modes.insertMode ? "\x1b[4h" : "",
    modes.showCursor ? "" : "\x1b[?25l",
    inside(core, "_charsetService", "charset") === undefined ? "" : "\x1b(0",
  ].join("");
}

export function pictureOf(term: Terminal, kept: number): string {
  const { normal, active } = term.buffer;
  const shell = linesOf(term, normal, Math.max(0, normal.length - term.rows - kept));
  const program =
    active.type === "normal"
      ? ""
      : `${placeIn(term, normal)}${FULL_SCREEN}${PLAIN}\x1b[?6l\x1b[?7h\x1b[2J\x1b[H${linesOf(term, active, active.baseY)}`;
  return `${shell}${program}${settingsOf(term)}`;
}
