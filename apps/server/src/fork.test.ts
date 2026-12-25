import { afterEach, describe, expect, test } from "bun:test";
import { presentItems } from "@apex-hub/core-transcript";
import { type Forked, filePath, sentFilesOf, uploadPath } from "@apex-hub/protocol";
import { FileMachine } from "@apex-hub/server-attachments/testing";
import { FLEET } from "@apex-hub/server-fleet";
import { JOURNAL } from "@apex-hub/server-journal";
import { SESSIONS } from "@apex-hub/server-sessions";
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

const LONG = 20_000;

afterEach(cleanup);

const start = async (prepare?: (hub: Hub) => void) => {
  const w = await world();
  const hub = await boot(w, {}, undefined, prepare);
  const { ayse, ayseGrant, mert } = await people(hub);
  const { id } = await data<SessionView>(
    hub,
    ayse.id,
    "sessions.create",
    { grantId: ayseGrant.id, cwd: "/srv/shop", permissionMode: "plan", effort: "high" },
    uuid(),
  );
  return { w, hub, owner: ayse.id, other: mert.id, grant: ayseGrant.id, id };
};

const items = async (hub: Hub, owner: string, id: string) => (await window(hub, owner, id, 500)).items;
const stateOf = async (hub: Hub, owner: string, id: string) =>
  (await data<SessionView>(hub, owner, "sessions.get", { sessionId: id })).state;
const act = (hub: Hub, owner: string, name: string, sessionId: string) =>
  data(hub, owner, `sessions.${name}`, { sessionId }, uuid());

const send = async (hub: Hub, owner: string, id: string, text: string, files: string[] = []) => {
  const messageId = uuid();
  await data(hub, owner, "sessions.send", { sessionId: id, text, files }, messageId);
  return messageId;
};

const say = async (hub: Hub, owner: string, id: string, text: string, files?: string[]): Promise<string> => {
  const ended = async () => (await items(hub, owner, id)).filter(({ kind }) => kind === "result").length;
  const before = await ended();
  const messageId = await send(hub, owner, id, text, files);
  await until(async () => (await ended()) > before, `the answer to ${text}`);
  return messageId;
};

const fork = (hub: Hub, owner: string, sessionId: string, messageId?: string, after?: number) =>
  data<Forked>(
    hub,
    owner,
    "sessions.fork",
    {
      sessionId,
      title: "Shop (fork)",
      ...(messageId === undefined ? {} : { messageId }),
      ...(after === undefined ? {} : { after }),
    },
    uuid(),
  );

const problemOf = async (hub: Hub, owner: string, args: object): Promise<string | undefined> =>
  (await op(hub, owner, "sessions.fork", { title: "x", ...args }, uuid())).body.err?.detail?.problem;

const after = (argv: readonly string[] | undefined, flag: string): string | undefined =>
  argv?.includes(flag) === true ? argv[argv.indexOf(flag) + 1] : undefined;

const lastStart = ({ machine }: World) => {
  const { argv, history } = [...machine.specs].findLast(([runId]) => !runId.startsWith("p_"))?.[1] ?? {};
  return {
    history,
    own: after(argv, "--session-id"),
    resume: after(argv, "--resume"),
    forks: argv?.includes("--fork-session"),
  };
};

const uuidOf = ({ payload }: { readonly payload: string }): string => JSON.parse(payload).uuid;

const shownIn = async (hub: Hub, id: string) =>
  presentItems(await hub.service(JOURNAL).after(id, 0, 500)).flatMap((row) =>
    row.type === "user" || row.type === "assistant"
      ? [`${row.type}: ${row.text}${row.type === "user" && row.state !== undefined ? ` (${row.state})` : ""}`]
      : [],
  );

