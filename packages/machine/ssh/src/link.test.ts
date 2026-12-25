import { describe, expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import { whenGone } from "./link";

const settled = async (promise: Promise<void>): Promise<boolean> => {
  let done = false;
  void promise.then(() => {
    done = true;
  });
  await Bun.sleep(5);
  return done;
};

describe("whenGone", () => {
  test("a link behind a jump host counts as gone when the forwarded channel ends, even if the client never closes", async () => {
    const client = new EventEmitter();
    const channel = new EventEmitter();
    const gone = whenGone(client, channel);
    expect(await settled(gone)).toBe(false);
    channel.emit("end");
    expect(await settled(gone)).toBe(true);
  });

  test("a client that ends or closes on its own also counts as gone", async () => {
    for (const event of ["end", "close"]) {
      const client = new EventEmitter();
      const gone = whenGone(client, undefined);
      client.emit(event);
      expect(await settled(gone)).toBe(true);
    }
  });
});
