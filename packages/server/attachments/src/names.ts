import { shortName } from "@apex-hub/protocol";

const HIDDEN = /[\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Zl}\p{Zp}]/gu;
const FALLBACK = "file";
const KB = 1024;
const MB = 1024 * KB;

const lastPart = (name: string): string => name.replaceAll("\\", "/").split("/").at(-1) ?? "";

export function shownName(name: string, limit: number): string {
  const clean = lastPart(name.toWellFormed().normalize("NFC")).replace(HIDDEN, "").trim();
  return shortName(clean, limit).replaceAll("\uFFFD", "").trim() || FALLBACK;
}

export function sizeText(size: number): string {
  if (size < KB) {
    return `${size} B`;
  }
  return size < MB ? `${Math.round(size / KB)} KB` : `${(size / MB).toFixed(1)} MB`;
}

export function quotedName(name: string): string {
  return `"${name.replace(HIDDEN, "").replaceAll("@", "").replaceAll('"', "'")}"`;
}
