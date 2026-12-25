import { describe, expect, test } from "bun:test";
import { manualClock } from "./clock";
import { ID_PATTERN, newId } from "./ids";

describe("newId", () => {
  test("has the prefix, 26 Crockford characters and no ambiguous letters", () => {
    for (let i = 0; i < 1000; i++) {
      const id = newId("s");
      expect(id).toMatch(ID_PATTERN);
      expect(id.slice(2)).not.toMatch(/[ILOU]/);
    }
  });

  test("sorts by creation time across milliseconds", () => {
    const ids = [0, 1, 31, 32, 1_000, 1_765_000_000_000, 2 ** 48 - 1].map((ms) => newId("r", ms));
    expect([...ids].sort()).toEqual(ids);
  });

  test("is unique within one millisecond", () => {
    const seen = new Set<string>();
    for (let i = 0; i < 20_000; i++) {
      seen.add(newId("e", 1_765_000_000_000));
    }
    expect(seen.size).toBe(20_000);
  });

  test("encodes the time exactly", () => {
    const zero = () => new Uint8Array(16);
    expect(newId("a", 0, zero)).toBe("a_00000000000000000000000000");
    expect(newId("a", 32, zero)).toBe("a_00000000100000000000000000");
    expect(newId("a", 2 ** 48 - 1, zero)).toBe("a_7ZZZZZZZZZ0000000000000000");
  });

  test("rejects bad prefixes and times", () => {
    for (const prefix of ["", "S", "toolongprefix", "a_b", "ı"]) {
      expect(() => newId(prefix)).toThrow("invalid id prefix");
    }
    for (const time of [-1, 1.5, 2 ** 48, Number.NaN]) {
      expect(() => newId("a", time)).toThrow("invalid id time");
    }
  });
});

describe("manualClock", () => {
  test("moves only forward through advance", () => {
    const clock = manualClock(100);
    clock.advance(50);
    expect(clock.now()).toBe(150);
    expect(() => clock.advance(-1)).toThrow("cannot go back");
    clock.set(10);
    expect(clock.now()).toBe(10);
  });
});
