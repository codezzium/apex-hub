import { describe, expect, test } from "bun:test";
import { refuse } from "@apex-hub/protocol";
import type { Grant } from "@apex-hub/server-fleet";
import type { StoredStatus } from "@apex-hub/server-projections";
import { createAsks } from "./asks";

const GRANT: Grant = {
  id: "g_1",
  machineId: "m_1",
  userId: "u_1",
  spaceId: "sp_1",
  machineName: "dev box",
  osUser: "dev",
  removedAt: null,
  claudeVersion: null,
  checkedAt: null,
  power: null,
  incus: null,
  kind: "direct",
};
const PLACE = { id: "s_1", cwd: "/srv/shop", grant: GRANT };

const looked = (count: number, more: object = {}) => ({
  canRewind: true,
  filesChanged: Array.from({ length: count }, (_, index) => `/srv/shop/f${index}.ts`),
  insertions: count,
  deletions: 0,
  ...more,
});

function desk(
  look: () => object,
  act: () => Promise<object> | object,
  status: () => StoredStatus = () => "ready",
) {
  const notes: object[] = [];
  const done: string[] = [];
  const asks = createAsks({
    runs: {
      question: async (_sessionId, request) => {
        const dry = Reflect.get(request, "dry_run") === true;
        done.push(dry ? "look" : "act");
        return dry ? look() : act();
      },
      note: (_sessionId, _subtype, payload) => notes.push(payload),
      sawServers: () => undefined,
    },
    fleet: {
      transportFor: () => {
        throw new Error("no machine here");
      },
    },
    projections: { statusOf: status },
  });
  const restore = async (): Promise<string> => {
    const { mark } = await asks.rewindPreview(PLACE, "m_1");
    return asks.rewind(PLACE, "m_1", mark).then(
      () => "restored",
      (error) => error.detail.problem,
    );
  };
  return { asks, notes, done, restore };
}

describe("taking files back", () => {
  test("the note counts what came back and what claude left, also files without a backup", async () => {
    const { notes, restore } = desk(
      () => looked(5, { skippedForFailedBackup: 3 }),
      () => ({ canRewind: true, skippedLinks: 4, skippedForFailedBackup: 3 }),
    );
    expect(await restore()).toBe("restored");
    expect(notes).toEqual([{ messageId: "m_1", files: 4, left: 4 }]);
  });

  test("without an answer it looks again: the note names what is really back, and nothing is noted when nothing is", async () => {
    let left = 5;
    const silent = (after: number) => () => {
      left = after;
      throw refuse("claude_no_answer");
    };
    const half = desk(() => looked(left), silent(2));
    expect(await half.restore()).toBe("restored");
    expect(half.notes).toEqual([{ messageId: "m_1", files: 3, left: 2 }]);
    left = 5;
    const none = desk(() => looked(left), silent(5));
    expect(await none.restore()).toBe("claude_no_answer");
    expect(none.notes).toEqual([]);
    left = 5;
    const whole = desk(() => looked(left), silent(0));
    expect(await whole.restore()).toBe("restored");
    expect(whole.notes).toEqual([{ messageId: "m_1", files: 5 }]);
  });

  test("a turn that begins while the files are looked at stops it", async () => {
    let status: StoredStatus = "ready";
    const { asks, notes, done } = desk(
      () => {
        status = done.length > 1 ? "busy" : "ready";
        return looked(1);
      },
      () => ({ canRewind: true }),
      () => status,
    );
    const { mark } = await asks.rewindPreview(PLACE, "m_1");
    await expect(asks.rewind(PLACE, "m_1", mark)).rejects.toMatchObject({
      detail: { problem: "rewind_busy" },
    });
    expect([done, notes]).toEqual([["look", "look"], []]);
  });

  test("two at the same time: one takes the files back, the other finds nothing", async () => {
    let left = 2;
    const { notes, done, restore } = desk(
      () => looked(left),
      async () => {
        await Bun.sleep(20);
        left = 0;
        return { canRewind: true };
      },
    );
    expect(await Promise.all([restore(), restore()])).toEqual(["restored", "rewind_nothing"]);
    expect(done.filter((step) => step === "act")).toHaveLength(1);
    expect(notes).toEqual([{ messageId: "m_1", files: 2 }]);
  });
});
