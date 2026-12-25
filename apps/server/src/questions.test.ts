import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { type ItemLike, presentItems, type Row } from "@apex-hub/core-transcript";
import { ANSWER_LIMITS, FORM_TOOL } from "@apex-hub/protocol";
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
  type WindowItem,
  type World,
  window,
  world,
} from "./test-support";

afterEach(cleanup);

type Hub = Awaited<ReturnType<typeof boot>>;
type Permission = Extract<Row, { type: "permission" }>;

const COLOUR = "Which colour should the save button have?";
const PAGES = "Which pages should get the new button?";
const ANSWERS = { [COLOUR]: "Blue (Recommended)", [PAGES]: "Settings, Profile, my own, with a comma" };

const runOf = (w: World) => {
  const run = [...w.machine.runs.values()].at(-1);
  if (run === undefined) {
    throw new Error("no run");
  }
  return run;
};
const print = (w: World, ...lines: object[]): void => {
  const run = runOf(w);
  for (const line of lines) {
    run.emit(line);
  }
};
const answersSent = (w: World): { id: string; response: Record<string, unknown> }[] =>
  [...w.machine.runs.values()]
    .flatMap((run) => run.inputs)
    .map((line) => JSON.parse(line))
    .filter((line) => line.type === "control_response")
    .map((line) => ({ id: line.response.request_id, response: line.response.response }));
const flagOf = (argv: readonly string[] | undefined, name: string): string | undefined =>
  argv?.[argv.indexOf(name) + 1];

async function open(w: World, hub: Hub, options: object = {}) {
  const found = await people(hub);
  const session = await data<SessionView>(
    hub,
    found.ayse.id,
    "sessions.create",
    { grantId: found.ayseGrant.id, cwd: "~", ...options },
    uuid(),
  );
  const userId = found.ayse.id;
  return { w, hub, userId, sessionId: session.id, ...found };
}
type Open = Awaited<ReturnType<typeof open>>;

const stateOf = async ({ userId, sessionId }: Open, hub: Hub) =>
  (await data<SessionView>(hub, userId, "sessions.get", { sessionId })).state;
const itemsOf = async ({ userId, sessionId }: Open, hub: Hub): Promise<readonly WindowItem[]> =>
  (await window(hub, userId, sessionId)).items;
const send = ({ userId, sessionId }: Open, hub: Hub, text: string) =>
  data(hub, userId, "sessions.send", { sessionId, text }, uuid());
const said = (o: Open, hub: Hub, text: string) =>
  until(async () => textsOf(await itemsOf(o, hub)).some((shown) => shown.includes(text)), text);
const waiting = async (o: Open, hub: Hub): Promise<string> => {
  await until(async () => (await stateOf(o, hub))?.status === "waiting_answer", "a request");
  return (await stateOf(o, hub))?.pending.at(-1)?.requestId ?? "";
};
const answer = ({ userId, sessionId }: Open, hub: Hub, requestId: string, reply: object) =>
  op(hub, userId, "sessions.answer", { sessionId, requestId, ...reply }, uuid());
const setMode = ({ userId, sessionId }: Open, hub: Hub, permissionMode: string) =>
  op(hub, userId, "sessions.setOptions", { sessionId, permissionMode }, uuid());
const cards = async (o: Open, hub: Hub): Promise<Permission[]> => {
  const items = (await itemsOf(o, hub)).map(
    (item): ItemLike => ({ ...item, ts: 0, lane: "main", opId: item.opId }),
  );
  return presentItems(items).filter((row) => row.type === "permission");
};

