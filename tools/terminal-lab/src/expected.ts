import { sh } from "./desktop";

export interface KeyCase {
  readonly press: string;
  readonly want: string;
  readonly from: string;
}

const NAMES: Readonly<Record<string, string>> = {
  kcuu1: "Up",
  kcud1: "Down",
  kcub1: "Left",
  kcuf1: "Right",
  khome: "Home",
  kend: "End",
  kich1: "Insert",
  kdch1: "Delete",
  kpp: "Prior",
  knp: "Next",
  kbs: "BackSpace",
  kcbt: "shift+Tab",
};
const EXTENDED: Readonly<Record<string, string>> = {
  UP: "Up",
  DN: "Down",
  LFT: "Left",
  RIT: "Right",
  HOM: "Home",
  END: "End",
  IC: "Insert",
  DC: "Delete",
  PRV: "Prior",
  NXT: "Next",
};
const MODIFIERS: Readonly<Record<number, string>> = {
  2: "shift+",
  3: "alt+",
  4: "alt+shift+",
  5: "ctrl+",
  6: "ctrl+shift+",
  7: "ctrl+alt+",
  8: "ctrl+alt+shift+",
};
const FUNCTION_ROWS = ["", "shift+", "ctrl+", "ctrl+shift+", "alt+", "alt+shift+"] as const;

const unescaped = (text: string): string =>
  text
    .replaceAll("\\E", "\x1b")
    .replace(/\^(.)/g, (_, char: string) =>
      char === "?" ? "\x7f" : String.fromCharCode(char.charCodeAt(0) & 31),
    );

export async function fromTerminfo(term = "xterm-256color"): Promise<KeyCase[]> {
  const listing = await sh(`infocmp -1 -x ${term}`);
  const cases: KeyCase[] = [];
  for (const line of listing.split("\n")) {
    const [, name, value] = /^\t(k\w+)=(.*),$/.exec(line) ?? [];
    if (name === undefined || value === undefined) {
      continue;
    }
    const want = unescaped(value);
    const plain = NAMES[name];
    if (plain !== undefined) {
      cases.push({ press: plain, want, from: name });
      continue;
    }
    const fn = /^kf(\d+)$/.exec(name);
    if (fn !== null) {
      const at = Number(fn[1]) - 1;
      const row = FUNCTION_ROWS[Math.floor(at / 12)];
      if (row !== undefined) {
        cases.push({ press: `${row}F${(at % 12) + 1}`, want, from: name });
      }
      continue;
    }
    const extended = /^k(UP|DN|LFT|RIT|HOM|END|IC|DC|PRV|NXT)([3-8]?)$/.exec(name);
    const key = EXTENDED[extended?.[1] ?? ""];
    const modifier = MODIFIERS[Number(extended?.[2] || 2)];
    if (extended !== null && key !== undefined && modifier !== undefined) {
      cases.push({ press: `${modifier}${key}`, want, from: name });
    }
  }
  return cases;
}

const APPLICATION = "\x1bO";

export function normalMode(cases: readonly KeyCase[]): KeyCase[] {
  return cases.map((one) =>
    one.want.startsWith(APPLICATION) && /^[A-DHF]$/.test(one.want.slice(2))
      ? { ...one, want: `\x1b[${one.want.slice(2)}`, from: `${one.from} (normal)` }
      : one,
  );
}

const LETTERS = "abcdefghijklmnopqrstuvwxyz";

export function controls(): KeyCase[] {
  return [
    ...[...LETTERS].map((letter, at) => ({
      press: `ctrl+${letter}`,
      want: String.fromCharCode(at + 1),
      from: "control",
    })),
    ...[...LETTERS].map((letter) => ({ press: `alt+${letter}`, want: `\x1b${letter}`, from: "meta" })),
    { press: "Escape", want: "\x1b", from: "ascii" },
    { press: "Return", want: "\r", from: "ascii" },
    { press: "Tab", want: "\t", from: "ascii" },
    { press: "KP_Enter", want: "\r", from: "ascii" },
    { press: "ctrl+space", want: "\0", from: "control" },
    { press: "alt+Return", want: "\x1b\r", from: "meta" },
    { press: "alt+BackSpace", want: "\x1b\x7f", from: "meta" },
    { press: "alt+period", want: "\x1b.", from: "meta" },
    { press: "space", want: " ", from: "ascii" },
  ];
}

const KEYSYMS: Readonly<Record<string, string>> = {
  ğ: "gbreve",
  Ğ: "Gbreve",
  ı: "idotless",
  İ: "Iabovedot",
  ş: "scedilla",
  Ş: "Scedilla",
  "€": "EuroSign",
};
const word = (char: string): string =>
  KEYSYMS[char] ?? `U${(char.codePointAt(0) ?? 0).toString(16).padStart(4, "0")}`;

export function characters(text: string): KeyCase[] {
  return [...text].map((char) => ({ press: word(char), want: char, from: `the sign ${char}` }));
}

export const LAYOUTS: Readonly<Record<string, readonly KeyCase[]>> = {
  us: [
    ...characters("abcXYZ0189`~!@#$%^&*()-_=+[]{}\\|;:'\",.<>/?"),
    { press: "ctrl+bracketleft", want: "\x1b", from: "control" },
    { press: "ctrl+backslash", want: "\x1c", from: "control" },
    { press: "ctrl+bracketright", want: "\x1d", from: "control" },
    { press: "ctrl+shift+6", want: "\x1e", from: "control" },
    { press: "ctrl+shift+minus", want: "\x1f", from: "control" },
  ],
  tr: [
    ...characters("ıIiİğĞüÜşŞöÖçÇqwxQWX0189\"é!'^+%&/()=?*\\-_,;.:<>|@#$€{}[]~´`"),
    { press: "dead_circumflex a", want: "â", from: "dead key" },
    { press: "dead_circumflex i", want: "î", from: "dead key" },
  ],
  "tr:f": [...characters("ıIiİğĞüÜşŞöÖçÇfgbvFGBV0189+*/=-_@#$\\|{}[]<>~")],
  de: [
    ...characters("zyZYäöüÄÖÜß0189!\"§$%&/()=?*+'#,.;:-_<>|@€{}[]\\~"),
    { press: "dead_acute e", want: "é", from: "dead key" },
    { press: "dead_circumflex o", want: "ô", from: "dead key" },
  ],
};