describe("a copy of a session", () => {
  test(
    "from an answer holds that answer too, gives no text back, and Claude goes on after it",
    async () => {
      const { w, hub, owner, id } = await start();
      await say(hub, owner, id, "say one");
      const ended = (await items(hub, owner, id)).findLast(({ kind }) => kind === "result")?.seq;
      await say(hub, owner, id, "say two");
      const forked = await fork(hub, owner, id, undefined, ended);
      expect(forked.text).toBeNull();
      expect(await shownIn(hub, forked.session.id)).toEqual(["user: say one", "assistant: one"]);
      await say(hub, owner, forked.session.id, "say three");
      const answered = (await items(hub, owner, id)).find(({ kind }) => kind === "assistant");
      expect(lastStart(w).history?.points).toContain(answered === undefined ? "?" : uuidOf(answered));
      const whole = await fork(hub, owner, id, undefined, 1_000_000);
      expect(await shownIn(hub, whole.session.id)).toContain("assistant: two");
    },
    LONG,
  );

  test(
    "from a message holds what came before it, gives the message back, and goes on from there",
    async () => {
      const { w, hub, owner, id } = await start();
      await say(hub, owner, id, "say one");
      const second = await say(hub, owner, id, "say two");
      const parent = await items(hub, owner, id);
      const original = lastStart(w).own ?? "?";
      const forked = await fork(hub, owner, id, second);
      expect(forked.text).toBe("say two");
      expect(forked.session).toMatchObject({ title: "Shop (fork)", cwd: "/srv/shop" });
      expect(forked.session.state).toMatchObject({
        permissionMode: "plan",
        effort: "high",
        asked: "say one",
        said: "one",
        status: "ready",
      });
      const copy = await items(hub, owner, forked.session.id);
      const before = parent.slice(
        0,
        parent.findIndex(({ opId }) => opId === second),
      );
      const answered = before.findLastIndex(({ kind }) => kind === "assistant");
      const taken = before.filter(({ kind }, index) => index <= answered || kind !== "command_lifecycle");
      expect(copy.slice(0, -1).map(({ ts, kind, opId, payload }) => [ts, kind, opId, payload])).toEqual(
        taken.map(({ ts, kind, opId, payload }) => [ts, kind, opId, payload]),
      );
      expect(copy.at(-1)).toMatchObject({ kind: "notice", subtype: "forked", visible: true });
      expect(JSON.parse(copy.at(-1)?.payload ?? "{}").files).toBeUndefined();
      expect(forked.session.state?.headSeq).toBe(copy.length);
      await say(hub, owner, forked.session.id, "say other");
      const answer = taken.findLast(({ kind }) => kind === "assistant");
      const { own, ...started } = lastStart(w);
      expect(started).toEqual({
        history: { transcripts: [original], points: [answer === undefined ? "?" : uuidOf(answer)] },
        resume: undefined,
        forks: true,
      });
      expect(own).not.toBe(original);
      expect(textsOf(await items(hub, owner, forked.session.id))).toEqual(["one", "other"]);
      expect(textsOf(await items(hub, owner, id))).toEqual(["one", "two"]);
      await act(hub, owner, "stop", forked.session.id);
      await say(hub, owner, forked.session.id, "say again");
      expect(lastStart(w)).toMatchObject({ history: undefined, resume: own, forks: false });
    },
    LONG,
  );

  test(
    "of a whole session stays at the moment it was made, whatever happens in the original later",
    async () => {
      const { w, hub, owner, id } = await start();
      await say(hub, owner, id, "say one");
      await say(hub, owner, id, "say two");
      const last = (await items(hub, owner, id)).findLast(({ kind }) => kind === "assistant");
      const whole = await fork(hub, owner, id);
      expect(whole.text).toBeNull();
      await say(hub, owner, id, "say three");
      await say(hub, owner, whole.session.id, "say other");
      expect(lastStart(w).history?.points[0]).toBe(last === undefined ? "?" : uuidOf(last));
      expect(textsOf(await items(hub, owner, whole.session.id))).toEqual(["one", "two", "other"]);
    },
    LONG,
  );

  test(
    "of a copy finds its history in the copy or, for older parts, in the original",
    async () => {
      const { w, hub, owner, id } = await start();
      await say(hub, owner, id, "say one");
      const second = await say(hub, owner, id, "say two");
      const original = lastStart(w).own ?? "?";
      const early = (await fork(hub, owner, id, second)).session.id;
      const untouched = (await fork(hub, owner, early)).session.id;
      await say(hub, owner, untouched, "say on");
      expect(lastStart(w).history?.transcripts).toEqual([original]);
      const own = lastStart(w).own ?? "?";
      const third = (await fork(hub, owner, untouched)).session.id;
      w.machine.transcripts.set(own, []);
      await say(hub, owner, third, "say more");
      expect(lastStart(w).history?.transcripts).toEqual([own, original]);
      expect(textsOf(await items(hub, owner, third))).toEqual(["one", "on", "more"]);
    },
    LONG,
  );

  test(
    "shows exactly what Claude knows in it: a stopped question stays, a message nobody read comes back",
    async () => {
      const { w, hub, owner, id } = await start();
      await say(hub, owner, id, "say one");
      await send(hub, owner, id, "slow 400");
      await until(async () => (await stateOf(hub, owner, id))?.status === "busy", "the work");
      await Bun.sleep(50);
      await act(hub, owner, "interrupt", id);
      await until(async () => (await stateOf(hub, owner, id))?.status === "ready", "the stop");
      const third = await say(hub, owner, id, "say three");
      const parent = await items(hub, owner, id);
      const before = parent.slice(
        0,
        parent.findIndex(({ opId }) => opId === third),
      );
      const mark = before.findLast(({ kind }) => kind === "assistant" || kind === "user");
      const copy = (await fork(hub, owner, id, third)).session.id;
      await say(hub, owner, copy, "say other");
      expect(lastStart(w).history?.points[0]).toBe(mark === undefined ? "?" : uuidOf(mark));
      await act(hub, owner, "stop", id);
      w.machine.failStarts = 1;
      await send(hub, owner, id, "say deploy it");
      await until(async () => (await stateOf(hub, owner, id))?.status === "message_waiting", "the wait");
      const waiting = await fork(hub, owner, id);
      expect(waiting.text).toBe("say deploy it");
      expect(waiting.session.state?.asked).toBe("say three");
      expect(await shownIn(hub, waiting.session.id)).not.toContain("user: say deploy it");
    },
    LONG,
  );

  const script = async (hub: Hub, w: World, owner: string, id: string) => {
    await say(hub, owner, id, "say zero");
    const [runId, run] = [...w.machine.runs].findLast(([name]) => !name.startsWith("p_")) ?? [];
    if (runId === undefined || run === undefined) {
      throw new Error("no run");
    }
    run.fake.input = () => undefined;
    const emit = async (line: object): Promise<string> => {
      const lineId = uuid();
      run.emit({ ...line, uuid: lineId, session_id: "x" });
      await until(
        async () => (await items(hub, owner, id)).some(({ payload }) => payload.includes(lineId)),
        "the line",
      );
      return lineId;
    };
    const move = (message: string, state: string) =>
      emit({ type: "command_lifecycle", command_uuid: message, state });
    const speak = (type: "assistant" | "user", content: object) =>
      emit({ type, message: { role: type, content: [content] }, parent_tool_use_id: null });
    return {
      move,
      speak,
      end: () => emit({ type: "result", subtype: "success", is_error: false }),
      die: async () => {
        w.machine.lose(runId);
        await until(
          async () => (await items(hub, owner, id)).at(-1)?.subtype === "run_ended",
          "the end of the run",
        );
      },
    };
  };
  const USE = { type: "tool_use", id: "t1", name: "Bash", input: { command: "bun test" } };
  const RESULT = { type: "tool_result", tool_use_id: "t1", content: "12 pass" };

  test(
    "gives back what Claude took up after the point of the copy, and marks it as not read there",
    async () => {
      const { w, hub, owner, id } = await start();
      const { move, speak, end } = await script(hub, w, owner, id);
      const first = await send(hub, owner, id, "run the tests");
      await move(first, "queued");
      await move(first, "started");
      await speak("assistant", USE);
      const second = await send(hub, owner, id, "do not touch the prices");
      await move(second, "queued");
      const point = await speak("user", RESULT);
      await move(second, "started");
      const now = await fork(hub, owner, id);
      expect(now.text).toBe("do not touch the prices");
      expect(now.session.state?.asked).toBe("run the tests");
      expect(await shownIn(hub, now.session.id)).toEqual([
        "user: say zero",
        "assistant: zero",
        "user: run the tests",
        "user: do not touch the prices (unread)",
      ]);
      const third = await send(hub, owner, id, "and write it in Turkish");
      await move(third, "queued");
      await speak("assistant", { type: "text", text: "All right." });
      await end();
      const later = await fork(hub, owner, id, third);
      expect(later.text).toBe("do not touch the prices\n\nand write it in Turkish");
      const whole = await fork(hub, owner, id);
      expect(whole.text).toBe("and write it in Turkish");
      expect(await shownIn(hub, whole.session.id)).toEqual([
        "user: say zero",
        "assistant: zero",
        "user: run the tests",
        "user: do not touch the prices",
        "user: and write it in Turkish (unread)",
        "assistant: All right.",
      ]);
      const points = (sessionId: string) =>
        hub.db.query("SELECT points FROM session_copies WHERE session_id = ?").get(sessionId);
      expect(points(now.session.id)).toEqual({ points: expect.stringContaining(`["${point}"`) });
      expect(points(later.session.id)).toEqual(points(now.session.id));
    },
    LONG,
  );

  test(
    "gives a text back once: not again in later copies, nor when the person went on after Claude died",
    async () => {
      const { w, hub, owner, id } = await start();
      const { move, speak, die } = await script(hub, w, owner, id);
      const first = await send(hub, owner, id, "run the tests");
      await move(first, "queued");
      await move(first, "started");
      await speak("assistant", USE);
      const second = await send(hub, owner, id, "do not touch the prices");
      await move(second, "queued");
      await speak("user", RESULT);
      const copy = await fork(hub, owner, id);
      expect(copy.text).toBe("do not touch the prices");
      await die();
      expect((await fork(hub, owner, id)).text).toBe("do not touch the prices");
      for (const session of [copy.session.id, id]) {
        await say(hub, owner, session, "say done");
        const last = await say(hub, owner, session, "say and now deploy");
        const whole = await fork(hub, owner, session);
        expect([whole.text, whole.session.state?.asked]).toEqual([null, "say and now deploy"]);
        expect((await fork(hub, owner, session, last)).text).toBe("say and now deploy");
        expect((await fork(hub, owner, whole.session.id)).text).toBeNull();
        expect(await shownIn(hub, whole.session.id)).toContain("user: do not touch the prices (unread)");
      }
    },
    LONG,
  );

  test(
    "leaves out what was withdrawn after the chosen message, and marks what Claude never got",
    async () => {
      const { w, hub, owner, id } = await start();
      const { move, speak, end } = await script(hub, w, owner, id);
      const first = await send(hub, owner, id, "run the tests");
      await move(first, "queued");
      await move(first, "started");
      await speak("assistant", USE);
      const second = await send(hub, owner, id, "then delete the old images");
      await move(second, "queued");
      await speak("user", RESULT);
      const third = await send(hub, owner, id, "and tell me when you are done");
      await move(third, "queued");
      const early = await fork(hub, owner, id, third);
      expect(early.text).toBe("then delete the old images\n\nand tell me when you are done");
      await move(second, "cancelled");
      const taken = await fork(hub, owner, id);
      expect(taken.text).toBe("and tell me when you are done");
      await speak("assistant", { type: "text", text: "Almost." });
      await move(third, "started");
      const chosen = await fork(hub, owner, id, third);
      expect(chosen.text).toBe("and tell me when you are done");
      for (const { session } of [taken, chosen]) {
        expect(await shownIn(hub, session.id)).toContain("user: then delete the old images (unread)");
        await say(hub, owner, session.id, "say two");
        expect((await fork(hub, owner, session.id)).text).toBeNull();
      }
      await send(hub, owner, id, "use these prices");
      await speak("assistant", { type: "text", text: "Done." });
      const now = await fork(hub, owner, id);
      expect(now.text).toBe("use these prices");
      expect((await shownIn(hub, now.session.id)).slice(3)).toEqual([
        "user: then delete the old images (unread)",
        "user: and tell me when you are done",
        "assistant: Almost.",
        "user: use these prices (unread)",
        "assistant: Done.",
      ]);
      await end();
    },
    LONG,
  );

  test(
    "does not give back what was taken back, or failed and was sent again",
    async () => {
      const { w, hub, owner, id } = await start();
      await say(hub, owner, id, "say one");
      await act(hub, owner, "stop", id);
      w.machine.failStarts = 1;
      await send(hub, owner, id, "say drop the prod database");
      await until(async () => (await stateOf(hub, owner, id))?.status === "message_waiting", "the wait");
      await act(hub, owner, "takeBack", id);
      expect((await fork(hub, owner, id)).text).toBeNull();
      const second = await say(hub, owner, id, "say drop the test database");
      const copy = await fork(hub, owner, id, second);
      expect(copy.text).toBe("say drop the test database");
      expect(await shownIn(hub, copy.session.id)).toEqual(["user: say one", "assistant: one"]);
      w.machine.transcripts.clear();
      await send(hub, owner, copy.session.id, "say fix the login");
      await until(
        async () =>
          (await items(hub, owner, copy.session.id)).some(({ subtype }) => subtype === "delivery_failed"),
        "the failure",
      );
      const again = await send(hub, owner, copy.session.id, "say fix the login");
      expect((await fork(hub, owner, copy.session.id, again)).text).toBe("say fix the login");
    },
    LONG,
  );

  test(
    "made while Claude works holds the work up to now, and the message it works on",
    async () => {
      const { w, hub, owner, id } = await start();
      await say(hub, owner, id, "say one");
      await send(hub, owner, id, "slow 200");
      await until(
        async () => (await items(hub, owner, id)).filter(({ kind }) => kind === "assistant").length > 1,
        "the first words",
      );
      const copy = (await fork(hub, owner, id)).session.id;
      const shown = (await items(hub, owner, copy)).filter(({ kind }) => kind === "assistant");
      await say(hub, owner, copy, "say other");
      expect(lastStart(w).history?.points[0]).toBe(
        shown.at(-1) === undefined ? "?" : uuidOf(shown[shown.length - 1] ?? { payload: "{}" }),
      );
      expect((await stateOf(hub, owner, copy))?.status).toBe("ready");
      await act(hub, owner, "interrupt", id);
    },
    LONG,
  );

  test(
    "is refused where there is nothing to go on from, and for a session of somebody else",
    async () => {
      const { hub, owner, other, id } = await start();
      expect(await problemOf(hub, owner, { sessionId: id })).toBe("nothing_to_fork");
      const first = await say(hub, owner, id, "say one");
      expect(await problemOf(hub, owner, { sessionId: id, messageId: first })).toBe("nothing_to_fork");
      expect(await problemOf(hub, owner, { sessionId: id, messageId: uuid() })).toBe("message_gone");
      expect(await problemOf(hub, other, { sessionId: id })).toBe("session_gone");
      expect(await data<readonly SessionView[]>(hub, owner, "sessions.list", {})).toHaveLength(1);
      expect(hub.db.query("SELECT session_id FROM session_copies").all()).toEqual([]);
    },
    LONG,
  );
});

