import { describe, expect, test } from "bun:test";
import { mediaOf } from "./media";

const typeOf = (head: string | readonly number[], name = "x"): string | null => {
  const bytes = typeof head === "string" ? Buffer.from(head, "latin1") : Uint8Array.from(head);
  const media = mediaOf(bytes, name);
  return media === null ? null : `${media.kind} ${media.mediaType}`;
};
const boxes = (...brands: readonly string[]): string =>
  `\0\0\0${String.fromCharCode(16 + 4 * (brands.length - 1))}ftyp${brands[0]}\0\0\0\0${brands.slice(1).join("")}`;

describe("what a file holds", () => {
  test("films and sounds in the boxes of MP4", () => {
    expect(typeOf(boxes("isom", "iso2", "avc1", "mp41"))).toBe("video video/mp4");
    expect(typeOf(boxes("qt  ", "qt  "), "a.mov")).toBe("video video/mp4");
    expect(typeOf("\0\0\0\x08wide\0\0\0\0mdat", "a.mov")).toBe("video video/mp4");
    expect(typeOf("\0\0\0\x08wide\0\0\0\0mdat", "a.bin")).toBeNull();
    expect(typeOf(boxes("M4A ", "isom"))).toBe("audio audio/mp4");
    expect(typeOf(boxes("isom", "mp42"), "SES.M4A")).toBe("audio audio/mp4");
    expect(typeOf(boxes("avif", "mif1"))).toBe("image image/avif");
    expect(typeOf(boxes("mif1", "avif"))).toBe("image image/avif");
    expect(typeOf(boxes("heic", "mif1"))).toBe("image image/heic");
    expect(typeOf("\0\0\0\x20ftyp")).toBeNull();
    expect(typeOf("\xff\xff\xff\xffftypisom\0\0\0\0")).toBe("video video/mp4");
  });

  test("other films", () => {
    const matroska = (kind: string) => `\x1a\x45\xdf\xa3\x9f\x42\x86\x81\x01\x42\x82\x84${kind}\x42\x87`;
    expect(typeOf(matroska("webm"))).toBe("video video/webm");
    expect(typeOf(matroska("webm"), "a.weba")).toBe("audio audio/webm");
    expect(typeOf(matroska("matroska"), "a.mkv")).toBe("video video/x-matroska");
    expect(typeOf(matroska("matroska"), "a.mka")).toBe("audio audio/x-matroska");
    expect(typeOf(matroska("else"))).toBeNull();
    expect(typeOf("RIFF\0\0\0\0AVI LIST")).toBe("video video/x-msvideo");
    expect(typeOf("OggS\0\x02\0\0\x01\x2a\x80theora")).toBe("video video/ogg");
  });

  test("sounds", () => {
    expect(typeOf("RIFF\0\0\0\0WAVEfmt ")).toBe("audio audio/wav");
    expect(typeOf("OggS\0\x02\0\0OpusHead")).toBe("audio audio/ogg");
    expect(typeOf("fLaC\0\0\0\x22")).toBe("audio audio/flac");
    expect(typeOf("FORM\0\0\0\0AIFFCOMM")).toBe("audio audio/aiff");
    expect(typeOf("ID3\x04\0\0\0\0\0\x23TSSE")).toBe("audio audio/mpeg");
    expect(typeOf([0xff, 0xfb, 0x90, 0x64], "a.mp3")).toBe("audio audio/mpeg");
    expect(typeOf([0xff, 0xf3, 0x40, 0xc0], "a.MP3")).toBe("audio audio/mpeg");
    expect(typeOf([0xff, 0xf1, 0x50, 0x80], "a.aac")).toBe("audio audio/aac");
  });

  test("what only looks like a sound or a picture is neither", () => {
    expect(typeOf([0xff, 0xfb, 0x90, 0x64], "a.bin")).toBeNull();
    expect(typeOf([0xff, 0xfe, 0x61, 0x00, 0x62, 0x00], "a.mp3")).toBeNull();
    expect(typeOf([0xff, 0xfb, 0xf0, 0x64], "a.mp3")).toBeNull();
    expect(typeOf("ID3 is the tag at the start of a sound file")).toBeNull();
    expect(typeOf("RIFF\0\0\0\0ACON")).toBeNull();
    expect(typeOf("BMW is a car", "a.txt")).toBeNull();
    expect(typeOf("text", "a.mp4")).toBeNull();
    expect(typeOf("", "a.pdf")).toBeNull();
    expect(typeOf("<svg/>", "a.svg")).toBeNull();
  });

  test("pictures and documents", () => {
    expect(typeOf("\x89PNG\r\n\x1a\n")).toBe("image image/png");
    expect(typeOf("RIFF\0\0\0\0WEBPVP8 ")).toBe("image image/webp");
    expect(typeOf("BM\x36\0\0\0", "a.bmp")).toBe("image image/bmp");
    expect(typeOf("\0\0\x01\0\x01\0", "favicon.ico")).toBe("image image/x-icon");
    expect(typeOf("%PDF-1.7\n")).toBe("pdf application/pdf");
    expect(typeOf("\r\nsent by a printer\r\n%PDF-1.4\n", "a.pdf")).toBe("pdf application/pdf");
    expect(typeOf("how %PDF- begins", "a.txt")).toBeNull();
  });
});
