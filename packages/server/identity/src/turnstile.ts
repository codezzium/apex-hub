import { refuse } from "@apex-hub/protocol";

const BUSY_SECONDS = 5;

export interface TurnstileLimits {
  readonly atOnce: number;
  readonly perClient: number;
  readonly waiting: number;
}

export interface Turnstile {
  pass<T>(client: string, work: () => Promise<T>): Promise<T>;
}

export function createTurnstile(limits: TurnstileLimits): Turnstile {
  const lines = new Map<string, (() => void)[]>();
  let running = 0;
  let waiting = 0;

  const next = (): void => {
    const first = lines.entries().next().value;
    if (first === undefined || running >= limits.atOnce) {
      return;
    }
    const [client, line] = first;
    const enter = line.shift();
    lines.delete(client);
    if (line.length > 0) {
      lines.set(client, line);
    }
    waiting -= 1;
    running += 1;
    enter?.();
  };

  return {
    async pass(client, work) {
      const line = lines.get(client) ?? [];
      if (line.length >= limits.perClient || waiting >= limits.waiting) {
        throw refuse("sign_ins_busy", { seconds: BUSY_SECONDS });
      }
      const turn = new Promise<void>((resolve) => line.push(resolve));
      lines.set(client, line);
      waiting += 1;
      next();
      await turn;
      try {
        return await work();
      } finally {
        running -= 1;
        next();
      }
    },
  };
}
