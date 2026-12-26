import { afterEach, describe, expect, test } from "bun:test";
import { type Forked, type FoundMessages, FoundMessagesSchema } from "@apex-hub/protocol";
import { JOURNAL } from "@apex-hub/server-journal";
import type { Hub } from "./compose";
import {
  boot,
  cleanup,
  data,
  hubs,
  op,
  people,
  type SessionView,
  until,
  uuid,
  type WindowItem,
  type World,
  world,
} from "./test-support";

const LONG = 20_000;

afterEach(cleanup);

const find = async (hub: Hub, userId: string, text: string): Promise<FoundMessages> =>
  FoundMessagesSchema.parse(await data(hub, userId, "search.messages", { text }));

const said = ({ hits }: FoundMessages): string[] =>
  hits.map(({ role, parts }) => `${role}: ${parts.map((part) => part.text).join("")}`);

const found = async (hub: Hub, userId: string, text: string, count: number): Promise<FoundMessages> => {
  let last: FoundMessages | null = null;
  await until(
    async () => {
      last = await find(hub, userId, text);
      return last.hits.length === count;
    },
    `${count} hits for ${text}, not ${JSON.stringify(last)}`,
    6000,
  );
  return find(hub, userId, text);
};

const start = async () => {
  const w = await world();
  const hub = await boot(w);
  const { ayse, ayseGrant, mert } = await people(hub);
  const create = async (title: string): Promise<string> =>
    (
      await data<SessionView>(
        hub,
        ayse.id,
        "sessions.create",
        { grantId: ayseGrant.id, cwd: "/srv/shop", title },
        uuid(),
      )
    ).id;
  return { w, hub, owner: ayse.id, other: mert.id, create };
};

const say = async (hub: Hub, owner: string, sessionId: string, text: string): Promise<void> => {
  const ended = async (): Promise<number> =>
    (
      await data<{ items: WindowItem[] }>(hub, owner, "sessions.window", { sessionId, limit: 500 })
    ).items.filter(({ kind }) => kind === "result").length;
  const before = await ended();
  await data(hub, owner, "sessions.send", { sessionId, text }, uuid());
  await until(async () => (await ended()) > before, `the answer to ${text}`);
};

const restart = async (w: World, hub: Hub): Promise<Hub> => {
  hubs.splice(hubs.indexOf(hub), 1);
  await hub.close();
  return boot(w);
};

const line = (text: string, more: object = {}) => ({
  runId: null,
  stream: "out" as const,
  offFrom: null,
  offTo: null,
  kind: "assistant",
  subtype: null,
  lane: "main" as const,
  visible: true,
  opId: null,
  payload: JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text }] } }),
  ...more,
});

