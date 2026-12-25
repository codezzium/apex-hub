import { afterEach, describe, expect, test } from "bun:test";
import { SshError } from "@apex-hub/machine-ssh";
import { stubTransport } from "@apex-hub/machine-ssh/testing";
import {
  ACCOUNTS_TOPIC,
  type Account,
  type AccountList,
  type HubFrame,
  HubFrameSchema,
  type Principal,
} from "@apex-hub/protocol";
import { ACCOUNTS } from "@apex-hub/server-accounts";
import { MemoryVault, probeOutput, rateInfo } from "@apex-hub/server-accounts/testing";
import { FLEET } from "@apex-hub/server-fleet";
import { manualClock } from "@apex-hub/server-kernel";
import { REALTIME } from "@apex-hub/server-realtime";
import type { Hub } from "./compose";
import {
  boot,
  cleanup,
  data,
  expectNoToken,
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

const START = Date.UTC(2026, 11, 13, 12, 0, 0);
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

let nextSocket = 70_000;

function tab(hub: Hub, principal: Principal) {
  const frames: HubFrame[] = [];
  const socket = {
    data: { principal, socketId: nextSocket++ },
    send: (text: string) => {
      frames.push(HubFrameSchema.parse(JSON.parse(text)));
      return text.length;
    },
    getBufferedAmount: () => 0,
    close: () => undefined,
  };
  const realtime = hub.service(REALTIME);
  realtime.open(socket);
  const say = (frame: object) => realtime.message(socket, JSON.stringify(frame));
  return {
    frames,
    hello: () => say({ t: "hello", proto: [1, 1], build: "test", subs: [{ topic: ACCOUNTS_TOPIC }] }),
    focus: (on: boolean) => say({ t: "focus", on }),
    close: () => realtime.close(socket),
    changes: () =>
      frames.filter((frame) => frame.t === "ev" && frame.topic === ACCOUNTS_TOPIC && frame.kind === "changed")
        .length,
  };
}

const reading = (five: number, week: number, status = "allowed") =>
  probeOutput(
    rateInfo({
      five_hour: { utilization: five, resetsAt: START + 3 * HOUR, status },
      seven_day: { utilization: week, resetsAt: START + 5 * DAY },
    }),
  );

async function meterWorld(minutes = 10) {
  const clock = manualClock(START);
  const w = await world();
  w.machine.now = () => clock.now();
  const hub = await boot(w, { accounts: { settings: { usageProbeMinutes: minutes } } }, clock);
  const vault = new MemoryVault(hub.service(FLEET).hubId);
  vault.now = () => clock.now();
  const accounts = hub.service(ACCOUNTS);
  accounts.setVaultFactory((grantId) => vault.port(grantId));
  w.machine.secrets = (path) => vault.tokenAt(path);
  const found = await people(hub);
  const fleet = hub.service(FLEET);
  const build = await fleet.addMachine({ spaceId: found.space.id, name: "build box", hostName: "10.0.0.6" });
  const ayseBuild = fleet.addGrant({ userId: found.ayse.id, machineId: build.id, osUser: "ayse" });
  const add = (label: string, grantIds?: readonly string[], token = newToken()) =>
    data<Account>(
      hub,
      found.ayse.id,
      "accounts.addToken",
      { token, label, ...(grantIds === undefined ? {} : { grantIds }) },
      uuid(),
    );
  const list = () => data<AccountList>(hub, found.ayse.id, "accounts.list", {});
  const probed = () =>
    vault.calls.filter((call) => call.startsWith("usage ")).map((call) => call.split(" ").slice(1).join(" "));
  const page = async () => {
    const opened = tab(hub, { realm: "user", id: found.ayse.id });
    await opened.hello();
    return opened;
  };
  return { w, hub, clock, vault, accounts, fleet, ...found, ayseBuild, add, list, probed, page };
}

const accountOf = (call: string): string => call.split(" ")[1] ?? "";

describe("usage measurement", () => {
  test("nothing is measured without a focused tab, and a focused tab measures each account once per interval", async () => {
    const { hub, clock, vault, accounts, mert, ayseGrant, add, list, probed, page } = await meterWorld();
    const first = await add("İş", [ayseGrant.id]);
    const second = await add("Ev", [ayseGrant.id]);
    vault.readings.set(first.id, () => reading(0.31, 0.12));
    vault.readings.set(second.id, () => reading(0.77, 0.45));
    const mine = await page();
    await accounts.measureDue();
    await mine.focus(false);
    const theirs = tab(hub, { realm: "user", id: mert.id });
    await theirs.hello();
    await theirs.focus(true);
    await accounts.measureDue();
    expect(probed()).toEqual([]);

    await mine.focus(true);
    await until(async () => probed().length === 2, "the round woken by the first focus");
    await accounts.measureDue();
    expect(probed()).toEqual([`${ayseGrant.id} ${first.id}`, `${ayseGrant.id} ${second.id}`]);
    const measured = await list();
    expect(measured.probeEveryMs).toBe(10 * MINUTE);
    expect(
      measured.accounts.map((account) => [
        account.label,
        account.measuredAt,
        account.measureError,
        account.usage.map((usage) => [usage.window, usage.utilization, usage.status, usage.resetsAt]),
      ]),
    ).toEqual([
      [
        "İş",
        START,
        null,
        [
          ["five_hour", 0.31, "allowed", START + 3 * HOUR],
          ["seven_day", 0.12, "allowed", START + 5 * DAY],
        ],
      ],
      [
        "Ev",
        START,
        null,
        [
          ["five_hour", 0.77, "allowed", START + 3 * HOUR],
          ["seven_day", 0.45, "allowed", START + 5 * DAY],
        ],
      ],
    ]);
    expect(mine.changes()).toBeGreaterThanOrEqual(3);
    expect(theirs.changes()).toBe(1);

    clock.advance(9 * MINUTE);
    await accounts.measureDue();
    expect(probed()).toHaveLength(2);
    clock.advance(MINUTE);
    await accounts.measureDue();
    expect(probed()).toHaveLength(4);
  });

  test("losing focus in the middle of a round stops before the next account", async () => {
    const { vault, accounts, add, probed, page } = await meterWorld();
    const [first, second, third] = [await add("A"), await add("B"), await add("C")];
    const mine = await page();
    vault.readings.set(first?.id ?? "", async () => {
      await mine.focus(false);
      return reading(0.2, 0.1);
    });
    await mine.focus(true);
    await accounts.measureDue();
    expect(probed().map(accountOf)).toEqual([first?.id ?? ""]);
    await mine.focus(true);
    await accounts.measureDue();
    expect(probed().map(accountOf)).toEqual([first?.id, second?.id, third?.id]);
  });

  test("a fresh turn counts as a measurement and a busy account waits for its turn to end", async () => {
    const { hub, clock, accounts, ayse, ayseGrant, add, list, probed, page } = await meterWorld();
    const first = await add("H0", [ayseGrant.id]);
    const second = await add("H1", [ayseGrant.id]);
    const session = await data<SessionView>(
      hub,
      ayse.id,
      "sessions.create",
      { grantId: ayseGrant.id, cwd: "~" },
      uuid(),
    );
    const state = async () =>
      (await data<SessionView>(hub, ayse.id, "sessions.get", { sessionId: session.id })).state;
    await data(hub, ayse.id, "sessions.send", { sessionId: session.id, text: "say bir" }, uuid());
    await until(async () => textsOf((await window(hub, ayse.id, session.id)).items).includes("bir"), "bir");
    await until(async () => (await state())?.status === "ready", "ready");
    const mine = await page();
    await mine.focus(true);
    await accounts.measureDue();
    expect(probed().map(accountOf)).toEqual([second.id]);
    expect((await list()).accounts[0]?.usage.map((usage) => [usage.window, usage.utilization])).toEqual([
      ["seven_day", 0.04],
    ]);

    await data(hub, ayse.id, "sessions.send", { sessionId: session.id, text: "tool rm -rf build" }, uuid());
    await until(async () => (await state())?.status === "waiting_answer", "the question");
    clock.advance(11 * MINUTE);
    await accounts.measureDue();
    expect(probed().map(accountOf)).toEqual([second.id, second.id]);

    const requestId = (await state())?.pending[0]?.requestId ?? "";
    await data(hub, ayse.id, "sessions.answer", { sessionId: session.id, requestId, allow: true }, uuid());
    await until(async () => (await state())?.status === "ready", "the turn end");
    await accounts.measureDue();
    expect(probed()).toHaveLength(2);
    clock.advance(10 * MINUTE);
    await accounts.measureDue();
    expect(probed().map(accountOf)).toEqual([second.id, second.id, first.id, second.id]);
  });

  test("an unreachable or emptied holder hands over to the next one, and a failure shows until a newer measurement", async () => {
    const { clock, vault, accounts, fleet, ayseGrant, ayseBuild, add, list, probed, page } =
      await meterWorld();
    const account = await add("Tek");
    fleet.setConnector(() => stubTransport({}));
    fleet.transportFor(ayseGrant.id);
    vault.slots.get(ayseGrant.id)?.delete(account.id);
    const mine = await page();
    await mine.focus(true);
    await accounts.measureDue();
    expect(probed()).toEqual([`${ayseGrant.id} ${account.id}`, `${ayseBuild.id} ${account.id}`]);
    const handed = (await list()).accounts[0];
    expect(handed?.copies.map((copy) => [copy.machineName, copy.state]).sort()).toEqual([
      ["build box", "written"],
      ["dev box", "missing"],
    ]);
    expect(handed?.measuredAt).toBe(START);
    expect(handed?.measureError).toBeNull();

    clock.advance(10 * MINUTE);
    vault.offline.add(ayseBuild.id);
    await accounts.measureDue();
    expect(probed()).toHaveLength(3);
    const failed = (await list()).accounts[0];
    expect(failed?.measureError).toEqual({
      at: START + 10 * MINUTE,
      message: "machine unreachable",
      reason: { problem: "measure_failed", params: { detail: "machine unreachable" } },
    });
    expect(failed?.measuredAt).toBe(START);
    expect(failed?.usage).toHaveLength(2);

    clock.advance(10 * MINUTE);
    vault.offline.clear();
    await accounts.measureDue();
    const again = (await list()).accounts[0];
    expect(again?.measureError).toBeNull();
    expect(again?.measuredAt).toBe(START + 20 * MINUTE);
  });

  test("a machine's trouble is never told as a dead token, and only Claude's own words are", async () => {
    const { clock, vault, accounts, ayseGrant, add, list, page } = await meterWorld();
    const account = await add("Tek", [ayseGrant.id]);
    const mine = await page();
    await mine.focus(true);
    await accounts.measureDue();
    const why = async (): Promise<unknown> => {
      clock.advance(10 * MINUTE);
      await accounts.measureDue();
      return (await list()).accounts[0]?.measureError?.reason;
    };
    const hop = { alias: "m_1", name: "10.0.0.5", port: 22 };
    let failure: Error = new Error("odd");
    accounts.setVaultFactory((grantId) => ({
      ...vault.port(grantId),
      usage: () => Promise.reject(failure),
    }));
    failure = new SshError(
      "auth_failed",
      "10.0.0.5 refused the hub's key: All configured authentication methods failed",
      { hop, user: "dev" },
    );
    expect(await why()).toEqual({
      problem: "machine_refused_key",
      params: { machine: "dev box", host: "10.0.0.5", user: "dev" },
    });
    failure = new SshError("host_key_mismatch", "the host key of 10.0.0.5 changed", { hop });
    expect(await why()).toMatchObject({ problem: "machine_key_changed" });
    failure = new SshError("unreachable", "cannot reach 10.0.0.5: connect ETIMEDOUT", { hop });
    expect(await why()).toEqual({ problem: "machine_away", params: { machine: "dev box" } });

    accounts.setVaultFactory((grantId) => vault.port(grantId));
    const says = (stderr: string): void => {
      vault.readings.set(account.id, () => ({ code: 1, stdout: "", stderr }));
    };
    says("API Error: Can't reach the API server — check your internet or DNS (EAI_AGAIN)");
    expect(await why()).toEqual({ problem: "measure_no_internet", params: { machine: "dev box" } });
    says("API Error: unable to verify: certificate has expired");
    expect(await why()).toMatchObject({ problem: "measure_failed" });
    says("Failed to authenticate. API Error: 401 Invalid bearer token");
    expect(await why()).toEqual({ problem: "measure_token_refused" });
    vault.readings.set(account.id, () => reading(0.1, 0.1));
    expect(await why()).toBeUndefined();
  });

  test("a claude error is stored as the failure, and the token never reaches the database, the logs or a frame", async () => {
    const { w, hub, vault, accounts, add, list, probed, page } = await meterWorld();
    const token = newToken();
    const account = await add("Gizli", undefined, token);
    vault.readings.set(account.id, (_grantId, slotToken) => ({
      code: 1,
      stdout: `${JSON.stringify({ type: "system", subtype: "init" })}\n`,
      stderr: `request for ${slotToken} failed\nOAuth token ${slotToken} has been revoked\n`,
    }));
    const mine = await page();
    await mine.focus(true);
    await accounts.measureDue();
    expect(probed()).toHaveLength(1);
    const shown = await list();
    expect(shown.accounts[0]?.measureError).toEqual({
      at: START,
      message: "OAuth token sk-ant-… has been revoked",
      reason: { problem: "measure_token_refused" },
    });
    expect(shown.accounts[0]?.measuredAt).toBeNull();
    await expectNoToken(w, hub, token, [...mine.frames, shown]);
  });

  test("a probe that finds the limit keeps automatic sessions off the account until a later one finds the same window open", async () => {
    const { hub, clock, vault, accounts, ayse, ayseGrant, add, list, page } = await meterWorld();
    const first = await add("H0");
    const second = await add("H1");
    const spending = await add("H2");
    vault.readings.set(first.id, () => reading(1, 0.5, "rejected"));
    vault.readings.set(spending.id, () =>
      probeOutput(
        rateInfo(
          { five_hour: { utilization: 1, resetsAt: START + 3 * HOUR, status: "rejected" } },
          { isUsingOverage: true },
        ),
      ),
    );
    const mine = await page();
    await mine.focus(true);
    await accounts.measureDue();
    const limited = await list();
    expect(
      limited.accounts.map((account) => [account.label, account.limitedUntil, account.limitedWindow]),
    ).toEqual([
      ["H0", START + 3 * HOUR, "five_hour"],
      ["H1", null, null],
      ["H2", null, null],
    ]);

    const session = await data<SessionView>(
      hub,
      ayse.id,
      "sessions.create",
      { grantId: ayseGrant.id, cwd: "~" },
      uuid(),
    );
    await data(hub, ayse.id, "sessions.send", { sessionId: session.id, text: "say selam" }, uuid());
    await until(
      async () => textsOf((await window(hub, ayse.id, session.id)).items).includes("selam"),
      "selam",
    );
    const after = await data<{ state: { activeAccountId: string | null } }>(hub, ayse.id, "sessions.get", {
      sessionId: session.id,
    });
    expect(after.state.activeAccountId).toBe(second.id);
    const notices = (await window(hub, ayse.id, session.id)).items.filter(
      (item) => item.kind === "notice" && item.subtype === "account_limited",
    );
    expect(notices).toEqual([]);
    expect(accounts.nextWake()).toBeNull();

    vault.readings.set(first.id, () =>
      probeOutput(
        rateInfo({ seven_day: { utilization: 0.5, resetsAt: START + 50 * HOUR, status: "allowed" } }),
      ),
    );
    clock.advance(10 * MINUTE);
    await accounts.measureDue();
    expect((await list()).accounts[0]?.limitedUntil).toBe(START + 3 * HOUR);

    vault.readings.set(first.id, () => reading(0.2, 0.5));
    clock.advance(10 * MINUTE);
    await accounts.measureDue();
    const still = (await list()).accounts[0];
    expect(still?.usage.map((usage) => [usage.window, usage.status])).toEqual([
      ["five_hour", "allowed"],
      ["seven_day", "allowed"],
    ]);
    expect([still?.limitedUntil, still?.limitedWindow]).toEqual([null, null]);
  });

  test("an expired token is never probed", async () => {
    const { hub, accounts, add, probed, page } = await meterWorld();
    const old = await add("Eski");
    const fresh = await add("Yeni");
    hub.db.run("UPDATE accounts SET created_at = ? WHERE id = ?", [START - 365 * DAY, old.id]);
    const mine = await page();
    await mine.focus(true);
    await accounts.measureDue();
    expect(probed().map(accountOf)).toEqual([fresh.id]);
  });

  test("with measuring switched off the list says so and a focused tab probes nothing", async () => {
    const { accounts, add, list, probed, page } = await meterWorld(0);
    await add("H0");
    const mine = await page();
    await mine.focus(true);
    await accounts.measureDue();
    expect(probed()).toEqual([]);
    expect((await list()).probeEveryMs).toBeNull();
  });

  test("losing focus while the first machine fails stops before the next machine is asked", async () => {
    const { vault, accounts, add, list, probed, page } = await meterWorld();
    const account = await add("İki");
    expect(account.copies).toHaveLength(2);
    const mine = await page();
    let first = true;
    vault.readings.set(account.id, async () => {
      if (!first) {
        return reading(0.2, 0.1);
      }
      first = false;
      await mine.focus(false);
      throw new Error("machine unreachable");
    });
    await mine.focus(true);
    await until(async () => probed().length >= 1, "the first machine");
    await accounts.measureDue();
    await Bun.sleep(20);
    expect(probed()).toHaveLength(1);
    const shown = (await list()).accounts[0];
    expect([shown?.measuredAt, shown?.measureError]).toEqual([null, null]);
  });

  test("a focused tab keeps measuring every interval by itself, and stops when unfocused or when the hub stops", async () => {
    const { hub, clock, accounts, add, probed, page } = await meterWorld(1 / 60);
    await add("Sık");
    const mine = await page();
    await mine.focus(true);
    await until(async () => probed().length === 1, "the first round");
    clock.advance(1000);
    await until(async () => probed().length === 2, "the round after one interval", 4000);
    await mine.focus(false);
    clock.advance(1000);
    await Bun.sleep(1500);
    expect(probed()).toHaveLength(2);
    await mine.focus(true);
    await until(async () => probed().length === 3, "the round after focus comes back");
    await hub.close();
    clock.advance(5000);
    await Bun.sleep(1500);
    expect(probed()).toHaveLength(3);
    expect(accounts).toBeDefined();
  });

  test("a newer turn hides a failed measurement, an older one does not, and turns keep the five-hour figure a probe found", async () => {
    const { hub, clock, vault, accounts, ayse, ayseGrant, add, list, page } = await meterWorld();
    const account = await add("Tur", [ayseGrant.id]);
    vault.readings.set(account.id, () => reading(0.83, 0.41));
    const mine = await page();
    await mine.focus(true);
    await until(async () => (await list()).accounts[0]?.measuredAt === START, "the first probe");
    const windows = async () =>
      (await list()).accounts[0]?.usage.map((usage) => [usage.window, usage.utilization, usage.observedAt]);
    expect(await windows()).toEqual([
      ["five_hour", 0.83, START],
      ["seven_day", 0.41, START],
    ]);

    clock.advance(10 * MINUTE);
    vault.readings.set(account.id, () => ({ code: 1, stdout: "", stderr: "claude: network is down\n" }));
    await accounts.measureDue();
    expect((await list()).accounts[0]?.measureError).toEqual({
      at: START + 10 * MINUTE,
      message: "claude: network is down",
      reason: { problem: "measure_no_internet", params: { machine: "dev box" } },
    });

    clock.advance(MINUTE);
    const session = await data<SessionView>(
      hub,
      ayse.id,
      "sessions.create",
      { grantId: ayseGrant.id, cwd: "~" },
      uuid(),
    );
    await data(hub, ayse.id, "sessions.send", { sessionId: session.id, text: "say bir" }, uuid());
    await until(
      async () => (await list()).accounts[0]?.measuredAt === START + 11 * MINUTE,
      "the turn's figures",
    );
    const after = (await list()).accounts[0];
    expect(after?.measureError).toBeNull();
    expect(await windows()).toEqual([
      ["five_hour", 0.83, START],
      ["seven_day", 0.04, START + 11 * MINUTE],
    ]);
    expect(
      hub.db
        .query<{ failed_at: number | null }, [string]>(
          "SELECT failed_at FROM account_probes WHERE account_id = ?",
        )
        .get(account.id)?.failed_at,
    ).toBe(START + 10 * MINUTE);

    await until(async () => {
      const state = (await data<SessionView>(hub, ayse.id, "sessions.get", { sessionId: session.id })).state;
      return state?.status === "ready";
    }, "the turn end");
    clock.advance(21 * MINUTE);
    vault.readings.set(account.id, () =>
      probeOutput(rateInfo({ seven_day: { utilization: 0.5, resetsAt: START + 5 * DAY } })),
    );
    await accounts.measureDue();
    expect(await windows()).toEqual([["seven_day", 0.5, START + 32 * MINUTE]]);
  });
});
