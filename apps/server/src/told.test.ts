import { afterEach, describe, expect, test } from "bun:test";
import { presentItems } from "@apex-hub/core-transcript";
import type { SessionStateWire } from "@apex-hub/protocol";
import { JOURNAL } from "@apex-hub/server-journal";
import {
  boot,
  cleanup,
  data,
  op,
  people,
  type SessionView,
  until,
  uuid,
  window,
  world,
} from "./test-support";

const LONG = 20_000;

afterEach(cleanup);

const start = async () => {
  const w = await world();
  const hub = await boot(w);
  const { ayse, mert, ayseGrant } = await people(hub);
  const create = () =>
    data<SessionView>(hub, ayse.id, "sessions.create", { grantId: ayseGrant.id, cwd: "~" }, uuid());
  const { id: sessionId } = await create();
  const get = () =>
    data<{ title: string; state: SessionStateWire }>(hub, ayse.id, "sessions.get", {
      sessionId,
    });
  const state = async () => (await get()).state;
  const items = () => hub.service(JOURNAL).after(sessionId, 0, 500);
  const rows = async () => presentItems(await items());
  const mode = (permissionMode: string) =>
    data(hub, ayse.id, "sessions.setOptions", { sessionId, permissionMode }, uuid());
  const send = (text: string) => data(hub, ayse.id, "sessions.send", { sessionId, text }, uuid());
  const ready = (what: string) => until(async () => (await state()).status === "ready", what);
  const say = async (text: string) => {
    const before = (await window(hub, ayse.id, sessionId, 500)).items.filter(({ kind }) => kind === "result");
    await send(text);
    await until(
      async () =>
        (await window(hub, ayse.id, sessionId, 500)).items.filter(({ kind }) => kind === "result").length >
        before.length,
      `the end of ${text}`,
    );
    await ready(`rest after ${text}`);
  };
  const move = async (toolUseId: string, userId = ayse.id): Promise<string> => {
    const { body } = await op(hub, userId, "sessions.toBackground", { sessionId, toolUseId }, uuid());
    return body.ok ? "moved" : (body.err?.detail?.problem ?? body.err?.code ?? "?");
  };
  const rename = (title: string) => data(hub, ayse.id, "sessions.rename", { sessionId, title }, uuid());
  return { create, get, state, items, rows, mode, send, say, move, rename, ready, other: mert.id };
};

