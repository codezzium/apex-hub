import { relayTransport, SshError, type SshErrorCode, type Transport } from "@apex-hub/machine-ssh";

export type Behind = "host" | "container";

const TEXTS: Readonly<Record<Behind, string>> = {
  host: "the machine under this container cannot be reached",
  container: "this container does not answer",
};

const ROUTE_CODES: ReadonlySet<SshErrorCode> = new Set(["config", "unreachable", "unsupported"]);
const OWN_CODES: ReadonlySet<SshErrorCode> = new Set(["timeout", "unreachable", "unsupported"]);

export class VeiledError extends SshError {
  readonly behind: Behind;

  constructor(behind: Behind, cause: unknown) {
    super("unreachable", TEXTS[behind], { cause });
    this.behind = behind;
  }
}

export interface ContainerSpot {
  readonly alias: string;
  readonly address: string | null;
}

export function veiled(error: unknown, spot: ContainerSpot): unknown {
  if (!(error instanceof SshError) || error instanceof VeiledError) {
    return error;
  }
  const { hop, beyond, code } = error;
  if (beyond !== undefined) {
    return new VeiledError(beyond.host === spot.address ? "container" : "host", error);
  }
  if (hop === undefined) {
    return ROUTE_CODES.has(code) ? new VeiledError("host", error) : error;
  }
  if (hop.alias !== spot.alias) {
    return new VeiledError("host", error);
  }
  return OWN_CODES.has(code) ? new VeiledError("container", error) : error;
}

export function veiledTransport(transport: Transport, spot: ContainerSpot): Transport {
  const guarded = async <T>(work: () => Promise<T>): Promise<T> => {
    try {
      return await work();
    } catch (error) {
      throw veiled(error, spot);
    }
  };
  return relayTransport(() => transport, {
    connect: () => guarded(() => transport.connect()),
    exec: (command, options) => guarded(() => transport.exec(command, options)),
    stream: (command, handlers, options) => guarded(() => transport.stream(command, handlers, options)),
    forward: (port, host) => guarded(() => transport.forward(port, host)),
    sftp: () => guarded(() => transport.sftp()),
    onDown: (fn) =>
      transport.onDown((error) => {
        const shown = veiled(error, spot);
        fn(shown instanceof SshError ? shown : error);
      }),
  });
}
