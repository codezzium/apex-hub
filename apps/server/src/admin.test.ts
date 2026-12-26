import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { SshError, type SshErrorCode, type SshErrorDetails } from "@apex-hub/machine-ssh";
import { stubTransport } from "@apex-hub/machine-ssh/testing";
import type { AccountList, HostCheck, SpaceDetail, SpaceMachine, SpaceSummary } from "@apex-hub/protocol";
import { ACCOUNTS } from "@apex-hub/server-accounts";
import { MemoryVault } from "@apex-hub/server-accounts/testing";
import type { Overview } from "@apex-hub/server-admin";
import { FLEET } from "@apex-hub/server-fleet";
import { AUTH, SETTINGS, USERS } from "@apex-hub/server-identity";
import { RUNS } from "@apex-hub/server-runs";
import { imageNames, incusNames, SPACE_CONSOLE } from "@apex-hub/server-spaces";
import type { Hub } from "./compose";
import {
  boot,
  cleanup,
  data,
  op,
  type SessionView,
  textsOf,
  until,
  uuid,
  window,
  world,
} from "./test-support";

afterEach(cleanup);

const FINGERPRINT = "SHA256:fakehostkeyfingerprint";
const CONTAINER_KEY = "AAAAC3NzaC1lZDI1NTE5AAAAIFakeContainerHostKeyForTests0000000000";
const DETECTED = [
  "apex",
  "system=Debian GNU/Linux 13 (trixie)",
  "os=debian 13",
  "arch=amd64",
  "kernel=6.12.0-amd64",
  "init=systemd",
  "cgroup=cgroup2fs",
  "container=none",
  "proxmox=no",
  "lxd=no",
  "incus=",
  "byhub=no",
  "docker=yes",
  "firewall=",
  `free=${100 * 1024 ** 3}`,
  "user=no",
  "admins=",
  "root=no",
  "sudo=yes",
  "internet=yes",
  "running=",
  "manifest=",
  "",
].join("\n");
const OLD_INCUS = "1:7.7-debian13-202612061644";
const NEW_INCUS = "1:7.8-debian13-202612181624";
const SELF_TEST = "apex\ninternet yes\nhttps yes\nclosed 10.0.0.1 yes\nclosed 10.0.0.9 yes\nend\n";

const bosses = new WeakMap<Hub, string>();

async function adminCall(hub: Hub, name: string, args: unknown, opId?: string) {
  const response = await hub.fetch(
    new Request(`https://hub.test/api/op/${name}`, {
      method: "POST",
      headers: { "content-type": "application/json", host: "hub.test", "x-test-user": bosses.get(hub) ?? "" },
      body: JSON.stringify(opId === undefined ? { args } : { args, opId }),
    }),
  );
  return {
    status: response.status,
    body: (await response.json()) as {
      ok: boolean;
      data?: unknown;
      err?: { code: string; message?: string };
    },
  };
}

async function admin<T>(hub: Hub, name: string, args: unknown): Promise<T> {
  const result = await adminCall(hub, name, args, uuid());
  if (!result.body.ok) {
    throw new Error(`${name} failed: ${JSON.stringify(result.body)}`);
  }
  return result.body.data as T;
}

async function setup() {
  const w = await world();
  const hub = await boot(w);
  const boss = hub.service(USERS).create({ username: "boss" });
  hub.service(USERS).setAdmin(boss.id, true);
  bosses.set(hub, boss.id);
  const vault = new MemoryVault(hub.service(FLEET).hubId);
  vault.removed = (grantId) => hub.service(FLEET).grant(grantId)?.removedAt !== null;
  hub.service(ACCOUNTS).setVaultFactory((grantId, purpose) => vault.port(grantId, purpose));
  w.machine.secrets = (path) => vault.tokenAt(path);
  const probes: string[] = [];
  const commands: string[] = [];
  const incus = {
    failLaunch: false,
    failDelete: false,
    driver: "btrfs",
    users: new Set(["apex-incus"]),
    strong: new Set<string>(),
    used: 2 * 1024 ** 3,
    hold: null as Promise<void> | null,
    instances: new Set<string>(),
  };
  const images: string[] = [];
  const stdins: string[] = [];
  const prep = {
    detect: DETECTED,
    denied: new Set<string>(),
    selftest: SELF_TEST,
    rootFails: false,
    task: "",
    hold: null as Promise<void> | null,
    incus: OLD_INCUS,
    restarts: 0,
  };
  hub.service(FLEET).setConnector((target) =>
    stubTransport({
      connect: async () => {
        probes.push(`${target.alias} ${target.user}`);
        if (prep.denied.has(target.user)) {
          throw new SshError("auth_failed", "permission denied");
        }
        const hop = { alias: target.alias, name: "10.0.0.9", port: 22 };
        if (!target.pins(hop).some((pin) => pin.fingerprint === FINGERPRINT)) {
          throw new SshError("host_key_unknown", "not pinned", {
            hop,
            presented: { type: "ssh-ed25519", fingerprint: FINGERPRINT, key: "AAAAfake" },
          });
        }
      },
      exec: async (command, options) => {
        commands.push(`${target.user} ${command}`);
        if (options?.stdin !== undefined) {
          stdins.push(String(options.stdin));
        }
        const reply = (stdout: string, code = 0, stderr = "") => ({
          code,
          signal: null,
          lost: false,
          stdout,
          stderr,
        });
        if (prep.denied.has(target.user)) {
          throw new SshError("auth_failed", "permission denied");
        }
        if (command.includes("system=%s")) {
          return reply(prep.detect);
        }
        if (command.includes("kernels=%s")) {
          return reply(
            [
              "apex",
              "running=6.12.121+deb13-amd64",
              "kernels=6.12.121+deb13-amd64 6.12.122+deb13-amd64",
              "reboot=no",
              "auto=,,,enabled",
              `installed=${prep.incus}`,
              "byhub=yes",
              "held=yes",
              `newest=${NEW_INCUS}`,
              `newer=${prep.incus === NEW_INCUS ? "no" : "yes"}`,
              "end=1",
              "",
            ].join("\n"),
          );
        }
        if (command.includes("systemd-run --unit=")) {
          prep.task = ["prepare", "update", "undo"].find((task) => command.includes(` '${task}' `)) ?? "";
          return reply("apex\nstarted\n");
        }
        if (command.includes('tail -n 200 "$d/log"')) {
          await prep.hold;
          if (prep.rootFails) {
            return reply("apex\nexit 61\n== check\n!! only Debian 13 is supported; this is Debian 12\n");
          }
          if (prep.task === "prepare") {
            incus.users.add("apex-incus");
          } else if (prep.task === "update") {
            prep.incus = NEW_INCUS;
          } else {
            prep.denied.add("apex-incus");
          }
          return reply(
            `apex\nexit 0\n== task ${prep.task}\n== check\n== source\n== incus\n== storage\n== user\n== done\napex\nok\n`,
          );
        }
        if (command.includes("/1.0/instances?recursion=1")) {
          return reply(
            `apex\n${JSON.stringify(
              [...incus.instances].map((name) => ({
                name,
                status: "Running",
                last_used_at: `start ${prep.restarts}`,
                expanded_devices: { root: { size: "20GiB" } },
              })),
            )}\n`,
          );
        }
        if (command.includes("internet %s")) {
          return reply(prep.selftest);
        }
        if (command.includes("MemAvailable")) {
          const hop = { alias: target.alias, name: "10.0.0.9", port: 22 };
          if (!target.pins(hop).some((pin) => pin.fingerprint === FINGERPRINT)) {
            throw new SshError("host_key_unknown", "not pinned", { hop });
          }
          const pool = incus.users.has(target.user) ? "6.0.4\n12000000000 11000000000" : "\n";
          const power = incus.users.has(target.user) || incus.strong.has(target.user) ? "strong" : "plain";
          return reply(`apex\n4\n8000000000 4000000000\n100000000000 50000000000\n${pool}\n${power}\n`);
        }
        if (command.includes("incus network acl edit")) {
          return incus.driver === "btrfs"
            ? reply(`apex\nah12345678\ndefault\n${incus.driver}\n`)
            : reply("", 81, `the storage pool default uses the ${incus.driver} driver`);
        }
        if (command.includes("incus publish")) {
          images.push(command);
          return reply(`apex\n${imageNames(hub.service(FLEET).hubId).alias}\nbuilt\n`);
        }
        if (command.includes("ssh-keygen -y -P")) {
          return reply("apex\nid_rsa\n");
        }
        const quoted = [...command.matchAll(/'([^']*)'/g)].map((match) => match[1] ?? "");
        if (command.includes("incus config device set")) {
          const [name, size, bytes] = quoted.slice(-3);
          return Number(bytes) < incus.used + 1024 ** 3
            ? reply("", 79, `it uses ${incus.used} bytes now`)
            : reply(`apex\n${size}\n${incus.used}\n${name ?? ""}`.trimEnd());
        }
        if (command.includes("/state")) {
          const names = quoted.filter((value) => value.startsWith("ah-"));
          return reply(`apex\n${names.map((name) => `${name} ${incus.used}`).join("\n")}\n`);
        }
        if (command.includes("incus launch")) {
          await incus.hold;
          if (incus.failLaunch) {
            return reply("", 95, "Error: not enough space");
          }
          incus.instances.add(quoted.at(-5) ?? "");
          return reply(`apex\n10.196.99.20\nssh-ed25519 ${CONTAINER_KEY} root@c\nyes\n`);
        }
        if (command.includes("incus delete -f")) {
          if (incus.failDelete) {
            return reply("", 99);
          }
          return reply(incus.instances.delete(quoted.at(-1) ?? "") ? "apex\ndeleted\n" : "apex\ngone\n");
        }
        return reply("2.1.337 (Claude Code)\n");
      },
    }),
  );
  return { w, hub, vault, probes, commands, incus, images, stdins, prep, boss: boss.id };
}

async function person(hub: Hub, username: string): Promise<string> {
  return (await admin<{ person: { id: string } }>(hub, "admin.people.create", { username })).person.id;
}

async function personal(hub: Hub, userId: string): Promise<SpaceSummary> {
  const found = (await data<SpaceSummary[]>(hub, userId, "spaces.list", {})).find(
    (space) => space.kind === "personal",
  );
  if (found === undefined) {
    throw new Error("no personal space");
  }
  return found;
}

async function team(hub: Hub, owner: string, name: string, members: readonly string[] = []) {
  const space = await data<SpaceSummary>(hub, owner, "spaces.createTeam", { name }, uuid());
  for (const member of members) {
    const username = hub.service(USERS).get(member)?.username;
    await data(hub, owner, "spaces.invite", { spaceId: space.id, username }, uuid());
    await data(hub, member, "spaces.respond", { spaceId: space.id, accept: true }, uuid());
  }
  return space;
}

async function pinnedMachine(hub: Hub, userId: string, spaceId: string, name: string): Promise<SpaceMachine> {
  const machine = await data<SpaceMachine>(
    hub,
    userId,
    "spaces.addMachine",
    { spaceId, name, hostName: "10.0.0.9" },
    uuid(),
  );
  const seen = await data<{ state: string; presented: { fingerprint: string } }>(
    hub,
    userId,
    "spaces.checkMachine",
    { machineId: machine.id, user: "root" },
  );
  expect(seen.state).toBe("host_key");
  const after = await data<{ state: string }>(
    hub,
    userId,
    "spaces.pinHostKey",
    { machineId: machine.id, user: "root", fingerprint: seen.presented.fingerprint },
    uuid(),
  );
  expect(after.state).toBe("ok");
  return machine;
}

async function grant(
  hub: Hub,
  by: string,
  input: {
    machineId: string;
    userId: string;
    osUser: string;
    confirmShared?: boolean;
    confirmHubHost?: string;
  },
) {
  return data<{ grant: { id: string; claudeVersion: string | null }; copies: { copied: number } }>(
    hub,
    by,
    "spaces.addGrant",
    input,
    uuid(),
  );
}

const newToken = (): string => `sk-ant-oat01-${randomBytes(30).toString("base64url")}`;

