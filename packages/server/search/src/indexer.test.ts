import { afterEach, describe, expect, test } from "bun:test";
import type { EventRow } from "@apex-hub/server-journal";
import { applyMigrations, openDatabase } from "@apex-hub/server-store";
import { createIndexer, type Indexer } from "./indexer";
import searchSql from "./migrations/0001-search.sql" with { type: "text" };
import { localShelf } from "./shelf";
import { termsOf } from "./words";

const open: Indexer[] = [];

afterEach(async () => {
  await Promise.all(open.splice(0).map((indexer) => indexer.stop()));
});

const row = (seq: number, text: string): EventRow => ({
  seq,
  ts: 1_790_000_000_000 + seq,
  runId: null,
  stream: "hub",
  kind: "user_input",
  subtype: null,
  lane: "main",
  visible: true,
  opId: null,
  payload: JSON.stringify({ type: "user", message: { content: text } }),
});

function setup(read?: (sessionId: string, afterSeq: number) => Promise<void>) {
  const db = openDatabase(":memory:");
  applyMigrations(db, [
    { module: "search", core: true, migrations: [{ version: 1, name: "search", sql: searchSql }] },
  ]);
  const shelf = localShelf(db);
  const lines = new Map<string, EventRow[]>();
  const warnings: string[] = [];
  const indexer = createIndexer({
    db,
    journal: {
      head: (id) => lines.get(id)?.at(-1)?.seq ?? 0,
      texts: async (id, after, limit) => {
        await read?.(id, after);
        return (lines.get(id) ?? []).filter(({ seq }) => seq > after).slice(0, limit);
      },
    },
    shelf,
    ownerOf: (id) => (lines.has(id) ? "u_1" : null),
    warn: (message, { sessionId }) => warnings.push(`${sessionId}: ${message}`),
    lagMs: 5,
    retryMs: 20,
  });
  open.push(indexer);
  const say = (id: string, ...texts: string[]): void => {
    const own = lines.get(id) ?? [];
    lines.set(id, [...own, ...texts.map((text, index) => row(own.length + index + 1, text))]);
  };
  const found = async (text: string): Promise<string[]> =>
    (await shelf.find("u_1", termsOf(text), 99)).map(({ session_id, seq }) => `${session_id}.${seq}`);
  const until = async (text: string, count: number): Promise<string[]> => {
    for (let turn = 0; turn < 400 && (await found(text)).length !== count; turn++) {
      await Bun.sleep(5);
    }
    return found(text);
  };
  return { db, indexer, lines, warnings, say, found, until };
}

describe("reading the messages in", () => {
  test("a read that fails is tried again, tells once, and keeps nobody else waiting", async () => {
    let away = 3;
    const w = setup(async (id) => {
      if (id === "bad" && away > 0) {
        away -= 1;
        throw new Error("the database is away");
      }
    });
    w.say("bad", "elma");
    w.say("good", "elma");
    w.indexer.catchUp(["bad", "good"]);
    expect(await w.until("elma", 1)).toEqual(["good.1"]);
    expect(w.indexer.behind()).toBe(true);
    w.say("good", "armut");
    w.indexer.touch("good");
    expect(await w.until("armut", 1)).toEqual(["good.2"]);
    expect(await w.until("elma", 2)).toHaveLength(2);
    expect(w.warnings).toEqual(["bad: the messages of a session cannot be made searchable now"]);
    await Bun.sleep(20);
    expect(w.indexer.behind()).toBe(false);
  });

  test("a session deleted while its messages are read leaves nothing behind", async () => {
    let gate: (() => void) | null = null;
    const w = setup(
      () =>
        new Promise((go) => {
          gate = go;
        }),
    );
    w.say("s", "elma");
    w.indexer.touch("s");
    for (let turn = 0; turn < 100 && gate === null; turn++) {
      await Bun.sleep(5);
    }
    w.lines.delete("s");
    w.indexer.forget("s");
    (gate as (() => void) | null)?.();
    await Bun.sleep(30);
    expect(await w.found("elma")).toEqual([]);
    expect(w.db.query("SELECT * FROM search_marks").all()).toEqual([]);
  });

  test("many big messages are written in turns and none is lost", async () => {
    const w = setup();
    const many = (n: number): string =>
      `anahtar${n} ${Array.from({ length: 3000 }, (_, i) => `k${n}x${i}`).join(" ")}`;
    w.say("s", ...Array.from({ length: 12 }, (_, n) => many(n)));
    let worst = 0;
    let last = performance.now();
    const beat = setInterval(() => {
      worst = Math.max(worst, performance.now() - last);
      last = performance.now();
    }, 1);
    w.indexer.catchUp(["s"]);
    expect(await w.until("anahtar11", 1)).toEqual(["s.12"]);
    clearInterval(beat);
    for (let n = 0; n < 12; n++) {
      expect(await w.found(`anahtar${n} k${n}x2999`)).toContain(`s.${n + 1}`);
    }
    expect(worst).toBeLessThan(400);
    expect(w.db.query("SELECT upto FROM search_marks").get()).toEqual({ upto: 12 });
  });

  test("the end does not wait for a read that never comes back", async () => {
    const w = setup(() => new Promise(() => undefined));
    w.say("s", "elma");
    w.indexer.touch("s");
    await Bun.sleep(30);
    const from = performance.now();
    await w.indexer.stop();
    expect(performance.now() - from).toBeLessThan(4000);
  });
});
