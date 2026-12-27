import type { Logger } from "./log";

export interface HostLink {
  send(data: string | Uint8Array): void;
  close(code?: number, reason?: string): void;
}

export interface HostSocket {
  open(link: HostLink): void;
  message(data: string | Uint8Array): void;
  close(code: number, reason: string): void;
}

export interface HostCall {
  readonly client: string | null;
  patience(seconds: number): void;
  upgrade(socket: HostSocket, headers?: Readonly<Record<string, string>>): boolean;
}

export type HostAnswer = Response | undefined;

export interface HostKindDefinition {
  match(host: string): boolean;
  fetch(request: Request, call: HostCall): HostAnswer | Promise<HostAnswer>;
}

export interface MatchedHost {
  readonly kind: string;
  readonly owner: string;
  readonly def: HostKindDefinition;
}

export interface HostRegistry {
  register(owner: string, kind: string, def: HostKindDefinition): void;
  kinds(): readonly string[];
  find(hostHeader: string | null): MatchedHost | null;
}

export function normalizeHost(hostHeader: string | null): string | null {
  if (hostHeader === null) {
    return null;
  }
  let host = hostHeader.trim().toLowerCase();
  if (host === "") {
    return null;
  }
  if (host.startsWith("[")) {
    const end = host.indexOf("]");
    return end === -1 ? null : host.slice(0, end + 1);
  }
  const colon = host.indexOf(":");
  if (colon !== -1) {
    host = host.slice(0, colon);
  }
  if (host.endsWith(".")) {
    host = host.slice(0, -1);
  }
  return host === "" ? null : host;
}

export function createHostRegistry(log: Logger): HostRegistry {
  const kinds: MatchedHost[] = [];
  return {
    register(owner, kind, def) {
      if (kinds.some((entry) => entry.kind === kind)) {
        throw new Error(`host kind "${kind}" is already registered`);
      }
      kinds.push({ kind, owner, def });
    },
    kinds() {
      return kinds.map((entry) => entry.kind);
    },
    find(hostHeader) {
      const host = normalizeHost(hostHeader);
      if (host === null) {
        return null;
      }
      for (const entry of kinds) {
        let matched = false;
        try {
          matched = entry.def.match(host) === true;
        } catch (error) {
          log.error("host kind match failed", { kind: entry.kind, module: entry.owner, error });
        }
        if (matched) {
          return entry;
        }
      }
      return null;
    },
  };
}
