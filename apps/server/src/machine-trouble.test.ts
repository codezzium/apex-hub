import { afterEach, describe, expect, test } from "bun:test";
import { type ConnectionState, SshError } from "@apex-hub/machine-ssh";
import { stubTransport } from "@apex-hub/machine-ssh/testing";
import { type GrantSummary, type HubFrame, HubFrameSchema, sessionTopic } from "@apex-hub/protocol";
import { FLEET, VeiledError } from "@apex-hub/server-fleet";
import { manualClock } from "@apex-hub/server-kernel";
import { REALTIME } from "@apex-hub/server-realtime";
import { boot, cleanup, data, people, type SessionView, until, uuid, world } from "./test-support";

afterEach(cleanup);

const START = Date.UTC(2026, 11, 24, 9, 0, 0);
const answer = (stdout: string) => ({ code: 0, signal: null, lost: false, stdout, stderr: "" });

describe("a machine that refuses the hub's key", () => {
  test("is not dialled again and again, and at once when it is known to be fixed", async () => {
    const clock = manualClock(START);
    const hub = await boot(await world(), {}, clock);
    const { ayseGrant } = await people(hub);
    const fleet = hub.service(FLEET);
    let dials = 0;
    let fixed = false;
    fleet.setConnector(() => {
      let state: ConnectionState = "idle";
      const refusal = new SshError("auth_failed", "10.0.0.5 refused the hub's key", {
        hop: { alias: "m", name: "10.0.0.5", port: 22 },
        user: "dev",
      });
      const dial = async (): Promise<void> => {
        if (state === "idle") {
          dials += 1;
          state = fixed ? "ready" : "failed";
        }
        if (state === "failed") {
          throw refusal;
        }
      };
      const transport = stubTransport({
        connect: dial,
        exec: async () => {
          await dial();
          return answer("2.1.339 (Claude Code)\n");
        },
      });
      return Object.defineProperty(transport, "state", { get: () => state });
    });
    const asked = async (): Promise<string> => {
      const transport = fleet.transportFor(ayseGrant.id);
      return transport.connect().then(
        () => "in",
        (error: unknown) => (error instanceof SshError ? error.code : "?"),
      );
    };
    for (let round = 0; round < 5; round++) {
      expect(await asked()).toBe("auth_failed");
    }
    expect(dials).toBe(1);
    clock.advance(21_000);
    expect([await asked(), await asked(), dials]).toEqual(["auth_failed", "auth_failed", 2]);
    fixed = true;
    expect([await asked(), dials]).toEqual(["auth_failed", 2]);
    fleet.setAway(ayseGrant.id, null);
    expect([await asked(), dials]).toEqual(["in", 3]);
  });

  test("gets one try in ten minutes, so that its guard does not lock the hub out; a changed key more", async () => {
    const hop = { alias: "m", name: "10.0.0.5", port: 22 };
    const refused = new SshError("auth_failed", "10.0.0.5 refused the hub's key", { hop, user: "dev" });
    const changed = new SshError("host_key_mismatch", "the host key of 10.0.0.5 changed", {
      hop,
      user: "dev",
    });
    for (const [failure, dialsInTenMinutes] of [
      [refused, 1],
      [new VeiledError("host", refused), 1],
      [changed, 20],
    ] as const) {
      const clock = manualClock(START);
      const hub = await boot(await world(), {}, clock);
      const { ayseGrant } = await people(hub);
      const fleet = hub.service(FLEET);
      let dials = 0;
      fleet.setConnector(() => {
        let state: ConnectionState = "idle";
        let down: (error: SshError) => void = () => undefined;
        const dial = async (): Promise<void> => {
          if (state === "idle") {
            dials += 1;
            state = "failed";
            down(failure);
          }
          throw failure;
        };
        const transport = stubTransport({
          connect: dial,
          exec: dial as () => Promise<never>,
          onDown: (fn) => {
            down = fn;
            return () => undefined;
          },
        });
        return Object.defineProperty(transport, "state", { get: () => state });
      });
      for (let second = 0; second < 590; second += 5) {
        await fleet
          .transportFor(ayseGrant.id)
          .connect()
          .catch(() => undefined);
        clock.advance(5000);
      }
      expect(Math.abs(dials - dialsInTenMinutes)).toBeLessThanOrEqual(dialsInTenMinutes === 1 ? 0 : 6);
      for (const pause of failure === changed ? [30_000] : [30_000, 3_600_000]) {
        clock.advance(pause);
        const before = dials;
        await fleet
          .transportFor(ayseGrant.id)
          .connect()
          .catch(() => undefined);
        expect(dials).toBe(before + 1);
      }
    }
  });

  test("that comes back with another key after the link was lost says so", async () => {
    const hub = await boot(await world(), {}, manualClock(START));
    const { ayse, ayseGrant } = await people(hub);
    const fleet = hub.service(FLEET);
    let lost: (error: SshError) => void = () => undefined;
    fleet.setConnector(() =>
      stubTransport({
        onDown: (fn) => {
          lost = fn;
          return () => undefined;
        },
      }),
    );
    await fleet.transportFor(ayseGrant.id).connect();
    const problem = async (): Promise<unknown> =>
      (await data<GrantSummary[]>(hub, ayse.id, "sessions.grants", {}))[0]?.problem?.problem;
    lost(new SshError("closed", "the connection to m was lost"));
    expect(await problem()).toBe("machine_away");
    lost(
      new SshError("host_key_mismatch", "10.0.0.5 shows another key", {
        hop: { alias: "m", name: "10.0.0.5", port: 22 },
      }),
    );
    expect(await problem()).toBe("machine_key_changed");
  });

  test("a test of the connection asks the machine itself", async () => {
    const hub = await boot(await world(), {}, manualClock(START));
    const { ayse, ayseGrant } = await people(hub);
    const fleet = hub.service(FLEET);
    let fixed = false;
    fleet.setConnector(() => {
      let state: ConnectionState = "ready";
      const transport = stubTransport({
        exec: async () => {
          if (!fixed) {
            state = "failed";
            throw new SshError("auth_failed", "refused");
          }
          return answer("2.1.339 (Claude Code)\n");
        },
      });
      return Object.defineProperty(transport, "state", { get: () => state });
    });
    const check = () =>
      data<{ problem?: { problem: string }; claudeVersion: string | null }>(
        hub,
        ayse.id,
        "spaces.checkGrant",
        { grantId: ayseGrant.id },
        uuid(),
      );
    expect((await check()).problem?.problem).toBe("machine_refused_key");
    fixed = true;
    expect(await check()).toMatchObject({ claudeVersion: "2.1.339" });
    expect(fleet.problemOf(ayseGrant.id)).toBeNull();
  });
});

