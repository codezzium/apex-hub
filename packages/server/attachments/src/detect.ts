export interface Detected {
  readonly mediaType: string;
  readonly image: boolean;
}

export const TEXT = "text/plain";
export const PDF = "application/pdf";
const UNKNOWN = "application/octet-stream";
const HEAD_BYTES = 16;
const CONTROL = /(?![\t\n\v\f\r])\p{Cc}/u;
const ESCAPE = "\u001b";

const starts = (head: Uint8Array, bytes: readonly number[], at = 0): boolean =>
  head.length >= at + bytes.length && bytes.every((byte, index) => head[at + index] === byte);

const ascii = (text: string): number[] => [...Buffer.from(text, "latin1")];

const SIGNATURES: readonly { readonly mediaType: string; test(head: Uint8Array): boolean }[] = [
  { mediaType: "image/png", test: (head) => starts(head, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) },
  { mediaType: "image/jpeg", test: (head) => starts(head, [0xff, 0xd8, 0xff]) },
  { mediaType: "image/gif", test: (head) => starts(head, ascii("GIF87a")) || starts(head, ascii("GIF89a")) },
  {
    mediaType: "image/webp",
    test: (head) => starts(head, ascii("RIFF")) && starts(head, ascii("WEBP"), 8),
  },
  { mediaType: PDF, test: (head) => starts(head, ascii("%PDF-")) },
  { mediaType: "application/zip", test: (head) => starts(head, [0x50, 0x4b, 0x03, 0x04]) },
  { mediaType: "application/gzip", test: (head) => starts(head, [0x1f, 0x8b, 0x08]) },
];

export class TypeProbe {
  private head = new Uint8Array(0);
  private text = true;
  private readonly decoder = new TextDecoder("utf-8", { fatal: true });

  push(chunk: Uint8Array): void {
    if (this.head.length < HEAD_BYTES) {
      this.head = new Uint8Array(
        Buffer.concat([this.head, chunk.subarray(0, HEAD_BYTES - this.head.length)]),
      );
    }
    this.read(chunk);
  }

  finish(): Detected {
    this.read(null);
    const known = SIGNATURES.find((signature) => signature.test(this.head));
    if (known !== undefined) {
      return { mediaType: known.mediaType, image: known.mediaType.startsWith("image/") };
    }
    return { mediaType: this.text ? TEXT : UNKNOWN, image: false };
  }

  private read(chunk: Uint8Array | null): void {
    if (!this.text) {
      return;
    }
    try {
      const text = chunk === null ? this.decoder.decode() : this.decoder.decode(chunk, { stream: true });
      this.text = !CONTROL.test(text) || !CONTROL.test(text.replaceAll(ESCAPE, ""));
    } catch {
      this.text = false;
    }
  }
}
