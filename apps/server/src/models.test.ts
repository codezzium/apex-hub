import { afterEach, describe, expect, test } from "bun:test";
import type { Account } from "@apex-hub/protocol";
import { ACCOUNTS } from "@apex-hub/server-accounts";
import { MemoryVault } from "@apex-hub/server-accounts/testing";
import { FLEET } from "@apex-hub/server-fleet";
import {
  boot,
  cleanup,
  data,
  newToken,
  people,
  type SessionView,
  textsOf,
  until,
  uuid,
  window,
  world,
} from "./test-support";

afterEach(cleanup);

const model = (value: string, resolved: string, label: string) => ({
  value,
  resolvedModel: resolved,
  displayName: label,
  supportsEffort: true,
  supportedEffortLevels: ["low", "medium", "high"],
});

const WITH_MYTHOS = [
  model("default", "claude-opus-5-5", "Default"),
  model("opus", "claude-opus-5-5", "Opus"),
  model("fable", "claude-fable-5-2", "Fable"),
  model("mythos", "claude-mythos-1", "Mythos"),
];
const PLAIN = [
  model("default", "claude-sonnet-5-5", "Default"),
  model("sonnet", "claude-sonnet-5-5", "Sonnet"),
];
const MACHINE = [
  model("default", "claude-haiku-5-5", "Default"),
  model("haiku", "claude-haiku-5-5", "Haiku"),
];

async function setup() {
  const w = await world();
  const hub = await boot(w);
  const vault = new MemoryVault(hub.service(FLEET).hubId);
  hub.service(ACCOUNTS).setVaultFactory((grantId) => vault.port(grantId));
  w.machine.secrets = (path) => vault.tokenAt(path);
  const found = await people(hub);
  const special = newToken();
  w.machine.modelsFor = (token) => (token === null ? MACHINE : token === special ? WITH_MYTHOS : PLAIN);
  const add = (token: string, label: string) =>
    data<Account>(hub, found.ayse.id, "accounts.addToken", { token, label }, uuid());
  const rich = await add(special, "Özel");
  const plain = await add(newToken(), "Sade");
  return { w, hub, rich, plain, ...found };
}

