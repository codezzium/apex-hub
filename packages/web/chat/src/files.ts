import { FILE_LIMITS, filePath, HubError, type SentFile, type UploadedFile } from "@apex-hub/protocol";
import type { I18n, ProblemReason } from "@apex-hub/web-kit";
import { useSyncExternalStore } from "react";

export type FileChipState = "uploading" | "ready" | "failed" | "tooLarge";
export type FileFault = "failed" | "gone" | "lost";

export interface FileChip {
  readonly id: string;
  readonly name: string;
  readonly size: number;
  readonly picture: string | null;
  readonly state: FileChipState;
  readonly fault: FileFault | null;
  readonly done: number;
  readonly uploaded: UploadedFile | null;
  readonly why?: ProblemReason | undefined;
}

export type FileProblem = "tooMany" | "folder" | "full" | "hubFull" | "cut";
export type UploadFailure = "failed" | "tooLarge" | "full" | "hubFull";

export interface FilePort {
  list(sessionId: string): readonly FileChip[];
  problem(sessionId: string): FileProblem | null;
  watch(listener: () => void): () => void;
  add(sessionId: string, files: readonly File[], folders?: boolean): void;
  remove(sessionId: string, id: string): void;
  retry(sessionId: string, id: string): void;
  take(sessionId: string): readonly UploadedFile[];
  accepted(files: readonly UploadedFile[]): void;
  giveBack(sessionId: string, files: readonly UploadedFile[], refusal?: unknown): void;
  forget(sessionId: string): void;
  leave(): void;
}

export interface UploadInput {
  readonly sessionId: string;
  readonly id: string;
  readonly name: string;
  readonly file: File;
}

export interface UploadEvents {
  progress(done: number): void;
  finished(file: UploadedFile): void;
  failed(reason: UploadFailure, why?: ProblemReason): void;
}

export interface FileTransport {
  upload(input: UploadInput, events: UploadEvents): () => void;
  discard(id: string): void;
  warm(id: string): void;
}

export interface KeptFile extends UploadedFile {
  readonly sessionId: string;
  readonly addedAt: number;
  readonly uploadedAt: number;
}

export interface FileKeep {
  load(): { readonly files: readonly KeptFile[]; readonly cut: readonly string[] };
  save(file: KeptFile): void;
  remove(sessionId: string, id: string): void;
  watch(listener: (sessionId: string, id: string, file: KeptFile | null) => void): void;
  leave(sessionIds: readonly string[]): void;
}

export function whyFailed(chips: readonly FileChip[]): ProblemReason | null {
  return chips.find((chip) => chip.state === "failed" && chip.why !== undefined)?.why ?? null;
}

export type FilesReady = "none" | "waiting" | "stuck" | "ready";

const NO_CHIPS: readonly FileChip[] = [];
const NO_FILES: readonly UploadedFile[] = [];
const nameOf = (file: File): string => (file.name === "" ? "file" : file.name);
const PICTURE = /^image\/(png|jpeg|gif|webp)$/;
const pictureOf = (file: File): string | null => (PICTURE.test(file.type) ? URL.createObjectURL(file) : null);

export function isStuck(chip: FileChip): boolean {
  return chip.state === "failed" || chip.state === "tooLarge";
}

export function goneFiles(files: readonly UploadedFile[], refusal: unknown): readonly UploadedFile[] {
  const detail = refusal instanceof HubError ? refusal.detail : undefined;
  return detail?.problem === "gone" ? files.filter((file) => detail.ids?.includes(file.id)) : NO_FILES;
}

interface Job {
  readonly file: File;
  readonly id: string;
  readonly addedAt: number;
  cancel: () => void;
}

interface Original {
  readonly file: File | null;
  readonly addedAt: number;
  readonly uploadedAt: number;
}

const nothing = (): void => undefined;

