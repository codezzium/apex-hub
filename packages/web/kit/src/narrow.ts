import { useSyncExternalStore } from "react";

const NARROW = "(max-width: 46rem)";
const ROOMY = "(min-width: 76rem)";

export const isNarrow = (): boolean => matchMedia(NARROW).matches;
const isRoomy = (): boolean => matchMedia(ROOMY).matches;

const watching =
  (media: string) =>
  (changed: () => void): (() => void) => {
    const query = matchMedia(media);
    query.addEventListener("change", changed);
    return () => query.removeEventListener("change", changed);
  };
const watchNarrow = watching(NARROW);
const watchRoomy = watching(ROOMY);

export const useNarrow = (): boolean => useSyncExternalStore(watchNarrow, isNarrow);
export const useRoomy = (): boolean => useSyncExternalStore(watchRoomy, isRoomy);
