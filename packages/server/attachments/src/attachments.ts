import { renameSync } from "node:fs";
import { stat } from "node:fs/promises";
import { storedName } from "@apex-hub/machine-scripts";
import {
  FILE_LIMITS,
  FileIdSchema,
  type FileMode,
  type FilePlace,
  HubError,
  reasonDetail,
  refuse,
  type SentFile,
  type UploadedFile,
} from "@apex-hub/protocol";
import type { Logger, ServedFile } from "@apex-hub/server-kernel";
import type { FileDesk, Session } from "@apex-hub/server-sessions";
import type { Database } from "@apex-hub/server-store";
import { z } from "zod";
import { PDF, TEXT } from "./detect";
import type { FileDisk } from "./disk";
import { shownName } from "./names";

const KB = 1024;
const MB = 1024 * KB;
const HOUR = 60 * 60 * 1000;

export interface AttachmentLimits {
  readonly unsentBytes: number;
  readonly unsentFiles: number;
  readonly unsentAgeMs: number;
  readonly unsentKeptMs: number;
  readonly inlineFileBytes: number;
  readonly inlineTextBytes: number;
  readonly inlineBytes: number;
  readonly lineBytes: number;
}

export const ATTACHMENT_LIMITS: AttachmentLimits = {
  unsentBytes: FILE_LIMITS.unsentBytes,
  unsentFiles: 200,
  unsentAgeMs: 24 * HOUR,
  unsentKeptMs: HOUR,
  inlineFileBytes: 5 * MB,
  inlineTextBytes: 256 * KB,
  inlineBytes: 10 * MB,
  lineBytes: 15 * MB + 512 * KB,
};

export interface AttachmentRow {
  readonly id: string;
  readonly session_id: string;
  readonly user_id: string;
  readonly name: string;
  readonly media_type: string;
  readonly image: number;
  readonly size: number;
  readonly place: FilePlace | null;
  readonly path: string | null;
  readonly op_id: string | null;
  readonly created_at: number;
}

export interface AttachmentsDeps {
  readonly db: Database;
  readonly disk: FileDisk;
  readonly now: () => number;
  readonly log: Logger;
  readonly limits: AttachmentLimits;
  readonly session: (userId: string, sessionId: string) => Session;
  readonly needed: (sessionId: string) => boolean;
  readonly shown: (sessionId: string, opId: string) => boolean;
  readonly modeOf: (userId: string, sessionId: string) => FileMode;
}

export interface Attachments extends FileDesk {
  receive(
    userId: string,
    query: URLSearchParams,
    body: AsyncIterable<Uint8Array>,
  ): Promise<{ readonly file: UploadedFile }>;
  serve(userId: string, id: string): Promise<ServedFile | null>;
  remove(userId: string, id: string): Promise<void>;
  ofMessage(sessionId: string, opId: string): readonly AttachmentRow[];
  saved(id: string, path: string): void;
  owners(): readonly string[];
  dropSession(sessionId: string): Promise<void>;
  dropUnshown(sessionId: string, onMachine: (names: readonly string[]) => Promise<boolean>): Promise<boolean>;
  sweepUnsent(): Promise<number>;
  sweepDisk(): Promise<void>;
}

const Query = z.object({
  sessionId: z.string().min(1).max(64),
  id: FileIdSchema,
  name: z.string().max(4 * FILE_LIMITS.nameChars),
});

const fileOf = (row: AttachmentRow): UploadedFile => ({
  id: row.id,
  name: row.name,
  size: row.size,
  mediaType: row.media_type,
  image: row.image === 1,
});

export function placeOf(
  file: UploadedFile,
  mode: FileMode,
  room: number,
  limits: AttachmentLimits,
): FilePlace {
  const fits = file.size > 0 && file.size <= limits.inlineFileBytes && file.size <= room;
  if (!fits) {
    return "folder";
  }
  if (file.image) {
    return "inline";
  }
  const readable = file.mediaType === PDF || (file.mediaType === TEXT && file.size <= limits.inlineTextBytes);
  return mode === "message" && readable ? "inline" : "folder";
}

const alreadySent = (ids: readonly string[]): HubError =>
  new HubError(
    "conflict",
    "a file was already sent; attach it again",
    undefined,
    reasonDetail("gone", {}, { ids }),
  );

