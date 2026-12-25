import { afterEach, describe, expect, test } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { useRepeat } from "./use-repeat";

let root: Root | null = null;

function Probe({ work, everyMs }: { readonly work: () => Promise<void>; readonly everyMs: number }) {
  useRepeat(work, everyMs);
  return null;
}

const show = (state: DocumentVisibilityState): void => {
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
  document.dispatchEvent(new Event("visibilitychange"));
};

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  Reflect.deleteProperty(document, "visibilityState");
  document.body.innerHTML = "";
});

const until = async (done: () => boolean): Promise<void> => {
  for (let i = 0; i < 200 && !done(); i += 1) {
    await Bun.sleep(5);
  }
  expect(done()).toBe(true);
};

describe("useRepeat", () => {
  test("repeats after each finished or failed turn, rests while the page is hidden, and looks again at once when it is back", async () => {
    let turns = 0;
    let inside = 0;
    let most = 0;
    const work = async (): Promise<void> => {
      turns += 1;
      inside += 1;
      most = Math.max(most, inside);
      await Bun.sleep(5);
      inside -= 1;
      if (turns === 2) {
        throw new Error("offline");
      }
    };
    const container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    show("visible");
    await act(async () => root?.render(<Probe work={work} everyMs={10} />));
    await until(() => turns >= 4);
    expect(most).toBe(1);
    show("hidden");
    await Bun.sleep(30);
    const rested = turns;
    await Bun.sleep(60);
    expect(turns).toBe(rested);
    await act(async () => root?.render(<Probe work={work} everyMs={60_000} />));
    show("visible");
    expect(turns).toBe(rested + 1);
    act(() => root?.unmount());
    root = null;
    show("visible");
    await Bun.sleep(30);
    expect(turns).toBe(rested + 1);
  });
});
