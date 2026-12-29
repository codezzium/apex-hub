import type { TerminalFit } from "@apex-hub/protocol/terminals";
import { FitAddon } from "@xterm/addon-fit";
import { Unicode11Addon } from "@xterm/addon-unicode11";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { WebglAddon } from "@xterm/addon-webgl";
import { type IDisposable, type ITerminalAddon, Terminal } from "@xterm/xterm";
import { choiceFor, type Held, type Platform, platformOf, sequenceFor, withHeld } from "./keys";
import { themeFor } from "./palette";

const FONT =
  '"Hub Mono", "Symbols Nerd Font Mono", "MesloLGS NF", "JetBrainsMono Nerd Font", "CaskaydiaCove Nerd Font", ui-monospace, "Cascadia Mono", Menlo, Consolas, "DejaVu Sans Mono", monospace';
const FONT_WAIT_MS = 1500;
const LINES = 5000;
const DRAWN_MOST = 6;
const TAP_MS = 400;
const MENU_KEY_MS = 1000;
const LATE_LETTER_MS = 100;
const COMPOSING = 229;
const TAP_PX = 10;
const TAP_LOOK_MS = 40;
const COPY_CHARS = 1_000_000;
const NOT_HELD: Held = { ctrl: false, alt: false };

export interface FaceEvents {
  text(data: string): void;
  bytes(data: Uint8Array): void;
  leave(): void;
  web(address: string): void;
  copied(ok: boolean): void;
  used(): void;
}

export interface FaceOptions {
  readonly dark: boolean;
  readonly touch: boolean;
}

let fontsReady: Promise<unknown> | null = null;

export function loadFonts(): Promise<unknown> {
  fontsReady ??= Promise.race([
    Promise.allSettled(
      ["", "bold "].map((weight) => document.fonts?.load(`${weight}13px "Hub Mono"`) ?? Promise.resolve([])),
    ),
    new Promise((resolve) => setTimeout(resolve, FONT_WAIT_MS)),
  ]);
  return fontsReady;
}

const drawn = new Set<Face>();

function decoded(base64: string): string | null {
  try {
    return new TextDecoder().decode(Uint8Array.from(atob(base64), (char) => char.charCodeAt(0)));
  } catch {
    return null;
  }
}

export class Face {
  readonly element = document.createElement("div");
  readonly term: Terminal;
  private readonly fitter = new FitAddon();
  private readonly platform: Platform = platformOf(navigator.userAgent);
  private readonly parts: IDisposable[] = [];
  private painter: WebglAddon | null = null;
  private quiet = false;
  private ctrlDown = false;
  private menuKeyAt = Number.NEGATIVE_INFINITY;
  private heldNow: Held = NOT_HELD;
  private opened = false;
  private gone = false;
  onHeld: () => void = () => undefined;

  constructor(
    private readonly events: FaceEvents,
    { dark, touch }: FaceOptions,
  ) {
    this.element.className = "term-face";
    this.term = new Terminal({
      allowProposedApi: true,
      cursorBlink: true,
      cursorInactiveStyle: "outline",
      fontFamily: FONT,
      fontSize: touch ? 12 : 13,
      lineHeight: 1,
      logLevel: "off",
      minimumContrastRatio: 4.5,
      rescaleOverlappingGlyphs: true,
      scrollback: LINES,
      theme: themeFor(dark),
      linkHandler: { activate: (_event, address) => this.events.web(address) },
    });
    this.load(this.fitter);
    this.load(new Unicode11Addon());
    this.term.unicode.activeVersion = "11";
    this.load(new WebLinksAddon((_event, address) => this.events.web(address)));
    this.term.attachCustomKeyEventHandler((event) => this.onKey(event));
    this.parts.push(
      this.term.onData((data) => this.say(data)),
      this.term.onBinary((data) => {
        if (!this.quiet) {
          this.events.bytes(Uint8Array.from(data, (char) => char.charCodeAt(0)));
        }
      }),
    );
    this.leaveAnswersToHub();
    const watch = (event: KeyboardEvent): void => {
      this.ctrlDown = event.getModifierState("Control") && !event.getModifierState("AltGraph");
    };
    const guard = (event: BeforeUnloadEvent): void => {
      if (this.ctrlDown && this.focused) {
        this.ctrlDown = false;
        event.preventDefault();
      }
    };
    const unhold = (): void => {
      this.ctrlDown = false;
    };
    window.addEventListener("keydown", watch, true);
    window.addEventListener("keyup", watch, true);
    window.addEventListener("blur", unhold);
    window.addEventListener("beforeunload", guard);
    this.parts.push({
      dispose: () => {
        window.removeEventListener("keydown", watch, true);
        window.removeEventListener("keyup", watch, true);
        window.removeEventListener("blur", unhold);
        window.removeEventListener("beforeunload", guard);
      },
    });
    this.element.addEventListener("contextmenu", (event) => {
      const byKey = performance.now() - this.menuKeyAt < MENU_KEY_MS;
      if (byKey || (this.term.modes.mouseTrackingMode !== "none" && !event.shiftKey)) {
        event.preventDefault();
      }
    });
    this.element.addEventListener("focusin", () => this.events.used());
    this.takeLateLetters();
    this.watchTaps();
  }