describe("answering the question of an MCP server", () => {
  test("a form goes back as the server asked for it, a wrong one is refused, and the card stays answered", async () => {
    const w = await world();
    const hub = await boot(w);
    const o = await open(w, hub);
    await send(o, hub, "form");
    const requestId = await waiting(o, hub);
    expect((await stateOf(o, hub))?.pending.at(-1)).toMatchObject({
      toolName: FORM_TOOL,
      about: "Which table do you want for the team dinner?",
    });
    const values = { name: "Ada", guests: 3, window: false, room: "hall", extras: ["cake"] };
    for (const reply of [
      { allow: true },
      { allow: true, form: { ...values, guests: 99 } },
      { allow: true, form: { ...values, room: "roof" } },
      { allow: true, form: { ...values, name: { first: "Ada" } } },
      { allow: true, answers: ANSWERS },
      { allow: true, always: true, form: values },
      { allow: false, form: values },
    ]) {
      expect((await answer(o, hub, requestId, reply)).body.err?.code).toBe("invalid");
    }
    expect(answersSent(w)).toEqual([]);
    const done = await answer(o, hub, requestId, { allow: true, form: { ...values, secret: "x" } });
    expect(done.body.ok).toBe(true);
    expect(answersSent(w)).toEqual([{ id: requestId, response: { action: "accept", content: values } }]);
    await said(o, hub, "The server has its answer.");
    expect(await cards(o, hub)).toMatchObject([{ toolName: FORM_TOOL, requestId, outcome: "allowed" }]);
  });

  test("a page or a form can be declined, a page is accepted without values, and other tools take no form", async () => {
    const w = await world();
    const hub = await boot(w);
    const o = await open(w, hub);
    await send(o, hub, "form");
    const form = await waiting(o, hub);
    expect((await answer(o, hub, form, { allow: false })).body.ok).toBe(true);
    await said(o, hub, "The server got no answer.");
    await send(o, hub, "page");
    const page = await waiting(o, hub);
    expect((await answer(o, hub, page, { allow: true })).body.ok).toBe(true);
    await said(o, hub, "The server has its answer.");
    expect(answersSent(w)).toEqual([
      { id: form, response: { action: "decline" } },
      { id: page, response: { action: "accept" } },
    ]);
    await send(o, hub, "tool ls");
    const tool = await waiting(o, hub);
    expect((await answer(o, hub, tool, { allow: true, form: {} })).body.err?.code).toBe("invalid");
  });
});