describe("searching what was said", () => {
  test(
    "finds the person's and Claude's words in every own session, the newest first",
    async () => {
      const { hub, owner, other, create } = await start();
      const shop = await create("Mağaza");
      const blog = await create("");
      await say(hub, owner, shop, "say Işığı söndürmeyi unutma");
      await say(hub, owner, blog, "say ışık yandı");
      const hits = await found(hub, owner, "ISIK", 2);
      expect(said(hits)).toEqual(["claude: ışık yandı", "user: say ışık yandı"]);
      expect(hits).toMatchObject({ more: false, behind: false });
      expect((await found(hub, owner, "isi", 4)).hits.map(({ sessionId }) => sessionId)).toEqual([
        blog,
        blog,
        shop,
        shop,
      ]);
      const [first] = (await found(hub, owner, "unut sondur", 2)).hits;
      expect(first).toMatchObject({
        sessionId: shop,
        title: "Mağaza",
        role: "claude",
        cwd: "/srv/shop",
        archived: false,
        parts: [
          { text: "Işığı ", hit: false },
          { text: "söndürmeyi", hit: true },
          { text: " ", hit: false },
          { text: "unutma", hit: true },
        ],
      });
      const { items } = await data<{ items: WindowItem[] }>(hub, owner, "sessions.window", {
        sessionId: shop,
        limit: 500,
      });
      expect(items.find(({ seq }) => seq === first?.seq)?.kind).toBe("assistant");
      expect((await find(hub, other, "isi")).hits).toEqual([]);
      expect((await find(hub, owner, "yok boyle")).hits).toEqual([]);
      expect((await find(hub, owner, 'i " * ( OR')).hits).toEqual([]);
      await data(hub, owner, "sessions.archive", { sessionId: blog, archived: true }, uuid());
      expect((await find(hub, owner, "isik")).hits[0]?.archived).toBe(true);
    },
    LONG,
  );

  test(
    "leaves out what the chat does not show as said: agents, hidden lines, tools and errors",
    async () => {
      const { hub, owner, create } = await start();
      const id = await create("Sessiz");
      const journal = hub.service(JOURNAL);
      const tool = { type: "tool_use", id: "t", name: "Bash", input: { text: "bulunmaz" } };
      journal.append(id, [
        line("ajan bulunmaz", { lane: "sub" }),
        line("gizli bulunmaz", { visible: false }),
        line("", {
          payload: JSON.stringify({ type: "assistant", message: { content: [tool] } }),
        }),
        line("", {
          payload: JSON.stringify({
            type: "assistant",
            error: "rate_limit",
            message: { content: [{ type: "text", text: "hata bulunmaz" }] },
          }),
        }),
        line("bozuk", { payload: '{"text": "bulunmaz"' }),
        line("bulunur sondaki"),
      ]);
      expect(said(await found(hub, owner, "bulunur", 1))).toEqual(["claude: bulunur sondaki"]);
      expect((await find(hub, owner, "bulunmaz")).hits).toEqual([]);
    },
    LONG,
  );

  test(
    "a deleted session takes its words along, also when the hub went away before",
    async () => {
      const { w, hub, owner, create } = await start();
      const [gone, lost, stays] = [await create("bir"), await create("iki"), await create("uc")];
      for (const id of [gone, lost, stays]) {
        await say(hub, owner, id, "say kelebek");
      }
      await found(hub, owner, "kelebek", 6);
      await data(hub, owner, "sessions.delete", { sessionId: gone }, uuid());
      expect(new Set((await find(hub, owner, "kelebek")).hits.map(({ sessionId }) => sessionId))).toEqual(
        new Set([lost, stays]),
      );
      hub.db.run("DELETE FROM sessions WHERE id = ?", [lost]);
      const again = await restart(w, hub);
      expect((await find(again, owner, "kelebek")).hits.map(({ sessionId }) => sessionId)).toEqual([
        stays,
        stays,
      ]);
      await until(
        async () => again.db.query("SELECT 1 FROM search_marks WHERE session_id = ?").get(lost) === null,
        "the clean-up",
      );
    },
    LONG,
  );

  test(
    "what was said before the hub could search is read once after a start, in the order of time",
    async () => {
      const { w, hub, owner, create } = await start();
      const [first, second] = [await create("eski"), await create("yeni")];
      const journal = hub.service(JOURNAL);
      const at = Date.UTC(2026, 11, 1);
      const old = (id: string, from: number) =>
        journal.append(
          id,
          Array.from({ length: 450 }, (_, n) =>
            line(`kayit ${String(from + n * 2).padStart(4, "0")}`, { ts: at + (from + n * 2) * 1000 }),
          ),
        );
      old(first, 0);
      old(second, 1);
      await found(hub, owner, "kayit 0899", 1);
      hub.db.run("DELETE FROM search_marks");
      const again = await restart(w, hub);
      const { hits, more } = await found(again, owner, "kayit", 40);
      await until(async () => !(await find(again, owner, "kayit")).behind, "the old lines", 6000);
      expect(more).toBe(true);
      expect(said({ hits: hits.slice(0, 3), more, behind: false })).toEqual([
        "claude: kayit 0899",
        "claude: kayit 0898",
        "claude: kayit 0897",
      ]);
      expect((await find(again, owner, "kayit 0000")).hits).toHaveLength(1);
      expect((await find(again, owner, "kayit 0448")).hits).toHaveLength(1);
      expect((await find(again, owner, "kayit 4")).hits).toEqual([]);
      const count = again.db.query<{ n: number }, []>("SELECT count(*) AS n FROM search_marks").get()?.n;
      expect(count).toBe(2);
    },
    LONG,
  );

  test(
    "a copy of a conversation is searched like any other",
    async () => {
      const { hub, owner, create } = await start();
      const id = await create("Asıl");
      await say(hub, owner, id, "say papatya");
      await found(hub, owner, "papatya", 2);
      const copy = await data<Forked>(
        hub,
        owner,
        "sessions.fork",
        { sessionId: id, title: "Asıl (kopya)" },
        uuid(),
      );
      const { hits } = await found(hub, owner, "papatya", 4);
      expect(new Set(hits.map(({ sessionId }) => sessionId))).toEqual(new Set([id, copy.session.id]));
    },
    LONG,
  );

  test(
    "nobody can keep the hub busy with searches",
    async () => {
      const { hub, owner, other, create } = await start();
      const id = await create("Uzun");
      const long = "Işığı söndürmeyi unutmayın ".repeat(12_000);
      hub
        .service(JOURNAL)
        .append(id, [...Array.from({ length: 41 }, () => line(`${long} hedef`)), line("bitti")]);
      await found(hub, owner, "bitti", 1);
      let worst = 0;
      let last = performance.now();
      const beat = setInterval(() => {
        worst = Math.max(worst, performance.now() - last);
        last = performance.now();
      }, 1);
      const answers = await Promise.all(
        Array.from({ length: 30 }, () => op(hub, owner, "search.messages", { text: "hedef" })),
      );
      clearInterval(beat);
      expect(worst).toBeLessThan(500);
      expect(answers.some(({ status }) => status === 200)).toBe(true);
      const refused = await Promise.all(
        Array.from({ length: 400 }, () => op(hub, owner, "search.messages", { text: "kelime" })),
      );
      expect(refused.some(({ status }) => status !== 200)).toBe(true);
      expect((await op(hub, other, "search.messages", { text: "kelime" })).status).toBe(200);
      expect((await op(hub, owner, "search.messages", { text: "x".repeat(201) })).status).not.toBe(200);
    },
    LONG,
  );
});

