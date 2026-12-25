import { afterEach, describe, expect, jest, test } from "bun:test";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { useHold, useLater, withSign } from "./later";

let root: Root | null = null;

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
});

function Probe({ active }: { readonly active: boolean }) {
  return <span>{useLater(active, 40, 60) ? "shown" : "hidden"}</span>;
}

describe("useLater", () => {
  test("a short wait never shows, a long one shows late and stays a moment after it ends", async () => {
    const container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    const shown = () => container.textContent;
    act(() => root?.render(<Probe active={true} />));
    expect(shown()).toBe("hidden");
    await act(async () => Bun.sleep(20));
    act(() => root?.render(<Probe active={false} />));
    await act(async () => Bun.sleep(60));
    expect(shown()).toBe("hidden");
    act(() => root?.render(<Probe active={true} />));
    await act(async () => Bun.sleep(70));
    expect(shown()).toBe("shown");
    act(() => root?.render(<Probe active={false} />));
    await act(async () => Bun.sleep(15));
    expect(shown()).toBe("shown");
    await act(async () => Bun.sleep(80));
    expect(shown()).toBe("hidden");
  });
});

function Held({ active }: { readonly active: boolean }) {
  return <span>{useHold(active, 60) ? "shown" : "hidden"}</span>;
}

describe("useHold", () => {
  test("shows at once, stays its time after a short work and goes at once after a long one", async () => {
    const container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
    const shown = () => container.textContent;
    act(() => root?.render(<Held active={false} />));
    expect(shown()).toBe("hidden");
    act(() => root?.render(<Held active={true} />));
    expect(shown()).toBe("shown");
    act(() => root?.render(<Held active={false} />));
    expect(shown()).toBe("shown");
    await act(async () => Bun.sleep(90));
    expect(shown()).toBe("hidden");
    act(() => root?.render(<Held active={true} />));
    await act(async () => Bun.sleep(80));
    act(() => root?.render(<Held active={false} />));
    await act(async () => Bun.sleep(10));
    expect(shown()).toBe("hidden");
  });
});

describe("withSign", () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  const start = () => {
    jest.useFakeTimers();
    const signs: string[] = [];
    const { promise, resolve, reject } = Promise.withResolvers<string>();
    const told = withSign(promise, () => {
      signs.push("shown");
      return () => signs.push("gone");
    });
    const pass = (ms: number) =>
      act(async () => {
        jest.advanceTimersByTime(ms);
      });
    return { signs, told, pass, resolve, reject };
  };

  test("short work shows nothing, not even later, and hands on what it brought or why it failed", async () => {
    const done = start();
    await done.pass(590);
    done.resolve("copied");
    expect(await done.told).toBe("copied");
    await done.pass(5000);
    expect(done.signs).toEqual([]);
    const failed = start();
    await failed.pass(590);
    failed.reject(new Error("no room"));
    await expect(failed.told).rejects.toThrow("no room");
    await failed.pass(5000);
    expect(failed.signs).toEqual([]);
  });

  test("longer work shows its sign once, long enough to be read, and only then hands on its result", async () => {
    const { signs, told, pass, resolve } = start();
    void told.then((value) => signs.push(value));
    await pass(590);
    expect(signs).toEqual([]);
    await pass(20);
    expect(signs).toEqual(["shown"]);
    await pass(90);
    resolve("copied");
    await pass(0);
    await pass(390);
    expect(signs).toEqual(["shown"]);
    await pass(20);
    expect(signs).toEqual(["shown", "gone", "copied"]);
  });

  test("the sign goes at once when it was there for long, also when the work fails", async () => {
    const { signs, told, pass, reject } = start();
    await pass(3000);
    expect(signs).toEqual(["shown"]);
    reject(new Error("no room"));
    await expect(told).rejects.toThrow("no room");
    expect(signs).toEqual(["shown", "gone"]);
  });
});
