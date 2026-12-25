import { useEffect, useRef, useState } from "react";

const DELAY_MS = 600;
const HOLD_MS = 500;

export async function waitSignOver(startedAt: number): Promise<void> {
  const elapsed = performance.now() - startedAt;
  const until = DELAY_MS + HOLD_MS;
  if (elapsed > DELAY_MS && elapsed < until) {
    await new Promise((resolve) => setTimeout(resolve, until - elapsed));
  }
}

export async function withSign<Result>(work: Promise<Result>, show: () => () => void): Promise<Result> {
  const startedAt = performance.now();
  const sign: { hide: (() => void) | null } = { hide: null };
  const timer = setTimeout(() => {
    sign.hide = show();
  }, DELAY_MS);
  try {
    return await work;
  } finally {
    clearTimeout(timer);
    if (sign.hide !== null) {
      await waitSignOver(startedAt);
      sign.hide();
    }
  }
}

export function useHold(active: boolean, holdMs = HOLD_MS): boolean {
  const [held, setHeld] = useState(active);
  const since = useRef(0);
  if (active && !held) {
    setHeld(true);
  }
  useEffect(() => {
    if (active) {
      since.current = Date.now();
      return;
    }
    if (!held) {
      return;
    }
    const timer = setTimeout(() => setHeld(false), Math.max(0, since.current + holdMs - Date.now()));
    return () => clearTimeout(timer);
  }, [active, held, holdMs]);
  return active || held;
}

export function useLater(active: boolean, delayMs = DELAY_MS, holdMs = HOLD_MS): boolean {
  const [shown, setShown] = useState(false);
  const since = useRef(0);
  useEffect(() => {
    if (active && !shown) {
      const timer = setTimeout(() => {
        since.current = Date.now();
        setShown(true);
      }, delayMs);
      return () => clearTimeout(timer);
    }
    if (!active && shown) {
      const left = since.current + holdMs - Date.now();
      if (left <= 0) {
        setShown(false);
        return;
      }
      const timer = setTimeout(() => setShown(false), left);
      return () => clearTimeout(timer);
    }
    return;
  }, [active, shown, delayMs, holdMs]);
  return shown;
}
