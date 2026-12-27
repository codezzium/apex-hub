import type { ChangedRun, ChangeSign, Changes } from "@apex-hub/core-transcript";

const DRAWN_LINES = 2000;
const LINE_CHARS = 2000;
const SHORT_LINES = 24;
const HUNK = /^@@ -(\d{1,9})(?:,(\d{1,9}))? \+(\d{1,9})(?:,(\d{1,9}))? @@/;
const UNSEEN = /(?!\t)[\p{Cc}\u202a-\u202e\u2066-\u2069]/gu;
const DELETE = 127;

export interface PatchLine {
  readonly sign: ChangeSign;
  readonly text: string;
  readonly before: number;
  readonly after: number;
  readonly hunk: number;
  readonly unended: boolean;
}

function signOf(row: string): ChangeSign | null {
  const sign = row === "" ? " " : row[0];
  return sign === " " || sign === "-" || sign === "+" ? sign : null;
}

export function* patchLines(patch: string): Generator<PatchLine> {
  const rows = patch.replace(/\n$/, "").split("\n");
  let hunk = 0;
  let before = 0;
  let after = 0;
  let oldLeft = 0;
  let newLeft = 0;
  for (const [at, row] of rows.entries()) {
    const sign = oldLeft > 0 || newLeft > 0 ? signOf(row) : null;
    if (sign === null) {
      const [head, oldStart, oldLines = 1, newStart, newLines = 1] = HUNK.exec(row) ?? [];
      if (head !== undefined) {
        hunk++;
        before = Number(oldStart);
        after = Number(newStart);
        oldLeft = Number(oldLines);
        newLeft = Number(newLines);
      }
      continue;
    }
    const unended = rows[at + 1]?.startsWith("\\") === true;
    yield { sign, text: row.slice(1), before, after, hunk, unended };
    if (sign !== "+") {
      before++;
      oldLeft--;
    }
    if (sign !== "-") {
      after++;
      newLeft--;
    }
  }
}

function visible(char: string): string {
  const code = char.charCodeAt(0);
  return code < 32 ? String.fromCharCode(0x2400 + code) : code === DELETE ? "\u2421" : "\ufffd";
}

export function shownPath(path: string): string {
  return path.replace(/\t/g, "\u2409").replace(UNSEEN, visible);
}

export function shownLine(line: string): string {
  const over = line.length - LINE_CHARS;
  return line.slice(0, LINE_CHARS).replace(UNSEEN, visible) + (over > 0 ? `… (+${over})` : "");
}

export function withoutReturns(lines: readonly PatchLine[]): readonly string[] {
  const returns = lines.every(({ text, unended }) => unended || text.endsWith("\r"));
  return lines.map(({ text, unended }) => shownLine(returns && !unended ? text.slice(0, -1) : text));
}

const placeOf = ({ sign, before, after }: PatchLine): string => String(sign === "-" ? before : after);

function runsOf(lines: readonly PatchLine[]): readonly ChangedRun[] {
  const runs: { at: number; sign: ChangeSign; margin: string; text: string }[] = [];
  const wide = Math.max(...lines.map((line) => placeOf(line).length));
  const texts = withoutReturns(lines);
  const add = (at: number, sign: ChangeSign, place: string, text: string): void => {
    const margin = `${place.padStart(wide)} ${sign}`;
    const run = runs.at(-1);
    if (run?.sign === sign) {
      run.margin += `\n${margin}`;
      run.text += `\n${text}`;
    } else {
      runs.push({ at, sign, margin, text });
    }
  };
  for (const [index, line] of lines.entries()) {
    if (line.hunk !== (lines[index - 1]?.hunk ?? line.hunk)) {
      add(2 * index, " ", "…", "");
    }
    add(2 * index + 1, line.sign, placeOf(line), texts[index] ?? "");
  }
  return runs;
}

export function parseUnifiedPatch(patch: string): Changes | null {
  const drawn: PatchLine[] = [];
  const count = { " ": 0, "-": 0, "+": 0 };
  let total = 0;
  for (const line of patchLines(patch)) {
    count[line.sign]++;
    total++;
    if (total <= DRAWN_LINES) {
      drawn.push(line);
    }
  }
  if (count["-"] + count["+"] === 0) {
    return null;
  }
  return {
    runs: runsOf(drawn),
    added: count["+"],
    removed: count["-"],
    hidden: total - drawn.length,
    cut: total > drawn.length || drawn.some(({ text }) => text.length > LINE_CHARS),
    short: total <= SHORT_LINES,
  };
}
