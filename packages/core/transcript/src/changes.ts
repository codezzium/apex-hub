import { withVisibleSigns } from "./signs";

export type ChangeSign = " " | "-" | "+";

export interface ChangedRun {
  readonly at: number;
  readonly sign: ChangeSign;
  readonly margin: string;
  readonly text: string;
}

export interface Changes {
  readonly runs: readonly ChangedRun[];
  readonly added: number;
  readonly removed: number;
  readonly hidden: number;
  readonly cut: boolean;
  readonly short: boolean;
}

type Json = Readonly<Record<string, unknown>>;
type Line = readonly [sign: ChangeSign, text: string, number: number | string];

const SHORT_LINES = 24;
const LINE_LIMIT = 400;
const CHAR_LIMIT = 2000;
const CELL_LIMIT = 1_000_000;
const CONTEXT = 3;
const GAP: Line = [" ", "", "…"];

const isObject = (value: unknown): value is Json => typeof value === "object" && value !== null;

const isPlace = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 0;

function* linesOf(text: string): Generator<string> {
  for (let from = 0; from < text.length; ) {
    const end = text.indexOf("\n", from);
    const to = end < 0 ? text.length : end;
    yield text.slice(from, to);
    from = to + 1;
  }
}

const BARE_END = /(?:^|[^\r])\n/;

function evenEnds(texts: readonly string[]): readonly string[] {
  return texts.some((text) => BARE_END.test(text))
    ? texts
    : texts.map((text) => text.replaceAll("\r\n", "\n"));
}

const isMark = (line: unknown): boolean => typeof line === "string" && line.startsWith("\\");

const endWithReturns = (hunks: readonly unknown[]): boolean =>
  hunks.every(
    (hunk) =>
      isObject(hunk) &&
      Array.isArray(hunk.lines) &&
      hunk.lines.every(
        (line: unknown, at, all) =>
          isMark(line) || isMark(all[at + 1]) || (typeof line === "string" && line.endsWith("\r")),
      ),
  );

function* patched(hunks: readonly unknown[]): Generator<Line | null> {
  const returns = endWithReturns(hunks);
  for (const hunk of hunks) {
    if (!isObject(hunk) || !isPlace(hunk.oldStart) || !isPlace(hunk.newStart) || !Array.isArray(hunk.lines)) {
      return yield null;
    }
    let before = hunk.oldStart;
    let after = hunk.newStart;
    yield GAP;
    for (const [at, line] of hunk.lines.entries()) {
      const sign = typeof line === "string" ? line[0] : null;
      if (sign === " " || sign === "-" || sign === "+") {
        const end = returns && !isMark(hunk.lines[at + 1]) ? -1 : undefined;
        yield [sign, line.slice(1, end), sign === "-" ? before : after];
        before += sign === "+" ? 0 : 1;
        after += sign === "-" ? 0 : 1;
      } else if (sign !== "\\") {
        return yield null;
      }
    }
  }
}

function* written(content: string): Generator<Line> {
  let number = 0;
  for (const line of evenEnds([content]).flatMap((text) => [...linesOf(text)])) {
    yield ["+", line, ++number];
  }
}

const isEnded = (text: string): boolean => text === "" || text.endsWith("\n");

function linesOfBoth(old: string, next: string): readonly [string[], string[]] {
  const [before = "", after = ""] = evenEnds([old, next]);
  const sameEnd = isEnded(before) === isEnded(after);
  const split = (text: string): string[] => [
    ...linesOf(text),
    ...(!sameEnd && text.endsWith("\n") ? [""] : []),
  ];
  return [split(before), split(after)];
}

