import { expect, test } from "bun:test";
import { createForkLine } from "./forks";

test("copies of one person go one after another, too many are refused, and nobody waits for another person", async () => {
  const line = createForkLine();
  const order: string[] = [];
  const gates = new Map<string, () => void>();
  const copy = (userId: string, name: string): Promise<string> =>
    line.next(userId, async () => {
      order.push(name);
      await new Promise<void>((resolve) => gates.set(name, resolve));
      return name;
    });
  const mine = ["a1", "a2", "a3", "a4"].map((name) => copy("ayse", name));
  await expect(copy("ayse", "a5")).rejects.toMatchObject({ detail: { problem: "history_busy" } });
  const other = copy("mert", "m1");
  await Bun.sleep(1);
  expect(order).toEqual(["a1", "m1"]);
  gates.get("m1")?.();
  expect(await other).toBe("m1");
  for (const name of ["a1", "a2", "a3", "a4"]) {
    await Bun.sleep(1);
    expect(order.filter((entry) => entry !== "m1").at(-1)).toBe(name);
    gates.get(name)?.();
  }
  expect(await Promise.all(mine)).toEqual(["a1", "a2", "a3", "a4"]);
  const failed = line.next("ayse", async () => {
    throw new Error("no room");
  });
  await expect(failed).rejects.toThrow("no room");
  expect(await line.next("ayse", async () => "again")).toBe("again");
});
