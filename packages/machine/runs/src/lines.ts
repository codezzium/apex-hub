export type RunStream = "out" | "err";

export interface RunLine {
  readonly stream: RunStream;
  readonly text: string;
  readonly from: number;
  readonly to: number;
  readonly complete: boolean;
}

export const MAX_LINE_BYTES = 16 * 1024 * 1024;
export const MAX_HELD_BYTES = 128 * 1024 * 1024;
export const OWNER_HELD_BYTES = 64 * 1024 * 1024;
export const LONG_BASE64_BYTES = 1024;

const NEWLINE = 0x0a;
const QUOTE = 0x22;
const COMMA = 0x2c;
const BACKSLASH = 0x5c;
const BRACE = 0x7b;
const PIECE_BYTES = 32 * 1024;
const NEIGHBOUR_BYTES = 512;
const WORD = Buffer.from('base64"');
const AS_KEY = Buffer.from('base64":"');
const AS_TYPE = Buffer.from('"type":"base64"');
const TYPE_BYTES = AS_TYPE.length - WORD.length;
const DATA_AFTER = /^(?:,"(?!data")[^"\\]*":(?:"(?:[^"\\]|\\.)*"|[^"\\,[\]{}]*))*,"data":"/;
const REQUEST = Buffer.from('"type":"control_request"');
const REQUEST_BYTES = 256;
const BASE64_BYTES = new Set(
  Buffer.from("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/="),
);
const FIRST_CAPACITY = 4096;
const KEPT_CAPACITY = 64 * 1024;

export class HeldBytes {
  private total = 0;

  constructor(
    private readonly most = MAX_HELD_BYTES,
    private readonly within: HeldBytes | null = null,
  ) {}

  get used(): number {
    return this.total;
  }

  swap(before: number, after: number): boolean {
    if (after > before && after > KEPT_CAPACITY && this.total - before + after > this.most) {
      return false;
    }
    if (this.within !== null && !this.within.swap(before, after)) {
      return false;
    }
    this.total += after - before;
    return true;
  }
}

const everyLine = new HeldBytes();

export function linesOfOwner(): HeldBytes {
  return new HeldBytes(OWNER_HELD_BYTES, everyLine);
}

export class LineSplitter {
  private held: Buffer = Buffer.alloc(0);
  private used = 0;
  private taken = 0;
  private looked = 0;
  private open: number | null = null;
  private cutting = false;
  private escaped = false;
  private dropping = false;
  private offset: number;

  constructor(
    private readonly stream: RunStream,
    start: number,
    private readonly emit: (lines: readonly RunLine[]) => void,
    private readonly maxLineBytes = MAX_LINE_BYTES,
    private readonly budget = everyLine,
  ) {
    this.offset = start;
  }

  get position(): number {
    return this.offset;
  }

  get received(): number {
    return this.offset + this.taken;
  }

  get pendingBytes(): number {
    return this.used;
  }

  push(chunk: Uint8Array): void {
    let rest = Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
    let newline = rest.indexOf(NEWLINE);
    const lines: RunLine[] = [];
    while (newline !== -1) {
      this.keep(rest.subarray(0, newline));
      lines.push(this.finish(true));
      rest = rest.subarray(newline + 1);
      newline = rest.indexOf(NEWLINE);
    }
    this.keep(rest);
    if (lines.length > 0) {
      this.emit(lines);
    }
  }

  flush(): void {
    if (this.taken > 0) {
      this.emit([this.finish(false)]);
    }
  }

  release(): void {
    this.hold(Buffer.alloc(0));
    this.used = 0;
  }

  private hold(next: Buffer): boolean {
    if (!this.budget.swap(this.held.length, next.length)) {
      return false;
    }
    this.held = next;
    return true;
  }

  private drop(): void {
    this.release();
    this.dropping = true;
  }

  private keep(part: Buffer): void {
    this.taken += part.length;
    if (part.length <= PIECE_BYTES && !this.cutting && !this.dropping) {
      this.add(part);
      return;
    }
    let rest = part;
    while (rest.length > 0 && !this.dropping) {
      if (this.cutting) {
        rest = this.afterValue(rest);
      } else {
        this.add(rest.subarray(0, PIECE_BYTES));
        rest = rest.subarray(PIECE_BYTES);
      }
    }
  }

  private add(piece: Buffer): void {
    const size = this.used + piece.length;
    if (size > this.held.length && !this.grow(size)) {
      this.drop();
      return;
    }
    piece.copy(this.held, this.used);
    this.used = size;
    if (size >= LONG_BASE64_BYTES && this.stream === "out" && this.held[0] === BRACE) {
      this.strip();
    }
    if ((this.open ?? this.used) > this.maxLineBytes) {
      this.drop();
    }
  }

