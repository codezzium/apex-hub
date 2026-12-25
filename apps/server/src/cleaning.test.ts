import { afterEach, describe, expect, test } from "bun:test";
import { RunHost } from "@apex-hub/machine-runs";
import {
  CLEAR_SCRIPT,
  NAMES_SCRIPT,
  remoteCommand,
  SLOT_READ_SCRIPT,
  SLOT_REMOVE_SCRIPT,
  SLOT_WRITE_SCRIPT,
} from "@apex-hub/machine-scripts";
import { type ConnectionState, SshError } from "@apex-hub/machine-ssh";
import { stubTransport } from "@apex-hub/machine-ssh/testing";
import type { Account, AccountRemoval } from "@apex-hub/protocol";
import { ACCOUNTS } from "@apex-hub/server-accounts";
import { FLEET } from "@apex-hub/server-fleet";
import { USERS } from "@apex-hub/server-identity";
import { RUNS } from "@apex-hub/server-runs";
import { MemoryHost } from "@apex-hub/server-runs/testing";
import type { Hub } from "./compose";
import { boot, cleanup, data, newToken, op, people, until, uuid, world } from "./test-support";

afterEach(cleanup);

const SCRIPTS = {
  read: remoteCommand(SLOT_READ_SCRIPT),
  write: remoteCommand(SLOT_WRITE_SCRIPT),
  remove: remoteCommand(SLOT_REMOVE_SCRIPT),
  names: remoteCommand(NAMES_SCRIPT),
  clear: remoteCommand(CLEAR_SCRIPT),
} as const;
type Call = keyof typeof SCRIPTS;
const CALLS: readonly Call[] = ["read", "write", "remove", "names", "clear"];

const gate = () => {
  let pass: () => void = () => undefined;
  const open = new Promise<void>((resolve) => {
    pass = resolve;
  });
  return { open, pass: () => pass() };
};

class Lines {
  readonly files = new Map<string, Map<string, string>>();
  readonly open = new Map<string, number>();
  readonly calls: string[] = [];
  readonly runs = new Map<string, string[]>();
  readonly away = new Set<string>();
  readonly refuses = new Set<string>();
  callMs = 2;
  connectMs = 1;
  before: (call: Call, place: string, id: string) => Promise<void> = async () => undefined;

  at(place: string): Map<string, string> {
    const files = this.files.get(place) ?? new Map<string, string>();
    this.files.set(place, files);
    return files;
  }

  serve(hub: Hub): void {
    hub.service(FLEET).setConnector(({ machineId, user }) => {
      const place = `${machineId}:${user}`;
      let state: ConnectionState = "idle";
      const connect = async (): Promise<void> => {
        if (state === "closed") {
          throw new SshError("closed", "the connection was closed");
        }
        if (state === "failed" || (state === "idle" && this.refuses.has(place))) {
          if (state === "idle") {
            this.calls.push(`refused ${place}`);
          }
          state = "failed";
          throw new SshError("auth_failed", "the machine refused the key");
        }
        await Bun.sleep(this.connectMs);
        if (this.away.has(place)) {
          throw new SshError("unreachable", "no route to the machine");
        }
        if (state === "idle") {
          state = "ready";
          this.open.set(place, (this.open.get(place) ?? 0) + 1);
          this.calls.push(`open ${place}`);
        }
      };
      const line = stubTransport({
        connect,
        exec: async (command, options) => {
          await connect();
          const call = CALLS.find((name) => command.startsWith(SCRIPTS[name]));
          const [, id = ""] = [
            ...command.slice(call === undefined ? 0 : SCRIPTS[call].length).matchAll(/'([^']*)'/g),
          ].map((match) => match[1]);
          await Bun.sleep(this.callMs);
          if (call !== undefined) {
            this.calls.push(`${call} ${place}`);
            await this.before(call, place, id);
          }
          if (state === "closed") {
            throw new SshError("closed", "the connection was closed");
          }
          const answer = (stdout: string, code = 0) => ({
            code,
            signal: null,
            lost: false,
            stdout,
            stderr: "",
          });
          switch (call) {
            case "read": {
              const token = this.at(place).get(id);
              return token === undefined ? answer("", 67) : answer(token);
            }
            case "write":
              this.at(place).set(id, String(options?.stdin ?? ""));
              return answer("stored");
            case "remove":
              this.at(place).delete(id);
              return answer("removed");
            case "names":
              return answer((this.runs.get(place) ?? []).join("\n"));
            case "clear":
              this.runs.delete(place);
              return answer("");
            default:
              return answer("{}");
          }
        },
        close: async () => {
          if (state === "ready") {
            this.open.set(place, (this.open.get(place) ?? 1) - 1);
          }
          state = "closed";
        },
      });
      return Object.defineProperty(line, "state", { get: () => state });
    });
  }
}