describe("answering claude's questions", () => {
  test("answers go to claude inside the question it asked, and every reload shows them", async () => {
    const w = await world();
    const hub = await boot(w);
    const o = await open(w, hub);
    await send(o, hub, "ask");
    const requestId = await waiting(o, hub);
    const refused = [
      { allow: true },
      { allow: true, updatedInput: { questions: [], answers: ANSWERS } },
      { allow: true, answers: { [COLOUR]: "Green" } },
      { allow: true, answers: { ...ANSWERS, "Delete everything?": "Yes" } },
      { allow: true, answers: { ...ANSWERS, [PAGES]: "x".repeat(ANSWER_LIMITS.chars + 1) } },
      {
        allow: true,
        answers: Object.fromEntries(
          Array.from({ length: ANSWER_LIMITS.entries + 1 }, (_, at) => [`${at}?`, "x"]),
        ),
      },
      { allow: false, answers: ANSWERS },
    ];
    for (const reply of refused) {
      expect((await answer(o, hub, requestId, reply)).body.err?.code).toBe("invalid");
    }
    expect(answersSent(w)).toEqual([]);
    expect((await stateOf(o, hub))?.status).toBe("waiting_answer");

    const done = await answer(o, hub, requestId, {
      allow: true,
      answers: ANSWERS,
      updatedInput: { questions: [{ question: "Delete everything?" }] },
    });
    expect(done.status).toBe(200);
    await said(o, hub, "Settings, Profile, my own, with a comma");
    const [card] = await cards(o, hub);
    const [sent] = answersSent(w);
    expect(sent?.id).toBe(requestId);
    expect(sent?.response).toEqual({
      behavior: "allow",
      updatedInput: { ...Object(card?.input), answers: ANSWERS },
    });
    expect(card).toMatchObject({ requestId, outcome: "allowed", answers: ANSWERS, note: null });
  });

  test("two browsers at once: one answer reaches claude, the other hears it is answered", async () => {
    const w = await world();
    const hub = await boot(w);
    const o = await open(w, hub);
    await send(o, hub, "ask");
    const requestId = await waiting(o, hub);
    const other = { ...ANSWERS, [COLOUR]: "Green" };
    const both = await Promise.all([
      answer(o, hub, requestId, { allow: true, answers: ANSWERS }),
      answer(o, hub, requestId, { allow: true, answers: other }),
      answer(o, hub, requestId, { allow: false }),
    ]);
    expect(both.map((result) => result.body.err?.code ?? "ok")).toEqual([
      "ok",
      "already_answered",
      "already_answered",
    ]);
    expect(answersSent(w)).toHaveLength(1);
    expect((await cards(o, hub))[0]?.answers).toEqual(ANSWERS);
  });

  test("when the first answer does not get through, the second one does", async () => {
    const w = await world();
    const hub = await boot(w);
    const o = await open(w, hub);
    await send(o, hub, "ask");
    const requestId = await waiting(o, hub);
    w.machine.failNextSend = true;
    const other = { ...ANSWERS, [COLOUR]: "Green" };
    const both = await Promise.all([
      answer(o, hub, requestId, { allow: true, answers: ANSWERS }),
      answer(o, hub, requestId, { allow: true, answers: other }),
    ]);
    expect(both.map((result) => result.body.err?.code ?? "ok")).toEqual(["delivery_failed", "ok"]);
    expect((await cards(o, hub))[0]?.answers).toEqual(other);
  });

  test("skipping tells claude so, and only a typed reason is shown as the person's words", async () => {
    const w = await world();
    const hub = await boot(w);
    const o = await open(w, hub);
    await send(o, hub, "ask");
    expect((await answer(o, hub, await waiting(o, hub), { allow: false })).status).toBe(200);
    await said(o, hub, "No answers: The user skipped the questions.");
    expect((await cards(o, hub))[0]).toMatchObject({ outcome: "denied", answers: null, note: null });
  });

  test("a background agent's question can be answered long after its turn, also after a hub restart", async () => {
    const w = await world();
    const hub = await boot(w);
    const o = await open(w, hub);
    await send(o, hub, "say bir");
    await said(o, hub, "bir");
    const input = { questions: [{ question: "Which file?", header: "File", options: [] }], depth: 1 };
    print(
      w,
      {
        type: "system",
        subtype: "task_started",
        task_id: "a1",
        tool_use_id: "toolu_a1",
        description: "Look around",
        is_backgrounded: true,
      },
      {
        type: "control_request",
        request_id: "from-agent",
        request: { subtype: "can_use_tool", tool_name: "AskUserQuestion", input, agent_id: "a1" },
      },
    );
    await waiting(o, hub);
    for (const text of ["iki", "üç"]) {
      await send(o, hub, `say ${text}`);
      await said(o, hub, text);
    }
    await hubs.splice(0)[0]?.close();
    const again = await boot(w);
    await until(async () => (await stateOf(o, again))?.status === "waiting_answer", "the request");
    const answers = { "Which file?": "note.txt" };
    await until(
      async () => (await answer(o, again, "from-agent", { allow: true, answers })).status === 200,
      "the answer",
    );
    expect(answersSent(w).at(-1)).toEqual({
      id: "from-agent",
      response: { behavior: "allow", updatedInput: { ...input, answers } },
    });
    expect((await stateOf(o, again))?.pending).toEqual([]);
  });
});