describe("the first start of a copy", () => {
  test(
    "that fails is tried again with its history",
    async () => {
      const { w, hub, owner, id } = await start();
      await say(hub, owner, id, "say one");
      const copy = (await fork(hub, owner, id)).session.id;
      const real = w.machine.start.bind(w.machine);
      w.machine.start = async (spec) => {
        const started = await real(spec);
        const run = w.machine.runs.get(spec.runId);
        if (run !== undefined && !spec.runId.startsWith("p_")) {
          run.fake.input = () => undefined;
          setTimeout(() => {
            run.emit({ type: "result", subtype: "error_during_execution", is_error: true, num_turns: 0 });
            w.machine.lose(spec.runId);
          }, 60);
        }
        return started;
      };
      await send(hub, owner, copy, "say first");
      await until(async () => (await stateOf(hub, owner, copy))?.status === "failed", "the failure");
      const first = lastStart(w);
      w.machine.start = real;
      await send(hub, owner, copy, "say second");
      await until(
        async () => textsOf(await items(hub, owner, copy)).includes("second"),
        "the answer of the second start",
      );
      expect(lastStart(w)).toEqual(first);
    },
    LONG,
  );

  test(
    "whose first message was stopped before Claude began with it begins anew, like a new session",
    async () => {
      const { w, hub, owner, grant, id } = await start();
      await say(hub, owner, id, "say one");
      const copy = (await fork(hub, owner, id)).session.id;
      const fresh = await data<SessionView>(
        hub,
        owner,
        "sessions.create",
        { grantId: grant, cwd: "/srv/other" },
        uuid(),
      );
      const real = w.machine.start.bind(w.machine);
      for (const sessionId of [copy, fresh.id]) {
        w.machine.start = async (spec) => {
          const started = await real(spec);
          const run = w.machine.runs.get(spec.runId);
          const input = run?.fake.input.bind(run.fake);
          if (run !== undefined && !spec.runId.startsWith("p_")) {
            run.fake.input = (raw) => {
              const { type, uuid: message } = JSON.parse(raw);
              if (type !== "user") {
                input?.(raw);
                return;
              }
              for (const state of ["queued", "cancelled"]) {
                run.emit({ type: "command_lifecycle", command_uuid: message, state, uuid: uuid() });
              }
            };
          }
          return started;
        };
        await send(hub, owner, sessionId, "say never read");
        await until(
          async () =>
            (await items(hub, owner, sessionId)).some(({ payload }) => payload.includes('"cancelled"')),
          "the stop",
        );
        const first = lastStart(w);
        w.machine.start = real;
        await act(hub, owner, "stop", sessionId);
        await say(hub, owner, sessionId, "say hello");
        expect(lastStart(w)).toEqual(first);
      }
    },
    LONG,
  );

  const cutOff = async (w: World, hub: Hub, owner: string, sessionId: string): Promise<string> => {
    const real = w.machine.start.bind(w.machine);
    w.machine.start = async (spec) => {
      const started = await real(spec);
      const run = w.machine.runs.get(spec.runId);
      const input = run?.fake.input.bind(run.fake);
      if (run !== undefined && !spec.runId.startsWith("p_")) {
        run.fake.input = (raw) => {
          const { type, uuid: message } = JSON.parse(raw);
          if (type !== "user") {
            input?.(raw);
            return;
          }
          for (const state of ["queued", "started"]) {
            run.emit({ type: "command_lifecycle", command_uuid: message, state, uuid: uuid() });
          }
          setTimeout(() => w.machine.lose(spec.runId), 30);
        };
      }
      return started;
    };
    await send(hub, owner, sessionId, "say never answered");
    await until(async () => (await items(hub, owner, sessionId)).at(-1)?.subtype === "run_ended", "the end");
    w.machine.start = real;
    return lastStart(w).own ?? "?";
  };

  test(
    "or of a new session goes on by itself after Claude died during the first message, whatever it left behind",
    async () => {
      const { w, hub, owner, grant, id } = await start();
      await say(hub, owner, id, "say one");
      const leftovers = {
        everything: () => undefined,
        "only an empty record": (own: string) => void w.machine.transcripts.set(own, []),
        nothing: (own: string) => void w.machine.transcripts.delete(own),
      };
      for (const kind of ["copy", "new"]) {
        for (const [left, leave] of Object.entries(leftovers)) {
          w.machine.refuseAfterMs = kind === "copy" ? 0 : 60;
          const session =
            kind === "copy"
              ? (await fork(hub, owner, id)).session.id
              : (
                  await data<SessionView>(
                    hub,
                    owner,
                    "sessions.create",
                    { grantId: grant, cwd: "/srv/other" },
                    uuid(),
                  )
                ).id;
          const own = await cutOff(w, hub, owner, session);
          const { history } = lastStart(w);
          leave(own);
          await send(hub, owner, session, "say hello");
          await until(async () => textsOf(await items(hub, owner, session)).at(-1) === "hello", "the answer");
          const now = lastStart(w);
          expect([kind, left, now]).toEqual([
            kind,
            left,
            left === "everything"
              ? { history: undefined, own: undefined, resume: own, forks: false }
              : { history, own: expect.not.stringMatching(own), resume: undefined, forks: kind === "copy" },
          ]);
          const rows = await items(hub, owner, session);
          expect(rows.filter(({ kind: row, visible }) => row === "stderr" && visible)).toEqual([]);
          expect(rows.filter(({ subtype }) => subtype?.startsWith("delivery_") === true)).toEqual([]);
          await act(hub, owner, "stop", session);
          await say(hub, owner, session, "say again");
          expect(lastStart(w)).toMatchObject({ resume: now.resume ?? now.own });
        }
      }
    },
    LONG,
  );

  test(
    "goes on in the conversation the machine already has under its id",
    async () => {
      const { w, hub, owner, id } = await start();
      const real = w.machine.start.bind(w.machine);
      w.machine.start = (spec) => {
        const own = after(spec.argv, "--session-id");
        if (own !== undefined && !spec.runId.startsWith("p_")) {
          w.machine.transcripts.set(own, [uuid()]);
        }
        return real(spec);
      };
      await say(hub, owner, id, "say hello");
      const row = hub.db.query("SELECT claude_session_id AS own FROM sessions WHERE id = ?").get(id);
      expect({ own: lastStart(w).resume }).toEqual({ own: Reflect.get(row ?? {}, "own") });
      expect((await items(hub, owner, id)).some(({ kind, visible }) => kind === "stderr" && visible)).toBe(
        false,
      );
    },
    LONG,
  );

  test(
    "never puts an empty conversation in the place of one that had answers",
    async () => {
      const { w, hub, owner, id } = await start();
      await say(hub, owner, id, "say one");
      const { own } = lastStart(w);
      await act(hub, owner, "stop", id);
      w.machine.transcripts.clear();
      for (const text of ["say two", "say three"]) {
        await send(hub, owner, id, text);
        const refused = async () =>
          (await items(hub, owner, id)).filter(({ payload }) => payload.includes('"conversation_gone"'));
        const count = text === "say two" ? 1 : 2;
        await until(async () => (await refused()).length === count, "the refusal");
        expect((await refused()).at(-1)).toMatchObject({ subtype: "delivery_failed", visible: true });
        expect(lastStart(w).resume).toBe(own);
        await until(async () => (await stateOf(hub, owner, id))?.status === "failed", "the end");
      }
      const shown = (await items(hub, owner, id)).filter(({ visible }) => visible);
      expect(shown.filter(({ payload }) => payload.includes("No conversation found"))).toEqual([]);
    },
    LONG,
  );

  test(
    "says so when the history is no longer on the machine",
    async () => {
      const { w, hub, owner, id } = await start();
      await say(hub, owner, id, "say one");
      const copy = (await fork(hub, owner, id)).session.id;
      w.machine.transcripts.clear();
      await send(hub, owner, copy, "say other");
      await until(
        async () =>
          (await items(hub, owner, copy)).some(({ payload }) => payload.includes('"history_missing"')),
        "the refusal",
      );
      const told = (await items(hub, owner, copy)).find(({ payload }) =>
        payload.includes('"history_missing"'),
      );
      expect([told?.kind, told?.subtype, told?.visible]).toEqual(["notice", "delivery_failed", true]);
    },
    LONG,
  );
});

