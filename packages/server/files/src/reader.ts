import {
  askForBytes,
  askToSkip,
  type FileHead,
  parseFileHead,
  readFileCommand,
} from "@apex-hub/machine-scripts";
import type { ProcessExit, Transport } from "@apex-hub/machine-ssh";
import { type HubError, refuse } from "@apex-hub/protocol";
import { type MachineUser, machineRefusal } from "@apex-hub/server-fleet";
import type { PartOf } from "@apex-hub/server-kernel";

const BLOCK_BYTES = 1024 * 1024;
const WINDOW_BYTES = 3 * BLOCK_BYTES;
const GREETING_BYTES = 256 * 1024;
const PATH_CHARS = 4096;
const OPEN_MS = 20_000;
const STALL_MS = 60_000;

export interface FilePlace {
  readonly cwd: string;
  readonly path: string;
  readonly who: MachineUser;
}

export interface FileReader {
  readonly path: string;
  readonly size: number;
  readonly start: number;
  readonly end: number;
  read(): Promise<Uint8Array | null>;
  close(): void;
}

export interface ReaderWaits {
  readonly openMs?: number;
  readonly stallMs?: number;
}

function refusalOf({ answer, path }: FileHead, { machine, user }: MachineUser): HubError | null {
  switch (answer) {
    case "ok":
      return null;
    case "missing":
      return refuse("file_not_there", { path, machine, user });
    case "several":
      return refuse("file_several", { path });
    case "folder":
      return refuse("file_is_folder", { path });
    case "special":
      return refuse("file_not_plain", { path });
    case "denied":
      return refuse("file_denied", { path, machine, user });
  }
}

export const beginning =
  (most: number): PartOf =>
  (size) => ({ start: 0, end: Math.min(size, most) });

export async function openFile(
  transport: Transport,
  { cwd, path, who }: FilePlace,
  partOf: PartOf = beginning(Number.POSITIVE_INFINITY),
  { openMs = OPEN_MS, stallMs = STALL_MS }: ReaderWaits = {},
): Promise<FileReader> {
  const parts: Uint8Array[] = [];
  let before = Buffer.alloc(0);
  let head: FileHead | null = null;
  let exit: ProcessExit | null = null;
  let closed = false;
  let asked = 0;
  let received = 0;
  let wake: () => void = () => undefined;

  const keep = (bytes: Uint8Array): void => {
    received += bytes.byteLength;
    if (received > asked) {
      throw new Error("the machine sent more than it was asked for");
    }
    parts.push(new Uint8Array(bytes));
  };
  const take = (chunk: Uint8Array): void => {
    if (closed) {
      return;
    }
    if (head === null) {
      before = Buffer.concat([before, chunk]);
      const parsed = parseFileHead(before);
      if (parsed !== null) {
        head = parsed.head;
        before = Buffer.alloc(0);
        if (parsed.rest.byteLength > 0) {
          keep(parsed.rest);
        }
      } else if (before.byteLength > GREETING_BYTES) {
        throw new Error("the machine sent no head of the file");
      }
    } else {
      keep(chunk);
    }
    wake();
  };

  const process = await transport
    .connect()
    .then(() => transport.stream(readFileCommand(cwd, path), { onStdout: take }))
    .catch((error: unknown) => {
      throw machineRefusal(error, who);
    });
  void process.done.then((result) => {
    exit = result;
    wake();
  });
  const close = (): void => {
    if (!closed) {
      closed = true;
      parts.length = 0;
      process.end();
      if (exit === null) {
        void process.kill().catch(() => undefined);
      }
      wake();
    }
  };
  const changed = async (ms: number): Promise<boolean> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<false>((resolve) => {
      timer = setTimeout(() => resolve(false), ms);
    });
    const news = new Promise<true>((resolve) => {
      wake = () => resolve(true);
    });
    try {
      return await Promise.race([news, late]);
    } finally {
      clearTimeout(timer);
      wake = () => undefined;
    }
  };
  const gone = (): HubError =>
    exit?.lost === true
      ? refuse("machine_lost", { machine: who.machine })
      : refuse("file_no_answer", { machine: who.machine });

  const headNow = (): FileHead | null => head;
  const headOf = async (): Promise<FileHead> => {
    const until = performance.now() + openMs;
    for (;;) {
      const known = headNow();
      if (known !== null) {
        return known;
      }
      const left = until - performance.now();
      if (exit !== null || left <= 0) {
        throw gone();
      }
      await changed(left);
    }
  };

  let found: FileHead;
  try {
    found = await headOf();
    if (found.path.length > PATH_CHARS) {
      throw gone();
    }
    const refusal = refusalOf(found, who);
    if (refusal !== null) {
      throw refusal;
    }
  } catch (error) {
    close();
    throw error;
  }

  const { start, end } = partOf(found.size);
  const whole = end - start;
  let given = 0;
  let ahead = start;
  const ask = async (): Promise<void> => {
    try {
      if (ahead > 0 && whole > 0) {
        const past = ahead;
        ahead = 0;
        await process.write(askToSkip(past));
      }
      while (asked < whole && asked - given < WINDOW_BYTES) {
        const count = Math.min(BLOCK_BYTES, whole - asked);
        asked += count;
        await process.write(askForBytes(count));
      }
    } catch {
      return;
    }
    if (asked >= whole) {
      process.end();
    }
  };
  if (whole === 0) {
    process.end();
  }

  return {
    path: found.path,
    size: found.size,
    start,
    end,
    close,
    async read() {
      while (given < whole) {
        if (closed) {
          throw gone();
        }
        const part = parts.shift();
        if (part !== undefined) {
          const wanted = part.subarray(0, whole - given);
          given += wanted.byteLength;
          void ask();
          return wanted;
        }
        await ask();
        if (parts.length === 0 && (exit !== null || !(await changed(stallMs))) && parts.length === 0) {
          close();
          throw gone();
        }
      }
      return null;
    },
  };
}
