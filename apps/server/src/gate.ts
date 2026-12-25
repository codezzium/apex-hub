import type { Socket } from "@apex-hub/server-realtime";

export type Settled = () => Promise<void> | null;

const AWAY_CODE = 1013;

export function gatedSocket(socket: Socket, settled: Settled): Socket {
  let waiting = 0;
  let held = 0;
  let chain: Promise<void> = Promise.resolve();
  const later = (ready: Promise<void> | null, size: number, work: () => void): void => {
    ready?.catch(() => undefined);
    waiting += 1;
    held += size;
    chain = chain
      .then(() => ready)
      .then(work, () => socket.close(AWAY_CODE, "the database cannot be reached"))
      .finally(() => {
        waiting -= 1;
        held -= size;
      });
  };
  return {
    data: socket.data,
    send(text) {
      const ready = settled();
      if (ready === null && waiting === 0) {
        return socket.send(text);
      }
      later(ready, text.length, () => void socket.send(text));
      return text.length;
    },
    getBufferedAmount: () => socket.getBufferedAmount() + held,
    close(code, reason) {
      if (waiting === 0) {
        socket.close(code, reason);
      } else {
        later(null, 0, () => socket.close(code, reason));
      }
    },
  };
}

export async function settledWithin(settled: Settled, waitMs: number): Promise<boolean> {
  const ready = settled();
  if (ready === null) {
    return true;
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), waitMs);
  });
  const result = await Promise.race([
    ready.then(
      () => true,
      () => false,
    ),
    late,
  ]);
  clearTimeout(timer);
  return result;
}
