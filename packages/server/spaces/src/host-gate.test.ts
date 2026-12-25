import { describe, expect, test } from "bun:test";
import { createHostGate } from "./host-gate";

describe("host gate", () => {
  test("work on one host takes turns, a failure does not stop the next, and another host does not wait", async () => {
    const gate = createHostGate();
    const seen: string[] = [];
    const opened = Promise.withResolvers<void>();
    const first = gate.inTurn("a", async () => {
      seen.push("first starts");
      await opened.promise;
      seen.push("first ends");
      throw new Error("no room");
    });
    const second = gate.inTurn("a", async () => {
      seen.push("second");
      return 2;
    });
    const other = gate.inTurn("b", async () => {
      seen.push("other host");
      return 3;
    });
    expect(await other).toBe(3);
    expect(seen).toEqual(["first starts", "other host"]);
    opened.resolve();
    await expect(first).rejects.toThrow("no room");
    expect(await second).toBe(2);
    expect(seen).toEqual(["first starts", "other host", "first ends", "second"]);
    expect(await gate.inTurn("a", async () => 4)).toBe(4);
  });

  test("a host job waits for nobody: it is refused while someone is inside, and nobody enters while it runs", () => {
    const gate = createHostGate();
    const leave = gate.enter("a", "box-1");
    expect(() => gate.lock("a", "box-1")).toThrow("a container is being made or changed on box-1");
    leave();
    leave();
    const unlock = gate.lock("a", "box-1");
    expect(gate.locked("a")).toBe(true);
    expect(() => gate.enter("a", "box-1")).toThrow("Incus on box-1 is being changed right now");
    expect(() => gate.lock("a", "box-1")).toThrow("a job already runs on box-1");
    unlock();
    expect(gate.locked("a")).toBe(false);
  });
});
