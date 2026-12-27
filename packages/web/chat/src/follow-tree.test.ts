import { afterEach, beforeEach, describe, expect, jest, test } from "bun:test";
import { followTree, type TreeFollower } from "./follow-tree";

let hidden = false;
let follower: TreeFollower | null = null;

beforeEach(() => {
  hidden = false;
  Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
  jest.useFakeTimers();
});

afterEach(() => {
  follower?.stop();
  follower = null;
  jest.useRealTimers();
  Reflect.deleteProperty(document, "hidden");
});

const pass = async (ms: number): Promise<void> => {
  jest.advanceTimersByTime(ms);
  for (let turn = 0; turn < 5; turn += 1) {
    await Promise.resolve();
  }
};

function reads(takesMs = 0, answers: boolean[] = []): { readonly count: () => number } {
  let count = 0;
  follower = followTree(() => {
    const good = answers[count] ?? true;
    count += 1;
    return takesMs === 0
      ? Promise.resolve(good)
      : new Promise((resolve) => setTimeout(() => resolve(good), takesMs));
  });
  return { count: () => count };
}

describe("following the changes of a folder", () => {
  test("reads at once, and many asks while it reads end in one more read", async () => {
    const { count } = reads(500);
    follower?.now();
    expect(count()).toBe(1);
    follower?.ask();
    follower?.now();
    follower?.ask();
    expect(count()).toBe(1);
    await pass(500);
    await pass(1990);
    expect(count()).toBe(1);
    await pass(20);
    expect(count()).toBe(2);
    await pass(500);
    await pass(60_000);
    expect(count()).toBe(2);
  });

  test("steady asks are answered again and again, not put off", async () => {
    const { count } = reads();
    for (let at = 0; at < 10_000; at += 100) {
      follower?.ask();
      await pass(100);
    }
    expect(count()).toBeGreaterThanOrEqual(4);
    expect(count()).toBeLessThanOrEqual(6);
  });

  test("a slow folder is read less often, but at least once a minute", async () => {
    const { count } = reads(5000);
    follower?.now();
    await pass(5000);
    follower?.ask();
    await pass(19_900);
    expect(count()).toBe(1);
    await pass(200);
    expect(count()).toBe(2);
    follower?.stop();
    const slow = reads(40_000);
    follower?.now();
    await pass(40_000);
    follower?.ask();
    await pass(59_900);
    expect(slow.count()).toBe(1);
    await pass(200);
    expect(slow.count()).toBe(2);
  });

  test("a read that failed is tried again, sooner when something is asked", async () => {
    const { count } = reads(0, [false, false, true]);
    follower?.now();
    await pass(0);
    await pass(29_900);
    expect(count()).toBe(1);
    await pass(200);
    expect(count()).toBe(2);
    follower?.ask();
    await pass(2100);
    expect(count()).toBe(3);
    await pass(60_000);
    expect(count()).toBe(3);
  });

  test("nothing is read behind another tab; coming back reads", async () => {
    const { count } = reads();
    hidden = true;
    follower?.ask();
    await pass(5000);
    document.dispatchEvent(new Event("visibilitychange"));
    await pass(5000);
    expect(count()).toBe(0);
    hidden = false;
    document.dispatchEvent(new Event("visibilitychange"));
    window.dispatchEvent(new Event("focus"));
    await pass(500);
    expect(count()).toBe(1);
  });

  test("after its end it neither reads nor listens", async () => {
    const { count } = reads(100, [false]);
    follower?.now();
    follower?.ask();
    follower?.stop();
    await pass(100);
    window.dispatchEvent(new Event("focus"));
    await pass(60_000);
    expect(count()).toBe(1);
  });
});
