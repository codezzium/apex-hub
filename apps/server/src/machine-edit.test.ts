import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { SshError } from "@apex-hub/machine-ssh";
import { stubTransport } from "@apex-hub/machine-ssh/testing";
import type { MachineEdited, SessionSummary, SpaceDetail, SpaceMachine } from "@apex-hub/protocol";
import { FLEET } from "@apex-hub/server-fleet";
import { SPACES, USERS } from "@apex-hub/server-identity";
import type { Hub } from "./compose";
import { boot, cleanup, data, op, uuid, world } from "./test-support";

afterEach(cleanup);

const HOME = "SHA256:the-first-computer";
const OTHER = "SHA256:another-computer";
const GATE = "SHA256:the-jump-server";

const field = (block: string, name: string): string | undefined =>
  new RegExp(`^  ${name} (.+)$`, "m").exec(block)?.[1];

async function setup() {
  const w = await world();
  const hub = await boot(w);
  const fleet = hub.service(FLEET);
  const users = hub.service(USERS);
  const ayse = users.create({ username: "ayse" }).id;
  const mert = users.create({ username: "mert" }).id;
  const space = hub.service(SPACES).personal(ayse);
  const network = new Map([
    ["10.0.0.5:22", HOME],
    ["gate.example.com:22", GATE],
  ]);
  const refusing = new Set<string>();
  const dialled: string[] = [];
  let closed = 0;
  fleet.setConnector(({ alias, configPath, pins }) => {
    const dial = async (): Promise<void> => {
      const config = await readFile(configPath, "utf8");
      const block = config.split(/^(?=Host )/m).find((entry) => entry.startsWith(`Host ${alias}\n`)) ?? "";
      const own = { alias, name: field(block, "HostName") ?? "?", port: Number(field(block, "Port") ?? 22) };
      const hops = (field(block, "ProxyJump") ?? "")
        .split(",")
        .filter((hop) => hop !== "")
        .map((hop) => {
          const [name = "", port = "22"] = hop.slice(hop.indexOf("@") + 1).split(":");
          return { alias: hop, name, port: Number(port) };
        });
      for (const hop of [...hops, own]) {
        const at = `${hop.name}:${hop.port}`;
        dialled.push(at);
        const fingerprint = network.get(at);
        if (fingerprint === undefined) {
          throw new SshError("unreachable", "nothing there", { hop });
        }
        const pinned = pins(hop);
        if (!pinned.some((pin) => pin.fingerprint === fingerprint)) {
          throw new SshError(pinned.length === 0 ? "host_key_unknown" : "host_key_mismatch", "not pinned", {
            hop,
            presented: { type: "ssh-ed25519", fingerprint, key: `key of ${fingerprint}` },
          });
        }
        if (refusing.has(at)) {
          throw new SshError("auth_failed", "permission denied", { hop });
        }
      }
    };
    return stubTransport({
      connect: dial,
      close: async () => {
        closed += 1;
      },
      exec: async () => {
        await dial();
        return { code: 0, signal: null, lost: false, stdout: "2.1.337 (Claude Code)\n", stderr: "" };
      },
    });
  });
  const machine = await data<SpaceMachine>(
    hub,
    ayse,
    "spaces.addMachine",
    { spaceId: space.id, name: "home", hostName: "10.0.0.5", proxyJump: ["ops@gate.example.com"] },
    uuid(),
  );
  for (const fingerprint of [GATE, HOME]) {
    await data(hub, ayse, "spaces.pinHostKey", { machineId: machine.id, user: "dev", fingerprint }, uuid());
  }
  const { id: grantId } = fleet.addGrant({ userId: ayse, machineId: machine.id, osUser: "dev" });
  await data(hub, ayse, "spaces.checkGrant", { grantId }, uuid());
  dialled.length = 0;
  const edit = (args: object, by = ayse) =>
    op(hub, by, "spaces.editMachine", { machineId: machine.id, ...args }, uuid());
  const edited = async (args: object): Promise<MachineEdited> => {
    const result = await edit(args);
    expect(result.body.err).toBeUndefined();
    return result.body.data as MachineEdited;
  };
  const files = async (): Promise<Record<string, string>> => {
    const ssh = fleet.sshDir;
    const names = (await readdir(ssh)).filter((name) => name !== "hosts" && name !== "spaces");
    const hosts = await readdir(join(ssh, "hosts"));
    return Object.fromEntries(
      await Promise.all(
        [...names, ...hosts.map((name) => `hosts/${name}`)]
          .sort()
          .map(async (name) => [name, await readFile(join(ssh, name), "utf8")]),
      ),
    );
  };
  return {
    hub,
    fleet,
    ayse,
    mert,
    space,
    machine,
    grantId,
    network,
    refusing,
    dialled,
    edit,
    edited,
    files,
    closes: () => closed,
  };
}