export function createFiles(
  transport: FileTransport,
  newId: () => string,
  keep?: FileKeep,
  now: () => number = Date.now,
): FilePort {
  const chips = new Map<string, readonly FileChip[]>();
  const problems = new Map<string, FileProblem>();
  const jobs = new Map<string, Job>();
  const originals = new Map<string, Original>();
  const listeners = new Set<() => void>();
  let latest = 0;
  const tick = (): number => {
    latest = Math.max(now(), latest + 1);
    return latest;
  };
  const list = (sessionId: string): readonly FileChip[] => chips.get(sessionId) ?? NO_CHIPS;
  const set = (sessionId: string, next: readonly FileChip[]): void => {
    if (next.length === 0) {
      chips.delete(sessionId);
    } else {
      chips.set(sessionId, next);
    }
    for (const listener of [...listeners]) {
      listener();
    }
  };
  const patch = (sessionId: string, id: string, change: Partial<FileChip>): void =>
    set(
      sessionId,
      list(sessionId).map((chip) => (chip.id === id ? { ...chip, ...change } : chip)),
    );
  const without = (sessionId: string, id: string): void =>
    set(
      sessionId,
      list(sessionId).filter((chip) => chip.id !== id),
    );
  const hold = (sessionId: string, uploaded: UploadedFile, original: Original): void => {
    const { addedAt, uploadedAt } = original;
    originals.set(uploaded.id, original);
    keep?.save({ ...uploaded, sessionId, addedAt, uploadedAt });
  };
  const drop = (sessionId: string, { uploaded }: FileChip): void => {
    if (uploaded !== null) {
      originals.delete(uploaded.id);
      keep?.remove(sessionId, uploaded.id);
    }
  };
  const start = (
    sessionId: string,
    chipId: string,
    { file, id, addedAt }: Pick<Job, "file" | "id" | "addedAt">,
  ): void => {
    const job: Job = { file, id, addedAt, cancel: nothing };
    const running = (): boolean => jobs.get(chipId) === job;
    jobs.set(chipId, job);
    job.cancel = transport.upload(
      { sessionId, id, name: nameOf(file), file },
      {
        progress: (done) => {
          if (running()) {
            patch(sessionId, chipId, { done });
          }
        },
        finished: (uploaded) => {
          if (running()) {
            jobs.delete(chipId);
            hold(sessionId, uploaded, { file, addedAt, uploadedAt: now() });
            patch(sessionId, chipId, { state: "ready", done: 1, uploaded });
          }
        },
        failed: (reason, why) => {
          if (running()) {
            if (reason === "full" || reason === "hubFull") {
              problems.set(sessionId, reason);
            }
            patch(
              sessionId,
              chipId,
              reason === "tooLarge" ? { state: "tooLarge" } : { state: "failed", fault: "failed", why },
            );
          }
        },
      },
    );
  };
  const release = (chip: FileChip): void => {
    const job = jobs.get(chip.id);
    jobs.delete(chip.id);
    job?.cancel();
    if (chip.picture?.startsWith("blob:") === true) {
      URL.revokeObjectURL(chip.picture);
    }
  };
  const clear = (sessionId: string): void => {
    problems.delete(sessionId);
    list(sessionId).forEach(release);
    set(sessionId, NO_CHIPS);
  };
  const roomMade = (sessionId: string): boolean => {
    const problem = problems.get(sessionId);
    return (problem === "full" || problem === "hubFull") && problems.delete(sessionId);
  };
  const readyChip = (file: UploadedFile): FileChip => ({
    id: file.id,
    name: file.name,
    size: file.size,
    picture: file.image ? filePath(file.id) : null,
    state: "ready",
    fault: null,
    done: 1,
    uploaded: file,
  });
  const goneChip = (file: UploadedFile): FileChip => {
    const { file: source = null, addedAt = tick() } = originals.get(file.id) ?? {};
    originals.delete(file.id);
    if (source !== null) {
      jobs.set(file.id, { file: source, id: newId(), addedAt, cancel: nothing });
    }
    return {
      ...readyChip(file),
      picture: source === null ? null : pictureOf(source),
      state: "failed",
      fault: source === null ? "lost" : "gone",
      done: 0,
      uploaded: null,
    };
  };
  const keptChip = ({ sessionId: _, addedAt, uploadedAt, ...file }: KeptFile): FileChip => {
    originals.set(file.id, { file: null, addedAt, uploadedAt });
    return readyChip(file);
  };
  keep?.watch((sessionId, id, file) => {
    const here = list(sessionId).find((chip) => chip.uploaded?.id === id);
    if (file === null && here !== undefined) {
      release(here);
      originals.delete(id);
      without(sessionId, here.id);
    } else if (file !== null && here === undefined) {
      set(sessionId, [...list(sessionId), keptChip(file)]);
    }
  });
  const before = keep?.load();
  for (const file of before?.files ?? []) {
    if (file.image) {
      transport.warm(file.id);
    }
    chips.set(file.sessionId, [...list(file.sessionId), keptChip(file)]);
  }
  for (const sessionId of before?.cut ?? []) {
    problems.set(sessionId, "cut");
  }
  return {
    list,
    problem: (sessionId) =>
      problems.get(sessionId) ?? (list(sessionId).length > FILE_LIMITS.perMessage ? "tooMany" : null),
    watch(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    add(sessionId, files, folders = false) {
      const current = list(sessionId);
      const room = Math.max(0, FILE_LIMITS.perMessage - current.length);
      const added = files.slice(0, room).map((file) => ({ file, id: newId() }));
      if (files.length > room) {
        problems.set(sessionId, "tooMany");
      } else if (folders) {
        problems.set(sessionId, "folder");
      } else {
        problems.delete(sessionId);
      }
      set(sessionId, [
        ...current,
        ...added.map(
          ({ file, id }): FileChip => ({
            id,
            name: nameOf(file),
            size: file.size,
            picture: pictureOf(file),
            state: file.size > FILE_LIMITS.fileBytes ? "tooLarge" : "uploading",
            fault: null,
            done: 0,
            uploaded: null,
          }),
        ),
      ]);
      for (const { file, id } of added) {
        if (file.size <= FILE_LIMITS.fileBytes) {
          start(sessionId, id, { file, id, addedAt: tick() });
        }
      }
    },
    remove(sessionId, id) {
      const chip = list(sessionId).find((entry) => entry.id === id);
      if (chip === undefined) {
        return;
      }
      const known = chip.uploaded?.id ?? jobs.get(id)?.id ?? id;
      release(chip);
      drop(sessionId, chip);
      if (chip.state !== "tooLarge" && (chip.fault === null || chip.fault === "failed")) {
        transport.discard(known);
      }
      if (!roomMade(sessionId) && !isStuck(chip)) {
        problems.delete(sessionId);
      }
      without(sessionId, id);
    },
    retry(sessionId, id) {
      const job = jobs.get(id);
      if (job !== undefined && list(sessionId).some((chip) => chip.id === id && chip.state === "failed")) {
        roomMade(sessionId);
        patch(sessionId, id, { state: "uploading", fault: null, done: 0 });
        start(sessionId, id, job);
      }
    },
    take(sessionId) {
      const current = list(sessionId);
      if (current.length === 0 && !problems.has(sessionId)) {
        return NO_FILES;
      }
      const files = current.flatMap((chip) => (chip.uploaded === null ? [] : [chip.uploaded]));
      for (const file of files) {
        keep?.remove(sessionId, file.id);
      }
      clear(sessionId);
      return files;
    },
    accepted(files) {
      for (const file of files) {
        originals.delete(file.id);
      }
    },
    giveBack(sessionId, files, refusal) {
      const current = list(sessionId);
      const known = new Set(current.flatMap((chip) => [chip.id, chip.uploaded?.id]));
      const back = files.filter((file) => !known.has(file.id));
      const gone = new Set(goneFiles(back, refusal));
      if (back.length + current.length > FILE_LIMITS.perMessage) {
        problems.set(sessionId, "tooMany");
      }
      if (back.length === 0) {
        return;
      }
      for (const file of back) {
        if (!gone.has(file)) {
          hold(sessionId, file, originals.get(file.id) ?? { file: null, addedAt: tick(), uploadedAt: now() });
        }
      }
      set(sessionId, [
        ...back.map((file) => (gone.has(file) ? goneChip(file) : readyChip(file))),
        ...current,
      ]);
    },
    forget(sessionId) {
      for (const chip of list(sessionId)) {
        drop(sessionId, chip);
      }
      clear(sessionId);
    },
    leave() {
      const unfinished = [...chips].flatMap(([sessionId, own]) =>
        own.some((chip) => chip.state === "uploading" || chip.state === "failed") ? [sessionId] : [],
      );
      const cut = [...problems].flatMap(([sessionId, problem]) => (problem === "cut" ? [sessionId] : []));
      keep?.leave([...new Set([...unfinished, ...cut])]);
    },
  };
}

export function readyOf(chips: readonly FileChip[]): FilesReady {
  if (chips.length === 0) {
    return "none";
  }
  if (chips.length > FILE_LIMITS.perMessage || chips.some(isStuck)) {
    return "stuck";
  }
  return chips.every((chip) => chip.state === "ready") ? "ready" : "waiting";
}

export type FileTrouble = FileFault | "tooLarge";

const TROUBLES: readonly FileTrouble[] = ["lost", "gone", "failed", "tooLarge"];
const troubleIn = (chip: FileChip): FileTrouble | null =>
  chip.state === "tooLarge" ? "tooLarge" : chip.fault;

export function troubleOf(chips: readonly FileChip[]): FileTrouble | null {
  return TROUBLES.find((trouble) => chips.some((chip) => troubleIn(chip) === trouble)) ?? null;
}

export function countIn(chips: readonly FileChip[], trouble: FileTrouble | null): number {
  return trouble === null ? 0 : chips.filter((chip) => troubleIn(chip) === trouble).length;
}

const unwatched = (): (() => void) => nothing;

export function useFiles<T>(files: FilePort | undefined, read: (port: FilePort) => T, otherwise: T): T {
  return useSyncExternalStore(files?.watch ?? unwatched, () =>
    files === undefined ? otherwise : read(files),
  );
}

export function droppedFiles(data: DataTransfer): {
  readonly files: readonly File[];
  readonly folders: boolean;
} {
  const items = [...data.items].filter((item) => item.kind === "file");
  const plain = items.filter((item) => item.webkitGetAsEntry()?.isDirectory !== true);
  return {
    files: plain.flatMap((item) => item.getAsFile() ?? []),
    folders: plain.length < items.length,
  };
}

export function sentAs(files: readonly UploadedFile[]): readonly SentFile[] {
  return files.map((file) => ({ ...file, place: file.image ? "inline" : "folder" }));
}

const KB = 1024;
const MB = KB * KB;

export function fileSize(i18n: I18n, size: number): string {
  if (size < KB) {
    return `${size} B`;
  }
  const [value, unit] = size < MB ? [Math.round(size / KB), "KB"] : [size / MB, "MB"];
  return `${new Intl.NumberFormat(i18n.locale, { maximumFractionDigits: 1 }).format(value)} ${unit}`;
}
