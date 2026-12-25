import { describe, expect, test } from "bun:test";
import type { RemoteProcess } from "@apex-hub/machine-ssh";
import { stubTransport } from "@apex-hub/machine-ssh/testing";
import { gatedTransport } from "./gate";

interface Saves {
  readonly settled: () => Promise<void> | null;
  readonly done: (() => void)[];
  readonly failed: ((error: Error) => void)[];
  dirty: boolean;
}

function saves(): Saves {
  const state: Saves = {
    dirty: false,
    done: [],
    failed: [],
    settled: () =>
      state.dirty
        ? new Promise<void>((resolve, reject) => {
            state.done.push(resolve);
            state.failed.push(reject);
          })
        : null,
  };
  return state;
}

function recorder(log: string[]) {
  const process: RemoteProcess = {
    done: new Promise(() => undefined),
    write: async (data) => {
      log.push(`write ${data}`);
    },
    end: () => {
      log.push("end");
    },
    signal: () => undefined,
    kill: async () => ({ code: null, signal: "KILL", lost: false }),
    resize: () => undefined,
  };
  return stubTransport({
    exec: async (command) => {
      log.push(`exec ${command}`);
      return { code: 0, signal: null, stdout: "", stderr: "", lost: false };
    },
    stream: async (command) => {
      log.push(`stream ${command}`);
      return process;
    },
  });
}

describe("what goes to a machine", () => {
  test("waits until the hub's changes are stored, and keeps its order", async () => {
    const log: string[] = [];
    const store = saves();
    const transport = gatedTransport(recorder(log), store.settled);
    await transport.exec("one");
    const process = await transport.stream("claude", {});
    await process.write("a");
    expect(log).toEqual(["exec one", "stream claude", "write a"]);
    store.dirty = true;
    const later = [transport.exec("two"), process.write("b"), process.write("c")];
    store.dirty = false;
    const last = process.write("d");
    process.end();
    await Bun.sleep(5);
    expect(log).toHaveLength(3);
    for (const done of store.done.splice(0)) {
      done();
    }
    await Promise.all([...later, last]);
    await Bun.sleep(1);
    expect(log.filter((entry) => entry !== "exec two")).toEqual([
      "exec one",
      "stream claude",
      "write a",
      "write b",
      "write c",
      "write d",
      "end",
    ]);
  });

  test("never goes out when the changes could not be stored", async () => {
    const log: string[] = [];
    const store = saves();
    const transport = gatedTransport(recorder(log), store.settled);
    const process = await transport.stream("claude", {});
    store.dirty = true;
    const writing = process.write("a");
    const running = transport.exec("one");
    for (const fail of store.failed.splice(0)) {
      fail(new Error("no database"));
    }
    const results = await Promise.allSettled([writing, running]);
    expect(results.map((result) => result.status)).toEqual(["rejected", "rejected"]);
    expect(log).toEqual(["stream claude"]);
  });
});