  get focused(): boolean {
    return this.element.contains(document.activeElement);
  }

  get held(): Held {
    return this.heldNow;
  }

  attach(place: HTMLElement): void {
    if (this.gone) {
      return;
    }
    place.append(this.element);
    this.draw();
    if (this.opened) {
      this.term.refresh(0, this.term.rows - 1);
    } else {
      this.opened = true;
      this.term.open(this.element);
      const field = this.term.textarea;
      field?.setAttribute("enterkeyhint", "enter");
      field?.setAttribute("inputmode", "text");
    }
  }

  detach(): void {
    this.element.remove();
  }

  fit(): TerminalFit | null {
    const size = this.opened && this.element.isConnected ? this.fitter.proposeDimensions() : undefined;
    return size === undefined || !(size.cols >= 2) || !(size.rows >= 1)
      ? null
      : { cols: Math.min(1000, size.cols), rows: Math.min(500, size.rows) };
  }

  resize({ cols, rows }: TerminalFit): void {
    if (cols !== this.term.cols || rows !== this.term.rows) {
      this.term.resize(cols, rows);
    }
  }

  show({ cols, rows }: TerminalFit, picture: string, shown: () => void): void {
    this.term.write("", () => {
      this.quiet = true;
    });
    this.resize({ cols, rows });
    this.term.write(`\x1bc\x1b[?25h\x1b[?2026h${picture}\x1b[?2026l`, () => {
      this.quiet = false;
      shown();
    });
  }

  write(data: Uint8Array, seen: () => void): void {
    this.term.write(data, seen);
  }

  focus(): void {
    this.term.focus();
  }

  paint(dark: boolean): void {
    this.term.options.theme = themeFor(dark);
  }

  hold(key: keyof Held): void {
    this.heldNow = { ...this.heldNow, [key]: !this.heldNow[key] };
    this.onHeld();
  }

  press(name: string): void {
    const data = sequenceFor(name, this.heldNow, this.term.modes.applicationCursorKeysMode);
    this.release();
    this.term.input(data, true);
  }

  copy(): void {
    const selected = this.term.getSelection();
    if (selected !== "") {
      this.toClipboard(selected);
      this.term.clearSelection();
    }
  }

  copyScreen(): void {
    const { active } = this.term.buffer;
    const lines = Array.from(
      { length: this.term.rows },
      (_, at) => active.getLine(active.viewportY + at)?.translateToString(true) ?? "",
    );
    this.toClipboard(lines.join("\n").trimEnd());
  }

  async paste(): Promise<boolean> {
    try {
      this.term.paste(await navigator.clipboard.readText());
      return true;
    } catch {
      return false;
    }
  }

  dispose(): void {
    if (!this.gone) {
      this.gone = true;
      drawn.delete(this);
      this.painter = null;
      for (const part of this.parts) {
        part.dispose();
      }
      this.term.dispose();
      this.element.remove();
    }
  }

  private load(addon: { activate(term: never): void; dispose(): void }): void {
    this.term.loadAddon(addon as unknown as ITerminalAddon);
  }

  private draw(): void {
    drawn.delete(this);
    drawn.add(this);
    if (this.painter === null) {
      try {
        const painter = new WebglAddon();
        painter.onContextLoss(() => this.undraw());
        this.load(painter);
        this.painter = painter;
      } catch {
        this.painter = null;
      }
    }
    for (const other of drawn) {
      if (drawn.size > DRAWN_MOST && !other.element.isConnected) {
        other.undraw();
      }
    }
  }

  private undraw(): void {
    drawn.delete(this);
    this.painter?.dispose();
    this.painter = null;
  }

  private say(data: string): void {
    if (this.quiet) {
      return;
    }
    const { ctrl, alt } = this.heldNow;
    if ((ctrl || alt) && !data.startsWith("\x1b")) {
      const pressed = withHeld(data, this.heldNow);
      this.release();
      this.events.text(pressed);
      return;
    }
    this.events.text(data);
  }

  private release(): void {
    if (this.heldNow.ctrl || this.heldNow.alt) {
      this.heldNow = NOT_HELD;
      this.onHeld();
    }
  }

