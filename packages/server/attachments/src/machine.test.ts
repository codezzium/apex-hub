import { describe, expect, test } from "bun:test";
import { FILE_EXIT } from "@apex-hub/machine-scripts";
import type { ProcessExit, SignalName, Transport } from "@apex-hub/machine-ssh";
import { stubTransport } from "@apex-hub/machine-ssh/testing";
import { HubError } from "@apex-hub/protocol";
import { removeFromMachine, saveOnMachine } from "./machine";
import { argumentsOf, FileMachine } from "./testing";

const ID = "1a2b3c4d-0000-4000-8000-000000000001";

async function* bytes(...parts: readonly Uint8Array[]): AsyncGenerator<Uint8Array> {
  yield* parts;
}

const save = (
  machine: FileMachine,
  size: number,
  source: AsyncIterable<Uint8Array>,
  check: () => void = () => undefined,
  stallMs = 1000,
  signal = new AbortController().signal,
  transport: Transport = machine.transport,
): Promise<string> =>
  saveOnMachine(
    transport,
    {
      cwd: "~/shop",
      sessionId: "s_1",
      id: ID,
      name: "rapor şubat.pdf",
      size,
      source,
      who: { machine: "box", user: "dev" },
    },
    check,
    stallMs,
    signal,
  );

const codeOf = async (work: Promise<unknown>): Promise<string> =>
  work.then(
    () => "ok",
    (error: unknown) => (error instanceof HubError ? `${error.code}: ${error.message}` : String(error)),
  );

describe("files on their way to a machine", () => {
  test("a file goes over in small pieces that are each waited for, and the machine names the path", async () => {
    const machine = new FileMachine();
    let pieces = 0;
    machine.onChunk = () => {
      pieces += 1;
    };
    const data = new Uint8Array(200 * 1024).fill(7);
    const path = await save(machine, data.length + 3, bytes(data, new Uint8Array([1, 2, 3])));
    expect(path).toBe("/home/dev/shop/.tmp/apex-hub/s_1/1a2b3c4d-rapor-şubat.pdf");
    expect(machine.files.get(path)?.length).toBe(data.length + 3);
    expect(pieces).toBe(5);
    expect(await save(new FileMachine(), 0, bytes())).toEndWith("rapor-şubat.pdf");
  });

  test("a refusal in the middle ends the input early, so the machine keeps nothing", async () => {
    const machine = new FileMachine();
    let left = 3;
    const outcome = await codeOf(
      save(machine, 5, bytes(...[1, 2, 3, 4, 5].map((byte) => new Uint8Array([byte]))), () => {
        left -= 1;
        if (left < 0) {
          throw new HubError("forbidden", "your access to this machine was removed");
        }
      }),
    );
    expect(outcome).toBe("forbidden: your access to this machine was removed");
    expect([machine.files.size, machine.cut.length]).toEqual([0, 1]);
  });

  test("nothing is opened on the machine when the check refuses at the start", async () => {
    const machine = new FileMachine();
    const refuse = (): void => {
      throw new HubError("forbidden", "no");
    };
    expect(await codeOf(save(machine, 1, bytes(new Uint8Array(1)), refuse))).toBe("forbidden: no");
    expect(machine.saves).toEqual([]);
  });

  test("problems on the machine end with a clear message, problems on the way can be tried again", async () => {
    const run = async (prepare: (machine: FileMachine) => void, size = 3): Promise<string> => {
      const machine = new FileMachine();
      prepare(machine);
      return codeOf(save(machine, size, bytes(new Uint8Array([1, 2, 3])), undefined, 50));
    };
    const exits = (code: number) => (machine: FileMachine) => {
      machine.exitCode = code;
    };
    expect(await run(exits(FILE_EXIT.diskFull))).toBe(
      "conflict: rapor şubat.pdf: there is no room left on this machine's disk",
    );
    for (const code of [FILE_EXIT.folderMissing, FILE_EXIT.unsafe, FILE_EXIT.readOnly]) {
      expect(await run(exits(code))).toStartWith("conflict: rapor şubat.pdf: ");
    }
    expect(await run(exits(FILE_EXIT.cut))).toStartWith("delivery_failed: ");
    expect(await run(() => undefined, 4)).toStartWith(
      "conflict: rapor şubat.pdf is no longer whole on the hub",
    );
    expect(
      await run((machine) => {
        machine.offline = true;
      }),
    ).toBe("machine_offline: no route to host");
    expect(
      await run((machine) => {
        machine.gate = new Promise(() => undefined);
      }),
    ).toBe("machine_offline: the machine stopped taking the file");
    expect(
      await run((machine) => {
        machine.gate = Bun.sleep(1).then(() => {
          machine.offline = true;
        });
      }),
    ).toStartWith("machine_offline: ");
  });

  test("removing tells what to keep trying and what to leave alone", async () => {
    const machine = new FileMachine();
    const path = await save(machine, 1, bytes(new Uint8Array(1)));
    expect(await removeFromMachine(machine.transport, "~/shop", "s_1")).toBe("done");
    expect(machine.files.has(path)).toBe(false);
    machine.exitCode = FILE_EXIT.unsafe;
    expect(await removeFromMachine(machine.transport, "~/shop", "s_1")).toBe("refused");
    machine.exitCode = FILE_EXIT.readOnly;
    expect(await removeFromMachine(machine.transport, "~/shop", "s_1")).toBe("later");
  });

  test("a folder with quotes reaches the script as one argument", async () => {
    const machine = new FileMachine();
    const cwd = "/srv/it's $(touch x) `y`";
    const path = await saveOnMachine(
      machine.transport,
      {
        cwd,
        sessionId: "s_1",
        id: ID,
        name: "a.txt",
        size: 1,
        source: bytes(new Uint8Array(1)),
        who: { machine: "box", user: "dev" },
      },
      () => undefined,
      1000,
      new AbortController().signal,
    );
    expect(path).toBe(`${cwd}/.tmp/apex-hub/s_1/1a2b3c4d-a.txt`);
    expect(argumentsOf("sh -c 'x' apex 'a'\\''b' '~'")).toEqual(["a'b", "~"]);
  });
});