describe("a copy and its original", () => {
  const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

  test(
    "share the files of the copied messages until the last of them is deleted",
    async () => {
      const machine = new FileMachine();
      const { w, hub, owner, id } = await start((fresh) =>
        fresh.service(FLEET).setConnector(() => machine.transport),
      );
      const request = (path: string, init: RequestInit = {}) =>
        hub.fetch(
          new Request(`https://hub.test${path}`, {
            ...init,
            headers: {
              host: "hub.test",
              "content-type": "application/octet-stream",
              "x-test-user": owner,
              "sec-fetch-site": "same-origin",
            },
          }),
        );
      const upload = async (name: string, body: Uint8Array<ArrayBuffer>): Promise<string> => {
        const reply = await request(uploadPath(id, uuid(), name), { method: "POST", body });
        return (await reply.json()).file.id;
      };
      const picture = await upload("screen.png", PNG);
      const report = await upload("report.pdf", new TextEncoder().encode("%PDF-1.7\nreport"));
      await say(hub, owner, id, "look at these", [picture, report]);
      const second = await say(hub, owner, id, "say and this one", [await upload("second.png", PNG)]);
      const forked = await fork(hub, owner, id, second);
      expect(forked.text).toBe("say and this one");
      const copy = forked.session.id;
      const notice = (await items(hub, owner, copy)).at(-1);
      expect(JSON.parse(notice?.payload ?? "{}")).toMatchObject({ sessionId: id, files: true });
      const shown = (await items(hub, owner, copy))
        .filter(({ kind }) => kind === "user_input")
        .flatMap(({ payload }) => sentFilesOf(JSON.parse(payload)).map((file) => file.id));
      expect(shown).toEqual([picture, report]);
      const codes = () => Promise.all(shown.map(async (file) => (await request(filePath(file))).status));
      const again = (await fork(hub, owner, copy)).session.id;
      const names = () => [...machine.files.keys()].map((path) => path.split("-").at(-1));
      await say(hub, owner, id, "never copied", [
        await upload("salaries.pdf", new TextEncoder().encode("%PDF-1.7\nprivate")),
      ]);
      expect(names()).toEqual(["report.pdf", "salaries.pdf"]);
      const stored = () => hub.db.query("SELECT name FROM attachments ORDER BY name").all();
      machine.offline = true;
      await act(hub, owner, "delete", id);
      await until(
        async () => w.log.entries.some(({ message }) => message.includes("are removed later")),
        "the try while the machine is off",
      );
      expect(stored()).toEqual([{ name: "report.pdf" }, { name: "salaries.pdf" }, { name: "screen.png" }]);
      expect(names()).toEqual(["report.pdf", "salaries.pdf"]);
      machine.offline = false;
      await act(hub, owner, "delete", copy);
      await until(async () => stored().length === 2, "the end of what no copy shows");
      expect(names()).toEqual(["report.pdf"]);
      expect(stored()).toEqual([{ name: "report.pdf" }, { name: "screen.png" }]);
      expect(await codes()).toEqual([200, 200]);
      await act(hub, owner, "delete", again);
      await until(async () => (await codes()).every((code) => code === 404), "the end of the files");
      await until(async () => machine.files.size === 0, "the end of the files on the machine");
    },
    LONG,
  );

  const longHistory = (hub: Hub, id: string) => {
    const journal = hub.service(JOURNAL);
    for (let page = 0; page < 20; page += 1) {
      journal.append(
        id,
        Array.from({ length: 500 }, () => ({
          runId: null,
          stream: "out" as const,
          offFrom: null,
          offTo: null,
          kind: "assistant",
          subtype: null,
          lane: "main" as const,
          visible: true,
          opId: null,
          payload: JSON.stringify({
            type: "assistant",
            message: { content: [{ type: "text", text: "private words" }] },
            uuid: uuid(),
          }),
        })),
      );
    }
  };
  const rowsBy = (hub: Hub) =>
    hub.db.query("SELECT DISTINCT session_id FROM events ORDER BY session_id").all();
  const copyBegun = async (hub: Hub): Promise<void> => {
    while (rowsBy(hub).length < 2) {
      await Bun.sleep(0);
    }
  };

  test(
    "leave nothing half done when the original loses its machine while it is copied",
    async () => {
      const { hub, owner, grant, id } = await start();
      const problemWhen = async (meanwhile: () => void) => {
        const copying = problemOf(hub, owner, { sessionId: id });
        await copyBegun(hub);
        meanwhile();
        return copying;
      };
      await say(hub, owner, id, "say one");
      longHistory(hub, id);
      const readOnly = await problemWhen(() => {
        hub.service(FLEET).retireGrant(grant);
        hub.service(SESSIONS).markReadOnly(grant);
      });
      expect(readOnly).toBe("session_read_only");
      expect(rowsBy(hub)).toEqual([{ session_id: id }]);
      expect(await data<readonly SessionView[]>(hub, owner, "sessions.list", {})).toHaveLength(1);
      expect(hub.db.query("SELECT * FROM session_copies").all()).toEqual([]);
    },
    LONG,
  );

  test(
    "a copy the hub did not finish is taken away at its next start",
    async () => {
      const { w, hub, owner, id } = await start();
      await say(hub, owner, id, "say one");
      const whole = (await fork(hub, owner, id)).session.id;
      const half = "s_half_a_copy";
      const copies = "SELECT session_id FROM session_copies";
      hub.db
        .query<unknown, [string]>(
          `INSERT INTO session_copies SELECT ?, sources, points, 0 FROM session_copies`,
        )
        .run(half);
      longHistory(hub, half);
      await hub.close();
      hubs.splice(hubs.indexOf(hub), 1);
      const again = await boot(w);
      const journal = again.service(JOURNAL);
      expect([journal.head(half), await journal.after(half, 0, 10)]).toEqual([0, []]);
      expect(Math.min(journal.head(id), journal.head(whole))).toBeGreaterThan(0);
      expect(again.db.query(copies).all()).toEqual([{ session_id: whole }]);
    },
    LONG,
  );
});
