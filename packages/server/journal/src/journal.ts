import type { Clock, HookMap, ServiceKey } from "@apex-hub/server-kernel";
import { serviceKey } from "@apex-hub/server-kernel";
import type { Database } from "@apex-hub/server-store";

export type EventStream = "out" | "err" | "hub";

export interface EventInput {
  readonly runId: string | null;
  readonly stream: EventStream;
  readonly offFrom: number | null;
  readonly offTo: number | null;
  readonly kind: string;
  readonly subtype: string | null;
  readonly lane: "main" | "sub";
  readonly visible: boolean;
  readonly opId: string | null;
  readonly payload: string;
  readonly ts?: number;
}

export interface EventRow {
  readonly seq: number;
  readonly ts: number;
  readonly runId: string | null;
  readonly stream: EventStream;
  readonly kind: string;
  readonly subtype: string | null;
  readonly lane: "main" | "sub";
  readonly visible: boolean;
  readonly opId: string | null;
  readonly payload: string;
}

export interface SeqRange {
  readonly fromSeq: number;
  readonly toSeq: number;
  readonly duplicate: boolean;
}

export interface EventWindow {
  readonly items: readonly EventRow[];
  readonly olderSeq: number | null;
}

export interface WindowOptions {
  readonly before?: number;
  readonly limit: number;
}

export interface EventIndex {
  head(sessionId: string): number;
  seqOf(sessionId: string, opId: string): number | null;
}

export interface Journal {
  append(sessionId: string, events: readonly EventInput[], within?: (range: SeqRange) => void): SeqRange;
  window(sessionId: string, options: WindowOptions): EventWindow | Promise<EventWindow>;
  after(
    sessionId: string,
    afterSeq: number,
    limit: number,
  ): readonly EventRow[] | Promise<readonly EventRow[]>;
  texts(
    sessionId: string,
    afterSeq: number,
    limit: number,
  ): readonly EventRow[] | Promise<readonly EventRow[]>;
  prompt(sessionId: string, before: number): EventRow | null | Promise<EventRow | null>;
  marks(sessionId: string, afterSeq: number): readonly EventRow[] | Promise<readonly EventRow[]>;
  keep(rows: (table: (name: string) => string) => string): Promise<void>;
  head(sessionId: string): number;
  seqOf(sessionId: string, opId: string): number | null;
  deleteSession(sessionId: string): void;
  pressure(): Promise<void> | null;
}

export interface LocalJournal extends Journal {
  window(sessionId: string, options: WindowOptions): EventWindow;
  after(sessionId: string, afterSeq: number, limit: number): readonly EventRow[];
  texts(sessionId: string, afterSeq: number, limit: number): readonly EventRow[];
  prompt(sessionId: string, before: number, from?: number): EventRow | null;
  marks(sessionId: string, afterSeq: number): readonly EventRow[];
}

export const JOURNAL: ServiceKey<Journal> = serviceKey<Journal>("journal", "api");

export interface RawRow {
  readonly seq: number;
  readonly ts: number;
  readonly run_id: string | null;
  readonly stream: EventStream;
  readonly kind: string;
  readonly subtype: string | null;
  readonly lane: "main" | "sub";
  readonly visible: number;
  readonly op_id: string | null;
  readonly payload: string;
}

export const COLUMNS = "seq, ts, run_id, stream, kind, subtype, lane, visible, op_id, payload";

export const SPOKEN = "visible = 1 AND lane = 'main' AND kind IN ('user_input', 'assistant')";

export const PROMPT = "visible = 1 AND lane = 'main' AND kind = 'user_input'";

export const MARKS =
  "(kind IN ('command_lifecycle', 'result') OR (kind = 'notice' AND subtype IN ('delivery_dropped', 'delivery_failed', 'run_ended', 'forked')))";

export const MAX_MARKS = 1000;

export const toRow = (raw: RawRow): EventRow => ({
  seq: raw.seq,
  ts: raw.ts,
  runId: raw.run_id,
  stream: raw.stream,
  kind: raw.kind,
  subtype: raw.subtype,
  lane: raw.lane,
  visible: raw.visible === 1,
  opId: raw.op_id,
  payload: raw.payload,
});

export const MAX_WINDOW = 500;
export const MAX_WINDOW_ROWS = 2000;
export const MAX_WINDOW_BYTES = 8 * 1024 * 1024;

export interface Sized {
  readonly seq: number;
  readonly bytes: number;
}

export function fitting(sizes: readonly Sized[]): readonly Sized[] {
  let total = 0;
  const cut = sizes.findIndex((row, index) => {
    total += row.bytes;
    return index > 0 && total > MAX_WINDOW_BYTES;
  });
  return cut === -1 ? sizes : sizes.slice(0, cut);
}