describe("a file nobody waits for any more", () => {
  const DROPPED = new HubError("conflict", "the message was dropped");

  const stubborn = (obeys: (name: SignalName) => boolean, opening: Promise<void> = Promise.resolve()) => {
    const seen: string[] = [];
    let finish: (exit: ProcessExit) => void = () => undefined;
    const done = new Promise<ProcessExit>((resolve) => {
      finish = resolve;
    });
    const transport = stubTransport({
      stream: async () => {
        seen.push("open");
        await opening;
        return {
          done,
          write: async () => {
            seen.push("write");
          },
          end: () => {
            seen.push("end");
          },
          signal: (name) => {
            seen.push(name);
            if (obeys(name)) {
              finish({ code: FILE_EXIT.cut, signal: null, lost: false });
            }
          },
          kill: async () => {
            seen.push("kill");
            finish({ code: null, signal: "KILL", lost: false });
            return done;
          },
          resize: () => undefined,
        };
      },
    });
    return { transport, seen };
  };

  const within = async (work: Promise<unknown>, ms: number): Promise<unknown> =>
    Promise.race([codeOf(work), Bun.sleep(ms).then(() => "still going")]);

  test("a piece that the machine does not take ends the transfer at once and leaves nothing there", async () => {
    const machine = new FileMachine();
    machine.gate = new Promise(() => undefined);
    const drop = new AbortController();
    const work = save(machine, 3, bytes(new Uint8Array([1, 2, 3])), undefined, 5000, drop.signal);
    await Bun.sleep(20);
    drop.abort(DROPPED);
    expect(await within(work, 200)).toBe("conflict: the message was dropped");
    expect([machine.files.size, machine.cut.length]).toEqual([0, 1]);
  });

  test("no further piece goes over once the message is dropped", async () => {
    const machine = new FileMachine();
    const drop = new AbortController();
    let pieces = 0;
    machine.onChunk = () => {
      pieces += 1;
      if (pieces === 3) {
        drop.abort(DROPPED);
      }
    };
    const work = save(machine, 1024 * 1024, bytes(new Uint8Array(1024 * 1024)), undefined, 5000, drop.signal);
    expect(await within(work, 500)).toBe("conflict: the message was dropped");
    expect([pieces, machine.files.size, machine.cut.length]).toEqual([3, 0, 1]);
  });

  test("a script that has all bytes but no answer yet is told to end, so that it can clean up", async () => {
    const { transport, seen } = stubborn((name) => name === "TERM");
    const drop = new AbortController();
    const work = save(
      new FileMachine(),
      1,
      bytes(new Uint8Array(1)),
      undefined,
      5000,
      drop.signal,
      transport,
    );
    await Bun.sleep(20);
    expect(seen).toEqual(["open", "write", "end"]);
    drop.abort(DROPPED);
    expect(await within(work, 200)).toBe("conflict: the message was dropped");
    expect(seen).toContain("TERM");
    expect(seen).not.toContain("kill");
  });

  test("a script that does not listen is killed after the usual wait", async () => {
    const { transport, seen } = stubborn(() => false);
    const drop = new AbortController();
    const work = save(new FileMachine(), 1, bytes(new Uint8Array(1)), undefined, 50, drop.signal, transport);
    await Bun.sleep(20);
    drop.abort(DROPPED);
    expect(await within(work, 500)).toBe("conflict: the message was dropped");
    expect(seen.at(-1)).toBe("kill");
  });

  test("a message dropped before or while the script starts sends no byte", async () => {
    const gone = new AbortController();
    gone.abort(DROPPED);
    const early = stubborn(() => true);
    const save1 = (signal: AbortSignal, transport: Transport): Promise<string> =>
      save(new FileMachine(), 1, bytes(new Uint8Array(1)), undefined, 1000, signal, transport);
    expect(await codeOf(save1(gone.signal, early.transport))).toBe("conflict: the message was dropped");
    expect(early.seen).toEqual([]);
    let ready: () => void = () => undefined;
    const slow = stubborn(
      () => true,
      new Promise((resolve) => {
        ready = resolve;
      }),
    );
    const drop = new AbortController();
    const work = save1(drop.signal, slow.transport);
    await Bun.sleep(10);
    drop.abort(DROPPED);
    ready();
    expect(await codeOf(work)).toBe("conflict: the message was dropped");
    expect(slow.seen).not.toContain("write");
    expect(slow.seen).toContain("TERM");
  });
});
