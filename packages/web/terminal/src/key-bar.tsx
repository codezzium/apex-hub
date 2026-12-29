import type { I18n } from "@apex-hub/web-kit";
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, ClipboardPaste } from "lucide-react";
import { type ReactNode, useEffect, useReducer } from "react";
import type { Face } from "./face";

const ARROWS = [
  { name: "ArrowUp", key: "up", Icon: ArrowUp },
  { name: "ArrowDown", key: "down", Icon: ArrowDown },
  { name: "ArrowLeft", key: "left", Icon: ArrowLeft },
  { name: "ArrowRight", key: "right", Icon: ArrowRight },
] as const;
const SIGNS = ["|", "/", "-", "~", "\\", "$", "&", "*"] as const;
const MORE = [
  { name: "PageUp", label: "PgUp" },
  { name: "PageDown", label: "PgDn" },
  { name: "Home", label: "Home" },
  { name: "End", label: "End" },
  { name: "Insert", label: "Ins" },
  { name: "Delete", label: "Del" },
] as const;
const FUNCTIONS = Array.from({ length: 12 }, (_, at) => `F${at + 1}`);

export function KeyBar({
  i18n,
  face,
  onPaste,
}: {
  readonly i18n: I18n;
  readonly face: Face;
  readonly onPaste: () => void;
}) {
  const [, redraw] = useReducer((count: number) => count + 1, 0);
  useEffect(() => {
    face.onHeld = redraw;
    return () => {
      face.onHeld = () => undefined;
    };
  }, [face]);
  const key = (name: string, label: ReactNode, press: () => void, more: object = {}): ReactNode => (
    <button
      key={name}
      type="button"
      className="term-key"
      onPointerDown={(event) => event.preventDefault()}
      onMouseDown={(event) => event.preventDefault()}
      onClick={press}
      {...more}
    >
      {label}
    </button>
  );
  const { ctrl, alt } = face.held;
  return (
    <div className="term-keys" role="toolbar" aria-label={i18n.t("term.keys")}>
      {key("Escape", "Esc", () => face.press("Escape"))}
      {key("Tab", "Tab", () => face.press("Tab"))}
      {key("ctrl", "Ctrl", () => face.hold("ctrl"), { "aria-pressed": ctrl })}
      {key("alt", "Alt", () => face.hold("alt"), { "aria-pressed": alt })}
      {ARROWS.map(({ name, key: word, Icon }) =>
        key(name, <Icon className="icon-sm" />, () => face.press(name), {
          "aria-label": i18n.t(`term.key.${word}`),
        }),
      )}
      {SIGNS.map((sign) => key(sign, sign, () => face.press(sign)))}
      {MORE.map(({ name, label }) => key(name, label, () => face.press(name)))}
      {FUNCTIONS.map((name) => key(name, name, () => face.press(name)))}
      {key("paste", <ClipboardPaste className="icon-sm" />, onPaste, { "aria-label": i18n.t("term.paste") })}
    </div>
  );
}
