import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  AccountListSchema,
  type AccountLogin,
  AccountLoginSchema,
  type ErrorDetail,
  GrantAddedSchema,
  MachineEditedSchema,
  OptionsResultSchema,
  type ProbeResult,
  ProbeResultSchema,
  type ProblemNotice,
  ProblemNoticeSchema,
  type SessionItem,
  SessionListSchema,
  type SessionStateWire,
  SessionSummarySchema,
  SessionWindowSchema,
  SpaceDetailSchema,
  type SpaceGrant,
  type SpaceMachine,
  SpaceMachineSchema,
  StopResultSchema,
  TakenBackSchema,
  WireErrorSchema,
} from "@apex-hub/protocol";
import { ACCOUNTS } from "@apex-hub/server-accounts";
import { FLEET } from "@apex-hub/server-fleet";
import { SPACES } from "@apex-hub/server-identity";
import { memoryLogger } from "@apex-hub/server-kernel";
import { type DevHub, startDevHub } from "./dev-hub";
import { DEAD_TOKEN, LOST_TOKEN } from "./failures";

let dir = "";
let dev: DevHub;
let spaceId = "";

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "apex-dev-hub-"));
  dev = await startDevHub({
    dataDir: join(dir, "data"),
    port: 0,
    webDist: null,
    tickMs: 5,
    history: 0,
    log: memoryLogger(),
    empty: true,
    probeMinutes: 1,
  });
  spaceId = dev.hub.service(SPACES).personal(dev.userId).id;
});

beforeEach(async () => {
  for (const account of (await ask(AccountListSchema, "accounts.list", {})).accounts) {
    await run("accounts.remove", { accountId: account.id });
  }
});

afterAll(async () => {
  await dev.stop();
  await rm(dir, { recursive: true, force: true });
});

const call = (name: string, args: object) =>
  dev.hub.registries.ops.dispatch({ realm: "user", id: dev.userId }, name, args, crypto.randomUUID());

const run = async (name: string, args: object): Promise<unknown> => {
  const answer = await call(name, args);
  if (!answer.ok) {
    throw new Error(`${name}: ${JSON.stringify(answer.err)}`);
  }
  return answer.data;
};

const ask = async <T>(schema: { parse(value: unknown): T }, name: string, args: object): Promise<T> =>
  schema.parse(await run(name, args));

const refused = async (name: string, args: object): Promise<ErrorDetail | undefined> => {
  const answer = await call(name, args);
  if (answer.ok) {
    throw new Error(`${name} was not refused`);
  }
  return WireErrorSchema.parse(answer.err).detail;
};

let count = 0;
const add = (hostName: string, proxyJump?: string): Promise<SpaceMachine> => {
  count += 1;
  return ask(SpaceMachineSchema, "spaces.addMachine", {
    spaceId,
    name: `box ${count}`,
    hostName,
    ...(proxyJump === undefined ? {} : { proxyJump: [proxyJump] }),
  });
};

const whyOf = (found: ProbeResult): ErrorDetail | undefined => ("reason" in found ? found.reason : undefined);
const printOf = (found: ProbeResult): string => ("presented" in found ? found.presented.fingerprint : "");

const probe = (machine: SpaceMachine): Promise<ProbeResult> =>
  ask(ProbeResultSchema, "spaces.checkMachine", { machineId: machine.id, user: "dev" });

const access = async (machine: SpaceMachine): Promise<SpaceGrant> =>
  (
    await ask(GrantAddedSchema, "spaces.addGrant", {
      machineId: machine.id,
      userId: dev.userId,
      osUser: "dev",
    })
  ).grant;

const session = async (grantId: string, cwd = "~"): Promise<string> =>
  (await ask(SessionSummarySchema, "sessions.create", { grantId, cwd })).id;

const items = async (sessionId: string): Promise<readonly SessionItem[]> =>
  (await ask(SessionWindowSchema, "sessions.window", { sessionId, limit: 200 })).items;

const notice = async (sessionId: string, subtype: string): Promise<ProblemNotice> => {
  for (let round = 0; round < 400; round++) {
    const found = (await items(sessionId)).find((item) => item.subtype === subtype);
    if (found !== undefined) {
      return ProblemNoticeSchema.parse(JSON.parse(found.payload));
    }
    await Bun.sleep(25);
  }
  throw new Error(`no ${subtype}: ${(await items(sessionId)).map((item) => item.subtype ?? item.kind)}`);
};

