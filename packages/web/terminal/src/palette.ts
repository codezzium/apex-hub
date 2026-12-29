import type { TerminalLook } from "@apex-hub/protocol/terminals";
import type { ITheme } from "@xterm/xterm";

const DARK: ITheme = {
  background: "#0a0a0a",
  foreground: "#e5e5e5",
  cursor: "#fafafa",
  cursorAccent: "#0a0a0a",
  selectionBackground: "#3f4a5f",
  selectionInactiveBackground: "#33383f",
  scrollbarSliderBackground: "rgba(250, 250, 250, 0.16)",
  scrollbarSliderHoverBackground: "rgba(250, 250, 250, 0.28)",
  scrollbarSliderActiveBackground: "rgba(250, 250, 250, 0.36)",
  black: "#0a0a0a",
  red: "#cd3131",
  green: "#0dbc79",
  yellow: "#e5e510",
  blue: "#2472c8",
  magenta: "#bc3fbc",
  cyan: "#11a8cd",
  white: "#e5e5e5",
  brightBlack: "#666666",
  brightRed: "#f14c4c",
  brightGreen: "#23d18b",
  brightYellow: "#f5f543",
  brightBlue: "#3b8eea",
  brightMagenta: "#d670d6",
  brightCyan: "#29b8db",
  brightWhite: "#ffffff",
};

const LIGHT: ITheme = {
  background: "#ffffff",
  foreground: "#171717",
  cursor: "#0a0a0a",
  cursorAccent: "#ffffff",
  selectionBackground: "#b8d4fb",
  selectionInactiveBackground: "#dcdfe4",
  scrollbarSliderBackground: "rgba(10, 10, 10, 0.16)",
  scrollbarSliderHoverBackground: "rgba(10, 10, 10, 0.28)",
  scrollbarSliderActiveBackground: "rgba(10, 10, 10, 0.36)",
  black: "#171717",
  red: "#cd3131",
  green: "#107c10",
  yellow: "#949800",
  blue: "#0451a5",
  magenta: "#bc05bc",
  cyan: "#0598bc",
  white: "#d4d4d4",
  brightBlack: "#666666",
  brightRed: "#cd3131",
  brightGreen: "#14ce14",
  brightYellow: "#b5ba00",
  brightBlue: "#0451a5",
  brightMagenta: "#bc05bc",
  brightCyan: "#0598bc",
  brightWhite: "#f5f5f5",
};

export const themeFor = (dark: boolean): ITheme => (dark ? DARK : LIGHT);

export function lookFor(dark: boolean): TerminalLook {
  const { foreground = "", background = "", cursor = "" } = themeFor(dark);
  return { dark, foreground, background, cursor };
}
