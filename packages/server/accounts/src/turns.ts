export type InTurn = <T>(key: string, job: () => Promise<T>) => Promise<T>;

export function createTurns(): InTurn {
  const lanes = new Map<string, Promise<void>>();
  return async (key, job) => {
    const before = lanes.get(key);
    const turn = (async () => {
      await before;
      return job();
    })();
    const over = turn.then(
      () => undefined,
      () => undefined,
    );
    lanes.set(key, over);
    try {
      return await turn;
    } finally {
      if (lanes.get(key) === over) {
        lanes.delete(key);
      }
    }
  };
}