const shown = async (hub: Hub, userId: string, spaceId: string): Promise<SpaceMachine | undefined> =>
  (await data<SpaceDetail>(hub, userId, "spaces.detail", { spaceId })).machines[0];

describe("editing a machine", () => {
  test("a new name shows everywhere and nothing is dialled for it", async () => {
    const { hub, ayse, mert, space, grantId, dialled, edit, edited, closes } = await setup();
    const session = await data<SessionSummary>(hub, ayse, "sessions.create", { grantId, cwd: "~" }, uuid());
    const other = { spaceId: space.id, name: "Office", hostName: "10.0.0.7" };
    await data(hub, ayse, "spaces.addMachine", other, uuid());
    const before = closes();
    expect(await edited({ name: "Ev bilgisayarı" })).toMatchObject({
      machine: { name: "Ev bilgisayarı", hostName: "10.0.0.5", proxyJump: ["ops@gate.example.com"] },
      unreached: null,
      otherComputer: false,
    });
    expect((await shown(hub, ayse, space.id))?.name).toBe("Ev bilgisayarı");
    const list = await data<SessionSummary[]>(hub, ayse, "sessions.list", {});
    expect(list.find((entry) => entry.id === session.id)?.machineName).toBe("Ev bilgisayarı");
    expect((await edited({ name: "EV BİLGİSAYARI" })).machine.name).toBe("EV BİLGİSAYARI");
    expect([dialled, closes()]).toEqual([[], before]);

    expect((await edit({ name: "office" })).body.err?.detail?.problem).toBe("machine_name_taken");
    expect((await edit({ name: "-x" })).body.err?.detail?.problem).toBe("bad_machine_name");
    expect((await edit({ name: "mine" }, mert)).body.err?.code).toBe("not_found");
    expect((await shown(hub, ayse, space.id))?.name).toBe("EV BİLGİSAYARI");
  });

  test("leaving out the jump server asks nothing, because the machine is the same", async () => {
    const { hub, ayse, space, machine, dialled, edited, files, closes } = await setup();
    const before = closes();
    const address = { user: "dev", hostName: "10.0.0.5" };
    expect(await edited({ address })).toMatchObject({ unreached: null, machine: { proxyJump: [] } });
    expect(dialled).toEqual(["10.0.0.5:22"]);
    expect(closes()).toBeGreaterThan(before + 1);
    const now = await files();
    const alias = machine.id.toLowerCase();
    expect(Object.keys(now)).toEqual(["config", `hosts/${alias}.conf`]);
    expect(now.config).toBe(now[`hosts/${alias}.conf`] ?? "");
    expect(now.config).not.toContain("ProxyJump");
    expect(await shown(hub, ayse, space.id)).toMatchObject({ hostName: "10.0.0.5", proxyJump: [] });

    dialled.length = 0;
    await edited({ address });
    expect(dialled).toEqual([]);
  });

  test("the same computer at a new address needs no question; its new jump server does", async () => {
    const { network, edited, files } = await setup();
    network.set("home.example.com:2299", HOME);
    network.set("door.example.com:22", "SHA256:door");
    const before = await files();
    const address = {
      user: "dev",
      hostName: "home.example.com",
      port: 2299,
      proxyJump: ["ops@door.example.com"],
    };
    expect(await edited({ address })).toMatchObject({
      unreached: { state: "host_key", hopName: "door.example.com", jump: true },
      otherComputer: false,
      machine: { hostName: "10.0.0.5" },
    });
    expect(await files()).toEqual(before);
    expect(await edited({ address, trusted: ["SHA256:door"], name: "away" })).toMatchObject({
      unreached: null,
      machine: {
        name: "away",
        hostName: "home.example.com",
        port: 2299,
        proxyJump: ["ops@door.example.com"],
      },
    });
  });

  test("another computer at the new address is told before anything changes, and its look starts over", async () => {
    const { hub, fleet, ayse, space, machine, grantId, network, edited, files } = await setup();
    network.set("10.0.0.9:22", OTHER);
    const before = await files();
    const address = { user: "dev", hostName: "10.0.0.9" };
    expect(await edited({ address, name: "new name" })).toMatchObject({
      unreached: { state: "host_key", hopName: "10.0.0.9", presented: { fingerprint: OTHER } },
      otherComputer: true,
      machine: { name: "home", hostName: "10.0.0.5" },
    });
    expect(await files()).toEqual(before);
    expect(fleet.grant(grantId)?.checkedAt).not.toBeNull();

    expect(await edited({ address, trusted: [OTHER] })).toMatchObject({ unreached: null });
    expect((await shown(hub, ayse, space.id))?.hostName).toBe("10.0.0.9");
    expect(fleet.grant(grantId)?.checkedAt).toBeNull();
    expect(await fleet.probe(machine.id, "dev")).toEqual({ state: "ok" });
    network.set("10.0.0.9:22", HOME);
    expect(await fleet.probe(machine.id, "dev")).toMatchObject({ state: "host_key_changed" });
  });

  test("an address that does not work leaves the old one, also when the last step fails", async () => {
    const { hub, fleet, ayse, space, network, refusing, edit, edited, files } = await setup();
    const before = await files();
    expect(
      await edited({ name: "x", address: { user: "dev", hostName: "10.0.0.5", port: 2222 } }),
    ).toMatchObject({
      unreached: { state: "unreachable" },
      machine: { name: "home", port: null },
    });
    for (const [bad, problem] of [
      [{ user: "dev", hostName: "10.0.0.1 -oProxyCommand=x" }, "bad_host"],
      [{ user: "dev", hostName: "m_01abc" }, "address_is_hub_machine"],
      [{ user: "dev", hostName: "10.0.0.5", proxyJump: ["ops@m_01abc"] }, "jump_is_hub_machine"],
      [{ user: "dev", hostName: "10.0.0.5", proxyJump: ["apex-incus@gate"] }, "incus_user_jump"],
    ] as const) {
      expect((await edit({ address: bad })).body.err?.detail?.problem).toBe(problem);
    }
    network.set("10.0.0.6:22", HOME);
    const broken = spyOn(fleet, "pinHostKey").mockImplementation(() => {
      throw new Error("the disk is full");
    });
    expect((await edit({ address: { user: "dev", hostName: "10.0.0.6" } })).body.ok).toBe(false);
    broken.mockRestore();
    expect(await files()).toEqual(before);
    expect(await shown(hub, ayse, space.id)).toMatchObject({
      name: "home",
      hostName: "10.0.0.5",
      port: null,
    });

    refusing.add("10.0.0.6:22");
    for (let turn = 0; turn < 4; turn++) {
      const refused = await edited({ address: { user: "dev", hostName: "10.0.0.6" } });
      expect(refused.unreached?.state).toBe("auth_failed");
    }
    const rest = await edit({ address: { user: "dev", hostName: "10.0.0.6" } });
    expect(rest.body.err?.detail?.problem).toBe("probe_rest");
    expect(await files()).toEqual(before);
  });

  test("the containers of a machine are reached through its new address, and theirs cannot be typed", async () => {
    const { hub, fleet, ayse, space, network, machine, grantId, edited, files } = await setup();
    const box = await fleet.addContainer({
      spaceId: space.id,
      name: "box",
      hostGrantId: grantId,
      diskGb: 10,
    });
    await fleet.finishContainer(box.id, "10.196.99.20", {
      type: "ssh-ed25519",
      fingerprint: "SHA256:box",
      key: "k",
    });
    const conf = `hosts/${box.sshAlias}.conf`;
    expect((await files())[conf]).toContain("  ProxyJump ops@gate.example.com,dev@10.0.0.5\n");
    network.set("10.0.0.6:2200", HOME);
    await edited({ address: { user: "dev", hostName: "10.0.0.6", port: 2200 } });
    const now = await files();
    expect(now[conf]).toContain("  HostName 10.196.99.20\n");
    expect(now[conf]).toContain("  ProxyJump dev@10.0.0.6:2200\n");
    expect(now.config).toContain(now[conf] ?? "?");
    expect(fleet.machine(box.id)?.proxyJump).toEqual(["dev@10.0.0.6:2200"]);
    network.set("10.196.99.20:22", "SHA256:box");
    expect(await fleet.probe(box.id, "dev")).toEqual({ state: "ok" });

    const own = { machineId: box.id, address: { user: "dev", hostName: "10.196.99.21" } };
    expect((await op(hub, ayse, "spaces.editMachine", own, uuid())).body.ok).toBe(false);
    const named = { machineId: box.id, name: "kutu" };
    expect((await op(hub, ayse, "spaces.editMachine", named, uuid())).body.ok).toBe(true);
    expect(fleet.machines(space.id).map((entry) => entry.name)).toEqual(["home", "kutu"]);
    expect(machine.id).not.toBe(box.id);
  });
});