  private onKey(event: KeyboardEvent): boolean {
    if (event.isComposing) {
      return false;
    }
    if (event.key === "F10" && event.shiftKey) {
      this.menuKeyAt = performance.now();
    }
    const choice = choiceFor(event, {
      platform: this.platform,
      selected: this.term.hasSelection(),
      fullScreen: this.term.buffer.active.type === "alternate",
    });
    switch (choice.do) {
      case "type":
        return true;
      case "paste":
        event.stopPropagation();
        return false;
      case "nothing":
        if (event.key === "Alt") {
          event.preventDefault();
        }
        return false;
      case "send":
        this.term.input(choice.data, true);
        break;
      case "copy":
        this.copy();
        break;
      case "leave":
        this.events.leave();
        break;
    }
    event.preventDefault();
    event.stopPropagation();
    return false;
  }

  private watchTaps(): void {
    let start: { readonly x: number; readonly y: number; readonly at: number } | null = null;
    this.element.addEventListener(
      "touchstart",
      ({ touches, timeStamp }) => {
        const [touch] = touches;
        start =
          touch === undefined || touches.length > 1
            ? null
            : { x: touch.clientX, y: touch.clientY, at: timeStamp };
      },
      { capture: true, passive: true },
    );
    this.element.addEventListener(
      "touchend",
      ({ changedTouches, timeStamp }) => {
        const [touch] = changedTouches;
        const from = start;
        start = null;
        if (
          touch === undefined ||
          from === null ||
          timeStamp - from.at > TAP_MS ||
          Math.hypot(touch.clientX - from.x, touch.clientY - from.y) > TAP_PX
        ) {
          return;
        }
        this.term.focus();
        const { clientX, clientY } = touch;
        const screen = this.element.querySelector(".xterm-screen");
        const mouse = (type: string, buttons: number): void => {
          screen?.dispatchEvent(
            new MouseEvent(type, { bubbles: true, cancelable: true, clientX, clientY, button: 0, buttons }),
          );
        };
        mouse("mousemove", 0);
        setTimeout(() => {
          mouse("mousedown", 1);
          mouse("mouseup", 0);
        }, TAP_LOOK_MS);
      },
      { capture: true, passive: true },
    );
  }

  private takeLateLetters(): void {
    let emptied = false;
    let composed = false;
    let before = "";
    this.element.addEventListener(
      "compositionend",
      (event) => {
        emptied = event.data === "";
        setTimeout(() => {
          emptied = false;
        }, LATE_LETTER_MS);
      },
      true,
    );
    this.element.addEventListener(
      "keydown",
      (event) => {
        emptied = false;
        composed = event.keyCode === COMPOSING;
      },
      true,
    );
    this.element.addEventListener(
      "beforeinput",
      ({ target }) => {
        before = target instanceof HTMLTextAreaElement ? target.value : "";
      },
      true,
    );
    this.element.addEventListener(
      "input",
      (event) => {
        const { target } = event;
        if (
          !(event instanceof InputEvent) ||
          event.isComposing ||
          !(emptied || composed) ||
          !(target instanceof HTMLTextAreaElement)
        ) {
          return;
        }
        const typed =
          event.inputType === "insertText"
            ? (event.data ?? "")
            : event.inputType === "deleteContentBackward"
              ? "\x7f"
              : "";
        if (typed !== "") {
          emptied = false;
          event.stopImmediatePropagation();
          target.value = before;
          this.term.input(typed, true);
        }
      },
      true,
    );
  }

  private toClipboard(text: string): void {
    const write = navigator.clipboard?.writeText(text) ?? Promise.reject(new Error("no clipboard"));
    write.then(
      () => this.events.copied(true),
      () => this.events.copied(false),
    );
  }

  private leaveAnswersToHub(): void {
    const { parser } = this.term;
    const swallow = (): boolean => true;
    for (const id of [
      { final: "c" },
      { prefix: ">", final: "c" },
      { prefix: "=", final: "c" },
      { final: "n" },
      { prefix: "?", final: "n" },
      { intermediates: "$", final: "p" },
      { prefix: "?", intermediates: "$", final: "p" },
      { prefix: ">", final: "q" },
    ]) {
      this.parts.push(parser.registerCsiHandler(id, swallow));
    }
    this.parts.push(parser.registerDcsHandler({ intermediates: "$", final: "q" }, swallow));
    for (const code of [4, 10, 11, 12]) {
      this.parts.push(parser.registerOscHandler(code, (data) => /(?:^|;)\?/.test(data)));
    }
    this.parts.push(
      parser.registerOscHandler(52, (data) => {
        const [, sent = ""] = data.split(";");
        const text = sent === "?" || sent.length > COPY_CHARS || this.quiet ? null : decoded(sent);
        if (text !== null && text !== "" && this.focused) {
          this.toClipboard(text);
        }
        return true;
      }),
    );
  }
}
