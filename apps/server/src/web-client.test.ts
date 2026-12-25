import { afterEach, describe, expect, test } from "bun:test";
import { presentItems } from "@apex-hub/core-transcript";
import type { SessionItem } from "@apex-hub/protocol";
import type { SocketData } from "@apex-hub/server-realtime";
import { SESSIONS } from "@apex-hub/server-sessions";
import { createHubStore, type Feed, type HubStore, thinkingOf } from "@apex-hub/web-store";
import { browserSocket, createSyncClient, type SocketPort, type SyncClient } from "@apex-hub/web-sync";
import type { Hub } from "./compose";
import { boot, cleanup, people, until, uuid, type WindowItem, window, world } from "./test-support";

const servers: { stop(close?: boolean): Promise<void> }[] = [];
const clients: SyncClient[] = [];

afterEach(async () => {
  for (const client of clients.splice(0)) {
    client.close();
  }
  for (const server of servers.splice(0)) {
    await server.stop(true);
  }
  await cleanup();
});

function serve(hub: Hub): number {
  const server = Bun.serve<SocketData>({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (request, bunServer) =>
      new URL(request.url).pathname === "/ws" ? hub.upgrade(request, bunServer) : hub.fetch(request),
    websocket: hub.websocket,
  });
  servers.push(server);
  if (server.port === undefined) {
    throw new Error("the test server has no port");
  }
  return server.port;
}

interface Browser {
  readonly store: HubStore;
  readonly sync: SyncClient;
  readonly invalid: string[];
  drop(): void;
  feed(sessionId: string): Feed | undefined;
}

function browser(port: number, userId: string, pageSize?: number): Browser {
  let raw: SocketPort | null = null;
  const sync = createSyncClient({
    url: `ws://127.0.0.1:${port}/ws?test-user=${encodeURIComponent(userId)}`,
    build: "test",
    socket: (url, handlers) => {
      raw = browserSocket(url, handlers);
      return raw;
    },
    backoff: () => 20,
  });
  clients.push(sync);
  const invalid: string[] = [];
  const store = createHubStore({
    sync,
    newId: uuid,
    ...(pageSize === undefined ? {} : { pageSize }),
    onInvalid: (topic, kind, error) => invalid.push(`${topic}:${kind}:${String(error)}`),
  });
  sync.start();
  return {
    store,
    sync,
    invalid,
    drop: () => raw?.close(4001, "test drop"),
    feed: (sessionId) => store.getSnapshot().feeds.get(sessionId),
  };
}

const settle = (check: () => boolean, what: string) => until(async () => check(), what, 5000);

function texts(items: readonly SessionItem[]): string[] {
  return presentItems(items.filter((item) => item.visible)).flatMap((row) =>
    row.type === "assistant" || row.type === "user" ? [`${row.type}:${row.text}`] : [],
  );
}

function strictlyRising(items: readonly { readonly seq: number }[]): boolean {
  return items.every((item, index) => index === 0 || item.seq > (items[index - 1]?.seq ?? 0));
}