export function createJournal(
  db: Database,
  clock: Clock,
  emit: (payload: HookMap["journalCommitted"]) => void,
  index: EventIndex | null = null,
): LocalJournal {
  const heads = new Map<string, number>();
  const headQuery = db.query<{ head: number | null }, [string]>(
    "SELECT max(seq) AS head FROM events WHERE session_id = ?",
  );
  const byOp = db.query<{ seq: number }, [string, string]>(
    "SELECT seq FROM events WHERE session_id = ? AND op_id = ?",
  );
  const insert = db.query<
    unknown,
    [
      string,
      number,
      number,
      string | null,
      string,
      number | null,
      number | null,
      string,
      string | null,
      string,
      number,
      string | null,
      string,
    ]
  >(
    "INSERT INTO events (session_id, seq, ts, run_id, stream, off_from, off_to, kind, subtype, lane, visible, op_id, payload) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
  );
  const startOf = db.query<{ seq: number }, [string, number, number]>(
    "SELECT seq FROM events WHERE session_id = ? AND visible = 1 AND seq < ? ORDER BY seq DESC LIMIT 1 OFFSET ?",
  );
  const between = db.query<RawRow, [string, number, number]>(
    `SELECT ${COLUMNS} FROM events WHERE session_id = ? AND seq >= ? AND seq < ? ORDER BY seq`,
  );
  const older = db.query<{ seq: number }, [string, number]>(
    "SELECT seq FROM events WHERE session_id = ? AND seq < ? ORDER BY seq DESC LIMIT 1",
  );
  const afterQuery = db.query<RawRow, [string, number, number]>(
    `SELECT ${COLUMNS} FROM events WHERE session_id = ? AND seq > ? ORDER BY seq LIMIT ?`,
  );
  const sizesBefore = db.query<Sized, [string, number, number]>(
    "SELECT seq, octet_length(payload) AS bytes FROM events WHERE session_id = ? AND seq >= ? AND seq < ? ORDER BY seq DESC",
  );
  const sizesAfter = db.query<Sized, [string, number, number]>(
    "SELECT seq, octet_length(payload) AS bytes FROM events WHERE session_id = ? AND seq > ? ORDER BY seq LIMIT ?",
  );
  const textSizes = db.query<Sized, [string, number, number]>(
    `SELECT seq, octet_length(payload) AS bytes FROM events WHERE session_id = ? AND seq > ? AND ${SPOKEN} ORDER BY seq LIMIT ?`,
  );
  const textsAfter = db.query<RawRow, [string, number, number]>(
    `SELECT ${COLUMNS} FROM events WHERE session_id = ? AND seq > ? AND ${SPOKEN} ORDER BY seq LIMIT ?`,
  );
  const promptBefore = db.query<RawRow, [string, number, number]>(
    `SELECT ${COLUMNS} FROM events WHERE session_id = ? AND seq >= ? AND seq < ? AND ${PROMPT} ORDER BY seq DESC LIMIT 1`,
  );
  const marksAfter = db.query<RawRow, [string, number, number]>(
    `SELECT ${COLUMNS} FROM events WHERE session_id = ? AND seq > ? AND ${MARKS} ORDER BY seq LIMIT ?`,
  );
  const remove = db.query<unknown, [string]>("DELETE FROM events WHERE session_id = ?");

  const seqOf = (sessionId: string, opId: string): number | null =>
    index === null ? (byOp.get(sessionId, opId)?.seq ?? null) : index.seqOf(sessionId, opId);

  const head = (sessionId: string): number => {
    const cached = heads.get(sessionId);
    if (cached !== undefined) {
      return cached;
    }
    const value = index === null ? (headQuery.get(sessionId)?.head ?? 0) : index.head(sessionId);
    heads.set(sessionId, value);
    return value;
  };

  return {
    head,
    seqOf,
    async keep() {},
    pressure: () => null,
    append(sessionId, events, within) {
      if (events.length === 0) {
        const current = head(sessionId);
        return { fromSeq: current + 1, toSeq: current, duplicate: false };
      }
      const first = events[0];
      if (events.length === 1 && first !== undefined && first.opId !== null) {
        const existing = seqOf(sessionId, first.opId);
        if (existing !== null) {
          return { fromSeq: existing, toSeq: existing, duplicate: true };
        }
      }
      const start = head(sessionId) + 1;
      const now = clock.now();
      const range: SeqRange = { fromSeq: start, toSeq: start + events.length - 1, duplicate: false };
      try {
        db.transaction(() => {
          events.forEach((event, index) => {
            insert.run(
              sessionId,
              start + index,
              event.ts ?? now,
              event.runId,
              event.stream,
              event.offFrom,
              event.offTo,
              event.kind,
              event.subtype,
              event.lane,
              event.visible ? 1 : 0,
              event.opId,
              event.payload,
            );
          });
          within?.(range);
        })();
      } catch (error) {
        heads.delete(sessionId);
        throw error;
      }
      heads.set(sessionId, range.toSeq);
      emit({ sessionId, fromSeq: range.fromSeq, toSeq: range.toSeq });
      return range;
    },
    window(sessionId, options) {
      const limit = Math.max(1, Math.min(MAX_WINDOW, Math.floor(options.limit)));
      const end = head(sessionId) + 1;
      const before = Math.min(options.before ?? end, end);
      const wanted = Math.max(
        1,
        before - MAX_WINDOW_ROWS,
        startOf.get(sessionId, before, limit - 1)?.seq ?? 1,
      );
      const start = fitting(sizesBefore.all(sessionId, wanted, before)).at(-1)?.seq ?? wanted;
      const items = between.all(sessionId, start, before).map(toRow);
      const previous = older.get(sessionId, start);
      return { items, olderSeq: previous === null ? null : start };
    },
    after(sessionId, afterSeq, limit) {
      const rows = Math.max(1, Math.min(MAX_WINDOW, limit));
      const count = fitting(sizesAfter.all(sessionId, afterSeq, rows)).length;
      return count === 0 ? [] : afterQuery.all(sessionId, afterSeq, count).map(toRow);
    },
    texts(sessionId, afterSeq, limit) {
      const rows = Math.max(1, Math.min(MAX_WINDOW, limit));
      const count = fitting(textSizes.all(sessionId, afterSeq, rows)).length;
      return count === 0 ? [] : textsAfter.all(sessionId, afterSeq, count).map(toRow);
    },
    prompt(sessionId, before, from = 1) {
      const found = promptBefore.get(sessionId, from, before);
      return found === null ? null : toRow(found);
    },
    marks: (sessionId, afterSeq) => marksAfter.all(sessionId, afterSeq, MAX_MARKS).map(toRow),
    deleteSession(sessionId) {
      remove.run(sessionId);
      heads.delete(sessionId);
    },
  };
}
