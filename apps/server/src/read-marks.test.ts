import { afterEach, describe, expect, test } from "bun:test";
import {
  type HubFrame,
  type SessionStateWire,
  SessionSummarySchema,
  UploadResultSchema,
  uploadPath,
} from "@apex-hub/protocol";
import { FileMachine } from "@apex-hub/server-attachments/testing";
import { FLEET } from "@apex-hub/server-fleet";
import { SESSIONS } from "@apex-hub/server-sessions";
import type { Hub } from "./compose";
import { boot, cleanup, data, op, people, until, uuid, world } from "./test-support";

afterEach(cleanup);

const SIDEBAR = { realtime: { settings: { sidebarIntervalMs: 0 } } };
let socketIds = 5000;

function sidebarOf(hub: Hub, userId: string) {
  const rows: SessionStateWire[] = [];
  socketIds += 1;
  const socket: Parameters<Hub["websocket"]["open"]>[0] = {
    data: { principal: { realm: "user", id: userId }, socketId: socketIds },
    send: (text) => {
      const frame: HubFrame = JSON.parse(String(text));
      if (frame.t === "ev" && frame.topic === "sidebar" && frame.kind === "upsert") {
        const { state } = SessionSummarySchema.parse(frame.data);
        rows.push(...(state === null ? [] : [state]));
      }
      return text.length;
    },
    getBufferedAmount: () => 0,
    close: () => undefined,
  };
  hub.websocket.open(socket);
  const hello = { t: "hello", proto: [1, 1], build: "test", subs: [{ topic: "sidebar" }] };
  hub.websocket.message(socket, JSON.stringify(hello));
  return { rows, leave: () => hub.websocket.close(socket) };
}

async function setup() {
  const w = await world();
  const files = new FileMachine();
  const hub = await boot(w, SIDEBAR, undefined, (fresh) => {
    fresh.service(FLEET).setConnector(() => files.transport);
  });
  const { ayse, mert, ayseGrant } = await people(hub);
  const create = async (userId = ayse.id): Promise<string> =>
    SessionSummarySchema.parse(
      await data(hub, userId, "sessions.create", { grantId: ayseGrant.id, cwd: "~" }, uuid()),
    ).id;
  const state = async (sessionId: string): Promise<SessionStateWire> => {
    const found = SessionSummarySchema.parse(await data(hub, ayse.id, "sessions.get", { sessionId }));
    if (found.state === null) {
      throw new Error("no state");
    }
    return found.state;
  };
  const say = async (sessionId: string, text: string): Promise<void> => {
    await data(hub, ayse.id, "sessions.send", { sessionId, text }, uuid());
    await until(async () => (await state(sessionId)).status === "ready", `the answer to ${text}`);
  };
  const mark = (name: "read" | "unread", sessionId: string, seq?: number, userId = ayse.id) =>
    op(hub, userId, `sessions.${name}`, { sessionId, ...(seq === undefined ? {} : { seq }) }, uuid());
  const order = async (): Promise<string[]> =>
    SessionSummarySchema.array()
      .parse(await data(hub, ayse.id, "sessions.list", {}))
      .map(({ id }) => id);
  return { hub, ayse, mert, ayseGrant, create, state, say, mark, order };
}

const isUnread = ({ marked, contentSeq, readSeq }: SessionStateWire): boolean =>
  marked || contentSeq > readSeq;

