import { TypeProbe } from "@apex-hub/server-attachments";

export type MediaKind = "image" | "video" | "audio" | "pdf";

export interface Media {
  readonly kind: MediaKind;
  readonly mediaType: string;
}

export const HEAD_BYTES = 8 * 1024;

const PDF_MARK_WITHIN = 1024;
const MARKS_WITHIN = 256;
const BRANDS_AT = 16;
const BRAND_BYTES = 4;
const HEIC = /^(?:hei[cmsx]|hev[cmsx]|mif1|msf1)$/;
const QUICKTIME_ATOMS: ReadonlySet<string> = new Set(["moov", "mdat", "wide", "free", "skip"]);

const latin = (bytes: Uint8Array, from: number, to: number): string =>
  Buffer.from(bytes.subarray(from, to)).toString("latin1");

const extensionOf = (name: string): string => {
  const dot = name.lastIndexOf(".");
  return dot < 0 ? "" : name.slice(dot + 1).toLowerCase();
};

const image = (type: string): Media => ({ kind: "image", mediaType: `image/${type}` });
const video = (type: string): Media => ({ kind: "video", mediaType: `video/${type}` });
const audio = (type: string): Media => ({ kind: "audio", mediaType: `audio/${type}` });

function ofBoxes(head: Uint8Array, extension: string): Media {
  const size = Math.min(new DataView(head.buffer, head.byteOffset).getUint32(0), MARKS_WITHIN, head.length);
  const brands = [latin(head, 8, 12)];
  for (let at = BRANDS_AT; at + BRAND_BYTES <= size; at += BRAND_BYTES) {
    brands.push(latin(head, at, at + BRAND_BYTES));
  }
  if (brands.some((brand) => brand === "avif" || brand === "avis")) {
    return image("avif");
  }
  if (HEIC.test(brands[0] ?? "")) {
    return image("heic");
  }
  const sound = /^M4[ABP] $/.test(brands[0] ?? "") || extension === "m4a" || extension === "m4b";
  return sound ? audio("mp4") : video("mp4");
}

function ofFrames(head: Uint8Array, extension: string): Media | null {
  const [first = 0, second = 0, third = 0] = head;
  if (first !== 0xff || second < 0xe0) {
    return null;
  }
  if (extension === "aac" && (second & 0xf6) === 0xf0) {
    return audio("aac");
  }
  const rate = third >> 4;
  const whole = (second & 0x06) === 0x02 && rate > 0 && rate < 15 && (third & 0x0c) !== 0x0c;
  return extension === "mp3" && whole ? audio("mpeg") : null;
}

export function mediaOf(head: Uint8Array, name: string): Media | null {
  const extension = extensionOf(name);
  const start = latin(head, 0, MARKS_WITHIN);
  const second = start.slice(4, 8);
  if (start.startsWith("%PDF-")) {
    return { kind: "pdf", mediaType: "application/pdf" };
  }
  if (second === "ftyp" && head.length >= BRANDS_AT) {
    return ofBoxes(head, extension);
  }
  if (QUICKTIME_ATOMS.has(second) && ["mov", "qt", "mp4", "m4v"].includes(extension)) {
    return video("mp4");
  }
  if (start.startsWith("\x1a\x45\xdf\xa3")) {
    if (start.includes("webm")) {
      return extension === "weba" ? audio("webm") : video("webm");
    }
    return start.includes("matroska")
      ? extension === "mka"
        ? audio("x-matroska")
        : video("x-matroska")
      : null;
  }
  if (start.startsWith("OggS")) {
    return start.includes("theora") || extension === "ogv" ? video("ogg") : audio("ogg");
  }
  if (start.startsWith("RIFF")) {
    const form = start.slice(8, 12);
    if (form === "WAVE" || form === "AVI ") {
      return form === "WAVE" ? audio("wav") : video("x-msvideo");
    }
  }
  if (start.startsWith("ID3") && head.length > 10 && (head[3] ?? 0xff) < 0x10) {
    return extension === "aac" ? audio("aac") : audio("mpeg");
  }
  if (start.startsWith("fLaC")) {
    return audio("flac");
  }
  if (start.startsWith("FORM") && /^AIF[FC]$/.test(start.slice(8, 12))) {
    return audio("aiff");
  }
  if (extension === "bmp" && start.startsWith("BM")) {
    return image("bmp");
  }
  if (extension === "ico" && start.startsWith("\0\0\x01\0")) {
    return image("x-icon");
  }
  const probe = new TypeProbe();
  probe.push(head.subarray(0, MARKS_WITHIN));
  const { mediaType, image: picture } = probe.finish();
  if (picture) {
    return { kind: "image", mediaType };
  }
  return extension === "pdf" && latin(head, 0, PDF_MARK_WITHIN).includes("%PDF-")
    ? { kind: "pdf", mediaType: "application/pdf" }
    : ofFrames(head, extension);
}
