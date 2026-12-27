import { type AddressInfo, createServer, type Server, type Socket } from "node:net";
import type { Duplex } from "node:stream";
import { SshError, type Transport } from "@apex-hub/machine-ssh";

const IDLE_MS = 10 * 60 * 1000;
const SWEEP_MS = 60 * 1000;

export type RelayProblem = "closed" | "away";

export interface Relays {
  port(grantId: string, port: number): Promise<number>;
  problem(grantId: string, port: number, since: number): RelayProblem | null;
  drop(grantId: string): void;
  stop(): void;
}

export interface RelayDeps {
  readonly transport: (grantId: string) => Pick<Transport, "forward">;
  readonly now: () => number;
  readonly idleMs?: number;
}

interface Relay {
  readonly server: Server;
  readonly ready: Promise<number>;
  readonly sockets: Set<Socket>;
  used: number;
  failed: { readonly at: number; readonly problem: RelayProblem } | null;
}

const keyOf = (grantId: string, port: number): string => `${grantId}:${port}`;

async function dial(transport: Pick<Transport, "forward">, port: number): Promise<Duplex> {
  try {
    return await transport.forward(port);
  } catch (error) {
    if (error instanceof SshError && error.code === "channel_failed") {
      return transport.forward(port, "::1").catch(() => {
        throw error;
      });
    }
    throw error;
  }
}

export function createRelays({ transport, now, idleMs = IDLE_MS }: RelayDeps): Relays {
  const relays = new Map<string, Relay>();

  const close = (key: string, relay: Relay): void => {
    relays.delete(key);
    relay.server.close();
    for (const socket of relay.sockets) {
      socket.destroy();
    }
  };

  const open = (grantId: string, port: number): Relay => {
    const sockets = new Set<Socket>();
    const server = createServer((socket) => {
      sockets.add(socket);
      socket.pause();
      socket.on("error", () => socket.destroy());
      socket.on("close", () => {
        sockets.delete(socket);
        relay.used = now();
      });
      void (async () => {
        try {
          const far = await dial(transport(grantId), port);
          relay.failed = null;
          if (socket.destroyed) {
            far.destroy();
            return;
          }
          far.on("error", () => socket.destroy());
          far.on("close", () => socket.end());
          socket.on("close", () => far.destroy());
          far.pipe(socket);
          socket.pipe(far);
        } catch (error) {
          const closed = error instanceof SshError && error.code === "channel_failed";
          relay.failed = { at: now(), problem: closed ? "closed" : "away" };
          socket.destroy();
        }
      })();
    });
    const ready = new Promise<number>((resolve, reject) => {
      server.on("error", reject);
      server.listen(0, "127.0.0.1", () => {
        const address: AddressInfo | string | null = server.address();
        if (address === null || typeof address === "string") {
          reject(new Error("the relay has no port"));
        } else {
          resolve(address.port);
        }
      });
    });
    const relay: Relay = { server, ready, sockets, used: now(), failed: null };
    return relay;
  };

  const sweeper = setInterval(() => {
    for (const [key, relay] of relays) {
      if (relay.sockets.size === 0 && now() - relay.used > idleMs) {
        close(key, relay);
      }
    }
  }, SWEEP_MS);
  sweeper.unref();

  return {
    async port(grantId, port) {
      const key = keyOf(grantId, port);
      const relay = relays.get(key) ?? open(grantId, port);
      relays.set(key, relay);
      relay.used = now();
      try {
        return await relay.ready;
      } catch (error) {
        close(key, relay);
        throw error;
      }
    },
    problem(grantId, port, since) {
      const failed = relays.get(keyOf(grantId, port))?.failed ?? null;
      return failed !== null && failed.at >= since ? failed.problem : null;
    },
    drop(grantId) {
      for (const [key, relay] of relays) {
        if (key.startsWith(`${grantId}:`)) {
          close(key, relay);
        }
      }
    },
    stop() {
      clearInterval(sweeper);
      for (const [key, relay] of relays) {
        close(key, relay);
      }
    },
  };
}
