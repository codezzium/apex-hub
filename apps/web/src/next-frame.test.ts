import { afterEach, describe, expect, test } from "bun:test";
import { nextFrame } from "./next-frame";

const real = { ask: globalThis.requestAnimationFrame, drop: globalThis.cancelAnimationFrame };

afterEach(() => {
  globalThis.requestAnimationFrame = real.ask;
  globalThis.cancelAnimationFrame = real.drop;
});

function frames() {
  const waiting = new Map<number, FrameRequestCallback>();
  let ids = 0;
  globalThis.requestAnimationFrame = (callback) => {
    ids += 1;
    waiting.set(ids, callback);
    return ids;
  };
  globalThis.cancelAnimationFrame = (id) => {
    waiting.delete(id);
  };
  return {
    waiting,
    draw: () => {
      const due = [...waiting.values()];
      waiting.clear();
      for (const callback of due) {
        callback(0);
      }
    },
  };
}

describe("a change reaches the screen", () => {
  test("with the next frame, and only once", async () => {
    const screen = frames();
    let flushed = 0;
    nextFrame(() => {
      flushed += 1;
    });
    expect(flushed).toBe(0);
    screen.draw();
    expect(flushed).toBe(1);
    await Bun.sleep(700);
    expect(flushed).toBe(1);
  });

  test("without a frame, because a tab in the back draws none, and the late frame is called off", async () => {
    const screen = frames();
    let flushed = 0;
    nextFrame(() => {
      flushed += 1;
    });
    await Bun.sleep(700);
    expect(flushed).toBe(1);
    expect(screen.waiting.size).toBe(0);
  });
});