describe("a Claude that was too old at the last check", () => {
  test("is looked at again when a session there is made or opened", async () => {
    const clock = manualClock(START);
    const hub = await boot(await world(), {}, clock);
    const { ayse, ayseGrant } = await people(hub);
    const fleet = hub.service(FLEET);
    let looks = 0;
    let version = "2.0.0";
    fleet.setConnector(() =>
      stubTransport({
        exec: async () => {
          looks += 1;
          return answer(`${version} (Claude Code)\n`);
        },
      }),
    );
    await fleet.checkClaude(ayseGrant.id, ["claude"]);
    const grants = () => data<GrantSummary[]>(hub, ayse.id, "sessions.grants", {});
    expect((await grants())[0]).toMatchObject({
      checkedAt: START,
      problem: { problem: "claude_too_old", params: { version: "2.0.0" } },
    });
    const create = () =>
      data<SessionView>(hub, ayse.id, "sessions.create", { grantId: ayseGrant.id, cwd: "~" }, uuid());
    const first = await create();
    await Bun.sleep(20);
    expect(looks).toBe(1);
    clock.advance(60_000);
    await create();
    await until(async () => (await grants())[0]?.checkedAt === START + 60_000, "the look for a new session");
    expect((await grants())[0]?.problem?.problem).toBe("claude_too_old");

    clock.advance(60_000);
    version = "2.1.339";
    const frames: HubFrame[] = [];
    const socket = {
      data: { principal: { realm: "user" as const, id: ayse.id }, socketId: 91_000 },
      send: (text: string) => {
        frames.push(HubFrameSchema.parse(JSON.parse(text)));
        return text.length;
      },
      getBufferedAmount: () => 0,
      close: () => undefined,
    };
    const realtime = hub.service(REALTIME);
    realtime.open(socket);
    const topic = sessionTopic(first.id);
    const subs = [{ topic: "spaces" }, { topic }];
    await realtime.message(socket, JSON.stringify({ t: "hello", proto: [1, 1], build: "test", subs }));
    await until(async () => (await grants())[0]?.problem === undefined, "the look for an opened session");
    expect((await grants())[0]).toMatchObject({ claudeVersion: "2.1.339", checkedAt: START + 120_000 });
    const told = frames.filter((frame) => frame.t === "ev" && frame.topic === "spaces");
    expect(told.length).toBeGreaterThan(1);
    expect(looks).toBe(3);
  });
});
