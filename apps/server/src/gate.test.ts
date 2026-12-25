import { describe, expect, test } from "bun:test";
import type { Socket } from "@apex-hub/server-realtime";
import { gatedSocket, settledWithin } from "./gate";

function fakeSocket(log: string[]): Socket {
  return {
    data: { principal: { realm: "user", id: "u" }, socketId: 1 },
    send(text) {
      log.push(text);
      return text.length;
    },
    getBufferedAmount: () => 5,
    close(code) {
      log.push(`close ${code}`);
    },
  };
}

describe("what goes to a browser", () => {
  test("goes at once when nothing waits, and in order behind what does", async () => {
    const log: string[] = [];
    let waiting: PromiseWithResolvers<void> | null = null;
    const socket = gatedSocket(fakeSocket(log), () => waiting?.promise ?? null);
    socket.send("a");
    expect(log).toEqual(["a"]);
    const first = Promise.withResolvers<void>();
    waiting = first;
    socket.send("bb");
    waiting = null;
    socket.send("c");
    socket.close(1000);
    expect(log).toEqual(["a"]);
    expect(socket.getBufferedAmount()).toBe(8);
    first.resolve();
    await Bun.sleep(1);
    expect(log).toEqual(["a", "bb", "c", "close 1000"]);
    expect(socket.getBufferedAmount()).toBe(5);
    socket.send("d");
    expect(log.at(-1)).toBe("d");
  });

  test("is not sent when the change behind it was lost; the browser connects again", async () => {
    const log: string[] = [];
    const lost = Promise.withResolvers<void>();
    const socket = gatedSocket(fakeSocket(log), () => lost.promise);
    socket.send("a");
    lost.reject(new Error("no database"));
    await Bun.sleep(1);
    expect(log).toEqual(["close 1013"]);
  });

  test("an answer waits for its change, but not forever", async () => {
    expect(await settledWithin(() => null, 10)).toBe(true);
    expect(await settledWithin(() => Bun.sleep(1), 1000)).toBe(true);
    expect(await settledWithin(() => new Promise(() => undefined), 10)).toBe(false);
    expect(await settledWithin(() => Promise.reject(new Error("no")), 10)).toBe(false);
  });
});
