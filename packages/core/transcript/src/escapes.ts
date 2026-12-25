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

const LOGIN_ADVICE = /\s?·?\s?please run \/login\.?/i;

export function withoutLoginAdvice(text: string): string {
  return text.replace(LOGIN_ADVICE, "").trim();
}
