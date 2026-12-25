import { afterEach, describe, expect, test } from "bun:test";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { HubFrame } from "@apex-hub/protocol";
import { JOURNAL } from "@apex-hub/server-journal";
import type { Socket } from "@apex-hub/server-realtime";
import type { PostgresSettings } from "@apex-hub/server-store";
import { type Link, linkTo, testPostgres } from "@apex-hub/server-store/testing";
import type { Hub } from "./compose";
import {
  boot,
  cleanup,
  data,
  hubs,
  op,
  people,
  type SessionView,
  textsOf,
  until,
  uuid,
  type World,
  window,
  world,
} from "./test-support";

const target = testPostgres();
const LONG = 30_000;
const links: Link[] = [];
const browsers: Browser[] = [];

afterEach(async () => {
  for (const browser of browsers.splice(0)) {
    browser.leave();
  }
  for (const link of links) {
    link.mend();
    link.release();
  }
  await cleanup();
  for (const link of links.splice(0)) {
    link.close();
  }
});

let socketIds = 1000;

class Browser {
  readonly frames: HubFrame[] = [];
  closed: number | null = null;
  readonly socket: Socket;

  constructor(
    private readonly hub: Hub,
    userId: string,
  ) {
    socketIds += 1;
    this.socket = {
      data: { principal: { realm: "user", id: userId }, socketId: socketIds },
      send: (text) => {
        this.frames.push(JSON.parse(text));
        return text.length;
      },
      getBufferedAmount: () => 0,
      close: (code) => {
        this.closed = code ?? 1000;
      },
    };
    hub.websocket.open(this.socket);
    browsers.push(this);
  }

  leave(): void {
    this.hub.websocket.close(this.socket);
  }

  say(frame: object): void {
    this.hub.websocket.message(this.socket, JSON.stringify(frame));
  }

  events(topic: string) {
    return this.frames.flatMap((frame) =>
      frame.t === "ev" && frame.topic === topic && (frame.kind === "events" || frame.kind === "window")
        ? (frame.data as { items: { seq: number; payload: string }[] }).items
        : [],
    );
  }
}

