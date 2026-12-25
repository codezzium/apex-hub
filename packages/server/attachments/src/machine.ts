import {
  fileFailure,
  parseRemovedFiles,
  parseSavedFile,
  removeFilesCommand,
  saveFileCommand,
  storedName,
} from "@apex-hub/machine-scripts";
import type { Transport } from "@apex-hub/machine-ssh";
import { FILE_PROBLEMS, FileError, refuse } from "@apex-hub/protocol";
import { type MachineUser, machineRefusal } from "@apex-hub/server-fleet";

const CHUNK_BYTES = 64 * 1024;
const REMOVE_WAIT_MS = 30_000;
const ANSWER_CHARS = 64 * 1024;

export interface FileToMachine {
  readonly cwd: string;
  readonly sessionId: string;
  readonly id: string;
  readonly name: string;
  readonly size: number;
  readonly source: AsyncIterable<Uint8Array>;
  readonly who: MachineUser;
}

async function within<T>(work: Promise<T>, ms: number, stalled: () => void): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      stalled();
      reject(refuse("machine_stalled"));
    }, ms);
  });
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}

function* pieces(chunk: Uint8Array): Generator<Uint8Array> {
  for (let at = 0; at < chunk.byteLength; at += CHUNK_BYTES) {
    yield chunk.subarray(at, at + CHUNK_BYTES);
  }
}

export async function saveOnMachine(
  transport: Transport,
  file: FileToMachine,
  check: () => void,
  stallMs: number,
  signal: AbortSignal,
): Promise<string> {
  const wanted = (): void => {
    signal.throwIfAborted();
    check();
  };
  const target = {
    cwd: file.cwd,
    sessionId: file.sessionId,
    name: storedName(file.id, file.name),
    size: file.size,
  };
  let stdout = "";
  const decoder = new TextDecoder();
  await transport.connect().catch((error: unknown) => {
    throw machineRefusal(error, file.who);
  });
  wanted();
  const process = await transport
    .stream(saveFileCommand(target), {
      onStdout: (chunk) => {
        stdout = (stdout + decoder.decode(chunk, { stream: true })).slice(-ANSWER_CHARS);
      },
    })
    .catch((error: unknown) => {
      throw machineRefusal(error, file.who);
    });
  const abandon = (): void => {
    void process.kill().catch(() => undefined);
  };
  const dropped = new Promise<never>((_resolve, reject) => {
    const leave = (): void => {
      process.signal("TERM");
      process.end();
      reject(signal.reason);
    };
    if (signal.aborted) {
      leave();
    } else {
      signal.addEventListener("abort", leave, { once: true });
    }
  });
  dropped.catch(() => undefined);
  let sent = 0;
  let refused: { readonly error: unknown } | null = null;
  let lost: unknown = null;
  try {
    for await (const chunk of file.source) {
      for (const piece of pieces(chunk)) {
        try {
          wanted();
        } catch (error) {
          refused = { error };
          break;
        }
        await within(Promise.race([process.write(piece), dropped]), stallMs, abandon);
        sent += piece.byteLength;
      }
      if (refused !== null) {
        break;
      }
    }
  } catch (error) {
    lost = error;
  }
  process.end();
  const exit = await within(process.done, stallMs, abandon);
  if (refused !== null) {
    throw refused.error;
  }
  if (exit.code === 0) {
    const path = parseSavedFile(stdout, target);
    if (path !== null) {
      return path;
    }
  }
  signal.throwIfAborted();
  if (exit.code === null) {
    throw machineRefusal(lost ?? new Error("the machine went away while it took the file"), file.who);
  }
  if (lost === null && sent < file.size) {
    throw new FileError("gone", file.name, `${file.name} is no longer whole on the hub; attach it again`);
  }
  const failure = fileFailure(exit.code);
  const problem = FILE_PROBLEMS.find((known) => known === failure.reason);
  const text = `${file.name}: ${failure.message}`;
  throw problem === undefined
    ? refuse("file_not_saved", { name: file.name }, { message: text })
    : new FileError(problem, file.name, text);
}

export type Removal = "done" | "refused" | "later";

export async function removeFromMachine(
  transport: Transport,
  cwd: string,
  sessionId: string,
  names?: readonly string[],
): Promise<Removal> {
  const result = await transport.exec(removeFilesCommand(cwd, sessionId, names), {
    timeoutMs: REMOVE_WAIT_MS,
    maxOutputBytes: ANSWER_CHARS,
  });
  if (result.code === 0 && parseRemovedFiles(result.stdout) !== null) {
    return "done";
  }
  return fileFailure(result.code).reason === "unsafe" ? "refused" : "later";
}