const stateOf = async (sessionId: string): Promise<SessionStateWire> => {
  const list = await ask(SessionListSchema, "sessions.list", {});
  const found = list.find((entry) => entry.id === sessionId);
  if (found === undefined || found.state === null) {
    throw new Error("no such session");
  }
  return found.state;
};

describe("machines that fail on purpose", () => {
  test("every connection failure has its own reason", async () => {
    const cases = [
      ["nohost.fail", undefined, "probe_no_host"],
      ["refused.fail", undefined, "probe_refused"],
      ["noway.fail", undefined, "probe_no_way"],
      ["closed.fail", undefined, "probe_closed"],
      ["oldssh.fail", undefined, "probe_handshake"],
      ["nokey.fail", undefined, "probe_key_refused"],
      ["box.test", "me@nohost.fail", "probe_jump_no_host"],
      ["box.test", "me@refused.fail", "probe_jump_refused"],
      ["box.test", "me@nokey.fail", "probe_jump_key_refused"],
      ["box.test", "me@blocked.fail", "probe_jump_blocked"],
      ["box.test", "me@blind.fail", "probe_behind_jump_no_host"],
      ["box.test", "me@narrow.fail", "probe_behind_jump_refused"],
      ["nokey.fail", "me@door.test", "probe_behind_jump_key_refused"],
    ] as const;
    for (const [host, jump, problem] of cases) {
      const found = await probe(await add(host, jump));
      expect({ host, jump, problem: whyOf(found)?.problem }).toEqual({ host, jump, problem });
    }
    expect(whyOf(await probe(await add("silent.fail")))).toEqual({
      problem: "probe_timeout",
      params: { host: "silent.fail", port: 22 },
    });
    expect(whyOf(await probe(await add("nokey.fail", "me@door.test")))?.params).toEqual({
      host: "nokey.fail",
      user: "dev",
      jump: "door.test",
    });
  }, 20_000);

  test("a machine moves only to an address that answers", async () => {
    const machine = await add("box.test");
    const move = (hostName: string, trusted: readonly string[] = []) =>
      ask(MachineEditedSchema, "spaces.editMachine", {
        machineId: machine.id,
        address: { user: "dev", hostName },
        trusted,
      });
    const lost = await move("refused.fail");
    expect(lost).toMatchObject({ machine: { hostName: "box.test" }, unreached: { state: "unreachable" } });
    const asked = await move("newkey.fail");
    expect(asked.unreached?.state).toBe("host_key");
    const moved = await move("newkey.fail", asked.unreached === null ? [] : [printOf(asked.unreached)]);
    expect(moved).toMatchObject({ machine: { hostName: "newkey.fail" }, unreached: null });
    expect((await probe(machine)).state).toBe("ok");
  });

  test("a changed host key can be trusted again", async () => {
    const machine = await add("changed.fail");
    const first = await probe(machine);
    expect(first).toMatchObject({ state: "host_key", jump: false });
    const pin = (fingerprint: string) =>
      ask(ProbeResultSchema, "spaces.pinHostKey", { machineId: machine.id, user: "dev", fingerprint });
    const second = await pin(printOf(first));
    expect(second.state).toBe("host_key_changed");
    expect(
      await refused("spaces.pinHostKey", { machineId: machine.id, user: "dev", fingerprint: "SHA256:other" }),
    ).toEqual({ problem: "key_changed_again" });
    expect((await pin(printOf(second))).state).toBe("ok");
    expect((await probe(machine)).state).toBe("ok");
  });

  test("a wrong machine is refused with its reason, a Turkish name is taken", async () => {
    const base = { spaceId, hostName: "box.test" };
    expect((await ask(SpaceMachineSchema, "spaces.addMachine", { ...base, name: "Atölye" })).name).toBe(
      "Atölye",
    );
    expect(await refused("spaces.addMachine", { ...base, name: "atölye" })).toEqual({
      problem: "machine_name_taken",
      params: { name: "atölye" },
    });
    expect((await refused("spaces.addMachine", { ...base, name: "a/b" }))?.problem).toBe("bad_machine_name");
    expect((await refused("spaces.addMachine", { ...base, name: "x", hostName: "a b" }))?.problem).toBe(
      "bad_host",
    );
    expect(
      (await refused("spaces.addMachine", { ...base, name: "x", proxyJump: ["me@door dev"] }))?.problem,
    ).toBe("bad_jump");
    expect(
      (await refused("spaces.addGrant", { machineId: "m_x", userId: dev.userId, osUser: "dev" }))?.problem,
    ).toBe("machine_gone");
  });

  test("the card says whether Claude is missing, too old or out of reach", async () => {
    expect((await access(await add("noclaude.fail"))).problem?.problem).toBe("claude_missing");
    expect((await access(await add("oldclaude.fail"))).problem).toMatchObject({
      problem: "claude_too_old",
      params: { version: "1.0.30", user: "dev" },
    });
    const off = await access(await add("refused.fail"));
    expect([off.claudeVersion, off.problem?.problem]).toEqual([null, "probe_refused"]);
    expect((await access(await add("fine.test"))).problem).toBeUndefined();
    expect((await refused("spaces.keys", { grantId: off.id }))?.problem).toBe("machine_away");
  });
});

