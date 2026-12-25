import type { Transport } from "./transport";

const missing = (what: string) => async (): Promise<never> => {
  throw new Error(`the stub transport has no ${what}`);
};

export function stubTransport(parts: Partial<Transport>): Transport {
  return {
    state: "ready",
    connect: async () => undefined,
    exec: missing("exec"),
    stream: missing("stream"),
    forward: missing("forward"),
    sftp: missing("sftp"),
    onUp: () => () => undefined,
    onDown: () => () => undefined,
    close: async () => undefined,
    ...parts,
  };
}