  private grow(size: number): boolean {
    const grown = Buffer.alloc(
      Math.min(
        this.maxLineBytes + LONG_BASE64_BYTES + PIECE_BYTES,
        Math.max(size, this.held.length * 2, FIRST_CAPACITY),
      ),
    );
    this.held.copy(grown, 0, 0, this.used);
    return this.hold(grown);
  }

  private strip(): void {
    this.open = null;
    while (!this.cutting) {
      const at = this.held.subarray(0, this.used).indexOf(WORD, this.looked);
      if (at === -1) {
        this.looked = Math.max(this.looked, this.used - WORD.length + 1);
        return;
      }
      const start = this.valueAfter(at);
      if (start === "unknown") {
        this.looked = at;
        return;
      }
      const long = start !== null && this.isLong(start);
      if (long === "unknown") {
        this.looked = at;
        this.open = start;
        return;
      }
      if (start === null || !long || this.isRequest()) {
        this.looked = at + WORD.length;
        continue;
      }
      const tail = this.afterValue(this.held.subarray(start + LONG_BASE64_BYTES, this.used));
      this.held.copyWithin(start, this.used - tail.length, this.used);
      this.used = start + tail.length;
      this.looked = start;
    }
  }

  private isRequest(): boolean {
    return this.held.subarray(0, Math.min(this.used, REQUEST_BYTES)).includes(REQUEST);
  }

  private opensPair(quote: number): boolean {
    const before = this.held[quote - 1];
    return this.held[quote] === QUOTE && (before === BRACE || before === COMMA);
  }

  private valueAfter(at: number): number | null | "unknown" {
    const line = this.held.subarray(0, this.used);
    const next = at + WORD.length;
    if (next === this.used) {
      return "unknown";
    }
    const type = at - TYPE_BYTES;
    if (type > 0 && this.opensPair(type) && line.subarray(type, next).equals(AS_TYPE)) {
      const near = line.toString("latin1", next, Math.min(this.used, next + NEIGHBOUR_BYTES));
      const found = DATA_AFTER.exec(near);
      if (found !== null) {
        return next + found[0].length;
      }
      return near.length === NEIGHBOUR_BYTES || near.startsWith("}") ? null : "unknown";
    }
    if (!this.opensPair(at - 1)) {
      return null;
    }
    const key = line.subarray(at, at + AS_KEY.length);
    if (key.length < AS_KEY.length) {
      return "unknown";
    }
    return key.equals(AS_KEY) ? at + AS_KEY.length : null;
  }

  private isLong(start: number): boolean | "unknown" {
    const end = Math.min(this.used, start + LONG_BASE64_BYTES);
    for (let index = start; index < end; index += 1) {
      if (!BASE64_BYTES.has(this.held[index] ?? 0)) {
        return false;
      }
    }
    return end - start === LONG_BASE64_BYTES ? true : "unknown";
  }

  private afterValue(part: Buffer): Buffer {
    this.cutting = true;
    let from = 0;
    for (let quote = part.indexOf(QUOTE); quote !== -1; quote = part.indexOf(QUOTE, from)) {
      const escaped = this.endsEscaped(part, from, quote);
      this.escaped = false;
      if (!escaped) {
        this.cutting = false;
        return part.subarray(quote);
      }
      from = quote + 1;
    }
    this.escaped = this.endsEscaped(part, from, part.length);
    return part.subarray(part.length);
  }

  private endsEscaped(part: Buffer, from: number, end: number): boolean {
    let index = end;
    while (index > from && part[index - 1] === BACKSLASH) {
      index -= 1;
    }
    const odd = (end - index) % 2 === 1;
    return index === from && this.escaped ? !odd : odd;
  }

  private finish(complete: boolean): RunLine {
    const from = this.offset;
    if (this.used > this.maxLineBytes) {
      this.release();
    }
    const text = this.held.toString("utf8", 0, this.used);
    this.offset += this.taken + (complete ? 1 : 0);
    this.used = 0;
    this.taken = 0;
    this.looked = 0;
    this.open = null;
    this.cutting = false;
    this.escaped = false;
    this.dropping = false;
    if (this.held.length > KEPT_CAPACITY) {
      this.hold(Buffer.alloc(0));
    }
    return { stream: this.stream, text, from, to: this.offset, complete };
  }
}
