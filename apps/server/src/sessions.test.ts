import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { SshError } from "@apex-hub/machine-ssh";
import { stubTransport } from "@apex-hub/machine-ssh/testing";
import { SEND_TEXT_LIMIT } from "@apex-hub/protocol";
import { FLEET } from "@apex-hub/server-fleet";
import { type EventInput, JOURNAL } from "@apex-hub/server-journal";
import { PROJECTIONS } from "@apex-hub/server-projections";
import { RUNS } from "@apex-hub/server-runs";
import { MemoryHost } from "@apex-hub/server-runs/testing";
import {
  boot,
  cleanup,
  data,
  failuresOf,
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

afterEach(cleanup);

const inputsOf = (w: World): string[] => [...w.machine.runs.values()].flatMap((run) => run.inputs);
const print = (w: World, lines: readonly string[]): void => {
  const run = [...w.machine.runs.values()].at(-1);
  if (run === undefined) {
    throw new Error("no run");
  }
  run.out = Buffer.concat([run.out, Buffer.from(`${lines.join("\n")}\n`)]);
  for (const listener of run.listeners) {
    listener();
  }
};
const statusOf = async (hub: Awaited<ReturnType<typeof boot>>, userId: string, sessionId: string) =>
  (await data<SessionView>(hub, userId, "sessions.get", { sessionId })).state?.status;

describe("sessions through the op API", () => {
  test("a message is journaled, answered, and the session state and title follow", async () => {
    const w = await world();
    const hub = await boot(w);
    const { ayse, ayseGrant, space } = await people(hub);
    expect(await data(hub, ayse.id, "sessions.grants", {})).toEqual([
      {
        id: ayseGrant.id,
        spaceId: space.id,
        machineName: "dev box",
        osUser: "dev",
        claudeVersion: null,
        checkedAt: null,
      },
    ]);
    const created = await data<SessionView>(
      hub,
      ayse.id,
      "sessions.create",
      { grantId: ayseGrant.id, cwd: "~/proje" },
      uuid(),
    );
    expect(created.state?.status).toBe("ready");
    const sent = await data<{ seq: number }>(
      hub,
      ayse.id,
      "sessions.send",
      { sessionId: created.id, text: "say merhaba dünya" },
      uuid(),
    );
    expect(sent.seq).toBeGreaterThan(0);
    await until(
      async () => textsOf((await window(hub, ayse.id, created.id)).items).includes("merhaba dünya"),
      "reply",
    );
    await until(
      async () =>
        (await data<SessionView>(hub, ayse.id, "sessions.get", { sessionId: created.id })).state?.status ===
        "ready",
      "ready",
    );
    const view = await data<SessionView>(hub, ayse.id, "sessions.get", { sessionId: created.id });
    expect(view.title).toBe("say merhaba dünya");
    const { items } = await window(hub, ayse.id, created.id);
    expect(items.filter((i) => i.visible).map((i) => i.kind)).toEqual(["user_input", "assistant", "result"]);
    expect(items.some((i) => i.kind === "command_lifecycle" && !i.visible)).toBe(true);
    const seqs = items.map((i) => i.seq);
    expect(seqs).toEqual(Array.from({ length: seqs.length }, (_, i) => i + 1));
    expect(view.state?.headSeq).toBe(seqs.at(-1));
    const list = await data<SessionView[]>(hub, ayse.id, "sessions.list", {});
    expect(list.map((s) => s.id)).toEqual([created.id]);
  });

  test("permission requests wait for an answer, and a second answer is refused", async () => {
    const w = await world();
    const hub = await boot(w);
    const { ayse, ayseGrant } = await people(hub);
    const session = await data<SessionView>(
      hub,
      ayse.id,
      "sessions.create",
      { grantId: ayseGrant.id, cwd: "~" },
      uuid(),
    );
    await data(hub, ayse.id, "sessions.send", { sessionId: session.id, text: "tool ls -la" }, uuid());
    const seen: { state: SessionView["state"] } = { state: null };
    await until(async () => {
      seen.state = (await data<SessionView>(hub, ayse.id, "sessions.get", { sessionId: session.id })).state;
      return seen.state?.status === "waiting_answer";
    }, "waiting answer");
    const requestId = seen.state?.pending[0]?.requestId ?? "";
    await data(hub, ayse.id, "sessions.answer", { sessionId: session.id, requestId, allow: true }, uuid());
    await until(
      async () => textsOf((await window(hub, ayse.id, session.id)).items).includes("tool ran: ls -la"),
      "tool reply",
    );
    const again = await op(
      hub,
      ayse.id,
      "sessions.answer",
      { sessionId: session.id, requestId, allow: false },
      uuid(),
    );
    expect(again.status).toBe(409);
    expect(again.body.err?.code).toBe("already_answered");
  });

  test("a rule claude offers is sent back as claude wrote it, and claude does not ask again", async () => {
    const w = await world();
    const hub = await boot(w);
    const { ayse, ayseGrant } = await people(hub);
    const { id: sessionId } = await data<SessionView>(
      hub,
      ayse.id,
      "sessions.create",
      { grantId: ayseGrant.id, cwd: "~" },
      uuid(),
    );
    const say = (text: string) => data(hub, ayse.id, "sessions.send", { sessionId, text }, uuid());
    const look = async () => (await data<SessionView>(hub, ayse.id, "sessions.get", { sessionId })).state;
    const asked = async () => {
      const seen: { requestId: string } = { requestId: "" };
      await until(async () => {
        seen.requestId = (await look())?.pending[0]?.requestId ?? "";
        return seen.requestId !== "";
      }, "the question");
      return seen.requestId;
    };
    const items = async () => (await window(hub, ayse.id, sessionId)).items;
    const replied = (text: string) => until(async () => textsOf(await items()).includes(text), text);
    await say("tool npm test");
    const requestId = await asked();
    const forged = { updatedPermissions: [{ type: "setMode", mode: "bypassPermissions" }] };
    const refused = await op(
      hub,
      ayse.id,
      "sessions.answer",
      { sessionId, requestId, allow: true, always: true, ...forged },
      uuid(),
    );
    expect(refused.status).toBe(400);
    await data(hub, ayse.id, "sessions.answer", { sessionId, requestId, allow: true, always: true }, uuid());
    await replied("tool ran: npm test");
    await say("tool npm run build");
    await replied("tool ran: npm run build");
    await say("askedit 5");
    const editId = await asked();
    await data(
      hub,
      ayse.id,
      "sessions.answer",
      { sessionId, requestId: editId, allow: true, always: true },
      uuid(),
    );
    await until(async () => (await look())?.permissionMode === "acceptEdits", "the new mode");
    const written = [...w.machine.runs.values()].flatMap((run) => run.inputs.map((line) => JSON.parse(line)));
    const answers = written.filter((line) => line.type === "control_response");
    expect(answers.map(({ response }) => response.response)).toEqual([
      {
        behavior: "allow",
        updatedInput: {},
        updatedPermissions: [
          {
            type: "addRules",
            rules: [{ toolName: "Bash", ruleContent: "npm *" }],
            behavior: "allow",
            destination: "localSettings",
          },
        ],
      },
      {
        behavior: "allow",
        updatedInput: {},
        updatedPermissions: [{ type: "setMode", mode: "acceptEdits", destination: "session" }],
      },
    ]);
    const kept = (await items()).filter((line) => line.subtype === "permission_answer");
    expect(kept.map((line) => JSON.parse(line.payload))).toEqual([
      { requestId, allow: true, always: true },
      { requestId: editId, allow: true, always: true },
    ]);
  });

  test("a suggestion for the next message is kept as a hidden line, and not asked for when it is switched off", async () => {
    const w = await world();
    const hub = await boot(w);
    const { ayse, ayseGrant } = await people(hub);
    const talk = async () => {
      const { id: sessionId } = await data<SessionView>(
        hub,
        ayse.id,
        "sessions.create",
        { grantId: ayseGrant.id, cwd: "~" },
        uuid(),
      );
      await data(hub, ayse.id, "sessions.send", { sessionId, text: "idea run the tests" }, uuid());
      const items = async () => (await window(hub, ayse.id, sessionId)).items;
      await until(async () => (await items()).some((line) => line.kind === "result"), "the end of the turn");
      await Bun.sleep(120);
      return (await items()).filter((line) => line.kind === "prompt_suggestion");
    };
    const [idea, ...more] = await talk();
    expect(more).toEqual([]);
    expect(idea?.visible).toBe(false);
    expect(JSON.parse(idea?.payload ?? "{}")).toMatchObject({ suggestion: "run the tests" });
    await data(hub, ayse.id, "identity.changeSettings", { ideas: "off" }, uuid());
    expect(await talk()).toEqual([]);
  });

  test("the same opId is journaled and sent once", async () => {
    const w = await world();
    const hub = await boot(w);
    const { ayse, ayseGrant } = await people(hub);
    const session = await data<SessionView>(
      hub,
      ayse.id,
      "sessions.create",
      { grantId: ayseGrant.id, cwd: "~" },
      uuid(),
    );
    const opId = uuid();
    await data(hub, ayse.id, "sessions.send", { sessionId: session.id, text: "say tek" }, opId);
    await data(hub, ayse.id, "sessions.send", { sessionId: session.id, text: "say tek" }, opId);
    await until(async () => textsOf((await window(hub, ayse.id, session.id)).items).includes("tek"), "reply");
    await Bun.sleep(50);
    const { items } = await window(hub, ayse.id, session.id);
    expect(items.filter((i) => i.kind === "user_input")).toHaveLength(1);
    expect(textsOf(items).filter((t) => t === "tek")).toHaveLength(1);
    expect(
      (await op(hub, ayse.id, "sessions.send", { sessionId: session.id, text: "x" }, "not-a-uuid")).status,
    ).toBe(400);
  });

  test("a message the hub already holds is acknowledged again, even after its session was archived or locked", async () => {
    const w = await world();
    const hub = await boot(w);
    const { ayse, mert, ayseGrant } = await people(hub);
    const session = await data<SessionView>(
      hub,
      ayse.id,
      "sessions.create",
      { grantId: ayseGrant.id, cwd: "~" },
      uuid(),
    );
    const opId = uuid();
    const again = () => op(hub, ayse.id, "sessions.send", { sessionId: session.id, text: "say bir" }, opId);
    const fresh = async () =>
      (await op(hub, ayse.id, "sessions.send", { sessionId: session.id, text: "say iki" }, uuid())).body.err
        ?.code;
    const first = await data<{ seq: number }>(
      hub,
      ayse.id,
      "sessions.send",
      { sessionId: session.id, text: "say bir" },
      opId,
    );
    await until(async () => textsOf((await window(hub, ayse.id, session.id)).items).includes("bir"), "reply");

    await data(hub, ayse.id, "sessions.archive", { sessionId: session.id, archived: true }, uuid());
    expect((await again()).body).toEqual({ ok: true, data: first });
    expect(await fresh()).toBe("conflict");

    await data(hub, ayse.id, "sessions.archive", { sessionId: session.id, archived: false }, uuid());
    hub.db.query<unknown, [string]>("UPDATE sessions SET read_only = 1 WHERE id = ?").run(session.id);
    expect((await again()).body).toEqual({ ok: true, data: first });
    expect(await fresh()).toBe("forbidden");

    const stranger = await op(
      hub,
      mert.id,
      "sessions.send",
      { sessionId: session.id, text: "say bir" },
      opId,
    );
    expect(stranger.body.err?.code).toBe("not_found");
    const { items } = await window(hub, ayse.id, session.id);
    expect(items.filter((i) => i.kind === "user_input")).toHaveLength(1);
  });

  test("the hub tells which of a person's messages it holds, and nothing about other people's sessions", async () => {
    const w = await world();
    const hub = await boot(w);
    const { ayse, mert, ayseGrant } = await people(hub);
    const session = await data<SessionView>(
      hub,
      ayse.id,
      "sessions.create",
      { grantId: ayseGrant.id, cwd: "~" },
      uuid(),
    );
    const sent = uuid();
    const never = uuid();
    await data(hub, ayse.id, "sessions.send", { sessionId: session.id, text: "say bir" }, sent);
    expect(
      await data(hub, ayse.id, "sessions.held", { sessionId: session.id, opIds: [sent, never] }),
    ).toEqual({
      held: [sent],
      gone: false,
    });
    expect(await data(hub, mert.id, "sessions.held", { sessionId: session.id, opIds: [sent] })).toEqual({
      held: [],
      gone: true,
    });
    const empty = await op(hub, ayse.id, "sessions.held", { sessionId: session.id, opIds: [] });
    expect(empty.body.err?.code).toBe("invalid");
  });

  test("an opId already used in another session is refused there, and a text is measured like the browser does", async () => {
    const w = await world();
    const hub = await boot(w);
    const { ayse, ayseGrant } = await people(hub);
    const create = () =>
      data<SessionView>(hub, ayse.id, "sessions.create", { grantId: ayseGrant.id, cwd: "~" }, uuid());
    const first = await create();
    const second = await create();
    const opId = uuid();
    await data(hub, ayse.id, "sessions.send", { sessionId: first.id, text: "say bir" }, opId);
    const reused = await op(hub, ayse.id, "sessions.send", { sessionId: second.id, text: "say bir" }, opId);
    expect(reused.body.err?.code).toBe("conflict");
    expect(
      (await window(hub, ayse.id, second.id)).items.filter((item) => item.kind === "user_input"),
    ).toEqual([]);

    const wide = "😀".repeat(SEND_TEXT_LIMIT / 2 + 1);
    const tooLong = await op(hub, ayse.id, "sessions.send", { sessionId: second.id, text: wide }, uuid());
    expect(tooLong.body.err?.code).toBe("invalid");
  });

  test("a send whose bookkeeping fails leaves nothing behind, and the same opId is accepted once afterwards", async () => {
    const w = await world();
    const hub = await boot(w);
    const { ayse, ayseGrant } = await people(hub);
    const session = await data<SessionView>(
      hub,
      ayse.id,
      "sessions.create",
      { grantId: ayseGrant.id, cwd: "~" },
      uuid(),
    );
    const before = await statusOf(hub, ayse.id, session.id);
    hub.db.run(
      "CREATE TRIGGER fail_touch BEFORE UPDATE OF updated_at ON sessions BEGIN SELECT RAISE(ABORT, 'disk I/O error'); END",
    );
    const opId = uuid();
    const send = () => op(hub, ayse.id, "sessions.send", { sessionId: session.id, text: "say bir" }, opId);
    expect((await send()).body.err?.code).toBe("internal");
    expect((await window(hub, ayse.id, session.id)).items.filter((item) => item.opId === opId)).toEqual([]);
    expect(await statusOf(hub, ayse.id, session.id)).toBe(before);

    hub.db.run("DROP TRIGGER fail_touch");
    expect((await send()).body.ok).toBe(true);
    await until(async () => textsOf((await window(hub, ayse.id, session.id)).items).includes("bir"), "reply");
    const { items } = await window(hub, ayse.id, session.id);
    expect(items.filter((item) => item.kind === "user_input")).toHaveLength(1);
    expect(inputsOf(w).filter((line) => line.includes("say bir"))).toHaveLength(1);
  });

  test("sending a held message again wakes a delivery that is waiting to retry", async () => {
    const w = await world();
    const hub = await boot(w);
    hub.service(RUNS).setRetryDelays([60_000]);
    const { ayse, ayseGrant } = await people(hub);
    const session = await data<SessionView>(
      hub,
      ayse.id,
      "sessions.create",
      { grantId: ayseGrant.id, cwd: "~" },
      uuid(),
    );
    w.machine.failStarts = 1;
    const opId = uuid();
    const send = () =>
      data(hub, ayse.id, "sessions.send", { sessionId: session.id, text: "say tekrar" }, opId);
    await send();
    await until(
      async () =>
        (await window(hub, ayse.id, session.id)).items.some(
          (item) => item.kind === "notice" && item.subtype === "delivery_retry",
        ),
      "retry notice",
    );
    await send();
    await until(
      async () => textsOf((await window(hub, ayse.id, session.id)).items).includes("tekrar"),
      "reply",
    );
    expect(inputsOf(w).filter((line) => line.includes("say tekrar"))).toHaveLength(1);
  });

  test("a restarted hub reattaches to the running claude and continues without gaps", async () => {
    const w = await world();
    const first = await boot(w);
    const { ayse, ayseGrant } = await people(first);
    const session = await data<SessionView>(
      first,
      ayse.id,
      "sessions.create",
      { grantId: ayseGrant.id, cwd: "~" },
      uuid(),
    );
    await data(first, ayse.id, "sessions.send", { sessionId: session.id, text: "say önce" }, uuid());
    await until(
      async () => textsOf((await window(first, ayse.id, session.id)).items).includes("önce"),
      "first reply",
    );
    await first.close();
    hubs.splice(hubs.indexOf(first), 1);

    const second = await boot(w);
    await until(async () => second.service(RUNS).isLive(session.id), "reattached");
    await data(second, ayse.id, "sessions.send", { sessionId: session.id, text: "say sonra" }, uuid());
    await until(
      async () => textsOf((await window(second, ayse.id, session.id)).items).includes("sonra"),
      "second reply",
    );
    const { items } = await window(second, ayse.id, session.id);
    expect(textsOf(items)).toEqual(["önce", "sonra"]);
    expect(items.map((i) => i.seq)).toEqual(Array.from({ length: items.length }, (_, i) => i + 1));
    expect(w.machine.calls.filter((c) => c.startsWith("start"))).toHaveLength(1);
    const inputs = [...w.machine.runs.values()].flatMap((run) => run.inputs);
    expect(inputs.filter((line) => line.includes("say önce"))).toHaveLength(1);
    expect(inputs.filter((line) => line.includes("say sonra"))).toHaveLength(1);
  });

  test("a claude still starting when its access is removed is stopped and never reported live", async () => {
    const w = await world();
    const hub = await boot(w);
    const { ayse, ayseGrant } = await people(hub);
    const session = await data<SessionView>(
      hub,
      ayse.id,
      "sessions.create",
      { grantId: ayseGrant.id, cwd: "~" },
      uuid(),
    );
    let open: () => void = () => undefined;
    w.machine.startGate = new Promise((resolve) => {
      open = resolve;
    });
    await data(hub, ayse.id, "sessions.send", { sessionId: session.id, text: "say geç" }, uuid());
    await until(async () => hub.service(RUNS).isLive(session.id), "starting");
    hub.service(FLEET).retireGrant(ayseGrant.id);
    const retired = hub.service(RUNS).retire(session.id, 1000);
    open();
    await retired;
    await until(async () => w.machine.calls.includes("stop stopped"), "the late claude stopped");
    expect([...w.machine.runs.values()].filter((run) => run.exitCode === null)).toEqual([]);
    expect(hub.service(RUNS).isLive(session.id)).toBe(false);
  });

  test("after a restart, a machine that never answers and one that is gone hold up nobody else", async () => {
    const w = await world();
    const first = await boot(w);
    const { ayse, mert, ayseGrant, mertGrant, space } = await people(first);
    const fleet = first.service(FLEET);
    const gone = await fleet.addMachine({ spaceId: space.id, name: "old box", hostName: "10.0.0.6" });
    const goneGrant = fleet.addGrant({ userId: ayse.id, machineId: gone.id, osUser: "dev" });
    const begin = async (userId: string, grantId: string, word: string): Promise<string> => {
      const session = await data<SessionView>(
        first,
        userId,
        "sessions.create",
        { grantId, cwd: "~" },
        uuid(),
      );
      await data(first, userId, "sessions.send", { sessionId: session.id, text: `say ${word}` }, uuid());
      await until(
        async () => textsOf((await window(first, userId, session.id)).items).includes(word),
        `reply ${word}`,
      );
      return session.id;
    };
    const lost = await begin(ayse.id, goneGrant.id, "eski");
    const stalled = [await begin(ayse.id, ayseGrant.id, "bir"), await begin(ayse.id, ayseGrant.id, "iki")];
    const other = await begin(mert.id, mertGrant.id, "üç");
    await first.close();
    hubs.splice(hubs.indexOf(first), 1);

    const silent = new MemoryHost();
    silent.inspect = () => new Promise(() => undefined);
    const second = await boot(w, {}, undefined, (hub) => {
      hub.service(RUNS).setReattachDeadline(150);
      hub.service(RUNS).setHostFactory((grantId) => {
        if (grantId === goneGrant.id) {
          throw new Error("machine is removed");
        }
        return grantId === ayseGrant.id ? silent : w.machine;
      });
    });
    await data(second, mert.id, "sessions.send", { sessionId: other, text: "say dört" }, uuid());
    await until(
      async () => textsOf((await window(second, mert.id, other)).items).includes("dört"),
      "the other person's reply",
    );
    expect(await statusOf(second, ayse.id, lost)).toBe("stopped");
    for (const id of stalled) {
      await until(
        async () => (await statusOf(second, ayse.id, id)) === "offline",
        "offline after the deadline",
      );
    }
  });

  test("after a restart, a run that still waits to be picked up is seen and stopped when it is stopped or its access goes", async () => {
    const w = await world();
    const first = await boot(w);
    const { ayse, ayseGrant } = await people(first);
    const begin = async (word: string): Promise<string> => {
      const session = await data<SessionView>(
        first,
        ayse.id,
        "sessions.create",
        { grantId: ayseGrant.id, cwd: "~" },
        uuid(),
      );
      await data(first, ayse.id, "sessions.send", { sessionId: session.id, text: `say ${word}` }, uuid());
      await until(
        async () => textsOf((await window(first, ayse.id, session.id)).items).includes(word),
        `reply ${word}`,
      );
      return session.id;
    };
    const slow = await begin("bir");
    const stopped = await begin("iki");
    const removed = await begin("üç");
    await first.close();
    hubs.splice(hubs.indexOf(first), 1);

    const [slowRun, stoppedRun] = [...w.machine.runs.keys()];
    w.machine.runs.get(stoppedRun ?? "")?.emit({
      type: "assistant",
      message: { id: "away", content: [{ type: "text", text: "hub kapalıyken yazıldı" }] },
    });
    const inspect = w.machine.inspect.bind(w.machine);
    let open: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    w.machine.inspect = async (runId) => {
      if (runId === slowRun) {
        await gate;
      }
      return inspect(runId);
    };
    const second = await boot(w);
    const runs = second.service(RUNS);
    expect([stopped, removed].map((id) => runs.isLive(id))).toEqual([true, true]);
    await data(second, ayse.id, "sessions.stop", { sessionId: stopped }, uuid());
    await until(async () => (await statusOf(second, ayse.id, stopped)) === "stopped", "stopped");
    expect(textsOf((await window(second, ayse.id, stopped)).items)).toEqual([
      "iki",
      "hub kapalıyken yazıldı",
    ]);
    expect(await runs.retire(removed, 1000)).toBe("stopped");
    expect(w.machine.calls.filter((call) => call.startsWith("stop"))).toHaveLength(2);
    expect(w.machine.runs.size).toBe(2);
    await data(second, ayse.id, "sessions.send", { sessionId: stopped, text: "say yeni" }, uuid());
    await until(
      async () => textsOf((await window(second, ayse.id, stopped)).items).includes("yeni"),
      "a new message after the stop",
    );
    expect(await statusOf(second, ayse.id, stopped)).toBe("ready");
    open();
    await until(async () => (await statusOf(second, ayse.id, slow)) === "ready", "the slow one is back");
    expect([stopped, removed].map((id) => runs.isLive(id))).toEqual([true, false]);
  });

  test("stop on a waiting run says so when the machine cannot be reached, and holds for a message sent meanwhile", async () => {
    const w = await world();
    const first = await boot(w);
    const { ayse, ayseGrant } = await people(first);
    const ids: string[] = [];
    for (const word of ["bir", "iki"]) {
      const session = await data<SessionView>(
        first,
        ayse.id,
        "sessions.create",
        { grantId: ayseGrant.id, cwd: "~" },
        uuid(),
      );
      await data(first, ayse.id, "sessions.send", { sessionId: session.id, text: `say ${word}` }, uuid());
      await until(async () => textsOf((await window(first, ayse.id, session.id)).items).includes(word), word);
      ids.push(session.id);
    }
    await first.close();
    hubs.splice(hubs.indexOf(first), 1);
    const inspect = w.machine.inspect.bind(w.machine);
    let open: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    const slowRun = [...w.machine.runs.keys()][0];
    w.machine.inspect = async (runId) => {
      if (runId === slowRun) {
        await gate;
      }
      return inspect(runId);
    };
    const second = await boot(w);
    const waiting = ids[1] ?? "";
    w.machine.unreachable = true;
    const refused = await op(second, ayse.id, "sessions.stop", { sessionId: waiting }, uuid());
    expect(refused.body.err?.code).toBe("machine_offline");
    expect(second.service(RUNS).isLive(waiting)).toBe(true);
    w.machine.unreachable = false;

    const slow = ids[0] ?? "";
    await data(second, ayse.id, "sessions.send", { sessionId: slow, text: "say sonra" }, uuid());
    const stopping = data(second, ayse.id, "sessions.stop", { sessionId: slow }, uuid());
    await Bun.sleep(20);
    open();
    await stopping;
    await until(async () => (await statusOf(second, ayse.id, slow)) === "stopped", "the stop holds");
    await Bun.sleep(100);
    expect(textsOf((await window(second, ayse.id, slow)).items)).toEqual(["bir"]);
    expect(w.machine.argvs).toHaveLength(2);
    expect(await statusOf(second, ayse.id, slow)).toBe("stopped");
  });

  test("a run found after a restart on access that was removed meanwhile is stopped, not taken up again", async () => {
    const w = await world();
    const first = await boot(w);
    const { ayse, ayseGrant } = await people(first);
    const session = await data<SessionView>(
      first,
      ayse.id,
      "sessions.create",
      { grantId: ayseGrant.id, cwd: "~" },
      uuid(),
    );
    await data(first, ayse.id, "sessions.send", { sessionId: session.id, text: "say bir" }, uuid());
    await until(async () => textsOf((await window(first, ayse.id, session.id)).items).includes("bir"), "bir");
    first.service(FLEET).retireGrant(ayseGrant.id);
    await first.close();
    hubs.splice(hubs.indexOf(first), 1);

    const second = await boot(w);
    await until(async () => (await statusOf(second, ayse.id, session.id)) === "stopped", "stopped");
    expect(second.service(RUNS).isLive(session.id)).toBe(false);
    expect(w.machine.runs.size).toBe(0);
    expect(() => second.service(FLEET).transportFor(ayseGrant.id)).toThrow("is removed");
  });

  test("removing access waits for Claude's quiet question about models and ends it early", async () => {
    const w = await world();
    const hub = await boot(w);
    const { ayse, ayseGrant } = await people(hub);
    const session = await data<SessionView>(
      hub,
      ayse.id,
      "sessions.create",
      { grantId: ayseGrant.id, cwd: "~" },
      uuid(),
    );
    const runs = hub.service(RUNS);
    const attach = w.machine.attach.bind(w.machine);
    let asked = false;
    w.machine.attach = async (runId, offsets) => {
      asked = true;
      return attach(runId, offsets, () => undefined);
    };
    const probe = runs.probe(session.id);
    await until(async () => asked, "the probe");
    const started = Date.now();
    expect(await runs.settleGrant(ayseGrant.id, 5000)).toBe(true);
    expect(Date.now() - started).toBeLessThan(4000);
    await probe;
    expect(w.machine.runs.size).toBe(0);
  });

  test("stopping ends the run with a notice and the next message resumes the claude session", async () => {
    const w = await world();
    const hub = await boot(w);
    const { ayse, ayseGrant } = await people(hub);
    const session = await data<SessionView>(
      hub,
      ayse.id,
      "sessions.create",
      { grantId: ayseGrant.id, cwd: "~" },
      uuid(),
    );
    await data(hub, ayse.id, "sessions.send", { sessionId: session.id, text: "say bir" }, uuid());
    await until(async () => textsOf((await window(hub, ayse.id, session.id)).items).includes("bir"), "reply");
    await data(hub, ayse.id, "sessions.stop", { sessionId: session.id }, uuid());
    await until(
      async () =>
        (await data<SessionView>(hub, ayse.id, "sessions.get", { sessionId: session.id })).state?.status ===
        "stopped",
      "stopped",
    );
    const { items } = await window(hub, ayse.id, session.id);
    expect(items.some((i) => i.kind === "notice" && i.visible)).toBe(true);
    await data(hub, ayse.id, "sessions.send", { sessionId: session.id, text: "say iki" }, uuid());
    await until(
      async () => textsOf((await window(hub, ayse.id, session.id)).items).includes("iki"),
      "second run reply",
    );
    const starts = w.machine.calls.filter((c) => c.startsWith("start"));
    expect(starts).toHaveLength(2);
    expect(starts[0]).toContain("--session-id");
    expect(starts[1]).toContain("--resume");
  });

  test("people only see and use their own sessions and machine access", async () => {
    const w = await world();
    const hub = await boot(w);
    const { ayse, mert, ayseGrant } = await people(hub);
    const session = await data<SessionView>(
      hub,
      ayse.id,
      "sessions.create",
      { grantId: ayseGrant.id, cwd: "~" },
      uuid(),
    );
    for (const [name, args] of [
      ["sessions.get", { sessionId: session.id }],
      ["sessions.window", { sessionId: session.id }],
      ["sessions.promptAbove", { sessionId: session.id, before: 9 }],
    ] as const) {
      expect((await op(hub, mert.id, name, args)).status).toBe(404);
    }
    expect(
      (await op(hub, mert.id, "sessions.send", { sessionId: session.id, text: "hi" }, uuid())).status,
    ).toBe(404);
    expect((await op(hub, mert.id, "sessions.delete", { sessionId: session.id }, uuid())).status).toBe(404);
    expect(
      (await op(hub, mert.id, "sessions.create", { grantId: ayseGrant.id, cwd: "~" }, uuid())).status,
    ).toBe(404);
    expect(await data(hub, mert.id, "sessions.list", {})).toEqual([]);
    expect(
      (await op(hub, ayse.id, "sessions.create", { grantId: ayseGrant.id, cwd: "relative" }, uuid())).status,
    ).toBe(400);
  });

  test("windows page backwards by visible items", async () => {
    const w = await world();
    const hub = await boot(w);
    const { ayse, ayseGrant } = await people(hub);
    const session = await data<SessionView>(
      hub,
      ayse.id,
      "sessions.create",
      { grantId: ayseGrant.id, cwd: "~" },
      uuid(),
    );
    for (const word of ["a", "b", "c"]) {
      await data(hub, ayse.id, "sessions.send", { sessionId: session.id, text: `say ${word}` }, uuid());
      await until(async () => textsOf((await window(hub, ayse.id, session.id)).items).includes(word), word);
      await until(
        async () =>
          (await data<SessionView>(hub, ayse.id, "sessions.get", { sessionId: session.id })).state?.status ===
          "ready",
        "ready",
      );
    }
    const all = await window(hub, ayse.id, session.id);
    expect(all.olderSeq).toBeNull();
    const last = await window(hub, ayse.id, session.id, 2);
    expect(last.items.filter((i) => i.visible)).toHaveLength(2);
    expect(last.olderSeq).not.toBeNull();
    const before = await window(hub, ayse.id, session.id, 150, last.olderSeq ?? 1);
    expect([...before.items, ...last.items].map((i) => i.seq)).toEqual(all.items.map((i) => i.seq));
  });

  test("the message above a point is the last one that Claude has read", async () => {
    const w = await world();
    const hub = await boot(w);
    const { ayse, ayseGrant } = await people(hub);
    const { id } = await data<SessionView>(
      hub,
      ayse.id,
      "sessions.create",
      { grantId: ayseGrant.id, cwd: "~" },
      uuid(),
    );
    const journal = hub.service(JOURNAL);
    const line = (kind: string, payload: object, more: Partial<EventInput> = {}): number =>
      journal.append(id, [
        {
          runId: null,
          stream: "hub",
          offFrom: null,
          offTo: null,
          kind,
          subtype: null,
          lane: "main",
          visible: false,
          opId: null,
          payload: JSON.stringify(payload),
          ...more,
        },
      ]).toSeq;
    const ask = (text: string, opId: string): number =>
      line(
        "user_input",
        { type: "user", message: { role: "user", content: [{ type: "text", text }] } },
        { visible: true, opId },
      );
    const moved = (opId: string, state: string): number =>
      line("command_lifecycle", { type: "command_lifecycle", command_uuid: opId, state });
    const above = async (before: number) =>
      (
        await data<{ prompt: { seq: number; text: string } | null }>(hub, ayse.id, "sessions.promptAbove", {
          sessionId: id,
          before,
        })
      ).prompt;
    const read = ask("r".repeat(3000), "read");
    moved("read", "started");
    const back = ask("geri alındı", "back");
    moved("back", "queued");
    moved("back", "cancelled");
    const lost = ask("ulaşmadı", "lost");
    line("notice", { opIds: ["lost"] }, { subtype: "delivery_dropped" });
    const waits = ask("sırada", "waits");
    const queued = moved("waits", "queued");
    expect(await above(read)).toBeNull();
    for (const before of [read + 1, back + 1, lost + 1, waits + 1, queued + 1, 9999]) {
      expect(await above(before)).toEqual({ seq: read, text: "r".repeat(2000) });
    }
    const begun = moved("waits", "started");
    expect(await above(begun)).toEqual({ seq: waits, text: "sırada" });
    expect((await op(hub, ayse.id, "sessions.promptAbove", { sessionId: id, before: 0 })).status).toBe(400);
  });

  test("options reach the live claude, survive a stop, and are checked at the door", async () => {
    const w = await world();
    const hub = await boot(w);
    const { ayse, ayseGrant } = await people(hub);
    const session = await data<SessionView>(
      hub,
      ayse.id,
      "sessions.create",
      { grantId: ayseGrant.id, cwd: "~" },
      uuid(),
    );
    const idle = await data<SessionView>(
      hub,
      ayse.id,
      "sessions.setOptions",
      { sessionId: session.id, effort: "low" },
      uuid(),
    );
    expect(idle.state?.effort).toBe("low");
    expect(w.machine.calls.filter((c) => c.startsWith("start"))).toHaveLength(0);
    await data(hub, ayse.id, "sessions.send", { sessionId: session.id, text: "say bir" }, uuid());
    await until(async () => textsOf((await window(hub, ayse.id, session.id)).items).includes("bir"), "reply");
    expect(w.machine.argvs[0]).toContain("low");
    expect(w.machine.argvs[0]).not.toContain("--model");
    expect(
      (await data<SessionView>(hub, ayse.id, "sessions.get", { sessionId: session.id })).state?.model,
    ).toBeNull();
    const changed = await data<SessionView>(
      hub,
      ayse.id,
      "sessions.setOptions",
      { sessionId: session.id, model: "opus", effort: "high", permissionMode: "plan" },
      uuid(),
    );
    expect(changed.state).toMatchObject({ model: "opus", effort: "high", permissionMode: "plan" });
    const fake = [...w.machine.runs.values()][0]?.fake;
    await until(async () => fake?.settings.effort === "high", "claude applies the options");
    expect(fake?.settings).toEqual({ model: "opus", permissionMode: "plan", effort: "high" });
    const { items } = await window(hub, ayse.id, session.id);
    const notice = items.findLast((i) => i.kind === "notice");
    expect(notice?.visible).toBe(false);
    expect(changed.state?.headSeq).toBe(notice?.seq);

    await data(hub, ayse.id, "sessions.send", { sessionId: session.id, text: "say iki" }, uuid());
    await until(async () => textsOf((await window(hub, ayse.id, session.id)).items).includes("iki"), "reply");
    expect(
      (await data<SessionView>(hub, ayse.id, "sessions.get", { sessionId: session.id })).state?.model,
    ).toBe("opus");
    await data(hub, ayse.id, "sessions.stop", { sessionId: session.id }, uuid());
    await data(hub, ayse.id, "sessions.send", { sessionId: session.id, text: "say üç" }, uuid());
    await until(async () => textsOf((await window(hub, ayse.id, session.id)).items).includes("üç"), "reply");
    const argv = w.machine.argvs[1] ?? [];
    expect(argv.slice(argv.indexOf("--permission-mode"), argv.indexOf("--permission-mode") + 2)).toEqual([
      "--permission-mode",
      "plan",
    ]);
    expect(argv.slice(argv.indexOf("--model"), argv.indexOf("--model") + 2)).toEqual(["--model", "opus"]);
    expect(argv.slice(argv.indexOf("--effort"), argv.indexOf("--effort") + 2)).toEqual(["--effort", "high"]);

    const reset = await data<SessionView>(
      hub,
      ayse.id,
      "sessions.setOptions",
      { sessionId: session.id, model: null },
      uuid(),
    );
    expect(reset.state?.model).toBeNull();
    const second = [...w.machine.runs.values()][1]?.fake;
    await until(
      async () => second?.settings.model === "claude-sonnet-5-5",
      "claude goes back to its default model",
    );

    for (const bad of [
      { sessionId: session.id },
      { sessionId: session.id, permissionMode: "bypassPermissions" },
      { sessionId: session.id, model: "opus; rm -rf ~" },
      { sessionId: session.id, effort: "Turbo!" },
    ]) {
      const refused = await op(hub, ayse.id, "sessions.setOptions", bad, uuid());
      expect(refused.body.err?.code).toBe("invalid");
    }
    const badCreate = await op(
      hub,
      ayse.id,
      "sessions.create",
      { grantId: ayseGrant.id, cwd: "~", effort: "Turbo!" },
      uuid(),
    );
    expect(badCreate.body.err?.code).toBe("invalid");
  });

  test("archiving stops the run, and an archived session takes no messages until it comes back", async () => {
    const w = await world();
    const hub = await boot(w);
    const { ayse, ayseGrant } = await people(hub);
    const session = await data<SessionView>(
      hub,
      ayse.id,
      "sessions.create",
      { grantId: ayseGrant.id, cwd: "~" },
      uuid(),
    );
    await data(hub, ayse.id, "sessions.send", { sessionId: session.id, text: "say bir" }, uuid());
    await until(async () => textsOf((await window(hub, ayse.id, session.id)).items).includes("bir"), "reply");
    const archived = await data<SessionView>(
      hub,
      ayse.id,
      "sessions.archive",
      { sessionId: session.id, archived: true },
      uuid(),
    );
    expect(archived.archived).toBe(true);
    expect(w.machine.calls).toContain("stop stopped");
    expect((await data<SessionView[]>(hub, ayse.id, "sessions.list", {})).map((s) => s.id)).toEqual([]);
    expect(
      (await data<SessionView[]>(hub, ayse.id, "sessions.list", { archived: true })).map((s) => s.id),
    ).toEqual([session.id]);
    const refused = await op(
      hub,
      ayse.id,
      "sessions.send",
      { sessionId: session.id, text: "say iki" },
      uuid(),
    );
    expect(refused.body.err?.code).toBe("conflict");
    await data(hub, ayse.id, "sessions.archive", { sessionId: session.id, archived: false }, uuid());
    await data(hub, ayse.id, "sessions.send", { sessionId: session.id, text: "say iki" }, uuid());
    await until(async () => textsOf((await window(hub, ayse.id, session.id)).items).includes("iki"), "reply");
  });

  test("deleting a session removes its history", async () => {
    const w = await world();
    const hub = await boot(w);
    const { ayse, ayseGrant } = await people(hub);
    const session = await data<SessionView>(
      hub,
      ayse.id,
      "sessions.create",
      { grantId: ayseGrant.id, cwd: "~" },
      uuid(),
    );
    await data(hub, ayse.id, "sessions.send", { sessionId: session.id, text: "say gidecek" }, uuid());
    await until(
      async () => textsOf((await window(hub, ayse.id, session.id)).items).includes("gidecek"),
      "reply",
    );
    await data(hub, ayse.id, "sessions.delete", { sessionId: session.id }, uuid());
    expect((await op(hub, ayse.id, "sessions.get", { sessionId: session.id })).status).toBe(404);
    const left = hub.db
      .query<{ n: number }, [string]>(
        "SELECT (SELECT count(*) FROM events WHERE session_id = ?1) + (SELECT count(*) FROM session_state WHERE session_id = ?1) + (SELECT count(*) FROM runs WHERE session_id = ?1) + (SELECT count(*) FROM outbox WHERE session_id = ?1) AS n",
      )
      .get(session.id);
    expect(left?.n).toBe(0);
  });

  test("a message in line is taken back alone and only by its sender, and an interrupt brings the rest back", async () => {
    const w = await world();
    const hub = await boot(w);
    const { ayse, mert, ayseGrant } = await people(hub);
    const session = await data<SessionView>(
      hub,
      ayse.id,
      "sessions.create",
      { grantId: ayseGrant.id, cwd: "~" },
      uuid(),
    );
    const sessionId = session.id;
    const send = async (text: string): Promise<string> => {
      const opId = uuid();
      await data(hub, ayse.id, "sessions.send", { sessionId, text }, opId);
      return opId;
    };
    await send("slow 60000");
    await until(async () => (await statusOf(hub, ayse.id, sessionId)) === "busy", "a running turn");
    const next = await send("say sıradaki");
    const last = await send("say sonuncu");
    const inLine = (id: string): boolean =>
      hub.db
        .query<{ n: number }, [string, string]>(
          "SELECT count(*) AS n FROM events WHERE kind = 'command_lifecycle' AND session_id = ? AND payload LIKE ?",
        )
        .get(sessionId, `%${id}%queued%`)?.n === 1;
    await until(async () => inLine(next) && inLine(last), "two messages in line");
    const takeBack = (userId: string, messageId: string) =>
      op(hub, userId, "sessions.takeBack", { sessionId, messageId }, uuid());
    expect((await takeBack(mert.id, next)).status).toBe(404);
    expect((await takeBack(ayse.id, next)).body).toMatchObject({
      data: { opIds: [next], text: "say sıradaki" },
    });
    expect((await takeBack(ayse.id, next)).body).toMatchObject({ data: { opIds: [] } });
    const hidden = uuid();
    await hub.service(RUNS).send(sessionId, "go on by yourself", hidden, true);
    await until(async () => inLine(hidden), "a hidden prompt in line");
    expect(await data<object>(hub, ayse.id, "sessions.interrupt", { sessionId }, uuid())).toEqual({
      opIds: [last],
      text: "say sonuncu",
    });
    await until(async () => (await statusOf(hub, ayse.id, sessionId)) === "ready", "a quiet session");
    const texts = textsOf((await window(hub, ayse.id, sessionId)).items);
    expect(texts.filter((text) => /sıradaki|sonuncu/.test(text))).toEqual([]);
  });

  test("a message is accepted before claude has started, and two quick ones reach it once each, in order", async () => {
    const w = await world();
    const hub = await boot(w);
    const { ayse, ayseGrant } = await people(hub);
    const session = await data<SessionView>(
      hub,
      ayse.id,
      "sessions.create",
      { grantId: ayseGrant.id, cwd: "~" },
      uuid(),
    );
    let open = (): void => undefined;
    w.machine.startGate = new Promise((resolve) => {
      open = resolve;
    });
    const first = await data<{ seq: number }>(
      hub,
      ayse.id,
      "sessions.send",
      { sessionId: session.id, text: "say bir" },
      uuid(),
    );
    const second = await data<{ seq: number }>(
      hub,
      ayse.id,
      "sessions.send",
      { sessionId: session.id, text: "say iki" },
      uuid(),
    );
    expect(second.seq).toBe(first.seq + 1);
    expect(w.machine.runs.size).toBe(0);
    const accepted = (await window(hub, ayse.id, session.id)).items;
    expect(accepted.map((i) => i.kind)).toEqual(["user_input", "user_input"]);
    expect(await statusOf(hub, ayse.id, session.id)).toBe("starting");
    open();
    await until(async () => {
      const texts = textsOf((await window(hub, ayse.id, session.id)).items);
      return texts.includes("bir") && texts.includes("iki");
    }, "both replies");
    const inputs = inputsOf(w);
    expect(inputs.filter((line) => line.includes("say bir"))).toHaveLength(1);
    expect(inputs.filter((line) => line.includes("say iki"))).toHaveLength(1);
    expect(inputs.findIndex((line) => line.includes("say bir"))).toBeLessThan(
      inputs.findIndex((line) => line.includes("say iki")),
    );
    expect(w.machine.calls.filter((c) => c.startsWith("start"))).toHaveLength(1);
  });

  test("a failed start is retried by the hub and the message arrives once", async () => {
    const w = await world();
    const hub = await boot(w);
    hub.service(RUNS).setRetryDelays([20, 20, 20]);
    const { ayse, ayseGrant } = await people(hub);
    const session = await data<SessionView>(
      hub,
      ayse.id,
      "sessions.create",
      { grantId: ayseGrant.id, cwd: "~" },
      uuid(),
    );
    w.machine.failStarts = 2;
    await data(hub, ayse.id, "sessions.send", { sessionId: session.id, text: "say sonunda" }, uuid());
    await until(
      async () => textsOf((await window(hub, ayse.id, session.id)).items).includes("sonunda"),
      "reply",
    );
    const { items } = await window(hub, ayse.id, session.id);
    expect(items.filter((i) => i.kind === "notice" && i.subtype === "delivery_retry")).toHaveLength(1);
    expect(failuresOf(items)).toEqual([]);
    expect(inputsOf(w).filter((line) => line.includes("say sonunda"))).toHaveLength(1);
    expect(w.machine.argvs.map((argv) => argv.at(-2))).toEqual(["--session-id"]);
    await until(async () => (await statusOf(hub, ayse.id, session.id)) === "ready", "ready");
  });

  test("the hub gives up after its retries, and the dropped message never fires later", async () => {
    const w = await world();
    const hub = await boot(w);
    hub.service(RUNS).setRetryDelays([10, 10]);
    const { ayse, ayseGrant } = await people(hub);
    const session = await data<SessionView>(
      hub,
      ayse.id,
      "sessions.create",
      { grantId: ayseGrant.id, cwd: "~" },
      uuid(),
    );
    w.machine.failStarts = 3;
    await data(hub, ayse.id, "sessions.send", { sessionId: session.id, text: "say kayıp" }, uuid());
    await until(
      async () => failuresOf((await window(hub, ayse.id, session.id)).items).includes("machine_offline"),
      "give up",
    );
    expect(await statusOf(hub, ayse.id, session.id)).toBe("failed");
    await data(hub, ayse.id, "sessions.send", { sessionId: session.id, text: "say yeni" }, uuid());
    await until(
      async () => textsOf((await window(hub, ayse.id, session.id)).items).includes("yeni"),
      "reply",
    );
    expect(inputsOf(w).filter((line) => line.includes("say kayıp"))).toHaveLength(0);
    expect(w.machine.argvs.map((argv) => argv.at(-2))).toEqual(["--session-id"]);
  });

  test("stopping while the hub waits to retry drops the waiting message", async () => {
    const w = await world();
    const hub = await boot(w);
    hub.service(RUNS).setRetryDelays([60_000]);
    const { ayse, ayseGrant } = await people(hub);
    const session = await data<SessionView>(
      hub,
      ayse.id,
      "sessions.create",
      { grantId: ayseGrant.id, cwd: "~" },
      uuid(),
    );
    w.machine.failStarts = 1;
    await data(hub, ayse.id, "sessions.send", { sessionId: session.id, text: "say bekleyen" }, uuid());
    await until(
      async () => (await statusOf(hub, ayse.id, session.id)) === "message_waiting",
      "waiting to retry",
    );
    await data(hub, ayse.id, "sessions.stop", { sessionId: session.id }, uuid());
    expect(await statusOf(hub, ayse.id, session.id)).toBe("stopped");
    const dropped = (await window(hub, ayse.id, session.id)).items.find(
      (item) => item.kind === "notice" && item.subtype === "delivery_dropped",
    );
    expect(JSON.parse(dropped?.payload ?? "{}")).toMatchObject({ count: 1, because: "stopped" });
    await data(hub, ayse.id, "sessions.send", { sessionId: session.id, text: "say sonraki" }, uuid());
    await until(
      async () => textsOf((await window(hub, ayse.id, session.id)).items).includes("sonraki"),
      "reply",
    );
    expect(inputsOf(w).filter((line) => line.includes("say bekleyen"))).toHaveLength(0);
  });

  test("a message the hub accepted but never handed to claude is delivered after a restart", async () => {
    const w = await world();
    const first = await boot(w);
    first.service(RUNS).setRetryDelays([60_000]);
    const { ayse, ayseGrant } = await people(first);
    const session = await data<SessionView>(
      first,
      ayse.id,
      "sessions.create",
      { grantId: ayseGrant.id, cwd: "~" },
      uuid(),
    );
    w.machine.failStarts = 1;
    await data(first, ayse.id, "sessions.send", { sessionId: session.id, text: "say yeniden" }, uuid());
    await until(
      async () => (await statusOf(first, ayse.id, session.id)) === "message_waiting",
      "waiting to retry",
    );
    await first.close();
    hubs.splice(hubs.indexOf(first), 1);

    const second = await boot(w);
    await until(
      async () => textsOf((await window(second, ayse.id, session.id)).items).includes("yeniden"),
      "reply after the restart",
    );
    const { items } = await window(second, ayse.id, session.id);
    expect(items.filter((i) => i.kind === "user_input")).toHaveLength(1);
    expect(inputsOf(w).filter((line) => line.includes("say yeniden"))).toHaveLength(1);
  });

  test("Claude's own model and effort reach the session, and its settings reply never reaches the journal", async () => {
    const w = await world();
    const hub = await boot(w);
    const { ayse, ayseGrant } = await people(hub);
    const session = await data<SessionView>(
      hub,
      ayse.id,
      "sessions.create",
      { grantId: ayseGrant.id, cwd: "~" },
      uuid(),
    );
    expect(session.state?.appliedModel).toBeNull();
    await data(hub, ayse.id, "sessions.send", { sessionId: session.id, text: "say bir" }, uuid());
    await until(async () => {
      const state = (await data<SessionView>(hub, ayse.id, "sessions.get", { sessionId: session.id })).state;
      return state?.appliedModel === "claude-sonnet-5-5" && state.appliedEffort === "medium";
    }, "the applied model");
    const view = await data<SessionView>(hub, ayse.id, "sessions.get", { sessionId: session.id });
    expect(view.state?.model).toBeNull();
    await data(hub, ayse.id, "sessions.setOptions", { sessionId: session.id, model: "opus" }, uuid());
    await until(
      async () =>
        (await data<SessionView>(hub, ayse.id, "sessions.get", { sessionId: session.id })).state
          ?.appliedModel === "claude-opus-5-5",
      "the new model applied",
    );
    const catalog = await data<{ models: { value: string; resolved: string | null; label: string }[] }>(
      hub,
      ayse.id,
      "sessions.models",
      { sessionId: session.id },
    );
    expect(catalog.models.map((model) => model.value)).toEqual(["default", "opus", "sonnet", "haiku"]);
    expect(catalog.models[2]).toMatchObject({ resolved: "claude-sonnet-5-5", label: "Sonnet" });
    const leaked = hub.db
      .query<{ n: number }, []>(
        "SELECT count(*) AS n FROM events WHERE payload LIKE '%fake-settings-secret%'",
      )
      .get();
    expect(leaked?.n).toBe(0);
    expect(JSON.stringify(await window(hub, ayse.id, session.id))).not.toContain("fake-settings-secret");
    const next = await data<SessionView>(
      hub,
      ayse.id,
      "sessions.create",
      { grantId: ayseGrant.id, cwd: "~", model: null },
      uuid(),
    );
    expect(next.state).toMatchObject({
      model: null,
      appliedModel: "claude-sonnet-5-5",
      appliedEffort: "medium",
    });
  });

  test("before any run, asking for the models starts Claude quietly once for the machine and leaves nothing behind", async () => {
    const w = await world();
    const hub = await boot(w);
    const { ayse, ayseGrant } = await people(hub);
    const create = (cwd: string) =>
      data<SessionView>(hub, ayse.id, "sessions.create", { grantId: ayseGrant.id, cwd }, uuid());
    const first = await create("~/proje");
    const second = await create("~/diger");
    const models = (sessionId: string) =>
      data<{ models: { value: string }[] }>(hub, ayse.id, "sessions.models", { sessionId });
    const [a, b] = await Promise.all([models(first.id), models(second.id)]);
    expect(a.models.map((model) => model.value)).toEqual(["default", "opus", "sonnet", "haiku"]);
    expect(b.models.map((model) => model.value)).toEqual(["default", "opus", "sonnet", "haiku"]);
    expect(w.machine.probes).toHaveLength(1);
    for (const session of [first, second]) {
      expect(
        (await data<SessionView>(hub, ayse.id, "sessions.get", { sessionId: session.id })).state,
      ).toMatchObject({
        appliedModel: "claude-sonnet-5-5",
        appliedEffort: "medium",
        ultracodeAvailable: true,
      });
    }
    expect(w.machine.calls.filter((call) => call.startsWith("start"))).toEqual([]);
    await until(async () => w.machine.runs.size === 0, "the quiet run forgotten");
    const third = await create("~/ucuncu");
    expect(third.state).toMatchObject({ appliedModel: "claude-sonnet-5-5", ultracodeAvailable: true });
    await data(hub, ayse.id, "sessions.send", { sessionId: first.id, text: "say ilk" }, uuid());
    await until(async () => textsOf((await window(hub, ayse.id, first.id)).items).includes("ilk"), "reply");
    expect(w.machine.argvs.map((argv) => argv.at(-2))).toEqual(["--session-id"]);
    expect(w.machine.probes).toHaveLength(1);
  });

  test("the switch follows what Claude applies, and options chosen while Claude starts are not lost", async () => {
    const w = await world();
    const hub = await boot(w);
    const { ayse, ayseGrant } = await people(hub);
    const session = await data<SessionView>(
      hub,
      ayse.id,
      "sessions.create",
      { grantId: ayseGrant.id, cwd: "~" },
      uuid(),
    );
    let open = (): void => undefined;
    w.machine.startGate = new Promise((resolve) => {
      open = resolve;
    });
    await data(hub, ayse.id, "sessions.send", { sessionId: session.id, text: "say bir" }, uuid());
    await until(
      async () =>
        (await data<SessionView>(hub, ayse.id, "sessions.get", { sessionId: session.id })).state?.status ===
        "starting",
      "starting",
    );
    const chosen = await op(
      hub,
      ayse.id,
      "sessions.setOptions",
      { sessionId: session.id, effort: "high" },
      uuid(),
    );
    expect(chosen.status).toBe(200);
    open();
    await until(async () => textsOf((await window(hub, ayse.id, session.id)).items).includes("bir"), "reply");
    const fake = [...w.machine.runs.values()][0]?.fake;
    await until(async () => fake?.settings.effort === "high", "the effort chosen during the start");
    if (fake !== undefined) {
      fake.honoursUltracode = false;
    }
    await data(hub, ayse.id, "sessions.setOptions", { sessionId: session.id, ultracode: true }, uuid());
    await until(
      async () =>
        (await data<SessionView>(hub, ayse.id, "sessions.get", { sessionId: session.id })).state
          ?.ultracode === false,
      "the switch back off because claude did not apply it",
    );
  });

  test("Ultracode is kept by the hub and turned on again in every new Claude of the session", async () => {
    const w = await world();
    const hub = await boot(w);
    const { ayse, ayseGrant } = await people(hub);
    const session = await data<SessionView>(
      hub,
      ayse.id,
      "sessions.create",
      { grantId: ayseGrant.id, cwd: "~" },
      uuid(),
    );
    await data(hub, ayse.id, "sessions.send", { sessionId: session.id, text: "say bir" }, uuid());
    await until(async () => textsOf((await window(hub, ayse.id, session.id)).items).includes("bir"), "reply");
    await until(
      async () =>
        (await data<SessionView>(hub, ayse.id, "sessions.get", { sessionId: session.id })).state
          ?.ultracodeAvailable === true,
      "ultracode available",
    );
    const on = await data<SessionView>(
      hub,
      ayse.id,
      "sessions.setOptions",
      { sessionId: session.id, ultracode: true },
      uuid(),
    );
    expect(on.state?.ultracode).toBe(true);
    const first = [...w.machine.runs.values()][0]?.fake;
    await until(async () => first?.ultracodeOn === true, "claude turns ultracode on");
    await data(hub, ayse.id, "sessions.setOptions", { sessionId: session.id, effort: "high" }, uuid());
    await until(async () => first?.settings.effort === "high", "the effort applied");
    expect(first?.ultracodeOn).toBe(true);
    await data(hub, ayse.id, "sessions.stop", { sessionId: session.id }, uuid());
    await data(hub, ayse.id, "sessions.send", { sessionId: session.id, text: "say iki" }, uuid());
    await until(async () => textsOf((await window(hub, ayse.id, session.id)).items).includes("iki"), "reply");
    const second = [...w.machine.runs.values()][1]?.fake;
    expect(second?.ultracodeOn).toBe(true);
    await data(hub, ayse.id, "sessions.setOptions", { sessionId: session.id, ultracode: false }, uuid());
    await until(async () => second?.ultracodeOn === false, "claude turns ultracode off");
  });

  test("quick option changes land in the order they were sent", async () => {
    const w = await world();
    const hub = await boot(w);
    const { ayse, ayseGrant } = await people(hub);
    const session = await data<SessionView>(
      hub,
      ayse.id,
      "sessions.create",
      { grantId: ayseGrant.id, cwd: "~" },
      uuid(),
    );
    await data(hub, ayse.id, "sessions.send", { sessionId: session.id, text: "say bir" }, uuid());
    await until(async () => textsOf((await window(hub, ayse.id, session.id)).items).includes("bir"), "reply");
    const modes = ["acceptEdits", "plan", "auto", "default", "plan"];
    await Promise.all(
      modes.map((permissionMode) =>
        data(hub, ayse.id, "sessions.setOptions", { sessionId: session.id, permissionMode }, uuid()),
      ),
    );
    expect(
      (await data<SessionView>(hub, ayse.id, "sessions.get", { sessionId: session.id })).state
        ?.permissionMode,
    ).toBe("plan");
    const fake = [...w.machine.runs.values()][0]?.fake;
    await until(async () => fake?.settings.permissionMode === "plan", "claude in the last mode");
  });

  test("folders on a machine are listed only for the person's own access, with the path passed as one argument", async () => {
    const hub = await boot(await world());
    const { ayse, mert, ayseGrant } = await people(hub);
    const asked: string[] = [];
    let down = false;
    hub.service(FLEET).setConnector(() =>
      stubTransport({
        exec: async (command) => {
          asked.push(command);
          if (down) {
            throw new SshError("unreachable", "no route to host");
          }
          const fields = [
            "/apex-folders",
            "/home/dev",
            "ok",
            "/home/dev/proje x",
            "src",
            ".git",
            "/end",
            "2",
            "",
          ];
          return { code: 0, signal: null, lost: false, stdout: fields.join("\0"), stderr: "" };
        },
      }),
    );
    const listing = await data(hub, ayse.id, "sessions.folders", {
      grantId: ayseGrant.id,
      path: "~/proje x",
    });
    expect(listing).toEqual({
      home: "/home/dev",
      status: "ok",
      path: "/home/dev/proje x",
      folders: [".git", "src"],
      total: 2,
    });
    expect(asked.at(-1)?.endsWith(" apex '~/proje x'")).toBe(true);
    expect(
      (await op(hub, mert.id, "sessions.folders", { grantId: ayseGrant.id, path: "~" })).body.err?.code,
    ).toBe("not_found");
    for (const path of ["proje", "~x", "./a"]) {
      expect(
        (await op(hub, ayse.id, "sessions.folders", { grantId: ayseGrant.id, path })).body.err?.code,
      ).toBe("invalid");
    }
    down = true;
    const offline = await op(hub, ayse.id, "sessions.folders", { grantId: ayseGrant.id, path: "~" });
    expect(offline.body.err?.code).toBe("machine_offline");
    expect(asked).toHaveLength(2);
  });

  test("a line the hub cannot handle is kept aside, and the session goes on with the lines around it", async () => {
    const w = await world();
    const hub = await boot(w);
    const { ayse, ayseGrant } = await people(hub);
    const session = await data<SessionView>(
      hub,
      ayse.id,
      "sessions.create",
      { grantId: ayseGrant.id, cwd: "~" },
      uuid(),
    );
    const say = async (word: string): Promise<void> => {
      await data(hub, ayse.id, "sessions.send", { sessionId: session.id, text: `say ${word}` }, uuid());
      await until(async () => textsOf((await window(hub, ayse.id, session.id)).items).includes(word), word);
      await until(async () => (await statusOf(hub, ayse.id, session.id)) === "ready", "ready");
    };
    await say("bir");
    const projections = hub.service(PROJECTIONS);
    const apply = projections.applyLines.bind(projections);
    const spy = spyOn(projections, "applyLines").mockImplementation((sessionId, lines) => {
      if (lines.some((line) => line.classified.json?.poison === true)) {
        throw new TypeError("cannot read this line");
      }
      return apply(sessionId, lines);
    });
    const text = (word: string) => ({
      type: "assistant",
      message: { id: word, content: [{ type: "text", text: word }] },
    });
    print(
      w,
      [text("once"), { type: "system", poison: true }, text("sonra")].map((line) => JSON.stringify(line)),
    );
    await until(
      async () => textsOf((await window(hub, ayse.id, session.id)).items).includes("sonra"),
      "the line after",
    );
    expect(textsOf((await window(hub, ayse.id, session.id)).items)).toContain("once");
    spy.mockRestore();

    const odd = { name: { toString: null, valueOf: null }, type: "tool_use" };
    print(w, [
      JSON.stringify({ type: "assistant", message: { id: "odd", content: [odd] } }),
      ...[1_798_300_800.5, 1e17, 1e300, -1].map((resetsAt) =>
        JSON.stringify({ type: "rate_limit_event", rate_limit_info: { status: "rejected", resetsAt } }),
      ),
    ]);
    await say("iki");
    expect(await statusOf(hub, ayse.id, session.id)).toBe("ready");
  });

  test("thousands of tiny lines in one chunk are stored together, and empty lines are not stored", async () => {
    const w = await world();
    const hub = await boot(w);
    const { ayse, ayseGrant } = await people(hub);
    const session = await data<SessionView>(
      hub,
      ayse.id,
      "sessions.create",
      { grantId: ayseGrant.id, cwd: "~" },
      uuid(),
    );
    await data(hub, ayse.id, "sessions.send", { sessionId: session.id, text: "say bir" }, uuid());
    await until(async () => textsOf((await window(hub, ayse.id, session.id)).items).includes("bir"), "bir");
    await until(async () => (await statusOf(hub, ayse.id, session.id)) === "ready", "ready");
    const journal = hub.service(JOURNAL);
    const append = spyOn(journal, "append");
    const before = journal.head(session.id);
    print(w, [...Array.from({ length: 3000 }, () => ""), ...Array.from({ length: 3000 }, () => "x")]);
    expect(journal.head(session.id) - before).toBe(3000);
    expect(append.mock.calls.length).toBe(1);
    print(
      w,
      Array.from({ length: 3000 }, () => ""),
    );
    expect(journal.head(session.id) - before).toBe(3000);
    append.mockRestore();
    await data(hub, ayse.id, "sessions.send", { sessionId: session.id, text: "say iki" }, uuid());
    await until(async () => textsOf((await window(hub, ayse.id, session.id)).items).includes("iki"), "iki");
  });
});