describe("a first message that cannot reach Claude", () => {
  const first = async (hostName: string, cwd?: string): Promise<string> => {
    const id = await session((await access(await add(hostName))).id, cwd);
    await run("sessions.send", { sessionId: id, text: "hello" });
    return id;
  };

  test("waits for a Claude that is missing, and says so once", async () => {
    const id = await first("noclaude.fail");
    expect((await notice(id, "delivery_retry")).detail?.problem).toBe("claude_missing");
    await Bun.sleep(2500);
    expect((await items(id)).filter((item) => item.kind === "notice")).toHaveLength(1);
    expect(await stateOf(id)).toMatchObject({
      status: "message_waiting",
      problem: { problem: "claude_missing" },
    });
    expect(await ask(TakenBackSchema, "sessions.takeBack", { sessionId: id })).toEqual({
      opIds: [expect.any(String)],
      text: "hello",
    });
    expect((await stateOf(id)).status).toBe("stopped");
  });

  test("the other account goes on when Claude refuses the first one", async () => {
    const grant = await access(await add("fine.test"));
    for (const [label, mark] of [
      ["Old", DEAD_TOKEN],
      ["New", "GOOD"],
    ] as const) {
      const token = `sk-ant-oat01-${mark}${label.repeat(16)}`;
      await run("accounts.addToken", { token, label, grantIds: [grant.id] });
    }
    const id = await session(grant.id);
    await run("sessions.send", { sessionId: id, text: "hello" });
    for (let round = 0; !JSON.stringify(await items(id)).includes("echo: A turn was cut off"); round++) {
      if (round > 200) {
        throw new Error("the second account did not answer");
      }
      await Bun.sleep(20);
    }
    const seen = (await items(id)).filter((item) => item.kind === "notice" && item.visible);
    expect(seen.map((item) => item.subtype)).toEqual(["account_switch"]);
  });

  test("a choice made while the machine is away is kept and says so; Stop there gives the message back", async () => {
    const id = await session((await access(await add("fine.test"))).id);
    await run("sessions.send", { sessionId: id, text: "unplug 3" });
    for (let round = 0; (await stateOf(id)).status !== "offline"; round++) {
      if (round > 200) {
        throw new Error("the link was not lost");
      }
      await Bun.sleep(20);
    }
    const chosen = await ask(OptionsResultSchema, "sessions.setOptions", {
      sessionId: id,
      permissionMode: "acceptEdits",
    });
    expect([chosen.state?.permissionMode, chosen.later?.problem]).toEqual(["acceptEdits", "machine_lost"]);
    await run("sessions.send", { sessionId: id, text: "say late" });
    await notice(id, "delivery_retry");
    expect((await stateOf(id)).status).toBe("message_waiting");
    const stopped = await ask(StopResultSchema, "sessions.stop", { sessionId: id });
    expect([stopped.opIds.length, stopped.unreached?.problem]).toEqual([1, "machine_lost"]);
  }, 20_000);

  test("a Claude that does not end when it is stopped is told as such", async () => {
    const id = await session((await access(await add("stuck.fail"))).id);
    await run("sessions.send", { sessionId: id, text: "say here" });
    for (let round = 0; (await stateOf(id)).status !== "ready"; round++) {
      if (round > 200) {
        throw new Error("no answer");
      }
      await Bun.sleep(20);
    }
    expect((await refused("sessions.stop", { sessionId: id }))?.problem).toBe("claude_still_running");
  });

  test("ends for an old Claude and for a folder that is gone", async () => {
    expect((await notice(await first("oldclaude.fail"), "delivery_failed")).detail?.problem).toBe(
      "claude_too_old",
    );
    const id = await first("fine.test", "/home/dev/notes/gone-fail");
    expect((await notice(id, "delivery_failed")).detail).toMatchObject({
      problem: "folder_gone",
      params: { folder: "/home/dev/notes/gone-fail", user: "dev" },
    });
  });

  test("tells a refused key from a machine that is off", async () => {
    expect((await notice(await first("nokey.fail"), "delivery_retry")).detail?.problem).toBe(
      "machine_refused_key",
    );
    expect((await notice(await first("refused.fail"), "delivery_retry")).detail?.problem).toBe(
      "machine_away",
    );
  });

  test("names the account that Claude refuses, or the machine that is not signed in", async () => {
    const grant = await access(await add("fine.test"));
    const id = await session(grant.id);
    await run("sessions.send", { sessionId: id, text: "logout" });
    expect((await notice(id, "sign_in_needed")).detail).toMatchObject({
      problem: "claude_signed_out",
      params: { user: "dev" },
    });
    await run("accounts.addToken", {
      token: `sk-ant-oat01-${DEAD_TOKEN}${"x".repeat(40)}`,
      label: "Old",
      grantIds: [grant.id],
    });
    const next = await session(grant.id);
    await run("sessions.send", { sessionId: next, text: "hello" });
    expect((await notice(next, "sign_in_needed")).detail).toMatchObject({
      problem: "account_refused",
      params: { account: "Old" },
    });
    const listed = await ask(AccountListSchema, "accounts.list", {});
    expect(listed.accounts[0]?.measureError?.reason?.problem).toBe("measure_token_refused");
    await run("accounts.remove", { accountId: listed.accounts[0]?.id });
    await run("accounts.addToken", {
      token: `sk-ant-oat01-${LOST_TOKEN}${"x".repeat(40)}`,
      label: "Lost",
      grantIds: [grant.id],
    });
    const last = await session(grant.id);
    await run("sessions.send", { sessionId: last, text: "hello" });
    expect((await notice(last, "delivery_failed")).detail).toMatchObject({
      problem: "token_missing",
      params: { account: "Lost" },
    });
  });

  test("a new session on a machine that is off says so until the machine is back", async () => {
    const machine = await add("changed.fail");
    const pin = (fingerprint: string) =>
      ask(ProbeResultSchema, "spaces.pinHostKey", { machineId: machine.id, user: "dev", fingerprint });
    const next = await pin(printOf(await probe(machine)));
    const grant = await access(machine);
    expect(grant.problem?.problem).toBe("machine_key_changed");
    const id = await session(grant.id);
    expect(await stateOf(id)).toMatchObject({ status: "ready", problem: { problem: "machine_key_changed" } });
    await pin(printOf(next));
    expect((await stateOf(id)).problem).toBeUndefined();
  });

  test("says that the machine is gone while Claude works, and that a restart cut the work off", async () => {
    const id = await session((await access(await add("fine.test"))).id);
    await run("sessions.send", { sessionId: id, text: "reboot" });
    for (let round = 0; (await stateOf(id)).status !== "offline"; round++) {
      if (round > 200) {
        throw new Error(
          `the link was not lost: ${JSON.stringify([await stateOf(id), (await items(id)).map((item) => item.payload)]).slice(0, 1500)}`,
        );
      }
      await Bun.sleep(20);
    }
    expect((await stateOf(id)).problem?.problem).toBe("machine_lost");
    await run("sessions.send", { sessionId: id, text: "say back" });
    expect((await stateOf(id)).status).toMatch(/^(offline|message_waiting)$/);
    expect((await notice(id, "work_cut")).detail?.problem).toBe("machine_restarted");
    for (let round = 0; (await stateOf(id)).status !== "ready"; round++) {
      if (round > 400) {
        throw new Error(`not ready: ${JSON.stringify(await stateOf(id))}`);
      }
      await Bun.sleep(25);
    }
    expect((await stateOf(id)).problem).toBeUndefined();
    expect(JSON.stringify(await items(id))).toContain("back");
  }, 30_000);
});

