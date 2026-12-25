import { type RefObject, useEffect, useRef } from "react";

export function useArrival<Element extends HTMLElement>(
  stage: string,
  ready = true,
): RefObject<Element | null> {
  const box = useRef<Element>(null);
  const seen = useRef(stage);
  useEffect(() => {
    if (ready && seen.current !== stage) {
      seen.current = stage;
      box.current?.querySelector<HTMLElement>("[data-arrive]")?.focus({ preventScroll: true });
    }
  }, [stage, ready]);
  return box;
}
