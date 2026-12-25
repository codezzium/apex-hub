import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { SshError } from "@apex-hub/machine-ssh";
import type { Account, AccountList } from "@apex-hub/protocol";
import { ACCOUNT_MODE_AUTO } from "@apex-hub/protocol";
import { ACCOUNTS, CONTINUE_PROMPT, NEXT_ACCOUNT_PROMPT } from "@apex-hub/server-accounts";
import { MemoryVault, probeOutput, rateInfo, scriptedSetupToken } from "@apex-hub/server-accounts/testing";
import { FLEET } from "@apex-hub/server-fleet";
import { type ManualClock, manualClock } from "@apex-hub/server-kernel";
import { PROJECTIONS } from "@apex-hub/server-projections";
import { RUNS, type RunContext } from "@apex-hub/server-runs";
import { SESSIONS } from "@apex-hub/server-sessions";
import type { Hub } from "./compose";
import {
  boot,
  cleanup,
  data,
  expectNoToken,
  failuresOf,
  newToken,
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

async function setup(clock?: ManualClock) {
  const w = await world();
  if (clock !== undefined) {
    w.machine.now = () => clock.now();
  }
  const hub = await boot(w, {}, clock);
  const vault = new MemoryVault(hub.service(FLEET).hubId);
  vault.removed = (grantId) => hub.service(FLEET).grant(grantId)?.removedAt !== null;
  hub.service(ACCOUNTS).setVaultFactory((grantId, purpose) => vault.port(grantId, purpose));
  w.machine.secrets = (path) => vault.tokenAt(path);
  const found = await people(hub);
  const fleet = hub.service(FLEET);
  const build = await fleet.addMachine({ spaceId: found.space.id, name: "build box", hostName: "10.0.0.6" });
  const ayseBuild = fleet.addGrant({ userId: found.ayse.id, machineId: build.id, osUser: "ayse" });
  return { w, hub, vault, ...found, ayseBuild };
}

const runsOf = (w: World) => [...w.machine.runs.values()];

describe("claude accounts", () => {
  test("a pasted token goes to the chosen machines only, and the hub never keeps it", async () => {
    const { w, hub, vault, ayse, mert, ayseGrant, ayseBuild, mertGrant } = await setup();
    const token = newToken();
    const answers: unknown[] = [];
    const added = await data<Account>(
      hub,
      ayse.id,
      "accounts.addToken",
      { token: `  ${token.slice(0, 30)}\n${token.slice(30)}  ` },
      uuid(),
    );
    answers.push(added);
    expect(added.label).toBe(`fake-${token.slice(-4).toLowerCase()}@example.test`);
    expect(added.plan).toBe("max");
    expect(added.copies.map((copy) => [copy.machineName, copy.state]).sort()).toEqual([
      ["build box", "written"],
      ["dev box", "written"],
    ]);
    expect(vault.slots.get(ayseGrant.id)?.get(added.id)).toBe(token);
    expect(vault.slots.get(ayseBuild.id)?.get(added.id)).toBe(token);
    expect(vault.slots.has(mertGrant.id)).toBe(false);

    const list = await data<AccountList>(hub, ayse.id, "accounts.list", {});
    answers.push(list);
    expect(list.accounts.map((account) => account.id)).toEqual([added.id]);
    expect(list.soleGrants.sort()).toEqual([ayseBuild.id, ayseGrant.id].sort());
    expect((await data<AccountList>(hub, mert.id, "accounts.list", {})).accounts).toEqual([]);

    const bad = await op(hub, ayse.id, "accounts.addToken", { token: "sk-ant-api03-nope" }, uuid());
    expect(bad.body.err?.code).toBe("invalid");
    const foreign = await op(
      hub,
      ayse.id,
      "accounts.addToken",
      { token: newToken(), grantIds: [mertGrant.id] },
      uuid(),
    );
    expect(foreign.body.err?.code).toBe("not_found");

    const second = newToken();
    vault.offline.add(ayseBuild.id);
    const partly = await data<Account>(
      hub,
      ayse.id,
      "accounts.addToken",
      { token: second, label: "Yedek" },
      uuid(),
    );
    answers.push(partly);
    expect(partly.label).toBe("Yedek");
    expect(partly.position).toBe(1);
    expect(partly.copies.map((copy) => [copy.machineName, copy.state]).sort()).toEqual([
      ["build box", "failed"],
      ["dev box", "written"],
    ]);

    const third = newToken();
    vault.offline.add(ayseGrant.id);
    const nowhere = await op(hub, ayse.id, "accounts.addToken", { token: third }, uuid());
    answers.push(nowhere.body);
    expect(nowhere.body.err?.code).toBe("machine_offline");
    expect((await data<AccountList>(hub, ayse.id, "accounts.list", {})).accounts).toHaveLength(2);

    vault.offline.clear();
    const copied = await data<Account>(
      hub,
      ayse.id,
      "accounts.setCopies",
      { accountId: partly.id, grantIds: [ayseBuild.id] },
      uuid(),
    );
    answers.push(copied);
    expect(copied.copies.map((copy) => [copy.machineName, copy.state])).toEqual([["build box", "written"]]);
    expect(vault.slots.get(ayseBuild.id)?.get(partly.id)).toBe(second);
    expect(vault.slots.get(ayseGrant.id)?.has(partly.id)).toBe(false);

    for (const secret of [token, second, third]) {
      await expectNoToken(w, hub, secret, answers);
    }
  });

  test("a session runs with the first usable account and follows order, pins and the machine's own sign-in", async () => {
    const { w, hub, vault, ayse, ayseGrant } = await setup();
    const first = await data<Account>(
      hub,
      ayse.id,
      "accounts.addToken",
      { token: newToken(), label: "Ana" },
      uuid(),
    );
    const second = await data<Account>(
      hub,
      ayse.id,
      "accounts.addToken",
      { token: newToken(), label: "Yedek" },
      uuid(),
    );
    const session = await data<SessionView>(
      hub,
      ayse.id,
      "sessions.create",
      { grantId: ayseGrant.id, cwd: "~" },
      uuid(),
    );
    const say = async (text: string): Promise<void> => {
      await data(hub, ayse.id, "sessions.send", { sessionId: session.id, text: `say ${text}` }, uuid());
      await until(async () => textsOf((await window(hub, ayse.id, session.id)).items).includes(text), text);
      await until(
        async () =>
          (await data<SessionView>(hub, ayse.id, "sessions.get", { sessionId: session.id })).state?.status ===
          "ready",
        "ready",
      );
    };
    const tokenOf = (accountId: string): string | null =>
      vault.slots.get(ayseGrant.id)?.get(accountId) ?? null;

    await say("bir");
    expect(runsOf(w).map((run) => run.token)).toEqual([tokenOf(first.id)]);
    const state = await data<{ state: { activeAccountId: string; accountMode: string } }>(
      hub,
      ayse.id,
      "sessions.get",
      { sessionId: session.id },
    );
    expect(state.state).toMatchObject({ activeAccountId: first.id, accountMode: "auto" });

    await say("iki");
    expect(runsOf(w)).toHaveLength(1);

    await data(hub, ayse.id, "accounts.reorder", { accountIds: [second.id, first.id] }, uuid());
    await say("üç");
    expect(runsOf(w).map((run) => run.token)).toEqual([tokenOf(first.id), tokenOf(second.id)]);
    expect(w.machine.argvs[1]).toContain("--resume");
    const notices = (await window(hub, ayse.id, session.id)).items.filter(
      (item) => item.kind === "notice" && item.visible,
    );
    expect(notices.map((item) => JSON.parse(item.payload))).toContainEqual({
      from: first.id,
      to: second.id,
      reason: "order",
    });

    await data(hub, ayse.id, "accounts.useInSession", { sessionId: session.id, mode: first.id }, uuid());
    await say("dört");
    expect(runsOf(w).at(-1)?.token).toBe(tokenOf(first.id));

    await data(hub, ayse.id, "accounts.useInSession", { sessionId: session.id, mode: "machine" }, uuid());
    await say("beş");
    expect(runsOf(w)).toHaveLength(4);
    expect(runsOf(w).at(-1)?.token).toBeNull();
    expect(w.machine.argvs.at(-1)).not.toContain("CLAUDE_CODE_OAUTH_TOKEN");
    const machine = await data<{ state: { activeAccountId: string | null; accountMode: string } }>(
      hub,
      ayse.id,
      "sessions.get",
      { sessionId: session.id },
    );
    expect(machine.state).toMatchObject({ activeAccountId: null, accountMode: "machine" });

    const unknown = await op(
      hub,
      ayse.id,
      "accounts.useInSession",
      { sessionId: session.id, mode: "acc_nope" },
      uuid(),
    );
    expect(unknown.body.err?.code).toBe("not_found");
  });

  test("a session can start on a chosen account, and only on one that has a copy on its machine", async () => {
    const { w, hub, vault, ayse, mert, ayseGrant, ayseBuild, mertGrant } = await setup();
    const first = await data<Account>(hub, ayse.id, "accounts.addToken", { token: newToken() }, uuid());
    const second = await data<Account>(hub, ayse.id, "accounts.addToken", { token: newToken() }, uuid());
    const only = await data<Account>(
      hub,
      ayse.id,
      "accounts.addToken",
      { token: newToken(), grantIds: [ayseBuild.id] },
      uuid(),
    );
    const theirs = await data<Account>(
      hub,
      mert.id,
      "accounts.addToken",
      { token: newToken(), grantIds: [mertGrant.id] },
      uuid(),
    );
    const session = await data<SessionView & { state: { accountMode: string } }>(
      hub,
      ayse.id,
      "sessions.create",
      { grantId: ayseGrant.id, cwd: "~", title: "proje", accountMode: second.id },
      uuid(),
    );
    expect(session.title).toBe("proje");
    expect(session.state.accountMode).toBe(second.id);
    await data(hub, ayse.id, "sessions.send", { sessionId: session.id, text: "say merhaba" }, uuid());
    await until(
      async () => textsOf((await window(hub, ayse.id, session.id)).items).includes("merhaba"),
      "reply",
    );
    expect(runsOf(w).at(-1)?.token).toBe(vault.slots.get(ayseGrant.id)?.get(second.id));
    expect(vault.slots.get(ayseGrant.id)?.has(first.id)).toBe(true);

    const refused = async (accountMode: string) =>
      (await op(hub, ayse.id, "sessions.create", { grantId: ayseGrant.id, cwd: "~", accountMode }, uuid()))
        .body.err?.code;
    expect(await refused(only.id)).toBe("conflict");
    expect(await refused(theirs.id)).toBe("not_found");
    expect(await refused("acc_nope")).toBe("not_found");
    const before = (await data<unknown[]>(hub, ayse.id, "sessions.list", {})).length;
    expect(before).toBe(1);
    const machine = await data<SessionView & { state: { accountMode: string } }>(
      hub,
      ayse.id,
      "sessions.create",
      { grantId: ayseGrant.id, cwd: "~", accountMode: "machine" },
      uuid(),
    );
    expect(machine.state.accountMode).toBe("machine");
  });

  test("a looping session keeps its account when the order changes", async () => {
    const { w, hub, ayse, ayseGrant } = await setup();
    const first = await data<Account>(hub, ayse.id, "accounts.addToken", { token: newToken() }, uuid());
    const second = await data<Account>(hub, ayse.id, "accounts.addToken", { token: newToken() }, uuid());
    const session = await data<SessionView>(
      hub,
      ayse.id,
      "sessions.create",
      { grantId: ayseGrant.id, cwd: "~" },
      uuid(),
    );
    await data(hub, ayse.id, "sessions.send", { sessionId: session.id, text: "loop bak" }, uuid());
    await until(
      async () => textsOf((await window(hub, ayse.id, session.id)).items).includes("loop scheduled"),
      "the loop",
    );
    await until(
      async () =>
        (
          await data<{ state: { looping: boolean; status: string } }>(hub, ayse.id, "sessions.get", {
            sessionId: session.id,
          })
        ).state.status === "ready",
      "ready",
    );
    const looping = await data<{ state: { looping: boolean } }>(hub, ayse.id, "sessions.get", {
      sessionId: session.id,
    });
    expect(looping.state.looping).toBe(true);
    await data(hub, ayse.id, "accounts.reorder", { accountIds: [second.id, first.id] }, uuid());
    await data(hub, ayse.id, "sessions.send", { sessionId: session.id, text: "say sonra" }, uuid());
    await until(
      async () => textsOf((await window(hub, ayse.id, session.id)).items).includes("sonra"),
      "reply",
    );
    expect(runsOf(w)).toHaveLength(1);
  });

  test("accounts without a name or an e-mail are numbered without repeats", async () => {
    const { hub, vault, ayse } = await setup();
    vault.anonymous = true;
    const add = async (label?: string) =>
      (
        await data<Account>(
          hub,
          ayse.id,
          "accounts.addToken",
          { token: newToken(), ...(label === undefined ? {} : { label }) },
          uuid(),
        )
      ).label;
    expect(await add()).toBe("Claude 1");
    expect(await add("İş")).toBe("İş");
    const second = await add();
    expect(second).toBe("Claude 2");
    const list = await data<AccountList>(hub, ayse.id, "accounts.list", {});
    const first = list.accounts.find((account) => account.label === "Claude 1");
    await data(hub, ayse.id, "accounts.remove", { accountId: first?.id }, uuid());
    expect(await add()).toBe("Claude 1");
    expect(await add()).toBe("Claude 3");
  });

  test("a session without accounts runs on the machine's own sign-in as before", async () => {
    const { w, hub, ayse, ayseGrant } = await setup();
    const session = await data<SessionView>(
      hub,
      ayse.id,
      "sessions.create",
      { grantId: ayseGrant.id, cwd: "~" },
      uuid(),
    );
    await data(hub, ayse.id, "sessions.send", { sessionId: session.id, text: "say tek" }, uuid());
    await until(async () => textsOf((await window(hub, ayse.id, session.id)).items).includes("tek"), "reply");
    expect(runsOf(w).map((run) => run.token)).toEqual([null]);
  });

  test("after a refused sign-in the next message starts a new claude, on the new account if there is one", async () => {
    const { w, hub, vault, ayse, ayseGrant } = await setup();
    const session = await data<SessionView>(
      hub,
      ayse.id,
      "sessions.create",
      { grantId: ayseGrant.id, cwd: "~" },
      uuid(),
    );
    const say = async (text: string, reply: string): Promise<void> => {
      await data(hub, ayse.id, "sessions.send", { sessionId: session.id, text }, uuid());
      await until(async () => textsOf((await window(hub, ayse.id, session.id)).items).includes(reply), reply);
      await until(
        async () =>
          (await data<SessionView>(hub, ayse.id, "sessions.get", { sessionId: session.id })).state?.status ===
          "ready",
        "ready",
      );
    };
    const switches = async (): Promise<number> =>
      (await window(hub, ayse.id, session.id)).items.filter((item) => item.subtype === "account_switch")
        .length;

    await say("say bir", "bir");
    await say("logout", "Not logged in · Please run /login");
    expect(runsOf(w)).toHaveLength(1);
    await say("say iki", "iki");
    expect(runsOf(w)).toHaveLength(2);
    expect(w.machine.argvs[1]).toContain("--resume");
    expect(await switches()).toBe(0);
    await say("say üç", "üç");
    expect(runsOf(w)).toHaveLength(2);

    await say("logout", "Not logged in · Please run /login");
    const account = await data<Account>(hub, ayse.id, "accounts.addToken", { token: newToken() }, uuid());
    await say("say dört", "dört");
    expect(runsOf(w).map((run) => run.token)).toEqual([
      null,
      null,
      vault.slots.get(ayseGrant.id)?.get(account.id) ?? "missing",
    ]);
    expect(await switches()).toBe(1);
  });

  test("without accounts, a machine user shared with another person does not lend its own sign-in", async () => {
    const { w, hub, ayse, mert, ayseGrant } = await setup();
    const machineId = hub.service(FLEET).grant(ayseGrant.id)?.machineId ?? "";
    hub.service(FLEET).addGrant({ userId: mert.id, machineId, osUser: "dev" });
    const session = await data<SessionView>(
      hub,
      ayse.id,
      "sessions.create",
      { grantId: ayseGrant.id, cwd: "~" },
      uuid(),
    );
    await data(hub, ayse.id, "sessions.send", { sessionId: session.id, text: "say tek" }, uuid());
    await until(
      async () => failuresOf((await window(hub, ayse.id, session.id)).items).includes("forbidden"),
      "the delivery failure",
    );
    expect(runsOf(w)).toHaveLength(0);
  });

  test("a token file gone from the machine ends the run clearly and marks the copy", async () => {
    const { w, hub, vault, ayse, ayseGrant } = await setup();
    const account = await data<Account>(hub, ayse.id, "accounts.addToken", { token: newToken() }, uuid());
    vault.slots.get(ayseGrant.id)?.delete(account.id);
    vault.slots.get(ayseGrant.id)?.clear();
    for (const folder of vault.slots.values()) {
      folder.delete(account.id);
    }
    const session = await data<SessionView>(
      hub,
      ayse.id,
      "sessions.create",
      { grantId: ayseGrant.id, cwd: "~" },
      uuid(),
    );
    await data(hub, ayse.id, "sessions.send", { sessionId: session.id, text: "say yok" }, uuid());
    await until(
      async () => failuresOf((await window(hub, ayse.id, session.id)).items).includes("conflict"),
      "the delivery failure",
    );
    await until(
      async () =>
        (await data<SessionView>(hub, ayse.id, "sessions.get", { sessionId: session.id })).state?.status ===
        "failed",
      "failed",
    );
    const ended = (await window(hub, ayse.id, session.id)).items.find(
      (item) => item.kind === "notice" && item.subtype === "run_ended",
    );
    expect(JSON.parse(ended?.payload ?? "{}")).toMatchObject({ reason: "secret" });
    await until(async () => {
      const list = await data<AccountList>(hub, ayse.id, "accounts.list", {});
      return list.accounts[0]?.copies.find((copy) => copy.grantId === ayseGrant.id)?.state === "missing";
    }, "the copy marked missing");
    expect(runsOf(w)).toHaveLength(1);
    expect(textsOf((await window(hub, ayse.id, session.id)).items)).not.toContain("yok");
    await data(hub, ayse.id, "sessions.send", { sessionId: session.id, text: "say yok" }, uuid());
    await until(
      async () => failuresOf((await window(hub, ayse.id, session.id)).items).length === 2,
      "the second delivery failure",
    );
    expect(failuresOf((await window(hub, ayse.id, session.id)).items)).toEqual(["conflict", "conflict"]);
    expect(runsOf(w)).toHaveLength(1);
  });

  test("removing an account clears its copies, names unreachable machines and puts pinned sessions back on auto", async () => {
    const { hub, vault, ayse, ayseGrant, ayseBuild } = await setup();
    const account = await data<Account>(hub, ayse.id, "accounts.addToken", { token: newToken() }, uuid());
    const session = await data<SessionView>(
      hub,
      ayse.id,
      "sessions.create",
      { grantId: ayseGrant.id, cwd: "~" },
      uuid(),
    );
    await data(hub, ayse.id, "accounts.useInSession", { sessionId: session.id, mode: account.id }, uuid());
    vault.offline.add(ayseBuild.id);
    const removed = await data<{ leftovers: string[] }>(
      hub,
      ayse.id,
      "accounts.remove",
      { accountId: account.id },
      uuid(),
    );
    expect(removed.leftovers).toEqual(["build box"]);
    expect(vault.slots.get(ayseGrant.id)?.has(account.id)).toBe(false);
    expect((await data<AccountList>(hub, ayse.id, "accounts.list", {})).accounts).toEqual([]);
    const state = await data<{ state: { accountMode: string } }>(hub, ayse.id, "sessions.get", {
      sessionId: session.id,
    });
    expect(state.state.accountMode).toBe("auto");
  });

  test("a session on the machine's own sign-in stops using it once a second person shares the machine user", async () => {
    const { hub, ayse, mert, ayseGrant } = await setup();
    const session = await data<SessionView>(
      hub,
      ayse.id,
      "sessions.create",
      { grantId: ayseGrant.id, cwd: "~" },
      uuid(),
    );
    await data(hub, ayse.id, "accounts.useInSession", { sessionId: session.id, mode: "machine" }, uuid());
    hub.service(FLEET).addGrant({
      userId: mert.id,
      machineId: hub.service(FLEET).grant(ayseGrant.id)?.machineId ?? "",
      osUser: "dev",
    });
    await data(hub, ayse.id, "sessions.send", { sessionId: session.id, text: "say x" }, uuid());
    await until(
      async () => failuresOf((await window(hub, ayse.id, session.id)).items).includes("forbidden"),
      "the delivery failure",
    );
    expect(
      (await data<SessionView>(hub, ayse.id, "sessions.get", { sessionId: session.id })).state?.status,
    ).toBe("failed");
  });

  test("the machine's own sign-in is refused when another person shares that machine user", async () => {
    const { hub, ayse, mert, ayseGrant } = await setup();
    hub.service(FLEET).addGrant({
      userId: mert.id,
      machineId: hub.service(FLEET).grant(ayseGrant.id)?.machineId ?? "",
      osUser: "dev",
    });
    const session = await data<SessionView>(
      hub,
      ayse.id,
      "sessions.create",
      { grantId: ayseGrant.id, cwd: "~" },
      uuid(),
    );
    const refused = await op(
      hub,
      ayse.id,
      "accounts.useInSession",
      { sessionId: session.id, mode: "machine" },
      uuid(),
    );
    expect(refused.body.err?.code).toBe("forbidden");
    expect((await data<AccountList>(hub, ayse.id, "accounts.list", {})).soleGrants).not.toContain(
      ayseGrant.id,
    );
    const other = await op(
      hub,
      mert.id,
      "accounts.useInSession",
      { sessionId: session.id, mode: "auto" },
      uuid(),
    );
    expect(other.body.err?.code).toBe("not_found");
  });
});

describe("sign-in through the machine's claude", () => {
  interface LoginView {
    id: string;
    state: string;
    url: string | null;
    error: string | null;
    accountId: string | null;
  }

  test("relays the sign-in link and the code, then stores the token like a pasted one", async () => {
    const { w, hub, vault, ayse, mert, ayseGrant, ayseBuild } = await setup();
    const token = newToken();
    const script = scriptedSetupToken(token);
    hub.service(ACCOUNTS).setLoginTransport(() => script.transport);
    const answers: unknown[] = [];
    const started = await data<LoginView>(
      hub,
      ayse.id,
      "accounts.loginStart",
      { grantId: ayseGrant.id, label: "İş" },
      uuid(),
    );
    answers.push(started);
    expect(script.commands[0]).toContain("setup-token");
    const look = async () => {
      const view = await data<LoginView>(hub, ayse.id, "accounts.loginState", { loginId: started.id });
      answers.push(view);
      return view;
    };
    await until(async () => (await look()).state === "waiting_code", "the link");
    expect((await look()).url).toStartWith("https://claude.ai/oauth/authorize");
    expect((await op(hub, mert.id, "accounts.loginState", { loginId: started.id })).body.err?.code).toBe(
      "not_found",
    );
    answers.push(
      await data(hub, ayse.id, "accounts.loginCode", { loginId: started.id, code: "fake-code" }, uuid()),
    );
    await until(async () => (await look()).state === "done", "the account");
    const done = await look();
    const list = await data<AccountList>(hub, ayse.id, "accounts.list", {});
    answers.push(list);
    expect(list.accounts.map((account) => `${account.id} ${account.label}`)).toEqual([
      `${done.accountId} İş`,
    ]);
    expect(vault.slots.get(ayseGrant.id)?.get(done.accountId ?? "")).toBe(token);
    expect(vault.slots.get(ayseBuild.id)?.get(done.accountId ?? "")).toBe(token);
    expect(script.writes).toEqual(["fake-code", "\r"]);
    const late = await op(hub, ayse.id, "accounts.loginCode", { loginId: started.id, code: "x" }, uuid());
    expect(late.body.err?.code).toBe("conflict");
    await expectNoToken(w, hub, token, answers);
  });

  test("a sign-in on a machine the hub cannot enter says why", async () => {
    const { hub, ayse, ayseGrant } = await setup();
    const refuse = (error: Error) =>
      hub.service(ACCOUNTS).setLoginTransport(() => ({
        ...scriptedSetupToken(newToken()).transport,
        stream: () => Promise.reject(error),
      }));
    const start = () =>
      data<LoginView>(hub, ayse.id, "accounts.loginStart", { grantId: ayseGrant.id }, uuid());
    refuse(new SshError("host_key_unknown", "the host key of 10.0.0.9 is not pinned yet"));
    expect(await start()).toMatchObject({
      state: "failed",
      error: "the hub has never connected to this machine; test its connection on the Machines page first",
    });
    refuse(new SshError("auth_failed", "10.0.0.9 refused the key"));
    expect((await start()).error).toBe("the hub could not connect to this machine: 10.0.0.9 refused the key");
  });

  test("a refused code fails, and a new sign-in cancels the one still waiting", async () => {
    const { hub, ayse, ayseGrant } = await setup();
    const script = scriptedSetupToken(newToken());
    hub.service(ACCOUNTS).setLoginTransport(() => script.transport);
    const first = await data<LoginView>(
      hub,
      ayse.id,
      "accounts.loginStart",
      { grantId: ayseGrant.id },
      uuid(),
    );
    const state = async (id: string) =>
      (await data<LoginView>(hub, ayse.id, "accounts.loginState", { loginId: id })).state;
    await until(async () => (await state(first.id)) === "waiting_code", "the link");
    const second = await data<LoginView>(
      hub,
      ayse.id,
      "accounts.loginStart",
      { grantId: ayseGrant.id },
      uuid(),
    );
    expect(await state(first.id)).toBe("cancelled");
    await until(async () => (await state(second.id)) === "waiting_code", "the second link");
    await data(hub, ayse.id, "accounts.loginCode", { loginId: second.id, code: "wrong" }, uuid());
    await until(async () => (await state(second.id)) === "failed", "the refusal");
    const view = await data<LoginView>(hub, ayse.id, "accounts.loginState", { loginId: second.id });
    expect(view.error).toBe("claude did not accept the code");
    expect((await data<AccountList>(hub, ayse.id, "accounts.list", {})).accounts).toEqual([]);
    const third = await data<LoginView>(
      hub,
      ayse.id,
      "accounts.loginStart",
      { grantId: ayseGrant.id },
      uuid(),
    );
    const cancelled = await data<LoginView>(
      hub,
      ayse.id,
      "accounts.loginCancel",
      { loginId: third.id },
      uuid(),
    );
    expect(cancelled.state).toBe("cancelled");
  });
});

describe("usage limits", () => {
  const START = Date.UTC(2026, 11, 13, 12, 0, 0);

  async function limitedWorld(accounts: number) {
    const clock = manualClock(START);
    const ctx = await setup(clock);
    const { hub, ayse, ayseGrant } = ctx;
    const added: Account[] = [];
    for (let index = 0; index < accounts; index++) {
      added.push(
        await data<Account>(
          hub,
          ayse.id,
          "accounts.addToken",
          { token: newToken(), label: `H${index}` },
          uuid(),
        ),
      );
    }
    const session = await data<SessionView>(
      hub,
      ayse.id,
      "sessions.create",
      { grantId: ayseGrant.id, cwd: "~" },
      uuid(),
    );
    const state = async () =>
      (
        await data<{ state: { status: string; activeAccountId: string | null } }>(
          hub,
          ayse.id,
          "sessions.get",
          {
            sessionId: session.id,
          },
        )
      ).state;
    const items = async () => (await window(hub, ayse.id, session.id, 500)).items;
    const notices = async () =>
      (await items())
        .filter((item) => item.kind === "notice" && item.visible)
        .map((item) => ({ subtype: item.subtype, ...JSON.parse(item.payload) }));
    const send = (text: string) =>
      data(hub, ayse.id, "sessions.send", { sessionId: session.id, text }, uuid());
    return { ...ctx, clock, added, session, state, items, notices, send };
  }

  const continued = (items: readonly { kind: string; visible: boolean; payload: string }[]) =>
    items.filter(
      (item) => item.kind === "user_input" && !item.visible && item.payload.includes(CONTINUE_PROMPT),
    );

  test("an auto session moves to the next account at the limit, continues hidden, and goes back after the reset", async () => {
    const { w, hub, ayse, clock, added, state, items, notices, send } = await limitedWorld(2);
    const [first, second] = added;
    await send("limit");
    await until(
      async () => textsOf(await items()).some((text) => text.startsWith("echo: Your previous turn")),
      "the continue reply",
    );
    expect(runsOf(w)).toHaveLength(2);
    expect(w.machine.argvs[1]).toContain("--resume");
    expect((await state()).activeAccountId).toBe(second?.id ?? null);
    expect(continued(await items())).toHaveLength(1);
    const seen = await notices();
    expect(seen.map((notice) => notice.subtype)).toEqual([
      "account_limited",
      "account_switch",
      "limit_resume",
    ]);
    expect(seen[0]).toMatchObject({ account: first?.id, window: "five_hour", resetsAt: START + 3600_000 });
    expect(seen[1]).toMatchObject({ from: first?.id, to: second?.id, reason: "limit" });
    await until(async () => (await state()).status === "ready", "ready");
    const list = await data<AccountList>(hub, ayse.id, "accounts.list", {});
    expect(list.accounts[0]).toMatchObject({ limitedUntil: START + 3600_000, limitedWindow: "five_hour" });
    expect(list.accounts[0]?.usage.map((usage) => [usage.window, usage.utilization, usage.status])).toEqual([
      ["five_hour", 1, "rejected"],
      ["seven_day", 0.04, "allowed"],
    ]);
    expect(list.accounts[0]?.measuredAt).toBe(START);
    expect(list.accounts[1]?.usage.map((usage) => [usage.window, usage.utilization, usage.status])).toEqual([
      ["seven_day", 0.04, "allowed"],
    ]);

    await send("say iki");
    await until(async () => textsOf(await items()).includes("iki"), "iki");
    expect(runsOf(w)).toHaveLength(2);

    clock.advance(3601_000);
    await until(async () => (await state()).status === "ready", "ready again");
    await send("say üç");
    await until(async () => textsOf(await items()).includes("üç"), "üç");
    expect(runsOf(w)).toHaveLength(3);
    expect((await state()).activeAccountId).toBe(first?.id ?? null);
    expect((await notices()).at(-1)).toMatchObject({
      subtype: "account_switch",
      from: second?.id,
      to: first?.id,
      reason: "order",
    });
    expect(textsOf(await items())).not.toContain(CONTINUE_PROMPT);
  });

  const refusing = (vault: MemoryVault, w: World, grantId: string, accounts: readonly Account[]): void => {
    const dead = new Set(accounts.map((account) => vault.slots.get(grantId)?.get(account.id)));
    w.machine.refusalFor = (token) =>
      token !== null && dead.has(token) ? "OAuth token has been revoked · Please run /login" : undefined;
  };

  test("an account that Claude refuses is left out, and the message goes on with the next one", async () => {
    const { w, hub, vault, ayse, ayseGrant, added, state, items, notices, send } = await limitedWorld(2);
    const [first, second] = added;
    refusing(vault, w, ayseGrant.id, added.slice(0, 1));
    await send("say hello");
    await until(
      async () => textsOf(await items()).some((text) => text.startsWith("echo: A turn was cut off")),
      "the answer of the next account",
    );
    expect(await notices()).toEqual([
      { subtype: "account_switch", from: first?.id, to: second?.id, reason: "refused" },
    ]);
    expect(w.machine.argvs[1]).toContain("--resume");
    expect(
      (await items()).filter((item) => !item.visible && item.payload.includes(NEXT_ACCOUNT_PROMPT)),
    ).toHaveLength(1);
    expect((await state()).activeAccountId).toBe(second?.id ?? null);

    const other = await data<SessionView>(
      hub,
      ayse.id,
      "sessions.create",
      { grantId: ayseGrant.id, cwd: "~" },
      uuid(),
    );
    await data(hub, ayse.id, "sessions.send", { sessionId: other.id, text: "say direct" }, uuid());
    await until(
      async () => textsOf((await window(hub, ayse.id, other.id)).items).includes("direct"),
      "the other session",
    );
    expect(runsOf(w)).toHaveLength(3);
    const list = await data<AccountList>(hub, ayse.id, "accounts.list", {});
    expect(list.accounts.map((account) => account.measureError?.reason?.problem)).toEqual([
      "measure_token_refused",
      undefined,
    ]);
  });

  const writtenTo = (w: World): string[][] =>
    runsOf(w).map((run) =>
      run.inputs
        .filter((line) => line.startsWith('{"type":"user"'))
        .map((line) => {
          const text: string = JSON.parse(line).message.content.at(-1).text;
          return text === CONTINUE_PROMPT ? "CONTINUE" : text === NEXT_ACCOUNT_PROMPT ? "NEXT" : text;
        }),
    );

  for (const messages of [
    ["say bir", "say iki"],
    ["say bir", "say iki", "say üç"],
  ]) {
    test(`${messages.length} messages in the queue of a refused account are followed by one prompt for the next account`, async () => {
      const { w, vault, ayseGrant, added, state, items, notices, send } = await limitedWorld(2);
      refusing(vault, w, ayseGrant.id, added.slice(0, 1));
      await Promise.all(messages.map(send));
      await until(
        async () => textsOf(await items()).some((text) => text.startsWith("echo: A turn was cut off")),
        "the answer of the next account",
      );
      await until(async () => (await state()).status === "ready", "ready");
      await Bun.sleep(100);
      expect(writtenTo(w).map((texts) => texts.sort())).toEqual([messages.toSorted(), ["NEXT"]]);
      expect((await notices()).map((notice) => notice.subtype)).toEqual(["account_switch"]);
      expect((await state()).activeAccountId).toBe(added[1]?.id ?? null);
    });
  }

  test("a refused account is told at once, and the session never looks ready until the next one goes on", async () => {
    const { w, hub, vault, ayseGrant, added, session, state, items, notices, send } = await limitedWorld(2);
    refusing(vault, w, ayseGrant.id, added.slice(0, 1));
    w.machine.stopDelayMs = 200;
    const statuses: (string | undefined)[] = [];
    const projections = hub.service(PROJECTIONS);
    const looking = setInterval(() => statuses.push(projections.get(session.id)?.status), 5);
    try {
      await send("say hello");
      await until(async () => (await notices()).length > 0, "the hub's word");
      expect([runsOf(w).length, (await state()).status]).toEqual([1, "starting"]);
      await until(
        async () =>
          (await items()).filter((item) => item.kind === "user_input" && !item.visible).length === 1,
        "the next account",
      );
    } finally {
      clearInterval(looking);
    }
    expect(statuses.slice(statuses.indexOf("busy"))).not.toContain("ready");
    await until(async () => (await state()).status === "ready", "ready");
    expect(await notices()).toEqual([
      { subtype: "account_switch", from: added[0]?.id, to: added[1]?.id, reason: "refused" },
    ]);
  });

  test("a message in the queue of an account at its limit does not keep the hub there", async () => {
    const { w, added, state, items, notices, send } = await limitedWorld(2);
    await Promise.all([send("limit"), send("limit")]);
    await until(
      async () => textsOf(await items()).some((text) => text.startsWith("echo: Your previous turn")),
      "the continue reply",
    );
    await until(async () => (await state()).status === "ready", "ready");
    await Bun.sleep(100);
    expect(writtenTo(w)).toEqual([["limit", "limit"], ["CONTINUE"]]);
    expect((await notices()).map((notice) => notice.subtype)).toEqual([
      "account_limited",
      "account_limited",
      "account_switch",
      "limit_resume",
    ]);
    expect((await state()).activeAccountId).toBe(added[1]?.id ?? null);
  });

  test("a takeover that waits for the hub's next start still knows that it was no limit", async () => {
    const { w, hub, vault, ayse, ayseGrant, added, session, send, clock } = await limitedWorld(2);
    refusing(vault, w, ayseGrant.id, added.slice(0, 1));
    const stop = w.machine.stop.bind(w.machine);
    let away = true;
    w.machine.stop = async (runId, reason) => {
      if (away) {
        throw new Error("the link dropped");
      }
      return stop(runId, reason);
    };
    await send("say hello");
    const accounts = hub.service(ACCOUNTS);
    await until(
      async () => accounts.waits(session.id) && (accounts.nextWake() ?? 0) > clock.now(),
      "a takeover that failed once",
    );
    await hub.close();
    away = false;
    clock.advance(5 * 60_000);
    const next = await boot(w, {}, clock);
    vault.removed = (grantId) => next.service(FLEET).grant(grantId)?.removedAt !== null;
    next.service(ACCOUNTS).setVaultFactory((grantId, purpose) => vault.port(grantId, purpose));
    const told = async () =>
      (await window(next, ayse.id, session.id, 500)).items
        .filter((item) => item.kind === "notice" && item.visible)
        .map((item) => ({ subtype: item.subtype, reason: JSON.parse(item.payload).reason }));
    await until(async () => writtenTo(w).at(-1)?.includes("NEXT") === true, "the takeover", 6000);
    expect(writtenTo(w)).toEqual([["say hello"], ["NEXT"]]);
    expect(await told()).toEqual([{ subtype: "account_switch", reason: "refused" }]);
  });

  test("a takeover whose next account is at its limit by now waits for the reset without looking busy", async () => {
    const { hub, clock, added, session, state, items, send } = await limitedWorld(2);
    await send("say bir");
    await until(async () => textsOf(await items()).includes("bir"), "the answer");
    await until(async () => (await state()).status === "ready", "ready");
    const accounts = hub.service(ACCOUNTS);
    const reset = clock.now() + 3600_000;
    hub.db.run("UPDATE accounts SET limited_until = ?", [reset]);
    hub.db.run(
      "INSERT INTO limit_waits (session_id, wake_at, prompt_uuid, created_at, next_account) VALUES (?, ?, ?, ?, ?)",
      [session.id, clock.now(), uuid(), clock.now(), added[1]?.id ?? ""],
    );
    hub.service(PROJECTIONS).patch(session.id, { status: "starting" });
    await accounts.wakeDue();
    expect([accounts.nextWake(), (await state()).status]).toEqual([reset, "ready"]);
  });

  test("a continue waits for a claude that is busy, but a lost link is a failed try", async () => {
    const { hub, session } = await limitedWorld(1);
    const runs = hub.service(RUNS);
    runs.ensure = async () => "r_x";
    const resume = () =>
      hub.service(SESSIONS).resumeHidden(session.id, {
        text: CONTINUE_PROMPT,
        uuid: uuid(),
        announced: null,
        fits: () => false,
      });
    runs.isLinked = () => true;
    expect(await resume()).toBe("later");
    runs.isLinked = () => false;
    await expect(resume()).rejects.toThrow();
  });

  test("a takeover that never works says so without speaking of a limit", async () => {
    const { w, hub, vault, ayseGrant, added, session, notices, send, clock } = await limitedWorld(2);
    refusing(vault, w, ayseGrant.id, added.slice(0, 1));
    w.machine.stop = async () => {
      throw new Error("the link dropped");
    };
    await send("say hello");
    const accounts = hub.service(ACCOUNTS);
    await until(async () => accounts.waits(session.id), "the refused account");
    for (let attempt = 0; attempt < 8 && accounts.waits(session.id); attempt++) {
      await until(async () => (accounts.nextWake() ?? 0) > clock.now(), "a failed try");
      clock.advance(3600_000);
      await accounts.wakeDue();
    }
    expect((await notices()).at(-1)).toMatchObject({ subtype: "limit_resume_failed", refused: true });
    expect(accounts.waits(session.id)).toBe(false);
  });

  for (const accounts of [2, 1]) {
    test(`a removed account that Claude refuses in the middle of its work ${
      accounts === 2 ? "makes room for the next one" : "leaves a session that is not signed in"
    }`, async () => {
      const { w, hub, ayse, added, state, items, notices, send } = await limitedWorld(accounts);
      await send("tool deploy");
      await until(async () => (await state()).status === "waiting_answer", "the question");
      const [run] = runsOf(w);
      const accountId = added[0]?.id;
      const asked = (await items()).flatMap((item) =>
        item.kind === "user_input" ? [JSON.parse(item.payload).uuid] : [],
      );
      expect(await data(hub, ayse.id, "accounts.remove", { accountId }, uuid())).toMatchObject({
        running: 1,
      });
      const about = { error: "authentication_failed", session_id: "x" };
      const text = "OAuth token has been revoked · Please run /login";
      run?.emit({
        ...about,
        type: "assistant",
        message: { role: "assistant", content: [{ type: "text", text }] },
        parent_tool_use_id: null,
        uuid: uuid(),
      });
      run?.emit({
        ...about,
        type: "result",
        subtype: "success",
        is_error: true,
        result: text,
        num_turns: 1,
        user_message_uuids: asked,
        uuid: uuid(),
      });
      await until(async () => (await notices()).length > 0, "the hub's word");
      if (accounts === 2) {
        await until(async () => writtenTo(w).length === 2, "the takeover");
        expect(await notices()).toEqual([
          { subtype: "account_switch", from: accountId, to: added[1]?.id, reason: "refused" },
        ]);
      } else {
        expect((await notices()).map(({ subtype, detail }) => [subtype, detail])).toEqual([
          ["sign_in_needed", { problem: "claude_signed_out", params: { machine: "dev box", user: "dev" } }],
        ]);
      }
    });
  }

  test("with no account left that Claude takes, the session says so once and starts nothing", async () => {
    const { w, vault, ayseGrant, added, notices, send } = await limitedWorld(2);
    refusing(vault, w, ayseGrant.id, added);
    await send("say hello");
    await until(
      async () => (await notices()).some((notice) => notice.subtype === "sign_in_needed"),
      "the notice",
    );
    await Bun.sleep(100);
    expect((await notices()).map((notice) => notice.subtype)).toEqual(["account_switch", "sign_in_needed"]);
    expect(runsOf(w)).toHaveLength(2);
  });

  test("a limit does not move on to an account that Claude refuses", async () => {
    const { w, vault, ayseGrant, added, state, items, notices, send } = await limitedWorld(2);
    refusing(vault, w, ayseGrant.id, added.slice(0, 1));
    await send("say hello");
    await until(
      async () => textsOf(await items()).some((text) => text.startsWith("echo: A turn was cut off")),
      "the answer of the next account",
    );
    await until(async () => (await state()).status === "ready", "ready");
    await send("limit");
    await until(
      async () => (await notices()).some((notice) => notice.subtype === "accounts_exhausted"),
      "the wait for the reset",
    );
    expect(runsOf(w)).toHaveLength(2);
  });

  test("stop pressed while the hub changes accounts at a limit keeps Claude stopped", async () => {
    const { w, hub, ayse, session, state, items, notices, send } = await limitedWorld(2);
    w.machine.stopDelayMs = 150;
    await send("limit");
    await until(
      async () => w.machine.argvs.length === 1 && !hub.service(RUNS).isLive(session.id),
      "the change",
    );
    await data(hub, ayse.id, "sessions.stop", { sessionId: session.id }, uuid());
    await until(async () => (await state()).status === "stopped", "stopped");
    await Bun.sleep(300);
    expect(w.machine.argvs).toHaveLength(1);
    expect(continued(await items())).toHaveLength(0);
    expect((await state()).status).toBe("stopped");
    expect((await notices()).map((entry) => entry.subtype)).not.toContain("limit_resume");
    w.machine.stopDelayMs = 0;
    await send("say devam");
    await until(async () => textsOf(await items()).includes("devam"), "the next message works");
  });

  test("with every account at its limit the session waits for the first reset and then continues on its own", async () => {
    const { w, hub, clock, added, state, items, notices, send } = await limitedWorld(1);
    await send("limit");
    await until(
      async () => (await notices()).some((notice) => notice.subtype === "accounts_exhausted"),
      "exhausted",
    );
    expect((await notices()).at(-1)).toMatchObject({
      subtype: "accounts_exhausted",
      resumeAt: START + 3600_000,
    });
    await until(async () => (await state()).status === "limited", "limited");
    const accounts = hub.service(ACCOUNTS);
    expect(accounts.nextWake()).toBe(START + 3600_000);
    await accounts.wakeDue();
    expect(continued(await items())).toHaveLength(0);
    hub.db.run("UPDATE accounts SET limited_until = ?", [START + 7200_000]);
    clock.advance(3600_000);
    await accounts.wakeDue();
    expect(continued(await items())).toHaveLength(0);
    expect(accounts.nextWake()).toBe(START + 7200_000);
    clock.advance(3600_000);
    await accounts.wakeDue();
    await until(async () => continued(await items()).length === 1, "the hidden continue");
    await until(
      async () => textsOf(await items()).some((text) => text.startsWith("echo: Your previous turn")),
      "the continue reply",
    );
    expect(runsOf(w)).toHaveLength(1);
    expect(accounts.nextWake()).toBeNull();
    expect((await notices()).at(-1)?.subtype).toBe("limit_resume");
    expect((await state()).activeAccountId).toBe(added[0]?.id ?? null);
  });

  test("a pinned account waits for the person, and stopping a waiting session cancels the wait", async () => {
    const { w, hub, ayse, added, session, state, notices, send } = await limitedWorld(2);
    await data(hub, ayse.id, "accounts.useInSession", { sessionId: session.id, mode: added[0]?.id }, uuid());
    await send("limit");
    await until(async () => (await state()).status === "limited", "limited");
    expect((await notices()).map((notice) => notice.subtype)).toEqual(["account_limited"]);
    expect(hub.service(ACCOUNTS).nextWake()).toBeNull();
    expect(runsOf(w)).toHaveLength(1);

    await data(
      hub,
      ayse.id,
      "accounts.useInSession",
      { sessionId: session.id, mode: ACCOUNT_MODE_AUTO },
      uuid(),
    );
    await data(hub, ayse.id, "accounts.reorder", { accountIds: [added[1]?.id, added[0]?.id] }, uuid());
    await send("limit");
    await until(
      async () => (await notices()).some((notice) => notice.subtype === "accounts_exhausted"),
      "exhausted",
    );
    expect(hub.service(ACCOUNTS).nextWake()).not.toBeNull();
    w.machine.stop = async () => {
      throw new Error("the machine did not stop it in time");
    };
    await op(hub, ayse.id, "sessions.stop", { sessionId: session.id }, uuid());
    expect(hub.service(ACCOUNTS).nextWake()).toBeNull();
  });

  test("a good turn cancels a pending wait, and failing wakes stop after a few tries with a notice", async () => {
    const { hub, ayse, ayseGrant, clock, added, session, notices, send, state } = await limitedWorld(1);
    const accounts = hub.service(ACCOUNTS);
    await send("limit");
    await until(async () => accounts.nextWake() !== null, "the wait");
    await data(hub, ayse.id, "accounts.useInSession", { sessionId: session.id, mode: "machine" }, uuid());
    await send("say makine");
    await until(async () => accounts.nextWake() === null, "the wait cancelled by a good turn");

    await data(
      hub,
      ayse.id,
      "accounts.useInSession",
      { sessionId: session.id, mode: ACCOUNT_MODE_AUTO },
      uuid(),
    );
    clock.advance(3601_000);
    await send("limit");
    await until(async () => accounts.nextWake() !== null, "the second wait");
    accounts.slotMissing(added[0]?.id ?? "", ayseGrant.id);
    for (let attempt = 0; attempt < 5; attempt++) {
      clock.advance(3 * 3600_000);
      await accounts.wakeDue();
    }
    expect(accounts.nextWake()).toBeNull();
    expect((await notices()).at(-1)).toMatchObject({ subtype: "limit_resume_failed", code: "conflict" });
    expect((await state()).status).not.toBe("busy");
  });
});

describe("account edge cases", () => {
  test("changing machines never removes the last good copy", async () => {
    const { hub, vault, ayse, ayseGrant, ayseBuild } = await setup();
    const account = await data<Account>(
      hub,
      ayse.id,
      "accounts.addToken",
      { token: newToken(), grantIds: [ayseGrant.id] },
      uuid(),
    );
    vault.offline.add(ayseBuild.id);
    const refused = await op(
      hub,
      ayse.id,
      "accounts.setCopies",
      { accountId: account.id, grantIds: [ayseBuild.id] },
      uuid(),
    );
    expect(refused.body.err?.code).toBe("machine_offline");
    expect(vault.slots.get(ayseGrant.id)?.has(account.id)).toBe(true);
    const list = await data<AccountList>(hub, ayse.id, "accounts.list", {});
    expect(list.accounts[0]?.copies.find((copy) => copy.grantId === ayseGrant.id)?.state).toBe("written");
  });

  test("a copy comes only from a machine that still holds the token the person added", async () => {
    const { hub, vault, ayse, ayseGrant, ayseBuild } = await setup();
    const token = newToken();
    const account = await data<Account>(
      hub,
      ayse.id,
      "accounts.addToken",
      { token, grantIds: [ayseGrant.id] },
      uuid(),
    );
    vault.slots.get(ayseGrant.id)?.set(account.id, newToken());
    const refused = await op(
      hub,
      ayse.id,
      "accounts.setCopies",
      { accountId: account.id, grantIds: [ayseGrant.id, ayseBuild.id] },
      uuid(),
    );
    expect(refused.body.err?.code).toBe("machine_offline");
    expect(await hub.service(ACCOUNTS).copyToGrant(ayse.id, ayseBuild.id)).toEqual({ copied: 0, failed: 1 });
    expect(vault.slots.get(ayseBuild.id)?.get(account.id)).toBeUndefined();
  });

  for (const moment of ["read", "write"] as const) {
    test(`access removed during the ${moment} of a copy keeps no token and is not listed`, async () => {
      const { hub, vault, ayse, ayseGrant, ayseBuild } = await setup();
      const account = await data<Account>(
        hub,
        ayse.id,
        "accounts.addToken",
        { token: newToken(), grantIds: [ayseGrant.id] },
        uuid(),
      );
      vault.onUse = (use) => {
        if (use === moment) {
          hub.service(FLEET).retireGrant(ayseBuild.id);
        }
      };
      await op(
        hub,
        ayse.id,
        "accounts.setCopies",
        { accountId: account.id, grantIds: [ayseGrant.id, ayseBuild.id] },
        uuid(),
      );
      expect(vault.slots.get(ayseBuild.id)?.get(account.id)).toBeUndefined();
      const rows = hub.db.query<{ grant_id: string }, [string]>(
        "SELECT grant_id FROM account_slots WHERE account_id = ?",
      );
      expect(rows.all(account.id)).toEqual([{ grant_id: ayseGrant.id }]);
    });
  }

  test("two sends during an account switch start only one new claude", async () => {
    const { w, hub, ayse, ayseGrant } = await setup();
    const first = await data<Account>(hub, ayse.id, "accounts.addToken", { token: newToken() }, uuid());
    const second = await data<Account>(hub, ayse.id, "accounts.addToken", { token: newToken() }, uuid());
    const session = await data<SessionView>(
      hub,
      ayse.id,
      "sessions.create",
      { grantId: ayseGrant.id, cwd: "~" },
      uuid(),
    );
    await data(hub, ayse.id, "sessions.send", { sessionId: session.id, text: "say bir" }, uuid());
    await until(async () => textsOf((await window(hub, ayse.id, session.id)).items).includes("bir"), "bir");
    await until(
      async () =>
        (await data<SessionView>(hub, ayse.id, "sessions.get", { sessionId: session.id })).state?.status ===
        "ready",
      "ready",
    );
    await data(hub, ayse.id, "accounts.reorder", { accountIds: [second.id, first.id] }, uuid());
    await Promise.all([
      data(hub, ayse.id, "sessions.send", { sessionId: session.id, text: "say iki" }, uuid()),
      data(hub, ayse.id, "sessions.send", { sessionId: session.id, text: "say üç" }, uuid()),
    ]);
    await until(async () => textsOf((await window(hub, ayse.id, session.id)).items).includes("üç"), "üç");
    expect(runsOf(w)).toHaveLength(2);
  });

  test("a permission mode chosen while the account switches is the one the new claude starts with", async () => {
    const { w, hub, ayse, ayseGrant } = await setup();
    const first = await data<Account>(hub, ayse.id, "accounts.addToken", { token: newToken() }, uuid());
    const second = await data<Account>(hub, ayse.id, "accounts.addToken", { token: newToken() }, uuid());
    const session = await data<SessionView>(
      hub,
      ayse.id,
      "sessions.create",
      { grantId: ayseGrant.id, cwd: "~", permissionMode: "acceptEdits" },
      uuid(),
    );
    await data(hub, ayse.id, "sessions.send", { sessionId: session.id, text: "say bir" }, uuid());
    await until(
      async () =>
        (await data<SessionView>(hub, ayse.id, "sessions.get", { sessionId: session.id })).state?.status ===
          "ready" && runsOf(w).length === 1,
      "ready",
    );
    await data(hub, ayse.id, "accounts.reorder", { accountIds: [second.id, first.id] }, uuid());
    w.machine.stopDelayMs = 100;
    await data(hub, ayse.id, "sessions.send", { sessionId: session.id, text: "say iki" }, uuid());
    await until(async () => !hub.service(RUNS).isLive(session.id), "the old claude stopping");
    await data(
      hub,
      ayse.id,
      "sessions.setOptions",
      { sessionId: session.id, permissionMode: "default" },
      uuid(),
    );
    await until(async () => runsOf(w).length === 2, "the new claude");
    const modes = w.machine.argvs.map((argv) => argv[argv.indexOf("--permission-mode") + 1]);
    expect(modes).toEqual(["acceptEdits", "default"]);
  });
});

function gate() {
  let open: () => void = () => undefined;
  const passed = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { passed, open };
}

const slotRows = (hub: Hub) =>
  hub.db
    .query<{ grant_id: string; state: string }, []>(
      "SELECT grant_id, state FROM account_slots ORDER BY grant_id",
    )
    .all();

const tokensOn = (vault: MemoryVault, grantId: string): string[] => [
  ...(vault.slots.get(grantId)?.values() ?? []),
];

async function changingWorld() {
  const ctx = await setup();
  const { hub, ayse } = ctx;
  const fleet = hub.service(FLEET);
  const closed: string[] = [];
  const closeGrant = fleet.closeGrant;
  fleet.closeGrant = async (grantId) => {
    closed.push(grantId);
    await closeGrant(grantId);
  };
  const add = (grantIds?: readonly string[], label?: string, token = newToken()) =>
    op(
      hub,
      ayse.id,
      "accounts.addToken",
      { token, ...(grantIds === undefined ? {} : { grantIds }), ...(label === undefined ? {} : { label }) },
      uuid(),
    );
  const added = async (grantIds?: readonly string[], label?: string): Promise<Account> =>
    (await add(grantIds, label)).body.data as Account;
  const copies = (accountId: string, grantIds: readonly string[]) =>
    op(hub, ayse.id, "accounts.setCopies", { accountId, grantIds }, uuid());
  const remove = (accountId: string) =>
    data<{ leftovers: string[]; running: number }>(hub, ayse.id, "accounts.remove", { accountId }, uuid());
  const list = async () => (await data<AccountList>(hub, ayse.id, "accounts.list", {})).accounts;
  return { ...ctx, fleet, closed, add, added, copies, remove, list };
}

describe("token copies while something changes", () => {
  test("a token written to access that is removed meanwhile is taken back, and that access is closed again", async () => {
    const { vault, fleet, closed, add, added, copies, ayseGrant, ayseBuild } = await changingWorld();
    vault.onUse = (use, grantId) => {
      if (use === "write" && grantId === ayseBuild.id) {
        fleet.retireGrant(ayseBuild.id);
      }
    };
    const first = await add();
    expect(first.body).toMatchObject({ ok: true, data: { copies: [{ grantId: ayseGrant.id }] } });
    expect([tokensOn(vault, ayseGrant.id).length, tokensOn(vault, ayseBuild.id).length]).toEqual([1, 0]);
    expect(closed).toEqual([ayseBuild.id]);

    const lab = fleet.addGrant({ userId: ayseGrant.userId, machineId: ayseBuild.machineId, osUser: "lab" });
    const second = await added([ayseGrant.id]);
    vault.onUse = (use, grantId) => {
      if (use === "write" && grantId === lab.id) {
        fleet.retireGrant(lab.id);
        throw new Error("the line dropped before the answer");
      }
    };
    await copies(second.id, [ayseGrant.id, lab.id]);
    expect(tokensOn(vault, lab.id)).toEqual([]);
    expect(closed).toEqual([ayseBuild.id, lab.id]);
  });

  test("access that is in use by a removal under way is not closed by taking a token back", async () => {
    const { vault, fleet, closed, add, ayseBuild } = await changingWorld();
    const stopping = gate();
    const removals: Promise<void>[] = [];
    vault.onUse = (use, grantId) => {
      if (use === "write" && grantId === ayseBuild.id) {
        fleet.retireGrant(ayseBuild.id);
        removals.push(fleet.cleaning(ayseBuild.id, () => stopping.passed));
      }
    };
    expect((await add()).body.ok).toBe(true);
    expect([tokensOn(vault, ayseBuild.id), closed]).toEqual([[], []]);
    stopping.open();
    await Promise.all(removals);
    expect(closed).toEqual([ayseBuild.id]);
  });

  test("an account removed while a copy is written leaves no token on the new machine", async () => {
    const { hub, vault, ayse, added, copies, remove, list, ayseGrant, ayseBuild } = await changingWorld();
    const whileWriting = async <T>(work: () => Promise<T>, accountId: string): Promise<T> => {
      const hold = gate();
      const writing = gate();
      vault.onUse = async (use) => {
        if (use === "write") {
          writing.open();
          await hold.passed;
        }
      };
      const job = work();
      await writing.passed;
      const removal = remove(accountId);
      await until(async () => (await list()).length === 0, "the account to go");
      hold.open();
      expect(await removal).toEqual({ leftovers: [], running: 0 });
      return job;
    };
    const first = await added([ayseGrant.id]);
    vault.offline.add(ayseGrant.id);
    vault.offline.clear();
    const refused = await whileWriting(() => copies(first.id, [ayseGrant.id, ayseBuild.id]), first.id);
    expect(refused.body.err?.code).toBe("not_found");
    expect([tokensOn(vault, ayseGrant.id), tokensOn(vault, ayseBuild.id)]).toEqual([[], []]);

    vault.onUse = () => undefined;
    const second = await added([ayseGrant.id]);
    expect(
      await whileWriting(() => hub.service(ACCOUNTS).copyToGrant(ayse.id, ayseBuild.id), second.id),
    ).toEqual({ copied: 0, failed: 0 });
    expect([tokensOn(vault, ayseGrant.id), tokensOn(vault, ayseBuild.id)]).toEqual([[], []]);
    expect([await list(), slotRows(hub)]).toEqual([[], []]);
  });

  test("an account removed while its token is read is not written anywhere", async () => {
    const { hub, vault, ayse, added, copies, remove, ayseGrant, ayseBuild } = await changingWorld();
    for (const way of ["setCopies", "copyToGrant"] as const) {
      vault.onUse = () => undefined;
      const account = await added([ayseGrant.id]);
      vault.onUse = async (use) => {
        if (use === "read") {
          await remove(account.id);
        }
      };
      if (way === "setCopies") {
        expect((await copies(account.id, [ayseGrant.id, ayseBuild.id])).body.err?.code).toBe("not_found");
      } else {
        expect(await hub.service(ACCOUNTS).copyToGrant(ayse.id, ayseBuild.id)).toEqual({
          copied: 0,
          failed: 0,
        });
      }
      expect(vault.calls.filter((call) => call === `write ${ayseBuild.id} ${account.id}`)).toEqual([]);
    }
  });

  test("an account removed while one machine answers is asked for on no other machine", async () => {
    const { vault, fleet, ayseGrant, ayseBuild, added, copies, remove } = await changingWorld();
    const account = await added();
    for (const folder of vault.slots.values()) {
      folder.set(account.id, newToken());
    }
    const lab = fleet.addGrant({ userId: ayseGrant.userId, machineId: ayseBuild.machineId, osUser: "lab" });
    let removal: Promise<unknown> = Promise.resolve();
    vault.onUse = async (use) => {
      if (use === "read") {
        removal = remove(account.id);
        await Bun.sleep(20);
      }
    };
    const refused = await copies(account.id, [ayseGrant.id, ayseBuild.id, lab.id]);
    await removal;
    expect(refused.body.err?.code).toBe("not_found");
    expect(vault.calls.filter((call) => call.startsWith("read "))).toHaveLength(1);
  });

  test("a machine chosen while the account is being removed gets no token", async () => {
    const { vault, added, copies, remove, list, ayseGrant, ayseBuild } = await changingWorld();
    const account = await added([ayseGrant.id]);
    const hold = gate();
    const erasing = gate();
    vault.onUse = async (use) => {
      if (use === "remove") {
        erasing.open();
        await hold.passed;
      }
    };
    const removal = remove(account.id);
    await erasing.passed;
    expect(await list()).toEqual([]);
    const refused = await copies(account.id, [ayseGrant.id, ayseBuild.id]);
    hold.open();
    expect(await removal).toEqual({ leftovers: [], running: 0 });
    expect(refused.body.err?.code).toBe("not_found");
    expect([tokensOn(vault, ayseGrant.id), tokensOn(vault, ayseBuild.id)]).toEqual([[], []]);
  });

  test("a removed person's accounts are gone before the first machine answers", async () => {
    const { hub, vault, ayse, ayseBuild, added, list } = await changingWorld();
    await added(undefined, "A");
    await added(undefined, "B");
    const hold = gate();
    vault.onUse = () => hold.passed;
    const dropping = hub.service(ACCOUNTS).dropUser(ayse.id);
    expect(await list()).toEqual([]);
    hold.open();
    expect(await dropping).toEqual({ leftovers: [] });
    expect([...vault.slots.values()].map((folder) => folder.size)).toEqual([0, 0]);
    await added(undefined, "C");
    await added(undefined, "D");
    vault.offline.add(ayseBuild.id);
    expect(await hub.service(ACCOUNTS).dropUser(ayse.id)).toEqual({ leftovers: ["build box"] });
  });

  test("two changes of an account's machines at once never remove the last copy", async () => {
    const { vault, added, copies, list, ayseGrant, ayseBuild } = await changingWorld();
    const account = await added();
    vault.onUse = () => Bun.sleep(5);
    await Promise.all([copies(account.id, [ayseGrant.id]), copies(account.id, [ayseBuild.id])]);
    expect((await list())[0]?.copies.map((copy) => [copy.grantId, copy.state])).toEqual([
      [ayseBuild.id, "written"],
    ]);
    expect([tokensOn(vault, ayseGrant.id).length, tokensOn(vault, ayseBuild.id).length]).toEqual([0, 1]);
  });

  test("a copy that could not be deleted with its access is remembered until the account is removed", async () => {
    const { hub, vault, fleet, closed, added, remove, list, ayseGrant, ayseBuild } = await changingWorld();
    const leave = async () => {
      fleet.retireGrant(ayseBuild.id);
      vault.offline.add(ayseBuild.id);
      return hub.service(ACCOUNTS).dropGrant(ayseBuild.id);
    };
    const first = await added(undefined, "A");
    const second = await added(undefined, "B");
    expect(await leave()).toEqual({ failed: 2 });
    expect((await list()).map((account) => account.copies.map((copy) => copy.grantId))).toEqual([
      [ayseGrant.id],
      [ayseGrant.id],
    ]);
    expect(await remove(first.id)).toEqual({ leftovers: ["build box"], running: 0 });
    vault.offline.clear();
    expect(await remove(second.id)).toEqual({ leftovers: [], running: 0 });
    expect([...(vault.slots.get(ayseBuild.id)?.keys() ?? [])]).toEqual([first.id]);
    expect(closed).toEqual([ayseBuild.id, ayseBuild.id, ayseBuild.id]);
    expect(await hub.service(ACCOUNTS).dropGrant(ayseGrant.id)).toEqual({ failed: 0 });
  });
});

const leftoverRows = (hub: Hub): { account_id: string; grant_id: string }[] =>
  hub.db
    .query<{ account_id: string; grant_id: string }, []>(
      "SELECT account_id, grant_id FROM account_leftovers ORDER BY account_id, grant_id",
    )
    .all();

async function placedWorld() {
  const ctx = await changingWorld();
  const { hub, vault, fleet, ayse, ayseBuild } = ctx;
  const place = (grantId: string): string => {
    const found = fleet.grant(grantId);
    return found === null ? grantId : `${found.machineId}:${found.osUser}`;
  };
  vault.place = place;
  const accounts = hub.service(ACCOUNTS);
  const files = (grantId: string): string[] => [...(vault.slots.get(vault.place(grantId))?.keys() ?? [])];
  const leave = async (grantId: string, reachable = false): Promise<{ readonly failed: number }> => {
    fleet.retireGrant(grantId);
    if (!reachable) {
      vault.offline.add(grantId);
    }
    const result = await accounts.dropGrant(grantId);
    await fleet.closeGrant(grantId);
    vault.offline.delete(grantId);
    return result;
  };
  const again = (osUser = "ayse"): string =>
    fleet.addGrant({ userId: ayse.id, machineId: ayseBuild.machineId, osUser }).id;
  const restart = async (clock?: ManualClock): Promise<Hub> => {
    await hub.close();
    const next = await boot(ctx.w, {}, clock, (starting) => {
      vault.removed = (grantId) => starting.service(FLEET).grant(grantId)?.removedAt !== null;
      vault.place = (grantId) => {
        const found = starting.service(FLEET).grant(grantId);
        return found === null ? grantId : `${found.machineId}:${found.osUser}`;
      };
      starting.service(ACCOUNTS).setVaultFactory((grantId, purpose) => vault.port(grantId, purpose));
    });
    return next;
  };
  return { ...ctx, accounts, files, leave, again, restart };
}

describe("token copies that still have to be deleted", () => {
  test("access given again on the same machine user keeps its token when the machines change", async () => {
    const { hub, vault, accounts, ayse, ayseGrant, ayseBuild, added, copies, files, leave, again } =
      await placedWorld();
    const account = await added();
    expect(await leave(ayseBuild.id)).toEqual({ failed: 1 });
    expect(slotRows(hub)).toEqual([{ grant_id: ayseGrant.id, state: "written" }]);
    expect(leftoverRows(hub)).toEqual([{ account_id: account.id, grant_id: ayseBuild.id }]);
    const back = again();
    expect(await accounts.copyToGrant(ayse.id, back)).toEqual({ copied: 1, failed: 0 });
    expect(leftoverRows(hub)).toEqual([]);
    vault.calls.length = 0;
    expect((await copies(account.id, [back])).body.ok).toBe(true);
    await accounts.clearLeftovers();
    expect([files(back), files(ayseGrant.id)]).toEqual([[account.id], []]);
    expect(vault.calls).toEqual([`remove ${ayseGrant.id} ${account.id}`]);
  });

  test("a leftover of a file that is in use again is only forgotten", async () => {
    const { hub, accounts, ayse, ayseBuild, added, files, leave, again } = await placedWorld();
    const account = await added();
    await leave(ayseBuild.id);
    const back = again();
    await accounts.copyToGrant(ayse.id, back);
    hub.db.run("INSERT INTO account_leftovers (account_id, grant_id, since) VALUES (?, ?, ?)", [
      account.id,
      ayseBuild.id,
      Date.now(),
    ]);
    await accounts.clearLeftovers();
    expect([files(back), leftoverRows(hub)]).toEqual([[account.id], []]);
  });

  for (const moment of ["was", "is just being"] as const) {
    test(`a change of the machines does not wait for access that ${moment} removed`, async () => {
      const { hub, vault, fleet, ayseGrant, ayseBuild, added, copies, leave } = await placedWorld();
      const account = await added();
      if (moment === "was") {
        await leave(ayseBuild.id);
      } else {
        fleet.retireGrant(ayseBuild.id);
      }
      vault.onUse = (use, grantId) =>
        grantId === ayseBuild.id && use === "remove" ? new Promise<void>(() => undefined) : undefined;
      expect((await copies(account.id, [ayseGrant.id])).body.ok).toBe(true);
      expect(leftoverRows(hub)).toHaveLength(moment === "was" ? 1 : 0);
      expect(slotRows(hub)).toHaveLength(moment === "was" ? 1 : 2);
    });
  }

  test("one machine added twice keeps the token while one of its two entries still uses it", async () => {
    const { hub, vault, fleet, ayse, ayseBuild, space, added, copies, files, leave } = await placedWorld();
    const twin = await fleet.addMachine({ spaceId: space.id, name: "build by name", hostName: "build" });
    const key = { type: "ssh-ed25519", fingerprint: "SHA256:build", key: "AAAAbuild" };
    fleet.pinHostKey(ayseBuild.machineId, "10.0.0.6:22", key, true);
    fleet.pinHostKey(twin.id, "build:22", key, true);
    const second = fleet.addGrant({ userId: ayse.id, machineId: twin.id, osUser: "ayse" });
    vault.place = (grantId) => (grantId === second.id || grantId === ayseBuild.id ? "build" : grantId);
    const account = await added([ayseBuild.id, second.id]);
    expect((await copies(account.id, [second.id])).body.ok).toBe(true);
    expect(files(second.id)).toEqual([account.id]);
    expect((await copies(account.id, [ayseBuild.id, second.id])).body.ok).toBe(true);
    expect(await leave(second.id, true)).toEqual({ failed: 0 });
    expect([files(ayseBuild.id), slotRows(hub), leftoverRows(hub)]).toEqual([
      [account.id],
      [{ grant_id: ayseBuild.id, state: "written" }],
      [],
    ]);
  });

  test("a token is written only after an older copy of the same file is gone for good", async () => {
    const { vault, accounts, ayse, ayseBuild, added, files, leave, again } = await placedWorld();
    const account = await added();
    const hold = gate();
    const erasing = gate();
    vault.onUse = async (use) => {
      if (use === "remove") {
        erasing.open();
        await hold.passed;
      }
    };
    const leaving = leave(ayseBuild.id, true);
    await erasing.passed;
    const back = again();
    const copying = accounts.copyToGrant(ayse.id, back);
    await Bun.sleep(20);
    hold.open();
    expect(await leaving).toEqual({ failed: 0 });
    expect(await copying).toEqual({ copied: 1, failed: 0 });
    expect(files(back)).toEqual([account.id]);
  });

  test("a clean-up that fails because the access went meanwhile is not forgotten", async () => {
    const { hub, vault, fleet, ayseGrant, ayseBuild, added, copies, remove, files } = await placedWorld();
    const account = await added([ayseGrant.id]);
    vault.onUse = (use, grantId) => {
      if (grantId === ayseBuild.id && use === "write") {
        fleet.retireGrant(ayseBuild.id);
      }
      if (grantId === ayseBuild.id && use === "remove") {
        throw new Error("the line dropped");
      }
    };
    await copies(account.id, [ayseGrant.id, ayseBuild.id]);
    expect([slotRows(hub), leftoverRows(hub)]).toEqual([
      [{ grant_id: ayseGrant.id, state: "written" }],
      [{ account_id: account.id, grant_id: ayseBuild.id }],
    ]);
    vault.onUse = () => undefined;
    expect(await remove(account.id)).toEqual({ leftovers: [], running: 0 });
    expect([files(ayseGrant.id), files(ayseBuild.id), leftoverRows(hub)]).toEqual([[], [], []]);
  });

  test("a hub that stops while an account is being removed deletes its copies when it starts again", async () => {
    const { hub, vault, added, remove, files, restart, ayseGrant, ayseBuild } = await placedWorld();
    const account = await added();
    const hold = gate();
    const asked = gate();
    hub.service(RUNS).leaveAccount = async () => {
      asked.open();
      await hold.passed;
      return 0;
    };
    const removal = remove(account.id);
    await asked.passed;
    expect([files(ayseGrant.id).length, files(ayseBuild.id).length]).toEqual([1, 1]);
    vault.calls.length = 0;
    const next = await restart();
    hold.open();
    await removal.catch(() => undefined);
    await until(async () => leftoverRows(next).length === 0, "the clean-up");
    expect([files(ayseGrant.id), files(ayseBuild.id)]).toEqual([[], []]);
    expect(vault.calls).toHaveLength(2);
  });

  test("a hub that stops before a new account is stored deletes what it wrote when it starts again", async () => {
    const { hub, vault, add, files, restart, ayseGrant, ayseBuild } = await placedWorld();
    const hold = gate();
    const writing = gate();
    vault.onUse = async (use, grantId) => {
      if (use === "write" && grantId === ayseBuild.id) {
        writing.open();
        await hold.passed;
      }
    };
    const adding = add().catch(() => undefined);
    await writing.passed;
    await hub.service(ACCOUNTS).clearLeftovers();
    expect([files(ayseGrant.id).length, leftoverRows(hub).length]).toEqual([1, 2]);
    const next = await restart();
    hold.open();
    await adding;
    await until(async () => leftoverRows(next).length === 0, "the clean-up");
    expect([files(ayseGrant.id), files(ayseBuild.id), slotRows(next)]).toEqual([[], [], []]);
  });

  test("a pass in the middle of storing an account takes nothing away from it", async () => {
    const { hub, vault, accounts, add, files, ayseGrant, ayseBuild } = await placedWorld();
    vault.onUse = async (use, grantId) => {
      if (use === "write" && grantId === ayseBuild.id) {
        await accounts.clearLeftovers();
      }
    };
    expect((await add()).body.ok).toBe(true);
    expect([files(ayseGrant.id).length, files(ayseBuild.id).length, leftoverRows(hub)]).toEqual([1, 1, []]);
  });

  test("every six hours all machines are tried side by side, and removed access is closed again", async () => {
    const spy = spyOn(globalThis, "setInterval");
    const ctx = await placedWorld();
    const every = spy.mock.calls.filter(([, ms]) => ms === 6 * 3600_000).map(([job]) => job);
    spy.mockRestore();
    const { hub, vault, fleet, closed, added, files, leave, again, ayseBuild } = ctx;
    const lab = again("lab");
    const account = await added();
    await leave(ayseBuild.id);
    await leave(lab);
    fleet.retireGrant(ctx.ayseGrant.id);
    closed.length = 0;
    const stuck = gate();
    vault.onUse = async (use, grantId) => {
      if (use === "remove" && grantId === ayseBuild.id) {
        await stuck.passed;
        throw new Error("the machine did not answer");
      }
    };
    for (const job of every) {
      job();
    }
    await until(async () => leftoverRows(hub).length === 1, "the machines that answer");
    expect([files(lab), files(ctx.ayseGrant.id), slotRows(hub)]).toEqual([[], [], []]);
    expect(leftoverRows(hub)).toEqual([{ account_id: account.id, grant_id: ayseBuild.id }]);
    stuck.open();
    await until(async () => closed.includes(ayseBuild.id), "the last machine");
    expect(closed.sort()).toEqual([ctx.ayseGrant.id, ayseBuild.id, lab].sort());
    expect(leftoverRows(hub)).toHaveLength(1);
  });

  test("a copy is forgotten after thirty days or with its machine, which nobody is told about then", async () => {
    const { hub, vault, accounts, fleet, ayse, added, remove, leave, again, ayseBuild } = await placedWorld();
    const account = await added();
    const lab = again("lab");
    await leave(ayseBuild.id);
    hub.db.run("UPDATE account_leftovers SET since = since - ?", [30 * 86_400_000 - 60_000]);
    vault.offline.add(ayseBuild.id);
    await accounts.clearLeftovers();
    expect(leftoverRows(hub)).toHaveLength(1);
    hub.db.run("UPDATE account_leftovers SET since = since - 60000");
    vault.calls.length = 0;
    await accounts.clearLeftovers();
    expect([leftoverRows(hub), vault.calls]).toEqual([[], []]);

    await accounts.copyToGrant(ayse.id, lab);
    expect(await leave(lab)).toEqual({ failed: 1 });
    await fleet.removeMachine(ayseBuild.machineId);
    vault.offline.add(lab);
    expect(await remove(account.id)).toEqual({ leftovers: [], running: 0 });
    expect(leftoverRows(hub)).toEqual([]);
  });

  test("a hub that closes asks no further machine and writes nothing down any more", async () => {
    const { w, hub, vault, accounts, added, leave, ayseBuild } = await placedWorld();
    await added();
    await added();
    await leave(ayseBuild.id);
    const hold = gate();
    const erasing = gate();
    vault.onUse = async (use) => {
      if (use === "remove") {
        erasing.open();
        await hold.passed;
      }
    };
    vault.calls.length = 0;
    const clearing = accounts.clearLeftovers();
    await erasing.passed;
    await hub.close();
    hold.open();
    await clearing;
    await accounts.clearLeftovers();
    expect(vault.calls).toHaveLength(1);
    expect(w.log.entries.filter((entry) => entry.level === "error")).toEqual([]);
  });

  test("copying to a new machine waits for a change of the machines and looks again", async () => {
    const { hub, vault, accounts, ayse, ayseGrant, ayseBuild, added, copies, list, files } =
      await placedWorld();
    const account = await added([ayseGrant.id]);
    const hold = gate();
    const reading = gate();
    vault.onUse = async (use) => {
      if (use === "read") {
        reading.open();
        await hold.passed;
      }
    };
    const moving = copies(account.id, [ayseBuild.id]);
    await reading.passed;
    const copying = accounts.copyToGrant(ayse.id, ayseBuild.id);
    await Bun.sleep(5);
    hold.open();
    expect((await moving).body.ok).toBe(true);
    expect(await copying).toEqual({ copied: 0, failed: 0 });
    expect(vault.calls.filter((call) => call.startsWith("write ")).length).toBe(2);
    expect((await list())[0]?.copies.map((copy) => [copy.grantId, copy.state])).toEqual([
      [ayseBuild.id, "written"],
    ]);
    expect([files(ayseGrant.id), files(ayseBuild.id), leftoverRows(hub)]).toEqual([[], [account.id], []]);
  });
});

describe("storing a new account", () => {
  test("a token no machine confirmed is taken back from all of them", async () => {
    const { vault, add, list, ayseGrant, ayseBuild } = await changingWorld();
    vault.onUse = (use) => {
      if (use === "write") {
        throw new Error("the line dropped before the answer");
      }
    };
    expect((await add()).body.err?.code).toBe("machine_offline");
    expect([tokensOn(vault, ayseGrant.id), tokensOn(vault, ayseBuild.id)]).toEqual([[], []]);
    expect(await list()).toEqual([]);
  });

  test("the account is stored before Claude is asked whose it is, and named afterwards", async () => {
    const { vault, add, remove, list } = await changingWorld();
    const hold = gate();
    const asked = gate();
    vault.onUse = async (use) => {
      if (use === "identify") {
        asked.open();
        await hold.passed;
      }
    };
    const token = newToken();
    const adding = add(undefined, undefined, token);
    await asked.passed;
    expect((await list()).map((account) => [account.label, account.email, account.copies.length])).toEqual([
      ["Claude 1", null, 2],
    ]);
    hold.open();
    expect((await adding).body.ok).toBe(true);
    const email = `fake-${token.slice(-4).toLowerCase()}@example.test`;
    expect((await list()).map((account) => [account.label, account.email, account.plan])).toEqual([
      [email, email, "max"],
    ]);

    vault.onUse = async (use) => {
      if (use === "identify") {
        await remove((await list())[1]?.id ?? "");
      }
    };
    expect((await add(undefined, "İş")).body.err?.code).toBe("not_found");
    expect(await list()).toHaveLength(1);
  });

  test("a person has at most a hundred accounts", async () => {
    const { hub, vault, ayse, ayseGrant, add, list } = await changingWorld();
    const insert = hub.db.query<unknown, [string, string, number]>(
      "INSERT INTO accounts (id, user_id, label, position, created_at) VALUES (?, ?, 'x', ?, 1)",
    );
    for (let index = 0; index < 99; index++) {
      insert.run(`acc_${index}`, ayse.id, index);
    }
    const answers = await Promise.all([add(undefined, "A"), add(undefined, "B")]);
    expect(answers.filter((answer) => answer.body.ok)).toHaveLength(1);
    expect(await list()).toHaveLength(100);
    expect(tokensOn(vault, ayseGrant.id)).toHaveLength(1);
    vault.calls.length = 0;
    const refused = await add();
    expect(refused.body.err).toMatchObject({
      code: "conflict",
      message: "you already have 100 accounts; remove one before you add another",
    });
    const login = await op(hub, ayse.id, "accounts.loginStart", { grantId: ayseGrant.id }, uuid());
    expect([login.body.err?.code, vault.calls]).toEqual(["conflict", []]);
  });

  for (const end of ["cancelled", "replaced"] as const) {
    test(`a sign-in that is ${end} while its token is stored adds nothing`, async () => {
      const { hub, vault, ayse, ayseGrant, ayseBuild, list } = await changingWorld();
      const scripts = [scriptedSetupToken(newToken()), scriptedSetupToken(newToken())];
      hub
        .service(ACCOUNTS)
        .setLoginTransport(() => scripts.shift()?.transport ?? scriptedSetupToken("").transport);
      const start = () =>
        data<{ id: string }>(hub, ayse.id, "accounts.loginStart", { grantId: ayseGrant.id }, uuid());
      const first = await start();
      const state = async () =>
        (await data<{ state: string }>(hub, ayse.id, "accounts.loginState", { loginId: first.id })).state;
      await until(async () => (await state()) === "waiting_code", "the link");
      const hold = gate();
      const writing = gate();
      vault.onUse = async (use) => {
        if (use === "write") {
          writing.open();
          await hold.passed;
        }
      };
      await data(hub, ayse.id, "accounts.loginCode", { loginId: first.id, code: "fake-code" }, uuid());
      await writing.passed;
      if (end === "cancelled") {
        await data(hub, ayse.id, "accounts.loginCancel", { loginId: first.id }, uuid());
      } else {
        await start();
      }
      expect(await state()).toBe("cancelled");
      hold.open();
      await until(
        async () => vault.calls.filter((call) => call.startsWith("remove ")).length === 2,
        "the clean-up",
      );
      expect([tokensOn(vault, ayseGrant.id), tokensOn(vault, ayseBuild.id)]).toEqual([[], []]);
      expect([await list(), await state()]).toEqual([[], "cancelled"]);
    });
  }

  test("a sign-in is done as soon as its account is stored, so a late cancel changes nothing", async () => {
    const { hub, vault, ayse, ayseGrant, list } = await changingWorld();
    const script = scriptedSetupToken(newToken());
    hub.service(ACCOUNTS).setLoginTransport(() => script.transport);
    const login = await data<{ id: string }>(
      hub,
      ayse.id,
      "accounts.loginStart",
      { grantId: ayseGrant.id },
      uuid(),
    );
    const view = () =>
      data<{ state: string; accountId: string | null }>(hub, ayse.id, "accounts.loginState", {
        loginId: login.id,
      });
    await until(async () => (await view()).state === "waiting_code", "the link");
    const hold = gate();
    const asked = gate();
    vault.onUse = async (use) => {
      if (use === "identify") {
        asked.open();
        await hold.passed;
      }
    };
    await data(hub, ayse.id, "accounts.loginCode", { loginId: login.id, code: "fake-code" }, uuid());
    await asked.passed;
    const late = await data<{ state: string }>(
      hub,
      ayse.id,
      "accounts.loginCancel",
      { loginId: login.id },
      uuid(),
    );
    expect(late.state).toBe("done");
    hold.open();
    await until(async () => (await list())[0]?.email !== null, "the e-mail");
    expect((await view()).accountId).toBe((await list())[0]?.id ?? "");
  });
});

describe("a running claude and its removed account", () => {
  async function talking() {
    const ctx = await changingWorld();
    const { w, hub, vault, ayse, ayseGrant } = ctx;
    const account = await ctx.added();
    const open = async (): Promise<string> =>
      (await data<SessionView>(hub, ayse.id, "sessions.create", { grantId: ayseGrant.id, cwd: "~" }, uuid()))
        .id;
    const send = (sessionId: string, text: string) =>
      data(hub, ayse.id, "sessions.send", { sessionId, text }, uuid());
    const status = async (sessionId: string) =>
      (await data<SessionView>(hub, ayse.id, "sessions.get", { sessionId })).state?.status;
    const quiet = await open();
    await send(quiet, "say bir");
    await until(async () => (await status(quiet)) === "ready", "ready");
    const alive = () => [...w.machine.runs.values()].filter((run) => run.exitCode === null).length;
    const aliveAtErase: number[] = [];
    vault.onUse = (use, grantId) => {
      if (use === "remove" && grantId === ayseGrant.id) {
        aliveAtErase.push(alive());
      }
    };
    return { ...ctx, account, open, send, status, quiet, alive, aliveAtErase };
  }

  test("removing the account closes a quiet claude first and says how many still work with it", async () => {
    const { hub, account, open, send, status, quiet, alive, aliveAtErase, remove } = await talking();
    const working = await open();
    await send(working, "tool rm -rf build");
    await until(async () => (await status(working)) === "waiting_answer", "the question");
    expect(await remove(account.id)).toEqual({ leftovers: [], running: 1 });
    expect([alive(), aliveAtErase]).toEqual([1, [1]]);
    expect([hub.service(RUNS).isLive(quiet), hub.service(RUNS).isLive(working)]).toEqual([false, true]);
  });

  test("taking the account from a machine closes a quiet claude there first", async () => {
    const { account, copies, alive, aliveAtErase, ayseBuild } = await talking();
    expect((await copies(account.id, [ayseBuild.id])).body.ok).toBe(true);
    expect([alive(), aliveAtErase]).toEqual([0, [0]]);
  });

  test("while the account is taken from a machine no new claude starts with it there", async () => {
    const { hub, account, copies, ayseBuild, ayseGrant, quiet } = await talking();
    const runs = hub.service(RUNS);
    const accounts = hub.service(ACCOUNTS);
    const leave = runs.leaveAccount;
    expect(accounts.credentials(quiet, ayseGrant.id).accountId).toBe(account.id);
    let asked: unknown = null;
    runs.leaveAccount = async (...args) => {
      try {
        accounts.credentials(quiet, ayseGrant.id);
      } catch (error) {
        asked = error;
      }
      return leave(...args);
    };
    expect((await copies(account.id, [ayseBuild.id])).body.ok).toBe(true);
    expect(asked).toMatchObject({ detail: { problem: "no_account_here" } });
  });
});

describe("a limit that is over, or was never true", () => {
  const START = Date.UTC(2026, 11, 13, 12, 0, 0);
  const HOUR = 3600_000;

  async function waiting(sessions: number) {
    const clock = manualClock(START);
    const ctx = await setup(clock);
    const { hub, vault, ayse, ayseGrant } = ctx;
    vault.now = () => clock.now();
    const accounts = hub.service(ACCOUNTS);
    const account = await data<Account>(hub, ayse.id, "accounts.addToken", { token: newToken() }, uuid());
    const contexts: RunContext[] = [];
    for (let index = 0; index < sessions; index++) {
      const session = await data<SessionView>(
        hub,
        ayse.id,
        "sessions.create",
        { grantId: ayseGrant.id, cwd: "~" },
        uuid(),
      );
      contexts.push({ sessionId: session.id, runId: "r_x", grantId: ayseGrant.id, accountId: account.id });
    }
    const view = async () => (await data<AccountList>(hub, ayse.id, "accounts.list", {})).accounts[0];
    const measure = async (windows: Parameters<typeof rateInfo>[0]) => {
      vault.readings.set(account.id, () => probeOutput(rateInfo(windows)));
      clock.advance(11 * 60_000);
      accounts.focus(ayse.id, true);
      await accounts.measureDue();
    };
    const resumed: string[] = [];
    let resume: (sessionId: string) => Promise<"sent" | "later" | "over"> = async () => "sent";
    hub.service(SESSIONS).resumeHidden = async (sessionId) => {
      resumed.push(sessionId);
      return resume(sessionId);
    };
    return {
      ...ctx,
      clock,
      accounts,
      account,
      contexts,
      view,
      measure,
      resumed,
      onResume: (next: typeof resume) => {
        resume = next;
      },
    };
  }

  test("a machine that never answers holds up no other session, and later ones are still woken by the clock", async () => {
    const { hub, clock, accounts, contexts, resumed, onResume } = await waiting(2);
    const [stuck, later] = contexts;
    if (stuck === undefined || later === undefined) {
      throw new Error("two sessions are needed");
    }
    const hold = gate();
    onResume(async (sessionId) => {
      if (sessionId === stuck.sessionId) {
        await hold.passed;
      }
      return "sent";
    });
    accounts.limited(stuck, { window: "five_hour", resetsAt: (START + HOUR) / 1000 });
    accounts.limited(later, { window: "five_hour", resetsAt: (START + HOUR + 1000) / 1000 });
    hub.db.run("UPDATE accounts SET limited_until = NULL");
    clock.advance(HOUR);
    void accounts.wakeDue();
    expect(resumed).toEqual([stuck.sessionId]);
    expect(accounts.nextWake()).toBe(START + HOUR + 1000);
    await accounts.wakeDue();
    expect(resumed).toEqual([stuck.sessionId]);
    clock.advance(1000);
    await accounts.wakeDue();
    expect(resumed).toEqual([stuck.sessionId, later.sessionId]);
    expect([accounts.nextWake(), accounts.waits(stuck.sessionId)]).toEqual([null, true]);
    hold.open();
    await until(async () => !accounts.waits(stuck.sessionId), "the first one to end");
  });

  test("the hub's own timer goes on while one session is still being woken", async () => {
    const { hub, clock, accounts, contexts, resumed, onResume } = await waiting(3);
    const [stuck, later, last] = contexts;
    if (stuck === undefined || later === undefined || last === undefined) {
      throw new Error("three sessions are needed");
    }
    onResume((sessionId) =>
      sessionId === stuck.sessionId ? new Promise<"sent">(() => undefined) : Promise.resolve("sent"),
    );
    accounts.limited(stuck, { window: "five_hour", resetsAt: (START + HOUR) / 1000 });
    accounts.limited(later, { window: "five_hour", resetsAt: (START + HOUR + 100) / 1000 });
    clock.advance(HOUR);
    hub.db.run("UPDATE accounts SET limited_until = NULL");
    accounts.limited(last, { window: "seven_day", resetsAt: (START + 3 * HOUR) / 1000 });
    hub.db.run("UPDATE accounts SET limited_until = NULL");
    await until(async () => resumed.length === 1, "the first wake");
    clock.advance(100);
    await until(async () => resumed.includes(later.sessionId), "the second wake");
    expect(resumed).toEqual([stuck.sessionId, later.sessionId]);
  });

  test("a limit that arrives while the session is being continued is not forgotten", async () => {
    const { clock, accounts, contexts, onResume } = await waiting(1);
    const [context] = contexts;
    if (context === undefined) {
      throw new Error("a session is needed");
    }
    onResume(async () => {
      accounts.limited(context, { window: "five_hour", resetsAt: (START + 3 * HOUR) / 1000 });
      return "sent";
    });
    accounts.limited(context, { window: "five_hour", resetsAt: (START + HOUR) / 1000 });
    clock.advance(HOUR);
    await accounts.wakeDue();
    expect([accounts.waits(context.sessionId), accounts.nextWake()]).toEqual([true, START + 3 * HOUR]);
  });

  test("when Claude is cut off again right after every try, the hub gives up and says so", async () => {
    const { hub, ayse, clock, accounts, contexts, resumed } = await waiting(1);
    const [context] = contexts;
    if (context === undefined) {
      throw new Error("a session is needed");
    }
    const { sessionId } = context;
    const cutOff = async (times: number): Promise<number> => {
      const before = resumed.length;
      for (let time = 0; time < times; time++) {
        accounts.limited(context, { window: "five_hour", resetsAt: clock.now() / 1000 + 61 });
        hub.db.run("UPDATE accounts SET limited_until = NULL");
        clock.advance(61_000);
        await accounts.wakeDue();
      }
      return resumed.length - before;
    };
    expect(await cutOff(3)).toBe(3);
    accounts.cancelWait(sessionId);
    expect(await cutOff(9)).toBe(4);
    const last = (await window(hub, ayse.id, sessionId, 500)).items.findLast(
      (item) => item.kind === "notice",
    );
    expect([last?.subtype, JSON.parse(last?.payload ?? "{}").detail]).toEqual([
      "limit_resume_failed",
      { problem: "cut_off_again", params: { count: 4 } },
    ]);
    expect(accounts.waits(sessionId)).toBe(false);
    clock.advance(11 * 60_000);
    expect(await cutOff(1)).toBe(1);
  });

  test("a reset time that is already past makes the hub wait a minute, not a second", async () => {
    const { accounts, contexts, view } = await waiting(1);
    const [context] = contexts;
    if (context === undefined) {
      throw new Error("a session is needed");
    }
    accounts.limited(context, { window: "five_hour", resetsAt: (START - HOUR) / 1000 });
    expect([accounts.nextWake(), (await view())?.limitedUntil]).toEqual([START + 60_000, START + 60_000]);
  });

  test("a measurement that names the refused window as open lifts the limit and continues at once", async () => {
    const { clock, accounts, contexts, view, measure, resumed } = await waiting(1);
    const [context] = contexts;
    if (context === undefined) {
      throw new Error("a session is needed");
    }
    const far = START + 20 * 24 * HOUR;
    accounts.limited(context, { window: "seven_day", resetsAt: far / 1000 });
    accounts.limited(context, { window: "five_hour", resetsAt: (START + HOUR) / 1000 });
    const limit = async () => {
      const found = await view();
      return [found?.limitedUntil, found?.limitedWindow];
    };
    expect(await limit()).toEqual([far, "seven_day"]);
    accounts.rateInfo(context, rateInfo({ seven_day: { utilization: 0.1, resetsAt: far } }));
    await measure({ five_hour: { utilization: 0.1, resetsAt: START + HOUR } });
    expect(await limit()).toEqual([far, "seven_day"]);
    await measure({ seven_day: { utilization: 1, resetsAt: far, status: "rejected" } });
    expect(await limit()).toEqual([far, "seven_day"]);
    expect([resumed, accounts.waits(context.sessionId)]).toEqual([[], true]);
    await measure({ seven_day: { utilization: 0.1, resetsAt: far } });
    expect(await limit()).toEqual([null, null]);
    expect(accounts.nextWake()).toBe(clock.now());
    await until(async () => resumed.length === 1, "the continue by the hub's own timer");
  });

  test("a measurement that began before the limit was reported does not lift it", async () => {
    const { clock, vault, accounts, account, ayse, contexts, view, measure, resumed } = await waiting(1);
    const [context] = contexts;
    if (context === undefined) {
      throw new Error("a session is needed");
    }
    const until5 = START + 5 * HOUR;
    const open = { five_hour: { utilization: 0.99, resetsAt: until5 } };
    const hold = gate();
    const asked = gate();
    vault.readings.set(account.id, async () => {
      asked.open();
      await hold.passed;
      return probeOutput(rateInfo(open));
    });
    clock.advance(11 * 60_000);
    accounts.focus(ayse.id, true);
    const measuring = accounts.measureDue();
    await asked.passed;
    accounts.limited(context, { window: "five_hour", resetsAt: until5 / 1000 });
    clock.advance(1000);
    hold.open();
    await measuring;
    expect([(await view())?.limitedUntil, accounts.nextWake(), resumed]).toEqual([until5, until5, []]);
    await measure(open);
    expect((await view())?.limitedUntil).toBeNull();
  });

  test("a report without a name keeps the name of the limit that is in force, and only that", async () => {
    const { clock, accounts, contexts, view } = await waiting(1);
    const [context] = contexts;
    if (context === undefined) {
      throw new Error("a session is needed");
    }
    const limit = async () => {
      const found = await view();
      return [found?.limitedUntil, found?.limitedWindow];
    };
    accounts.limited(context, { window: "five_hour", resetsAt: (START + 10 * 60_000) / 1000 });
    accounts.limited(context, { window: null, resetsAt: null });
    expect(await limit()).toEqual([START + 30 * 60_000, "five_hour"]);
    clock.advance(30 * 60_000);
    accounts.limited(context, { window: null, resetsAt: null });
    expect(await limit()).toEqual([START + 60 * 60_000, null]);
  });

  test("after a continue that failed the hub's own timer tries again at the next due time", async () => {
    const { hub, clock, accounts, contexts, resumed, onResume } = await waiting(1);
    const [context] = contexts;
    if (context === undefined) {
      throw new Error("a session is needed");
    }
    onResume(async () => {
      await Bun.sleep(5);
      if (resumed.length === 1) {
        clock.advance(60_000);
        throw new Error("the machine did not answer");
      }
      return "sent";
    });
    accounts.limited(context, { window: "five_hour", resetsAt: (START + HOUR) / 1000 });
    hub.db.run("UPDATE accounts SET limited_until = NULL");
    clock.advance(HOUR);
    await accounts.wakeDue();
    expect([resumed.length, accounts.nextWake()]).toEqual([1, START + HOUR + 60_000]);
    await until(async () => resumed.length === 2 && !accounts.waits(context.sessionId), "the second try");
  });

  test("a limit that arrives while a continue is failing is kept as it is", async () => {
    const { hub, clock, accounts, contexts, onResume } = await waiting(1);
    const [context] = contexts;
    if (context === undefined) {
      throw new Error("a session is needed");
    }
    onResume(async () => {
      await Bun.sleep(5);
      accounts.limited(context, { window: "five_hour", resetsAt: (START + 3 * HOUR) / 1000 });
      throw new Error("the machine did not answer");
    });
    accounts.limited(context, { window: "five_hour", resetsAt: (START + HOUR) / 1000 });
    hub.db.run("UPDATE accounts SET limited_until = NULL");
    clock.advance(HOUR);
    await accounts.wakeDue();
    expect(accounts.nextWake()).toBe(START + 3 * HOUR);
    const attempts = hub.db.query<{ attempts: number }, []>("SELECT attempts FROM limit_waits").get();
    expect(attempts).toEqual({ attempts: 0 });
  });

  test("a machine that invents usage windows fills no more than sixteen rows", async () => {
    const { clock, accounts, contexts, view } = await waiting(1);
    const [context] = contexts;
    if (context === undefined) {
      throw new Error("a session is needed");
    }
    for (let index = 0; index < 30; index++) {
      clock.advance(1);
      accounts.rateInfo(context, { status: "allowed", rateLimitType: `w${String(index).padStart(2, "0")}` });
    }
    expect((await view())?.usage.map((usage) => usage.window)).toEqual(
      Array.from({ length: 16 }, (_, index) => `w${index + 14}`),
    );
  });
});
