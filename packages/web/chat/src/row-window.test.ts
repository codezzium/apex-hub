import { describe, expect, test } from "bun:test";
import { anchoredTop, rowWindow } from "./row-window";

const sizes = (count: number, size = 100): number[] => Array.from({ length: count }, () => size);

describe("rowWindow", () => {
  test("an empty list has an empty window", () => {
    expect(rowWindow({ sizes: [], top: 0, viewport: 500, stuck: true, overscan: 500, fallback: 40 })).toEqual(
      { start: 0, end: 0, before: 0, after: 0 },
    );
  });

  test("without a measured viewport it mounts the newest rows only", () => {
    expect(
      rowWindow({ sizes: sizes(100), top: 0, viewport: 0, stuck: true, overscan: 500, fallback: 40 }),
    ).toEqual({ start: 60, end: 100, before: 6000, after: 0 });
  });

  test("at the bottom it mounts the tail that fills the view and the overscan", () => {
    expect(
      rowWindow({ sizes: sizes(1000), top: 0, viewport: 800, stuck: true, overscan: 800, fallback: 40 }),
    ).toEqual({ start: 984, end: 1000, before: 98_400, after: 0 });
  });

  test("scrolled up it mounts the rows around the view and keeps the spacers exact", () => {
    const window = rowWindow({
      sizes: sizes(1000),
      top: 50_000,
      viewport: 800,
      stuck: false,
      overscan: 800,
      fallback: 40,
    });
    expect(window).toEqual({ start: 492, end: 516, before: 49_200, after: 48_400 });
    expect(window.before + (window.end - window.start) * 100 + window.after).toBe(100_000);
  });

  test("uses each row's own size", () => {
    const mixed = [10, 20, 400, 30, 500, 40];
    expect(
      rowWindow({ sizes: mixed, top: 25, viewport: 10, stuck: false, overscan: 0, fallback: 40 }),
    ).toEqual({
      start: 1,
      end: 3,
      before: 10,
      after: 570,
    });
  });

  test("new rows at the bottom extend the window without moving its start until it grows too large", () => {
    const base = { top: 0, viewport: 800, stuck: true, overscan: 800, fallback: 40 };
    let window = rowWindow({ ...base, sizes: sizes(100) });
    const start = window.start;
    window = rowWindow({ ...base, sizes: sizes(101) }, window);
    expect(window).toMatchObject({ start, end: 101 });
    for (let count = 102; count < 140; count++) {
      window = rowWindow({ ...base, sizes: sizes(count) }, window);
    }
    expect(window.start).toBeGreaterThan(start);
    expect((window.end - window.start) * 100).toBeLessThanOrEqual(800 + 800 * 4);
  });

  test("small scrolls keep the mounted rows, far scrolls move them", () => {
    const base = { sizes: sizes(1000), viewport: 800, stuck: false, overscan: 800, fallback: 40 };
    const first = rowWindow({ ...base, top: 50_000 });
    expect(rowWindow({ ...base, top: 50_200 }, first)).toEqual(first);
    const far = rowWindow({ ...base, top: 60_000 }, first);
    expect(far.start).toBeGreaterThan(first.end);
  });

  test("a stale scroll position past the end still mounts the last row", () => {
    expect(
      rowWindow({ sizes: sizes(3), top: 10_000, viewport: 400, stuck: false, overscan: 400, fallback: 40 }),
    ).toEqual({ start: 2, end: 3, before: 200, after: 0 });
  });
});

describe("anchoredTop", () => {
  const rows = ["a", "b", "c"].map((key) => ({ key }));

  test("is where the held row stands, less the part of it that is above the view", () => {
    expect(anchoredTop(rows, [100, 200, 300], { key: "b", offset: -50 })).toBe(150);
    expect(anchoredTop(rows, [100, 200, 300], { key: "b", offset: 30 })).toBe(70);
    expect(anchoredTop(rows, [100, 200, 300], { key: "a", offset: 30 })).toBe(0);
    expect(anchoredTop(rows, [100, 200, 300], { key: "gone", offset: 0 })).toBeNull();
    expect(anchoredTop(rows, [100, 200, 300], null)).toBeNull();
  });

  test("a tall row whose height is only guessed stays mounted while it is held", () => {
    const many = Array.from({ length: 40 }, (_, index) => ({ key: String(index) }));
    const guessed = sizes(40, 96);
    const top = anchoredTop(many, guessed, { key: "10", offset: -1075 });
    expect(top).toBe(11 * 96);
    const window = rowWindow({
      sizes: guessed,
      top: top ?? 0,
      viewport: 500,
      stuck: false,
      overscan: 600,
      fallback: 40,
    });
    expect(window.start).toBeLessThanOrEqual(10);
  });
});
