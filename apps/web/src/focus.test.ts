import { describe, expect, test } from "bun:test";
import { type FocusSource, trackFocus } from "./focus";

class FakeDocument extends EventTarget implements FocusSource {
  visibilityState: DocumentVisibilityState = "visible";
  focused = true;

  hasFocus(): boolean {
    return this.focused;
  }
}

describe("tab focus", () => {
  test("counts only a visible tab with focus, follows focus, blur and visibility, and stops on release", () => {
    const doc = new FakeDocument();
    const win = new EventTarget();
    const seen: boolean[] = [];
    const stop = trackFocus({ setFocus: (focused) => seen.push(focused) }, doc, win);
    expect(seen).toEqual([true]);
    doc.focused = false;
    win.dispatchEvent(new Event("blur"));
    doc.focused = true;
    win.dispatchEvent(new Event("focus"));
    doc.visibilityState = "hidden";
    doc.dispatchEvent(new Event("visibilitychange"));
    doc.visibilityState = "visible";
    doc.dispatchEvent(new Event("visibilitychange"));
    expect(seen).toEqual([true, false, true, false, true]);
    stop();
    win.dispatchEvent(new Event("blur"));
    doc.dispatchEvent(new Event("visibilitychange"));
    expect(seen).toHaveLength(5);
  });
});
