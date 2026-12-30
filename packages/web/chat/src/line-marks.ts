import type { Diff } from "./diff-blocks";
import { patchLines, shownLine } from "./patch-lines";

export type MarkTone = "added" | "changed" | "deleted";

export interface LineMark {
  readonly tone: MarkTone;
  readonly from: number;
  readonly lines: number;
}

export function lineMarks(patch: string): readonly LineMark[] {
  const marks: LineMark[] = [];
  let gone = 0;
  let come = 0;
  let from = 0;
  const close = (): void => {
    if (gone + come > 0) {
      marks.push({ tone: come === 0 ? "deleted" : gone === 0 ? "added" : "changed", from, lines: come });
    }
    gone = 0;
    come = 0;
  };
  let hunk = 0;
  for (const line of patchLines(patch)) {
    if (line.hunk !== hunk || line.sign === " " || (line.sign === "-" && come > 0)) {
      close();
    }
    hunk = line.hunk;
    if (line.sign === " ") {
      continue;
    }
    if (gone + come === 0) {
      from = line.after;
    }
    if (line.sign === "-") {
      gone++;
    } else {
      come++;
    }
  }
  close();
  return marks;
}

export function linesOfText(text: string): readonly string[] {
  const lines = text.split("\n");
  if (lines.length > 1 && lines.at(-1) === "") {
    lines.pop();
  }
  const returns = lines.slice(0, -1).every((line) => line.endsWith("\r"));
  return lines.map((line) => shownLine(returns && line.endsWith("\r") ? line.slice(0, -1) : line));
}

const DRAWN_LINES = 20_000;

export function plainDiff(lines: readonly string[]): Diff {
  const now = lines.slice(0, DRAWN_LINES);
  return {
    blocks: [
      {
        kind: "same",
        at: 0,
        lines: now.map((text, at) => ({ before: at + 1, after: at + 1, text, at })),
      },
    ],
    added: 0,
    removed: 0,
    left: lines.length - now.length,
    digits: String(now.length).length,
    old: [],
    now,
  };
}