describe("models follow the account in use", () => {
  test("each account sees only the models Claude offers it, and the machine sign-in keeps its own list", async () => {
    const { w, hub, ayse, ayseGrant, rich, plain } = await setup();
    const create = (accountMode: string) =>
      data<SessionView>(
        hub,
        ayse.id,
        "sessions.create",
        { grantId: ayseGrant.id, cwd: "~", accountMode },
        uuid(),
      );
    const models = async (sessionId: string) =>
      (
        await data<{ models: { value: string }[] }>(hub, ayse.id, "sessions.models", { sessionId })
      ).models.map((entry) => entry.value);
    const [onRich, onPlain, onMachine] = await Promise.all([
      create(rich.id),
      create(plain.id),
      create("machine"),
    ]);
    const lists = await Promise.all([models(onRich.id), models(onPlain.id), models(onMachine.id)]);
    expect(lists).toEqual([
      ["default", "opus", "fable", "mythos"],
      ["default", "sonnet"],
      ["default", "haiku"],
    ]);
    expect(w.machine.probes).toHaveLength(3);
    expect(await models(onPlain.id)).toEqual(["default", "sonnet"]);
    expect(w.machine.probes).toHaveLength(3);
    const later = await create(plain.id);
    expect(later.state).toMatchObject({ appliedModel: "claude-sonnet-5-5" });
  });

  test("switching the account changes the list even when the applied model stays the same, and a pick the new account lacks is dropped", async () => {
    const { w, hub, ayse, ayseGrant, rich, plain } = await setup();
    const session = await data<SessionView>(
      hub,
      ayse.id,
      "sessions.create",
      { grantId: ayseGrant.id, cwd: "~", accountMode: plain.id },
      uuid(),
    );
    const state = async () =>
      (
        await data<{
          state: { modelsAt?: number | null; model: string | null; appliedModel: string | null };
        }>(hub, ayse.id, "sessions.get", { sessionId: session.id })
      ).state;
    const models = async () =>
      (
        await data<{ models: { value: string }[] }>(hub, ayse.id, "sessions.models", {
          sessionId: session.id,
        })
      ).models.map((entry) => entry.value);
    const say = async (text: string): Promise<void> => {
      await data(hub, ayse.id, "sessions.send", { sessionId: session.id, text: `say ${text}` }, uuid());
      await until(async () => textsOf((await window(hub, ayse.id, session.id)).items).includes(text), text);
      await until(async () => (await state()).appliedModel !== null, "claude's settings");
    };

    await say("bir");
    const first = await state();
    expect(first.modelsAt ?? null).not.toBeNull();
    expect(await models()).toEqual(["default", "sonnet"]);

    await data(hub, ayse.id, "accounts.useInSession", { sessionId: session.id, mode: rich.id }, uuid());
    await say("iki");
    await until(async () => ((await state()).modelsAt ?? null) !== first.modelsAt, "the new account's list");
    expect((await state()).appliedModel).toBe(first.appliedModel);
    expect(await models()).toEqual(["default", "opus", "fable", "mythos"]);

    await data(hub, ayse.id, "sessions.setOptions", { sessionId: session.id, model: "mythos" }, uuid());
    await data(hub, ayse.id, "accounts.useInSession", { sessionId: session.id, mode: plain.id }, uuid());
    await say("üç");
    expect(w.machine.argvs.at(-1)).not.toContain("mythos");
    expect((await state()).model).toBeNull();
    expect(await models()).toEqual(["default", "sonnet"]);
  });

  test("a model or effort typed as a command becomes the session's own, and one that Claude does not know changes nothing", async () => {
    const w = await world();
    const hub = await boot(w);
    const { ayse, ayseGrant } = await people(hub);
    const create = () =>
      data<SessionView>(hub, ayse.id, "sessions.create", { grantId: ayseGrant.id, cwd: "~" }, uuid());
    const session = await create();
    const state = async () =>
      (
        await data<{
          state: {
            status: string;
            pending: { requestId: string }[];
            model: string | null;
            effort: string | null;
          };
        }>(hub, ayse.id, "sessions.get", { sessionId: session.id })
      ).state;
    const type = async (text: string, said: string) => {
      await data(hub, ayse.id, "sessions.send", { sessionId: session.id, text }, uuid());
      await until(
        async () =>
          textsOf((await window(hub, ayse.id, session.id)).items).some((line) => line.includes(said)) &&
          (await state()).status === "ready",
        said,
      );
    };
    await type("/model haiku", "Set model to");
    await until(async () => (await state()).model === "haiku", "the typed model");
    await type("/effort low", "Set effort level to low");
    await until(async () => (await state()).effort === "low", "the typed effort");
    await type("/model nonsense", "not found");
    await Bun.sleep(100);
    expect(await state()).toMatchObject({ model: "haiku", effort: "low" });
    const line = (text: string) =>
      data(hub, ayse.id, "sessions.send", { sessionId: session.id, text }, uuid());
    await line("tool ls");
    await until(async () => (await state()).pending.length === 1, "a question that holds Claude");
    const requestId = (await state()).pending[0]?.requestId;
    const dropped = uuid();
    await data(hub, ayse.id, "sessions.send", { sessionId: session.id, text: "/effort auto" }, dropped);
    await data(hub, ayse.id, "sessions.takeBack", { sessionId: session.id, messageId: dropped }, uuid());
    await data(hub, ayse.id, "sessions.answer", { sessionId: session.id, requestId, allow: true }, uuid());
    await until(async () => (await state()).status === "ready", "the end of the held turn");
    await line("/model sonnet");
    await line("/effort high");
    await until(async () => (await state()).effort === "high", "both options typed in a row");
    expect((await state()).model).toBe("sonnet");
    await type("/model default", "Set model to `default`");
    await until(async () => (await state()).model === null, "the default model");
    await type("/effort auto", "Set effort level to auto");
    await until(async () => (await state()).effort === null, "the default effort");
    const next = await create();
    expect(next.state).toMatchObject({ model: null, effort: null });
  });

  test("a remembered model or effort the account lacks is dropped, at once or with the first list", async () => {
    const { hub, ayse, ayseGrant, rich, plain } = await setup();
    const create = async (accountMode: string, options: object = {}) =>
      data<SessionView>(
        hub,
        ayse.id,
        "sessions.create",
        { grantId: ayseGrant.id, cwd: "~", accountMode, ...options },
        uuid(),
      );
    const listed = async (sessionId: string) => {
      await data(hub, ayse.id, "sessions.models", { sessionId });
      return (await data<SessionView>(hub, ayse.id, "sessions.get", { sessionId })).state;
    };
    const first = await create(rich.id, { model: "mythos", effort: "high" });
    expect(await listed(first.id)).toMatchObject({ model: "mythos", effort: "high" });
    const early = await create(plain.id);
    expect(early.state).toMatchObject({ model: "mythos", effort: "high" });
    expect(await listed(early.id)).toMatchObject({ model: null, appliedModel: null, effort: "high" });
    const later = await create(plain.id);
    expect(later.state).toMatchObject({ model: null, effort: "high" });
    expect((await create(rich.id)).state?.model).toBe("mythos");
    await create(rich.id, { effort: "max" });
    expect((await create(rich.id)).state).toMatchObject({ model: "mythos", effort: null });
  });
});