export function createAttachments(deps: AttachmentsDeps): Attachments {
  const { db, disk, limits } = deps;
  const byId = db.query<AttachmentRow, [string]>("SELECT * FROM attachments WHERE id = ?");
  const bySession = db.query<AttachmentRow, [string]>("SELECT * FROM attachments WHERE session_id = ?");
  const byMessage = db.query<AttachmentRow, [string, string]>(
    "SELECT * FROM attachments WHERE session_id = ? AND op_id = ?",
  );
  const insert = db.query<unknown, [string, string, string, string, string, number, number, number]>(
    "INSERT INTO attachments (id, session_id, user_id, name, media_type, image, size, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
  );
  const claim = db.query<unknown, [string, FilePlace, string]>(
    "UPDATE attachments SET op_id = ?, place = ? WHERE id = ? AND op_id IS NULL",
  );
  const setPath = db.query<unknown, [string, string]>("UPDATE attachments SET path = ? WHERE id = ?");
  const deleteUnsent = db.query<unknown, [string]>("DELETE FROM attachments WHERE id = ? AND op_id IS NULL");
  const deleteSession = db.query<unknown, [string]>("DELETE FROM attachments WHERE session_id = ?");
  const deleteOne = db.query<unknown, [string]>("DELETE FROM attachments WHERE id = ?");
  const unsentOf = db.query<{ files: number; bytes: number }, [string]>(
    "SELECT count(*) AS files, coalesce(sum(size), 0) AS bytes FROM attachments WHERE user_id = ? AND op_id IS NULL",
  );
  const unsentBefore = db.query<AttachmentRow, [number]>(
    "SELECT * FROM attachments WHERE op_id IS NULL AND created_at <= ?",
  );
  const unsentOldest = db.query<AttachmentRow, [string, number]>(
    "SELECT * FROM attachments WHERE user_id = ? AND op_id IS NULL AND created_at <= ? ORDER BY created_at, id",
  );
  const sessionIds = db.query<{ session_id: string }, []>("SELECT DISTINCT session_id FROM attachments");

  const arriving = new Map<string, { files: number; bytes: number }>();

  const writable = (userId: string, sessionId: string): void => {
    const session = deps.session(userId, sessionId);
    if (session.readOnly) {
      throw refuse("session_read_only");
    }
    if (session.archived) {
      throw refuse("session_archived");
    }
  };

  const isOver = (userId: string): boolean => {
    const stored = unsentOf.get(userId) ?? { files: 0, bytes: 0 };
    const coming = arriving.get(userId) ?? { files: 0, bytes: 0 };
    return (
      stored.files + coming.files > limits.unsentFiles || stored.bytes + coming.bytes > limits.unsentBytes
    );
  };

  const dropUnsent = (row: AttachmentRow): Promise<void> =>
    deleteUnsent.run(row.id).changes > 0
      ? disk.discard(disk.pathOf(row.session_id, row.id))
      : Promise.resolve();

  const checkShare = (userId: string): void => {
    if (!isOver(userId)) {
      return;
    }
    for (const row of unsentOldest.all(userId, deps.now() - limits.unsentKeptMs)) {
      void dropUnsent(row);
      if (!isOver(userId)) {
        return;
      }
    }
    throw refuse("unsent_full");
  };

  const stored = (userId: string, sessionId: string, id: string): UploadedFile | null => {
    const row = byId.get(id);
    if (row === null) {
      return null;
    }
    if (row.user_id !== userId) {
      throw new HubError("not_found", "no such file");
    }
    if (row.session_id !== sessionId) {
      throw new HubError("conflict", "this file belongs to another session");
    }
    return fileOf(row);
  };

  const mine = (userId: string, id: string): AttachmentRow => {
    const row = byId.get(id);
    if (row === null || row.user_id !== userId) {
      throw new HubError("not_found", "no such file");
    }
    return row;
  };

  return {
    async receive(userId, query, body) {
      const parsed = Query.safeParse({
        sessionId: query.get("sessionId"),
        id: query.get("id"),
        name: query.get("name"),
      });
      if (!parsed.success) {
        throw new HubError("invalid", "an upload needs a session, a file id and a name");
      }
      const { sessionId, id } = parsed.data;
      writable(userId, sessionId);
      const known = stored(userId, sessionId, id);
      if (known !== null) {
        return { file: known };
      }
      const share = arriving.get(userId) ?? { files: 0, bytes: 0 };
      arriving.set(userId, share);
      share.files += 1;
      let counted = 0;
      try {
        checkShare(userId);
        const received = await disk.receive(sessionId, id, body, (bytes) => {
          counted += bytes;
          share.bytes += bytes;
          checkShare(userId);
        });
        try {
          writable(userId, sessionId);
          const twin = stored(userId, sessionId, id);
          if (twin !== null) {
            await disk.discard(received.part);
            return { file: twin };
          }
          const target = disk.pathOf(sessionId, id);
          const name = shownName(parsed.data.name, FILE_LIMITS.nameChars);
          const { size, mediaType, image } = received;
          renameSync(received.part, target);
          try {
            insert.run(id, sessionId, userId, name, mediaType, image ? 1 : 0, size, deps.now());
          } catch (error) {
            await disk.discard(target);
            throw error;
          }
          return { file: { id, name, size, mediaType, image } };
        } catch (error) {
          await disk.discard(received.part);
          throw error;
        }
      } finally {
        share.files -= 1;
        share.bytes -= counted;
        if (share.files === 0) {
          arriving.delete(userId);
        }
      }
    },
    async serve(userId, id) {
      const row = byId.get(id);
      if (row === null || row.user_id !== userId) {
        return null;
      }
      const path = disk.pathOf(row.session_id, row.id);
      const found = await stat(path).catch(() => null);
      if (found === null || found.size !== row.size) {
        deps.log.error("a stored file is missing or damaged", { sessionId: row.session_id, file: row.id });
        return null;
      }
      return {
        name: row.name,
        mediaType: row.media_type,
        size: row.size,
        open: () => Bun.file(path).stream(),
      };
    },
    async remove(userId, id) {
      const row = mine(userId, id);
      if (deleteUnsent.run(id).changes === 0) {
        throw new HubError("conflict", "this file was already sent");
      }
      await disk.discard(disk.pathOf(row.session_id, id));
    },
    plan({ userId, sessionId, ids, textBytes }) {
      if (new Set(ids).size !== ids.length || ids.length > FILE_LIMITS.perMessage) {
        throw refuse("too_many_files", { limit: FILE_LIMITS.perMessage });
      }
      const rows = ids.flatMap((id) => {
        const row = byId.get(id);
        return row?.user_id === userId && row.session_id === sessionId ? [row] : [];
      });
      if (rows.length < ids.length) {
        const held = new Set(rows.map((row) => row.id));
        throw refuse("gone", {}, { ids: ids.filter((id) => !held.has(id)) });
      }
      const sent = rows.filter((row) => row.op_id !== null);
      if (sent.length > 0) {
        throw alreadySent(sent.map((row) => row.id));
      }
      const mode = deps.modeOf(userId, sessionId);
      let room = Math.min(limits.inlineBytes, Math.floor(((limits.lineBytes - textBytes) * 3) / 4));
      return rows.map((row): SentFile => {
        const file = fileOf(row);
        const place = placeOf(file, mode, room, limits);
        if (place === "inline") {
          room -= file.size;
        }
        return { ...file, place };
      });
    },
    claim(files, opId) {
      for (const file of files) {
        if (claim.run(opId, file.place, file.id).changes !== 1) {
          throw alreadySent([file.id]);
        }
      }
    },
    ofMessage(sessionId, opId) {
      return byMessage.all(sessionId, opId);
    },
    saved(id, path) {
      setPath.run(path, id);
    },
    owners: () => sessionIds.all().map(({ session_id }) => session_id),
    async dropUnshown(sessionId, onMachine) {
      const rows = bySession.all(sessionId);
      const unshown = rows.filter(({ op_id }) => op_id === null || !deps.shown(sessionId, op_id));
      if (unshown.length === rows.length) {
        return false;
      }
      const { sent = [], other = [] } = Object.groupBy(unshown, ({ place }) =>
        place === "folder" ? "sent" : "other",
      );
      const forget = (gone: readonly AttachmentRow[]): void => {
        for (const { id } of gone) {
          deleteOne.run(id);
        }
      };
      forget(other);
      await Promise.all(unshown.map(({ id }) => disk.discard(disk.pathOf(sessionId, id))));
      if (sent.length > 0 && (await onMachine(sent.map(({ id, name }) => storedName(id, name))))) {
        forget(sent);
      }
      return true;
    },
    async dropSession(sessionId) {
      deleteSession.run(sessionId);
      await disk.dropSession(sessionId);
    },
    async sweepUnsent() {
      const old = unsentBefore.all(deps.now() - limits.unsentAgeMs);
      for (const row of old) {
        await dropUnsent(row);
      }
      return old.length;
    },
    async sweepDisk() {
      for (const { session_id } of sessionIds.all()) {
        if (!deps.needed(session_id)) {
          deleteSession.run(session_id);
        }
      }
      const known = new Map<string, ReadonlySet<string>>();
      const removed = await disk.sweep((sessionId, name) => {
        const names = known.get(sessionId) ?? new Set(bySession.all(sessionId).map((row) => row.id));
        known.set(sessionId, names);
        return names.has(name);
      });
      if (removed > 0) {
        deps.log.info("removed leftovers of uploads", { files: removed });
      }
    },
  };
}