async function setup() {
  const lines = new Lines();
  const hub = await boot(await world(), {}, undefined, (started) => lines.serve(started));
  const { ayse, mert, ayseGrant, space } = await people(hub);
  const fleet = hub.service(FLEET);
  const build = await fleet.addMachine({ spaceId: space.id, name: "build box", hostName: "10.0.0.6" });
  const grant = fleet.addGrant({ userId: ayse.id, machineId: build.id, osUser: "ayse" });
  const place = `${build.id}:ayse`;
  const add = (label: string, grantIds: readonly string[] = [ayseGrant.id, grant.id]) =>
    data<Account>(hub, ayse.id, "accounts.addToken", { token: newToken(), label, grantIds }, uuid());
  return {
    hub,
    lines,
    fleet,
    grant,
    place,
    add,
    ayse,
    mert,
    home: ayseGrant.id,
    ask: (name: string, args: object) => op(hub, ayse.id, name, args, uuid()),
    removeAccess: () => op(hub, ayse.id, "spaces.removeGrant", { grantId: grant.id }, uuid()),
    removeAccount: (accountId: string) =>
      data<AccountRemoval>(hub, ayse.id, "accounts.remove", { accountId }, uuid()),
    rows: () => hub.db.query("SELECT account_id FROM account_leftovers").all().length,
    openLines: () => lines.open.get(place) ?? 0,
  };
}

