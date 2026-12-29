import type { Principal, Realm } from "@apex-hub/protocol";
import type { HostSocket } from "./hosts";

export interface SocketRoute {
  readonly realm: Realm;
  open(principal: Principal, id: string): HostSocket | null;
}

export interface SocketRegistry {
  register(owner: string, route: SocketRoute): void;
  find(module: string): SocketRoute | null;
}

export function createSocketRegistry(): SocketRegistry {
  const routes = new Map<string, SocketRoute>();
  return {
    register(owner, route) {
      if (routes.has(owner)) {
        throw new Error(`module "${owner}" already serves sockets`);
      }
      routes.set(owner, route);
    },
    find(module) {
      return routes.get(module) ?? null;
    },
  };
}