describe("what a person has read", () => {
  test("an answer is unread until it is seen, and the row says what was asked and said", async () => {
    const { create, state, say, mark } = await setup();
    const id = await create();
    expect(await state(id)).toMatchObject({ contentSeq: 0, readSeq: 0, marked: false, asked: "", said: "" });
    await say(id, "say **All** tests pass\nand more");
    const answered = await state(id);
    expect(answered).toMatchObject({ asked: "say All tests pass", said: "All tests pass", readSeq: 0 });
    expect(answered.contentSeq).toBeGreaterThan(0);
    expect(answered.contentSeq).toBeLessThan(answered.headSeq);

    await mark("read", id, answered.contentSeq - 1);
    expect(isUnread(await state(id))).toBe(true);
    await mark("read", id, answered.contentSeq);
    expect(await state(id)).toMatchObject({ readSeq: answered.contentSeq, marked: false });
    expect(isUnread(await state(id))).toBe(false);

    await mark("unread", id);
    expect(await state(id)).toMatchObject({ readSeq: answered.contentSeq, marked: true });
    await mark("read", id, answered.headSeq + 1000);
    expect(await state(id)).toMatchObject({ readSeq: answered.headSeq, marked: false });

    await say(id, "say again");
    expect(isUnread(await state(id))).toBe(true);
    expect(await state(id)).toMatchObject({ asked: "say again", said: "again" });
  });

  test("a message with files only empties what was asked", async () => {
    const { hub, ayse, create, state, say } = await setup();
    const id = await create();
    await say(id, "say hello");
    const response = await hub.fetch(
      new Request(`https://hub.test${uploadPath(id, uuid(), "note.txt")}`, {
        method: "POST",
        headers: {
          host: "hub.test",
          "content-type": "application/octet-stream",
          "x-test-user": ayse.id,
        },
        body: "note",
      }),
    );
    const { file } = UploadResultSchema.parse(await response.json());
    await data(hub, ayse.id, "sessions.send", { sessionId: id, text: "", files: [file.id] }, uuid());
    expect((await state(id)).asked).toBe("");
    await until(async () => (await state(id)).status === "ready", "the answer to the file");
  });

  test("the same message sent again changes nothing", async () => {
    const { hub, ayse, create, state, say } = await setup();
    const id = await create();
    const opId = uuid();
    await data(hub, ayse.id, "sessions.send", { sessionId: id, text: "say one" }, opId);
    await until(async () => (await state(id)).said === "one", "the first answer");
    await say(id, "say two");
    await data(hub, ayse.id, "sessions.send", { sessionId: id, text: "say one" }, opId);
    expect((await state(id)).asked).toBe("say two");
  });

  test("a click moves no row, and only a change is sent to the sidebar", async () => {
    const { hub, ayse, mert, create, state, say, mark, order } = await setup();
    const older = await create();
    await say(older, "say older");
    await Bun.sleep(5);
    const newer = await create();
    await say(newer, "say newer");
    const before = await order();
    expect(before).toEqual([newer, older]);
    const { lastActivityAt } = await state(older);
    const mine = sidebarOf(hub, ayse.id);
    const other = sidebarOf(hub, mert.id);
    const settled = async (): Promise<boolean[]> => {
      await Bun.sleep(30);
      return mine.rows.splice(0).map(isUnread);
    };
    await settled();
    await mark("read", older);
    expect(await settled()).toEqual([false]);
    await mark("read", older);
    await mark("read", older, 1);
    expect(await settled()).toEqual([]);
    await mark("unread", older);
    expect(await settled()).toEqual([true]);
    await mark("unread", older);
    expect(await settled()).toEqual([]);
    expect(await data<object>(hub, ayse.id, "sessions.readAll", {}, uuid())).toEqual({ count: 2 });
    expect(await settled()).toEqual([false, false]);
    expect(await data<object>(hub, ayse.id, "sessions.readAll", {}, uuid())).toEqual({ count: 0 });
    expect(await settled()).toEqual([]);
    expect(other.rows).toEqual([]);
    expect(await order()).toEqual(before);
    expect((await state(older)).lastActivityAt).toBe(lastActivityAt);
    mine.leave();
    other.leave();
  });

  test("everything at once leaves archived sessions and those of others alone", async () => {
    const { hub, ayse, mert, create, state, say, mark } = await setup();
    const [first, second, archived] = [await create(), await create(), await create()];
    for (const id of [first, second, archived]) {
      await say(id, "say done");
    }
    await data(hub, ayse.id, "sessions.archive", { sessionId: archived, archived: true }, uuid());
    expect(await data<object>(hub, mert.id, "sessions.readAll", {}, uuid())).toEqual({ count: 0 });
    const some = { sessionIds: [first, archived, "gone"] };
    expect(await data<object>(hub, mert.id, "sessions.readAll", some, uuid())).toEqual({ count: 0 });
    expect(await data<object>(hub, ayse.id, "sessions.readAll", some, uuid())).toEqual({ count: 1 });
    expect(await data<object>(hub, ayse.id, "sessions.readAll", {}, uuid())).toEqual({ count: 1 });
    expect(isUnread(await state(archived))).toBe(true);
    for (const name of ["read", "unread"] as const) {
      expect((await mark(name, first, undefined, mert.id)).body.err?.detail?.problem).toBe("session_gone");
    }
    expect(isUnread(await state(first))).toBe(false);
  });

  test("a session that can only be read can still be marked", async () => {
    const { hub, ayseGrant, create, state, say, mark } = await setup();
    const id = await create();
    await say(id, "say done");
    hub.service(SESSIONS).markReadOnly(ayseGrant.id);
    expect((await mark("read", id)).body.ok).toBe(true);
    expect(isUnread(await state(id))).toBe(false);
    expect((await mark("unread", id)).body.ok).toBe(true);
    expect(isUnread(await state(id))).toBe(true);
  });

  test("a place that is no place is refused", async () => {
    const { hub, ayse, create } = await setup();
    const sessionId = await create();
    for (const seq of [-1, 1.5, "3", null]) {
      const result = await op(hub, ayse.id, "sessions.read", { sessionId, seq }, uuid());
      expect(result.body.err?.code).toBe("invalid");
    }
  });
});
