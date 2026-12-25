export interface Clock {
  now(): number;
}

export const systemClock: Clock = {
  now: () => Date.now(),
};

export interface ManualClock extends Clock {
  advance(ms: number): void;
  set(ms: number): void;
}

export function manualClock(start: number): ManualClock {
  let current = start;
  return {
    now: () => current,
    advance(ms) {
      if (ms < 0) {
        throw new Error("a clock cannot go back");
      }
      current += ms;
    },
    set(ms) {
      current = ms;
    },
  };
}
