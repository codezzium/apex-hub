import { describe, expect, test } from "bun:test";
import { parseRunInfo, RunError } from "./host";
import { HeldBytes, LineSplitter, LONG_BASE64_BYTES, type RunLine, type RunStream } from "./lines";

const collect = (start = 0) => {
  const lines: RunLine[] = [];
  const splitter = new LineSplitter("out", start, (batch) => lines.push(...batch));
  return { lines, splitter };
};

describe("LineSplitter", () => {
  test("emits complete lines with byte offsets and keeps the partial tail", () => {
    const { lines, splitter } = collect(100);
    splitter.push(Buffer.from("abc\nde"));
    splitter.push(Buffer.from("f\n\nxyz"));
    expect(lines).toEqual([
      { stream: "out", text: "abc", from: 100, to: 104, complete: true },
      { stream: "out", text: "def", from: 104, to: 108, complete: true },
      { stream: "out", text: "", from: 108, to: 109, complete: true },
    ]);
    expect(splitter.position).toBe(109);
    expect(splitter.pendingBytes).toBe(3);
    splitter.flush();
    expect(lines.at(-1)).toEqual({ stream: "out", text: "xyz", from: 109, to: 112, complete: false });
    splitter.flush();
    expect(lines).toHaveLength(4);
  });

  test("all unfinished lines together have a limit, and a finished or released one gives its room back", () => {
    const held = new HeldBytes(1_000_000);
    const texts: number[] = [];
    const open = () =>
      new LineSplitter(
        "out",
        0,
        (batch) => texts.push(...batch.map((line) => line.text.length)),
        900_000,
        held,
      );
    const first = open();
    const second = open();
    first.push(Buffer.alloc(700_000, 65));
    second.push(Buffer.alloc(500_000, 66));
    expect([first.pendingBytes, second.pendingBytes]).toEqual([700_000, 0]);
    second.push(Buffer.from("\n"));
    first.push(Buffer.from("\n"));
    expect(texts).toEqual([0, 700_000]);
    expect([first.position, second.position]).toEqual([700_001, 500_001]);
    expect(held.used).toBeLessThanOrEqual(64 * 1024);
    second.push(Buffer.alloc(500_000, 66));
    expect(second.pendingBytes).toBe(500_000);
    second.release();
    first.release();
    expect(held.used).toBe(0);
  });

  test("hands all lines of one chunk over together", () => {
    const batches: string[][] = [];
    const splitter = new LineSplitter("out", 0, (batch) => batches.push(batch.map((line) => line.text)));
    splitter.push(Buffer.from("a\nb\n\nc"));
    splitter.push(Buffer.from("d"));
    splitter.push(Buffer.from("\n"));
    splitter.push(Buffer.from("e"));
    splitter.flush();
    expect(batches).toEqual([["a", "b", ""], ["cd"], ["e"]]);
  });

  test("counts bytes, not characters, and survives multi-byte characters split across chunks", () => {
    const { lines, splitter } = collect();
    const text = Buffer.from("ğüşİ çalıştı 🙂\n", "utf8");
    for (const byte of text) {
      splitter.push(Uint8Array.of(byte));
    }
    expect(lines).toEqual([
      { stream: "out", text: "ğüşİ çalıştı 🙂", from: 0, to: text.length, complete: true },
    ]);
  });

  test("keeps carriage returns inside the text and handles large lines", () => {
    const { lines, splitter } = collect();
    const big = "x".repeat(3 * 1024 * 1024);
    splitter.push(Buffer.from(`a\r\n${big.slice(0, 1000)}`));
    splitter.push(Buffer.from(`${big.slice(1000)}\n`));
    expect(lines[0]?.text).toBe("a\r");
    expect(lines[1]?.text.length).toBe(big.length);
    expect(lines[1]?.to).toBe(3 + big.length + 1);
  });

  test("a line over the limit is dropped whole, holds no memory, and the offset still moves past it", () => {
    const lines: RunLine[] = [];
    const splitter = new LineSplitter("out", 10, (batch) => lines.push(...batch), 1024);
    for (let index = 0; index < 5000; index += 1) {
      splitter.push(Uint8Array.of(0x78));
      expect(splitter.pendingBytes).toBeLessThanOrEqual(1024);
    }
    splitter.push(Buffer.alloc(100_000, 0x78));
    expect([splitter.position, splitter.received]).toEqual([10, 105_010]);
    splitter.push(Buffer.from("\nnext\nxy"));
    expect(lines).toEqual([
      { stream: "out", text: "", from: 10, to: 105_011, complete: true },
      { stream: "out", text: "next", from: 105_011, to: 105_016, complete: true },
    ]);
    splitter.flush();
    expect(lines.at(-1)).toMatchObject({ text: "xy", to: 105_018, complete: false });
    splitter.push(Buffer.alloc(3000, 0x78));
    splitter.flush();
    expect(lines.at(-1)).toEqual({ stream: "out", text: "", from: 105_018, to: 108_018, complete: false });
  });

  test("an endless line in small chunks costs time in proportion to its size", () => {
    const { lines, splitter } = collect();
    const chunk = Buffer.alloc(32 * 1024, 0x78);
    const started = performance.now();
    for (let index = 0; index < 2048; index += 1) {
      splitter.push(chunk);
    }
    expect(performance.now() - started).toBeLessThan(1500);
    expect(lines).toEqual([]);
    expect(splitter.received).toBe(64 * 1024 * 1024);
  });
});