describe("cleaning up on access that was removed", () => {
  test("old runs and token copies share one connection, and it ends with the last of them", async () => {
    const { hub, lines, grant, place, add, removeAccess, rows, openLines } = await setup();
    for (const label of ["A", "B", "C"]) {
      await add(label);
    }
    lines.away.add(place);
    lines.runs.set(place, ["r_old"]);
    hub.db.run("INSERT INTO run_leftovers (grant_id, wanted_at) VALUES (?, ?)", [grant.id, Date.now()]);
    await removeAccess();
    expect([rows(), openLines()]).toEqual([3, 0]);
    lines.away.clear();
    const runs = hub.service(RUNS);
    const fleet = hub.service(FLEET);
    runs.setHostFactory((grantId, purpose) => new RunHost(fleet.transportFor(grantId, purpose), fleet.hubId));
    for (const callMs of [2, 12]) {
      lines.callMs = callMs;
      await Promise.all([runs.clearLeftovers(), hub.service(ACCOUNTS).clearLeftovers()]);
      expect([rows(), lines.at(place).size, lines.runs.get(place), openLines()]).toEqual([
        0,
        0,
        undefined,
        0,
      ]);
    }
  });

  test("old runs that are being cleared when the access goes are cleared to the end", async () => {
    const { hub, lines, fleet, grant, place, removeAccess, openLines } = await setup();
    lines.runs.set(place, ["r_old"]);
    hub.db.run("INSERT INTO run_leftovers (grant_id, wanted_at) VALUES (?, ?)", [grant.id, Date.now()]);
    const runs = hub.service(RUNS);
    runs.setHostFactory((grantId, purpose) => new RunHost(fleet.transportFor(grantId, purpose), fleet.hubId));
    const looking = gate();
    const slow = gate();
    lines.before = async (call) => {
      if (call === "names") {
        looking.pass();
        await slow.open;
      }
    };
    const pass = runs.clearLeftovers();
    await looking.open;
    expect((await removeAccess()).body.ok).toBe(true);
    slow.pass();
    await pass;
    expect([lines.runs.get(place), openLines()]).toEqual([undefined, 0]);
  });

  test("two accounts removed at the same time do not cut each other off", async () => {
    const { lines, place, add, removeAccess, removeAccount, openLines } = await setup();
    const first = await add("A");
    const second = await add("B");
    lines.away.add(place);
    await removeAccess();
    lines.away.clear();
    lines.before = async (call, at, id) => {
      if (call === "remove" && at === place && id === second.id) {
        await Bun.sleep(40);
      }
    };
    const removed = await Promise.all([removeAccount(first.id), removeAccount(second.id)]);
    expect(removed.map(({ leftovers }) => leftovers)).toEqual([[], []]);
    expect([lines.at(place).size, openLines()]).toEqual([0, 0]);
  });

  test("a change of the machines that was under way opens nothing any more", async () => {
    const { hub, lines, place, home, add, ask, removeAccess, openLines } = await setup();
    const account = await add("A");
    const runs = hub.service(RUNS);
    const leave = runs.leaveAccount;
    const asked = gate();
    const go = gate();
    runs.leaveAccount = async (...args) => {
      asked.pass();
      await go.open;
      return leave(...args);
    };
    const change = ask("accounts.setCopies", { accountId: account.id, grantIds: [home] });
    await asked.open;
    expect((await removeAccess()).body.ok).toBe(true);
    lines.calls.length = 0;
    go.pass();
    expect((await change).body.ok).toBe(true);
    expect([lines.at(place).size, openLines()]).toEqual([0, 0]);
    expect(lines.calls.filter((call) => call.endsWith(place))).toEqual([]);
  });

  test("a pass that began before the access was removed leaves no connection behind", async () => {
    const { hub, lines, fleet, grant, place, add, removeAccess, removeAccount, rows, openLines } =
      await setup();
    const accounts = [await add("A"), await add("B"), await add("C")];
    lines.away.add(place);
    for (const { id } of accounts) {
      await removeAccount(id);
    }
    lines.away.clear();
    await fleet.closeGrant(grant.id);
    lines.calls.length = 0;
    const first = gate();
    const slow = gate();
    lines.before = async (call, at) => {
      if (call === "remove" && at === place) {
        first.pass();
        await slow.open;
      }
    };
    const pass = hub.service(ACCOUNTS).clearLeftovers();
    await first.open;
    const removal = removeAccess();
    await Bun.sleep(20);
    slow.pass();
    await Promise.all([pass, removal]);
    expect([rows(), lines.at(place).size, openLines()]).toEqual([0, 0, 0]);
    expect(lines.calls.filter((call) => call === `remove ${place}`).length).toBe(3);
  });
});

