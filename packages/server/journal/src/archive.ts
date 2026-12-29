import type { Clock, HookMap } from "@apex-hub/server-kernel";
import type { Database, RemoteStore } from "@apex-hub/server-store";
import {
  COLUMNS,
  createJournal,
  type EventInput,
  type EventRow,
  type EventWindow,
  fitting,
  type Journal,
  MARKS,
  MAX_MARKS,
  MAX_WINDOW,
  MAX_WINDOW_ROWS,
  PROMPT,
  type RawRow,
  type Sized,
  SPOKEN,
  toRow,
  type WindowOptions,
} from "./journal";

export interface ArchiveLimits {
  readonly rows: number;
  readonly bytes: number;
  readonly totalBytes: number;
  readonly waitingBytes: number;
  readonly pressureBytes: number;
}

const MB = 1024 * 1024;
export const ARCHIVE_LIMITS: ArchiveLimits = {
  rows: 300,
  bytes: MB,
  totalBytes: 64 * MB,
  waitingBytes: 256 * MB,
  pressureBytes: 96 * MB,
};

interface Tail {
  from: number;
  stored: number;
  bytes: number;
  sizes: number[];
}

export async function createArchivedJournal(
  db: Database,
  clock: Clock,
  emit: (payload: HookMap["journalCommitted"]) => void,
  remote: RemoteStore,
  limits: ArchiveLimits = ARCHIVE_LIMITS,
): Promise<Journal> {
  const table = remote.table("events");
  const tails = new Map<string, Tail>();
  const ops = new Map<string, Map<string, number>>();
  const kept: string[] = [];
  let total = 0;
  let adding: readonly EventInput[] = [];

  const headOf = (tail: Tail): number => tail.from + tail.sizes.length - 1;

  const [heads, known] = await Promise.all([
    remote.read<{ session_id: string; head: number }>(
      `SELECT session_id, max(seq) AS head FROM ${table} GROUP BY session_id`,
    ),
    remote.read<{ session_id: string; op_id: string; seq: number }>(
      `SELECT session_id, op_id, seq FROM ${table} WHERE op_id IS NOT NULL`,
    ),
  ]);
  for (const { session_id, head } of heads) {
    tails.set(session_id, { from: head + 1, stored: head, bytes: 0, sizes: [] });
  }
  const learn = (sessionId: string, opId: string, seq: number): void => {
    const own = ops.get(sessionId) ?? new Map<string, number>();
    own.set(opId, seq);
    ops.set(sessionId, own);
  };
  for (const { session_id, op_id, seq } of known) {
    learn(session_id, op_id, seq);
  }

  const drop = (sessionId: string, tail: Tail, count: number): void => {
    const gone = tail.sizes.splice(0, count).reduce((sum, size) => sum + size, 0);
    tail.from += count;
    tail.bytes -= gone;
    total -= gone;
    const keep = kept.length === 0 ? "" : ` AND NOT (${kept.join(" OR ")})`;
    db.query<unknown, [string, number]>(`DELETE FROM events WHERE session_id = ? AND seq < ?${keep}`).run(
      sessionId,
      tail.from,
    );
  };

  const trim = (sessionId: string, tail: Tail, rows: number, bytes: number): void => {
    const free = tail.stored - tail.from + 1;
    let count = 0;
    let left = tail.bytes;
    while (count < free && (tail.sizes.length - count > rows || left > bytes)) {
      left -= tail.sizes[count] ?? 0;
      count += 1;
    }
    if (count > 0) {
      drop(sessionId, tail, count);
    }
  };

  remote.onEventsStored((lastSeqs) => {
    for (const [sessionId, seq] of lastSeqs) {
      const tail = tails.get(sessionId);
      if (tail === undefined) {
        continue;
      }
      tail.stored = Math.max(tail.stored, Math.min(seq, headOf(tail)));
      if (tail.sizes.length > limits.rows * 1.5 || tail.bytes > limits.bytes * 1.5) {
        trim(sessionId, tail, limits.rows, limits.bytes);
      }
    }
    for (const [sessionId, tail] of tails) {
      if (total <= limits.totalBytes) {
        break;
      }
      trim(sessionId, tail, 0, 0);
    }
  });

  const note = (sessionId: string, fromSeq: number): void => {
    const tail = tails.get(sessionId) ?? { from: fromSeq, stored: 0, bytes: 0, sizes: [] };
    tails.delete(sessionId);
    tails.set(sessionId, tail);
    adding.forEach((event, at) => {
      tail.sizes.push(event.payload.length);
      tail.bytes += event.payload.length;
      total += event.payload.length;
      if (event.opId !== null) {
        learn(sessionId, event.opId, fromSeq + at);
      }
    });
    if (total > limits.waitingBytes) {
      remote.fail(
        "too many messages wait for Postgres; the hub starts again and reads them from the machines",
      );
    }
  };

  const local = createJournal(
    db,
    clock,
    (payload) => {
      note(payload.sessionId, payload.fromSeq);
      emit(payload);
    },
    {
      head: (sessionId) => {
        const tail = tails.get(sessionId);
        return tail === undefined ? 0 : headOf(tail);
      },
      seqOf: (sessionId, opId) => ops.get(sessionId)?.get(opId) ?? null,
    },
  );

  const nthVisible = db.query<{ seq: number }, [string, number, number]>(
    "SELECT seq FROM events WHERE session_id = ? AND visible = 1 AND seq < ? ORDER BY seq DESC LIMIT 1 OFFSET ?",
  );

  const rowsBetween = async (sessionId: string, from: number, before: number): Promise<EventRow[]> =>
    (
      await remote.read<RawRow>(
        `SELECT ${COLUMNS} FROM ${table} WHERE session_id = $1 AND seq >= $2 AND seq < $3 ORDER BY seq`,
        [sessionId, from, before],
      )
    ).map(toRow);

  const readWindow = async (sessionId: string, before: number, limit: number): Promise<EventWindow> => {
    const [oldest] = await remote.read<{ seq: number }>(
      `SELECT seq FROM ${table} WHERE session_id = $1 AND visible = 1 AND seq < $2 ORDER BY seq DESC LIMIT 1 OFFSET $3`,
      [sessionId, before, limit - 1],
    );
    const wanted = Math.max(1, before - MAX_WINDOW_ROWS, oldest?.seq ?? 1);
    const sizes = await remote.read<Sized>(
      `SELECT seq, octet_length(payload) AS bytes FROM ${table} WHERE session_id = $1 AND seq >= $2 AND seq < $3 ORDER BY seq DESC`,
      [sessionId, wanted, before],
    );
    const start = fitting(sizes).at(-1)?.seq ?? wanted;
    return { items: await rowsBetween(sessionId, start, before), olderSeq: start > 1 ? start : null };
  };

  const readAfter = async (sessionId: string, afterSeq: number, limit: number): Promise<EventRow[]> => {
    const sizes = await remote.read<Sized>(
      `SELECT seq, octet_length(payload) AS bytes FROM ${table} WHERE session_id = $1 AND seq > $2 ORDER BY seq LIMIT $3`,
      [sessionId, afterSeq, Math.max(1, Math.min(MAX_WINDOW, limit))],
    );
    const last = fitting(sizes).at(-1)?.seq;
    return last === undefined ? [] : rowsBetween(sessionId, afterSeq + 1, last + 1);
  };

  const readTexts = async (sessionId: string, afterSeq: number, limit: number): Promise<EventRow[]> => {
    const sizes = await remote.read<Sized>(
      `SELECT seq, octet_length(payload) AS bytes FROM ${table} WHERE session_id = $1 AND seq > $2 AND ${SPOKEN} ORDER BY seq LIMIT $3`,
      [sessionId, afterSeq, Math.max(1, Math.min(MAX_WINDOW, limit))],
    );
    const last = fitting(sizes).at(-1)?.seq;
    if (last === undefined) {
      return [];
    }
    const rows = await remote.read<RawRow>(
      `SELECT ${COLUMNS} FROM ${table} WHERE session_id = $1 AND seq > $2 AND seq <= $3 AND ${SPOKEN} ORDER BY seq`,
      [sessionId, afterSeq, last],
    );
    return rows.map(toRow);
  };

  const readPrompt = async (sessionId: string, before: number): Promise<EventRow | null> => {
    const [found] = await remote.read<RawRow>(
      `SELECT ${COLUMNS} FROM ${table} WHERE session_id = $1 AND seq < $2 AND ${PROMPT} ORDER BY seq DESC LIMIT 1`,
      [sessionId, before],
    );
    return found === undefined ? null : toRow(found);
  };

  const readMarks = async (sessionId: string, afterSeq: number, before: number): Promise<EventRow[]> => {
    const rows = await remote.read<RawRow>(
      `SELECT ${COLUMNS} FROM ${table} WHERE session_id = $1 AND seq > $2 AND seq < $3 AND ${MARKS} ORDER BY seq LIMIT $4`,
      [sessionId, afterSeq, before, MAX_MARKS],
    );
    return [...rows.map(toRow), ...local.marks(sessionId, before - 1)].slice(0, MAX_MARKS);
  };

  return {
    ...local,
    pressure: () => (total > limits.pressureBytes ? remote.settled() : null),
    append(sessionId, events, within) {
      const outer = adding;
      adding = events;
      try {
        return local.append(sessionId, events, within);
      } finally {
        adding = outer;
      }
    },
    window(sessionId, options: WindowOptions) {
      const from = tails.get(sessionId)?.from ?? 1;
      if (from === 1) {
        return local.window(sessionId, options);
      }
      const limit = Math.max(1, Math.min(MAX_WINDOW, Math.floor(options.limit)));
      const end = local.head(sessionId) + 1;
      const before = Math.min(options.before ?? end, end);
      const oldest = nthVisible.get(sessionId, before, limit - 1);
      if (oldest === null || oldest.seq < from) {
        return readWindow(sessionId, before, limit);
      }
      const { items } = local.window(sessionId, options);
      return { items, olderSeq: items[0]?.seq ?? null };
    },
    after(sessionId, afterSeq, limit) {
      const from = tails.get(sessionId)?.from ?? 1;
      return afterSeq + 1 >= from
        ? local.after(sessionId, afterSeq, limit)
        : readAfter(sessionId, afterSeq, limit);
    },
    texts(sessionId, afterSeq, limit) {
      const from = tails.get(sessionId)?.from ?? 1;
      return afterSeq + 1 >= from
        ? local.texts(sessionId, afterSeq, limit)
        : readTexts(sessionId, afterSeq, limit);
    },
    prompt(sessionId, before) {
      const from = tails.get(sessionId)?.from ?? 1;
      const near = local.prompt(sessionId, before, from);
      return near !== null || from === 1 ? near : readPrompt(sessionId, Math.min(before, from));
    },
    marks(sessionId, afterSeq) {
      const from = tails.get(sessionId)?.from ?? 1;
      return afterSeq + 1 >= from ? local.marks(sessionId, afterSeq) : readMarks(sessionId, afterSeq, from);
    },
    async keep(rows) {
      kept.push(`(${rows((name) => name)})`);
      const found = await remote.read<RawRow & { session_id: string }>(
        `SELECT session_id, ${COLUMNS} FROM ${table} WHERE ${rows(remote.table)}`,
      );
      const put = db.query<unknown, (string | number | null)[]>(
        `INSERT OR IGNORE INTO events (session_id, ${COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const row of found) {
        put.run(
          row.session_id,
          row.seq,
          row.ts,
          row.run_id,
          row.stream,
          row.kind,
          row.subtype,
          row.lane,
          row.visible,
          row.op_id,
          row.payload,
        );
      }
    },
    deleteSession(sessionId) {
      local.deleteSession(sessionId);
      const tail = tails.get(sessionId);
      if (tail !== undefined) {
        total -= tail.bytes;
        tails.delete(sessionId);
      }
      ops.delete(sessionId);
      remote.run(`DELETE FROM ${table} WHERE session_id = $1`, [sessionId]);
    },
  };
}