const base64 = (bytes: number): string =>
  "JVBERi0xLjcKJ+LjzwoxMg/z9ABCdefg".repeat(Math.ceil(bytes / 32)).slice(0, bytes);

const pdfRead = (value: string): string =>
  JSON.stringify({
    type: "user",
    message: {
      role: "user",
      content: [
        {
          tool_use_id: "toolu_01",
          type: "tool_result",
          content: [
            {
              type: "text",
              text: "PDF file read: /srv/dükkan/.tmp/apex-hub/s_1/0a1b2c3d-rapor.pdf (59.5KB)",
            },
            { type: "document", source: { type: "base64", media_type: "application/pdf", data: value } },
          ],
        },
      ],
    },
    parent_tool_use_id: null,
    session_id: "7a05391a-76b1-4cbe-b7db-e67ea4e85ad0",
    uuid: "6ea5a5c7-6b30-45ea-ad5b-523e988fa897",
    tool_use_result: {
      type: "pdf",
      file: { filePath: "/srv/dükkan/.tmp/apex-hub/s_1/rapor.pdf", base64: value, originalSize: 60946 },
    },
    tool_result_meta: [{ id: "toolu_01", permission_decision: { decision: "accept" } }],
  });

const imageRead = (value: string): string =>
  JSON.stringify({
    type: "user",
    message: {
      role: "user",
      content: [
        {
          tool_use_id: "toolu_02",
          type: "tool_result",
          content: [{ type: "image", source: { type: "base64", data: value, media_type: "image/png" } }],
        },
      ],
    },
    session_id: "d1d6d524-e826-4147-b6fe-ed5840250875",
    tool_use_result: {
      type: "image",
      file: { base64: value, type: "image/png", originalSize: 39044, dimensions: { originalWidth: 160 } },
    },
  });

function split(
  parts: Iterable<Uint8Array>,
  options: { readonly stream?: RunStream; readonly most?: number; readonly open?: boolean } = {},
): RunLine[] {
  const lines: RunLine[] = [];
  const splitter = new LineSplitter(
    options.stream ?? "out",
    0,
    (batch) => lines.push(...batch),
    options.most,
  );
  for (const part of parts) {
    splitter.push(part);
  }
  if (options.open === true) {
    splitter.flush();
  }
  return lines;
}

function* pieces(bytes: Buffer, size: number): Generator<Buffer> {
  for (let at = 0; at < bytes.length; at += size) {
    yield bytes.subarray(at, at + size);
  }
}

const textOf = (line: string, stream?: RunStream): string | undefined =>
  split([Buffer.from(`${line}\n`)], stream === undefined ? {} : { stream })[0]?.text;