describe("plans and the permission mode", () => {
  test("an approved plan goes back unchanged, and the session follows claude's new mode, also after a hub restart", async () => {
    const w = await world();
    const hub = await boot(w);
    const o = await open(w, hub, { permissionMode: "plan" });
    await send(o, hub, "plan");
    const requestId = await waiting(o, hub);
    expect((await stateOf(o, hub))?.permissionMode).toBe("plan");
    await answer(o, hub, requestId, { allow: true, updatedInput: { plan: "# Something else" } });
    await said(o, hub, "The plan is approved.");
    const [card] = await cards(o, hub);
    expect(answersSent(w)[0]?.response).toEqual({ behavior: "allow", updatedInput: card?.input });
    expect(card).toMatchObject({ toolName: "ExitPlanMode", outcome: "allowed", answers: null, note: null });
    expect((await stateOf(o, hub))?.permissionMode).toBe("default");

    await hubs.splice(0)[0]?.close();
    const again = await boot(w);
    expect((await stateOf(o, again))?.permissionMode).toBe("default");
    await data(again, o.userId, "sessions.stop", { sessionId: o.sessionId }, uuid());
    await send(o, again, "say sonra");
    await said(o, again, "sonra");
    expect(w.machine.argvs.map((argv) => flagOf(argv, "--permission-mode"))).toEqual(["plan", "default"]);
  });

  test("a mode claude changed while the hub was away is right after the hub is back", async () => {
    const w = await world();
    const hub = await boot(w);
    const o = await open(w, hub, { permissionMode: "plan" });
    await send(o, hub, "say bir");
    await said(o, hub, "bir");
    await hubs.splice(0)[0]?.close();
    print(w, { type: "system", subtype: "status", status: null, permissionMode: "acceptEdits" });
    const again = await boot(w);
    await until(async () => (await stateOf(o, again))?.permissionMode === "acceptEdits", "the new mode");
  });

  test("a plan sent back keeps plan mode, and claude and every browser get the reason", async () => {
    const w = await world();
    const hub = await boot(w);
    const o = await open(w, hub, { permissionMode: "plan" });
    await send(o, hub, "plan");
    const reason = "Dosyanın adı c.txt olsun";
    await answer(o, hub, await waiting(o, hub), { allow: false, message: reason });
    await said(o, hub, `The plan needs a change: ${reason}`);
    expect((await cards(o, hub))[0]).toMatchObject({ outcome: "denied", note: reason });
    expect((await stateOf(o, hub))?.permissionMode).toBe("plan");
  });

  test("a mode the person just chose is not undone by an older line, and claude's later changes count again", async () => {
    const w = await world();
    const hub = await boot(w);
    const o = await open(w, hub);
    await send(o, hub, "say bir");
    await said(o, hub, "bir");
    const mode = async () => (await stateOf(o, hub))?.permissionMode;
    const status = (permissionMode: string) => ({
      type: "system",
      subtype: "status",
      status: null,
      permissionMode,
    });
    const fake = runOf(w).fake;
    const read = fake.input.bind(fake);
    const held: string[] = [];
    const slow = spyOn(fake, "input").mockImplementation((line) => {
      held.push(line);
    });
    await setMode(o, hub, "plan");
    await setMode(o, hub, "acceptEdits");
    await until(async () => held.filter((line) => line.includes("set_permission_mode")).length === 2, "both");
    print(w, status("default"), { ...status("plan"), subtype: "init" });
    await said(o, hub, "bir");
    expect(await mode()).toBe("acceptEdits");
    slow.mockRestore();
    for (const line of held) {
      read(line);
    }
    expect(fake.settings.permissionMode).toBe("acceptEdits");
    expect(await mode()).toBe("acceptEdits");
    print(w, status("teleport"), { ...status("auto"), parent_tool_use_id: "toolu_1" });
    expect(await mode()).toBe("acceptEdits");
    print(w, status("plan"));
    expect(await mode()).toBe("plan");
  });

  test("a mode chosen while the hub loses claude still wins over older lines and reaches claude later", async () => {
    const w = await world();
    const hub = await boot(w);
    const o = await open(w, hub);
    await send(o, hub, "say bir");
    await said(o, hub, "bir");
    w.machine.failNextSend = true;
    expect((await setMode(o, hub, "plan")).body).toMatchObject({
      data: { later: { problem: "machine_lost" }, state: { permissionMode: "plan" } },
    });
    await hubs.splice(0)[0]?.close();
    print(w, { type: "system", subtype: "init", permissionMode: "default" });
    const again = await boot(w);
    await until(async () => runOf(w).fake.settings.permissionMode === "plan", "claude in the chosen mode");
    expect((await stateOf(o, again))?.permissionMode).toBe("plan");
    print(w, { type: "system", subtype: "status", status: null, permissionMode: "default" });
    await until(async () => (await stateOf(o, again))?.permissionMode === "default", "claude's own change");
  });

  test("a mode whose message was lost reaches claude again without a restart, and claude's word counts after it", async () => {
    const w = await world();
    const hub = await boot(w);
    const o = await open(w, hub);
    await send(o, hub, "say bir");
    await said(o, hub, "bir");
    w.machine.failNextSend = true;
    expect((await setMode(o, hub, "plan")).body).toMatchObject({
      data: { later: { problem: "machine_lost" }, state: { permissionMode: "plan" } },
    });
    await until(async () => runOf(w).fake.settings.permissionMode === "plan", "claude in the chosen mode");
    await until(async () => (await stateOf(o, hub))?.status === "ready", "the link");
    print(w, { type: "system", subtype: "status", status: null, permissionMode: "acceptEdits" });
    await until(async () => (await stateOf(o, hub))?.permissionMode === "acceptEdits", "claude's own change");
  });

  test("a mode claude refuses goes back to the last one it reported, says so, and is not remembered", async () => {
    const w = await world();
    const hub = await boot(w);
    const o = await open(w, hub);
    await send(o, hub, "say bir");
    await said(o, hub, "bir");
    const fake = runOf(w).fake;
    const read = fake.input.bind(fake);
    const refusing = spyOn(fake, "input").mockImplementation((line) => {
      const json = JSON.parse(line);
      if (json.request?.subtype !== "set_permission_mode") {
        read(line);
        return;
      }
      print(
        w,
        { type: "system", subtype: "status", status: null, permissionMode: "acceptEdits" },
        {
          type: "control_response",
          response: { subtype: "error", request_id: json.request_id, error: "not allowed here" },
        },
      );
    });
    await setMode(o, hub, "plan");
    await until(async () => (await stateOf(o, hub))?.permissionMode === "acceptEdits", "the mode before");
    const notices = (await window(hub, o.userId, o.sessionId)).items.filter(
      (item) => item.subtype === "mode_refused",
    );
    expect(notices.map((item) => [item.visible, JSON.parse(item.payload)])).toEqual([
      [true, { mode: "plan", now: "acceptEdits" }],
    ]);
    const start = async () =>
      (
        await data<SessionView>(
          hub,
          o.userId,
          "sessions.create",
          { grantId: o.ayseGrant.id, cwd: "~" },
          uuid(),
        )
      ).state?.permissionMode;
    expect(await start()).toBe("default");
    refusing.mockRestore();
    await setMode(o, hub, "plan");
    await until(async () => (await start()) === "plan", "the accepted mode to be remembered");
  });

  test("an answer given while the hub takes claude up again waits for it", async () => {
    const w = await world();
    const hub = await boot(w);
    const o = await open(w, hub);
    await send(o, hub, "ask");
    const requestId = await waiting(o, hub);
    await hubs.splice(0)[0]?.close();
    const attach = w.machine.attach.bind(w.machine);
    const slow = Promise.withResolvers<void>();
    w.machine.attach = async (...args) => {
      await slow.promise;
      return attach(...args);
    };
    const again = await boot(w);
    const reply = answer(o, again, requestId, { allow: true, answers: ANSWERS });
    await Bun.sleep(50);
    slow.resolve();
    expect((await reply).body.ok).toBe(true);
    expect(answersSent(w)).toHaveLength(1);
  });
});

