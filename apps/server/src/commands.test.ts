import { afterEach, describe, expect, test } from "bun:test";
import type { ClaudeCommands } from "@apex-hub/protocol";
import { RUNS } from "@apex-hub/server-runs";
import {
  boot,
  cleanup,
  data,
  op,
  people,
  type SessionView,
  textsOf,
  until,
  uuid,
  window,
  world,
} from "./test-support";

afterEach(cleanup);

const FAKE_NAMES = ["compact", "context", "usage", "clear", "model", "deploy"];

describe("slash commands", () => {
  test("the list comes from Claude itself: a quiet start before any run, then the running session keeps it per folder", async () => {
    const w = await world();
    const hub = await boot(w);
    const { ayse, mert, ayseGrant } = await people(hub);
    const create = (cwd: string) =>
      data<SessionView>(hub, ayse.id, "sessions.create", { grantId: ayseGrant.id, cwd }, uuid());
    const first = await create("~/proje");
    expect(
      await data<ClaudeCommands>(hub, ayse.id, "commands.list", { sessionId: first.id, probe: false }),
    ).toEqual({ commands: null, checkedAt: null });
    expect(w.machine.probes).toHaveLength(0);
    const listed = await data<ClaudeCommands>(hub, ayse.id, "commands.list", { sessionId: first.id });
    expect(listed.commands?.map((command) => command.name)).toEqual(FAKE_NAMES);
    expect(listed.commands?.find((command) => command.name === "usage")).toEqual({
      name: "usage",
      description: "Show session cost, plan usage, and what's contributing to your limits",
      argumentHint: "",
      aliases: ["cost", "stats"],
    });
    expect(listed.checkedAt).not.toBeNull();
    expect(w.machine.probes).toHaveLength(1);
    await until(async () => w.machine.runs.size === 0, "the quiet run forgotten");

    expect(await data<ClaudeCommands>(hub, ayse.id, "commands.list", { sessionId: first.id })).toEqual(
      listed,
    );
    expect(w.machine.probes).toHaveLength(1);

    const second = await create("~/diger");
    await data(hub, ayse.id, "sessions.send", { sessionId: second.id, text: "say ilk" }, uuid());
    await until(async () => textsOf((await window(hub, ayse.id, second.id)).items).includes("ilk"), "reply");
    expect(hub.service(RUNS).commands(ayseGrant.id, "~/diger").commands?.length).toBe(FAKE_NAMES.length);
    expect(w.machine.probes).toHaveLength(1);

    expect((await op(hub, mert.id, "commands.list", { sessionId: first.id })).body.err?.code).toBe(
      "not_found",
    );
    expect(
      (await op(hub, mert.id, "commands.updateClaude", { sessionId: first.id }, uuid())).body.err?.code,
    ).toBe("not_found");
  });
});
