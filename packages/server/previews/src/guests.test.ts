import { describe, expect, test } from "bun:test";
import { createGuests } from "./guests";

describe("guests of a shared site", () => {
  test("wait in line when it is full, and only the last ones are sent away", async () => {
    const guests = createGuests({ atOnce: 2, waiting: 1, patienceMs: 1000 });
    const [one, two] = [await guests.enter("m"), await guests.enter("m")];
    let third: (() => void) | null = null;
    const waiting = guests.enter("m").then((leave) => {
      third = leave;
    });
    expect(await guests.enter("m")).toBeNull();
    expect(await guests.enter("other")).not.toBeNull();
    expect(third).toBeNull();
    one?.();
    one?.();
    await waiting;
    expect(third).not.toBeNull();
    const fourth = guests.enter("m");
    two?.();
    expect(await fourth).not.toBeNull();
  });

  test("do not wait for ever", async () => {
    const guests = createGuests({ atOnce: 1, waiting: 5, patienceMs: 20 });
    const first = await guests.enter("m");
    expect(await guests.enter("m")).toBeNull();
    first?.();
    expect(await guests.enter("m")).not.toBeNull();
  });
});
