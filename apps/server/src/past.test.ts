import { afterEach, describe, expect, test } from "bun:test";
import { presentItems, type Row } from "@apex-hub/core-transcript";
import { projectOf } from "@apex-hub/machine-scripts";
import { stubTransport } from "@apex-hub/machine-ssh/testing";
import type { PastConversations, SessionStateWire } from "@apex-hub/protocol";
import { FLEET } from "@apex-hub/server-fleet";
import { JOURNAL } from "@apex-hub/server-journal";
import { SESSIONS } from "@apex-hub/server-sessions";
import { boot, cleanup, data, op, people, type SessionView, until, uuid, world } from "./test-support";

const LONG = 20_000;
const SHOP = "/home/dev/shop";
const HOUR = 3600;

afterEach(cleanup);

interface Talk {
  readonly id: string;
  readonly folder?: string;
  readonly startedIn?: string;
  readonly quietFor?: number;
  readonly title?: string;
  readonly turns: readonly (readonly [asked: string, answered: string | null])[];
}

const linesOf = ({ turns, startedIn, folder = SHOP }: Talk): object[] => {
  let parent: string | null = null;
  let at = Date.parse("2026-12-20T10:00:00.000Z");
  const line = (type: string, message: object): object => {
    const name = uuid();
    const made = {
      parentUuid: parent,
      isSidechain: false,
      type,
      message,
      uuid: name,
      timestamp: new Date(at).toISOString(),
      cwd: startedIn ?? folder,
    };
    parent = name;
    at += 60_000;
    return made;
  };
  return turns.flatMap(([asked, answered]) => [
    line("user", { role: "user", content: asked }),
    ...(answered === null
      ? []
      : [
          line("assistant", {
            id: `m-${at}`,
            role: "assistant",
            content: [{ type: "text", text: answered }],
            stop_reason: "end_turn",
          }),
        ]),
  ]);
};

const start = async () => {
  const w = await world();
  const hub = await boot(w);
  const { ayse, mert, ayseGrant, mertGrant } = await people(hub);
  const talks: Talk[] = [];
  let lost = false;
  const known = (id: string) => talks.find((talk) => talk.id === id);
  const project = ({ folder = SHOP }: Talk) => projectOf(folder);
  hub.service(FLEET).setConnector(() =>
    stubTransport({
      exec: async (command) => {
        const [, folder = ""] = / apex '([^']*)' '200' /.exec(command) ?? [];
        const here = folder === "~" ? "/home/dev" : folder;
        const names = talks.filter((talk) => here === "" || project(talk) === projectOf(here));
        const file = (talk: Talk) => `./${project(talk)}/${talk.id}.jsonl`;
        const stdout = [
          "/apex-past",
          ...(here === "/gone"
            ? ["missing"]
            : [
                `here ${here}`,
                "now 1000000",
                `count ${names.length}`,
                ...names.map((talk) => `${1_000_000 - (talk.quietFor ?? HOUR)} 2048 ${file(talk)}`),
                "/folders",
                ...names.map(
                  (talk) => `${file(talk)}:"cwd":${JSON.stringify(talk.startedIn ?? talk.folder ?? SHOP)}`,
                ),
                "/marks",
                ...names.flatMap((talk) => [
                  `==> ${file(talk)} <==`,
                  ...(talk.title === undefined
                    ? []
                    : [JSON.stringify({ type: "ai-title", aiTitle: talk.title })]),
                  JSON.stringify({ type: "last-prompt", lastPrompt: talk.turns.at(-1)?.[0] }),
                ]),
              ]),
          "",
          "/end",
          "",
        ].join("\n");
        return { code: 0, signal: null, lost: false, stdout, stderr: "" };
      },
      stream: async (whole, { onStdout }) => {
        const command = whole ?? "";
        const [, id = "", folder] = / apex '([^']*)' '\d+' '([^']*)'$/.exec(command) ?? [];
        const talk = known(id);
        const text = [
          "/apex-whole",
          ...(talk === undefined || project(talk) !== folder
            ? ["none"]
            : [
                `found ${talk.quietFor ?? HOUR} 2048`,
                ...linesOf(talk).map((line) => JSON.stringify(line)),
                ...(talk.title === undefined
                  ? []
                  : [JSON.stringify({ type: "ai-title", aiTitle: talk.title })]),
              ]),
          "",
          ...(lost ? [] : ["/end", ""]),
        ].join("\n");
        const bytes = new TextEncoder().encode(text);
        for (let at = 0; at < bytes.length; at += 777) {
          onStdout?.(bytes.subarray(at, at + 777));
        }
        const exit = { code: lost ? null : 0, signal: null, lost };
        return {
          done: Promise.resolve(exit),
          write: async () => undefined,
          end: () => undefined,
          signal: () => undefined,
          kill: async () => exit,
          resize: () => undefined,
        };
      },
    }),
  );
  const list = (folder?: string, userId = ayse.id, grantId = ayseGrant.id) =>
    data<PastConversations>(hub, userId, "sessions.past", {
      grantId,
      ...(folder === undefined ? {} : { folder }),
    });
  const bring = (id: string, folder = SHOP) =>
    data<SessionView & { cwd: string; createdAt: number; updatedAt: number }>(
      hub,
      ayse.id,
      "sessions.bring",
      { grantId: ayseGrant.id, folder, id },
      uuid(),
    );
  const refused = async (id: string, folder = SHOP, userId = ayse.id, grantId = ayseGrant.id) => {
    const { body } = await op(hub, userId, "sessions.bring", { grantId, folder, id }, uuid());
    return body.ok ? "brought" : (body.err?.detail?.problem ?? body.err?.code);
  };
  const rows = async (id: string): Promise<Row[]> =>
    presentItems(await hub.service(JOURNAL).after(id, 0, 500));
  const state = async (sessionId: string) =>
    (await data<{ state: SessionStateWire }>(hub, ayse.id, "sessions.get", { sessionId })).state;
  const say = async (sessionId: string, text: string) => {
    await data(hub, ayse.id, "sessions.send", { sessionId, text }, uuid());
  };
  return {
    w,
    hub,
    ayse,
    mert,
    ayseGrant,
    mertGrant,
    talks,
    list,
    bring,
    refused,
    rows,
    state,
    say,
    lose: () => {
      lost = true;
    },
  };
};