describe("web client against a real hub", () => {
  test("lists, opens, streams a turn with thinking, a tool and a permission answer", async () => {
    const w = await world();
    const hub = await boot(w);
    const { ayse, mert, ayseGrant } = await people(hub);
    const sessions = hub.service(SESSIONS);
    const mine = sessions.create(ayse.id, { grantId: ayseGrant.id, cwd: "/home/dev/shop" });
    const port = serve(hub);
    const b = browser(port, ayse.id);
    await settle(() => b.store.getSnapshot().sidebarLoaded, "the sidebar list");
    expect([...b.store.getSnapshot().sessions.keys()]).toEqual([mine.id]);
    expect(b.store.getSnapshot().me?.id).toBe(ayse.id);

    b.store.open(mine.id);
    await settle(() => b.feed(mine.id)?.loaded === true, "the first state");

    let sawThinking = false;
    const stop = b.store.subscribe(() => {
      const feed = b.feed(mine.id);
      if (feed !== undefined && thinkingOf(feed.items, feed.state?.status, Date.now()) !== null) {
        sawThinking = true;
      }
    });
    await b.store.send(mine.id, "slow 4");
    await settle(
      () => texts(b.feed(mine.id)?.items ?? []).includes("assistant:slow done 4"),
      "the slow turn",
    );
    stop();
    expect(sawThinking).toBe(true);

    await b.store.send(mine.id, "run ls -la");
    await settle(
      () => texts(b.feed(mine.id)?.items ?? []).includes("assistant:ran: ls -la"),
      "the tool turn",
    );
    const tool = presentItems(b.feed(mine.id)?.items ?? []).find((row) => row.type === "tool");
    expect(tool?.type === "tool" ? [tool.name, tool.summary, tool.result?.text] : null).toEqual([
      "Bash",
      "ls -la",
      "fake output of ls -la",
    ]);

    await b.store.send(mine.id, "tool echo hi");
    await settle(() => b.feed(mine.id)?.state?.status === "waiting_answer", "the permission request");
    const request = b.feed(mine.id)?.state?.pending[0];
    expect(request?.toolName).toBe("Bash");
    await b.store.answer(mine.id, request?.requestId ?? "", true);
    await settle(
      () => texts(b.feed(mine.id)?.items ?? []).includes("assistant:tool ran: echo hi"),
      "the answer",
    );
    await settle(() => b.feed(mine.id)?.state?.status === "ready", "ready again");

    const all = (await window(hub, ayse.id, mine.id, 500)).items;
    const items = b.feed(mine.id)?.items ?? [];
    expect(items.map((item) => item.seq)).toEqual(all.map((item: WindowItem) => item.seq));
    expect(b.store.getSnapshot().sessions.get(mine.id)?.state?.status).toBe("ready");
    expect(b.invalid).toEqual([]);

    const other = browser(port, mert.id);
    other.store.open(mine.id);
    await settle(() => other.feed(mine.id)?.denied === true, "the denial");
    await settle(() => other.store.getSnapshot().sidebarLoaded, "the other sidebar");
    expect(other.store.getSnapshot().sessions.size).toBe(0);

    await b.store.setOptions(mine.id, { model: "haiku", effort: "max", permissionMode: "acceptEdits" });
    await settle(() => b.feed(mine.id)?.state?.model === "haiku", "the new options on the feed");
    expect(b.feed(mine.id)?.state).toMatchObject({ effort: "max", permissionMode: "acceptEdits" });
    expect(texts(b.feed(mine.id)?.items ?? []).length).toBe(texts(items).length);
    await b.store.send(mine.id, "say sonra");
    await settle(
      () => texts(b.feed(mine.id)?.items ?? []).includes("assistant:sonra"),
      "a reply after options",
    );
    const fake = [...w.machine.runs.values()].at(-1)?.fake;
    expect(fake?.settings).toEqual({ model: "haiku", permissionMode: "acceptEdits", effort: "max" });

    await b.store.rename(mine.id, "Mağaza");
    await b.store.archive(mine.id, true);
    await settle(
      () => b.store.getSnapshot().archived.get(mine.id)?.title === "Mağaza",
      "the archived summary",
    );
    await settle(() => !b.store.getSnapshot().sessions.has(mine.id), "the live list without it");
    await b.store.loadArchived();
    expect([...b.store.getSnapshot().archived.keys()]).toEqual([mine.id]);
    await b.store.archive(mine.id, false);
    await settle(() => b.store.getSnapshot().sessions.has(mine.id), "back in the live list");
    await b.store.remove(mine.id);
    await settle(() => b.store.getSnapshot().sessions.size === 0, "gone after delete");
    expect(b.store.getSnapshot().feeds.has(mine.id)).toBe(false);
    await b.store.lookup(mine.id);
    expect(b.invalid).toEqual([]);
  });

  test("a dropped socket comes back with no gap and no repeats, and older pages fill the history", async () => {
    const w = await world();
    const hub = await boot(w, { realtime: { settings: { tailLimit: 6 } } });
    const { ayse, ayseGrant } = await people(hub);
    const sessions = hub.service(SESSIONS);
    const mine = sessions.create(ayse.id, { grantId: ayseGrant.id, cwd: "/home/dev/shop" });
    for (let index = 1; index <= 6; index++) {
      await sessions.send(ayse.id, mine.id, `message ${index}`, uuid());
    }
    await until(
      async () =>
        sessions.get(ayse.id, mine.id).state?.status === "ready" &&
        (await window(hub, ayse.id, mine.id, 500)).items.filter((item) => item.kind === "result").length ===
          6,
      "the seeded turns",
      5000,
    );
    const port = serve(hub);
    const b = browser(port, ayse.id, 5);
    b.store.open(mine.id);
    await settle(() => b.feed(mine.id)?.loaded === true, "the tail window");
    const firstWindow = b.feed(mine.id)?.items.filter((item) => item.visible).length ?? 0;
    expect(firstWindow).toBe(6);
    expect(b.feed(mine.id)?.olderSeq).not.toBeNull();

    b.drop();
    await settle(() => b.sync.status !== "live", "the drop");
    await sessions.send(ayse.id, mine.id, "while away", uuid());
    await settle(() => b.sync.status === "live", "the reconnect");
    await settle(
      () => texts(b.feed(mine.id)?.items ?? []).includes("assistant:echo: while away"),
      "the missed turn",
    );
    await settle(() => b.feed(mine.id)?.state?.status === "ready", "ready after the drop");

    for (let page = 0; page < 20 && b.feed(mine.id)?.olderSeq !== null; page++) {
      await b.store.loadOlder(mine.id);
    }
    const all = (await window(hub, ayse.id, mine.id, 500)).items;
    const items = b.feed(mine.id)?.items ?? [];
    expect(strictlyRising(items)).toBe(true);
    expect(items.map((item) => item.seq)).toEqual(all.map((item: WindowItem) => item.seq));
    expect(texts(items).filter((text) => text.startsWith("user:"))).toEqual([
      "user:message 1",
      "user:message 2",
      "user:message 3",
      "user:message 4",
      "user:message 5",
      "user:message 6",
      "user:while away",
    ]);
    expect(b.invalid).toEqual([]);
  });
});