describe("base64 in Claude's output", () => {
  test("a PDF and an image that Claude read lose their bytes and stay the same JSON otherwise", () => {
    for (const shape of [pdfRead, imageRead]) {
      const raw = shape(base64(81_264));
      const [line] = split([Buffer.from(`${raw}\n`)]);
      expect(line).toEqual({
        stream: "out",
        text: shape(""),
        from: 0,
        to: Buffer.byteLength(raw) + 1,
        complete: true,
      });
      expect(JSON.parse(line?.text ?? "")).toEqual(JSON.parse(shape("")));
    }
  });

  test("wherever a line is cut, its text and offsets are the same", () => {
    for (const shape of [pdfRead, imageRead]) {
      const bytes = Buffer.from(`${shape(base64(LONG_BASE64_BYTES + 40))}\n${shape("x")}\n`);
      const whole = split([bytes]);
      expect(whole.map((line) => line.text)).toEqual([shape(""), shape("x")]);
      expect(whole.at(-1)?.to).toBe(bytes.length);
      for (let cut = 1; cut < bytes.length; cut += 1) {
        expect(split([bytes.subarray(0, cut), bytes.subarray(cut)])).toEqual(whole);
      }
      for (const size of [1, 2, 3, 7, 100, 1023, 1024, 1025]) {
        expect(split(pieces(bytes, size))).toEqual(whole);
      }
    }
  });

  test("a PDF of 7 MiB in chunks of 32 KiB keeps its result and never holds much", () => {
    const value = base64(Math.ceil((7 * 1024 * 1024) / 3) * 4);
    const bytes = Buffer.from(`${pdfRead(value)}\n`);
    expect(bytes.length).toBeGreaterThan(18 * 1024 * 1024);
    const budget = new HeldBytes(128 * 1024);
    const lines: RunLine[] = [];
    const splitter = new LineSplitter("out", 100, (batch) => lines.push(...batch), undefined, budget);
    let most = 0;
    let seen = 0;
    for (const chunk of pieces(bytes, 32 * 1024)) {
      splitter.push(chunk);
      seen += chunk.length;
      most = Math.max(most, budget.used);
      expect(splitter.received).toBe(100 + seen);
    }
    expect(most).toBeLessThanOrEqual(64 * 1024);
    expect(lines).toEqual([
      { stream: "out", text: pdfRead(""), from: 100, to: 100 + bytes.length, complete: true },
    ]);
    expect(split([bytes])[0]?.text).toBe(pdfRead(""));
  });

  test("one owner's endless lines take no room from another owner", () => {
    const all = new HeldBytes(1_000_000);
    const [greedy, other] = [new HeldBytes(400_000, all), new HeldBytes(400_000, all)];
    const open = Array.from({ length: 20 }, () => {
      const splitter = new LineSplitter("out", 0, () => undefined, undefined, greedy);
      splitter.push(Buffer.alloc(200_000, "x"));
      return splitter;
    });
    expect(greedy.used).toBeLessThanOrEqual(400_000 + 20 * 64 * 1024);
    const lines: RunLine[] = [];
    const quiet = new LineSplitter("out", 0, (batch) => lines.push(...batch), undefined, other);
    for (const chunk of pieces(Buffer.from(`${"y".repeat(150_000)}\n`), 32 * 1024)) {
      quiet.push(chunk);
    }
    expect(lines[0]?.text.length).toBe(150_000);
    for (const splitter of open) {
      splitter.release();
    }
    expect([greedy.used, other.used, all.used]).toEqual([0, 0, 0]);
  });

  test("the limit of a line counts only what is kept, however the line arrives", () => {
    const long = (value: string): string => `${pdfRead(value).slice(0, -1)},"note":"${"ş".repeat(2000)}"}`;
    const wide = (value: string): string => `{"note":"${"ş".repeat(2000)}",${pdfRead(value).slice(1)}`;
    for (const shape of [long, wide]) {
      const raw = Buffer.from(`${shape(base64(50_000))}\n`);
      const most = Buffer.byteLength(shape(""));
      for (const size of [1, 700, 32 * 1024, raw.length]) {
        expect(split(pieces(raw, size), { most })[0]?.text).toBe(shape(""));
        expect(split(pieces(raw, size), { most: most - 1 })).toEqual([
          { stream: "out", text: "", from: 0, to: raw.length, complete: true },
        ]);
      }
      const short = Buffer.from(`${shape(base64(LONG_BASE64_BYTES - 1))}\n`);
      for (const size of [1, 700, short.length]) {
        expect(split(pieces(short, size), { most: short.length - 1 })[0]?.text).toBe(
          shape(base64(LONG_BASE64_BYTES - 1)),
        );
        expect(split(pieces(short, size), { most: short.length - 2 })[0]?.text).toBe("");
      }
    }
  });

  test("a value that begins right at the limit is cut cleanly when a full chunk ends the line", () => {
    const before = `{"note":"${"ş".repeat(30_000)}","file":{"base64":"`;
    const after = '","n":1}}';
    const start = Buffer.byteLength(before);
    for (const first of [0, 1, 900, LONG_BASE64_BYTES - 1, LONG_BASE64_BYTES]) {
      const value = base64(first + 32 * 1024 - after.length);
      const raw = Buffer.from(`${before}${value}${after}\n`);
      const parts = [raw.subarray(0, start + first), raw.subarray(start + first)];
      expect(split(parts, { most: start + after.length })[0]?.text).toBe(`${before}${after}`);
      expect(split(parts, { most: start })[0]).toMatchObject({ text: "", to: raw.length });
    }
  });

  test("strings under 1 KB stay, longer ones go", () => {
    const short = pdfRead(base64(LONG_BASE64_BYTES - 1));
    expect(textOf(short)).toBe(short);
    expect(textOf(pdfRead(base64(LONG_BASE64_BYTES)))).toBe(pdfRead(""));
  });

  test("text that only looks like such a value stays as it is", () => {
    const long = base64(4000);
    const quoted = pdfRead(long);
    const lines = [
      { type: "user", message: { content: [{ type: "tool_result", content: quoted }] } },
      { type: "user", message: { content: [{ type: "tool_result", content: JSON.stringify(quoted) }] } },
      { type: "assistant", message: { content: [{ type: "thinking", thinking: "", signature: long }] } },
      { type: "user", tool_use_result: { type: "text", data: long } },
      { type: "user", tool_use_result: { source: { type: "base64" }, data: long } },
      { type: "user", tool_use_result: { source: { type: "base64", sizes: [1, 2] }, data: long } },
      { type: "user", tool_use_result: { type: "base64", media_type: "x".repeat(600), data: long } },
      { type: "user", tool_use_result: { note: 'says "type":"base64"', data: long } },
      { type: "user", tool_use_result: { encoding: "base64", data: long } },
      { type: "user", tool_use_result: { 'odd"base64': long, 'odd"data': long } },
      { type: "user", tool_use_result: { base64: `Not base64, only a long text. ${long}` } },
      { type: "user", tool_use_result: { base64: 12, data: long } },
    ].map((line) => JSON.stringify(line));
    for (const line of lines) {
      const bytes = Buffer.from(`${line}\n`);
      expect(textOf(line)).toBe(line);
      expect(split(pieces(bytes, 5))[0]?.text).toBe(line);
    }
    const plain = `"type":"base64","data":"${long}"`;
    expect(textOf(plain)).toBe(plain);
  });

  test("a value next to other fields, several in one line and an escaped end are handled", () => {
    const long = base64(3000);
    const several = (value: string): string =>
      JSON.stringify({
        type: "user",
        list: Array.from({ length: 40 }, (_, page) => ({
          source: { type: "base64", media_type: 'image/"odd"', page, ok: true, data: value },
          file: { base64: value },
        })),
      });
    expect(textOf(several(long))).toBe(several(""));
    const odd = Buffer.from(`{"type":"user","file":{"base64":"${long}\\"still inside\\\\\\\\","n":1}}\n`);
    for (let size = 1; size < 40; size += 1) {
      expect(split(pieces(odd, size))[0]?.text).toBe('{"type":"user","file":{"base64":"","n":1}}');
    }
  });

  test("a permission request keeps its input whole, because the answer sends it back", () => {
    const line = JSON.stringify({
      type: "control_request",
      request_id: "a49812c3-4772-44da-a10f-6b012bdca1ae",
      request: {
        subtype: "can_use_tool",
        tool_name: "mcp__shop__upload",
        input: { file: { base64: base64(5000) }, source: { type: "base64", data: base64(5000) } },
      },
    });
    expect(textOf(line)).toBe(line);
  });

  test("a value cut off at the end of the stream leaves the text before it, and the next line is whole", () => {
    const raw = Buffer.from(pdfRead(base64(9000)));
    const cut = raw.indexOf("JVBER") + 5000;
    const before = raw.toString("utf8", 0, raw.indexOf("JVBER"));
    for (const size of [1, 999, cut]) {
      const lines: RunLine[] = [];
      const splitter = new LineSplitter("out", 7, (batch) => lines.push(...batch));
      for (const piece of pieces(raw.subarray(0, cut), size)) {
        splitter.push(piece);
      }
      splitter.flush();
      splitter.push(Buffer.from('{"type":"result"}\n'));
      expect(lines).toEqual([
        { stream: "out", text: before, from: 7, to: 7 + cut, complete: false },
        { stream: "out", text: '{"type":"result"}', from: 7 + cut, to: 7 + cut + 18, complete: true },
      ]);
    }
    const early = raw.subarray(0, raw.indexOf("JVBER") + 1000);
    expect(split([early], { open: true })[0]?.text).toBe(early.toString("utf8"));
  });

  test("standard error is left alone", () => {
    const line = pdfRead(base64(4000));
    expect(textOf(line, "err")).toBe(line);
  });
});

describe("parseRunInfo", () => {
  test("reads every field", () => {
    expect(parseRunInfo("run=r_1 state=exited exit=143 reason=stopped pid=42 out=10 err=0\n")).toEqual({
      runId: "r_1",
      state: "exited",
      exitCode: 143,
      reason: "stopped",
      pid: 42,
      outSize: 10,
      errSize: 0,
    });
    expect(parseRunInfo("run=r_2 state=running exit=- reason=- pid=7 out=0 err=0")).toMatchObject({
      exitCode: null,
      reason: null,
    });
  });

  test("refuses garbage", () => {
    for (const bad of ["", "state=running", "run=r_1 state=weird", "run=../x state=running"]) {
      expect(() => parseRunInfo(bad)).toThrow(RunError);
    }
  });
});
