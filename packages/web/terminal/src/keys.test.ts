import { describe, expect, test } from "bun:test";
import { choiceFor, type KeyState, platformOf, sequenceFor, withHeld } from "./keys";

const windows: KeyState = { platform: "windows", selected: false, fullScreen: false };
const press = (key: string, words = "", more: { code?: string; type?: string } = {}) => ({
  type: more.type ?? "keydown",
  key,
  code: more.code ?? "",
  ctrlKey: words.includes("ctrl"),
  altKey: words.includes("alt"),
  shiftKey: words.includes("shift"),
  metaKey: words.includes("meta"),
});
const does = (key: string, words = "", state: Partial<KeyState> = {}, more = {}) =>
  choiceFor(press(key, words, more), { ...windows, ...state });

describe("what a key press does", () => {
  test("function keys, arrows and letters are left to the terminal", () => {
    for (const key of [
      "F1",
      "F5",
      "F10",
      "F11",
      "F12",
      "ArrowUp",
      "Home",
      "Tab",
      "Escape",
      "Enter",
      "a",
      "ğ",
    ]) {
      expect(does(key)).toEqual({ do: "type" });
    }
    expect(does("F10", "shift")).toEqual({ do: "type" });
    expect(does("ArrowLeft", "ctrl")).toEqual({ do: "type" });
  });

  test("Alt and AltGr alone never reach the browser's menu nor the terminal", () => {
    expect(does("Alt")).toEqual({ do: "nothing" });
    expect(does("Alt", "", {}, { type: "keyup" })).toEqual({ do: "nothing" });
    expect(does("AltGraph", "ctrl alt")).toEqual({ do: "nothing" });
  });

  test("signs typed with AltGr on Windows stay signs", () => {
    for (const key of ["@", "#", "{", "[", "]", "}", "\\", "|", "~", "€"]) {
      expect(does(key, "ctrl alt")).toEqual({ do: "type" });
    }
  });

  test("copy and paste work as on Windows, and Ctrl+C still stops a program", () => {
    expect(does("c", "ctrl")).toEqual({ do: "send", data: "\x03" });
    expect(does("c", "ctrl", { selected: true })).toEqual({ do: "copy" });
    expect(does("C", "ctrl shift")).toEqual({ do: "copy" });
    expect(does("v", "ctrl")).toEqual({ do: "paste" });
    expect(does("v", "ctrl", { platform: "other" })).toEqual({ do: "send", data: "\x16" });
    expect(does("V", "ctrl shift", { platform: "other" })).toEqual({ do: "paste" });
    expect(does("Insert", "shift")).toEqual({ do: "paste" });
    expect(does("Insert", "ctrl")).toEqual({ do: "copy" });
    expect(does("Insert")).toEqual({ do: "type" });
  });

  test("a Mac keeps its own keys", () => {
    expect(does("c", "ctrl", { platform: "mac", selected: true })).toEqual({ do: "type" });
    expect(does("v", "meta", { platform: "mac" })).toEqual({ do: "type" });
    expect(does("ƒ", "alt", { platform: "mac" })).toEqual({ do: "type" });
  });

  test("Ctrl and Alt follow the sign on the key, whatever the layout", () => {
    expect(does("i", "ctrl")).toEqual({ do: "send", data: "\t" });
    expect(does(".", "alt")).toEqual({ do: "send", data: "\x1b." });
    expect(does("ş", "alt")).toEqual({ do: "send", data: "\x1bş" });
    expect(does("[", "ctrl", { platform: "other" })).toEqual({ do: "send", data: "\x1b" });
    expect(does("с", "ctrl")).toEqual({ do: "type" });
  });

  test("the paging keys keep their modifiers, and Shift alone scrolls", () => {
    expect(does("PageDown", "ctrl")).toEqual({ do: "send", data: "\x1b[6;5~" });
    expect(does("PageUp", "alt shift")).toEqual({ do: "send", data: "\x1b[5;4~" });
    expect(does("Insert", "alt")).toEqual({ do: "send", data: "\x1b[2;3~" });
    expect(does("PageUp", "shift")).toEqual({ do: "type" });
  });

  test("Ctrl+Backspace takes a word in the shell and stays itself in a program", () => {
    expect(does("Backspace", "ctrl")).toEqual({ do: "send", data: "\x17" });
    expect(does("Backspace", "ctrl", { fullScreen: true })).toEqual({ do: "type" });
  });

  test("the key left of 1 with Ctrl goes back to the chat on every layout", () => {
    expect(does('"', "ctrl", {}, { code: "Backquote" })).toEqual({ do: "leave" });
    expect(does('"', "", {}, { code: "Backquote" })).toEqual({ do: "type" });
  });

  test("the platform is read from the browser", () => {
    expect(platformOf("Mozilla/5.0 (Windows NT 10.0; Win64; x64)")).toBe("windows");
    expect(platformOf("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)")).toBe("mac");
    expect(platformOf("Mozilla/5.0 (X11; Linux x86_64)")).toBe("other");
  });
});

describe("the key bar", () => {
  const none = { ctrl: false, alt: false };

  test("sends what a keyboard sends, in both cursor modes", () => {
    expect(sequenceFor("ArrowUp", none, false)).toBe("\x1b[A");
    expect(sequenceFor("ArrowUp", none, true)).toBe("\x1bOA");
    expect(sequenceFor("ArrowRight", { ctrl: true, alt: false }, true)).toBe("\x1b[1;5C");
    expect(sequenceFor("F1", none, true)).toBe("\x1bOP");
    expect(sequenceFor("F10", none, false)).toBe("\x1b[21~");
    expect(sequenceFor("F12", { ctrl: true, alt: true }, false)).toBe("\x1b[24;7~");
    expect(sequenceFor("PageDown", { ctrl: true, alt: false }, false)).toBe("\x1b[6;5~");
    expect(sequenceFor("Escape", none, false)).toBe("\x1b");
    expect(sequenceFor("|", none, false)).toBe("|");
  });

  test("a held Ctrl or Alt goes with the next letter", () => {
    expect(withHeld("c", { ctrl: true, alt: false })).toBe("\x03");
    expect(withHeld("C", { ctrl: true, alt: false })).toBe("\x03");
    expect(withHeld("ı", { ctrl: true, alt: false })).toBe("\t");
    expect(withHeld("b", { ctrl: false, alt: true })).toBe("\x1bb");
    expect(withHeld("/", { ctrl: true, alt: false })).toBe("\x1f");
    expect(withHeld("", { ctrl: true, alt: true })).toBe("");
  });
});