const said = (rows: readonly Row[]): string[] =>
  rows.flatMap((row) => (row.type === "user" || row.type === "assistant" ? [row.text] : []));

const greeting = (id: string, more: Partial<Talk> = {}): Talk => ({
  id,
  turns: [
    ["first question", "first answer"],
    ["second question", "second answer"],
  ],
  ...more,
});

describe("a conversation that began outside the hub", () => {
  test(
    "comes into the hub with its messages and goes on under the same name",
    async () => {
      const t = await start();
      const id = uuid();
      t.talks.push(greeting(id, { title: "Shop prices" }));
      const { conversations } = await t.list(SHOP);
      expect(conversations).toMatchObject([
        {
          id,
          title: "Shop prices",
          asked: "second question",
          folder: SHOP,
          startedIn: null,
          sessionId: null,
        },
      ]);
      const session = await t.bring(id);
      expect(session).toMatchObject({
        title: "Shop prices",
        cwd: SHOP,
        createdAt: Date.parse("2026-12-20T10:00:00.000Z"),
        updatedAt: Date.parse("2026-12-20T10:03:00.000Z"),
        archived: false,
        readOnly: false,
      });
      const rows = await t.rows(session.id);
      expect(rows[0]).toMatchObject({ type: "notice", subtype: "brought" });
      expect(said(rows)).toEqual(["first question", "first answer", "second question", "second answer"]);
      expect(await t.state(session.id)).toMatchObject({
        asked: "second question",
        said: "second answer",
        lastActivityAt: Date.parse("2026-12-20T10:03:00.000Z"),
      });
      const { headSeq, readSeq, contentSeq } = await t.state(session.id);
      expect([readSeq, contentSeq]).toEqual([headSeq, headSeq]);
      t.w.machine.transcripts.set(id, [uuid()]);
      await t.say(session.id, "say on");
      await until(async () => said(await t.rows(session.id)).at(-1) === "on", "the answer");
      const argv = [...t.w.machine.specs.values()].at(-1)?.argv ?? [];
      expect(argv.slice(argv.indexOf("--resume"), argv.indexOf("--resume") + 2)).toEqual(["--resume", id]);
    },
    LONG,
  );

  test(
    "is not brought twice, and the list says that it is here",
    async () => {
      const t = await start();
      const id = uuid();
      t.talks.push(greeting(id));
      const [first, second] = await Promise.all([t.bring(id), t.bring(id)]);
      expect(second.id).toBe(first.id);
      expect(first.title).toBe("first question");
      expect((await t.list(SHOP)).conversations).toMatchObject([{ id, sessionId: first.id }]);
      expect(await data<SessionView[]>(t.hub, t.ayse.id, "sessions.list", {})).toHaveLength(1);
      await data(t.hub, t.ayse.id, "sessions.delete", { sessionId: first.id }, uuid());
      expect((await t.list(SHOP)).conversations).toMatchObject([{ id, sessionId: null }]);
      expect((await t.bring(id)).id).not.toBe(first.id);
    },
    LONG,
  );

  test(
    "never goes on as an empty one when claude has forgotten it",
    async () => {
      const t = await start();
      const id = uuid();
      t.talks.push(greeting(id));
      const session = await t.bring(id);
      t.w.machine.transcripts.set(id, []);
      await t.say(session.id, "say on");
      const gone = async () =>
        (await t.hub.service(JOURNAL).after(session.id, 0, 500)).some(({ payload }) =>
          payload.includes('"conversation_gone"'),
        );
      await until(gone, "the word that it is gone");
      expect(t.hub.service(SESSIONS).peek(session.id)?.claudeSessionId).toBe(id);
    },
    LONG,
  );

  test(
    "is found in every folder, except where its folder is not known",
    async () => {
      const t = await start();
      const [here, there, moved] = [uuid(), uuid(), uuid()];
      t.talks.push(
        greeting(here),
        greeting(there, { folder: "/home/dev/api" }),
        greeting(moved, { startedIn: "/home/dev/old" }),
      );
      const all = await t.list();
      expect(all.conversations.map(({ id, folder }) => [id, folder])).toEqual([
        [here, SHOP],
        [there, "/home/dev/api"],
      ]);
      expect(all.lost).toBe(1);
      const own = await t.list(SHOP);
      expect(own.conversations.map(({ id, startedIn }) => [id, startedIn])).toEqual([
        [here, null],
        [moved, "/home/dev/old"],
      ]);
      expect(await t.bring(moved)).toMatchObject({ cwd: SHOP });
    },
    LONG,
  );

  test(
    "stays out when nobody wrote, when it runs elsewhere, or when the machine is lost on the way",
    async () => {
      const t = await start();
      const [empty, fresh, half, fine] = [uuid(), uuid(), uuid(), uuid()];
      t.talks.push(
        { id: empty, turns: [] },
        { id: fresh, turns: [["still asked", null]], quietFor: 5 },
        {
          id: half,
          turns: [
            ["one", "two"],
            ["still asked", null],
          ],
          quietFor: 5,
        },
        greeting(fine),
      );
      expect(await t.refused(empty)).toBe("record_empty");
      expect(await t.refused(fresh)).toBe("outside_busy");
      expect(await t.refused(uuid())).toBe("record_gone");
      expect(await t.refused(fine, "/home/dev/api")).toBe("record_gone");
      expect(await t.refused(fine, "shop")).toBe("bad_input");
      const session = await t.bring(half);
      expect(said(await t.rows(session.id))).toEqual(["one", "two"]);
      t.lose();
      expect(await t.refused(fine)).toBe("machine_lost");
      expect(await data<SessionView[]>(t.hub, t.ayse.id, "sessions.list", {})).toHaveLength(1);
      expect(t.hub.db.query("SELECT count(*) AS n FROM session_copies").get()).toEqual({ n: 0 });
    },
    LONG,
  );

  test(
    "is only for the person whose machine access it is",
    async () => {
      const t = await start();
      const id = uuid();
      t.talks.push(greeting(id));
      const other = await op(t.hub, t.mert.id, "sessions.past", { grantId: t.ayseGrant.id });
      expect(other.body.err?.detail?.problem).toBe("access_gone");
      expect(await t.refused(id, SHOP, t.mert.id)).toBe("access_gone");
      await t.bring(id);
      expect((await t.list(SHOP, t.mert.id, t.mertGrant.id)).conversations).toMatchObject([
        { id, sessionId: null },
      ]);
      expect(await t.refused(id, SHOP, t.mert.id, t.mertGrant.id)).toBe("record_taken");
      const gone = await op(t.hub, t.ayse.id, "sessions.past", { grantId: t.ayseGrant.id, folder: "/gone" });
      expect(gone.body.err?.detail?.problem).toBe("folder_gone");
    },
    LONG,
  );

  test(
    "leaves tokens behind",
    async () => {
      const t = await start();
      const id = uuid();
      const token = `sk-ant-oat01-${"Ab3".repeat(30)}`;
      t.talks.push({ id, turns: [[`use ${token}`, `it is ${token}`]] });
      const session = await t.bring(id);
      expect(JSON.stringify([session, await t.rows(session.id), await t.state(session.id)])).not.toContain(
        token,
      );
      expect(Buffer.from(t.hub.db.serialize()).includes(token)).toBe(false);
    },
    LONG,
  );
});