function compared([a, b]: readonly [readonly string[], readonly string[]]): readonly Line[] {
  let start = 0;
  while (start < a.length && a[start] === b[start]) {
    start++;
  }
  let end = a.length;
  let last = b.length;
  while (end > start && last > start && a[end - 1] === b[last - 1]) {
    end--;
    last--;
  }
  const width = last - start + 1;
  const cells = (end - start + 1) * width;
  const table = new Uint16Array(cells > CELL_LIMIT ? 0 : cells);
  const pairs = table.length === 0 && end === last;
  const place = (i: number, j: number): number => (i - start) * width + j - start;
  const common = (i: number, j: number): number => table[place(i, j)] ?? 0;
  for (let i = end; table.length > 0 && i-- > start; ) {
    for (let j = last; j-- > start; ) {
      table[place(i, j)] =
        a[i] === b[j] ? common(i + 1, j + 1) + 1 : Math.max(common(i + 1, j), common(i, j + 1));
    }
  }
  const lines: Line[] = [];
  for (let i = 0, j = 0; i < a.length || j < b.length; ) {
    if (i < end && j < last ? a[i] === b[j] : i >= end && j >= last) {
      lines.push([" ", a[i++] ?? "", ""]);
      j++;
    } else if (pairs) {
      let until = i;
      while (until < end && a[until] !== b[j + until - i]) {
        until++;
      }
      for (const line of a.slice(i, until)) {
        lines.push(["-", line, ""]);
      }
      for (const line of b.slice(j, j + until - i)) {
        lines.push(["+", line, ""]);
      }
      j += until - i;
      i = until;
    } else if (j >= last || (i < end && common(i + 1, j) >= common(i, j + 1))) {
      lines.push(["-", a[i++] ?? "", ""]);
    } else {
      lines.push(["+", b[j++] ?? "", ""]);
    }
  }
  return lines.map((line, at) =>
    lines.slice(Math.max(0, at - CONTEXT), at + CONTEXT + 1).some(([sign]) => sign !== " ") ? line : GAP,
  );
}

function drawn(source: Iterable<Line | null>): Changes | null {
  const runs: { at: number; sign: ChangeSign; margin: string; text: string }[] = [];
  const lines: Line[] = [];
  const count = { " ": 0, "-": 0, "+": 0 };
  let total = 0;
  let gap = false;
  for (const line of source) {
    if (line === null) {
      return null;
    }
    if (line === GAP) {
      gap = total > 0;
      continue;
    }
    count[line[0]]++;
    if (++total <= LINE_LIMIT) {
      lines.push(...(gap ? [GAP, line] : [line]));
    }
    gap = false;
  }
  if (count["+"] + count["-"] === 0) {
    return null;
  }
  const hidden = Math.max(0, total - LINE_LIMIT);
  const wide = Math.max(...lines.map(([, , number]) => String(number).length));
  let cut = hidden > 0;
  for (const [at, [sign, line, number]] of lines.entries()) {
    const over = line.length - CHAR_LIMIT;
    cut ||= over > 0;
    const whole = line.slice(0, CHAR_LIMIT).replaceAll("\n", "").replaceAll("\r", "␍");
    const text = withVisibleSigns(whole) + (over > 0 ? `… (+${over})` : "");
    const margin = `${String(number).padStart(wide)} ${sign}`;
    const run = runs.at(-1);
    if (run?.sign === sign) {
      run.margin += `\n${margin}`;
      run.text += `\n${text}`;
    } else {
      runs.push({ at, sign, margin, text });
    }
  }
  return {
    runs,
    added: count["+"],
    removed: count["-"],
    hidden,
    cut,
    short: lines.length <= SHORT_LINES,
  };
}

function read(tool: string, input: Json, detail: Json | null): Changes | null {
  const patch = detail?.structuredPatch;
  const { content, old_string, new_string } = input;
  const shown = Array.isArray(patch) ? drawn(patched(patch)) : null;
  if (shown !== null) {
    return shown;
  }
  if (tool === "Write") {
    return typeof content === "string" && detail?.type !== "update" ? drawn(written(content)) : null;
  }
  return typeof old_string === "string" && typeof new_string === "string"
    ? drawn(compared(linesOfBoth(old_string, new_string)))
    : null;
}

const known = new WeakMap<Json, Changes | null>();

export function changesOf(tool: string, input: unknown, detail?: unknown): Changes | null {
  if ((tool !== "Edit" && tool !== "Write") || !isObject(input)) {
    return null;
  }
  const source = isObject(detail) ? detail : null;
  const key = source ?? input;
  const found = known.get(key);
  if (found !== undefined) {
    return found;
  }
  const changes = read(tool, input, source);
  known.set(key, changes);
  return changes;
}
