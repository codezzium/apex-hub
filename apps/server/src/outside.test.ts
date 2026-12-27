import { afterEach, describe, expect, test } from "bun:test";
import { presentItems, type Row } from "@apex-hub/core-transcript";
import { stubTransport } from "@apex-hub/machine-ssh/testing";
import type { OutsideTaken, SessionStateWire } from "@apex-hub/protocol";
import { FLEET } from "@apex-hub/server-fleet";
import { type EventRow, JOURNAL } from "@apex-hub/server-journal";
import { manualClock } from "@apex-hub/server-kernel";
import { RUNS } from "@apex-hub/server-runs";
import { boot, cleanup, data, op, people, type SessionView, until, uuid, world } from "./test-support";

const LONG = 20_000;

afterEach(cleanup);

const start = async () => {
  const w = await world();
  const clock = manualClock(Date.now());
  const hub = await boot(w, {}, clock);
  const { ayse, mert, ayseGrant } = await people(hub);
  const { id: sessionId } = await data<SessionView>(
    hub,
    ayse.id,
    "sessions.create",
    { grantId: ayseGrant.id, cwd: "~" },
    uuid(),
  );
  const journal = hub.service(JOURNAL);
  const items = (id = sessionId) => journal.after(id, 0, 500);
  const rows = async (id = sessionId): Promise<Row[]> => presentItems(await items(id));
  const state = async () =>
    (await data<{ state: SessionStateWire }>(hub, ayse.id, "sessions.get", { sessionId })).state;
  const results = async () => (await items()).filter(({ kind }) => kind === "result").length;
  const say = async (text: string) => {
    const before = await results();
    await data(hub, ayse.id, "sessions.send", { sessionId, text }, uuid());
    await until(async () => (await results()) > before, `the end of ${text}`);
    await until(async () => (await state()).status === "ready", `rest after ${text}`);
  };
  const extra: object[] = [];
  const asked: string[] = [];
  let shape: (line: string) => string = (line) => line;
  let quietFor = 0;
  const known = (row: EventRow): object[] => {
    const json = JSON.parse(row.payload);
    const name = row.opId ?? json.uuid;
    return row.kind === "user_input" || row.kind === "assistant" || row.kind === "user"
      ? [{ type: row.kind === "assistant" ? "assistant" : "user", message: json.message, uuid: name }]
      : [];
  };
  const own = (await items()).length;
  expect(own).toBe(0);
  let written: object[] = [];
  const keep = async () => {
    written = (await items())
      .filter(({ stream, kind }) => stream !== "hub" || kind === "user_input")
      .flatMap(known);
  };
  hub.service(FLEET).setConnector(() =>
    stubTransport({
      exec: async (command) => {
        if (!command.includes("apex-record")) {
          return { code: 0, signal: null, lost: false, stdout: "", stderr: "" };
        }
        let parent: unknown = null;
        const lines = [...written, ...extra].map((entry) => {
          const line = {
            parentUuid: parent,
            isSidechain: false,
            timestamp: new Date().toISOString(),
            ...entry,
          };
          parent = Reflect.get(entry, "uuid");
          return shape(JSON.stringify(line));
        });
        const text = lines.join("\n");
        const stamp = `${written.length + extra.length}-1`;
        asked.push(
          command.includes(` '${stamp}' `) ? "same" : command.includes("'262144'") ? "end" : "whole",
        );
        const stdout = `/apex-record\nfound ${quietFor} ${stamp}\n${asked.at(-1) === "same" ? "" : text}\n/end\n`;
        return { code: 0, signal: null, lost: false, stdout, stderr: "" };
      },
    }),
  );
  const outside = (text: string, reply: string | null) => {
    const name = uuid();
    extra.push({ type: "user", message: { role: "user", content: text }, uuid: name });
    if (reply !== null) {
      extra.push({
        type: "assistant",
        uuid: uuid(),
        message: {
          id: `m-${name}`,
          role: "assistant",
          content: [{ type: "text", text: reply }],
          stop_reason: "end_turn",
        },
      });
    }
    return name;
  };
  const take = () => data<OutsideTaken>(hub, ayse.id, "sessions.takeOutside", { sessionId }, uuid());
  const refused = async (userId = ayse.id) => {
    const { body } = await op(hub, userId, "sessions.takeOutside", { sessionId }, uuid());
    return body.ok ? "taken" : (body.err?.detail?.problem ?? body.err?.code);
  };
  return {
    asked,
    clock,
    w,
    hub,
    ayse,
    other: mert.id,
    sessionId,
    items,
    rows,
    state,
    say,
    keep,
    outside,
    take,
    refused,
    reshape: (change: (line: string) => string) => {
      shape = change;
    },
    leave: () => {
      quietFor = 3600;
    },
  };
};

const said = (rows: readonly Row[]): string[] =>
  rows.flatMap((row) => (row.type === "user" || row.type === "assistant" ? [row.text] : []));

