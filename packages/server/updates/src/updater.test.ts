import { describe, expect, test } from "bun:test";
import type { ExecResult, Transport } from "@apex-hub/machine-ssh";
import { stubTransport } from "@apex-hub/machine-ssh/testing";
import type { Grant, Machine } from "@apex-hub/server-fleet";
import { memoryLogger } from "@apex-hub/server-kernel";
import {
  compareVersions,
  createClaudeUpdater,
  fetchLatestClaude,
  type ReleaseFetcher,
  type UpdaterDeps,
} from "./updater";

interface Install {
  version: string | null;
  reachable: boolean;
  channelStopsAt?: string;
  updateFails?: string;
  silentAfterUpdate?: boolean;
  updated?: boolean;
  waits?: Promise<never>;
}

function machine(id: string, state: Machine["state"] = "ready"): Machine {
  return {
    id,
    spaceId: "s1",
    name: id,
    sshAlias: id,
    hostName: id,
    port: null,
    proxyJump: [],
    isHubHost: false,
    createdAt: 0,
    kind: "host",
    parentId: null,
    hostGrantId: null,
    containerName: null,
    diskGb: null,
    diskUsed: null,
    diskUsedAt: null,
    state,
    stateNote: null,
    chargedTo: null,
  };
}

function world(target: { value: string | Error }) {
  const machines: Machine[] = [];
  const grants = new Map<string, Grant & { claudeVersion: string | null }>();
  const installs = new Map<string, Install>();
  const execs: string[] = [];
  const changed: string[][] = [];
  const installOf = (grantId: string): Install => {
    const grant = grants.get(grantId);
    const install = grant === undefined ? undefined : installs.get(`${grant.machineId}/${grant.osUser}`);
    if (install === undefined) {
      throw new Error(`no install for ${grantId}`);
    }
    return install;
  };
  const result = (code: number, stdout: string, stderr = ""): ExecResult => ({
    code,
    signal: null,
    lost: false,
    stdout,
    stderr,
  });
  const transportFor = (grantId: string): Transport =>
    stubTransport({
      exec: async (command: string) => {
        const install = installOf(grantId);
        const kind = command.includes("--version") ? "version" : "update";
        execs.push(`${grantId}:${kind}`);
        await install.waits;
        if (
          !install.reachable ||
          (kind === "version" && install.updated === true && install.silentAfterUpdate)
        ) {
          throw new Error("cannot reach the machine");
        }
        if (install.version === null) {
          return result(127, "", "claude: not found");
        }
        if (kind === "version") {
          return result(0, `${install.version} (Claude Code)\n`);
        }
        if (install.updateFails !== undefined) {
          return result(1, "Current version: x\n", `\u001b[31m${install.updateFails}\u001b[0m\n`);
        }
        const wanted = target.value instanceof Error ? install.version : target.value;
        const reached =
          install.channelStopsAt !== undefined && (compareVersions(install.channelStopsAt, wanted) ?? 0) < 0
            ? install.channelStopsAt
            : wanted;
        const from = install.version;
        install.version = reached;
        install.updated = true;
        return result(
          0,
          from === reached
            ? `Claude Code is up to date (${reached})\n`
            : `Successfully updated from ${from} to version ${reached}\n`,
        );
      },
    });
  const fleet: UpdaterDeps["fleet"] = {
    machines: () => machines,
    machine: (machineId) => machines.find((entry) => entry.id === machineId) ?? null,
    grant: (grantId) => grants.get(grantId) ?? null,
    grantsOn: (machineId) => [...grants.values()].filter((grant) => grant.machineId === machineId),
    transportFor,
    recordClaude: (grantId, version) => {
      const grant = grants.get(grantId);
      if (grant !== undefined) {
        grant.claudeVersion = version;
      }
    },
  };
  let clock = 1000;
  const updater = createClaudeUpdater({
    fleet,
    command: () => ["claude"],
    latest: async () => {
      if (target.value instanceof Error) {
        throw target.value;
      }
      return target.value;
    },
    now: () => clock++,
    log: memoryLogger(),
    changed: (list) => changed.push(list.map((grant) => grant.id)),
  });
  const add = (
    machineId: string,
    osUser: string,
    grantId: string,
    install: Install,
    removed = false,
    userId = `u-${grantId}`,
  ): void => {
    if (!machines.some((entry) => entry.id === machineId)) {
      machines.push(machine(machineId));
    }
    installs.set(`${machineId}/${osUser}`, installs.get(`${machineId}/${osUser}`) ?? install);
    grants.set(grantId, {
      id: grantId,
      userId,
      machineId,
      spaceId: "s1",
      machineName: machineId,
      osUser,
      kind: "direct",
      removedAt: removed ? 1 : null,
      claudeVersion: install.version,
      checkedAt: 0,
      incus: null,
      power: null,
    });
  };
  return { updater, add, execs, changed, grants, installs, machines };
}