describe("remembered choices", () => {
  const create = async (
    o: Open,
    hub: Hub,
    options: object = {},
    userId = o.userId,
    grantId = o.ayseGrant.id,
  ) =>
    (await data<SessionView>(hub, userId, "sessions.create", { grantId, cwd: "~", ...options }, uuid()))
      .state;

  test("a new session starts with the person's last choices, and only with their own", async () => {
    const w = await world();
    const hub = await boot(w);
    const o = await open(w, hub);
    expect(await stateOf(o, hub)).toMatchObject({
      model: null,
      effort: null,
      ultracode: false,
      permissionMode: "default",
    });
    await create(o, hub, { model: "opus", permissionMode: "acceptEdits" });
    expect(await create(o, hub)).toMatchObject({
      model: "opus",
      effort: null,
      ultracode: false,
      permissionMode: "acceptEdits",
    });
    await data(
      hub,
      o.userId,
      "sessions.setOptions",
      { sessionId: o.sessionId, effort: "high", ultracode: true, model: null },
      uuid(),
    );
    const wanted = { model: null, effort: "high", ultracode: true, permissionMode: "acceptEdits" };
    expect(await create(o, hub)).toMatchObject(wanted);
    expect(await create(o, hub, { effort: null, ultracode: false })).toMatchObject({
      effort: null,
      ultracode: false,
      permissionMode: "acceptEdits",
    });
    expect(await create(o, hub, {}, o.mert.id, o.mertGrant.id)).toMatchObject({
      model: null,
      effort: null,
      ultracode: false,
      permissionMode: "default",
    });
    await hubs.splice(0)[0]?.close();
    expect(await create(o, await boot(w))).toMatchObject({
      model: null,
      effort: null,
      ultracode: false,
      permissionMode: "acceptEdits",
    });
  });

  test("claude's own mode change and a refused request are not remembered", async () => {
    const w = await world();
    const hub = await boot(w);
    const o = await open(w, hub, { permissionMode: "plan" });
    await send(o, hub, "plan");
    await answer(o, hub, await waiting(o, hub), { allow: true });
    await said(o, hub, "The plan is approved.");
    expect((await stateOf(o, hub))?.permissionMode).toBe("default");
    const foreign = { sessionId: o.sessionId, permissionMode: "auto" };
    expect((await op(hub, o.mert.id, "sessions.setOptions", foreign, uuid())).status).toBe(404);
    expect((await create(o, hub, {}, o.mert.id, o.mertGrant.id))?.permissionMode).toBe("default");
    expect((await create(o, hub))?.permissionMode).toBe("plan");
  });

  test("the settings neither show the last choices nor let a browser set them", async () => {
    const w = await world();
    const hub = await boot(w);
    const o = await open(w, hub, { model: "opus" });
    expect(await data<object>(hub, o.userId, "identity.settings", {})).not.toHaveProperty("last");
    for (const patch of [{ last: { model: "x" } }, { theme: "dark", last: { model: "x" } }]) {
      expect((await op(hub, o.userId, "identity.changeSettings", patch, uuid())).body.err?.code).toBe(
        "invalid",
      );
    }
    const changed = await data<object>(hub, o.userId, "identity.changeSettings", { theme: "dark" }, uuid());
    expect(changed).toMatchObject({ theme: "dark" });
    expect(changed).not.toHaveProperty("last");
    expect((await create(o, hub))?.model).toBe("opus");
  });

  test("ultracode is left out where the account does not have it", async () => {
    const w = await world();
    const hub = await boot(w);
    const o = await open(w, hub, { ultracode: true });
    expect((await stateOf(o, hub))?.ultracode).toBe(true);
    await data(hub, o.userId, "sessions.models", { sessionId: o.sessionId });
    expect((await stateOf(o, hub))?.ultracode).toBe(true);
    hub.db.run("UPDATE claude_defaults SET ultracode_available = 0");
    expect(await create(o, hub)).toMatchObject({ ultracode: false, ultracodeAvailable: false });
    hub.db.run("UPDATE claude_defaults SET ultracode_available = 1");
    expect(await create(o, hub)).toMatchObject({ ultracode: true, ultracodeAvailable: true });
  });
});
