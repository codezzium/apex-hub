import type { Transport } from "@apex-hub/machine-ssh";
import { HubError, LOOK_BYTES, type MachineFile, type MachineFileView, refuse } from "@apex-hub/protocol";
import { TypeProbe } from "@apex-hub/server-attachments";
import type { MachineUser } from "@apex-hub/server-fleet";
import type { FileAsk, PartOf, ServedFile } from "@apex-hub/server-kernel";
import { HEAD_BYTES, type Media, mediaOf } from "./media";
import { beginning, type FileReader, openFile } from "./reader";

const MB = 1024 * 1024;
const IMAGE_BYTES = 10 * MB;
const PDF_BYTES = 100 * MB;
const OFFER_MS = 60 * 60 * 1000;
const OFFERS_EACH = 200;
const AT_ONCE = 4;
const UNREAD_MS = 5 * 60 * 1000;
const ROOM_MS = 15_000;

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
  look(userId: string, sessionId: string, path: string, beside?: string): Promise<MachineFileView>;
  offer(userId: string, sessionId: string, path: string, beside?: string): Promise<MachineFile>;
  check(place: FilesPlace, path: string): Promise<void>;
  serve(userId: string, id: string, ask?: FileAsk): Promise<ServedFile>;
  stop(): void;
}

interface Offer {
  readonly userId: string;
  readonly sessionId: string;
  readonly path: string;
  readonly mediaType: string | null;
  readonly until: number;
}

const nameOf = (path: string): string => path.slice(path.lastIndexOf("/") + 1);

function plainTypeOf(head: Uint8Array): string {
  const probe = new TypeProbe();
  probe.push(head);
  return probe.finish().mediaType;
}

const tooBig = ({ kind }: Media, size: number): boolean =>
  (kind === "image" && size > IMAGE_BYTES) || (kind === "pdf" && size > PDF_BYTES);

async function readAll(file: FileReader): Promise<Uint8Array> {
  const parts: Uint8Array[] = [];
  for (let part = await file.read(); part !== null; part = await file.read()) {
    parts.push(part);
  }
  return Buffer.concat(parts);
}

const notFound = (error: unknown): boolean =>
  error instanceof HubError && ["file_not_there", "file_several"].includes(error.detail?.problem ?? "");

function viewOf(
  size: number,
  bytes: Uint8Array,
  media: Media | null,
): Pick<MachineFileView, "kind" | "text" | "cut"> {
  const none = { text: "", cut: false };
  if (size === 0) {
    return { kind: "empty", ...none };
  }
  if (media !== null) {
    return { kind: tooBig(media, size) ? "binary" : media.kind, ...none };
  }
  if (bytes.subarray(0, HEAD_BYTES).includes(0)) {
    return { kind: "binary", ...none };
  }
  const cut = bytes.byteLength < size;
  return { kind: "text", text: new TextDecoder().decode(bytes, { stream: cut }), cut };
}

export function createFiles(deps: FilesDeps): Files {
  const offers = new Map<string, Offer>();
  const open = new Set<FileReader>();
  const busy = new Map<string, number>();
  const waiting = new Map<string, Set<() => void>>();

  const openAt = (place: FilesPlace, path: string, part?: PartOf): Promise<FileReader> =>
    openFile(deps.transport(place.grantId), { cwd: place.cwd, path, who: place.who }, part);

  const offered = (
    userId: string,
    sessionId: string,
    { path, size }: FileReader,
    mediaType: string | null,
  ): MachineFile => {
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
    offers.set(id, { userId, sessionId, path, mediaType, until: now + OFFER_MS });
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
        for (const wake of waiting.get(grantId) ?? []) {
          wake();
        }
      }
    };
  };

  const roomIn = async (place: FilesPlace, signal?: AbortSignal): Promise<() => void> => {
    const until = performance.now() + ROOM_MS;
    while (
      (busy.get(place.grantId) ?? 0) >= AT_ONCE &&
      performance.now() < until &&
      signal?.aborted !== true
    ) {
      const others = waiting.get(place.grantId) ?? new Set();
      waiting.set(place.grantId, others);
      const { promise, resolve } = Promise.withResolvers<void>();
      const timer = setTimeout(resolve, until - performance.now());
      others.add(resolve);
      signal?.addEventListener("abort", () => resolve(), { once: true });
      await promise;
      clearTimeout(timer);
      others.delete(resolve);
      if (others.size === 0) {
        waiting.delete(place.grantId);
      }
    }
    signal?.throwIfAborted();
    return takeRoom(place);
  };

  const openOne = async (
    place: FilesPlace,
    [path, beside]: readonly [string, string?],
    part: PartOf,
  ): Promise<FileReader> => {
    try {
      return await openAt(place, path, part);
    } catch (error) {
      if (beside === undefined || !notFound(error)) {
        throw error;
      }
      return openAt(place, beside, part).catch((second: unknown) => {
        throw notFound(second) ? error : second;
      });
    }
  };

  const reading = async <T>(
    place: FilesPlace,
    paths: readonly [string, string?],
    most: number,
    work: (file: FileReader) => Promise<T>,
  ): Promise<T> => {
    const leave = takeRoom(place);
    try {
      const file = await openOne(place, paths, beginning(most));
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
    signal?: AbortSignal,
  ): ReadableStream<Uint8Array> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const done = (): void => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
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
    signal?.addEventListener("abort", done, { once: true });
    if (signal?.aborted === true) {
      done();
    }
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
    async look(userId, sessionId, path, beside) {
      return reading(deps.placeOf(userId, sessionId), [path, beside], LOOK_BYTES, async (file) => {
        const bytes = await readAll(file);
        const media = mediaOf(bytes.subarray(0, HEAD_BYTES), nameOf(file.path));
        return {
          ...offered(userId, sessionId, file, media?.mediaType ?? null),
          ...viewOf(file.size, bytes, media),
        };
      });
    },
    async offer(userId, sessionId, path, beside) {
      return reading(deps.placeOf(userId, sessionId), [path, beside], 0, async (file) =>
        offered(userId, sessionId, file, null),
      );
    },
    async check(place, path) {
      const leave = await roomIn(place);
      try {
        (await openAt(place, path, beginning(0))).close();
      } finally {
        leave();
      }
    },
    async serve(userId, id, { part, signal } = {}) {
      const offer = offers.get(id);
      if (offer === undefined || offer.userId !== userId || offer.until <= deps.now()) {
        throw refuse("file_link_old");
      }
      offers.set(id, { ...offer, until: deps.now() + OFFER_MS });
      const place = deps.placeOf(userId, offer.sessionId);
      const leave = await roomIn(place, signal);
      let file: FileReader | null = null;
      try {
        const reader = await openAt(place, offer.path, part);
        file = reader;
        open.add(reader);
        const first = await reader.read();
        signal?.throwIfAborted();
        const head = reader.start === 0 ? (first ?? new Uint8Array()).subarray(0, HEAD_BYTES) : null;
        const name = nameOf(reader.path);
        return {
          name,
          mediaType:
            offer.mediaType ??
            (head === null
              ? "application/octet-stream"
              : (mediaOf(head, name)?.mediaType ?? plainTypeOf(head))),
          size: reader.size,
          ...(part === undefined ? {} : { part: { start: reader.start, end: reader.end } }),
          kept: false,
          open: () => streamOf(reader, first, leave, signal),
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