describe("a removal that ends several accesses", () => {
  const removal = async (how: "a member leaves" | "the person is deleted") => {
    const world = await setup();
    const { hub, lines, fleet, ayse, mert, home, add } = world;
    const team = await data<{ id: string }>(hub, mert.id, "spaces.createTeam", { name: "shop" }, uuid());
    await data(hub, mert.id, "spaces.invite", { spaceId: team.id, username: "ayse" }, uuid());
    await data(hub, ayse.id, "spaces.respond", { spaceId: team.id, accept: true }, uuid());
    const box = async (name: string, hostName: string) => {
      const machine = await fleet.addMachine({ spaceId: team.id, name, hostName });
      const grant = fleet.addGrant({ userId: ayse.id, machineId: machine.id, osUser: "ayse" });
      return { place: `${machine.id}:ayse`, id: grant.id };
    };
    const first = await box("a box", "10.0.1.1");
    const later = await box("b box", "10.0.1.2");
    const claudes = new MemoryHost();
    claudes.secrets = () => "token";
    const runs = hub.service(RUNS);
    runs.setHostFactory((grantId, purpose) => {
      const line = fleet.transportFor(grantId, purpose);
      const stop = async (runId: string, reason: "stopped" | "idle") => {
        await line.exec("stop");
        return claudes.stop(runId, reason);
      };
      return new Proxy(claudes, {
        get(target, key) {
          const value: unknown = key === "stop" ? stop : Reflect.get(target, key);
          return typeof value === "function" && key !== "stop" ? value.bind(target) : value;
        },
      });
    });
    await add("A", [home, first.id, later.id]);
    const second = await add("B", [home, later.id]);
    const { id } = await data<{ id: string }>(
      hub,
      ayse.id,
      "sessions.create",
      { grantId: later.id, cwd: "/srv" },
      uuid(),
    );
    await data(hub, ayse.id, "sessions.send", { sessionId: id, text: "slow 60000" }, uuid());
    const works = (): boolean =>
      [...claudes.runs].some(([runId, run]) => runId.startsWith("r_") && run.exitCode === null);
    await until(async () => works() && runs.isLive(id), "a working Claude");
    const remove = () =>
      how === "a member leaves"
        ? data<{ leftovers: string[] }>(
            hub,
            ayse.id,
            "spaces.leave",
            { spaceId: team.id, confirm: "shop" },
            uuid(),
          )
        : data<{ leftovers: string[] }>(
            hub,
            mert.id,
            "admin.people.delete",
            { userId: ayse.id, confirm: "ayse" },
            uuid(),
          );
    return { ...world, first, later, second, works, remove, lines };
  };

  for (const meanwhile of ["another account is removed", "the regular pass runs"] as const) {
    test(`keeps the line to a later machine while ${meanwhile}`, async () => {
      const { hub, lines, first, later, second, works, remove, removeAccount } =
        await removal("a member leaves");
      const asked = gate();
      const go = gate();
      lines.before = async (call, at) => {
        if (call === "remove" && at === first.place) {
          asked.pass();
          await go.open;
        }
      };
      const leaving = remove();
      await asked.open;
      expect([works(), lines.open.get(later.place)]).toEqual([true, 1]);
      const other =
        meanwhile === "another account is removed"
          ? removeAccount(second.id)
          : hub.service(ACCOUNTS).clearLeftovers();
      await Bun.sleep(40);
      expect(lines.open.get(later.place)).toBe(1);
      go.pass();
      expect((await leaving).leftovers).toEqual([]);
      await other;
      expect([works(), lines.open.get(first.place), lines.open.get(later.place)]).toEqual([false, 0, 0]);
    });
  }

  for (const how of ["a member leaves", "the person is deleted"] as const) {
    test(`names the machine whose Claude would not end when ${how}`, async () => {
      const { hub, lines, mert, later, remove } = await removal(how);
      if (how === "the person is deleted") {
        hub.service(USERS).setAdmin(mert.id, true);
      }
      const runs = hub.service(RUNS);
      const retire = runs.retire;
      runs.retire = async (sessionId) => {
        await retire(sessionId, 0);
        return "abandoned";
      };
      expect((await remove()).leftovers).toEqual(["b box"]);
      await until(async () => lines.open.get(later.place) === 0, "a closed line");
    });
  }
});

describe("a machine that refused the hub's key some time ago", () => {
  for (const what of ["the account", "the access"] as const) {
    test(`is tried once more when ${what} is removed`, async () => {
      const { lines, fleet, grant, place, add, ask, removeAccess, rows } = await setup();
      const account = await add("A", [grant.id]);
      await fleet.closeGrant(grant.id);
      lines.refuses.add(place);
      await expect(fleet.transportFor(grant.id).exec("true")).rejects.toThrow("refused the key");
      lines.refuses.clear();
      const answer =
        what === "the account"
          ? await ask("accounts.remove", { accountId: account.id })
          : await removeAccess();
      expect(answer.body.data).toMatchObject({ leftovers: [] });
      expect([rows(), lines.at(place).size]).toEqual([0, 0]);
    });
  }
});

