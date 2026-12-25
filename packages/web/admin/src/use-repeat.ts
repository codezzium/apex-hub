import { useEffect } from "react";

export function useRepeat(work: () => Promise<void>, everyMs: number): void {
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let over = false;
    const wait = (): void => {
      clearTimeout(timer);
      if (!over) {
        timer = setTimeout(turn, everyMs);
      }
    };
    const turn = (): void => {
      clearTimeout(timer);
      if (document.visibilityState === "visible") {
        work().then(wait, wait);
      }
    };
    document.addEventListener("visibilitychange", turn);
    wait();
    return () => {
      over = true;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", turn);
    };
  }, [work, everyMs]);
}
