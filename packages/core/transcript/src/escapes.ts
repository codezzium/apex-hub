const ESC = "\u001b";
const BEL = "\u0007";
const SEQUENCES = new RegExp(
  [
    `${ESC}\\][^${BEL}${ESC}]*(?:${BEL}|${ESC}\\\\)?`,
    `${ESC}[PX^_][^${ESC}]*(?:${ESC}\\\\)?`,
    `${ESC}\\[[0-?]*[ -/]*[@-~]?`,
    `${ESC}[ -/]*[0-~]?`,
  ].join("|"),
  "g",
);

export function withoutEscapes(text: string): string {
  return text.includes(ESC) ? text.replaceAll(SEQUENCES, "") : text;
}
