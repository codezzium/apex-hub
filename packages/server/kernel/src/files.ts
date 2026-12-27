import type { Principal, Realm } from "@apex-hub/protocol";

export interface FileUpload {
  readonly principal: Principal;
  readonly query: URLSearchParams;
  readonly body: AsyncIterable<Uint8Array>;
}

export interface ByteSpan {
  readonly start: number;
  readonly end: number;
}

export type PartOf = (size: number) => ByteSpan;

export interface FileAsk {
  readonly part?: PartOf;
  readonly signal?: AbortSignal;
}

export interface ServedFile {
  readonly name: string;
  readonly mediaType: string;
  readonly size: number;
  readonly part?: ByteSpan;
  readonly kept?: boolean;
  open(): ReadableStream<Uint8Array>;
}

export interface FileRoute {
  readonly realm: Realm;
  readonly uploads?: {
    readonly maxBytes: number;
    receive(upload: FileUpload): Promise<unknown>;
  };
  serve(principal: Principal, id: string, ask: FileAsk): Promise<ServedFile | null>;
}

export interface FileRegistry {
  register(owner: string, def: FileRoute): void;
  owners(): readonly string[];
  find(owner: string): FileRoute | null;
}

export function createFileRegistry(): FileRegistry {
  const routes = new Map<string, FileRoute>();
  return {
    register(owner, def) {
      if (routes.has(owner)) {
        throw new Error(`module "${owner}" already registered its file route`);
      }
      routes.set(owner, def);
    },
    owners() {
      return [...routes.keys()].sort();
    },
    find(owner) {
      return routes.get(owner) ?? null;
    },
  };
}
