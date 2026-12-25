import { afterEach, describe, expect, test } from "bun:test";
import { USERS } from "@apex-hub/server-identity";
import { CLAUDE_UPDATES, type UpdatesView } from "@apex-hub/server-updates";
import { boot, cleanup, data, op, people, world } from "./test-support";

afterEach(cleanup);

describe("claude updates module", () => {
  test("only an admin reads the update status, and the hourly round stays off when set to 0", async () => {
    const w = await world();
    const hub = await boot(w, { updates: { settings: { claudeUpdateMinutes: 0 } } });
    const { ayse, mert } = await people(hub);
    hub.service(USERS).setAdmin(ayse.id, true);
    const status = await data<UpdatesView>(hub, ayse.id, "updates.status", {});
    expect(status).toEqual({
      latest: null,
      checkedAt: null,
      error: null,
      running: false,
      everyMinutes: null,
      targets: [],
    });
    expect((await op(hub, mert.id, "updates.status", {})).body.err?.code).toBe("forbidden");
    expect((await op(hub, mert.id, "updates.check", {})).body.err?.code).toBe("forbidden");
    expect(hub.service(CLAUDE_UPDATES).status().running).toBe(false);
  });
});