describe.skipIf(target === null)("a hub on Postgres", () => {
  const linked = async (): Promise<{ w: World; link: Link }> => {
    const link = linkTo(target as PostgresSettings);
    links.push(link);
    return { w: { ...(await world()), postgres: link.settings, deaths: [] }, link };
  };
  const session = async (hub: Hub, userId: string, grantId: string): Promise<SessionView> =>
    data<SessionView>(hub, userId, "sessions.create", { grantId, cwd: "~" }, uuid());

  test(
    "answers nobody before Postgres has the change, and then everybody",
    async () => {
      const { w, link } = await linked();
      const hub = await boot(w);
      const { ayse, ayseGrant } = await people(hub);
      const { id } = await session(hub, ayse.id, ayseGrant.id);
      const browser = new Browser(hub, ayse.id);
      browser.say({
        t: "hello",
        proto: [1, 1],
        build: "test",
        subs: [{ topic: `s:${id}` }, { topic: "sidebar" }],
      });
      await until(
        async () => browser.events(`s:${id}`) !== null && browser.frames.length >= 3,
        "the first frames",
      );
      link.hold();
      const before = browser.frames.length;
      let answered = false;
      const sending = op(hub, ayse.id, "sessions.send", { sessionId: id, text: "say merhaba" }, uuid()).then(
        (result) => {
          answered = true;
          return result;
        },
      );
      await Bun.sleep(300);
      expect(hub.service(JOURNAL).head(id)).toBeGreaterThan(0);
      expect([answered, browser.frames.length]).toEqual([false, before]);
      link.release();
      expect((await sending).body.ok).toBe(true);
      await until(
        async () => textsOf((await window(hub, ayse.id, id)).items).includes("merhaba"),
        "the reply",
      );
      await until(
        async () => browser.events(`s:${id}`).some((item) => item.payload.includes("merhaba")),
        "the frame",
      );
      const seqs = browser.events(`s:${id}`).map((item) => item.seq);
      expect(seqs).toEqual([...new Set(seqs)].sort((a, b) => a - b));
    },
    LONG,
  );

  test(
    "goes on after a new start with its people, sessions and messages, and shows old history from Postgres",
    async () => {
      const w = await world();
      const first = await boot(w);
      const { ayse, ayseGrant } = await people(first);
      const { id } = await session(first, ayse.id, ayseGrant.id);
      const journal = first.service(JOURNAL);
      for (let n = 0; n < 1200; n += 1) {
        journal.append(id, [
          {
            runId: null,
            stream: "hub",
            offFrom: null,
            offTo: null,
            kind: "notice",
            subtype: "options",
            lane: "main",
            visible: true,
            opId: null,
            payload: JSON.stringify({ n }),
          },
        ]);
      }
      const head = journal.head(id);
      await first.close();
      hubs.splice(hubs.indexOf(first), 1);
      const second = await boot(w);
      expect(second.db.query("SELECT count(*) AS n FROM events").get()).toEqual({ n: 0 });
      expect((await data<SessionView[]>(second, ayse.id, "sessions.list", {})).map((s) => s.id)).toEqual([
        id,
      ]);
      const newest = await window(second, ayse.id, id);
      expect(newest.items.at(-1)?.seq).toBe(head);
      const older = await data<{ items: { seq: number }[] }>(second, ayse.id, "sessions.window", {
        sessionId: id,
        before: 300,
        limit: 50,
      });
      expect(older.items.map((item) => item.seq)).toEqual(Array.from({ length: 50 }, (_, at) => 250 + at));
      const browser = new Browser(second, ayse.id);
      browser.say({
        t: "hello",
        proto: [1, 1],
        build: "test",
        subs: [{ topic: `s:${id}`, after: head - 900 }],
      });
      await data(second, ayse.id, "sessions.send", { sessionId: id, text: "say sonra" }, uuid());
      await until(
        async () => browser.events(`s:${id}`).some((item) => item.payload.includes("sonra")),
        "the reply",
      );
      const seqs = browser.events(`s:${id}`).map((item) => item.seq);
      expect(seqs).toEqual(Array.from({ length: seqs.length }, (_, at) => head - 899 + at));
    },
    LONG,
  );

  test(
    "waits while Postgres is away and goes on without losing or doubling a line of Claude",
    async () => {
      const { w, link } = await linked();
      const hub = await boot(w);
      const { ayse, ayseGrant } = await people(hub);
      const { id } = await session(hub, ayse.id, ayseGrant.id);
      const sending = op(hub, ayse.id, "sessions.send", { sessionId: id, text: "stream 300 10 200" }, uuid());
      await sending;
      for (let round = 0; round < 3; round += 1) {
        await Bun.sleep(60);
        link.cut();
        await Bun.sleep(200);
        link.mend();
      }
      await until(
        async () => (await window(hub, ayse.id, id)).items.some((item) => item.kind === "result"),
        "the end of the turn",
        15_000,
      );
      await hub.close();
      hubs.splice(hubs.indexOf(hub), 1);
      const run = [...w.machine.runs].find(([runId]) => runId.startsWith("r_"))?.[1];
      const printed = run?.out.toString("utf8").trim().split("\n") ?? [];
      const again = await boot({ ...w, postgres: target as PostgresSettings });
      const rows = await again.service(JOURNAL).after(id, 0, 500);
      const kept = [...rows];
      while (kept.length < again.service(JOURNAL).head(id)) {
        kept.push(...(await again.service(JOURNAL).after(id, kept.length, 500)));
      }
      const said = (lines: readonly string[]) =>
        lines.filter((line) => line.startsWith('{"type":"assistant"'));
      expect(said(kept.map((row) => row.payload))).toEqual(said(printed));
      expect(said(printed).length).toBeGreaterThan(200);
      expect(kept.filter((row) => row.kind === "result")).toHaveLength(1);
      expect(w.deaths).toEqual([]);
    },
    LONG,
  );

  test(
    "refuses the data folder of another hub",
    async () => {
      const w = await world();
      const first = await boot(w);
      await first.close();
      hubs.splice(hubs.indexOf(first), 1);
      const path = join(w.dir, "hub-id");
      const own = await readFile(path, "utf8");
      await writeFile(path, "aaaabbbbccccdddd\n");
      await expect(boot(w)).rejects.toThrow("belongs to the hub");
      await writeFile(path, own);
      expect((await (await boot(w)).fetch(new Request("https://hub.test/health"))).status).toBe(200);
    },
    LONG,
  );
});