describe("containers on the dev hub", () => {
  test("can be made: the fake disk leaves the container scripts alone", async () => {
    const box = await add("box.test");
    const fleet = dev.hub.service(FLEET);
    const grant = fleet.addGrant({ userId: dev.userId, machineId: box.id, osUser: "apex-incus" });
    await fleet.inspect(grant.id);
    await run("spaces.setPool", {
      machineId: box.id,
      openTo: "everyone",
      teamIds: [],
      perPerson: 2,
      maxDiskGb: 40,
    });
    const made = await ask(SpaceMachineSchema, "spaces.createContainer", {
      poolId: box.id,
      name: "small box",
      target: { userId: dev.userId },
      diskGb: 10,
    });
    const now = async (): Promise<SpaceMachine | undefined> =>
      (await ask(SpaceDetailSchema, "spaces.detail", { spaceId })).machines.find(
        (machine) => machine.id === made.id,
      );
    for (let round = 0; (await now())?.state === "creating" && round < 400; round++) {
      await Bun.sleep(25);
    }
    expect(await now()).toMatchObject({ state: "ready", stateNote: null });
    const entered = (): boolean =>
      fleet
        .grantsOf(dev.userId)
        .some(({ machineId, checkedAt }) => machineId === made.id && checkedAt !== null);
    for (let round = 0; !entered() && round < 400; round++) {
      await Bun.sleep(25);
    }
    await Bun.sleep(500);
  }, 20_000);

  test("an account on a machine without internet says so soon", async () => {
    const grant = await access(await add("noweb.fail"));
    await run("accounts.addToken", {
      token: `sk-ant-oat01-${"z".repeat(40)}`,
      label: "Far",
      grantIds: [grant.id],
    });
    dev.hub.service(ACCOUNTS).focus(dev.userId, true);
    await dev.hub.service(ACCOUNTS).measureDue();
    const { accounts } = await ask(AccountListSchema, "accounts.list", {});
    dev.hub.service(ACCOUNTS).focus(dev.userId, false);
    expect(accounts[0]?.measureError?.reason?.problem).toBe("measure_no_internet");
  });
});

