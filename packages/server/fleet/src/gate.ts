import type { RemoteProcess, Transport } from "@apex-hub/machine-ssh";

export type Settled = () => Promise<void> | null;

function gatedProcess(process: RemoteProcess, settled: Settled): RemoteProcess {
  let waiting = 0;
  let chain: Promise<void> = Promise.resolve();
  const inOrder = (work: () => void | Promise<void>): Promise<void> => {
    const ready = settled();
    if (ready === null && waiting === 0) {
      return Promise.resolve(work());
    }
    ready?.catch(() => undefined);
    waiting += 1;
    const job = chain
      .then(() => ready)
      .then(work)
      .finally(() => {
        waiting -= 1;
      });
    chain = job.catch(() => undefined);
    return job;
  };
  return {
    done: process.done,
    write: (data) => inOrder(() => process.write(data)),
    end: () => {
      inOrder(() => process.end()).catch(() => process.end());
    },
    signal: (name) => process.signal(name),
    kill: () => process.kill(),
    resize: (cols, rows) => process.resize(cols, rows),
  };
}

export function gatedTransport(transport: Transport, settled: Settled): Transport {
  return {
    get state() {
      return transport.state;
    },
    connect: () => transport.connect(),
    async exec(command, options) {
      await settled();
      return transport.exec(command, options);
    },
    async stream(command, handlers, options) {
      await settled();
      return gatedProcess(await transport.stream(command, handlers, options), settled);
    },
    async forward(port, host) {
      await settled();
      return transport.forward(port, host);
    },
    async sftp() {
      await settled();
      return transport.sftp();
    },
    onUp: (fn) => transport.onUp(fn),
    onDown: (fn) => transport.onDown(fn),
    close: () => transport.close(),
  };
}
