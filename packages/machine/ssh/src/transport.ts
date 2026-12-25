import type { Duplex } from "node:stream";
import type { ConnectionState, ExecOptions, StreamOptions } from "./connection";
import type { SshError } from "./errors";
import type { ExecResult, RemoteProcess, StreamHandlers } from "./process";
import type { SftpSession } from "./sftp";

export interface Transport {
  readonly state: ConnectionState;
  connect(): Promise<void>;
  exec(command: string, options?: ExecOptions): Promise<ExecResult>;
  stream(command: string | null, handlers: StreamHandlers, options?: StreamOptions): Promise<RemoteProcess>;
  forward(port: number, host?: string): Promise<Duplex>;
  sftp(): Promise<SftpSession>;
  onUp(fn: () => void): () => void;
  onDown(fn: (error: SshError) => void): () => void;
  close(): Promise<void>;
}

export function relayTransport(
  current: () => Transport,
  changes: Partial<Omit<Transport, "state">> = {},
): Transport {
  return {
    get state() {
      return current().state;
    },
    connect: async () => current().connect(),
    exec: async (command, options) => current().exec(command, options),
    stream: async (command, handlers, options) => current().stream(command, handlers, options),
    forward: async (port, host) => current().forward(port, host),
    sftp: async () => current().sftp(),
    onUp: (fn) => current().onUp(fn),
    onDown: (fn) => current().onDown(fn),
    close: async () => current().close(),
    ...changes,
  };
}