describe("what claude tells beside its answers", () => {
  test(
    "a typed /rename names the session, with a name or without one, and other turns leave the name alone",
    async () => {
      const { get, say, rename } = await start();
      await say("say hello");
      await say("/rename  Elma work");
      await until(async () => (await get()).title === "Elma work", "the typed name");
      await rename("My own name");
      await say("say again");
      expect((await get()).title).toBe("My own name");
      await say("/rename");
      await until(async () => (await get()).title === "named-by-claude", "the name Claude found");
    },
    LONG,
  );

  test(
    "after a handover the session keeps the other model, and a new session does not",
    async () => {
      const { create, state, rows, say } = await start();
      await say("handover");
      expect(await state()).toMatchObject({ model: "haiku", appliedModel: "claude-haiku-5-5" });
      expect((await rows()).flatMap((row) => (row.type === "assistant" ? [row.text] : []))).toEqual([
        "Here is the answer of the other model.",
      ]);
      expect((await create()).state?.model).toBeNull();
    },
    LONG,
  );

  test(
    "a message stopped by a rule and a compaction that fails say why, and the next message works",
    async () => {
      const { state, rows, say } = await start();
      await say("blocked No customer names here");
      expect((await rows()).map((row) => (row.type === "notice" ? row.data : row.type))).toEqual([
        "user",
        { reason: "No customer names here", kept: false },
      ]);
      expect((await state()).said).toBe("No customer names here");
      await say("/compact fail");
      await say("nocompact");
      const all = await rows();
      expect(all.filter((row) => row.type === "notice" && row.subtype === "compact_failed")).toHaveLength(2);
      expect(all.at(-1)?.type).toBe("result");
      expect((await state()).compacting).toBe(false);
    },
    LONG,
  );

  test(
    "running work is moved to the background once, by its owner only, and is told when it ends",
    async () => {
      const { state, rows, send, move, other } = await start();
      await send("long 400");
      const running = async () => {
        const row = (await rows()).findLast((entry) => entry.type === "tool");
        return row?.type === "tool" && row.task !== undefined ? row : null;
      };
      await until(async () => (await running()) !== null, "the running command");
      const toolUseId = (await running())?.toolUseId ?? "";
      expect(await move(toolUseId, other)).toBe("session_gone");
      expect(await move("toolu_unknown")).toBe("task_not_moved");
      expect((await state()).status).toBe("busy");
      expect(await move(toolUseId)).toBe("moved");
      await until(async () => (await state()).status === "background", "claude at rest with work behind it");
      expect((await state()).tasks).toHaveLength(1);
      expect((await running())?.task).toMatchObject({ background: true, status: "running" });
      expect(await move(toolUseId)).toBe("task_not_moved");
      await until(async () => (await state()).tasks.length === 0, "the end of the work", 10_000);
      expect((await rows()).some((row) => row.type === "notice" && row.subtype === "task_done")).toBe(true);
    },
    LONG,
  );

  test(
    "a message from another session shows before the turn it begins and inside the turn it meets",
    async () => {
      const { rows, say, ready } = await start();
      const kinds = async () => (await rows()).map(({ type }) => type);
      await say("peer Is the **build** green?");
      await until(async () => (await kinds()).filter((type) => type === "result").length === 2, "its turn");
      await ready("rest after the other session");
      expect(await kinds()).toEqual(["user", "assistant", "result", "peer", "assistant", "result"]);
      expect((await rows())[3]).toMatchObject({ from: "release notes", text: "Is the **build** green?" });
      await say("peernow And the docs?");
      expect((await kinds()).slice(6)).toEqual(["user", "tool", "peer", "assistant", "result"]);
    },
    LONG,
  );

  test(
    "a held message is told, comes when the mode changes, and is told as lost when it does not",
    async () => {
      const { rows, say, ready, mode } = await start();
      const held = async () =>
        (await rows()).flatMap((row) =>
          row.type === "notice" && row.subtype === "peer_held" ? [row.data] : [],
        );
      await say("held");
      await until(async () => (await held()).length === 1, "the notice");
      expect(await held()).toMatchObject([{ state: "held", modes: true, from: "release notes" }]);
      await mode("acceptEdits");
      await until(async () => (await rows()).some(({ type }) => type === "peer"), "the message");
      await until(async () => (await rows()).at(-1)?.type === "result", "its turn");
      await ready("rest after the held message");
      expect(await held()).toMatchObject([{ state: "released" }]);
      await say("held drop");
      await until(async () => (await held())[1] !== undefined, "the second notice");
      await until(async () => JSON.stringify(await held()).includes("dropped"), "its end");
    },
    LONG,
  );

  test(
    "a message to another session says whether it got through",
    async () => {
      const { rows, say } = await start();
      await say("send release_notes Is it green?");
      await say("sendfail docs Hello");
      const mails = (await rows()).flatMap((row) => (row.type === "tool" ? [row] : []));
      expect(mails.map(({ mail, result }) => [mail?.to, mail?.text, result?.isError])).toEqual([
        ["release notes", "Is it green?", false],
        ["docs", "Hello", true],
      ]);
    },
    LONG,
  );

  test(
    "the echo of what the hub sent is not kept, and an agent's report is no message of a session",
    async () => {
      const { items, rows, say, ready } = await start();
      await say("say hello");
      await say("/rename Elma");
      await say("bg 2");
      await until(async () => JSON.stringify(await rows()).includes("background task finished"), "its turn");
      await ready("rest after the report");
      expect((await rows()).filter(({ type }) => type === "peer")).toEqual([]);
      expect((await items()).filter(({ payload }) => payload.includes('"isReplay":true'))).toEqual([]);
    },
    LONG,
  );
});
