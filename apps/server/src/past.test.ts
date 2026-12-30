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
  readonly alsoIn?: Readonly<Record<string, "newest" | "older">>;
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
  const checked: string[] = [];
  const known = (id: string) => talks.find((talk) => talk.id === id);
  const project = ({ folder = SHOP }: Talk) => projectOf(folder);
  hub.service(FLEET).setConnector(() =>
    stubTransport({
      exec: async (command) => {
        const [, folder = ""] = / apex '([^']*)' '200' /.exec(command) ?? [];
        const here = folder === "~" ? "/home/dev" : folder;
        const [, asked = "", place = ""] = / apex '([0-9a-f-]{36})' '(-[^']*)'$/.exec(command) ?? [];
        if (asked !== "") {
          const talk = known(asked);
          const found =
            talk === undefined
              ? "none"
              : project(talk) === place
                ? "newest"
                : (talk.alsoIn?.[place] ?? "none");
          checked.push(place);
          return { code: 0, signal: null, lost: false, stdout: `\n/apex-place ${found}\n`, stderr: "" };
        }
        const isIn = (talk: Talk, name: string) =>
          project(talk) === name || talk.alsoIn?.[name] !== undefined;
        const names = talks.filter((talk) => here === "" || isIn(talk, projectOf(here)));
        const file = (talk: Talk) => `./${here === "" ? project(talk) : projectOf(here)}/${talk.id}.jsonl`;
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
  const move = async (
    id: string,
    folder: string,
    opId = uuid(),
    userId = ayse.id,
    grantId = ayseGrant.id,
  ) => {
    const { body } = await op(hub, userId, "sessions.bring", { grantId, folder, id, move: true }, opId);
    return body.ok
      ? (body.data as SessionView & { cwd: string })
      : (body.err?.detail?.problem ?? body.err?.code ?? "refused");
  };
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
    move,
    checked,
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

  const TRAIN = "/home/dev/train";
  const alsoIn = (state: "newest" | "older") => ({ alsoIn: { [projectOf(TRAIN)]: state } });

  test(
    "moves to the folder its record was put in, and claude goes on there with the same one",
    async () => {
      const t = await start();
      const id = uuid();
      t.talks.push(greeting(id, alsoIn("newest")));
      const session = await t.bring(id);
      t.w.machine.transcripts.set(id, [uuid()]);
      await t.say(session.id, "say one");
      await until(async () => said(await t.rows(session.id)).at(-1) === "one", "the first answer");
      await until(async () => (await t.state(session.id)).status === "ready", "the rest");
      expect((await t.list(SHOP)).conversations).toMatchObject([{ sessionId: session.id, elsewhere: null }]);
      expect((await t.list(TRAIN)).conversations).toMatchObject([
        { id, folder: TRAIN, sessionId: session.id, elsewhere: SHOP },
      ]);
      expect((await t.list()).conversations).toMatchObject([{ folder: SHOP, elsewhere: null }]);
      expect(await t.bring(id, TRAIN)).toMatchObject({ id: session.id, cwd: SHOP });
      const opId = uuid();
      expect(await t.move(id, TRAIN, opId)).toMatchObject({ id: session.id, cwd: TRAIN });
      expect(await t.move(id, TRAIN, opId)).toMatchObject({ id: session.id, cwd: TRAIN });
      expect(await t.move(id, TRAIN)).toMatchObject({ id: session.id, cwd: TRAIN });
      expect(t.checked).toEqual([projectOf(TRAIN)]);
      expect([...t.w.machine.runs.values()].filter(({ exitCode }) => exitCode === null)).toHaveLength(0);
      expect((await t.list(TRAIN)).conversations).toMatchObject([{ elsewhere: null }]);
      expect(await data<SessionView[]>(t.hub, t.ayse.id, "sessions.list", {})).toHaveLength(1);
      await t.say(session.id, "say two");
      await until(
        async () => said(await t.rows(session.id)).at(-1) === "two",
        "the answer in the new folder",
      );
      const spec = [...t.w.machine.specs.values()].at(-1);
      expect([spec?.cwd, spec?.argv.includes("--resume"), spec?.argv.includes(id)]).toEqual([
        TRAIN,
        true,
        true,
      ]);
      expect(said(await t.rows(session.id)).slice(0, 2)).toEqual(["first question", "first answer"]);
    },
    LONG,
  );

  test(
    "stays where it is when the record there is missing or older, when claude works, and when it is archived",
    async () => {
      const t = await start();
      const [plain, older, busy, kept] = [uuid(), uuid(), uuid(), uuid()];
      t.talks.push(
        greeting(plain),
        greeting(older, alsoIn("older")),
        greeting(busy, alsoIn("newest")),
        greeting(kept, alsoIn("newest")),
      );
      const sessions = new Map<string, string>();
      for (const id of [plain, older, busy, kept]) {
        sessions.set(id, (await t.bring(id)).id);
        t.w.machine.transcripts.set(id, [uuid()]);
      }
      expect(await t.move(plain, TRAIN)).toBe("record_gone");
      expect(await t.move(older, TRAIN)).toBe("record_older");
      const working = sessions.get(busy) ?? "";
      await t.say(working, "slow 60000");
      await until(async () => (await t.state(working)).status === "busy", "claude at work");
      expect(await t.move(busy, TRAIN)).toBe("outside_busy");
      await data(
        t.hub,
        t.ayse.id,
        "sessions.archive",
        { sessionId: sessions.get(kept), archived: true },
        uuid(),
      );
      const listed = (await t.list(TRAIN)).conversations.map(({ id, elsewhere }) => [id, elsewhere]);
      expect(listed).toContainEqual([kept, null]);
      expect(listed).toContainEqual([busy, SHOP]);
      expect(await t.move(kept, TRAIN)).toMatchObject({ cwd: SHOP, archived: true });
      for (const id of [plain, older, busy, kept]) {
        expect(t.hub.service(SESSIONS).peek(sessions.get(id) ?? "")?.cwd).toBe(SHOP);
      }
    },
    LONG,
  );

  test(
    "is not moved by another person, nor to the folder it is already in under another name",
    async () => {
      const t = await start();
      const [theirs, home] = [uuid(), uuid()];
      t.talks.push(greeting(theirs, alsoIn("newest")), greeting(home));
      await t.bring(theirs);
      expect(await t.move(theirs, TRAIN, uuid(), t.mert.id, t.mertGrant.id)).toBe("record_taken");
      const session = await t.bring(home);
      t.hub.db.run("UPDATE sessions SET cwd = '~/shop' WHERE id = ?", [session.id]);
      expect((await t.list(SHOP)).conversations).toContainEqual(
        expect.objectContaining({ id: home, elsewhere: null }),
      );
      expect(await t.move(home, SHOP)).toMatchObject({ cwd: "~/shop" });
      expect(t.checked).toEqual([]);
    },
    LONG,
  );
});
