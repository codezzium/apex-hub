import { createHash } from "node:crypto";
import type { HopRef, PresentedKey } from "./errors";

export interface PinnedKey {
  readonly type: string;
  readonly fingerprint: string;
}

export type PinLookup = (hop: HopRef) => readonly PinnedKey[];

export type VerifyOutcome =
  | { readonly kind: "none" }
  | { readonly kind: "matched"; readonly presented: PresentedKey }
  | { readonly kind: "unknown"; readonly presented: PresentedKey }
  | { readonly kind: "mismatch"; readonly presented: PresentedKey };

export function fingerprint(blob: Uint8Array): string {
  return `SHA256:${createHash("sha256").update(blob).digest("base64").replace(/=+$/, "")}`;
}

export function keyType(blob: Uint8Array): string {
  if (blob.length < 4) {
    return "unknown";
  }
  const view = new DataView(blob.buffer, blob.byteOffset, blob.byteLength);
  const length = view.getUint32(0);
  if (length > blob.length - 4 || length > 64) {
    return "unknown";
  }
  return Buffer.from(blob.subarray(4, 4 + length)).toString("latin1");
}

export function presentedKey(blob: Uint8Array): PresentedKey {
  return { type: keyType(blob), fingerprint: fingerprint(blob), key: Buffer.from(blob).toString("base64") };
}

export function hopKey(hop: HopRef): string {
  return `${hop.name}:${hop.port}`;
}

export function verifyHostKey(blob: Uint8Array, pins: readonly PinnedKey[]): VerifyOutcome {
  const presented = presentedKey(blob);
  if (pins.length === 0) {
    return { kind: "unknown", presented };
  }
  return pins.some((pin) => pin.fingerprint === presented.fingerprint)
    ? { kind: "matched", presented }
    : { kind: "mismatch", presented };
}

const ALGORITHMS_FOR_TYPE: Readonly<Record<string, readonly string[]>> = {
  "ssh-ed25519": ["ssh-ed25519"],
  "ecdsa-sha2-nistp256": ["ecdsa-sha2-nistp256"],
  "ecdsa-sha2-nistp384": ["ecdsa-sha2-nistp384"],
  "ecdsa-sha2-nistp521": ["ecdsa-sha2-nistp521"],
  "ssh-rsa": ["rsa-sha2-512", "rsa-sha2-256", "ssh-rsa"],
};

export function hostKeyAlgorithmsFor(pins: readonly PinnedKey[]): string[] {
  const out: string[] = [];
  for (const pin of pins) {
    for (const algorithm of ALGORITHMS_FOR_TYPE[pin.type] ?? []) {
      if (!out.includes(algorithm)) {
        out.push(algorithm);
      }
    }
  }
  return out;
}
