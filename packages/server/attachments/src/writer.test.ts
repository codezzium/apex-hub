import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HubError, type SentFile } from "@apex-hub/protocol";
import type { AttachmentRow } from "./attachments";
import { FileMachine } from "./testing";
import { createLineWriter } from "./writer";

const SESSION = "s_1";
const SIZE = 256 * 1024;
const dirs: string[] = [];

afterEach(async () => {
  for (const dir of dirs.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

const fileOf = (n: number): SentFile => ({
  id: `${n}a2b3c4d-0000-4000-8000-000000000001`,
  name: `${n}.bin`,
  size: SIZE,
  mediaType: "application/octet-stream",
  image: false,
  place: "folder",
});

async function desk(files: readonly SentFile[]) {
  const dir = await mkdtemp(join(tmpdir(), "apex-writer-"));
  dirs.push(dir);
  const machine = new FileMachine();
  const saved: string[] = [];
  let turn: Promise<unknown> = Promise.resolve();
  for (const { id } of files) {
    await writeFile(join(dir, id), new Uint8Array(SIZE));
  }
  const rows = files.map(
    (file): AttachmentRow => ({
      id: file.id,
      session_id: SESSION,
      user_id: "ayse",
      name: file.name,
      media_type: file.mediaType,
      image: 0,
      size: file.size,
      place: "folder",
      path: null,
      op_id: "op",
      created_at: 0,
    }),
  );
  const writer = createLineWriter({
    attachments: {
      ofMessage: () => rows,
      saved: (id) => {
        saved.push(id);
      },
    },
    folders: {
      used: () => undefined,
      alone: (_sessionId, work) => {
        const job = turn.then(work);
        turn = job.catch(() => undefined);
        return job;
      },
    },
    disk: { pathOf: (_sessionId, id) => join(dir, id) },
    stallMs: 5000,
    transport: () => machine.transport,
    check: () => undefined,
    who: () => ({ machine: "box", user: "dev" }),
  });
  const write = (sent: readonly SentFile[], signal: AbortSignal): Promise<string> =>
    writer(
      {
        sessionId: SESSION,
        grantId: "g_1",
        cwd: "~/shop",
        uuid: "op",
        line: JSON.stringify({
          type: "user",
          message: { role: "user", content: [{ type: "text", text: "bak" }] },
          files: sent,
        }),
      },
      signal,
    );
  return { machine, saved, write };
}

const outcome = (work: Promise<unknown>): Promise<string> =>
  work.then(
    () => "ok",
    (error: unknown) => (error instanceof HubError ? error.message : String(error)),
  );

describe("the line writer of a dropped message", () => {
  test("stops the file on its way, starts no other one and frees the session's folder", async () => {
    const files = [fileOf(1), fileOf(2), fileOf(3)];
    const { machine, saved, write } = await desk(files);
    const drop = new AbortController();
    const waiting = new AbortController();
    machine.onChunk = () => {
      machine.gate = new Promise(() => undefined);
    };
    const first = outcome(write(files.slice(0, 2), drop.signal));
    const second = outcome(write(files.slice(1, 2), waiting.signal));
    const third = write(files.slice(2), new AbortController().signal);
    while (machine.gate === null) {
      await Bun.sleep(5);
    }
    waiting.abort(new HubError("conflict", "also dropped"));
    machine.onChunk = () => undefined;
    drop.abort(new HubError("conflict", "dropped"));
    machine.gate = null;
    expect(await Promise.race([first, Bun.sleep(1000).then(() => "still going")])).toBe("dropped");
    expect(await second).toBe("also dropped");
    expect(await third).toContain("3a2b3c4d-3.bin");
    expect(machine.saves.map((path) => path.split("/").at(-1))).toEqual(["1a2b3c4d-1.bin", "3a2b3c4d-3.bin"]);
    expect([...machine.files.keys()]).toEqual(["/home/dev/shop/.tmp/apex-hub/s_1/3a2b3c4d-3.bin"]);
    expect(machine.cut).toHaveLength(1);
    expect(saved).toEqual([files[2]?.id ?? ""]);
  });
});
