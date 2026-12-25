import { useSyncExternalStore } from "react";

const NARROW = "(max-width: 46rem)";

export const isNarrow = (): boolean => matchMedia(NARROW).matches;

function watchWidth(changed: () => void): () => void {
  const query = matchMedia(NARROW);
  query.addEventListener("change", changed);
  return () => query.removeEventListener("change", changed);
}

export const useNarrow = (): boolean => useSyncExternalStore(watchWidth, isNarrow);
