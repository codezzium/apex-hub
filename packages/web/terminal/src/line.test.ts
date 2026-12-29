import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import type { TerminalTold } from "@apex-hub/protocol/terminals";
import { type Line, type LineHandlers, type LinePort, openLine } from "./line";

const LOOK = { dark: true, foreground: "#ffffff", background: "#000000", cursor: "#ffffff" };

interface Dialled {
  readonly path: string;
  readonly handlers: LineHandlers;
  readonly said: unknown[];
  closed: boolean;
}

function world() {
  const dialled: Dialled[] = [];
  const told: TerminalTold[] = [];
  const links: boolean[] = [];
  const seen: (() => void)[] = [];
  const connect = (path: string, handlers: LineHandlers): LinePort => {
    const one: Dialled = { path, handlers, said: [], closed: false };
    dialled.push(one);
    return {
      binaryType: "arraybuffer",
      send: (data) =>
        void one.said.push(typeof data === "string" ? JSON.parse(data) : new TextDecoder().decode(data)),
      close: () => {
        one.closed = true;
      },
    };
  };
  const line = openLine(
    "t12345678",
    () => ({ size: { cols: 90, rows: 20 }, take: true, look: LOOK }),
    {
      told: (one) => void told.push(one),
      output: (_data, done) => void seen.push(done),
      linked: (on) => void links.push(on),
    },
    connect,
  );
  return { dialled, told, links, seen, line };
}

const lines: Line[] = [];
const make = () => {
  const made = world();
  lines.push(made.line);
  return made;
};
const bytes = (count: number): ArrayBuffer => new ArrayBuffer(count);
const snap = JSON.stringify({ t: "snap", cols: 90, rows: 20, data: "x" });

afterEach(() => {
  for (const line of lines.splice(0)) {
    line.close();
  }
  setSystemTime();
});

describe("the line to a terminal", () => {
  test("greets with its size and look, and types in order", () => {
    const { dialled, line, links } = make();
    line.type("lost");
    dialled[0]?.handlers.open();
    line.type("ışık\r");
    expect(dialled[0]?.path).toBe("/ws/terminals/t12345678");
    expect(dialled[0]?.said).toEqual([{ t: "hi", cols: 90, rows: 20, take: true, look: LOOK }, "ışık\r"]);
    expect(links).toEqual([true]);
  });

  test("a long paste goes in parts the hub takes", () => {
    const { dialled, line } = make();
    dialled[0]?.handlers.open();
    line.type("x".repeat(150_000));
    const parts = dialled[0]?.said.slice(1) as string[];
    expect(parts.map((part) => part.length)).toEqual([65_536, 65_536, 18_928]);
  });

  test("tells the hub what was drawn, counted anew after each picture", () => {
    const { dialled, seen, told } = make();
    const { handlers, said } = dialled[0] as Dialled;
    handlers.open();
    handlers.message(snap);
    handlers.message(bytes(10));
    handlers.message(bytes(5));
    seen[0]?.();
    expect(said).toHaveLength(1);
    seen[1]?.();
    expect(said.at(-1)).toEqual({ t: "ack", n: 15 });
    handlers.message(bytes(7));
    handlers.message(snap);
    seen[2]?.();
    expect(said.at(-1)).toEqual({ t: "ack", n: 15 });
    handlers.message(bytes(3));
    seen[3]?.();
    expect(said.at(-1)).toEqual({ t: "ack", n: 3 });
    expect(told.map(({ t }) => t)).toEqual(["snap", "snap"]);
  });

  test("dials again by itself, and not after the end", async () => {
    const { dialled, links } = make();
    dialled[0]?.handlers.open();
    dialled[0]?.handlers.close();
    expect(links).toEqual([true, false]);
    await Bun.sleep(150);
    expect(dialled).toHaveLength(2);
    dialled[1]?.handlers.open();
    dialled[0]?.handlers.message(snap);
    dialled[1]?.handlers.message(JSON.stringify({ t: "end", how: "exited", code: 0, quick: false }));
    dialled[1]?.handlers.close();
    await Bun.sleep(150);
    expect(dialled).toHaveLength(2);
  });

  test("a line that opens and closes without a word is not dialled again and again", async () => {
    const { dialled } = make();
    const drop = (at: number): void => {
      dialled[at]?.handlers.open();
      dialled[at]?.handlers.close();
    };
    drop(0);
    await Bun.sleep(130);
    expect(dialled).toHaveLength(2);
    drop(1);
    await Bun.sleep(250);
    expect(dialled).toHaveLength(2);
    await Bun.sleep(300);
    expect(dialled).toHaveLength(3);
    dialled[2]?.handlers.open();
    dialled[2]?.handlers.message(snap);
    dialled[2]?.handlers.close();
    await Bun.sleep(130);
    expect(dialled).toHaveLength(4);
  });

  test("a check asks for an answer once, and an open line stays", () => {
    const { dialled, line } = make();
    dialled[0]?.handlers.open();
    line.check();
    line.check();
    expect(dialled[0]?.said.filter((one) => (one as { t?: string }).t === "ping")).toHaveLength(1);
    dialled[0]?.handlers.message(JSON.stringify({ t: "pong" }));
    line.check();
    expect(dialled[0]?.said.filter((one) => (one as { t?: string }).t === "ping")).toHaveLength(2);
    expect(dialled).toHaveLength(1);
  });

  test("a line that is dead without saying so is replaced", async () => {
    const { dialled, line, links } = make();
    dialled[0]?.handlers.open();
    line.check();
    await Bun.sleep(4100);
    expect(dialled).toHaveLength(2);
    expect(dialled[0]?.closed).toBe(true);
    expect(links).toEqual([true, false]);
  }, 10_000);
});
