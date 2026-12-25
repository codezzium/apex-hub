import { refuse } from "@apex-hub/protocol";

export interface HostGate {
  enter(hostId: string, hostName: string): () => void;
  lock(hostId: string, hostName: string): () => void;
  locked(hostId: string): boolean;
  inTurn<T>(hostId: string, work: () => Promise<T>): Promise<T>;
}

const once = (release: () => void): (() => void) => {
  let done = false;
  return () => {
    if (!done) {
      done = true;
      release();
    }
  };
};

export function createHostGate(): HostGate {
  const inside = new Map<string, number>();
  const closed = new Set<string>();
  const turns = new Map<string, Promise<unknown>>();
  return {
    enter(hostId, hostName) {
      if (closed.has(hostId)) {
        throw refuse("incus_busy", { host: hostName });
      }
      inside.set(hostId, (inside.get(hostId) ?? 0) + 1);
      return once(() => {
        const left = (inside.get(hostId) ?? 1) - 1;
        if (left > 0) {
          inside.set(hostId, left);
        } else {
          inside.delete(hostId);
        }
      });
    },
    lock(hostId, hostName) {
      if (closed.has(hostId)) {
        throw refuse("job_running", { host: hostName });
      }
      if (inside.has(hostId)) {
        throw refuse("container_in_work", { host: hostName });
      }
      closed.add(hostId);
      return once(() => closed.delete(hostId));
    },
    locked(hostId) {
      return closed.has(hostId);
    },
    inTurn(hostId, work) {
      const turn = (turns.get(hostId) ?? Promise.resolve()).then(work, work);
      turns.set(hostId, turn);
      const leave = (): void => {
        if (turns.get(hostId) === turn) {
          turns.delete(hostId);
        }
      };
      turn.then(leave, leave);
      return turn;
    },
  };
}
