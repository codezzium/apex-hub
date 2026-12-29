export const HEAD_BYTES = 5;
export const FRAME_BYTES = 4 * 1024 * 1024;

export type FrameKind = "a" | "h" | "i" | "k" | "m" | "n" | "o" | "r" | "s" | "x";

const EMPTY = new Uint8Array(0);
const encoder = new TextEncoder();

export function frame(kind: FrameKind, body: Uint8Array | string = EMPTY): Uint8Array {
  const bytes = typeof body === "string" ? encoder.encode(body) : body;
  const framed = new Uint8Array(HEAD_BYTES + bytes.length);
  framed[0] = kind.charCodeAt(0);
  new DataView(framed.buffer).setUint32(1, bytes.length);
  framed.set(bytes, HEAD_BYTES);
  return framed;
}

export class FrameReader {
  private parts: Uint8Array[] = [];
  private held = 0;
  taken = 0;

  constructor(private readonly onFrame: (kind: string, body: Uint8Array, mark: number) => void) {}

  push(chunk: Uint8Array): void {
    this.parts.push(chunk);
    this.held += chunk.length;
    while (this.held >= HEAD_BYTES) {
      const all = this.whole();
      const size = new DataView(all.buffer, all.byteOffset, all.byteLength).getUint32(1);
      if (size > FRAME_BYTES) {
        throw new Error("a terminal frame is too long");
      }
      const end = HEAD_BYTES + size;
      if (all.length < end) {
        return;
      }
      const kind = String.fromCharCode(all[0] ?? 0);
      const rest = all.subarray(end);
      this.parts = rest.length === 0 ? [] : [rest];
      this.held = rest.length;
      this.taken += end;
      this.onFrame(kind, all.subarray(HEAD_BYTES, end), this.taken);
    }
  }

  private whole(): Uint8Array {
    const [first] = this.parts;
    if (this.parts.length === 1 && first !== undefined) {
      return first;
    }
    const all = Buffer.concat(this.parts);
    this.parts = [all];
    return all;
  }
}

export class CharacterCutter {
  private tail: Uint8Array = EMPTY;

  push(chunk: Uint8Array): Uint8Array {
    const all = this.tail.length === 0 ? chunk : Buffer.concat([this.tail, chunk]);
    const cut = all.length - openCharacter(all);
    this.tail = cut === all.length ? EMPTY : all.slice(cut);
    return all.subarray(0, cut);
  }

  clear(): void {
    this.tail = EMPTY;
  }
}

function openCharacter(bytes: Uint8Array): number {
  for (let back = 1; back <= 3 && back <= bytes.length; back += 1) {
    const byte = bytes[bytes.length - back] ?? 0;
    if (byte < 0x80) {
      return 0;
    }
    if (byte >= 0xc0) {
      const size = byte >= 0xf0 ? 4 : byte >= 0xe0 ? 3 : 2;
      return size > back ? back : 0;
    }
  }
  return 0;
}
