import { describe, expect, test } from "bun:test";
import { TaskOutputSchema } from "@apex-hub/protocol";
import { taskOutputOf } from "./task-output";

const LONGEST = 32_000;
const TOKEN = `sk-ant-oat01-${"Ab3_-".repeat(19)}`;

const read = (output: string, more: object = {}) =>
  taskOutputOf({ output, total_bytes: Buffer.byteLength(output), truncated: false, ...more });
const shown = (output: string): string => read(output).text;
const tail = (output: string): string => read(output, { truncated: true }).text;

describe("the output of a background command", () => {
  test("is only its text and whether something is missing, whatever else came", () => {
    const body = {
      output: "line 1\nline 2\n",
      total_bytes: 14,
      truncated: false,
      task_id: "b1",
      path: "/tmp/x",
    };
    expect(taskOutputOf(body)).toEqual({ text: "line 1\nline 2\n", cut: false });
    for (const odd of [{}, { output: 5 }, { output: null, total_bytes: "9", truncated: "yes" }, []]) {
      expect(taskOutputOf(odd)).toEqual({ text: "", cut: false });
    }
  });

  test("has no escape sequences and no control characters", () => {
    const cases: readonly (readonly [string, string])[] = [
      ["\u001b[32m✓\u001b[0m 12 passed", "✓ 12 passed"],
      ["\u001b]8;;https://example.com\u0007report\u001b]8;;\u0007", "report"],
      ["half a colour \u001b[3", "half a colour "],
      ["a\0b\u0007c\u0085d\u007fe\u000bf\tg\nh", "abcdef\tg\nh"],
      ["<b>bold</b> & <script>", "<b>bold</b> & <script>"],
    ];
    expect(cases.map(([raw]) => shown(raw))).toEqual(cases.map(([, text]) => text));
  });

  test("shows of a line that is written again and again only its last state", () => {
    const cases: readonly (readonly [string, string])[] = [
      ["get 5%\rget 50%\rget 100%\nbuilt\n", "get 100%\nbuilt\n"],
      ["get 5%\rget 50%\r", "get 50%"],
      ["loading 100%\rok\n", "ok\n"],
      ["loading 100%\r            \rok\n", "ok\n"],
      ["loading 100%\r\u001b[Kok\n", "ok\n"],
      ["loading 100%\r\u001b[0K\nnext\n", "\nnext\n"],
      ["⠋ build\u001b[2K\u001b[1G⠙ build\u001b[2K\u001b[1G✓ built", "✓ built"],
      ["remote: 100%, done.\u001b[K\nend", "remote: 100%, done.\nend"],
      ["one\r\ntwo  \r\r\nthree\n\rfour", "one\ntwo\nthree\nfour"],
    ];
    expect(cases.map(([raw]) => shown(raw))).toEqual(cases.map(([, text]) => text));
  });

  test("resolves backspaces, also over a sign of two halves and at the start of a line", () => {
    const cases: readonly (readonly [string, string])[] = [
      ["wait -\b\\\b|\b/\bdone\n", "wait done\n"],
      ["10%\b\b\b20%\b\b\b", "20%"],
      ["N\bNA\bAM\bME\bE", "NAME"],
      ["a😀\bx", "ax"],
      ["a\n\b\bb", "a\nb"],
    ];
    expect(cases.map(([raw]) => shown(raw))).toEqual(cases.map(([, text]) => text));
  });

  test("never holds a token, also not one in colours or the rest of one at the front", () => {
    expect(shown(`key ${TOKEN}\n`)).toBe("key sk-ant-***\n");
    expect(shown(`key ${TOKEN.slice(0, 30)}\u001b[1m${TOKEN.slice(30)}\u001b[0m\n`)).toBe("key sk-ant-***\n");
    for (const gone of [1, 7, 13, 60]) {
      expect(tail(`${TOKEN.slice(gone)}\nnext\n`)).toBe("\nnext\n");
    }
    expect(shown(`${TOKEN.slice(20)}\n`)).toBe(`${TOKEN.slice(20)}\n`);
    expect(tail("half-a-word stays\n")).toBe("half-a-word stays\n");
    expect(tail("x".repeat(8192))).toBe("x".repeat(8192));
    const near = `${"y".repeat(LONGEST)}\n${TOKEN}\n${"z".repeat(LONGEST - 60)}`;
    expect(shown(near)).not.toContain(TOKEN.slice(-20));
  });

  test("starts without the half of a character or of an escape sequence that was cut there", () => {
    expect(tail("\uFFFD\uFFFD\uFFFDkapı açık\n")).toBe("kapı açık\n");
    expect(tail("[1;32mok\u001b[0m\n")).toBe("ok\n");
    for (const half of ["[m", "[32m", "32m", ";1m", "[K", "[2K", "2K"]) {
      expect(tail(`${half}ok\n`)).toBe("ok\n");
    }
    for (const whole of ["made it\n", "Known: 3\n", "[INFO] started\n", "12 files\n"]) {
      expect(tail(whole)).toBe(whole);
    }
    expect(shown("[32m is a colour\n")).toBe("[32m is a colour\n");
    expect(shown("yazıyor… \uFFFD")).toBe("yazıyor… ");
    expect(shown("bad \uFFFD sign")).toBe("bad \uFFFD sign");
  });

  test("says that something is missing when claude says so, when bytes are missing and when it is too long", () => {
    const turkish = "çığlık, ölçü, İstanbul\n";
    expect(read(turkish).cut).toBe(false);
    expect(read(turkish, { truncated: true }).cut).toBe(true);
    expect(read(turkish, { total_bytes: Buffer.byteLength(turkish) + 1 }).cut).toBe(true);
    expect(read("a".repeat(LONGEST))).toEqual({ text: "a".repeat(LONGEST), cut: false });
    expect(read(`${"a".repeat(LONGEST)}b`)).toEqual({ text: `${"a".repeat(LONGEST - 1)}b`, cut: true });
  });

  test("never ends up with half a character at its front when it is too long", () => {
    const { text, cut } = read(`${"😀".repeat(LONGEST)}.`);
    expect([text.length, text.startsWith("😀"), text.endsWith("😀."), cut]).toEqual([
      LONGEST - 1,
      true,
      true,
      true,
    ]);
  });

  test("stays small and quick for whatever a machine sends", () => {
    for (const size of [200_000, 2_000_000]) {
      for (const sign of ["\r", "\b", "\0", "\uFFFD", "\u001b[", "\u001b]", "a\r", "sk-ant-", "\n"]) {
        const raw = `a${sign.repeat(size / sign.length)}b`;
        const { text, cut } = TaskOutputSchema.parse(read(raw));
        expect(text.length).toBeLessThanOrEqual(LONGEST);
        expect(cut || size === 200_000).toBe(true);
      }
    }
  });
});
