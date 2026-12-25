export interface FocusTarget {
  setFocus(focused: boolean): void;
}

export interface FocusSource {
  readonly visibilityState: DocumentVisibilityState;
  hasFocus(): boolean;
  addEventListener(type: "visibilitychange", listener: () => void): void;
  removeEventListener(type: "visibilitychange", listener: () => void): void;
}

export interface FocusWindow {
  addEventListener(type: "focus" | "blur", listener: () => void): void;
  removeEventListener(type: "focus" | "blur", listener: () => void): void;
}

export function trackFocus(target: FocusTarget, doc: FocusSource, win: FocusWindow): () => void {
  const report = (): void => target.setFocus(doc.visibilityState === "visible" && doc.hasFocus());
  win.addEventListener("focus", report);
  win.addEventListener("blur", report);
  doc.addEventListener("visibilitychange", report);
  report();
  return () => {
    win.removeEventListener("focus", report);
    win.removeEventListener("blur", report);
    doc.removeEventListener("visibilitychange", report);
  };
}
