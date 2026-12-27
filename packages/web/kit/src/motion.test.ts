import { afterEach, describe, expect, test } from "bun:test";
import { viewTransition } from "./motion";

const original = {
  start: Object.getOwnPropertyDescriptor(document, "startViewTransition"),
  matchMedia: globalThis.matchMedia,
};

function stubTransition(ready: Promise<void> = Promise.resolve()): string[] {
  const calls: string[] = [];
  Object.defineProperty(document, "startViewTransition", {
    configurable: true,
    value: (update: () => void) => {
      calls.push("start");
      update();
      return { ready };
    },
  });
  return calls;
}

function stubReducedMotion(reduce: boolean): void {
  globalThis.matchMedia = ((query: string) =>
    ({ matches: reduce && query.includes("reduce") }) as MediaQueryList) as typeof matchMedia;
}

afterEach(() => {
  if (original.start === undefined) {
    Reflect.deleteProperty(document, "startViewTransition");
  } else {
    Object.defineProperty(document, "startViewTransition", original.start);
  }
  globalThis.matchMedia = original.matchMedia;
});

describe("viewTransition", () => {
  test("runs the update directly when the browser has no view transitions", () => {
    Reflect.deleteProperty(document, "startViewTransition");
    const order: string[] = [];
    viewTransition(() => order.push("update"));
    expect(order).toEqual(["update"]);
  });

  test("wraps the update in a view transition when available", () => {
    const calls = stubTransition();
    stubReducedMotion(false);
    viewTransition(() => calls.push("update"));
    expect(calls).toEqual(["start", "update"]);
  });

  test("one that is cut short by the next is no error of the page", async () => {
    const lost: unknown[] = [];
    const note = (reason: unknown): void => void lost.push(reason);
    process.on("unhandledRejection", note);
    try {
      stubTransition(Promise.reject(new DOMException("Transition was skipped", "AbortError")));
      stubReducedMotion(false);
      viewTransition(() => undefined);
      await Bun.sleep(5);
      expect(lost).toEqual([]);
    } finally {
      process.off("unhandledRejection", note);
    }
  });

  test("skips the transition when the user asks for reduced motion", () => {
    const calls = stubTransition();
    stubReducedMotion(true);
    viewTransition(() => calls.push("update"));
    expect(calls).toEqual(["update"]);
  });
});
