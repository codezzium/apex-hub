import type { TerminalLook } from "@apex-hub/protocol/terminals";
import { Unicode11Addon } from "@xterm/addon-unicode11";
import { type ITerminalAddon, Terminal } from "@xterm/headless";
import { inside, pictureOf } from "./picture";

export const KEPT_LINES = 2000;

export const FIRST_COLORS: TerminalLook = {
  dark: true,
  foreground: "#e5e5e5",
  background: "#0a0a0a",
  cursor: "#fafafa",
};

export interface Screen {
  write(data: Uint8Array | string, parsed?: () => void): void;
  resize(cols: number, rows: number): void;
  reset(): void;
  whenFull(work: () => void): void;
  snapshot(): Promise<string>;
  colors(next: TerminalLook): void;
  dispose(): void;
}

const channel = (hex: string): string => `${hex}${hex}`;
const spoken = (color: string): string => {
  const [, red = "00", green = "00", blue = "00"] = /^#(..)(..)(..)$/.exec(color) ?? [];
  return `rgb:${channel(red)}/${channel(green)}/${channel(blue)}`;
};

export function createScreen(
  size: { readonly cols: number; readonly rows: number },
  onReply: (data: string) => void,
): Screen {
  const term = new Terminal({
    cols: size.cols,
    rows: size.rows,
    scrollback: KEPT_LINES,
    allowProposedApi: true,
    logLevel: "off",
  });
  term.loadAddon(new Unicode11Addon() as unknown as ITerminalAddon);
  term.unicode.activeVersion = "11";
  let colors = FIRST_COLORS;
  const scheme = (): string => `\x1b[?997;${colors.dark ? 1 : 2}n`;
  term.onData(onReply);
  for (const [code, name] of [
    [10, "foreground"],
    [11, "background"],
    [12, "cursor"],
  ] as const) {
    term.parser.registerOscHandler(code, (data) => {
      if (data !== "?") {
        return false;
      }
      onReply(`\x1b]${code};${spoken(colors[name])}\x1b\\`);
      return true;
    });
  }
  term.parser.registerCsiHandler({ prefix: "?", final: "n" }, ([asked]) => {
    if (asked !== 996) {
      return false;
    }
    onReply(scheme());
    return true;
  });
  return {
    write: (data, parsed) => term.write(data, parsed),
    resize: (cols, rows) => term.resize(cols, rows),
    reset: () => term.write("", () => term.reset()),
    whenFull: (work) =>
      term.write("", () => {
        if (term.buffer.active.type === "alternate") {
          work();
        }
      }),
    snapshot: () =>
      new Promise((resolve) => {
        term.write("", () => resolve(pictureOf(term, KEPT_LINES)));
      }),
    colors(next) {
      const turned = next.dark !== colors.dark;
      colors = next;
      if (turned && inside(term, "_core", "coreService", "decPrivateModes", "colorSchemeUpdates") === true) {
        onReply(scheme());
      }
    },
    dispose: () => term.dispose(),
  };
}
