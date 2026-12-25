import { describe, expect, test } from "bun:test";
import { type Detected, TypeProbe } from "./detect";

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function detect(data: Uint8Array | string, step = 0): Detected {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
  const probe = new TypeProbe();
  for (let at = 0; at < bytes.length; at += step || bytes.length) {
    probe.push(bytes.subarray(at, at + (step || bytes.length)));
  }
  return probe.finish();
}

describe("file types from bytes", () => {
  test("images, PDF and archives are known by their first bytes, in any cut", () => {
    const samples: readonly [Uint8Array, string, boolean][] = [
      [new Uint8Array([...PNG, 1, 2, 3]), "image/png", true],
      [new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0]), "image/jpeg", true],
      [new TextEncoder().encode("GIF89a..."), "image/gif", true],
      [new TextEncoder().encode("RIFF\x01\x01\x01\x01WEBPVP8 "), "image/webp", true],
      [new TextEncoder().encode("%PDF-1.7\n"), "application/pdf", false],
      [new Uint8Array([0x50, 0x4b, 3, 4, 0]), "application/zip", false],
      [new Uint8Array([0x1f, 0x8b, 8, 0]), "application/gzip", false],
    ];
    for (const [bytes, mediaType, image] of samples) {
      for (const step of [0, 1, 3]) {
        expect(detect(bytes, step)).toEqual({ mediaType, image });
      }
    }
  });

  test("SVG, HTML and scripts are plain text, never a type a browser would run", () => {
    for (const text of [
      "<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>",
      "<!doctype html><script>alert(1)</script>",
      "alert(1)",
      "",
    ]) {
      expect(detect(text)).toEqual({ mediaType: "text/plain", image: false });
    }
  });

  test("text must be whole UTF-8 without control characters, also when a letter is cut between two pieces", () => {
    expect(detect("Çalıştır: ğüşiöç\r\n\tşimdi", 1).mediaType).toBe("text/plain");
    expect(detect("\u001b[31mhata\u001b[0m\n").mediaType).toBe("text/plain");
    const unknown = "application/octet-stream";
    expect(detect("a\0b").mediaType).toBe(unknown);
    expect(detect("\u001b[31m\u0001").mediaType).toBe(unknown);
    expect(detect(new Uint8Array([0x61, 0xff, 0x62])).mediaType).toBe(unknown);
    expect(detect(new TextEncoder().encode("ş").subarray(0, 1)).mediaType).toBe(unknown);
    expect(detect(new Uint8Array(PNG.slice(0, 5))).mediaType).toBe(unknown);
  });
});