describe("spaces and the super-admin console", () => {
  test("a person adds a machine to their own space with that space's key, and admins see but cannot enter", async () => {
    const { hub, boss } = await setup();
    const ayse = await person(hub, "ayse");
    const mert = await person(hub, "mert");
    const own = await personal(hub, ayse);
    expect(own).toMatchObject({ kind: "personal", name: "ayse", role: "owner", status: "active" });
    const machine = await data<SpaceMachine>(
      hub,
      ayse,
      "spaces.addMachine",
      { spaceId: own.id, name: "dev box", hostName: "10.0.0.9" },
      uuid(),
    );
    const seen = await data<{ state: string; hopName: string; presented: { fingerprint: string } }>(
      hub,
      ayse,
      "spaces.checkMachine",
      { machineId: machine.id, user: "root" },
    );
    expect(seen).toMatchObject({
      state: "host_key",
      hopName: "10.0.0.9",
      presented: { fingerprint: FINGERPRINT },
    });
    const wrong = await op(
      hub,
      ayse,
      "spaces.pinHostKey",
      { machineId: machine.id, user: "root", fingerprint: "SHA256:other" },
      uuid(),
    );
    expect(wrong.body.err?.code).toBe("conflict");
    const pinned = await data<{ state: string }>(
      hub,
      ayse,
      "spaces.pinHostKey",
      { machineId: machine.id, user: "root", fingerprint: FINGERPRINT },
      uuid(),
    );
    expect(pinned.state).toBe("ok");
    const twin = await op(
      hub,
      ayse,
      "spaces.addMachine",
      { spaceId: own.id, name: "Dev Box", hostName: "10.0.0.10" },
      uuid(),
    );
    expect(twin.body.err?.code).toBe("conflict");
    const alias = hub.service(FLEET).machine(machine.id)?.sshAlias ?? "";
    for (const bad of [
      { name: "nl", hostName: "10.0.0.1\n  ProxyCommand sh" },
      { name: "sp", hostName: "10.0.0.1 -oProxyCommand=x" },
      { name: "quote", hostName: '10.0.0.1"' },
      { name: "alias", hostName: alias },
      { name: "jump", hostName: "10.0.0.1", proxyJump: [`ops@${alias}`] },
      { name: "jumpnl", hostName: "10.0.0.1", proxyJump: ["a@b\nHost *"] },
      { name: "port", hostName: "10.0.0.1", port: 70000 },
    ]) {
      const refused = await op(
        hub,
        mert,
        "spaces.addMachine",
        { spaceId: (await personal(hub, mert)).id, ...bad },
        uuid(),
      );
      expect({ bad: bad.name, code: refused.body.err?.code }).toEqual({ bad: bad.name, code: "invalid" });
    }
    expect(
      hub
        .service(FLEET)
        .machines()
        .map((entry) => entry.name),
    ).toEqual(["dev box"]);

    const acme = await team(hub, ayse, "Acme");
    const same = await op(
      hub,
      ayse,
      "spaces.addMachine",
      { spaceId: acme.id, name: "dev box", hostName: "10.0.0.10" },
      uuid(),
    );
    expect(same.body.ok).toBe(true);
    const routed = await data<SpaceMachine>(
      hub,
      ayse,
      "spaces.addMachine",
      {
        spaceId: acme.id,
        name: "far",
        hostName: "10.0.0.12",
        port: 2200,
        proxyJump: ["ops@jump.example.com"],
      },
      uuid(),
    );
    expect([routed.port, routed.proxyJump]).toEqual([2200, ["ops@jump.example.com"]]);
    const listed = (await data<SpaceDetail>(hub, ayse, "spaces.detail", { spaceId: acme.id })).machines;
    expect(listed.map((entry) => [entry.name, entry.port, entry.proxyJump])).toEqual([
      ["dev box", null, []],
      ["far", 2200, ["ops@jump.example.com"]],
    ]);
    const mine = await data<SpaceDetail>(hub, ayse, "spaces.detail", { spaceId: own.id });
    const ours = await data<SpaceDetail>(hub, ayse, "spaces.detail", { spaceId: acme.id });
    expect(mine.publicKey).toStartWith("ssh-ed25519 ");
    expect(ours.publicKey).toStartWith("ssh-ed25519 ");
    expect(ours.publicKey).not.toBe(mine.publicKey);

    for (const [name, args] of [
      ["spaces.detail", { spaceId: own.id }],
      ["spaces.addMachine", { spaceId: own.id, name: "x", hostName: "10.0.0.1" }],
      ["spaces.checkMachine", { machineId: machine.id, user: "root" }],
      ["spaces.removeMachine", { machineId: machine.id }],
      ["spaces.invite", { spaceId: acme.id, username: "mert" }],
    ] as const) {
      expect({ name, code: (await op(hub, mert, name, args, uuid())).body.err?.code }).toEqual({
        name,
        code: "not_found",
      });
    }

    const overview = await admin<Overview>(hub, "admin.overview", {});
    expect(
      overview.spaces.map((entry) => [entry.space.name, entry.machines.map((each) => each.name)]),
    ).toEqual([
      ["ayse", ["dev box"]],
      ["boss", []],
      ["mert", []],
      ["Acme", ["dev box", "far"]],
    ]);
    expect((await op(hub, ayse, "admin.overview", {})).body.err?.code).toBe("forbidden");
    expect((await op(hub, boss, "spaces.detail", { spaceId: own.id })).body.err?.code).toBe("not_found");
    expect(
      (
        await op(
          hub,
          boss,
          "spaces.addGrant",
          { machineId: machine.id, userId: boss, osUser: "root" },
          uuid(),
        )
      ).body.err?.code,
    ).toBe("not_found");
    expect((await adminCall(hub, "admin.machines.add", {}, uuid())).body.err?.code).toBe("not_found");
  });

  test("an admin turns an Incus machine into a pool and people make their own containers from it within its limits", async () => {
    const { hub, boss, vault, incus, commands, stdins } = await setup();
    const ayse = await person(hub, "ayse");
    const mert = await person(hub, "mert");
    const ayseOwn = await pinnedMachine(hub, ayse, (await personal(hub, ayse)).id, "laptop");
    await grant(hub, ayse, { machineId: ayseOwn.id, userId: ayse, osUser: "ayse" });
    await data(hub, ayse, "accounts.addToken", { token: newToken() }, uuid());
    const mine = await personal(hub, boss);
    const host = await pinnedMachine(hub, boss, mine.id, "host");
    const manager = (await grant(hub, boss, { machineId: host.id, userId: boss, osUser: "apex-incus" })).grant
      .id;
    const ayseSpace = await personal(hub, ayse);
    const pools = async (userId: string, spaceId: string) =>
      (await data<SpaceDetail>(hub, userId, "spaces.detail", { spaceId })).pools;
    expect(await pools(ayse, ayseSpace.id)).toEqual([]);

    const everyone = { machineId: host.id, openTo: "everyone", teamIds: [], perPerson: 2, maxDiskGb: 40 };
    expect((await op(hub, ayse, "spaces.setPool", everyone, uuid())).body.err?.code).toBe("forbidden");
    incus.driver = "dir";
    const unlimited = await op(hub, boss, "spaces.setPool", everyone, uuid());
    expect(unlimited.body.err?.code).toBe("conflict");
    expect(unlimited.body.err?.message).toContain("storage pool that can limit disk size");
    expect(hub.service(FLEET).pool(host.id)).toBeNull();
    incus.driver = "btrfs";
    incus.users.add("dev");
    const devGrant = (await grant(hub, boss, { machineId: host.id, userId: boss, osUser: "dev" })).grant.id;
    const rivalled = await op(hub, boss, "spaces.setPool", everyone, uuid());
    expect(rivalled.body.err?.code).toBe("conflict");
    expect(rivalled.body.err?.message).toContain("boss (dev) can run it too");
    expect(rivalled.body.err?.message).toContain("take them out of incus-admin");
    incus.users.delete("dev");
    await data(hub, boss, "spaces.checkGrant", { grantId: devGrant }, uuid());
    const pooled = await data<SpaceMachine>(hub, boss, "spaces.setPool", everyone, uuid());
    const names = incusNames(hub.service(FLEET).hubId);
    const isolation = commands.filter((command) => command.includes("incus network acl edit"));
    expect(isolation).toHaveLength(2);
    expect(isolation[1]).toStartWith("apex-incus ");
    expect(isolation[1]).toEndWith(`'${names.network}' '${names.acl}' '${names.profile}' '' ''`);
    expect(pooled.pool).toEqual({
      openTo: "everyone",
      teams: [],
      perPerson: 2,
      maxDiskGb: 40,
      maxCpus: null,
      maxMemGb: null,
      holder: "boss",
      manager: "apex-incus",
      blockers: [],
      active: true,
    });
    expect(await pools(ayse, ayseSpace.id)).toEqual([
      {
        machineId: host.id,
        name: "host",
        maxDiskGb: 40,
        maxCpus: null,
        maxMemGb: null,
        poolFree: 11000000000,
        perPerson: 2,
        left: 2,
      },
    ]);
    const capped = { ...everyone, maxCpus: 2, maxMemGb: 4 };
    expect((await op(hub, boss, "spaces.setPool", { ...capped, maxCpus: 5 }, uuid())).body.err?.message).toBe(
      "the processor limit needs 1-4 cores",
    );
    expect(
      (await op(hub, boss, "spaces.setPool", { ...capped, maxMemGb: 9 }, uuid())).body.err?.message,
    ).toBe("the memory limit needs 1-8 GB");
    const limited = await data<SpaceMachine>(hub, boss, "spaces.setPool", capped, uuid());
    expect([limited.pool?.maxCpus, limited.pool?.maxMemGb]).toEqual([2, 4]);
    expect(commands.filter((command) => command.includes("incus network acl edit")).at(-1)).toEndWith(
      ` '2' '4'`,
    );
    await data(hub, boss, "spaces.setPool", everyone, uuid());
    const asManager = await op(hub, boss, "sessions.create", { grantId: manager, cwd: "~" }, uuid());
    expect(asManager.body.err?.code).toBe("conflict");
    expect(asManager.body.err?.message).toContain("apex-incus runs Incus for containers on host");
    expect((await data<{ id: string }[]>(hub, boss, "sessions.grants", {})).map((entry) => entry.id)).toEqual(
      [devGrant],
    );
    incus.users.add("ops");
    const ops = (await grant(hub, boss, { machineId: host.id, userId: boss, osUser: "ops" })).grant.id;
    const hostPool = async () =>
      (await data<SpaceDetail>(hub, boss, "spaces.detail", { spaceId: mine.id })).machines.find(
        (entry) => entry.id === host.id,
      )?.pool;
    expect([(await hostPool())?.active, (await hostPool())?.blockers]).toEqual([false, ["boss (ops)"]]);
    expect(await pools(ayse, ayseSpace.id)).toEqual([]);
    incus.users.delete("ops");
    await data(hub, boss, "spaces.checkGrant", { grantId: ops }, uuid());
    expect([(await hostPool())?.active, (await hostPool())?.blockers]).toEqual([true, []]);
    const facts = (await data<SpaceDetail>(hub, boss, "spaces.detail", { spaceId: mine.id })).machines.find(
      (entry) => entry.id === host.id,
    )?.facts;
    expect([facts?.poolTotal, facts?.poolFree]).toEqual([12000000000, 11000000000]);

    const make = (userId: string, name: string, target: object, diskGb = 20) =>
      op(hub, userId, "spaces.createContainer", { poolId: host.id, name, target, diskGb }, uuid());
    expect((await make(ayse, "big", { spaceId: ayseSpace.id }, 41)).body.err?.code).toBe("invalid");
    expect((await make(ayse, "gift", { userId: mert })).body.err?.code).toBe("forbidden");
    expect((await make(ayse, "theirs", { spaceId: (await personal(hub, mert)).id })).body.err?.code).toBe(
      "not_found",
    );
    expect((await op(hub, ayse, "spaces.containerTargets", {})).body.err?.code).toBe("forbidden");

    expect((await make(ayse, "ayse box", { spaceId: ayseSpace.id })).body.ok).toBe(true);
    const lab = await team(hub, ayse, "Lab", [mert]);
    expect((await make(ayse, "lab box", { spaceId: lab.id })).body.ok).toBe(true);
    expect((await make(mert, "no", { spaceId: lab.id })).body.err?.code).toBe("forbidden");
    await hub.service(SPACE_CONSOLE).settled();
    const own = (
      await data<SpaceDetail>(hub, ayse, "spaces.detail", { spaceId: ayseSpace.id })
    ).machines.find((entry) => entry.name === "ayse box");
    expect([own?.state, own?.grants.map((entry) => `${entry.username}:${entry.osUser}`)]).toEqual([
      "ready",
      ["ayse:dev"],
    ]);
    expect(vault.slots.get(own?.grants[0]?.id ?? "")?.size).toBe(1);
    expect([
      own?.diskGb,
      own?.diskUsed,
      own?.facts?.diskTotal,
      own?.facts?.diskFree,
      own?.facts?.poolFree,
    ]).toEqual([20, 2 * 1024 ** 3, 20 * 1024 ** 3, 18 * 1024 ** 3, null]);
    const resize = (userId: string, diskGb: number) =>
      op(hub, userId, "spaces.resizeContainer", { machineId: own?.id, diskGb }, uuid());
    expect((await resize(mert, 30)).body.err?.code).toBe("not_found");
    expect((await resize(ayse, 41)).body.err?.code).toBe("invalid");
    expect((await resize(ayse, 4)).body.err?.code).toBe("invalid");
    expect((await resize(ayse, 5)).body.ok).toBe(true);
    incus.used = 5.5 * 1024 ** 3;
    const cramped = await resize(ayse, 6);
    expect(cramped.body.err?.code).toBe("conflict");
    expect(cramped.body.err?.message).toContain("1 GB spare");
    incus.used = 2 * 1024 ** 3;
    const grown = await data<SpaceMachine>(
      hub,
      ayse,
      "spaces.resizeContainer",
      { machineId: own?.id, diskGb: 30 },
      uuid(),
    );
    expect([grown.diskGb, grown.facts?.diskTotal]).toEqual([30, 30 * 1024 ** 3]);

    const mineGrant = own?.grants[0]?.id ?? "";
    const privateKey =
      "-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAAA\n-----END OPENSSH PRIVATE KEY-----";
    expect((await op(hub, mert, "spaces.keys", { grantId: mineGrant }, uuid())).body.err?.code).toBe(
      "not_found",
    );
    expect((await op(hub, boss, "spaces.keys", { grantId: manager }, uuid())).body.err?.code).toBe(
      "conflict",
    );
    const pub = await op(
      hub,
      ayse,
      "spaces.uploadKey",
      { grantId: mineGrant, privateKey: "ssh-ed25519 AAAA x" },
      uuid(),
    );
    expect(pub.body.err?.message).toContain("not the .pub file");
    const saved = await data<{ name: string }>(
      hub,
      ayse,
      "spaces.uploadKey",
      { grantId: mineGrant, privateKey },
      uuid(),
    );
    expect(saved.name).toBe("id_rsa");
    expect(stdins.at(-1)).toBe(`${privateKey}\n`);
    expect(commands.some((command) => command.includes("b3BlbnNzaC1rZXktdjEAAAAA"))).toBe(false);
    const sneaky = await op(
      hub,
      ayse,
      "spaces.clone",
      { grantId: mineGrant, url: "--upload-pack=x y" },
      uuid(),
    );
    expect(sneaky.body.err?.code).toBe("invalid");
    expect(
      commands.some((command) => command.includes("incus config device set") && command.includes("'30GiB'")),
    ).toBe(true);
    const labBox = (await data<SpaceDetail>(hub, ayse, "spaces.detail", { spaceId: lab.id })).machines[0];
    expect([labBox?.state, labBox?.grants.map((entry) => entry.username)]).toEqual(["ready", ["ayse"]]);
    expect(vault.slots.get(labBox?.grants[0]?.id ?? "")?.size ?? 0).toBe(0);

    const full = await make(ayse, "third", { spaceId: ayseSpace.id });
    expect(full.body.err?.code).toBe("conflict");
    expect(full.body.err?.message).toContain("limit of 2");
    expect((await pools(ayse, ayseSpace.id))[0]?.left).toBe(0);
    expect((await pools(mert, (await personal(hub, mert)).id))[0]?.left).toBe(2);
    await data(hub, ayse, "spaces.removeMachine", { machineId: labBox?.id }, uuid());
    expect((await pools(ayse, lab.id))[0]?.left).toBe(1);

    const acme = await team(hub, boss, "Acme", [mert]);
    await data(hub, boss, "spaces.setPool", { ...everyone, openTo: "teams", teamIds: [acme.id] }, uuid());
    expect(await pools(ayse, ayseSpace.id)).toEqual([]);
    expect((await make(ayse, "late", { spaceId: ayseSpace.id })).body.err?.code).toBe("not_found");
    expect((await pools(mert, (await personal(hub, mert)).id)).map((entry) => entry.name)).toEqual(["host"]);

    await admin(hub, "admin.people.setAdmin", { userId: ayse, admin: true });
    expect((await op(hub, ayse, "spaces.setPool", everyone, uuid())).body.err?.code).toBe("not_found");
    await data(hub, ayse, "admin.people.setAdmin", { userId: boss, admin: false }, uuid());
    expect(await pools(mert, (await personal(hub, mert)).id)).toEqual([]);
    expect((await make(mert, "orphan", { spaceId: (await personal(hub, mert)).id })).body.err?.code).toBe(
      "not_found",
    );
    await data(hub, ayse, "admin.people.setAdmin", { userId: boss, admin: true }, uuid());
    expect((await pools(mert, (await personal(hub, mert)).id)).map((entry) => entry.left)).toEqual([2]);

    await data(hub, boss, "spaces.stopPool", { machineId: host.id }, uuid());
    expect(await pools(mert, (await personal(hub, mert)).id)).toEqual([]);
    const after = (await data<SpaceDetail>(hub, boss, "spaces.detail", { spaceId: mine.id })).machines[0];
    expect([after?.pool, after?.containers.map((entry) => entry.name)]).toEqual([null, ["ayse box"]]);
    expect((await resize(ayse, 31)).body.err?.message).toContain("5-30 GB");
    expect((await resize(ayse, 25)).body.ok).toBe(true);
  });

  test("nobody but a hub admin gets the Incus user, not even through a second row for the same host", async () => {
    const { hub, boss, incus } = await setup();
    const ayse = await person(hub, "ayse");
    const mert = await person(hub, "mert");
    const ops = await team(hub, boss, "Ops", [ayse, mert]);
    await data(hub, boss, "spaces.setRole", { spaceId: ops.id, userId: ayse, role: "admin" }, uuid());
    const host = await pinnedMachine(hub, boss, ops.id, "host");
    await grant(hub, boss, { machineId: host.id, userId: boss, osUser: "apex-incus" });
    await grant(hub, boss, { machineId: host.id, userId: mert, osUser: "mert" });
    const everyone = { machineId: host.id, openTo: "everyone", teamIds: [], perPerson: 2, maxDiskGb: 40 };
    await data(hub, boss, "spaces.setPool", everyone, uuid());
    const pool = async (userId: string) =>
      (await data<SpaceDetail>(hub, userId, "spaces.detail", { spaceId: ops.id })).machines.find(
        (entry) => entry.id === host.id,
      )?.pool;
    expect(await pool(mert)).toMatchObject({ active: true, holder: "", manager: "", blockers: [] });
    expect(await pool(ayse)).toMatchObject({ active: true, holder: "boss", manager: "apex-incus" });

    const give = (machineId: string, osUser: string, userId = ayse) =>
      op(hub, ayse, "spaces.addGrant", { machineId, userId, osUser, confirmShared: true }, uuid());
    const twin = await pinnedMachine(hub, ayse, ops.id, "host again");
    for (const machineId of [host.id, twin.id]) {
      const taken = await give(machineId, "apex-incus");
      expect(taken.body.err?.code).toBe("conflict");
      expect(taken.body.err?.message).toContain("apex-incus only runs Incus for containers");
    }
    const through = await op(
      hub,
      ayse,
      "spaces.addMachine",
      { spaceId: ops.id, name: "behind", hostName: "10.200.0.5", proxyJump: ["apex-incus@10.0.0.9"] },
      uuid(),
    );
    expect(through.body.err?.code).toBe("invalid");

    const own = await personal(hub, mert);
    const elsewhere = await pinnedMachine(hub, mert, own.id, "same box");
    const rival = (await grant(hub, mert, { machineId: elsewhere.id, userId: mert, osUser: "carol" })).grant
      .id;
    incus.users.add("carol");
    await data(hub, mert, "spaces.checkGrant", { grantId: rival }, uuid());
    expect(await pool(boss)).toMatchObject({ active: false, blockers: ["mert (carol)"] });
    expect(await pool(ayse)).toMatchObject({ active: false, blockers: [], blockersElsewhere: 1 });
    expect(await pool(mert)).toMatchObject({ active: false, blockers: [] });
    await data(hub, mert, "spaces.removeGrant", { grantId: rival }, uuid());
    expect(await pool(boss)).toMatchObject({ active: true, blockers: [] });

    await data(
      hub,
      boss,
      "spaces.createContainer",
      { poolId: host.id, name: "box", target: { userId: mert }, diskGb: 20 },
      uuid(),
    );
    await hub.service(SPACE_CONSOLE).settled();
    for (const machineId of [host.id, twin.id]) {
      const strong = await give(machineId, "carol");
      expect(strong.body.err?.code).toBe("conflict");
      expect(strong.body.err?.message).toContain("could enter every container there");
    }
    expect((await op(hub, boss, "spaces.setPool", everyone, uuid())).body.ok).toBe(true);
    const plain = (await grant(hub, ayse, { machineId: twin.id, userId: ayse, osUser: "ops" })).grant.id;
    const session = await data<SessionView>(
      hub,
      ayse,
      "sessions.create",
      { grantId: plain, cwd: "~" },
      uuid(),
    );
    incus.users.add("ops");
    await data(hub, ayse, "spaces.checkGrant", { grantId: plain }, uuid());
    const late = await op(hub, ayse, "sessions.send", { sessionId: session.id, text: "hi" }, uuid());
    expect(late.body.err?.message).toContain("ops runs Incus for containers");
    expect(await pool(boss)).toMatchObject({ active: false, blockers: ["ayse (ops)"] });
  });

  test("a machine user that can become root is refused on a container host, however the host is written and whenever it was added", async () => {
    const { w, hub, boss, incus, prep } = await setup();
    const ayse = await person(hub, "ayse");
    const ops = await team(hub, boss, "Ops", [ayse]);
    await data(hub, boss, "spaces.setRole", { spaceId: ops.id, userId: ayse, role: "admin" }, uuid());
    const host = await pinnedMachine(hub, boss, ops.id, "host");
    const give = (machineId: string, osUser: string) =>
      op(hub, ayse, "spaces.addGrant", { machineId, userId: ayse, osUser, confirmShared: true }, uuid());
    incus.strong.add("ops");
    incus.strong.add("root");
    const early = (await grant(hub, ayse, { machineId: host.id, userId: ayse, osUser: "ops" })).grant.id;
    const session = await data<SessionView>(
      hub,
      ayse,
      "sessions.create",
      { grantId: early, cwd: "~" },
      uuid(),
    );
    await data(hub, ayse, "sessions.send", { sessionId: session.id, text: "say bir" }, uuid());
    await until(async () => textsOf((await window(hub, ayse, session.id)).items).includes("bir"), "reply");

    await grant(hub, boss, { machineId: host.id, userId: boss, osUser: "apex-incus" });
    const late = await op(hub, ayse, "sessions.send", { sessionId: session.id, text: "hi" }, uuid());
    expect(late.body.err?.message).toContain("ops can become root on host");
    const everyone = { machineId: host.id, openTo: "everyone", teamIds: [], perPerson: 2, maxDiskGb: 40 };
    const refused = await op(hub, boss, "spaces.setPool", everyone, uuid());
    expect(refused.body.err?.message).toContain("ayse (ops) can run it too or can become root");
    expect(hub.service(RUNS).isLive(session.id)).toBe(false);
    expect([...w.machine.runs.values()].every((run) => run.exitCode !== null)).toBe(true);
    await data(hub, ayse, "spaces.removeGrant", { grantId: early }, uuid());
    await data(hub, boss, "spaces.setPool", everyone, uuid());

    expect((await give(host.id, "root")).body.err?.message).toContain("root can become root on host");
    prep.denied.add("closed");
    expect((await give(host.id, "closed")).body.err?.message).toContain(
      "could not sign in to host as closed",
    );
    expect((await give(host.id, "dev")).body.ok).toBe(true);

    const twin = await data<SpaceMachine>(
      hub,
      ayse,
      "spaces.addMachine",
      { spaceId: ops.id, name: "host in short", hostName: "10.9" },
      uuid(),
    );
    const unseen = await give(twin.id, "root");
    expect(unseen.body.ok).toBe(true);
    await data(
      hub,
      ayse,
      "spaces.pinHostKey",
      { machineId: twin.id, user: "root", fingerprint: FINGERPRINT },
      uuid(),
    );
    expect(hub.service(FLEET).sameHost(twin.id)).toEqual([host.id]);
    const grants = hub.service(FLEET).grantsOn(twin.id);
    expect(grants.map((entry) => entry.power)).toEqual([null]);
    const blind = await op(hub, ayse, "sessions.create", { grantId: grants[0]?.id, cwd: "~" }, uuid());
    expect(blind.body.err?.message).toContain("has not seen yet what root may do");
    await data(hub, ayse, "spaces.checkGrant", { grantId: grants[0]?.id }, uuid());
    const seen = await op(hub, ayse, "sessions.create", { grantId: grants[0]?.id, cwd: "~" }, uuid());
    expect(seen.body.err?.message).toContain("root can become root on host in short");
  });

  test("a row of somebody who never signed in there takes nothing from the person who works there", async () => {
    const { hub, prep } = await setup();
    const [ayse, mert] = [await person(hub, "ayse"), await person(hub, "mert")];
    const hers = await pinnedMachine(hub, ayse, (await personal(hub, ayse)).id, "box");
    const his = await pinnedMachine(hub, mert, (await personal(hub, mert)).id, "server");
    const own = (await grant(hub, ayse, { machineId: hers.id, userId: ayse, osUser: "dev" })).grant.id;
    const sole = async () => (await data<AccountList>(hub, ayse, "accounts.list", {})).soleGrants;
    prep.denied.add("dev");
    const his1 = (await grant(hub, mert, { machineId: his.id, userId: mert, osUser: "dev" })).grant;
    expect(his1).toMatchObject({ shared: true });
    expect(await sole()).toEqual([own]);
    prep.denied.delete("dev");
    await data(hub, mert, "spaces.checkGrant", { grantId: his1.id }, uuid());
    expect(await sole()).toEqual([]);

    const fleet = hub.service(FLEET);
    fleet.recordPower(his1.id, "strong");
    const hop = "10.0.0.9:22";
    fleet.replaceHostKey(
      his.id,
      hop,
      { type: "ssh-ed25519", fingerprint: "SHA256:other", key: "AAAAo" },
      true,
    );
    expect(fleet.grant(his1.id)).toMatchObject({ power: null, incus: null, checkedAt: null });
    expect([fleet.signedIn(his1.id), fleet.signedIn(own)]).toEqual([false, true]);
  });

  test("a user of another row that can become root still keeps a pool closed after that row got a new key", async () => {
    const { hub, boss, incus } = await setup();
    const ayse = await person(hub, "ayse");
    const mine = await team(hub, boss, "Ops", []);
    const host = await pinnedMachine(hub, boss, mine.id, "host");
    const twin = await pinnedMachine(hub, ayse, (await personal(hub, ayse)).id, "same host");
    incus.strong.add("ops");
    const strong = (await grant(hub, ayse, { machineId: twin.id, userId: ayse, osUser: "ops" })).grant.id;
    await grant(hub, boss, { machineId: host.id, userId: boss, osUser: "apex-incus" });
    const fleet = hub.service(FLEET);
    const key = { type: "ssh-ed25519", fingerprint: FINGERPRINT, key: "AAAAfake" };
    fleet.replaceHostKey(twin.id, "10.0.0.9:22", key, true);
    expect(fleet.signedIn(strong)).toBe(false);
    const everyone = { machineId: host.id, openTo: "everyone", teamIds: [], perPerson: 2, maxDiskGb: 40 };
    const refused = await op(hub, boss, "spaces.setPool", everyone, uuid());
    expect(refused.body.err?.message).toContain("ayse (ops) can run it too or can become root");
    expect(fleet.signedIn(strong)).toBe(true);
  });

  test("a test that is refused again and again has to wait, for that person and address only", async () => {
    const { hub, prep, probes } = await setup();
    const [ayse, mert] = [await person(hub, "ayse"), await person(hub, "mert")];
    const hers = await pinnedMachine(hub, ayse, (await personal(hub, ayse)).id, "box");
    const his = await pinnedMachine(hub, mert, (await personal(hub, mert)).id, "server");
    prep.denied.add("dev");
    const ask = async (userId: string, machineId: string) => {
      const { body } = await op(hub, userId, "spaces.checkMachine", { machineId, user: "dev" });
      return body.ok ? (body.data as { state: string }).state : body.err?.detail?.problem;
    };
    for (let at = 0; at < 4; at++) {
      expect(await ask(ayse, hers.id)).toBe("auth_failed");
    }
    const before = probes.length;
    expect(await ask(ayse, hers.id)).toBe("probe_rest");
    expect(probes.length).toBe(before);
    expect(await ask(mert, his.id)).toBe("auth_failed");
    const quiet = probes.length;
    const kept = (await grant(hub, ayse, { machineId: hers.id, userId: ayse, osUser: "dev" })).grant.id;
    const again = await op(hub, ayse, "spaces.checkGrant", { grantId: kept }, uuid());
    expect(again.body.err?.detail?.problem).toBe("probe_rest");
    expect(probes.length).toBe(quiet);
  });

  test("a team with a container that could not be deleted stays until an admin takes it down", async () => {
    const { hub, boss, incus } = await setup();
    const ayse = await person(hub, "ayse");
    const lab = await team(hub, ayse, "Lab", [boss]);
    await data(hub, ayse, "spaces.setRole", { spaceId: lab.id, userId: boss, role: "admin" }, uuid());
    const host = await pinnedMachine(hub, ayse, lab.id, "host");
    await grant(hub, boss, { machineId: host.id, userId: boss, osUser: "apex-incus" });
    await data(
      hub,
      boss,
      "spaces.setPool",
      { machineId: host.id, openTo: "everyone", teamIds: [], perPerson: 2, maxDiskGb: 40 },
      uuid(),
    );
    const made = await data<SpaceMachine>(
      hub,
      boss,
      "spaces.createContainer",
      { poolId: host.id, name: "one", target: { userId: boss }, diskGb: 10 },
      uuid(),
    );
    await hub.service(SPACE_CONSOLE).settled();
    incus.failDelete = true;
    await data(hub, boss, "spaces.removeMachine", { machineId: made.id }, uuid());
    expect(hub.service(FLEET).leftoversOn(host.id)).toHaveLength(1);
    const gone = { spaceId: lab.id, confirm: "Lab" };
    const refused = await op(hub, ayse, "spaces.deleteTeam", gone, uuid());
    expect(refused.body.err?.detail?.problem).toBe("leftovers_remain");
    expect((await adminCall(hub, "admin.teams.delete", gone, uuid())).body.ok).toBe(true);
  });

  test("a person who is no hub admin any more loses the sessions that only an admin may have", async () => {
    const { hub, boss, incus } = await setup();
    const other = await person(hub, "zerrin");
    await admin(hub, "admin.people.setAdmin", { userId: other, admin: true });
    const ops = await team(hub, boss, "Ops", [other]);
    const host = await pinnedMachine(hub, boss, ops.id, "host");
    await grant(hub, boss, { machineId: host.id, userId: boss, osUser: "apex-incus" });
    await data(
      hub,
      boss,
      "spaces.setPool",
      { machineId: host.id, openTo: "everyone", teamIds: [], perPerson: 2, maxDiskGb: 40 },
      uuid(),
    );
    incus.strong.add("ops");
    const strong = (await grant(hub, boss, { machineId: host.id, userId: other, osUser: "ops" })).grant.id;
    const { id } = await data<SessionView>(
      hub,
      other,
      "sessions.create",
      { grantId: strong, cwd: "~" },
      uuid(),
    );
    await data(hub, other, "sessions.send", { sessionId: id, text: "say bir" }, uuid());
    await until(async () => textsOf((await window(hub, other, id)).items).includes("bir"), "reply");
    expect(hub.service(RUNS).isLive(id)).toBe(true);
    await admin(hub, "admin.people.setAdmin", { userId: other, admin: false });
    await until(async () => !hub.service(RUNS).isLive(id), "the end of the session");
  });

  test("one machine added by two people counts as shared when both have the same machine user on it", async () => {
    const { hub } = await setup();
    const ayse = await person(hub, "ayse");
    const mert = await person(hub, "mert");
    const hers = await pinnedMachine(hub, ayse, (await personal(hub, ayse)).id, "box");
    const his = await pinnedMachine(hub, mert, (await personal(hub, mert)).id, "server");
    const again = await pinnedMachine(hub, ayse, (await personal(hub, ayse)).id, "box by name");
    const sole = async (userId: string) =>
      (await data<AccountList>(hub, userId, "accounts.list", {})).soleGrants;
    const first = (await grant(hub, ayse, { machineId: hers.id, userId: ayse, osUser: "dev" })).grant.id;
    const second = (await grant(hub, ayse, { machineId: again.id, userId: ayse, osUser: "dev" })).grant.id;
    expect((await sole(ayse)).sort()).toEqual([first, second].sort());

    const asked = { machineId: his.id, userId: mert, osUser: "dev" };
    const own = (await grant(hub, mert, { ...asked, osUser: "mert" })).grant.id;
    expect([(await sole(ayse)).length, await sole(mert)]).toEqual([2, [own]]);
    const shared = (await grant(hub, mert, asked)).grant;
    expect(shared).toMatchObject({ shared: true });
    expect([await sole(ayse), await sole(mert)]).toEqual([[], [own]]);
    await data(hub, mert, "spaces.removeGrant", { grantId: shared.id }, uuid());
    expect((await sole(ayse)).length).toBe(2);
  });

  test("two requests for the same machine user at once give it once, and sharing still has to be confirmed", async () => {
    const { hub, boss } = await setup();
    const ayse = await person(hub, "ayse");
    const mert = await person(hub, "mert");
    const lab = await team(hub, boss, "Lab", [ayse, mert]);
    const machine = await pinnedMachine(hub, boss, lab.id, "box");
    const give = (userId: string) =>
      op(hub, boss, "spaces.addGrant", { machineId: machine.id, userId, osUser: "dev" }, uuid());
    const answers = await Promise.all([give(ayse), give(ayse), give(mert)]);
    expect(answers.filter((answer) => answer.body.ok)).toHaveLength(1);
    expect(hub.service(FLEET).grantsOn(machine.id)).toHaveLength(1);
  });

  test("a deleted person's container that would not go is kept on record at its host, and only an admin may drop that host", async () => {
    const { hub, boss, incus } = await setup();
    const ayse = await person(hub, "ayse");
    const mert = await person(hub, "mert");
    const ops = await team(hub, boss, "Ops", [ayse]);
    await data(hub, boss, "spaces.setRole", { spaceId: ops.id, userId: ayse, role: "admin" }, uuid());
    const host = await pinnedMachine(hub, boss, ops.id, "host");
    await grant(hub, boss, { machineId: host.id, userId: boss, osUser: "apex-incus" });
    await data(
      hub,
      boss,
      "spaces.setPool",
      { machineId: host.id, openTo: "everyone", teamIds: [], perPerson: 2, maxDiskGb: 40 },
      uuid(),
    );
    for (const name of ["old", "new"]) {
      await data(
        hub,
        mert,
        "spaces.createContainer",
        { poolId: host.id, name, target: { userId: mert }, diskGb: 20 },
        uuid(),
      );
    }
    await hub.service(SPACE_CONSOLE).settled();
    const boxes = (
      await data<SpaceDetail>(hub, mert, "spaces.detail", { spaceId: (await personal(hub, mert)).id })
    ).machines;
    expect(boxes.map((box) => box.proxyJump)).toEqual([[], []]);
    incus.failDelete = true;
    const old = boxes.find((box) => box.name === "old");
    await data(hub, mert, "spaces.removeMachine", { machineId: old?.id }, uuid());
    const deleted = await admin<{ leftovers: string[] }>(hub, "admin.people.delete", {
      userId: mert,
      confirm: "mert",
    });
    expect([...deleted.leftovers].sort()).toEqual(["new", "old"]);
    expect(hub.service(FLEET).leftoversOn(host.id)).toHaveLength(2);
    const dropped = await op(hub, ayse, "spaces.removeMachine", { machineId: host.id }, uuid());
    expect(dropped.body.err?.message).toContain("2 removed container(s) could not be deleted from host yet");
    incus.failDelete = false;
    await admin(hub, "admin.machines.refresh", { machineId: host.id });
    expect([hub.service(FLEET).leftoversOn(host.id).length, incus.instances.size]).toEqual([0, 0]);
  });

  test("a token in a deleted container is nobody's worry any more, one in a container that would not go is", async () => {
    const { hub, vault, incus, boss } = await setup();
    const mine = await personal(hub, boss);
    const host = await pinnedMachine(hub, boss, mine.id, "host");
    await grant(hub, boss, { machineId: host.id, userId: boss, osUser: "apex-incus" });
    const ops = (await grant(hub, boss, { machineId: host.id, userId: boss, osUser: "ops" })).grant.id;
    await data(
      hub,
      boss,
      "spaces.setPool",
      { machineId: host.id, openTo: "everyone", teamIds: [], perPerson: 5, maxDiskGb: 40 },
      uuid(),
    );
    const boxWithToken = async (name: string) => {
      const box = await data<SpaceMachine>(
        hub,
        boss,
        "spaces.createContainer",
        { poolId: host.id, name, target: { userId: boss }, diskGb: 20 },
        uuid(),
      );
      await hub.service(SPACE_CONSOLE).settled();
      const inside = hub.service(FLEET).grantsOn(box.id)[0]?.id ?? "";
      const account = await data<{ id: string }>(
        hub,
        boss,
        "accounts.addToken",
        { token: newToken(), grantIds: [ops, inside] },
        uuid(),
      );
      vault.offline.add(inside);
      const removed = await data<{ leftovers: string[] }>(
        hub,
        boss,
        "spaces.removeMachine",
        { machineId: box.id },
        uuid(),
      );
      expect(removed.leftovers).toEqual([name]);
      return account.id;
    };
    const left = () =>
      hub.db.query<{ account_id: string }, []>("SELECT account_id FROM account_leftovers").all();
    const forget = async (accountId: string) =>
      (await data<{ leftovers: string[] }>(hub, boss, "accounts.remove", { accountId }, uuid())).leftovers;

    const gone = await boxWithToken("gone");
    expect(left()).toEqual([]);
    expect(await forget(gone)).toEqual([]);

    incus.failDelete = true;
    const stuck = await boxWithToken("stuck");
    await hub.service(ACCOUNTS).clearLeftovers();
    expect(left()).toEqual([{ account_id: stuck }]);
    expect(await forget(stuck)).toEqual(["stuck"]);
    incus.failDelete = false;
    await admin(hub, "admin.machines.refresh", { machineId: host.id });
    expect(left()).toEqual([]);
  });

  test("a host that stands in two spaces holds one pool, and its Incus is looked after where its containers are", async () => {
    const { hub, boss, prep } = await setup();
    const mine = await personal(hub, boss);
    const ops = await team(hub, boss, "Ops", []);
    const host = await pinnedMachine(hub, boss, mine.id, "host");
    const twin = await pinnedMachine(hub, boss, ops.id, "host again");
    const sudo = new Map<string, object>();
    for (const machineId of [host.id, twin.id]) {
      await grant(hub, boss, { machineId, userId: boss, osUser: "apex-incus" });
      const own = await grant(hub, boss, { machineId, userId: boss, osUser: "ops" });
      sudo.set(machineId, { kind: "sudo", grantId: own.grant.id });
    }
    const settled = () => hub.service(SPACE_CONSOLE).settled();
    const pool = (machineId: string) =>
      op(
        hub,
        boss,
        "spaces.setPool",
        { machineId, openTo: "everyone", teamIds: [], perPerson: 3, maxDiskGb: 40 },
        uuid(),
      );
    const check = (machineId: string, task: string) =>
      op(hub, boss, "spaces.hostCheck", { machineId, task, way: sudo.get(machineId) });
    expect((await pool(host.id)).body.ok).toBe(true);
    expect((await pool(twin.id)).body.err?.message).toContain(
      "host again is the same machine as host (boss), which already holds its container pool",
    );
    for (const task of ["prepare", "update", "undo"]) {
      expect((await check(twin.id, task)).body.err?.message).toContain(
        "which holds its containers; do this there",
      );
    }

    const made = await data<SpaceMachine>(
      hub,
      boss,
      "spaces.createContainer",
      { poolId: host.id, name: "box", target: { userId: boss }, diskGb: 20 },
      uuid(),
    );
    await settled();
    await data(hub, boss, "spaces.stopPool", { machineId: host.id }, uuid());
    expect((await pool(twin.id)).body.ok).toBe(true);
    await settled();
    prep.detect = DETECTED.replace("incus=", `incus=${OLD_INCUS}`)
      .replace("byhub=no", "byhub=yes")
      .replace("manifest=", "manifest=begin incus,incus,hold");
    expect((await check(twin.id, "update")).body.data).toMatchObject({ containers: ["box"], blockers: [] });

    await data(hub, boss, "spaces.stopPool", { machineId: twin.id }, uuid());
    await data(hub, boss, "spaces.removeMachine", { machineId: made.id }, uuid());
    expect(
      (
        await op(
          hub,
          boss,
          "spaces.hostRun",
          { machineId: twin.id, task: "undo", way: sudo.get(twin.id), confirm: "host again" },
          uuid(),
        )
      ).body.ok,
    ).toBe(true);
    await settled();
    for (const spaceId of [mine.id, ops.id]) {
      const [row] = (await data<SpaceDetail>(hub, boss, "spaces.detail", { spaceId })).machines;
      expect(row?.grants.map((entry) => entry.osUser)).toEqual(["ops"]);
    }
  });

  test("a person with a container never sees the address, port, jump server or user of its host", async () => {
    const { w, hub, boss } = await setup();
    const ayse = await person(hub, "ayse");
    const own = await personal(hub, ayse);
    const host = await pinnedMachine(hub, boss, (await personal(hub, boss)).id, "host");
    await grant(hub, boss, { machineId: host.id, userId: boss, osUser: "apex-incus" });
    await data(
      hub,
      boss,
      "spaces.setPool",
      { machineId: host.id, openTo: "everyone", teamIds: [], perPerson: 2, maxDiskGb: 40 },
      uuid(),
    );
    const make = (name: string) =>
      data<SpaceMachine>(
        hub,
        ayse,
        "spaces.createContainer",
        { poolId: host.id, name, target: { userId: ayse }, diskGb: 20 },
        uuid(),
      );
    const settled = () => hub.service(SPACE_CONSOLE).settled();
    const box = await make("box");
    await settled();
    const fleet = hub.service(FLEET);
    const [access] = fleet.grantsOn(box.id);
    const grantId = access?.id ?? "";
    const address = fleet.machine(box.id)?.hostName ?? "";
    const door = { alias: "door", name: "203.0.113.77", port: 59_999 };
    const jump = { alias: "gate", name: "gate.secret.test", port: 2222 };
    const secret = /203\.0\.113\.77|(?<!\d)(?:59999|2222)(?!\d)|gate\.secret|apex-incus/;
    const cases: readonly (readonly [SshErrorCode, SshErrorDetails, "host" | "container"])[] = [
      ["unreachable", { hop: door, cause: new Error("connect ECONNREFUSED 203.0.113.77:59999") }, "host"],
      ["timeout", { hop: jump }, "host"],
      ["auth_failed", { hop: door, user: "apex-incus" }, "host"],
      [
        "host_key_mismatch",
        { hop: door, presented: { type: "ssh-ed25519", fingerprint: "SHA256:other", key: "AAAA" } },
        "host",
      ],
      ["unreachable", { hop: jump, beyond: { host: "203.0.113.77", port: 59_999 } }, "host"],
      ["unreachable", { hop: door, beyond: { host: address, port: 22 } }, "container"],
      ["config", {}, "host"],
    ];
    const vault = new MemoryVault(fleet.hubId);
    hub.service(ACCOUNTS).setVaultFactory((id) => ({
      ...vault.port(id),
      write: () => fleet.transportFor(id).connect(),
    }));
    hub.service(RUNS).setRetryDelays([60_000]);
    for (const [code, details, behind] of cases) {
      const text = "cannot reach 203.0.113.77:59999 through gate.secret.test:2222 as apex-incus";
      const fail = async (): Promise<never> => {
        throw new SshError(code, text, details);
      };
      await fleet.closeGrant(grantId);
      fleet.setConnector(() => stubTransport({ connect: fail, exec: fail, stream: fail }));
      hub
        .service(RUNS)
        .setHostFactory(() =>
          Object.assign(Object.create(w.machine), { reach: () => fleet.transportFor(grantId).connect() }),
        );
      const said: unknown[] = [];
      const ask = async (name: string, args: object): Promise<unknown> => {
        const { body } = await op(hub, ayse, name, args, uuid());
        said.push(body);
        return body.ok ? body.data : body.err?.detail;
      };
      const wanted = {
        problem: behind === "host" ? "container_host_away" : "container_away",
        params: { name: "box" },
      };
      expect(await ask("spaces.checkMachine", { machineId: box.id, user: "dev" })).toMatchObject({
        state: "unreachable",
        reason: wanted,
      });
      expect(await ask("spaces.checkGrant", { grantId })).toMatchObject({ problem: wanted });
      expect(await ask("spaces.keys", { grantId })).toEqual(wanted);
      expect(await ask("sessions.folders", { grantId, path: "~" })).toEqual(wanted);
      expect(await ask("accounts.loginStart", { grantId })).toMatchObject({ reason: wanted });
      await ask("accounts.addToken", { token: newToken(), grantIds: [grantId] });
      await ask("spaces.resizeContainer", { machineId: box.id, diskGb: 25 });
      const session = await data<SessionView>(hub, ayse, "sessions.create", { grantId, cwd: "~" }, uuid());
      await ask("sessions.send", { sessionId: session.id, text: "say hello" });
      await until(
        async () =>
          (await window(hub, ayse, session.id)).items.some((item) => item.subtype === "delivery_retry"),
        "the notice",
      );
      said.push((await window(hub, ayse, session.id)).items);
      await ask("sessions.get", { sessionId: session.id });
      await ask("sessions.grants", {});
      await ask("accounts.list", {});
      await ask("spaces.detail", { spaceId: own.id });
      await ask("sessions.stop", { sessionId: session.id });
      expect({ code, leak: secret.exec(JSON.stringify(said))?.[0] }).toEqual({ code, leak: undefined });
    }
    await fleet.closeGrant(fleet.pool(host.id)?.grantId ?? "");
    const second = await make("box two");
    await settled();
    const detail = await data<SpaceDetail>(hub, ayse, "spaces.detail", { spaceId: own.id });
    const failed = detail.machines.find((machine) => machine.id === second.id);
    expect(failed).toMatchObject({
      state: "failed",
      stateReason: { problem: "container_host_away", params: { name: "box two" } },
    });
    expect(secret.exec(JSON.stringify(detail))).toBeNull();
  });

  test("removing a team, a member or a person while a container is being made leaves no access and no container behind", async () => {
    const { hub, boss, incus } = await setup();
    const ayse = await person(hub, "ayse");
    const mert = await person(hub, "mert");
    const mine = await personal(hub, boss);
    const host = await pinnedMachine(hub, boss, mine.id, "host");
    await grant(hub, boss, { machineId: host.id, userId: boss, osUser: "apex-incus" });
    await data(
      hub,
      boss,
      "spaces.setPool",
      { machineId: host.id, openTo: "everyone", teamIds: [], perPerson: 1, maxDiskGb: 40 },
      uuid(),
    );
    const settled = () => hub.service(SPACE_CONSOLE).settled();
    await settled();
    const hold = (): (() => void) => {
      let release = (): void => undefined;
      incus.hold = new Promise((resolve) => {
        release = resolve;
      });
      return () => {
        incus.hold = null;
        release();
      };
    };
    const make = (userId: string, name: string, target: object) =>
      op(hub, userId, "spaces.createContainer", { poolId: host.id, name, target, diskGb: 20 }, uuid());

    const lab = await team(hub, ayse, "Lab", [mert]);
    await data(hub, ayse, "spaces.setRole", { spaceId: lab.id, userId: mert, role: "admin" }, uuid());
    let release = hold();
    expect((await make(mert, "lab box", { spaceId: lab.id })).body.ok).toBe(true);
    const early = await op(hub, ayse, "spaces.deleteTeam", { spaceId: lab.id, confirm: "Lab" }, uuid());
    expect(early.body.err?.code).toBe("conflict");
    expect(early.body.err?.message).toContain("still being made: lab box");
    await data(hub, ayse, "spaces.removeMember", { spaceId: lab.id, userId: mert }, uuid());
    release();
    await settled();
    const labBox = (await data<SpaceDetail>(hub, ayse, "spaces.detail", { spaceId: lab.id })).machines[0];
    expect([labBox?.name, labBox?.state, labBox?.grants]).toEqual(["lab box", "ready", []]);
    expect(await data<unknown[]>(hub, mert, "sessions.grants", {})).toEqual([]);
    await data(hub, ayse, "spaces.deleteTeam", { spaceId: lab.id, confirm: "Lab" }, uuid());
    expect(incus.instances.size).toBe(0);

    release = hold();
    expect((await make(mert, "mert box", { userId: mert })).body.ok).toBe(true);
    const deleted = await admin<{ leftovers: string[] }>(hub, "admin.people.delete", {
      userId: mert,
      confirm: "mert",
    });
    expect(deleted.leftovers).toEqual([]);
    release();
    await settled();
    expect(incus.instances.size).toBe(0);

    expect((await make(ayse, "one", { userId: ayse })).body.ok).toBe(true);
    await settled();
    const one = (
      await data<SpaceDetail>(hub, ayse, "spaces.detail", { spaceId: (await personal(hub, ayse)).id })
    ).machines[0];
    incus.failDelete = true;
    const stuck = await data<{ leftovers: string[] }>(
      hub,
      ayse,
      "spaces.removeMachine",
      { machineId: one?.id },
      uuid(),
    );
    expect(stuck.leftovers).toEqual(["one"]);
    const hostView = async () =>
      (await data<SpaceDetail>(hub, boss, "spaces.detail", { spaceId: mine.id })).machines[0];
    expect([(await hostView())?.leftovers, (await hostView())?.containers]).toEqual([1, []]);
    expect((await make(ayse, "two", { userId: ayse })).body.err?.message).toContain("limit of 1");
    incus.failDelete = false;
    await admin(hub, "admin.machines.refresh", { machineId: host.id });
    expect([(await hostView())?.leftovers, incus.instances.size]).toEqual([0, 0]);
    expect((await make(ayse, "two", { userId: ayse })).body.ok).toBe(true);
    await settled();
  });

  test("one broken stored machine block stays out of the shared ssh config instead of breaking it for everyone", async () => {
    const { hub } = await setup();
    const ayse = await person(hub, "ayse");
    const { sshDir } = hub.service(FLEET);
    await mkdir(join(sshDir, "hosts"), { recursive: true });
    await writeFile(
      join(sshDir, "hosts", "m_broken.conf"),
      "Host m_broken\n  HostName 10.0.0.1\n  ProxyJump \n10.0.0.1\n",
    );
    await pinnedMachine(hub, ayse, (await personal(hub, ayse)).id, "box");
    const config = await readFile(join(sshDir, "config"), "utf8");
    expect(config).toContain("  HostName 10.0.0.9\n");
    expect(config).not.toContain("m_broken");
  });

  test("a person who ran a pool can be deleted, and a deletion that breaks off still locks them out", async () => {
    const { hub, boss } = await setup();
    const ayse = await person(hub, "ayse");
    const mert = await person(hub, "mert");
    await admin(hub, "admin.people.setAdmin", { userId: ayse, admin: true });
    hub.service(USERS).setPasswordHash(ayse, "scrypt$fake");
    const host = await pinnedMachine(hub, ayse, (await personal(hub, ayse)).id, "host");
    await grant(hub, ayse, { machineId: host.id, userId: ayse, osUser: "apex-incus" });
    await data(
      hub,
      ayse,
      "spaces.setPool",
      { machineId: host.id, openTo: "everyone", teamIds: [], perPerson: 2, maxDiskGb: 40 },
      uuid(),
    );
    await data(
      hub,
      mert,
      "spaces.createContainer",
      { poolId: host.id, name: "box", target: { userId: mert }, diskGb: 20 },
      uuid(),
    );
    await hub.service(SPACE_CONSOLE).settled();
    const box = (
      await data<SpaceDetail>(hub, mert, "spaces.detail", { spaceId: (await personal(hub, mert)).id })
    ).machines[0];
    const remove = () => adminCall(hub, "admin.people.delete", { userId: ayse, confirm: "ayse" }, uuid());
    expect((await remove()).body.err?.message).toContain("remove them first");
    await data(hub, mert, "spaces.removeMachine", { machineId: box?.id }, uuid());

    const accounts = hub.service(ACCOUNTS);
    const dropUser = accounts.dropUser;
    accounts.dropUser = async () => {
      throw new Error("the disk is full");
    };
    const broken = await remove();
    expect(broken.body.err?.code).toBe("conflict");
    expect(broken.body.err?.message).toContain("ayse can no longer sign in");
    const locked = (await admin<Overview>(hub, "admin.overview", {})).people.find(
      (entry) => entry.id === ayse,
    );
    expect([locked?.admin, locked?.hasPassword]).toEqual([false, false]);
    accounts.dropUser = dropUser;
    expect((await remove()).body.ok).toBe(true);
    expect(hub.service(USERS).get(ayse)).toBeNull();
    const log = await admin<{ action: string }[]>(hub, "admin.log.list", { limit: 5 });
    expect(log.map((entry) => entry.action).slice(0, 2)).toEqual(["person.delete", "person.deleteFailed"]);
    expect(boss).not.toBe(ayse);
  });

  test("an admin prepares an empty machine for containers: a read-only check, root through sudo, then the hub's own Incus user", async () => {
    const { hub, boss, commands, stdins, prep } = await setup();
    const ayse = await person(hub, "ayse");
    const mine = await personal(hub, boss);
    const box = await pinnedMachine(hub, boss, mine.id, "box");
    const ops = (await grant(hub, boss, { machineId: box.id, userId: boss, osUser: "ops" })).grant.id;
    const sudo = { kind: "sudo", grantId: ops };
    expect(
      (await op(hub, ayse, "spaces.hostCheck", { machineId: box.id, task: "prepare", way: { kind: "root" } }))
        .body.err?.code,
    ).toBe("forbidden");

    prep.denied.add("root");
    const denied = await data<HostCheck>(hub, boss, "spaces.hostCheck", {
      machineId: box.id,
      task: "prepare",
      way: { kind: "root" },
    });
    expect([denied.access, denied.detected]).toEqual(["denied", false]);
    expect(denied.publicKey).toStartWith("ssh-ed25519 ");

    const checked = await data<HostCheck>(hub, boss, "spaces.hostCheck", {
      machineId: box.id,
      task: "prepare",
      way: sudo,
    });
    expect(checked.access).toBe("ok");
    expect(checked.blockers).toEqual([]);
    expect(checked.facts).toMatchObject({
      system: "Debian GNU/Linux 13 (trixie)",
      docker: true,
      incus: null,
    });
    expect(checked.steps.map((step) => `${step.id}${step.done ? "+" : ""}`)).toEqual([
      "source",
      "incus",
      "storage",
      "user",
      "docker",
      "network",
      "selftest",
    ]);
    expect(checked.needsRoom).toBe(true);
    const detection = commands.filter((command) => command.includes("system=%s"));
    expect(detection.at(-1)).toStartWith("ops sh -c ");

    prep.detect = DETECTED.replace("incus=", "incus=1:6.0.4-1").replace("sudo=yes", "sudo=no");
    const blocked = await data<HostCheck>(hub, boss, "spaces.hostCheck", {
      machineId: box.id,
      task: "prepare",
      way: sudo,
    });
    expect(blocked.blockers).toEqual(["incus", "sudo"]);
    prep.detect = DETECTED;

    const tooSmall = await op(
      hub,
      boss,
      "spaces.hostRun",
      { machineId: box.id, task: "prepare", way: sudo, roomGb: 10_000 },
      uuid(),
    );
    expect(tooSmall.body.err?.code).toBe("invalid");
    hub.service(FLEET).markHubHost(box.id, true);
    const hubHost = await op(
      hub,
      boss,
      "spaces.hostRun",
      { machineId: box.id, task: "prepare", way: sudo, roomGb: 50 },
      uuid(),
    );
    expect(hubHost.body.err?.message).toContain('type "box"');
    const started = await data<SpaceMachine>(
      hub,
      boss,
      "spaces.hostRun",
      { machineId: box.id, task: "prepare", way: sudo, roomGb: 50, confirm: "box" },
      uuid(),
    );
    expect(started.job?.state).toBe("running");
    await hub.service(SPACE_CONSOLE).settled();

    const view = (await data<SpaceDetail>(hub, boss, "spaces.detail", { spaceId: mine.id })).machines.find(
      (entry) => entry.id === box.id,
    );
    expect(view?.job).toMatchObject({ state: "done", phase: "selftest", error: null });
    expect(view?.job?.steps).toEqual(["check", "source", "incus", "storage", "user", "done"]);
    expect(view?.job?.checks.map((check) => check.name)).toEqual([
      "internet",
      "https",
      "closed 10.0.0.1:22",
      "closed 10.0.0.9:22",
    ]);
    const manager = view?.grants.find((entry) => entry.osUser === "apex-incus");
    expect(manager?.incus).toBe("6.0.4");
    const root = commands.filter((command) => command.startsWith("ops sudo -n sh -c "));
    expect(root.map((command) => (command.includes("systemd-run") ? "start" : "poll"))).toEqual([
      "start",
      "poll",
    ]);
    expect(root[0]).toContain(`'prepare' '${hub.service(FLEET).hubId}' 'ssh-ed25519 `);
    expect(root[0]).toEndWith(" '50'");
    expect(stdins.at(-1)).toContain("https://pkgs.zabbly.com/incus/stable");
    expect(stdins.at(-1)).toContain("4EFC590696CB15B87C73A3AD82CC8797C838DCFD");
    expect(
      commands.some(
        (command) => command.startsWith("apex-incus ") && command.includes("incus network acl edit"),
      ),
    ).toBe(true);
    expect(
      commands.some((command) => command.startsWith("apex-incus ") && command.includes("internet %s")),
    ).toBe(true);
    expect(
      (await op(hub, boss, "sessions.create", { grantId: manager?.id, cwd: "~" }, uuid())).body.err?.code,
    ).toBe("conflict");
    expect(
      (await data<{ id: string }[]>(hub, boss, "sessions.grants", {})).map((entry) => entry.id),
    ).not.toContain(manager?.id);

    const pooled = await data<SpaceMachine>(
      hub,
      boss,
      "spaces.setPool",
      { machineId: box.id, openTo: "everyone", teamIds: [], perPerson: 2, maxDiskGb: 40 },
      uuid(),
    );
    expect([pooled.pool?.active, pooled.pool?.manager]).toEqual([true, "apex-incus"]);
    expect(
      (await op(hub, boss, "spaces.hostCheck", { machineId: box.id, task: "prepare", way: sudo })).body.err
        ?.message,
    ).toContain("already holds a container pool");
  });

  test("a preparation that stops on the machine or fails its self-test says why and can run again", async () => {
    const { hub, boss, prep, incus } = await setup();
    const mine = await personal(hub, boss);
    const box = await pinnedMachine(hub, boss, mine.id, "box");
    const ops = (await grant(hub, boss, { machineId: box.id, userId: boss, osUser: "ops" })).grant.id;
    const run = async (via: object) => {
      await data(
        hub,
        boss,
        "spaces.hostRun",
        { machineId: box.id, task: "prepare", way: via, roomGb: 50 },
        uuid(),
      );
      await hub.service(SPACE_CONSOLE).settled();
      return (await data<SpaceDetail>(hub, boss, "spaces.detail", { spaceId: mine.id })).machines.find(
        (entry) => entry.id === box.id,
      )?.job;
    };
    prep.rootFails = true;
    const stopped = await run({ kind: "sudo", grantId: ops });
    expect([stopped?.state, stopped?.phase, stopped?.error]).toEqual([
      "failed",
      "root",
      "only Debian 13 is supported; this is Debian 12",
    ]);

    prep.denied.add("apex-incus");
    const manual = await run({ kind: "manual" });
    expect([manual?.state, manual?.phase]).toEqual(["failed", "access"]);
    expect(manual?.error).toContain("cannot sign in as apex-incus");
    prep.denied.delete("apex-incus");

    prep.rootFails = false;
    prep.selftest = "apex\ninternet no\nhttps yes\nclosed 10.0.0.1 no\nend\n";
    const leaky = await run({ kind: "sudo", grantId: ops });
    expect([leaky?.state, leaky?.phase]).toEqual(["failed", "selftest"]);
    expect(leaky?.error).toBe("the self-test failed: internet, closed 10.0.0.1:22");

    prep.selftest = SELF_TEST;
    expect(incus.users.has("apex-incus")).toBe(true);
    const manualAgain = await run({ kind: "manual" });
    expect(manualAgain?.state).toBe("done");
  });

  test("an approved update brings Incus to the version the admin saw, keeps containers as they were and lets nothing else touch the host meanwhile", async () => {
    const { hub, boss, prep, incus, commands } = await setup();
    const ayse = await person(hub, "ayse");
    const ops = await team(hub, boss, "Ops", [ayse]);
    const box = await pinnedMachine(hub, boss, ops.id, "box");
    const sudo = {
      kind: "sudo",
      grantId: (await grant(hub, boss, { machineId: box.id, userId: boss, osUser: "ops" })).grant.id,
    };
    await grant(hub, boss, { machineId: box.id, userId: boss, osUser: "apex-incus" });
    await grant(hub, boss, { machineId: box.id, userId: ayse, osUser: "ayse" });
    await data(
      hub,
      boss,
      "spaces.setPool",
      { machineId: box.id, openTo: "everyone", teamIds: [], perPerson: 3, maxDiskGb: 40, maxCpus: 2 },
      uuid(),
    );
    const settled = () => hub.service(SPACE_CONSOLE).settled();
    const make = (name: string) =>
      op(
        hub,
        ayse,
        "spaces.createContainer",
        { poolId: box.id, name, target: { userId: ayse }, diskGb: 20 },
        uuid(),
      );
    expect((await make("one")).body.ok).toBe(true);
    const view = async (userId = boss) =>
      (await data<SpaceDetail>(hub, userId, "spaces.detail", { spaceId: ops.id })).machines.find(
        (entry) => entry.id === box.id,
      );
    const update = (args: object = {}) =>
      op(
        hub,
        boss,
        "spaces.hostRun",
        { machineId: box.id, task: "update", way: sudo, target: NEW_INCUS, ...args },
        uuid(),
      );
    expect((await update()).body.err?.message).toContain("a container is being made or changed on box");
    await settled();
    await admin(hub, "admin.machines.refresh", { machineId: box.id });
    expect((await view())?.upkeep).toMatchObject({
      incus: { installed: OLD_INCUS, newest: NEW_INCUS, newer: true, byHub: true, held: true },
      reboot: { running: "6.12.121+deb13-amd64", installed: "6.12.122+deb13-amd64" },
      autoUpdates: false,
    });
    expect([(await view(ayse))?.upkeep, (await view(ayse))?.job]).toEqual([null, null]);
    expect(
      (await op(hub, ayse, "spaces.hostCheck", { machineId: box.id, task: "update", way: sudo })).body.err
        ?.code,
    ).toBe("forbidden");

    prep.detect = DETECTED.replace("incus=", `incus=${OLD_INCUS}`)
      .replace("byhub=no", "byhub=yes")
      .replace("manifest=", "manifest=begin incus,incus,hold");
    const checked = await data<HostCheck>(hub, boss, "spaces.hostCheck", {
      machineId: box.id,
      task: "update",
      way: sudo,
    });
    expect([checked.blockers, checked.update, checked.containers]).toEqual([
      [],
      { from: OLD_INCUS, to: NEW_INCUS },
      ["one"],
    ]);
    expect(checked.args).toEqual([hub.service(FLEET).hubId, NEW_INCUS]);
    expect((await update({ target: undefined })).body.err?.code).toBe("invalid");
    expect((await update({ target: "7.8; reboot" })).body.err?.code).toBe("invalid");

    let release = (): void => undefined;
    prep.hold = new Promise((resolve) => {
      release = resolve;
    });
    expect((await update()).body.ok).toBe(true);
    expect((await view())?.job).toMatchObject({ task: "update", state: "running", phase: "root" });
    expect((await update()).body.err?.message).toContain("a job already runs on box");
    expect((await make("two")).body.err?.message).toContain("is being changed right now");
    const one = (
      await data<SpaceDetail>(hub, ayse, "spaces.detail", { spaceId: (await personal(hub, ayse)).id })
    ).machines[0];
    const resized = await op(hub, ayse, "spaces.resizeContainer", { machineId: one?.id, diskGb: 25 }, uuid());
    expect(resized.body.err?.message).toContain("is being changed right now");
    prep.hold = null;
    release();
    await settled();
    const done = await view();
    expect(done?.job).toMatchObject({ task: "update", state: "done", error: null });
    expect(done?.job?.checks[0]).toEqual({ name: "members 1", ok: true });
    expect(done?.upkeep?.incus).toMatchObject({ installed: NEW_INCUS, newer: false });
    expect(commands.filter((command) => command.includes("incus network acl edit")).at(-1)).toEndWith(
      " '2' ''",
    );
    const started = commands.filter((command) => command.includes("systemd-run --unit=")).at(-1);
    expect(started).toStartWith("ops sudo -n sh -c ");
    expect(started).toEndWith(` 'update' '${hub.service(FLEET).hubId}' '${NEW_INCUS}'`);
    expect((await make("two")).body.ok).toBe(true);
    await settled();

    await data(hub, boss, "spaces.stopPool", { machineId: box.id }, uuid());
    prep.incus = OLD_INCUS;
    prep.hold = new Promise((resolve) => {
      release = resolve;
    });
    expect((await update()).body.ok).toBe(true);
    await until(async () => commands.at(-1)?.includes('tail -n 200 "$d/log"') === true, "the first poll");
    const two = (
      await data<SpaceDetail>(hub, ayse, "spaces.detail", { spaceId: (await personal(hub, ayse)).id })
    ).machines.find((entry) => entry.name === "two");
    const removed = await data<{ leftovers: string[] }>(
      hub,
      ayse,
      "spaces.removeMachine",
      { machineId: two?.id },
      uuid(),
    );
    expect(removed.leftovers).toHaveLength(1);
    expect(incus.instances.size).toBe(2);
    prep.restarts = 1;
    prep.hold = null;
    release();
    await settled();
    const shaken = (await view())?.job;
    expect([shaken?.state, shaken?.phase]).toEqual(["failed", "members"]);
    expect(shaken?.checks).toEqual([{ name: "members 1", ok: false }]);
    expect(shaken?.error).toBe("these containers did not come through unchanged: one");
    expect(commands.filter((command) => command.includes("incus network acl edit")).at(-1)).toEndWith(
      " 'keep' 'keep'",
    );
    expect(incus.instances.size).toBe(1);
  });

  test("soon after the hub starts it looks at every machine with containers, also one it just looked at, and has Incus get ready for a power cut", async () => {
    const real = globalThis.setTimeout;
    const planned: { readonly ms: number; readonly run: () => void }[] = [];
    const timers = spyOn(globalThis, "setTimeout").mockImplementation(((run: () => void, ms = 0) => {
      if (ms < 180_000) {
        return real(run, ms);
      }
      planned.push({ ms, run });
      return real(() => undefined, 0);
    }) as typeof setTimeout);
    try {
      const { hub, boss, commands } = await setup();
      const ops = await team(hub, boss, "Ops");
      const box = await pinnedMachine(hub, boss, ops.id, "box");
      await grant(hub, boss, { machineId: box.id, userId: boss, osUser: "ops" });
      await grant(hub, boss, { machineId: box.id, userId: boss, osUser: "apex-incus" });
      await hub.service(SPACE_CONSOLE).checkUpkeep(box.id);
      const looks = () =>
        commands
          .filter((command) => command.includes("incus admin sql global .sync"))
          .map((command) => command.split(" ")[0]);
      const hourly = () => planned.filter((timer) => timer.ms === 3_600_000);
      const roundOf = async (timer: (typeof planned)[number] | undefined) => {
        const before = hourly();
        timer?.run();
        const next = () => hourly().find((later) => !before.includes(later));
        await until(async () => next() !== undefined, "the round to end");
        return next();
      };
      const first = planned.filter((timer) => timer.ms === 180_000);
      expect(first).toHaveLength(1);
      expect(looks()).toEqual(["apex-incus"]);
      await Bun.sleep(5);
      const second = await roundOf(first[0]);
      expect(looks()).toEqual(["apex-incus", "apex-incus"]);
      await roundOf(second);
      expect(looks()).toEqual(["apex-incus", "apex-incus"]);
    } finally {
      timers.mockRestore();
    }
  });

  test("the hub reads its own machine's upkeep only while it is marked, and shows nothing old afterwards", async () => {
    const { hub, boss } = await setup();
    const mine = await personal(hub, boss);
    const box = await pinnedMachine(hub, boss, mine.id, "box");
    await grant(hub, boss, { machineId: box.id, userId: boss, osUser: "ops" });
    const upkeep = async () =>
      (await data<SpaceDetail>(hub, boss, "spaces.detail", { spaceId: mine.id })).machines[0]?.upkeep;
    const mark = (isHubHost: boolean) =>
      admin(hub, "admin.machines.markHubHost", { machineId: box.id, isHubHost });
    const refresh = () => admin(hub, "admin.machines.refresh", { machineId: box.id });
    await refresh();
    expect(await upkeep()).toBeNull();
    await mark(true);
    await refresh();
    expect(await upkeep()).toMatchObject({ autoUpdates: false });
    await mark(false);
    expect(await upkeep()).toBeNull();
  });

  test("undoing a preparation asks for the machine's name, wants no pool or container, and leaves no Incus access in the hub", async () => {
    const { hub, boss, prep } = await setup();
    const mine = await personal(hub, boss);
    const box = await pinnedMachine(hub, boss, mine.id, "box");
    const sudo = {
      kind: "sudo",
      grantId: (await grant(hub, boss, { machineId: box.id, userId: boss, osUser: "ops" })).grant.id,
    };
    await grant(hub, boss, { machineId: box.id, userId: boss, osUser: "apex-incus" });
    const pool = { machineId: box.id, openTo: "everyone", teamIds: [], perPerson: 3, maxDiskGb: 40 };
    await data(hub, boss, "spaces.setPool", pool, uuid());
    const settled = () => hub.service(SPACE_CONSOLE).settled();
    await settled();
    const undo = (args: object = { confirm: "box" }) =>
      op(hub, boss, "spaces.hostRun", { machineId: box.id, task: "undo", way: sudo, ...args }, uuid());
    expect((await undo()).body.err?.message).toContain("stop the container pool on box first");
    await data(
      hub,
      boss,
      "spaces.createContainer",
      { poolId: box.id, name: "one", target: { userId: boss }, diskGb: 20 },
      uuid(),
    );
    await settled();
    await data(hub, boss, "spaces.stopPool", { machineId: box.id }, uuid());
    expect((await undo()).body.err?.message).toContain("containers depend on this: one");
    const machines = async () =>
      (await data<SpaceDetail>(hub, boss, "spaces.detail", { spaceId: mine.id })).machines;
    const one = (await machines()).find((entry) => entry.name === "one");
    await data(hub, boss, "spaces.removeMachine", { machineId: one?.id }, uuid());
    expect((await undo({})).body.err?.message).toContain('type "box" to remove Incus');

    prep.detect = DETECTED.replace("manifest=", "manifest=begin incus,incus");
    const checked = await data<HostCheck>(hub, boss, "spaces.hostCheck", {
      machineId: box.id,
      task: "undo",
      way: sudo,
    });
    expect([checked.blockers, checked.steps.map((step) => step.id)]).toEqual([
      [],
      ["objects", "dockerRule", "account", "packages"],
    ]);
    expect((await undo()).body.ok).toBe(true);
    await settled();
    const after = (await machines())[0];
    expect(after?.job).toMatchObject({ task: "undo", state: "done", phase: "cleanup", error: null });
    expect([after?.grants.map((entry) => entry.osUser), after?.upkeep, after?.facts?.poolFree]).toEqual([
      ["ops"],
      null,
      null,
    ]);
    expect((await op(hub, boss, "spaces.setPool", pool, uuid())).body.err?.message).toContain(
      "Prepare box for containers first",
    );
  });

  test("admins make containers from a pool for a person or a team, and hosts with containers stay", async () => {
    const { hub, boss, commands, incus, images, vault } = await setup();
    const ayse = await person(hub, "ayse");
    const ayseOwn = await pinnedMachine(hub, ayse, (await personal(hub, ayse)).id, "laptop");
    const ayseGrant = (await grant(hub, ayse, { machineId: ayseOwn.id, userId: ayse, osUser: "ayse" })).grant;
    await data(hub, ayse, "accounts.addToken", { token: newToken() }, uuid());
    expect(vault.slots.get(ayseGrant.id)?.size).toBe(1);
    const mine = await personal(hub, boss);
    const host = await pinnedMachine(hub, boss, mine.id, "host");
    const hostGrant = (await grant(hub, boss, { machineId: host.id, userId: boss, osUser: "apex-incus" }))
      .grant;
    const seen = (await data<SpaceDetail>(hub, boss, "spaces.detail", { spaceId: mine.id })).machines[0];
    expect(seen?.grants[0]?.incus).toBe("6.0.4");
    expect(seen?.facts).toMatchObject({ cpus: 4, memTotal: 8000000000, poolFree: 11000000000 });
    expect(seen?.pool).toBeNull();
    const inspections = () => commands.filter((command) => command.includes("MemAvailable")).length;
    const before = inspections();
    await admin(hub, "admin.machines.refresh", { machineId: host.id });
    expect(inspections()).toBe(before + 1);
    expect(
      (await op(hub, ayse, "admin.machines.refresh", { machineId: host.id }, uuid())).body.err?.code,
    ).toBe("forbidden");

    const make = (name: string, target: object, diskGb = 20) =>
      op(hub, boss, "spaces.createContainer", { poolId: host.id, name, target, diskGb }, uuid());
    expect((await make("early", { userId: ayse })).body.err?.code).toBe("not_found");
    await data(
      hub,
      boss,
      "spaces.setPool",
      { machineId: host.id, openTo: "teams", teamIds: [], perPerson: 5, maxDiskGb: 100 },
      uuid(),
    );
    const targets = await data<{ people: { username: string }[] }>(hub, boss, "spaces.containerTargets", {});
    expect(targets.people.map((entry) => entry.username)).toEqual(["ayse", "boss"]);

    const made = await data<SpaceMachine>(
      hub,
      boss,
      "spaces.createContainer",
      {
        poolId: host.id,
        name: "ayse box",
        target: { userId: ayse },
        diskGb: 20,
      },
      uuid(),
    );
    expect([made.kind, made.state, made.hostMachine]).toEqual(["container", "creating", "host"]);
    await hub.service(SPACE_CONSOLE).settled();
    const ayseSpace = await personal(hub, ayse);
    const box = (
      await data<SpaceDetail>(hub, ayse, "spaces.detail", { spaceId: ayseSpace.id })
    ).machines.find((entry) => entry.name === "ayse box");
    expect(box).toMatchObject({
      name: "ayse box",
      kind: "container",
      state: "ready",
      hostName: "10.196.99.20",
      proxyJump: [],
      diskGb: 20,
      pool: null,
    });
    expect(box?.grants.map((entry) => [entry.username, entry.osUser, entry.claudeVersion])).toEqual([
      ["ayse", "dev", "2.1.337"],
    ]);
    expect(vault.slots.get(box?.grants[0]?.id ?? "")?.size ?? 0).toBe(0);
    expect(await data<SpaceDetail>(hub, ayse, "spaces.detail", { spaceId: ayseSpace.id })).toMatchObject({
      pools: [],
    });
    const launchAt = commands.findIndex(
      (command) => command.includes("incus launch") && !command.includes("incus publish"),
    );
    const launch = commands[launchAt] ?? "";
    const image = imageNames(hub.service(FLEET).hubId);
    expect(launch).toStartWith("apex-incus ");
    expect(launch).toContain("20GiB");
    expect(launch).toContain(`ah-${hub.service(FLEET).hubId}-`);
    expect(launch).toContain(`'${image.alias}'`);
    expect(launch).toEndWith(`'${incusNames(hub.service(FLEET).hubId).profile}'`);
    expect(commands[launchAt - 1]).toContain("incus publish");
    expect(commands[launchAt - 2]).toContain("incus network acl edit");
    expect(images.length).toBeGreaterThanOrEqual(2);
    expect(images.every((command) => command.includes(`'${image.alias}' '${image.prefix}'`))).toBe(true);
    expect((await op(hub, boss, "spaces.detail", { spaceId: ayseSpace.id })).body.err?.code).toBe(
      "not_found",
    );
    const hostView = (await data<SpaceDetail>(hub, boss, "spaces.detail", { spaceId: mine.id })).machines[0];
    expect(hostView?.containers.map((entry) => [entry.name, entry.spaceName, entry.state])).toEqual([
      ["ayse box", "ayse", "ready"],
    ]);

    const acme = await team(hub, boss, "Acme");
    const lab = await team(hub, ayse, "Lab");
    expect((await make("z", { spaceId: lab.id })).body.err?.code).toBe("not_found");
    expect((await make("shared", { spaceId: acme.id }, 30)).body.ok).toBe(true);
    await hub.service(SPACE_CONSOLE).settled();
    const shared = (await data<SpaceDetail>(hub, boss, "spaces.detail", { spaceId: acme.id })).machines[0];
    expect([shared?.state, shared?.grants.map((entry) => entry.username)]).toEqual(["ready", ["boss"]]);

    incus.failLaunch = true;
    expect((await make("broken", { userId: boss })).body.ok).toBe(true);
    await hub.service(SPACE_CONSOLE).settled();
    const broken = (await data<SpaceDetail>(hub, boss, "spaces.detail", { spaceId: mine.id })).machines.find(
      (entry) => entry.name === "broken",
    );
    expect(broken?.state).toBe("failed");
    expect(broken?.stateNote).toContain("not enough space");

    await admin(hub, "admin.people.setAdmin", { userId: ayse, admin: true });
    const keep = await op(hub, boss, "spaces.removeMachine", { machineId: host.id }, uuid());
    expect(keep.body.err?.code).toBe("conflict");
    const keepAccess = await op(hub, boss, "spaces.removeGrant", { grantId: hostGrant.id }, uuid());
    expect(keepAccess.body.err?.code).toBe("conflict");
    const blocked = await op(hub, ayse, "admin.people.delete", { userId: boss, confirm: "boss" }, uuid());
    expect(blocked.body.err?.code).toBe("conflict");

    await data(hub, ayse, "spaces.removeMachine", { machineId: ayseOwn.id }, uuid());
    await admin(hub, "admin.people.delete", { userId: ayse, confirm: "ayse" });
    const deletes = () =>
      commands.filter((command) => command.includes("incus delete -f") && !command.includes("incus launch"));
    expect(deletes()).toHaveLength(1);
    await data(hub, boss, "spaces.removeMachine", { machineId: shared?.id }, uuid());
    await data(hub, boss, "spaces.removeMachine", { machineId: broken?.id }, uuid());
    expect(deletes()).toHaveLength(3);
    await data(hub, boss, "spaces.removeGrant", { grantId: hostGrant.id }, uuid());
    expect(hub.service(FLEET).pool(host.id)).toBeNull();
    await data(hub, boss, "spaces.removeMachine", { machineId: host.id }, uuid());
    expect(
      hub
        .service(FLEET)
        .machines()
        .map((entry) => entry.name),
    ).toEqual([]);
  });

  test("admin rights are a flag on a person: admins pass them on, and the hub always keeps one", async () => {
    const { hub, boss } = await setup();
    const ayse = await person(hub, "ayse");
    expect((await op(hub, ayse, "admin.overview", {})).body.err?.code).toBe("forbidden");
    const made = await admin<{ admin: boolean }>(hub, "admin.people.setAdmin", { userId: ayse, admin: true });
    expect(made.admin).toBe(true);
    expect((await op(hub, ayse, "admin.overview", {})).body.ok).toBe(true);
    const listed = await admin<Overview>(hub, "admin.overview", {});
    expect(listed.people.map((entry) => [entry.username, entry.admin])).toEqual([
      ["ayse", true],
      ["boss", true],
    ]);
    await data(hub, ayse, "admin.people.setAdmin", { userId: boss, admin: false }, uuid());
    expect((await adminCall(hub, "admin.overview", {})).body.err?.code).toBe("forbidden");
    const last = await op(hub, ayse, "admin.people.setAdmin", { userId: ayse, admin: false }, uuid());
    expect(last.body.err?.code).toBe("conflict");
    const self = await op(hub, ayse, "admin.people.delete", { userId: ayse, confirm: "ayse" }, uuid());
    expect(self.body.err?.code).toBe("conflict");
    const ownLink = await op(hub, ayse, "admin.people.resetLink", { userId: ayse }, uuid());
    expect(ownLink.body.err?.code).toBe("conflict");
    await data(hub, ayse, "admin.people.setAdmin", { userId: boss, admin: true }, uuid());
    await data(hub, ayse, "admin.people.delete", { userId: boss, confirm: "boss" }, uuid());
    const lastOne = await op(hub, ayse, "admin.people.setAdmin", { userId: ayse, admin: false }, uuid());
    expect(lastOne.body.err?.code).toBe("conflict");
    expect(hub.service(USERS).adminCount()).toBe(1);
  });

  test("grants check claude; personal machines get token copies, team machines do not; sharing asks first", async () => {
    const { hub, vault } = await setup();
    const ayse = await person(hub, "ayse");
    const mert = await person(hub, "mert");
    const own = await personal(hub, ayse);
    const one = await pinnedMachine(hub, ayse, own.id, "dev box");
    const two = await pinnedMachine(hub, ayse, own.id, "build");
    const first = await grant(hub, ayse, { machineId: one.id, userId: ayse, osUser: "dev" });
    expect(first.grant.claudeVersion).toBe("2.1.337");
    const token = newToken();
    const account = await data<{ id: string }>(hub, ayse, "accounts.addToken", { token }, uuid());
    const second = await grant(hub, ayse, { machineId: two.id, userId: ayse, osUser: "dev" });
    expect(second.copies.copied).toBe(1);
    expect(vault.slots.get(second.grant.id)?.get(account.id)).toBe(token);
    const stranger = await op(
      hub,
      ayse,
      "spaces.addGrant",
      { machineId: one.id, userId: mert, osUser: "mert" },
      uuid(),
    );
    expect(stranger.body.err?.code).toBe("not_found");

    const acme = await data<SpaceSummary>(hub, ayse, "spaces.createTeam", { name: "Acme" }, uuid());
    await data(hub, ayse, "spaces.invite", { spaceId: acme.id, username: "mert" }, uuid());
    const lab = await pinnedMachine(hub, ayse, acme.id, "lab");
    const early = await op(
      hub,
      ayse,
      "spaces.addGrant",
      { machineId: lab.id, userId: mert, osUser: "mert" },
      uuid(),
    );
    expect(early.body.err?.code).toBe("not_found");
    const invited = (await data<SpaceSummary[]>(hub, mert, "spaces.list", {})).find(
      (space) => space.id === acme.id,
    );
    expect(invited).toMatchObject({ status: "invited", invitedBy: "ayse" });
    const peek = await data<SpaceDetail>(hub, mert, "spaces.detail", { spaceId: acme.id });
    expect(peek).toMatchObject({ canManage: false, publicKey: null, members: [], machines: [] });
    await data(hub, mert, "spaces.respond", { spaceId: acme.id, accept: true }, uuid());
    const mertOwn = await personal(hub, mert);
    const mertBox = await pinnedMachine(hub, mert, mertOwn.id, "laptop");
    await grant(hub, mert, { machineId: mertBox.id, userId: mert, osUser: "mert" });
    const mertAccount = await data<{ id: string }>(
      hub,
      mert,
      "accounts.addToken",
      { token: newToken() },
      uuid(),
    );
    const onTeam = await grant(hub, ayse, { machineId: lab.id, userId: mert, osUser: "mert" });
    expect(onTeam.copies.copied).toBe(0);
    expect(vault.slots.get(onTeam.grant.id)?.has(mertAccount.id) ?? false).toBe(false);
    await data(
      hub,
      mert,
      "accounts.setCopies",
      { accountId: mertAccount.id, grantIds: [onTeam.grant.id] },
      uuid(),
    );
    expect(vault.slots.get(onTeam.grant.id)?.has(mertAccount.id)).toBe(true);

    const shared = await op(
      hub,
      ayse,
      "spaces.addGrant",
      { machineId: lab.id, userId: ayse, osUser: "mert" },
      uuid(),
    );
    expect(shared.body.err?.message).toContain("read each other's files");
    await grant(hub, ayse, { machineId: lab.id, userId: ayse, osUser: "mert", confirmShared: true });
    const detail = await data<SpaceDetail>(hub, ayse, "spaces.detail", { spaceId: acme.id });
    expect(detail.machines.find((entry) => entry.id === lab.id)?.grants.map((entry) => entry.shared)).toEqual(
      [true, true],
    );
    const twice = await op(
      hub,
      ayse,
      "spaces.addGrant",
      { machineId: lab.id, userId: mert, osUser: "mert" },
      uuid(),
    );
    expect(twice.body.err?.code).toBe("conflict");

    await admin(hub, "admin.machines.markHubHost", { machineId: lab.id, isHubHost: true });
    const hubHost = await op(
      hub,
      ayse,
      "spaces.addGrant",
      { machineId: lab.id, userId: mert, osUser: "ci" },
      uuid(),
    );
    expect(hubHost.body.err?.message).toContain('type "lab"');
    await grant(hub, ayse, { machineId: lab.id, userId: mert, osUser: "ci", confirmHubHost: "lab" });
  });

  test("members see only their own access; only managers change the team; the last owner cannot leave", async () => {
    const { hub } = await setup();
    const ayse = await person(hub, "ayse");
    const mert = await person(hub, "mert");
    const deniz = await person(hub, "deniz");
    const acme = await team(hub, ayse, "Acme", [mert, deniz]);
    const lab = await pinnedMachine(hub, ayse, acme.id, "lab");
    const ci = await pinnedMachine(hub, ayse, acme.id, "ci");
    await grant(hub, ayse, { machineId: lab.id, userId: mert, osUser: "mert" });
    await grant(hub, ayse, { machineId: lab.id, userId: deniz, osUser: "deniz" });
    await grant(hub, ayse, { machineId: ci.id, userId: deniz, osUser: "deniz" });

    const seen = await data<SpaceDetail>(hub, mert, "spaces.detail", { spaceId: acme.id });
    expect(seen.canManage).toBe(false);
    expect(seen.publicKey).toBeNull();
    expect(seen.members.map((member) => member.username)).toEqual(["ayse", "mert", "deniz"]);
    expect(
      seen.machines.map((machine) => [machine.name, machine.grants.map((each) => each.username)]),
    ).toEqual([["lab", ["mert"]]]);
    for (const [name, args] of [
      ["spaces.addMachine", { spaceId: acme.id, name: "x", hostName: "10.0.0.1" }],
      ["spaces.invite", { spaceId: acme.id, username: "deniz" }],
      ["spaces.removeMachine", { machineId: lab.id }],
      ["spaces.setRole", { spaceId: acme.id, userId: deniz, role: "admin" }],
      ["spaces.rename", { spaceId: acme.id, name: "Mine" }],
    ] as const) {
      expect({ name, code: (await op(hub, mert, name, args, uuid())).body.err?.code }).toEqual({
        name,
        code: "forbidden",
      });
    }
    expect((await op(hub, ayse, "spaces.leave", { spaceId: acme.id }, uuid())).body.err?.code).toBe(
      "conflict",
    );
    await data(hub, ayse, "spaces.setRole", { spaceId: acme.id, userId: mert, role: "admin" }, uuid());
    const promoted = await data<SpaceDetail>(hub, mert, "spaces.detail", { spaceId: acme.id });
    expect(promoted.canManage).toBe(true);
    expect(promoted.machines.map((machine) => machine.name)).toEqual(["ci", "lab"]);
    const ownerOnly = await op(
      hub,
      mert,
      "spaces.setRole",
      { spaceId: acme.id, userId: deniz, role: "admin" },
      uuid(),
    );
    expect(ownerOnly.body.err?.code).toBe("forbidden");
    const notOwner = await op(hub, mert, "spaces.removeMember", { spaceId: acme.id, userId: ayse }, uuid());
    expect(notOwner.body.err?.code).toBe("forbidden");
    await data(hub, ayse, "spaces.setRole", { spaceId: acme.id, userId: mert, role: "owner" }, uuid());
    await data(hub, ayse, "spaces.leave", { spaceId: acme.id }, uuid());
    expect((await data<SpaceSummary[]>(hub, ayse, "spaces.list", {})).map((space) => space.kind)).toEqual([
      "personal",
    ]);

    await data(hub, mert, "spaces.invite", { spaceId: acme.id, username: "ayse" }, uuid());
    expect(await data(hub, ayse, "spaces.respond", { spaceId: acme.id, accept: false }, uuid())).toBeNull();
    const gone = await op(hub, ayse, "spaces.respond", { spaceId: acme.id, accept: true }, uuid());
    expect(gone.body.err?.code).toBe("not_found");
  });

  test("removing access stops working sessions only with the typed name and keeps them as read-only history", async () => {
    const { w, hub, vault } = await setup();
    const ayse = await person(hub, "ayse");
    const own = await personal(hub, ayse);
    const machine = await pinnedMachine(hub, ayse, own.id, "dev box");
    const added = (await grant(hub, ayse, { machineId: machine.id, userId: ayse, osUser: "dev" })).grant.id;
    const account = await data<{ id: string }>(hub, ayse, "accounts.addToken", { token: newToken() }, uuid());
    const session = await data<SessionView>(
      hub,
      ayse,
      "sessions.create",
      { grantId: added, cwd: "~" },
      uuid(),
    );
    expect(session.spaceId).toBe(own.id);
    await data(hub, ayse, "sessions.send", { sessionId: session.id, text: "slow 400" }, uuid());
    await until(
      async () =>
        (await data<SessionView>(hub, ayse, "sessions.get", { sessionId: session.id })).state?.status ===
        "busy",
      "busy",
    );

    const preview = await data<{ busy: number; people: { username: string; busy: number }[] }>(
      hub,
      ayse,
      "spaces.preview",
      { grantId: added },
    );
    expect(preview).toMatchObject({ busy: 1, people: [{ username: "ayse", busy: 1 }] });
    expect(JSON.stringify(preview)).not.toContain(session.id);
    const refused = await op(hub, ayse, "spaces.removeGrant", { grantId: added }, uuid());
    expect(refused.body.err?.code).toBe("conflict");
    w.machine.unreachable = true;
    vault.offline.add(added);
    const removed = await data<{ leftovers: string[] }>(
      hub,
      ayse,
      "spaces.removeGrant",
      { grantId: added, confirm: "dev box" },
      uuid(),
    );
    expect(removed.leftovers).toEqual(["dev box"]);
    vault.offline.delete(added);

    const after = await data<SessionView & { readOnly: boolean }>(hub, ayse, "sessions.get", {
      sessionId: session.id,
    });
    expect(after.readOnly).toBe(true);
    expect(after.state?.status).toBe("stopped");
    expect((await window(hub, ayse, session.id)).items.some((item) => item.kind === "user_input")).toBe(true);
    const blocked = await op(hub, ayse, "sessions.send", { sessionId: session.id, text: "say yine" }, uuid());
    expect(blocked.body.err?.code).toBe("forbidden");
    expect(vault.slots.get(added)?.has(account.id)).toBe(true);
    expect((await data<unknown[]>(hub, ayse, "sessions.grants", {})).length).toBe(0);
    const lost = hub.db
      .query<{ state: string; reason: string }, [string]>(
        "SELECT state, reason FROM runs WHERE session_id = ?",
      )
      .get(session.id);
    expect(lost).toEqual({ state: "lost", reason: "abandoned" });

    await data(hub, ayse, "spaces.removeMachine", { machineId: machine.id }, uuid());
    const again = await data<SpaceMachine>(
      hub,
      ayse,
      "spaces.addMachine",
      { spaceId: own.id, name: "dev box", hostName: "10.0.0.11" },
      uuid(),
    );
    expect(again.id).not.toBe(machine.id);
    const kept = await data<{ machineName: string }>(hub, ayse, "sessions.get", { sessionId: session.id });
    expect(kept.machineName).toBe("dev box");
  });

  test("removing a member or deleting a team ends their access but keeps their sessions read-only", async () => {
    const { hub } = await setup();
    const ayse = await person(hub, "ayse");
    const mert = await person(hub, "mert");
    const acme = await team(hub, ayse, "Acme", [mert]);
    const lab = await pinnedMachine(hub, ayse, acme.id, "lab");
    const access = (await grant(hub, ayse, { machineId: lab.id, userId: mert, osUser: "mert" })).grant.id;
    const session = await data<SessionView>(
      hub,
      mert,
      "sessions.create",
      { grantId: access, cwd: "~" },
      uuid(),
    );
    expect(session.spaceId).toBe(acme.id);
    await data(hub, ayse, "spaces.removeMember", { spaceId: acme.id, userId: mert }, uuid());
    expect((await data<SessionView>(hub, mert, "sessions.get", { sessionId: session.id })).readOnly).toBe(
      true,
    );
    expect((await data<SpaceSummary[]>(hub, mert, "spaces.list", {})).map((space) => space.kind)).toEqual([
      "personal",
    ]);
    expect((await op(hub, mert, "spaces.detail", { spaceId: acme.id })).body.err?.code).toBe("not_found");

    const wrong = await op(hub, ayse, "spaces.deleteTeam", { spaceId: acme.id, confirm: "acme" }, uuid());
    expect(wrong.body.err?.code).toBe("conflict");
    await data(hub, ayse, "spaces.deleteTeam", { spaceId: acme.id, confirm: "Acme" }, uuid());
    expect((await data<SpaceSummary[]>(hub, ayse, "spaces.list", {})).map((space) => space.kind)).toEqual([
      "personal",
    ]);
    expect(hub.service(FLEET).machine(lab.id)).toBeNull();

    const other = await team(hub, ayse, "Other");
    await admin(hub, "admin.teams.delete", { spaceId: other.id, confirm: "Other" });
    expect(
      (await admin<Overview>(hub, "admin.overview", {})).spaces.map((entry) => entry.space.name),
    ).toEqual(["ayse", "boss", "mert"]);
  });

  test("people get one-time links, and deleting a person passes their teams on and leaves nothing of them", async () => {
    const { hub, vault } = await setup();
    const fleet = hub.service(FLEET);
    hub.service(ACCOUNTS).setVaultFactory((grantId, purpose) => {
      const found = fleet.grant(grantId);
      if (found === null || fleet.machine(found.machineId) === null) {
        throw new Error("the machine is gone");
      }
      return vault.port(grantId, purpose);
    });
    const created = await admin<{ person: { id: string; hasPassword: boolean }; link: string }>(
      hub,
      "admin.people.create",
      { username: "ayse", displayName: "Ayşe", locale: "tr" },
    );
    expect(created.person.hasPassword).toBe(false);
    expect(hub.service(AUTH).linkInfo(created.link)).toMatchObject({ username: "ayse", purpose: "setup" });
    const ayse = created.person.id;
    const mert = await person(hub, "mert");
    const settings = hub.service(SETTINGS);
    expect(settings.get(ayse).language).toBe("tr");
    expect(settings.get(mert).language).toBe("system");
    await data(hub, ayse, "identity.changeSettings", { language: "en" }, uuid());
    expect(settings.get(ayse).language).toBe("en");
    const own = await personal(hub, ayse);
    const machine = await pinnedMachine(hub, ayse, own.id, "dev box");
    const access = (await grant(hub, ayse, { machineId: machine.id, userId: ayse, osUser: "dev" })).grant.id;
    const kept = await team(hub, ayse, "Kept", [mert]);
    const keptBox = await pinnedMachine(hub, ayse, kept.id, "kept box");
    const solo = await team(hub, ayse, "Solo");
    await pinnedMachine(hub, ayse, solo.id, "solo box");

    const signed = await hub.service(AUTH).useLink(created.link, "uzun-bir-parola-42", null);
    expect(hub.service(AUTH).principal(signed.token)).toEqual({ realm: "user", id: ayse });
    const reset = await admin<{ link: string }>(hub, "admin.people.resetLink", { userId: ayse });
    expect(hub.service(AUTH).principal(signed.token)).toBeNull();
    expect(hub.service(AUTH).linkInfo(reset.link)?.purpose).toBe("reset");
    expect(hub.service(AUTH).linkInfo(created.link)).toBeNull();

    const token = newToken();
    const account = await data<{ id: string }>(hub, ayse, "accounts.addToken", { token }, uuid());
    const session = await data<SessionView>(
      hub,
      ayse,
      "sessions.create",
      { grantId: access, cwd: "~" },
      uuid(),
    );
    await data(hub, ayse, "sessions.send", { sessionId: session.id, text: "say son" }, uuid());
    await until(async () => textsOf((await window(hub, ayse, session.id)).items).includes("son"), "reply");

    const wrong = await adminCall(hub, "admin.people.delete", { userId: ayse, confirm: "Ayse" }, uuid());
    expect(wrong.body.err?.code).toBe("conflict");
    await admin(hub, "admin.people.delete", { userId: ayse, confirm: "ayse" });

    const spaces = await data<SpaceSummary[]>(hub, mert, "spaces.list", {});
    expect(spaces.map((space) => [space.name, space.role])).toEqual([
      ["mert", "owner"],
      ["Kept", "owner"],
    ]);
    expect(hub.service(FLEET).machine(keptBox.id)).not.toBeNull();
    const tables = hub.db
      .query<{ name: string }, []>(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT IN ('admin_log', '_migrations')",
      )
      .all()
      .map((row) => row.name);
    for (const table of tables) {
      const rows = JSON.stringify(hub.db.query(`SELECT * FROM "${table}"`).all());
      for (const id of [ayse, own.id, access, account.id, session.id]) {
        expect({ table, found: rows.includes(id) }).toEqual({ table, found: false });
      }
    }
    expect(vault.slots.get(access)?.has(account.id) ?? false).toBe(false);
    const overview = await admin<Overview>(hub, "admin.overview", {});
    expect(overview.people.map((entry) => [entry.username, entry.teams])).toEqual([
      ["boss", 0],
      ["mert", 1],
    ]);
    expect(overview.spaces.map((entry) => entry.space.name)).toEqual(["boss", "mert", "Kept"]);
    const log = JSON.stringify(await admin(hub, "admin.log.list", {}));
    expect(log).not.toContain(created.link);
    expect(log).not.toContain(reset.link);
    expect(log).not.toContain(token);
  });

  test("removal locks the access before it stops runs", async () => {
    const { w, hub } = await setup();
    const ayse = await person(hub, "ayse");
    const own = await personal(hub, ayse);
    const machine = await pinnedMachine(hub, ayse, own.id, "dev box");
    const access = (await grant(hub, ayse, { machineId: machine.id, userId: ayse, osUser: "dev" })).grant.id;
    const session = await data<SessionView>(
      hub,
      ayse,
      "sessions.create",
      { grantId: access, cwd: "~" },
      uuid(),
    );
    await data(hub, ayse, "sessions.send", { sessionId: session.id, text: "say bir" }, uuid());
    await until(async () => textsOf((await window(hub, ayse, session.id)).items).includes("bir"), "reply");
    w.machine.stopDelayMs = 300;
    const removing = admin(hub, "admin.grants.remove", { grantId: access });
    await Bun.sleep(100);
    expect(hub.service(FLEET).grant(access)?.removedAt).not.toBeNull();
    const refused = await op(hub, ayse, "sessions.send", { sessionId: session.id, text: "say iki" }, uuid());
    expect(refused.body.err?.code).toBe("forbidden");
    const fresh = await op(hub, ayse, "sessions.create", { grantId: access, cwd: "~" }, uuid());
    expect(fresh.body.err?.code).toBe("not_found");
    await removing;
    expect(w.machine.runs.size).toBe(1);
  });

  test("a grant whose first connection failed recovers on the next check", async () => {
    const { hub } = await setup();
    const ayse = await person(hub, "ayse");
    const own = await personal(hub, ayse);
    const machine = await pinnedMachine(hub, ayse, own.id, "dev box");
    let made = 0;
    hub.service(FLEET).setConnector(() => {
      made += 1;
      const broken = made <= 2;
      let state: "ready" | "failed" = "ready";
      const transport = stubTransport({
        exec: async () => {
          if (broken) {
            state = "failed";
            throw new SshError("auth_failed", "key not accepted");
          }
          return { code: 0, signal: null, lost: false, stdout: "2.1.400 (Claude Code)\n", stderr: "" };
        },
      });
      Object.defineProperty(transport, "state", { get: () => state });
      return transport;
    });
    const added = await grant(hub, ayse, { machineId: machine.id, userId: ayse, osUser: "dev" });
    expect(added.grant.claudeVersion).toBeNull();
    const checked = await data<{ claudeVersion: string | null }>(
      hub,
      ayse,
      "spaces.checkGrant",
      { grantId: added.grant.id },
      uuid(),
    );
    expect(checked.claudeVersion).toBe("2.1.400");
    expect(made).toBe(4);
  });
});