describe("a page that goes on from a message", () => {
  test(
    "holds what came after it, in order, up to the newest",
    async () => {
      const { w, hub: first, owner, other, create } = await start();
      const id = await create("Uzun");
      const long = await create("Çok uzun");
      first.service(JOURNAL).append(
        long,
        Array.from({ length: 900 }, (_, n) => line(`uzun ${n}`)),
      );
      first.service(JOURNAL).append(
        id,
        Array.from({ length: 30 }, (_, n) => line(`satir ${n}`)),
      );
      const page = async (after: number, limit: number) =>
        data<{ items: WindowItem[]; olderSeq: number | null }>(hub, owner, "sessions.window", {
          sessionId: id,
          after,
          limit,
        });
      const hub = await restart(w, first);
      const seen: number[] = [];
      for (let after = 0; after < 900; after = seen.length) {
        const { items } = await data<{ items: WindowItem[] }>(hub, owner, "sessions.window", {
          sessionId: long,
          after,
          limit: 200,
        });
        seen.push(...items.map(({ seq }) => seq));
      }
      expect(seen).toEqual(Array.from({ length: 900 }, (_, n) => n + 1));
      expect((await page(10, 5)).items.map(({ seq }) => seq)).toEqual([11, 12, 13, 14, 15]);
      expect((await page(10, 5)).olderSeq).toBe(11);
      expect((await page(0, 2)).olderSeq).toBeNull();
      expect((await page(30, 5)).items).toEqual([]);
      expect((await op(hub, other, "sessions.window", { sessionId: id, after: 1 })).status).not.toBe(200);
      expect(
        (await op(hub, owner, "sessions.window", { sessionId: id, after: 1, before: 9 })).status,
      ).not.toBe(200);
    },
    LONG,
  );
});