describe("claude updates", () => {
  test("versions compare by number, not by text", () => {
    expect(compareVersions("2.1.353", "2.1.99")).toBe(1);
    expect(compareVersions("2.1.352", "2.1.353")).toBe(-1);
    expect(compareVersions("2.1.353", "2.1.353")).toBe(0);
    expect(compareVersions("2.1.353-beta.1", "2.1.353")).toBe(0);
    expect(compareVersions("<html>", "2.1.353")).toBeNull();
  });

  test("the release check accepts only a version", async () => {
    const answer =
      (body: string, status = 200): ReleaseFetcher =>
      async () =>
        new Response(body, { status });
    expect(await fetchLatestClaude("https://x/latest", answer("2.1.353\n"))).toBe("2.1.353");
    await expect(fetchLatestClaude("https://x/latest", answer("<html>"))).rejects.toThrow("version");
    await expect(fetchLatestClaude("https://x/latest", answer("", 503))).rejects.toThrow("503");
  });

  test("a machine behind the latest version is updated once per machine user and its grants are read again", async () => {
    const target = { value: "2.1.353" };
    const w = world(target);
    w.add("m1", "dev", "g1", { version: "2.1.350", reachable: true });
    w.add("m1", "dev", "g2", { version: "2.1.350", reachable: true });
    w.add("m2", "dev", "g3", { version: "2.1.353", reachable: true });
    await w.updater.round();
    expect(w.execs).toEqual(["g1:version", "g1:update", "g1:version"]);
    expect(w.grants.get("g1")?.claudeVersion).toBe("2.1.353");
    expect(w.grants.get("g2")?.claudeVersion).toBe("2.1.353");
    const status = w.updater.status();
    expect(status.latest).toBe("2.1.353");
    expect(status.error).toBeNull();
    expect(status.targets.map((entry) => [entry.machineId, entry.state, entry.from])).toEqual([
      ["m1", "updated", "2.1.350"],
      ["m2", "current", "2.1.353"],
    ]);
    expect(w.updater.stateOf("g2")?.state).toBe("updated");
    expect(w.changed).toEqual([
      ["g1", "g2"],
      ["g1", "g2"],
    ]);
    w.execs.length = 0;
    await w.updater.round();
    expect(w.execs).toEqual([]);
  });

  test("a stored version that is out of date is read live before updating", async () => {
    const w = world({ value: "2.1.353" });
    w.add("m1", "dev", "g1", { version: "2.1.340", reachable: true });
    const install = w.installs.get("m1/dev");
    if (install !== undefined) {
      install.version = "2.1.353";
    }
    await w.updater.round();
    expect(w.execs).toEqual(["g1:version"]);
    expect(w.grants.get("g1")?.claudeVersion).toBe("2.1.353");
    expect(w.updater.stateOf("g1")?.state).toBe("current");
  });

  test("a machine whose channel stops short is not retried until a newer version appears or someone asks", async () => {
    const target = { value: "2.1.353" as string | Error };
    const w = world(target);
    w.add("m1", "dev", "g1", { version: "2.1.350", reachable: true, channelStopsAt: "2.1.352" });
    await w.updater.round();
    expect(w.updater.stateOf("g1")).toMatchObject({
      state: "behind",
      from: "2.1.352",
      message: "Successfully updated from 2.1.350 to version 2.1.352",
    });
    w.execs.length = 0;
    await w.updater.round();
    expect(w.execs).toEqual([]);
    await w.updater.round({ force: true });
    expect(w.execs).toEqual(["g1:version", "g1:update", "g1:version"]);
    w.execs.length = 0;
    target.value = "2.1.354";
    await w.updater.round();
    expect(w.execs).toEqual(["g1:version", "g1:update", "g1:version"]);
  });

  test("a failed update shows the last line claude printed and an unreachable machine is tried again next round", async () => {
    const w = world({ value: "2.1.353" });
    w.add("m1", "dev", "g1", {
      version: "2.1.350",
      reachable: true,
      updateFails: "npm error EACCES: permission denied",
    });
    w.add("m2", "dev", "g2", { version: "2.1.350", reachable: false });
    await w.updater.round();
    expect(w.updater.stateOf("g1")).toMatchObject({
      state: "failed",
      message: "npm error EACCES: permission denied",
    });
    expect(w.updater.stateOf("g2")).toMatchObject({
      state: "unreachable",
      message: "cannot reach the machine",
    });
    expect(w.grants.get("g2")?.claudeVersion).toBe("2.1.350");
    w.execs.length = 0;
    await w.updater.round();
    expect(w.execs).toEqual(["g2:version"]);
  });

  test("machines where no check found claude, removed grants and machines that are not ready are left alone", async () => {
    const w = world({ value: "2.1.353" });
    w.add("m1", "dev", "g1", { version: null, reachable: true });
    w.add("m2", "dev", "g2", { version: "2.1.300", reachable: true }, true);
    w.machines.push(machine("m3", "creating"));
    await w.updater.round();
    expect(w.execs).toEqual([]);
    expect(w.updater.status().targets).toEqual([]);
  });

  test("a failed release check is reported and touches no machine", async () => {
    const w = world({ value: new Error("offline") });
    w.add("m1", "dev", "g1", { version: "2.1.350", reachable: true });
    await w.updater.round();
    expect(w.execs).toEqual([]);
    expect(w.updater.status()).toMatchObject({ latest: null, error: "offline", running: false });
  });

  test("a machine that stops answering right after the update keeps its stored version and is read again next round", async () => {
    const w = world({ value: "2.1.353" });
    w.add("m1", "dev", "g1", { version: "2.1.350", reachable: true, silentAfterUpdate: true });
    await w.updater.round();
    expect(w.grants.get("g1")?.claudeVersion).toBe("2.1.350");
    expect(w.updater.stateOf("g1")).toMatchObject({
      state: "failed",
      message: "claude did not answer after the update",
    });
    const install = w.installs.get("m1/dev");
    if (install !== undefined) {
      install.silentAfterUpdate = false;
    }
    w.execs.length = 0;
    await w.updater.round();
    expect(w.execs).toEqual(["g1:version"]);
    expect(w.grants.get("g1")?.claudeVersion).toBe("2.1.353");
    expect(w.updater.stateOf("g1")?.state).toBe("current");
  });

  test("a check asked for during a round runs once more with force after it", async () => {
    const w = world({ value: "2.1.353" });
    w.add("m1", "dev", "g1", { version: "2.1.350", reachable: true, channelStopsAt: "2.1.352" });
    const first = w.updater.round();
    const forced = w.updater.round({ force: true });
    await Promise.all([first, forced]);
    expect(w.execs).toEqual([
      "g1:version",
      "g1:update",
      "g1:version",
      "g1:version",
      "g1:update",
      "g1:version",
    ]);
  });

  test("updating one machine on request reads Claude live even where no check found it, and says when it is missing", async () => {
    const w = world({ value: "2.1.353" });
    w.add("m1", "dev", "g1", { version: null, reachable: true });
    w.add("m2", "dev", "g2", { version: "2.1.350", reachable: true });
    w.add("m2", "ops", "g3", { version: "2.1.350", reachable: true });
    expect(await w.updater.updateGrant("g1")).toEqual({
      state: "missing",
      from: null,
      to: "2.1.353",
      message: null,
      reason: { problem: "claude_missing", params: { machine: "m1", user: "dev" } },
    });
    const install = w.installs.get("m1/dev");
    if (install !== undefined) {
      install.version = "2.1.340";
    }
    expect(await w.updater.updateGrant("g1")).toEqual({
      state: "updated",
      from: "2.1.340",
      to: "2.1.353",
      message: null,
    });
    expect(w.grants.get("g1")?.claudeVersion).toBe("2.1.353");
    w.execs.length = 0;
    expect(await w.updater.updateGrant("g1")).toMatchObject({ state: "current", from: "2.1.353" });
    expect(w.execs).toEqual(["g1:version"]);
    w.execs.length = 0;
    await w.updater.updateGrant("g2");
    expect(w.execs).toEqual(["g2:version", "g2:update", "g2:version"]);
    expect(w.grants.get("g3")?.claudeVersion).toBe("2.1.350");
    await expect(w.updater.updateGrant("nope")).rejects.toThrow("no such machine access");
  });

  test("one machine that never answers holds up no other machine, and repeated requests share one try", async () => {
    const w = world({ value: "2.1.353" });
    w.add("slow", "dev", "g1", { version: "2.1.350", reachable: true, waits: new Promise(() => undefined) });
    w.add("m2", "dev", "g2", { version: "2.1.350", reachable: true });
    w.add("m3", "dev", "g3", { version: "2.1.350", reachable: true });
    void w.updater.updateGrant("g1");
    void w.updater.updateGrant("g1");
    expect(await w.updater.updateGrant("g2")).toMatchObject({ state: "updated" });
    await w.updater.round({ force: true });
    expect(w.updater.stateOf("g3")).toMatchObject({ state: "updated" });
    expect(w.execs.filter((entry) => entry.startsWith("g1"))).toEqual(["g1:version"]);
  });

  test("one person's silent machines leave room for the machines of the others", async () => {
    const w = world({ value: "2.1.353" });
    const waits = new Promise<never>(() => undefined);
    for (let at = 0; at < 10; at++) {
      w.add(`a${at}`, "dev", `slow${at}`, { version: "2.1.350", reachable: true, waits }, false, "greedy");
    }
    for (let at = 0; at < 6; at++) {
      w.add(`b${at}`, "dev", `g${at}`, { version: "2.1.350", reachable: true });
    }
    void w.updater.round();
    await Bun.sleep(30);
    for (let at = 0; at < 6; at++) {
      expect(w.updater.stateOf(`g${at}`)).toMatchObject({ state: "updated" });
    }
    expect(w.execs.filter((entry) => entry.startsWith("slow"))).toHaveLength(2);
  });

  test("a machine that never says its version after an update is left alone after three rounds", async () => {
    const w = world({ value: "2.1.353" });
    w.add("m1", "dev", "g1", { version: "2.1.350", reachable: true, silentAfterUpdate: true });
    for (let at = 0; at < 5; at++) {
      const install = w.installs.get("m1/dev");
      if (install !== undefined) {
        Object.assign(install, { version: "2.1.350", updated: false });
      }
      await w.updater.round();
    }
    expect(w.execs.filter((entry) => entry === "g1:update")).toHaveLength(3);
  });

  test("a failed update asked for again at once is refused instead of run again", async () => {
    const w = world({ value: "2.1.353" });
    w.add("m1", "dev", "g1", { version: "2.1.350", reachable: true, updateFails: "no space left" });
    expect(await w.updater.updateGrant("g1")).toMatchObject({ state: "failed" });
    await expect(w.updater.updateGrant("g1")).rejects.toMatchObject({ code: "throttled" });
    expect(w.execs.filter((entry) => entry === "g1:update")).toHaveLength(1);
  });

  test("a request during an hourly round shares its work instead of updating the same machine twice", async () => {
    const w = world({ value: "2.1.353" });
    w.add("m1", "dev", "g1", { version: "2.1.350", reachable: true });
    const round = w.updater.round();
    const asked = w.updater.updateGrant("g1");
    await round;
    expect(await asked).toMatchObject({ state: "updated", from: "2.1.350" });
    expect(w.execs).toEqual(["g1:version", "g1:update", "g1:version"]);
  });

  test("rounds asked for while one runs share it", async () => {
    const w = world({ value: "2.1.353" });
    w.add("m1", "dev", "g1", { version: "2.1.350", reachable: true });
    const first = w.updater.round();
    const second = w.updater.round();
    expect(w.updater.status().running).toBe(true);
    await Promise.all([first, second]);
    expect(w.execs).toEqual(["g1:version", "g1:update", "g1:version"]);
  });
});
