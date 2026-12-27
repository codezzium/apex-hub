const SETTLE_MS = 400;
const GAP_MS = 2000;
const GAP_TIMES = 4;
const GAP_LIMIT_MS = 60_000;
const RETRY_MS = 30_000;

export interface TreeFollower {
  now(): void;
  ask(): void;
  stop(): void;
}

export function followTree(read: () => Promise<boolean>): TreeFollower {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let due = Number.POSITIVE_INFINITY;
  let freeAt = 0;
  let running = false;
  let wanted = false;
  let stopped = false;
  const drop = (): void => {
    clearTimeout(timer);
    due = Number.POSITIVE_INFINITY;
  };
  const run = async (): Promise<void> => {
    drop();
    running = true;
    wanted = false;
    const from = Date.now();
    const good = await read();
    const now = Date.now();
    running = false;
    freeAt = now + Math.min(GAP_LIMIT_MS, Math.max(GAP_MS, (now - from) * GAP_TIMES));
    if (wanted) {
      plan(SETTLE_MS);
    } else if (!good) {
      plan(RETRY_MS);
    }
  };
  const plan = (waitMs: number): void => {
    const at = Math.max(Date.now() + waitMs, freeAt);
    if (stopped || at >= due) {
      return;
    }
    drop();
    due = at;
    timer = setTimeout(() => {
      drop();
      if (!document.hidden) {
        void run();
      }
    }, at - Date.now());
  };
  const ask = (): void => {
    if (running) {
      wanted = true;
    } else {
      plan(SETTLE_MS);
    }
  };
  const back = (): void => {
    if (!document.hidden) {
      ask();
    }
  };
  document.addEventListener("visibilitychange", back);
  window.addEventListener("focus", back);
  return {
    now() {
      if (running) {
        wanted = true;
      } else {
        void run();
      }
    },
    ask,
    stop() {
      stopped = true;
      drop();
      document.removeEventListener("visibilitychange", back);
      window.removeEventListener("focus", back);
    },
  };
}
