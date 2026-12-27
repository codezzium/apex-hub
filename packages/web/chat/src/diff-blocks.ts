import { type PatchLine, patchLines, withoutReturns } from "./patch-lines";

export type Span = readonly [from: number, to: number];

export interface SameLine {
  readonly before: number;
  readonly after: number;
  readonly text: string;
  readonly at: number;
}

export interface ChangedLine {
  readonly place: number;
  readonly text: string;
  readonly mark: Span | null;
  readonly at: number;
}

export type DiffBlock =
  | { readonly kind: "same" | "fold"; readonly at: number; readonly lines: readonly SameLine[] }
  | {
      readonly kind: "change";
      readonly at: number;
      readonly gone: readonly ChangedLine[];
      readonly come: readonly ChangedLine[];
    }
  | { readonly kind: "gap"; readonly at: number; readonly count: number };

export interface Diff {
  readonly blocks: readonly DiffBlock[];
  readonly added: number;
  readonly removed: number;
  readonly left: number;
  readonly digits: number;
  readonly old: readonly string[];
  readonly now: readonly string[];
}

const UNFOLDED_LINES = 3000;
const AROUND_LINES = 60;
const DRAWN_LINES = 6000;
const LOW_HALF = /[\udc00-\udfff]/;

function marksOf(gone: string, come: string): readonly [Span, Span] | null {
  const short = Math.min(gone.length, come.length);
  let head = 0;
  while (head < short && gone[head] === come[head]) {
    head++;
  }
  while (head > 0 && LOW_HALF.test(`${gone[head] ?? ""}${come[head] ?? ""}`)) {
    head--;
  }
  let tail = 0;
  while (tail < short - head && gone.at(-1 - tail) === come.at(-1 - tail)) {
    tail++;
  }
  while (tail > 0 && LOW_HALF.test(gone.at(-tail) ?? "")) {
    tail--;
  }
  const alike = gone.slice(0, head).trim().length + gone.slice(gone.length - tail).trim().length;
  return alike * 3 < Math.max(gone.trim().length, come.trim().length) || gone === come
    ? null
    : [
        [head, gone.length - tail],
        [head, come.length - tail],
      ];
}

function changeOf(
  at: number,
  lines: readonly PatchLine[],
  texts: readonly string[],
  places: readonly number[],
): DiffBlock {
  const side = (sign: "-" | "+") =>
    lines.flatMap((line, index) =>
      line.sign === sign
        ? [
            {
              place: sign === "-" ? line.before : line.after,
              text: texts[index] ?? "",
              mark: null,
              at: places[index] ?? 0,
            },
          ]
        : [],
    );
  const gone = side("-");
  const come = side("+");
  if (gone.length !== come.length) {
    return { kind: "change", at, gone, come };
  }
  const marks = gone.map(({ text }, index) => marksOf(text, come[index]?.text ?? ""));
  return {
    kind: "change",
    at,
    gone: gone.map((line, index) => ({ ...line, mark: marks[index]?.[0] ?? null })),
    come: come.map((line, index) => ({ ...line, mark: marks[index]?.[1] ?? null })),
  };
}

function folded(blocks: readonly DiffBlock[]): readonly DiffBlock[] {
  return blocks.flatMap((block, index): readonly DiffBlock[] => {
    if (block.kind !== "same") {
      return [block];
    }
    const { at, lines } = block;
    const head = index === 0 ? 0 : AROUND_LINES;
    const tail = lines.length - (index === blocks.length - 1 ? 0 : AROUND_LINES);
    if (tail - head < AROUND_LINES) {
      return [block];
    }
    const part = (kind: "same" | "fold", from: number, to: number): readonly DiffBlock[] =>
      from < to ? [{ kind, at: at + from, lines: lines.slice(from, to) }] : [];
    return [...part("same", 0, head), ...part("fold", head, tail), ...part("same", tail, lines.length)];
  });
}

const drawnIn = (block: DiffBlock): number =>
  block.kind === "same"
    ? block.lines.length
    : block.kind === "change"
      ? block.gone.length + block.come.length
      : 1;

function shortened(block: DiffBlock, room: number): DiffBlock {
  return block.kind === "same"
    ? { ...block, lines: block.lines.slice(0, room) }
    : block.kind === "change"
      ? {
          ...block,
          gone: block.gone.slice(0, room),
          come: block.come.slice(0, Math.max(0, room - block.gone.length)),
        }
      : block;
}

export function diffOf(patch: string): Diff | null {
  const lines = [...patchLines(patch)];
  const texts = withoutReturns(lines);
  const count = (sign: string): number => lines.filter((line) => line.sign === sign).length;
  const added = count("+");
  const removed = count("-");
  if (added + removed === 0) {
    return null;
  }
  const old: string[] = [];
  const now: string[] = [];
  const places = lines.map(({ sign }, index) => {
    const text = texts[index] ?? "";
    if (sign !== "+") {
      old.push(text);
    }
    if (sign !== "-") {
      now.push(text);
    }
    return (sign === "-" ? old : now).length - 1;
  });
  const blocks: DiffBlock[] = [];
  let start = 0;
  for (const [index, line] of lines.entries()) {
    const last = lines[index - 1];
    const next = lines[index + 1];
    if (last?.hunk !== line.hunk) {
      const count = line.before - (last === undefined ? 1 : last.before + (last.sign === "+" ? 0 : 1));
      if (count > 0) {
        blocks.push({ kind: "gap", at: index - 0.5, count });
      }
    }
    const same = line.sign === " ";
    const over =
      next === undefined ||
      next.hunk !== line.hunk ||
      (next.sign === " ") !== same ||
      (line.sign === "+" && next.sign === "-");
    if (!over) {
      continue;
    }
    const part = lines.slice(start, index + 1);
    const words = texts.slice(start, index + 1);
    const where = places.slice(start, index + 1);
    blocks.push(
      same
        ? {
            kind: "same",
            at: start,
            lines: part.map(({ before, after }, at) => ({
              before,
              after,
              text: words[at] ?? "",
              at: where[at] ?? 0,
            })),
          }
        : changeOf(start, part, words, where),
    );
    start = index + 1;
  }
  const drawn: DiffBlock[] = [];
  let room = DRAWN_LINES;
  let left = 0;
  for (const block of lines.length > UNFOLDED_LINES ? folded(blocks) : blocks) {
    const size = drawnIn(block);
    if (room > 0) {
      drawn.push(size > room ? shortened(block, room) : block);
    }
    left += Math.max(0, size - room);
    room = Math.max(0, room - size);
  }
  const last = lines.at(-1);
  return {
    blocks: drawn,
    added,
    removed,
    left,
    digits: String(Math.max(last?.before ?? 0, last?.after ?? 0)).length,
    old,
    now,
  };
}