describe("a sign-in that fails", () => {
  const settled = async (loginId: string, wanted: string): Promise<AccountLogin> => {
    for (let round = 0; round < 200; round++) {
      const login = await ask(AccountLoginSchema, "accounts.loginState", { loginId });
      if (login.state === wanted && (wanted !== "waiting_code" || login.reason !== undefined)) {
        return login;
      }
      await Bun.sleep(20);
    }
    throw new Error("the sign-in did not settle");
  };

  const start = async (hostName: string): Promise<AccountLogin> =>
    ask(AccountLoginSchema, "accounts.loginStart", { grantId: (await access(await add(hostName))).id });

  const withCode = async (code: string): Promise<string> => {
    const { id } = await start("fine.test");
    await Bun.sleep(150);
    await run("accounts.loginCode", { loginId: id, code });
    return id;
  };

  test("keeps waiting after half a code and tells the other endings apart", async () => {
    const half = await withCode("half-code");
    expect((await settled(half, "waiting_code")).reason?.problem).toBe("login_half_code");
    await run("accounts.loginCode", { loginId: half, code: "wrong" });
    expect((await settled(half, "failed")).reason?.problem).toBe("login_code_refused");
    expect((await settled(await withCode("offline"), "failed")).reason?.problem).toBe("login_no_internet");
    expect((await settled(await withCode("drop"), "failed")).reason?.problem).toBe("login_connection_lost");
    expect((await settled((await start("noclaude.fail")).id, "failed")).reason?.problem).toBe(
      "login_no_claude",
    );
    expect((await start("refused.fail")).reason?.problem).toBe("login_machine_away");
    expect((await start("nokey.fail")).reason?.problem).toBe("login_refused_key");
    expect((await start("oldclaude.fail")).reason?.problem).toBe("login_old_claude");
  }, 20_000);

  test("a token cannot be kept on a machine that is off", async () => {
    const grant = await access(await add("refused.fail"));
    const token = `sk-ant-oat01-${"y".repeat(40)}`;
    expect((await refused("accounts.addToken", { token, grantIds: [grant.id] }))?.problem).toBe(
      "token_not_stored",
    );
    expect(await refused("accounts.addToken", { token: "sk-ant-api03-x", grantIds: [grant.id] })).toEqual({
      problem: "not_a_token",
    });
  });
});
