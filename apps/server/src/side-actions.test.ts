import { afterEach, describe, expect, test } from "bun:test";
import { ManyResultSchema, type SessionSummary, SessionSummarySchema } from "@apex-hub/protocol";
import { boot, cleanup, data, op, people, until, uuid, world } from "./test-support";

afterEach(cleanup);

async function setup() {
  const w = await world();
  const hub = await boot(w);
  const { ayse, mert, ayseGrant } = await people(hub);
  const create = async (): Promise<string> =>
    SessionSummarySchema.parse(
      await data(hub, ayse.id, "sessions.create", { grantId: ayseGrant.id, cwd: "~" }, uuid()),
    ).id;
  const get = async (sessionId: string): Promise<SessionSummary> =>
    SessionSummarySchema.parse(await data(hub, ayse.id, "sessions.get", { sessionId }));
  const many = async (name: string, args: object, userId = ayse.id) => {
    const { done, ...rest } = ManyResultSchema.parse(await data(hub, userId, name, args, uuid()));
    return { done: [...done].sort(), ...rest };
  };
  const say = async (sessionId: string, text: string): Promise<void> => {
    await data(hub, ayse.id, "sessions.send", { sessionId, text }, uuid());
  };
  const listed = async (archived: boolean): Promise<string[]> =>
    (await data<SessionSummary[]>(hub, ayse.id, "sessions.list", { archived })).map(({ id }) => id).sort();
  return { w, hub, ayse, mert, create, get, many, say, listed };
}

describe("many sessions at once", () => {
  test("a folder goes to the archive and back, and nobody moves the sessions of others", async () => {
    const { create, many, listed, mert } = await setup();
    const ids = [await create(), await create(), await create()].sort();
    const [first = "", ...others] = ids;
    const away = { sessionIds: [...ids, first, "gone"], archived: true };
    expect(await many("sessions.archiveMany", away, mert.id)).toEqual({ done: [] });
    expect(await many("sessions.archiveMany", away)).toEqual({ done: ids });
    expect([await listed(false), await listed(true)]).toEqual([[], ids]);
    expect(await many("sessions.archiveMany", away)).toEqual({ done: [] });
    const back = { sessionIds: others, archived: false };
    expect(await many("sessions.archiveMany", back)).toEqual({ done: others });
    expect([await listed(false), await listed(true)]).toEqual([others, [first]]);
  });

  test("a session whose machine is away stays, the rest go, and the reason is told", async () => {
    const { w, create, get, many, say } = await setup();
    const [quiet, busy] = [await create(), await create()];
    await say(busy, "slow 60000");
    await until(async () => (await get(busy)).state?.status === "busy", "a running turn");
    w.machine.unreachable = true;
    const result = await many("sessions.archiveMany", { sessionIds: [quiet, busy], archived: true });
    expect(result.done).toEqual([quiet]);
    expect(typeof result.problem?.problem).toBe("string");
    expect([(await get(quiet)).archived, (await get(busy)).archived]).toEqual([true, false]);
    w.machine.unreachable = false;
  });

  test("only what is still in the archive is deleted", async () => {
    const { create, many, listed, mert } = await setup();
    const [gone, back, open] = [await create(), await create(), await create()];
    await many("sessions.archiveMany", { sessionIds: [gone, back], archived: true });
    await many("sessions.archiveMany", { sessionIds: [back], archived: false });
    const all = { sessionIds: [gone, back, open] };
    expect(await many("sessions.deleteArchived", all, mert.id)).toEqual({ done: [] });
    expect(await many("sessions.deleteArchived", all)).toEqual({ done: [gone] });
    expect([await listed(false), await listed(true)]).toEqual([[back, open].sort(), []]);
  });

  test("an empty list and one that is too long are refused", async () => {
    const { hub, ayse } = await setup();
    for (const sessionIds of [[], Array.from({ length: 1001 }, (_, at) => `s${at}`)]) {
      const result = await op(hub, ayse.id, "sessions.deleteArchived", { sessionIds }, uuid());
      expect(result.body.err?.code).toBe("invalid");
    }
  });
});

test("the list says a short question with its choices, and the answer goes to Claude", async () => {
  const { w, hub, ayse, create, get, say } = await setup();
  const id = await create();
  await say(id, "askone");
  await until(async () => (await get(id)).state?.pending[0]?.quick !== undefined, "the question");
  const request = (await get(id)).state?.pending[0];
  const question = "Which colour should the save button have?";
  expect([request?.input, request?.quick]).toEqual([
    null,
    { question, choices: ["Blue (Recommended)", "Green", "Keep it grey"] },
  ]);
  const args = {
    sessionId: id,
    requestId: request?.requestId,
    allow: true,
    answers: { [question]: "Green" },
  };
  await data(hub, ayse.id, "sessions.answer", args, uuid());
  await until(async () => (await get(id)).state?.status === "ready", "the end of the turn");
  const sent = [...w.machine.runs.values()].flatMap((run) => run.inputs).join("\n");
  expect(sent).toContain(`"${question}":"Green"`);
});

describe("a pinned session", () => {
  test("is pinned in its folder or on top, and moves between the two", async () => {
    const { hub, ayse, create, get } = await setup();
    const id = await create();
    const pin = (args: object) => data(hub, ayse.id, "sessions.pin", { sessionId: id, ...args }, uuid());
    await pin({ pinned: true, inFolder: true });
    const { pinnedAt } = await get(id);
    expect(await get(id)).toMatchObject({ pinnedInFolder: true });
    await pin({ pinned: true });
    expect(await get(id)).toMatchObject({ pinnedAt, pinnedInFolder: false });
    await pin({ pinned: false, inFolder: true });
    expect(await get(id)).toMatchObject({ pinnedAt: null, pinnedInFolder: false });
  });

  test("keeps its pin and its place in time, and only its owner pins it", async () => {
    const { hub, ayse, mert, create, get } = await setup();
    const id = await create();
    const { updatedAt, pinnedAt } = await get(id);
    expect(pinnedAt).toBeNull();
    const pin = async (pinned: boolean) =>
      SessionSummarySchema.parse(await data(hub, ayse.id, "sessions.pin", { sessionId: id, pinned }, uuid()));
    const first = (await pin(true)).pinnedAt;
    expect(first).toBeNumber();
    await Bun.sleep(5);
    expect(await pin(true)).toMatchObject({ pinnedAt: first, updatedAt });
    const refused = await op(hub, mert.id, "sessions.pin", { sessionId: id, pinned: false }, uuid());
    expect(refused.body.err?.detail?.problem).toBe("session_gone");
    await data(hub, ayse.id, "sessions.archive", { sessionId: id, archived: true }, uuid());
    expect(await get(id)).toMatchObject({ archived: true, pinnedAt: first });
    expect((await pin(false)).pinnedAt).toBeNull();
  });
});
