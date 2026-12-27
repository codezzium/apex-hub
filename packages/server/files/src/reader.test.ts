import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SshError } from "@apex-hub/machine-ssh";
import { stubTransport } from "@apex-hub/machine-ssh/testing";
import { HubError } from "@apex-hub/protocol";
import type { PartOf } from "@apex-hub/server-kernel";
import { beginning, type FileReader, openFile } from "./reader";
import { DiskOfFiles, shellTransport } from "./testing";

const MB = 1024 * 1024;
const WHO = { machine: "box", user: "dev" };

async function all(file: FileReader): Promise<Buffer> {
  const parts: Uint8Array[] = [];
  for (let part = await file.read(); part !== null; part = await file.read()) {
    parts.push(part);
  }
  return Buffer.concat(parts);
}

const problemOf = (work: Promise<unknown>): Promise<string | undefined> =>
  work.then(
    () => "accepted",
    (error: unknown) => (error instanceof HubError ? error.detail?.problem : String(error)),
  );

describe.skipIf(Bun.which("sh") === null)("a file read through a real shell", () => {
  const data = randomBytes(9 * MB + 12_345);
  let home = "";

  beforeAll(() => {
    home = mkdtempSync(join(tmpdir(), "apex-reader-"));
    mkdirSync(join(home, "shop"));
    writeFileSync(join(home, "shop", "büyük dosya.bin"), data);
    writeFileSync(join(home, "shop", "empty"), "");
  });
  afterAll(() => rmSync(home, { recursive: true, force: true }));

  test("comes unchanged, whole, only its beginning or any part of it", async () => {
    const open = (path: string, part?: PartOf) =>
      openFile(shellTransport(home.replaceAll("\\", "/")), { cwd: "~/shop", path, who: WHO }, part);
    const whole = await open("büyük dosya.bin");
    expect(whole.size).toBe(data.length);
    expect(whole.path.endsWith("/shop/büyük dosya.bin")).toBe(true);
    expect((await all(whole)).equals(data)).toBe(true);
    const some = await open("büyük dosya.bin", beginning(700_000));
    expect(some.size).toBe(data.length);
    expect((await all(some)).equals(data.subarray(0, 700_000))).toBe(true);
    for (const [start, end] of [
      [1, 2],
      [700_001, 5 * MB],
      [data.length - 1, data.length],
      [data.length, data.length],
    ] as const) {
      const part = await open("büyük dosya.bin", () => ({ start, end }));
      expect([part.size, part.start, part.end]).toEqual([data.length, start, end]);
      expect((await all(part)).equals(data.subarray(start, end))).toBe(true);
    }
    expect(await all(await open("empty"))).toHaveLength(0);
    expect(await problemOf(open("nope.md"))).toBe("file_not_there");
  });
});

describe("a file read from a machine", () => {
  const place = { cwd: "/srv/shop", path: "big.bin", who: WHO };

  test("only a few megabytes are on their way while nobody takes them", async () => {
    const disk = new DiskOfFiles();
    disk.put("/srv/shop/big.bin", new Uint8Array(20 * MB));
    const file = await openFile(disk.transport, place);
    await file.read();
    await Bun.sleep(30);
    expect(disk.sent).toBeLessThanOrEqual(5 * MB);
    file.close();
    await Bun.sleep(5);
    expect(disk.running).toBe(0);
    expect(await problemOf(file.read())).toBe("file_no_answer");
  });

  test("a machine that sends more than it was asked for is cut off, and nothing of it is kept", async () => {
    let send: (chunk: Uint8Array) => void = () => undefined;
    let killed = 0;
    let refused = 0;
    const flood = stubTransport({
      stream: async (_command, { onStdout }) => {
        send = (chunk) => {
          try {
            onStdout?.(chunk);
          } catch {
            refused += 1;
          }
        };
        setTimeout(() => send(Buffer.from("\0/apex-file\0ok\x00100\0/srv/shop/big.bin\0")), 0);
        return {
          done: new Promise(() => undefined),
          write: async () => undefined,
          end: () => undefined,
          signal: () => undefined,
          kill: async () => {
            killed += 1;
            return { code: null, signal: "KILL", lost: false };
          },
          resize: () => undefined,
        };
      },
    });
    const file = await openFile(flood, place);
    send(new Uint8Array(1));
    expect(refused).toBe(1);
    const first = file.read();
    await Bun.sleep(1);
    send(new Uint8Array(60));
    expect((await first)?.byteLength).toBe(60);
    send(new Uint8Array(200));
    expect(refused).toBe(2);
    file.close();
    send(new Uint8Array(200));
    expect([refused, killed]).toEqual([2, 1]);
  });

  test("a path longer than any path is no answer", async () => {
    const long = stubTransport({
      stream: async (_command, { onStdout }) => {
        setTimeout(() => onStdout?.(Buffer.from(`\0/apex-file\0ok\x005\0/${"x".repeat(5000)}\0`)), 0);
        return {
          done: new Promise(() => undefined),
          write: async () => undefined,
          end: () => undefined,
          signal: () => undefined,
          kill: async () => ({ code: null, signal: "KILL", lost: false }),
          resize: () => undefined,
        };
      },
    });
    expect(await problemOf(openFile(long, place))).toBe("file_no_answer");
  });

  test("a refusal of the machine is told in words", async () => {
    const disk = new DiskOfFiles();
    const said = async (word: string): Promise<string | undefined> => {
      disk.answers.set("/srv/shop/big.bin", word);
      return problemOf(openFile(disk.transport, place));
    };
    expect(await said("missing")).toBe("file_not_there");
    expect(await said("several")).toBe("file_several");
    expect(await said("folder")).toBe("file_is_folder");
    expect(await said("special")).toBe("file_not_plain");
    expect(await said("denied")).toBe("file_denied");
    expect(disk.running).toBe(0);
  });

  test("a lost machine, a silent one and one that is away do not leave anybody waiting", async () => {
    const disk = new DiskOfFiles();
    disk.put("/srv/shop/big.bin", new Uint8Array(4 * MB));
    disk.cutAt = MB + 5;
    expect(await problemOf(openFile(disk.transport, place).then(all))).toBe("machine_lost");
    disk.silent = true;
    expect(await problemOf(openFile(disk.transport, place, beginning(10), { openMs: 40 }))).toBe(
      "file_no_answer",
    );
    expect(disk.running).toBe(0);
    const away = stubTransport({
      connect: async () => {
        throw new SshError("unreachable", "no route to host");
      },
    });
    expect(await problemOf(openFile(away, place))).toBe("machine_away");
  });
});
