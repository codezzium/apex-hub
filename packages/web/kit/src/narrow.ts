import { createContext, useContext, useMemo, useSyncExternalStore } from "react";

const NARROW = "(max-width: 46rem)";

export const NarrowPane = createContext(false);

const SHORT = "(max-height: 30rem)";

export const isSmall = (): boolean => isNarrow() || matchMedia(SHORT).matches;
export const isNarrow = (): boolean => matchMedia(NARROW).matches;

const watching =
  (media: string) =>
  (changed: () => void): (() => void) => {
    const query = matchMedia(media);
    query.addEventListener("change", changed);
    return () => query.removeEventListener("change", changed);
  };
const watchNarrow = watching(NARROW);
const watchSmall = watching(`${NARROW}, ${SHORT}`);

export const useSmall = (): boolean => useSyncExternalStore(watchSmall, isSmall);

export function useNarrow(): boolean {
  const pane = useContext(NarrowPane);
  return useSyncExternalStore(watchNarrow, isNarrow) || pane;
}

export function useWiderThan(rem: number): boolean {
  const media = `(min-width: ${rem}rem)`;
  const watch = useMemo(() => watching(media), [media]);
  return useSyncExternalStore(watch, () => matchMedia(media).matches);
}
