import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { askForBytes, askToSkip, parseFileHead, READ_FILE_SCRIPT, readFileCommand } from "./read-file";

const shell = Bun.which("sh");
const BYTES = Buffer.from(Array.from({ length: 3000 }, (_, at) => at % 256));

const shellPath = (native: string): string =>
  native.replaceAll("\\", "/").replace(/^([A-Za-z]):\//, (_all, drive: string) => `/${drive.toLowerCase()}/`);

describe.skipIf(shell === null)("one file of a machine", () => {
  let home = "";
  let shop = "";

  beforeAll(() => {
    home = mkdtempSync(join(tmpdir(), "apex-read-"));
    shop = shellPath(join(home, "shop"));
    const put = (path: string, data: string | Buffer): void => {
      mkdirSync(join(home, path, ".."), { recursive: true });
      writeFileSync(join(home, path), data);
    };
    put("shop/ödeme şu.md", "# Ödeme\n");
    put("shop/-n.txt", "dash\n");
    put("shop/empty.txt", "");
    put("shop/blob.bin", BYTES);
    put("shop/backend/views/machine.py", "one\n");
    put("shop/group/panel/src/cart.ts", "two\n");
    put("shop/backend/settings.py", "a");
    put("shop/panel/settings.py", "b");
    put("shop/node_modules/lib/index.js", "x");
    put("shop/panel/lib/index.js", "own");
  });

  afterAll(() => rmSync(home, { recursive: true, force: true }));

  const read = (path: string, asks: readonly (number | string)[] = [100_000], cwd = "~/shop") => {
    const result = Bun.spawnSync([shell ?? "sh", "-c", READ_FILE_SCRIPT, "apex", cwd, path], {
      env: { ...process.env, HOME: shellPath(home) },
      stdin: Buffer.from(asks.map((ask) => (typeof ask === "string" ? ask : askForBytes(ask))).join("")),
    });
    const parsed = parseFileHead(result.stdout);
    return { ...parsed?.head, data: Buffer.from(parsed?.rest ?? []) };
  };
  const answer = (path: string, cwd?: string) => {
    const { answer: word, path: found } = read(path, [], cwd);
    return [word, found];
  };

  test("its bytes come unchanged and only as many as were asked for", () => {
    expect(read("blob.bin", [1000, 1000, 1000])).toEqual({
      answer: "ok",
      size: BYTES.length,
      path: `${shop}/blob.bin`,
      data: BYTES,
    });
    expect(read("blob.bin", [10]).data).toEqual(BYTES.subarray(0, 10));
    expect(read("blob.bin", []).data).toHaveLength(0);
    expect(read("empty.txt")).toEqual({
      answer: "ok",
      size: 0,
      path: `${shop}/empty.txt`,
      data: Buffer.alloc(0),
    });
  });

  test("it can be read from its middle, and what is no number ends the reading", () => {
    expect(read("blob.bin", [askToSkip(2001), 500, 1000]).data).toEqual(BYTES.subarray(2001));
    expect(read("blob.bin", [10, askToSkip(90), 10]).data).toEqual(
      Buffer.concat([BYTES.subarray(0, 10), BYTES.subarray(100, 110)]),
    );
    for (const wrong of ["+\n", "++5\n", "+5x\n", "-5\n", "x\n"]) {
      expect(read("blob.bin", [wrong, 10]).data).toHaveLength(0);
    }
  });

  test("a name may be absolute, below home, below the folder of the session, or hold spaces and dashes", () => {
    expect(read("ödeme şu.md").data.toString()).toBe("# Ödeme\n");
    expect(answer(`${shop}/ödeme şu.md`, "/")).toEqual(["ok", `${shop}/ödeme şu.md`]);
    expect(answer("~/shop/ödeme şu.md", "/")).toEqual(["ok", `${shop}/ödeme şu.md`]);
    expect(answer("-n.txt")).toEqual(["ok", `${shop}/-n.txt`]);
    expect(answer("./backend/../-n.txt")).toEqual(["ok", `${shop}/-n.txt`]);
    expect(answer("../panel/settings.py", `${shop}/backend`)).toEqual(["ok", `${shop}/panel/settings.py`]);
  });

  test("a name that begins in a folder below is found there when it is the only one", () => {
    expect(answer("views/machine.py")).toEqual(["ok", `${shop}/backend/views/machine.py`]);
    expect(answer("src/cart.ts")).toEqual(["ok", `${shop}/group/panel/src/cart.ts`]);
    expect(answer("settings.py")).toEqual(["several", "./settings.py"]);
    expect(answer("lib/index.js")).toEqual(["ok", `${shop}/panel/lib/index.js`]);
  });

  test("what is no readable file says so", () => {
    expect(answer("nope.md")).toEqual(["missing", `${shop}/nope.md`]);
    expect(answer("nope.md", "~/gone")[0]).toBe("missing");
    expect(answer("backend/views")).toEqual(["folder", `${shop}/backend/views`]);
    expect(answer("/dev/null")[0]).toBe("special");
    expect(answer("")[0]).toBe("missing");
  });
});

test("the head is found after a greeting of the machine, and only when it is whole", () => {
  const whole = Buffer.concat([
    Buffer.from("Welcome!\n\0/apex-file\0ok\x005\0/a b\0"),
    Buffer.from([0, 1, 2, 255, 0]),
  ]);
  const parsed = parseFileHead(whole);
  expect(parsed?.head).toEqual({ answer: "ok", size: 5, path: "/a b" });
  expect([...(parsed?.rest ?? [])]).toEqual([0, 1, 2, 255, 0]);
  expect(parseFileHead(whole.subarray(0, 25))).toBeNull();
  expect(parseFileHead(Buffer.from("no such command"))).toBeNull();
  expect(parseFileHead(Buffer.from("\0/apex-file\0what\x005\0/a\0"))).toBeNull();
  expect(parseFileHead(Buffer.from("\0/apex-file\0ok\0many\0/a\0"))).toBeNull();
});

test("the command takes the folder and the name as arguments only", () => {
  expect(
    readFileCommand("/srv/it's", "a'; rm -rf ~").endsWith(` apex '/srv/it'\\''s' 'a'\\''; rm -rf ~'`),
  ).toBe(true);
  expect(() => readFileCommand("shop", "a.md")).toThrow();
  expect(() => askForBytes(0)).toThrow();
  expect(() => askForBytes(1.5)).toThrow();
  expect(() => askToSkip(0)).toThrow();
});
