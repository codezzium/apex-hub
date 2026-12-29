export type Platform = "windows" | "mac" | "other";

export interface KeyState {
  readonly platform: Platform;
  readonly selected: boolean;
  readonly fullScreen: boolean;
}

export type KeyChoice =
  | { readonly do: "type" }
  | { readonly do: "send"; readonly data: string }
  | { readonly do: "copy" | "paste" | "leave" | "nothing" };

type Pressed = Pick<KeyboardEvent, "type" | "key" | "code" | "ctrlKey" | "altKey" | "shiftKey" | "metaKey">;

const PAGING: Readonly<Record<string, number>> = { Insert: 2, PageUp: 5, PageDown: 6 };
const TYPE: KeyChoice = { do: "type" };
const SIGNS: ReadonlySet<string> = new Set(["@", "[", "\\", "]", "^", "_"]);
const NOTHING: KeyChoice = { do: "nothing" };

export function platformOf(userAgent: string): Platform {
  return /windows/i.test(userAgent) ? "windows" : /mac|iphone|ipad/i.test(userAgent) ? "mac" : "other";
}

export function choiceFor(event: Pressed, { platform, selected, fullScreen }: KeyState): KeyChoice {
  const { type, key, code, ctrlKey, altKey, shiftKey, metaKey } = event;
  if (key === "Alt" || key === "AltGraph") {
    return NOTHING;
  }
  if (type !== "keydown" || metaKey) {
    return TYPE;
  }
  if (ctrlKey && !altKey && !shiftKey && code === "Backquote") {
    return { do: "leave" };
  }
  const paging = PAGING[key];
  if (paging !== undefined && (ctrlKey || altKey) && !(ctrlKey && key === "Insert" && !altKey && !shiftKey)) {
    const modifier = 1 + (shiftKey ? 1 : 0) + (altKey ? 2 : 0) + (ctrlKey ? 4 : 0);
    return { do: "send", data: `\x1b[${paging};${modifier}~` };
  }
  if (platform === "mac") {
    return TYPE;
  }
  if (altKey) {
    return !ctrlKey && [...key].length === 1 && key !== " " ? { do: "send", data: `\x1b${key}` } : TYPE;
  }
  const letter = key.toLowerCase();
  if (ctrlKey && letter === "c" && (shiftKey || selected)) {
    return { do: "copy" };
  }
  if (ctrlKey && letter === "v" && (shiftKey || platform === "windows")) {
    return { do: "paste" };
  }
  if (key === "Insert" && ctrlKey !== shiftKey) {
    return { do: ctrlKey ? "copy" : "paste" };
  }
  if (key === "Backspace" && ctrlKey && !shiftKey && !fullScreen) {
    return { do: "send", data: "\x17" };
  }
  if (ctrlKey && (/^[a-z]$/.test(letter) || SIGNS.has(key))) {
    return { do: "send", data: withHeld(key, { ctrl: true, alt: false }) };
  }
  return TYPE;
}

export interface Held {
  readonly ctrl: boolean;
  readonly alt: boolean;
}

const BARE: Readonly<Record<string, string>> = {
  Escape: "\x1b",
  Tab: "\t",
  Enter: "\r",
  Backspace: "\x7f",
};
const CURSOR: Readonly<Record<string, string>> = {
  ArrowUp: "A",
  ArrowDown: "B",
  ArrowRight: "C",
  ArrowLeft: "D",
  Home: "H",
  End: "F",
};
const TILDE: Readonly<Record<string, number>> = {
  Insert: 2,
  Delete: 3,
  PageUp: 5,
  PageDown: 6,
  F5: 15,
  F6: 17,
  F7: 18,
  F8: 19,
  F9: 20,
  F10: 21,
  F11: 23,
  F12: 24,
};
const FIRST_FOUR: Readonly<Record<string, string>> = { F1: "P", F2: "Q", F3: "R", F4: "S" };

export function sequenceFor(name: string, { ctrl, alt }: Held, applicationCursor: boolean): string {
  const modifier = 1 + (alt ? 2 : 0) + (ctrl ? 4 : 0);
  const bare = BARE[name];
  if (bare !== undefined) {
    return `${alt ? "\x1b" : ""}${bare}`;
  }
  const cursor = CURSOR[name];
  if (cursor !== undefined) {
    return modifier > 1 ? `\x1b[1;${modifier}${cursor}` : `\x1b${applicationCursor ? "O" : "["}${cursor}`;
  }
  const first = FIRST_FOUR[name];
  if (first !== undefined) {
    return modifier > 1 ? `\x1b[1;${modifier}${first}` : `\x1bO${first}`;
  }
  const tilde = TILDE[name];
  return tilde === undefined
    ? withHeld(name, { ctrl, alt })
    : `\x1b[${tilde}${modifier > 1 ? `;${modifier}` : ""}~`;
}

const CONTROLS: Readonly<Record<string, string>> = {
  " ": "\0",
  "@": "\0",
  "2": "\0",
  "[": "\x1b",
  "3": "\x1b",
  "\\": "\x1c",
  "4": "\x1c",
  "]": "\x1d",
  "5": "\x1d",
  "^": "\x1e",
  "6": "\x1e",
  _: "\x1f",
  "-": "\x1f",
  "/": "\x1f",
  "7": "\x1f",
  "?": "\x7f",
  "8": "\x7f",
  ı: "\t",
  İ: "\t",
};

export function withHeld(text: string, { ctrl, alt }: Held): string {
  const [first = "", ...rest] = [...text];
  const lower = first.toLowerCase();
  const pressed = !ctrl
    ? first
    : /^[a-z]$/.test(lower)
      ? String.fromCharCode(lower.charCodeAt(0) - 96)
      : (CONTROLS[first] ?? first);
  return `${alt && first !== "" ? "\x1b" : ""}${pressed}${rest.join("")}`;
}
