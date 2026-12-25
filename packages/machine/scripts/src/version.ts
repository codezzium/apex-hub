const READ_CHARS = 4096;
const VERSION = /^\d{1,6}\.\d{1,6}\.\d{1,6}(?:[-+][0-9A-Za-z.-]{1,40})?$/;

export const LEAST_CLAUDE = "2.1.150";

export function readClaudeVersion(output: string): string | null {
  return (
    output
      .slice(0, READ_CHARS)
      .split(/\s/)
      .find((word) => VERSION.test(word)) ?? null
  );
}

function numbersOf(version: string): readonly number[] | null {
  const match = /^(\d{1,6})\.(\d{1,6})\.(\d{1,6})(?:[-+]|$)/.exec(version);
  return match === null ? null : match.slice(1).map(Number);
}

export function isOldClaude(version: string, least: string = LEAST_CLAUDE): boolean {
  const have = numbersOf(version);
  const need = numbersOf(least);
  if (have === null || need === null) {
    return false;
  }
  const at = need.findIndex((part, index) => part !== have[index]);
  return at !== -1 && (have[at] ?? 0) < (need[at] ?? 0);
}
