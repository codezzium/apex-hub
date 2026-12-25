import { describe, expect, test } from "bun:test";
import { fakeTaskOutput } from "./task-output";

const START = 1_700_000_000_000;
const after = (ms: number, ended = false) => fakeTaskOutput("Run the tests", START, START + ms, ended);
const ESC = "\u001b";
const COLOUR = `${ESC}[32m`;
const EXIT = "\n[exited with code 0]\n";
const SEQUENCES = new RegExp(`${ESC}\\[\\d*[Km]`, "g");

const seen = (output: string): string[] =>
  output.split("\n").map((line) => line.split("\r").at(-1)?.replace(SEQUENCES, "") ?? "");

describe("the output of a fake background command", () => {
  test("is empty before the first tick and gets one line for every half second", () => {
    for (const early of [-1000, 0, 499]) {
      expect(after(early)).toEqual({ output: "", total_bytes: 0, truncated: false });
    }
    expect(seen(after(500).output)).toEqual(["· Run the tests, step 1", "[#...................] 5%"]);
    expect(seen(after(1999).output)).toEqual([
      "· Run the tests, step 1",
      "· Run the tests, step 2",
      "✓ Run the tests, step 3",
      "[###.................] 15%",
    ]);
  });

  test("colours some lines and writes one progress line again and again, which stops when it is full", () => {
    const { output } = after(30 * 500);
    expect(output.split(COLOUR)).toHaveLength(11);
    expect(output.split("\r")).toHaveLength(30);
    expect(seen(output)).toHaveLength(31);
    expect(seen(output).at(-1)).toBe("[####################] 100%");
  });

  test("only ever grows, also at its end", () => {
    const steps = [500, 1000, 5000, 20_000].map((ms) => after(ms).output);
    steps.push(after(20_000, true).output);
    for (const [index, step] of steps.entries()) {
      expect(step.startsWith(steps[index - 1] ?? "")).toBe(true);
      expect(step.length).toBeGreaterThan(steps[index - 1]?.length ?? 0);
    }
  });

  test("says how it ended on a line of its own, also when it wrote nothing", () => {
    expect(after(5000).output).not.toContain("exited");
    expect(after(5000, true).output.endsWith(`] 50%\n${EXIT}`)).toBe(true);
    expect(after(0, true)).toEqual({ output: EXIT, total_bytes: EXIT.length, truncated: false });
  });

  test("keeps the last 8 KiB, counts all bytes and may cut a character in half", () => {
    const short = after(20 * 500);
    expect([short.total_bytes, short.truncated]).toEqual([Buffer.byteLength(short.output), false]);
    const whole = Array.from({ length: 400 }, (_, index) => after(index * 500));
    const long = whole.filter(({ truncated }) => truncated);
    expect(long.length).toBeGreaterThan(200);
    expect(long.every(({ total_bytes }) => total_bytes > 8192)).toBe(true);
    expect(whole.every(({ total_bytes, truncated }) => truncated === total_bytes > 8192)).toBe(true);
    expect(long.some(({ output }) => output.startsWith("\uFFFD"))).toBe(true);
    const clean = long.filter(({ output }) => !output.startsWith("\uFFFD"));
    expect(new Set(clean.map(({ output }) => Buffer.byteLength(output)))).toEqual(new Set([8192]));
    expect(seen(long.at(-1)?.output ?? "").at(-2)).toBe("✓ Run the tests, step 399");
  });
});
