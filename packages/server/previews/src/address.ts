import { isPreviewPort } from "@apex-hub/protocol";

const LABEL_CHARS = 40;
const DOMAIN = /^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)*[a-z0-9]([a-z0-9-]*[a-z0-9])?$/;
const DOOR = /^([a-z0-9](?:[a-z0-9-]*[a-z0-9])?)-(\d{4,5})$/;
const LOOPBACK = /^(localhost|127(\.\d{1,3}){3}|\[::1\])$/;
const LOCAL_DOMAIN = "localhost";
const LETTERS: Readonly<Record<string, string>> = { ı: "i", ß: "ss", æ: "ae", ø: "o", đ: "d", ł: "l" };

export interface Door {
  readonly label: string;
  readonly port: number;
}

export interface PreviewAddress {
  origin(label: string, port: number | "*", hub: string): string | null;
  read(host: string): Door | null;
}

export class PreviewAddressError extends Error {
  constructor(value: string) {
    super(`the address for previews must look like https://*.example.com, got "${value}"`);
    this.name = "PreviewAddressError";
  }
}

export function labelFrom(name: string): string {
  const plain = name
    .toLowerCase()
    .replace(/[ıßæøđł]/g, (letter) => LETTERS[letter] ?? letter)
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, LABEL_CHARS)
    .replace(/^-+|-+$/g, "");
  return plain === "" ? "machine" : plain;
}

function hubOf(hub: string): URL | null {
  if (!URL.canParse(hub)) {
    return null;
  }
  const url = new URL(hub);
  return url.origin === hub ? url : null;
}

export function previewAddress(setting: string): PreviewAddress {
  const value = setting.trim().toLowerCase();
  const parts = /^(https?):\/\/\*\.([^/:]+)(:\d{1,5})?\/?$/.exec(value);
  if (value !== "" && (parts === null || !DOMAIN.test(parts[2] ?? ""))) {
    throw new PreviewAddressError(setting);
  }
  const [, scheme = "http", domain = LOCAL_DOMAIN, port = ""] = parts ?? [];
  if (parts !== null && scheme === "http" && domain !== LOCAL_DOMAIN && !domain.endsWith(".localhost")) {
    throw new PreviewAddressError(setting);
  }
  const tail = `.${domain}`;
  return {
    origin(label, door, hub) {
      const from = hubOf(hub);
      if (parts !== null) {
        return `${scheme}://${label}-${door}${tail}${port}`;
      }
      return from !== null && from.protocol === "http:" && LOOPBACK.test(from.hostname)
        ? `http://${label}-${door}${tail}${from.port === "" ? "" : `:${from.port}`}`
        : null;
    },
    read(host) {
      const found = host.endsWith(tail) ? DOOR.exec(host.slice(0, -tail.length)) : null;
      const [, label, digits] = found ?? [];
      return label !== undefined && isPreviewPort(Number(digits)) ? { label, port: Number(digits) } : null;
    },
  };
}
