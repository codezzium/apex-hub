import type { Journal } from "@apex-hub/server-journal";
import type { Database } from "@apex-hub/server-store";
import { saidIn } from "./said";
import type { Entry, Shelf } from "./shelf";
import { wordsOf } from "./words";

export interface IndexerDeps {
  readonly db: Database;
  readonly journal: Pick<Journal, "head" | "texts">;
  readonly shelf: Shelf;
  readonly ownerOf: (sessionId: string) => string | null;
  readonly warn: (message: string, detail: Readonly<Record<string, unknown>>) => void;
  readonly lagMs?: number;
  readonly retryMs?: number;
}

export interface Indexer {
  touch(sessionId: string): void;
  catchUp(sessionIds: readonly string[]): void;
  forget(sessionId: string): void;
  behind(): boolean;
  stop(): Promise<void>;
}

const LAG_MS = 500;
const PAGE = 200;
const UNMARKED = 500;
const WORDS_AT_ONCE = 5000;
const RETRY_MS = 5000;
const REST_MOST_MS = 60_000;
const STOP_WAIT_MS = 3000;

export function createIndexer(deps: IndexerDeps): Indexer {
  const { db, journal, shelf } = deps;
  const lagMs = deps.lagMs ?? LAG_MS;
  const retryMs = deps.retryMs ?? RETRY_MS;
  const marks = db.query<{ session_id: string }, []>("SELECT session_id FROM search_marks");
  const markOf = db.query<{ upto: number }, [string]>("SELECT upto FROM search_marks WHERE session_id = ?");
  const mark = db.query<unknown, [string, number]>(
    "INSERT INTO search_marks (session_id, upto) VALUES (?, ?) ON CONFLICT (session_id) DO UPDATE SET upto = excluded.upto",
  );
  const unmark = db.query<unknown, [string]>("DELETE FROM search_marks WHERE session_id = ?");
  const read = new Map<string, number>();
  const rests = new Map<string, { readonly tries: number; readonly until: number }>();
  const old = new Set<string>();
  const fresh = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let working: Promise<void> | null = null;
  let reading: ReadonlySet<string> | null = null;
  let due = 0;
  let stopped = false;

  const forget = (sessionId: string): void => {
    old.delete(sessionId);
    fresh.delete(sessionId);
    read.delete(sessionId);
    rests.delete(sessionId);
    db.transaction(() => {
      shelf.drop(sessionId);
      unmark.run(sessionId);
    })();
  };

  const indexPage = async (sessionId: string): Promise<boolean> => {
    const owner = deps.ownerOf(sessionId);
    const marked = markOf.get(sessionId)?.upto ?? 0;
    const from = Math.max(marked, read.get(sessionId) ?? 0);
    const head = journal.head(sessionId);
    if (owner === null || from >= head) {
      return false;
    }
    const rows = await journal.texts(sessionId, from, PAGE);
    if (stopped || deps.ownerOf(sessionId) === null) {
      return false;
    }
    let entries: Entry[] = [];
    let words = 0;
    const keep = (upto: number): void => {
      if (entries.length > 0 || upto - marked >= UNMARKED) {
        db.transaction(() => {
          shelf.add(entries);
          mark.run(sessionId, upto);
        })();
      }
      read.set(sessionId, upto);
      entries = [];
      words = 0;
    };
    for (const row of rows) {
      const said = saidIn(row);
      const own = said === null ? [] : wordsOf(said.body);
      if (said !== null && own.length > 0) {
        entries.push({ sessionId, owner, seq: row.seq, ts: row.ts, ...said, words: own });
        words += own.length;
      }
      if (words >= WORDS_AT_ONCE) {
        keep(row.seq);
        await Bun.sleep(1);
        if (stopped || deps.ownerOf(sessionId) === null) {
          return false;
        }
      }
    }
    keep(rows.at(-1)?.seq ?? head);
    return rows.length > 0;
  };

  const next = (): { readonly from: Set<string>; readonly sessionId: string } | null => {
    const now = performance.now();
    for (const from of [fresh, old]) {
      for (const sessionId of from) {
        if ((rests.get(sessionId)?.until ?? 0) <= now) {
          return { from, sessionId };
        }
      }
    }
    return null;
  };

  const work = async (): Promise<void> => {
    for (let found = next(); found !== null && !stopped; found = next()) {
      const { from, sessionId } = found;
      from.delete(sessionId);
      reading = from;
      let more = false;
      try {
        more = await indexPage(sessionId);
        rests.delete(sessionId);
      } catch (error) {
        const tries = (rests.get(sessionId)?.tries ?? 0) + 1;
        rests.set(sessionId, {
          tries,
          until: performance.now() + Math.min(REST_MOST_MS, retryMs * 2 ** (tries - 1)),
        });
        more = deps.ownerOf(sessionId) !== null;
        if (tries === 1) {
          deps.warn("the messages of a session cannot be made searchable now", { sessionId, error });
        }
      }
      reading = null;
      if (more) {
        from.add(sessionId);
      }
      await Bun.sleep(1);
    }
  };

  const plan = (delay: number): void => {
    const at = performance.now() + delay;
    if (stopped || working !== null || (timer !== null && due <= at)) {
      return;
    }
    if (timer !== null) {
      clearTimeout(timer);
    }
    due = at;
    timer = setTimeout(() => {
      timer = null;
      working = work().finally(() => {
        working = null;
        const waits = [...fresh, ...old].map((sessionId) => rests.get(sessionId)?.until ?? 0);
        if (waits.length > 0) {
          plan(Math.max(lagMs, Math.min(...waits) - performance.now()));
        }
      });
    }, delay);
    timer.unref?.();
  };

  return {
    touch(sessionId) {
      fresh.add(sessionId);
      plan(lagMs);
    },
    catchUp(sessionIds) {
      const living = new Set(sessionIds);
      for (const { session_id } of marks.all()) {
        if (!living.has(session_id)) {
          forget(session_id);
        }
      }
      for (const sessionId of sessionIds) {
        if ((markOf.get(sessionId)?.upto ?? 0) < journal.head(sessionId)) {
          old.add(sessionId);
        }
      }
      if (old.size > 0) {
        plan(0);
      }
    },
    forget,
    behind: () => old.size > 0 || reading === old,
    async stop() {
      stopped = true;
      if (timer !== null) {
        clearTimeout(timer);
      }
      await Promise.race([working, Bun.sleep(STOP_WAIT_MS)]);
    },
  };
}
