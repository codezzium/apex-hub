import { afterEach, describe, expect, test } from "bun:test";
import { type HopRef, SshError, type Transport } from "@apex-hub/machine-ssh";
import { stubTransport } from "@apex-hub/machine-ssh/testing";
import type { ErrorDetail, ProbeResult, SpaceGrant, SpaceMachine } from "@apex-hub/protocol";
import { FLEET } from "@apex-hub/server-fleet";
import { SPACES } from "@apex-hub/server-identity";
import { boot, cleanup, data, op, people, uuid, world } from "./test-support";

afterEach(cleanup);

const keyOf = (name: string) => ({ type: "ssh-ed25519", fingerprint: `SHA256:${name}`, key: name });

async function machineWorld() {
  const w = await world();
  const hub = await boot(w);
  const { ayse } = await people(hub);
  const box = { key: "first", away: false, version: "2.1.346 (Claude Code)\n", exit: 0 };
  const fleet = hub.service(FLEET);
  fleet.setConnector(({ alias, user, pins }): Transport => {
    const hop: HopRef = { alias, name: "atolye.ev", port: 22 };
    const meet = async (): Promise<void> => {
      if (box.away) {
        throw new SshError("unreachable", "cannot reach atolye.ev: connect ECONNREFUSED", {
          hop,
          user,
          cause: Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }),
        });
      }
      const known = pins(hop).map((pin) => pin.fingerprint);
      if (!known.includes(`SHA256:${box.key}`)) {
        throw new SshError(known.length === 0 ? "host_key_unknown" : "host_key_mismatch", "another key", {
          hop,
          user,
          presented: keyOf(box.key),
        });
      }
    };
    return stubTransport({
      connect: meet,
      exec: async (command) => {
        await meet();
        return command.includes("--version")
          ? { code: box.exit, signal: null, lost: false, stdout: box.version, stderr: "" }
          : { code: 1, signal: null, lost: false, stdout: "", stderr: "" };
      },
    });
  });
  const machine = await data<SpaceMachine>(
    hub,
    ayse.id,
    "spaces.addMachine",
    { spaceId: hub.service(SPACES).personal(ayse.id).id, name: "Atölye", hostName: "atolye.ev" },
    uuid(),
  );
  const target = { machineId: machine.id, user: "dev" };
  const probe = () => data<ProbeResult>(hub, ayse.id, "spaces.checkMachine", target);
  const pin = (name: string) =>
    data<ProbeResult>(
      hub,
      ayse.id,
      "spaces.pinHostKey",
      { ...target, fingerprint: `SHA256:${name}` },
      uuid(),
    );
  const refused = async (name: string, args: object): Promise<ErrorDetail | undefined> =>
    (await op(hub, ayse.id, name, args, uuid())).body.err?.detail;
  const access = async (): Promise<SpaceGrant> =>
    (
      await data<{ grant: SpaceGrant }>(
        hub,
        ayse.id,
        "spaces.addGrant",
        { machineId: machine.id, userId: ayse.id, osUser: "dev" },
        uuid(),
      )
    ).grant;
  const check = (grantId: string) => data<SpaceGrant>(hub, ayse.id, "spaces.checkGrant", { grantId }, uuid());
  return { hub, ayse, box, machine, probe, pin, refused, access, check };
}

describe("a machine tells what is wrong with it", () => {
  test("a new host key can be trusted in place of the old one, but only the key that was shown", async () => {
    const { box, machine, probe, pin, refused } = await machineWorld();
    expect(await probe()).toMatchObject({ state: "host_key", jump: false });
    expect((await pin("first")).state).toBe("ok");
    box.key = "second";
    expect((await probe()).state).toBe("host_key_changed");
    expect(
      await refused("spaces.pinHostKey", { machineId: machine.id, user: "dev", fingerprint: "SHA256:third" }),
    ).toEqual({ problem: "key_changed_again" });
    expect((await pin("second")).state).toBe("ok");
    box.key = "first";
    expect((await probe()).state).toBe("host_key_changed");
  });

  test("a machine that is off keeps what is known of its Claude, and its tools say why they stay closed", async () => {
    const { box, pin, refused, access, check } = await machineWorld();
    await pin("first");
    const grant = await access();
    expect([grant.claudeVersion, grant.problem]).toEqual(["2.1.346", undefined]);
    box.away = true;
    const off = await check(grant.id);
    expect(off).toMatchObject({
      claudeVersion: "2.1.346",
      checkedAt: grant.checkedAt,
      problem: { problem: "probe_refused", params: { host: "atolye.ev", port: 22 } },
    });
    expect(await refused("spaces.keys", { grantId: grant.id })).toEqual({
      problem: "machine_away",
      params: { machine: "Atölye" },
    });
    expect((await refused("sessions.folders", { grantId: grant.id, path: "~" }))?.problem).toBe(
      "machine_away",
    );
    box.away = false;
    expect((await check(grant.id)).problem).toBeUndefined();
    box.key = "second";
    expect((await refused("spaces.keys", { grantId: grant.id }))?.problem).toBe("machine_key_changed");
  });

  test("a missing or an old Claude is a state of its own, an unreadable answer is not", async () => {
    const { box, pin, access, check } = await machineWorld();
    await pin("first");
    Object.assign(box, { exit: 127, version: "" });
    const grant = await access();
    expect(grant.problem).toEqual({ problem: "claude_missing", params: { machine: "Atölye", user: "dev" } });
    Object.assign(box, { exit: 0, version: "1.0.30 (Claude Code)\n" });
    expect((await check(grant.id)).problem).toMatchObject({
      problem: "claude_too_old",
      params: { version: "1.0.30" },
    });
    box.version = "odd\n";
    expect((await check(grant.id)).problem).toBeUndefined();
  });
});