describe("a machine that refuses the hub's key", () => {
  test("is not asked twice because a look at its models failed", async () => {
    const { hub, lines, fleet, grant, place } = await setup();
    const runs = hub.service(RUNS);
    runs.setHostFactory((grantId, purpose) => {
      const link = () => fleet.transportFor(grantId, purpose);
      return Object.assign(new RunHost(link, fleet.hubId), { reach: async () => link().connect() });
    });
    lines.refuses.add(place);
    const { id } = await data<{ id: string }>(
      hub,
      grant.userId,
      "sessions.create",
      { grantId: grant.id, cwd: "/srv" },
      uuid(),
    );
    await runs.probe(id);
    expect(lines.calls.filter((call) => call === `refused ${place}`)).toHaveLength(1);
  });
});

describe("a session on access that was removed", () => {
  test("is deleted without leaving a line open", async () => {
    const { hub, lines, fleet, grant, place, ask, removeAccess, openLines } = await setup();
    const runs = hub.service(RUNS);
    const { id } = await data<{ id: string }>(
      hub,
      grant.userId,
      "sessions.create",
      { grantId: grant.id, cwd: "/srv" },
      uuid(),
    );
    expect((await ask("sessions.send", { sessionId: id, text: "hi" })).body.ok).toBe(true);
    await until(async () => runs.isLive(id) && (await removeAccess()).body.ok, "a quiet Claude");
    runs.setHostFactory((grantId, purpose) => new RunHost(fleet.transportFor(grantId, purpose), fleet.hubId));
    lines.calls.length = 0;
    expect((await ask("sessions.delete", { sessionId: id })).body.ok).toBe(true);
    await until(async () => lines.calls.includes(`names ${place}`) && openLines() === 0, "a closed line");
    expect(fleet.linkState(grant.id)).toBeNull();
  });
});

describe("a token no machine takes", () => {
  test("is refused at once, without a second try to reach the machine", async () => {
    const { lines, grant, place, ask, rows } = await setup();
    lines.away.add(place);
    lines.connectMs = 300;
    const from = performance.now();
    const answer = await ask("accounts.addToken", { token: newToken(), label: "X", grantIds: [grant.id] });
    expect(answer.body.err?.detail?.problem).toBe("token_not_stored");
    expect(performance.now() - from).toBeLessThan(550);
    expect(rows()).toBe(1);
  });
});

describe("a token that is still being written", () => {
  for (const what of ["the account", "the access"] as const) {
    test(`is waited for when ${what} is removed, and named when it cannot be deleted`, async () => {
      const { hub, lines, grant, place, home, add, ask, removeAccess, removeAccount, rows } = await setup();
      const account = await add("A", [home]);
      const writing = gate();
      const answer = gate();
      lines.before = async (call, at, id) => {
        if (at !== place || call === "names" || call === "clear") {
          return;
        }
        if (call === "write") {
          lines.at(place).set(id, "a token");
          writing.pass();
          await answer.open;
        }
        throw new SshError("closed", "the line was lost");
      };
      const change = ask("accounts.setCopies", { accountId: account.id, grantIds: [home, grant.id] });
      await writing.open;
      const removal =
        what === "the account"
          ? removeAccount(account.id).then(({ leftovers }) => leftovers)
          : removeAccess().then(({ body }) => body.data);
      await Bun.sleep(20);
      answer.pass();
      expect(JSON.stringify(await removal)).toContain("build box");
      await change;
      expect([rows(), lines.at(place).size]).toEqual([1, 1]);
      lines.before = async () => undefined;
      await hub.service(ACCOUNTS).clearLeftovers();
      expect([rows(), lines.at(place).size]).toEqual([0, 0]);
    });
  }
});
