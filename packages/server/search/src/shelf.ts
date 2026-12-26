import type { Database, RemoteStore } from "@apex-hub/server-store";
import type { Role } from "./said";
import { isWhole } from "./words";

export interface Entry {
  readonly sessionId: string;
  readonly owner: string;
  readonly seq: number;
  readonly ts: number;
  readonly role: Role;
  readonly body: string;
  readonly words: readonly string[];
}

export interface Found {
  readonly session_id: string;
  readonly seq: number;
  readonly ts: number;
  readonly role: Role;
  readonly body: string;
}

export interface Shelf {
  add(entries: readonly Entry[]): void;
  drop(sessionId: string): void;
  find(owner: string, terms: readonly string[], limit: number): readonly Found[] | Promise<readonly Found[]>;
}

const IDS_PER_MS = 1024;
const ownerWord = (owner: string): string => `@${owner.replace(/[^A-Za-z0-9]/g, "").toLowerCase()}`;
const wordsFor = ({ owner, words }: Entry): string => [ownerWord(owner), ...words].join(" ");

export function localShelf(db: Database): Shelf {
  const taken = db.query<{ id: number }, [number]>("SELECT id FROM search_texts WHERE id = ?");
  const known = db.query<{ id: number }, [string, number]>(
    "SELECT id FROM search_texts WHERE session_id = ? AND seq = ?",
  );
  const put = db.query<unknown, [number, string, number, number, string, string]>(
    "INSERT INTO search_texts (id, session_id, seq, ts, role, body) VALUES (?, ?, ?, ?, ?, ?)",
  );
  const putWords = db.query<unknown, [number, string]>(
    "INSERT INTO search_words (rowid, words) VALUES (?, ?)",
  );
  const drop = db.query<unknown, [string]>("DELETE FROM search_texts WHERE session_id = ?");
  const find = db.query<Found, [string, number]>(
    "SELECT t.session_id, t.seq, t.ts, t.role, t.body FROM search_words AS w JOIN search_texts AS t ON t.id = w.rowid WHERE search_words MATCH ? ORDER BY w.rowid DESC LIMIT ?",
  );
  return {
    add(entries) {
      for (const entry of entries) {
        if (known.get(entry.sessionId, entry.seq) !== null) {
          continue;
        }
        let id = entry.ts * IDS_PER_MS + (entry.seq % IDS_PER_MS);
        while (taken.get(id) !== null) {
          id += 1;
        }
        put.run(id, entry.sessionId, entry.seq, entry.ts, entry.role, entry.body);
        putWords.run(id, wordsFor(entry));
      }
    },
    drop(sessionId) {
      drop.run(sessionId);
    },
    find(owner, terms, limit) {
      const wanted = [
        `"${ownerWord(owner)}"`,
        ...terms.map((term) => `"${term}"${isWhole(term) ? "" : "*"}`),
      ];
      try {
        return find.all(wanted.join(" AND "), limit);
      } catch (error) {
        if (error instanceof Error && error.message.startsWith("fts5: syntax error")) {
          return [];
        }
        throw error;
      }
    },
  };
}

const COLUMNS = "session_id text, seq bigint, ts bigint, role text, body text, words text";

export async function remoteShelf(remote: RemoteStore): Promise<Shelf> {
  const table = remote.table("search_archive");
  await remote.read(
    `CREATE TABLE IF NOT EXISTS ${table} (session_id text NOT NULL, seq bigint NOT NULL, ts bigint NOT NULL, role text NOT NULL, body text NOT NULL, words tsvector NOT NULL, PRIMARY KEY (session_id, seq))`,
  );
  await remote.read(`CREATE INDEX IF NOT EXISTS search_archive_words ON ${table} USING gin (words)`);
  return {
    add(entries) {
      remote.put({
        table: "search_archive",
        key: ["session_id", "seq"],
        text: `INSERT INTO ${table} (session_id, seq, ts, role, body, words) SELECT session_id, seq, ts, role, body, array_to_tsvector(string_to_array(words, ' ')) FROM json_to_recordset($1::text::json) AS r(${COLUMNS}) ON CONFLICT (session_id, seq) DO NOTHING`,
        rows: entries.map((entry) => ({
          session_id: entry.sessionId,
          seq: entry.seq,
          ts: entry.ts,
          role: entry.role,
          body: entry.body,
          words: wordsFor(entry),
        })),
      });
    },
    drop(sessionId) {
      remote.run(`DELETE FROM ${table} WHERE session_id = $1`, [sessionId]);
    },
    find(owner, terms, limit) {
      const wanted = [
        `'${ownerWord(owner)}'`,
        ...terms.map((term) => `'${term}'${isWhole(term) ? "" : ":*"}`),
      ];
      return remote.read<Found>(
        `SELECT session_id, seq, ts, role, body FROM ${table} WHERE words @@ $1::text::tsquery ORDER BY ts DESC, seq DESC LIMIT $2`,
        [wanted.join(" & "), limit],
      );
    },
  };
}
