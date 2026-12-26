const WORD = /[\p{L}\p{N}][\p{L}\p{N}\p{M}]*/gu;
const IN_WORD = /[\p{L}\p{N}\p{M}\uD800-\uDFFF]/u;
const MARK = /^\p{M}$/u;
const WORD_CHARS = 64;
const TEXT_WORDS_CHARS = 60_000;
const TERMS = 8;
const TERM_CHARS = 2;
const KNOWN_SIGNS = 4096;
export const READ_CHARS = 300_000;

const folded = new Map<string, string>();

function foldOne(char: string): string {
  const known = folded.get(char);
  if (known !== undefined) {
    return known;
  }
  const [base = char, ...rest] = char === "ı" || char === "İ" ? ["i"] : char.normalize("NFD");
  const lower = (rest.every((mark) => MARK.test(mark)) ? base : char).toLowerCase();
  const fold = lower.length === char.length ? lower : char;
  if (folded.size >= KNOWN_SIGNS) {
    folded.clear();
  }
  folded.set(char, fold);
  return fold;
}

export function fold(text: string): string {
  return text.replace(/[^\0-\x7f]/gu, foldOne).replace(/[A-Z]+/g, (run) => run.toLowerCase());
}

export function wordsOf(text: string): string[] {
  const words = new Set<string>();
  let left = TEXT_WORDS_CHARS;
  for (const [word] of fold(text).matchAll(WORD)) {
    const kept = word.length > WORD_CHARS ? word.slice(0, WORD_CHARS).toWellFormed() : word;
    if (!words.has(kept)) {
      left -= kept.length + 1;
      if (left < 0) {
        break;
      }
      words.add(kept);
    }
  }
  return [...words];
}

export function termsOf(query: string): string[] {
  const words = wordsOf(query.normalize("NFC"));
  const long = words.some((word) => word.length >= TERM_CHARS)
    ? words.filter((word) => word.length >= TERM_CHARS || /\p{N}/u.test(word))
    : words;
  return long.slice(0, TERMS);
}

export const isWhole = (term: string): boolean => term.length < TERM_CHARS;

export interface Part {
  readonly text: string;
  readonly hit: boolean;
}

const BEFORE = 50;
const WINDOW = 160;
const PIECE = 8192;
const SIGNS = /\*\*|`+|^#{1,6}\s+/gm;
const flat = (text: string): string => text.replace(SIGNS, "").replace(/\s+/g, " ");
const inPair = (text: string, at: number): boolean => /[\uDC00-\uDFFF]/.test(text.charAt(at));

function wordEnd(text: string, at: number): number {
  let end = Math.min(text.length, at);
  while (end < text.length && IN_WORD.test(text.charAt(end))) {
    end += 1;
  }
  return end;
}

interface Span {
  readonly from: number;
  readonly to: number;
}

function* spansIn(body: string, from: number, to: number, terms: readonly string[]): Generator<Span> {
  for (const { 0: word, index } of fold(body.slice(from, to)).matchAll(WORD)) {
    if (terms.some((term) => (isWhole(term) ? word === term : word.startsWith(term)))) {
      yield { from: from + index, to: from + index + word.length };
    }
  }
}

function firstHit(body: string, terms: readonly string[]): number {
  for (let from = 0; from < body.length; ) {
    const to = wordEnd(body, from + PIECE);
    for (const span of spansIn(body, from, to, terms)) {
      return span.from;
    }
    from = to;
  }
  return 0;
}

export function snippet(body: string, terms: readonly string[]): Part[] {
  const first = firstHit(body, terms);
  let start = Math.max(0, first - BEFORE);
  if (start > 0) {
    const gap = body.slice(start, first).search(/\s/);
    start += gap === -1 ? 0 : gap + 1;
  }
  start += inPair(body, start) ? 1 : 0;
  let end = Math.min(body.length, start + WINDOW);
  end -= inPair(body, end) ? 1 : 0;
  const parts: Part[] = [];
  const add = (text: string, hit: boolean): void => {
    const shown = flat(text);
    if (shown !== "") {
      parts.push({ text: shown, hit });
    }
  };
  let at = start;
  add(start > 0 ? "…" : "", false);
  for (const span of spansIn(body, first, wordEnd(body, end), terms)) {
    if (span.from >= end) {
      break;
    }
    add(body.slice(at, span.from), false);
    at = Math.min(end, span.to);
    add(body.slice(span.from, at), true);
  }
  add(body.slice(at, end), false);
  add(end < body.length ? "…" : "", false);
  return parts;
}
