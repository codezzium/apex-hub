export interface RowWindow {
  readonly start: number;
  readonly end: number;
  readonly before: number;
  readonly after: number;
}

export interface WindowInput {
  readonly sizes: readonly number[];
  readonly top: number;
  readonly viewport: number;
  readonly stuck: boolean;
  readonly overscan: number;
  readonly fallback: number;
}

export interface Anchor {
  readonly key: string;
  readonly offset: number;
}

export function anchoredTop(
  rows: readonly { readonly key: string }[],
  sizes: readonly number[],
  anchor: Anchor | null,
): number | null {
  if (anchor === null) {
    return null;
  }
  let offset = 0;
  for (let index = 0; index < rows.length; index++) {
    const size = sizes[index] ?? 0;
    if (rows[index]?.key === anchor.key) {
      return Math.max(0, offset - Math.max(anchor.offset, -size));
    }
    offset += size;
  }
  return null;
}

const EMPTY: RowWindow = { start: 0, end: 0, before: 0, after: 0 };

function sum(sizes: readonly number[], from: number, to: number): number {
  let total = 0;
  for (let index = from; index < to; index++) {
    total += sizes[index] ?? 0;
  }
  return total;
}

function span(sizes: readonly number[], top: number, viewport: number, stuck: boolean, margin: number) {
  const count = sizes.length;
  if (stuck) {
    let start = count;
    let covered = 0;
    while (start > 0 && covered < viewport + margin) {
      start -= 1;
      covered += sizes[start] ?? 0;
    }
    return { start, end: count };
  }
  let offset = 0;
  let start = 0;
  while (start < count - 1 && offset + (sizes[start] ?? 0) <= top - margin) {
    offset += sizes[start] ?? 0;
    start += 1;
  }
  let end = start;
  while (end < count && offset < top + viewport + margin) {
    offset += sizes[end] ?? 0;
    end += 1;
  }
  return { start, end: Math.max(end, start + 1) };
}

function framed(sizes: readonly number[], start: number, end: number): RowWindow {
  const before = sum(sizes, 0, start);
  return { start, end, before, after: sum(sizes, end, sizes.length) };
}

export function rowWindow(input: WindowInput, previous: RowWindow | null = null): RowWindow {
  const { sizes, top, viewport, stuck, overscan, fallback } = input;
  const count = sizes.length;
  if (count === 0) {
    return EMPTY;
  }
  if (viewport <= 0) {
    return framed(sizes, Math.max(0, count - fallback), count);
  }
  const need = span(sizes, top, viewport, stuck, overscan / 2);
  if (previous !== null && previous.end <= count && previous.start < count) {
    const start = previous.start;
    const end = stuck ? count : previous.end;
    if (start <= need.start && end >= need.end && sum(sizes, start, end) <= viewport + overscan * 4) {
      return framed(sizes, start, end);
    }
  }
  const ideal = span(sizes, top, viewport, stuck, overscan);
  return framed(sizes, ideal.start, ideal.end);
}

export function sameWindow(a: RowWindow, b: RowWindow): boolean {
  return a.start === b.start && a.end === b.end && a.before === b.before && a.after === b.after;
}