describe("a conversation that went on outside the hub", () => {
  test(
    "its messages come in once, a resting claude is closed, and the next message knows them all",
    async () => {
      const t = await start();
      expect(await t.take()).toEqual({ messages: 0, working: false, older: false, apart: 0 });
      await t.say("say hello");
      await t.keep();
      expect(await t.take()).toEqual({ messages: 0, working: false, older: false, apart: 0 });
      expect(t.hub.service(RUNS).isLive(t.sessionId)).toBe(true);
      t.outside("written in a terminal", "answered in a terminal");
      expect(await t.take()).toEqual({ messages: 2, working: false, older: false, apart: 0 });
      expect(t.hub.service(RUNS).isLive(t.sessionId)).toBe(false);
      const rows = await t.rows();
      expect(said(rows).slice(-2)).toEqual(["written in a terminal", "answered in a terminal"]);
      expect(rows.flatMap((row) => (row.type === "notice" ? [row.subtype] : []))).toEqual(["outside"]);
      expect(rows.at(-1)).toMatchObject({ type: "result", ok: true, answer: "answered in a terminal" });
      const state = await t.state();
      expect(state).toMatchObject({ status: "stopped", said: "answered in a terminal" });
      expect(state.headSeq).toBe((await t.items()).at(-1)?.seq ?? 0);
      expect(await t.take()).toEqual({ messages: 0, working: false, older: false, apart: 0 });
      await t.say("say again");
      expect([...t.w.machine.specs.values()].at(-1)?.argv).toContain("--resume");
    },
    LONG,
  );

  test(
    "a copy made after them holds them, and nothing comes back as unread",
    async () => {
      const t = await start();
      await t.say("say hello");
      await t.keep();
      t.outside("written in a terminal", "answered in a terminal");
      await t.take();
      const copy = await data<{ session: SessionView; text: string | null }>(
        t.hub,
        t.ayse.id,
        "sessions.fork",
        { sessionId: t.sessionId, title: "copy" },
        uuid(),
      );
      expect(copy.text).toBeNull();
      expect(said(await t.rows(copy.session.id)).slice(-2)).toEqual([
        "written in a terminal",
        "answered in a terminal",
      ]);
    },
    LONG,
  );

  test(
    "nothing is touched while claude works here, while it works outside, or for another person",
    async () => {
      const t = await start();
      await t.say("say hello");
      await t.keep();
      t.outside("still running", null);
      expect(await t.take()).toEqual({ messages: 0, working: true, older: false, apart: 0 });
      expect(t.hub.service(RUNS).isLive(t.sessionId)).toBe(true);
      expect(await t.refused(t.other)).toBe("session_gone");
      const stranger = await op(t.hub, t.other, "sessions.lookOutside", { sessionId: t.sessionId });
      expect(stranger.body.err?.detail?.problem).toBe("session_gone");
      await data(t.hub, t.ayse.id, "sessions.send", { sessionId: t.sessionId, text: "slow 60" }, uuid());
      await until(async () => (await t.state()).status === "busy", "claude at work");
      expect(await t.refused()).toBe("outside_busy");
      await data(t.hub, t.ayse.id, "sessions.interrupt", { sessionId: t.sessionId }, uuid());
      await until(async () => (await t.state()).status === "ready", "rest");
      expect(said(await t.rows())).not.toContain("still running");
    },
    LONG,
  );

  test(
    "a turn that was left unfinished outside comes in after a while",
    async () => {
      const t = await start();
      await t.say("say hello");
      await t.keep();
      t.outside("never answered", null);
      t.leave();
      expect(await t.take()).toEqual({ messages: 1, working: false, older: false, apart: 0 });
      expect(said(await t.rows()).at(-1)).toBe("never answered");
    },
    LONG,
  );

  test(
    "a record the hub cannot read is not called a record without news",
    async () => {
      const t = await start();
      await t.say("say hello");
      await t.keep();
      t.outside("written in a terminal", "answered in a terminal");
      t.reshape((line) => line.replace('"uuid"', '"id"'));
      expect(await t.refused()).toBe("record_unread");
      expect(t.hub.service(RUNS).isLive(t.sessionId)).toBe(true);
    },
    LONG,
  );

  test(
    "a token in the record is not kept",
    async () => {
      const t = await start();
      await t.say("say hello");
      await t.keep();
      const token = `sk-ant-oat01-${"Ab3".repeat(30)}`;
      t.outside(`use ${token}`, "no");
      await t.take();
      expect(JSON.stringify(await t.items())).not.toContain(token);
    },
    LONG,
  );

  test(
    "opening a session says that it went on outside, cheaply, and a message or the taking ends the word",
    async () => {
      const t = await start();
      await t.say("say hello");
      await t.keep();
      const open = () => data(t.hub, t.ayse.id, "sessions.lookOutside", { sessionId: t.sessionId });
      const seen = async () => (await t.state()).outside;
      await open();
      await until(async () => t.asked.length === 1, "the first look");
      await Bun.sleep(50);
      expect([t.asked, await seen()]).toEqual([["end"], undefined]);
      t.clock.advance(1000);
      await open();
      await Bun.sleep(50);
      expect(t.asked).toEqual(["end"]);
      t.clock.advance(5000);
      await open();
      await until(async () => t.asked.length === 2, "the second look");
      expect(t.asked).toEqual(["end", "same"]);
      t.outside("written in a terminal", "answered in a terminal");
      t.clock.advance(5000);
      await open();
      await until(async () => (await seen()) !== undefined, "the word about it");
      expect(await seen()).toEqual({ messages: 2, working: false });
      expect(t.asked).toEqual(["end", "same", "end", "whole"]);
      expect(said(await t.rows())).not.toContain("written in a terminal");
      expect(t.hub.service(RUNS).isLive(t.sessionId)).toBe(true);
      await t.take();
      expect(await seen()).toBeUndefined();
      t.outside("once more", null);
      t.clock.advance(5000);
      await open();
      await until(async () => (await seen()) !== undefined, "the word about work outside");
      expect(await seen()).toEqual({ messages: 0, working: true });
      await t.say("say on");
      expect(await seen()).toBeUndefined();
    },
    LONG,
  );
});
