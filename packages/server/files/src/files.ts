import type { Transport } from "@apex-hub/machine-ssh";
import { LOOK_BYTES, type MachineFile, type MachineFileView, refuse } from "@apex-hub/protocol";
import { TypeProbe } from "@apex-hub/server-attachments";
import type { MachineUser } from "@apex-hub/server-fleet";
import type { ServedFile } from "@apex-hub/server-kernel";
import { type FileReader, openFile } from "./reader";

const IMAGE_BYTES = 10 * 1024 * 1024;
const PROBE_BYTES = 8 * 1024;
const OFFER_MS = 60 * 60 * 1000;
const OFFERS_EACH = 200;
const AT_ONCE = 4;
const UNREAD_MS = 5 * 60 * 1000;

export interface FilesPlace {
  readonly cwd: string;
  readonly grantId: string;
  readonly who: MachineUser;
}

export interface FilesDeps {
  readonly now: () => number;
  readonly newId: () => string;
  readonly placeOf: (userId: string, sessionId: string) => FilesPlace;
  readonly transport: (grantId: string) => Transport;
  readonly unreadMs?: number;
}

export interface Files {
  look(userId: string, sessionId: string, path: string): Promise<MachineFileView>;
  offer(userId: string, sessionId: string, path: string): Promise<MachineFile>;
  serve(userId: string, id: string): Promise<ServedFile>;
  stop(): void;
}

interface Offer {
  readonly userId: string;
  readonly sessionId: string;
  readonly path: string;
  readonly until: number;
}

const nameOf = (path: string): string => path.slice(path.lastIndexOf("/") + 1);

function typeOf(head: Uint8Array): { readonly mediaType: string; readonly image: boolean } {
  const probe = new TypeProbe();
  probe.push(head);
  return probe.finish();
}

async function readAll(file: FileReader): Promise<Uint8Array> {
  const parts: Uint8Array[] = [];
  for (let part = await file.read(); part !== null; part = await file.read()) {
    parts.push(part);
  }
  return Buffer.concat(parts);
}

function viewOf(size: number, bytes: Uint8Array): Pick<MachineFileView, "kind" | "text" | "cut"> {
  const none = { text: "", cut: false };
  if (size === 0) {
    return { kind: "empty", ...none };
  }
  if (typeOf(bytes.subarray(0, PROBE_BYTES)).image) {
    return { kind: size <= IMAGE_BYTES ? "image" : "binary", ...none };
  }
  if (bytes.subarray(0, PROBE_BYTES).includes(0)) {
    return { kind: "binary", ...none };
  }
  const cut = bytes.byteLength < size;
  return { kind: "text", text: new TextDecoder().decode(bytes, { stream: cut }), cut };
}

export function createFiles(deps: FilesDeps): Files {
  const offers = new Map<string, Offer>();
  const open = new Set<FileReader>();
  const busy = new Map<string, number>();

  const openAt = (place: FilesPlace, path: string, most?: number): Promise<FileReader> =>
    openFile(deps.transport(place.grantId), { cwd: place.cwd, path, who: place.who }, most);

  const offered = (userId: string, sessionId: string, { path, size }: FileReader): MachineFile => {
    const now = deps.now();
    for (const [id, offer] of offers) {
      if (offer.until <= now) {
        offers.delete(id);
      }
    }
    const own = [...offers].filter(([, offer]) => offer.userId === userId);
    for (const [id] of own.slice(0, Math.max(0, own.length + 1 - OFFERS_EACH))) {
      offers.delete(id);
    }
    const id = deps.newId();
    offers.set(id, { userId, sessionId, path, until: now + OFFER_MS });
    return { id, path, name: nameOf(path), size };
  };

  const takeRoom = ({ grantId, who }: FilesPlace): (() => void) => {
    const taken = busy.get(grantId) ?? 0;
    if (taken >= AT_ONCE) {
      throw refuse("files_many", { machine: who.machine });
    }
    busy.set(grantId, taken + 1);
    let held = true;
    return () => {
      if (held) {
        held = false;
        const left = (busy.get(grantId) ?? 1) - 1;
        if (left > 0) {
          busy.set(grantId, left);
        } else {
          busy.delete(grantId);
        }
      }
    };
  };

  const reading = async <T>(
    place: FilesPlace,
    path: string,
    most: number,
    work: (file: FileReader) => Promise<T>,
  ): Promise<T> => {
    const leave = takeRoom(place);
    try {
      const file = await openAt(place, path, most);
      try {
        return await work(file);
      } finally {
        file.close();
      }
    } finally {
      leave();
    }
  };

  const streamOf = (
    file: FileReader,
    first: Uint8Array | null,
    leave: () => void,
  ): ReadableStream<Uint8Array> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const done = (): void => {
      clearTimeout(timer);
      open.delete(file);
      file.close();
      leave();
    };
    const wait = (): void => {
      clearTimeout(timer);
      timer = setTimeout(done, deps.unreadMs ?? UNREAD_MS);
    };
    let next = first;
    wait();
    return new ReadableStream<Uint8Array>(
      {
        async pull(controller) {
          wait();
          try {
            const part = next ?? (await file.read());
            next = null;
            if (part === null) {
              done();
              controller.close();
            } else {
              controller.enqueue(part);
            }
          } catch (error) {
            done();
            controller.error(error);
          }
        },
        cancel: done,
      },
      { highWaterMark: 0 },
    );
  };

  return {
    async look(userId, sessionId, path) {
      return reading(deps.placeOf(userId, sessionId), path, LOOK_BYTES, async (file) => {
        const bytes = await readAll(file);
        return { ...offered(userId, sessionId, file), ...viewOf(file.size, bytes) };
      });
    },
    async offer(userId, sessionId, path) {
      return reading(deps.placeOf(userId, sessionId), path, 0, async (file) =>
        offered(userId, sessionId, file),
      );
    },
    async serve(userId, id) {
      const offer = offers.get(id);
      if (offer === undefined || offer.userId !== userId || offer.until <= deps.now()) {
        throw refuse("file_link_old");
      }
      const place = deps.placeOf(userId, offer.sessionId);
      const leave = takeRoom(place);
      let file: FileReader | null = null;
      try {
        const reader = await openAt(place, offer.path);
        file = reader;
        open.add(reader);
        const first = await reader.read();
        return {
          name: nameOf(reader.path),
          mediaType: typeOf((first ?? new Uint8Array()).subarray(0, PROBE_BYTES)).mediaType,
          size: reader.size,
          kept: false,
          open: () => streamOf(reader, first, leave),
        };
      } catch (error) {
        if (file !== null) {
          open.delete(file);
          file.close();
        }
        leave();
        throw error;
      }
    },
    stop() {
      for (const file of open) {
        file.close();
      }
      open.clear();
      offers.clear();
    },
  };
}
