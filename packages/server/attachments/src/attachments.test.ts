import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FILE_LIMITS, type FileMode, HubError, type UploadedFile } from "@apex-hub/protocol";
import { memoryLogger } from "@apex-hub/server-kernel";
import type { Session } from "@apex-hub/server-sessions";
import { openDatabase } from "@apex-hub/server-store";
import { ATTACHMENT_LIMITS, type AttachmentLimits, createAttachments, placeOf } from "./attachments";
import { createFileDisk, FREE_RESERVE, type FreeSpace, freeSpace } from "./disk";
import { createFolders, KEEP_TRYING_MS } from "./folders";
import { FileMachine } from "./testing";

const KB = 1024;
const MB = 1024 * KB;
const HOUR = 60 * 60 * 1000;
const SQL = readFileSync(join(import.meta.dir, "migrations", "0001-attachments.sql"), "utf8");
const dirs: string[] = [];

afterEach(async () => {
  for (const dir of dirs.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

const sessionOf = (id: string, userId: string): Session => ({
  id,
  userId,
  grantId: "g_1",
  spaceId: "p_1",
  machineName: "dev box",
  cwd: "~/shop",
  title: "",
  claudeSessionId: "c",
  createdAt: 0,
  updatedAt: 0,
  archived: false,
  pinnedAt: null,
  pinnedInFolder: false,
  readOnly: false,
  state: null,
});

async function shelf(limits: Partial<AttachmentLimits> = {}, free: FreeSpace = freeSpace) {
  const dir = await mkdtemp(join(tmpdir(), "apex-files-"));
  dirs.push(dir);
  const db = openDatabase(":memory:");
  db.run(SQL);
  const sessions = new Map(
    [sessionOf("s_1", "ayse"), sessionOf("s_2", "ayse"), sessionOf("s_3", "mert")].map((s) => [s.id, s]),
  );
  const world = { now: 1000, mode: "folder" as FileMode, access: "open" as "open" | "blocked" | "gone" };
  const log = memoryLogger();
  const disk = createFileDisk(dir, free);
  const attachments = createAttachments({
    db,
    disk,
    log,
    now: () => world.now,
    limits: { ...ATTACHMENT_LIMITS, ...limits },
    session: (userId, sessionId) => {
      const session = sessions.get(sessionId);
      if (session?.userId !== userId) {
        throw new HubError("not_found", "no such session");
      }
      return session;
    },
    needed: (sessionId) => sessions.has(sessionId),
    shown: () => false,
    modeOf: () => world.mode,
  });
  const machine = new FileMachine();
  const folders = createFolders({
    db,
    log,
    now: () => world.now,
    access: () => world.access,
    transport: () => machine.transport,
  });
  const upload = async (
    body: AsyncIterable<Uint8Array> | Uint8Array,
    { user = "ayse", session = "s_1", id = crypto.randomUUID() as string, name = "a.bin" } = {},
  ): Promise<UploadedFile> => {
    const source = body instanceof Uint8Array ? whole(body) : body;
    return (await attachments.receive(user, new URLSearchParams({ sessionId: session, id, name }), source))
      .file;
  };
  const names = async (): Promise<string[]> =>
    (await readdir(dir, { withFileTypes: true, recursive: true }))
      .filter((entry) => entry.isFile())
      .map((entry) => entry.name)
      .sort();
  const folderRows = (): string[] =>
    db
      .query<{ session_id: string }, []>("SELECT session_id FROM attachment_folders ORDER BY session_id")
      .all()
      .map((row) => row.session_id);
  return { dir, db, sessions, world, log, attachments, machine, folders, upload, names, folderRows };
}

async function* whole(data: Uint8Array): AsyncGenerator<Uint8Array> {
  yield data;
}

const codeOf = async (work: Promise<unknown>): Promise<string> =>
  work.then(
    () => "ok",
    (error: unknown) => (error instanceof HubError ? error.code : String(error)),
  );

const detailOf = async (work: () => Promise<unknown>): Promise<unknown> => {
  try {
    return await work();
  } catch (error) {
    return error instanceof HubError ? error.detail : error;
  }
};

const plan = (ids: readonly string[], textBytes = 2) => ({
  userId: "ayse",
  sessionId: "s_1",
  ids,
  textBytes,
});

describe("keeping uploads", () => {
  test("the limits of the hub are the ones the browser knows", () => {
    expect(ATTACHMENT_LIMITS.unsentBytes).toBe(FILE_LIMITS.unsentBytes);
    expect([FILE_LIMITS.fileBytes, FILE_LIMITS.perMessage, FILE_LIMITS.unsentBytes]).toEqual([
      50 * MB,
      10,
      200 * MB,
    ]);
    expect(ATTACHMENT_LIMITS).toMatchObject({
      inlineFileBytes: 5 * MB,
      inlineTextBytes: 256 * KB,
      inlineBytes: 10 * MB,
      unsentAgeMs: 24 * HOUR,
    });
  });

  test("sending the same id again gives the stored file, also while the first try still runs", async () => {
    const { attachments, upload, names } = await shelf();
    const id = crypto.randomUUID();
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    async function* slow(): AsyncGenerator<Uint8Array> {
      yield new Uint8Array(3);
      await gate;
      yield new Uint8Array(3);
    }
    const first = upload(slow(), { id, name: "yavaş.bin" });
    const second = await upload(new Uint8Array(6), { id, name: "hızlı.bin" });
    release();
    expect(await first).toEqual(second);
    expect(second).toMatchObject({ id, name: "hızlı.bin", size: 6 });
    expect(await upload(new Uint8Array(99), { id, name: "x" })).toEqual(second);
    expect(await names()).toEqual([id]);
    expect(await codeOf(upload(new Uint8Array(1), { id, session: "s_2" }))).toBe("conflict");
    expect(await codeOf(upload(new Uint8Array(1), { id, user: "mert", session: "s_3" }))).toBe("not_found");
    expect((await attachments.serve("ayse", id))?.size).toBe(6);
    expect(await attachments.serve("mert", id)).toBeNull();
  });

  test("one person's unsent files stay under the limit, counted while they come in", async () => {
    const { attachments, upload, names } = await shelf({ unsentBytes: 100, unsentFiles: 3 });
    const kept = await upload(new Uint8Array(60));
    let taken = 0;
    async function* endless(): AsyncGenerator<Uint8Array> {
      for (;;) {
        taken += 1;
        yield new Uint8Array(10);
      }
    }
    expect(await codeOf(upload(endless()))).toBe("conflict");
    expect(taken).toBe(5);
    const both = await Promise.all([
      codeOf(upload(new Uint8Array(30))),
      codeOf(upload(new Uint8Array(30), { session: "s_2" })),
    ]);
    expect(both.sort()).toEqual(["conflict", "ok"]);
    expect(await codeOf(upload(new Uint8Array(90), { user: "mert", session: "s_3" }))).toBe("ok");
    expect(await names()).toHaveLength(3);
    attachments.claim(attachments.plan(plan([kept.id])), "op-1");
    expect(await codeOf(upload(new Uint8Array(60)))).toBe("ok");
    await upload(new Uint8Array(0));
    expect(await codeOf(upload(new Uint8Array(0)))).toBe("conflict");
  });

  test("at the limit the person's own forgotten files make room, oldest first, and never fresh ones", async () => {
    const { attachments, world, upload, names } = await shelf({ unsentBytes: 100 });
    const oldest = await upload(new Uint8Array(40));
    world.now += 1;
    const old = await upload(new Uint8Array(30), { session: "s_2" });
    const others = await upload(new Uint8Array(90), { user: "mert", session: "s_3" });
    world.now += HOUR - 1;
    const added = await upload(new Uint8Array(60));
    expect(await names()).toEqual([old.id, others.id, added.id].sort());
    expect(await detailOf(async () => attachments.plan(plan([oldest.id, added.id])))).toEqual({
      problem: "gone",
      ids: [oldest.id],
    });
    expect(await detailOf(() => upload(new Uint8Array(80)))).toEqual({ problem: "unsent_full" });
    expect(await names()).toContain(added.id);
  });

  test("an upload stops before the hub's disk runs full", async () => {
    let left = FREE_RESERVE + 6 * MB;
    const { upload, names } = await shelf({}, async () => left);
    async function* endless(): AsyncGenerator<Uint8Array> {
      for (;;) {
        left -= MB;
        yield new Uint8Array(MB);
      }
    }
    expect(await detailOf(() => upload(endless()))).toEqual({ problem: "hub_full" });
    expect(left).toBeGreaterThan(FREE_RESERVE - 5 * MB);
    expect(await names()).toEqual([]);
    left = FREE_RESERVE - 1;
    expect(await detailOf(() => upload(new Uint8Array(1)))).toEqual({ problem: "hub_full" });
    left = FREE_RESERVE;
    expect((await upload(new Uint8Array(1))).size).toBe(1);
  });

  test("a session that goes away or becomes read-only during an upload keeps nothing of it", async () => {
    const { sessions, upload, names } = await shelf();
    async function* during(act: () => void): AsyncGenerator<Uint8Array> {
      yield new Uint8Array(5);
      act();
      yield new Uint8Array(5);
    }
    expect(
      await codeOf(
        upload(
          during(() => sessions.delete("s_2")),
          { session: "s_2" },
        ),
      ),
    ).toBe("not_found");
    const lock = (): void => {
      sessions.set("s_1", { ...sessionOf("s_1", "ayse"), readOnly: true });
    };
    expect(await codeOf(upload(during(lock)))).toBe("forbidden");
    expect(await codeOf(upload(new Uint8Array(1)))).toBe("forbidden");
    sessions.set("s_1", { ...sessionOf("s_1", "ayse"), archived: true });
    expect(await codeOf(upload(new Uint8Array(1)))).toBe("conflict");
    expect(await names()).toEqual([]);
  });

  test("only an unsent file of one's own can be removed", async () => {
    const { attachments, upload, names } = await shelf();
    const file = await upload(new Uint8Array(3));
    const sent = await upload(new Uint8Array(3));
    attachments.claim(attachments.plan(plan([sent.id])), "op-1");
    expect(await codeOf(attachments.remove("mert", file.id))).toBe("not_found");
    expect(await codeOf(attachments.remove("ayse", crypto.randomUUID()))).toBe("not_found");
    expect(await codeOf(attachments.remove("ayse", sent.id))).toBe("conflict");
    await attachments.remove("ayse", file.id);
    expect(await names()).toEqual([sent.id]);
  });

  test("unsent files go after a day, sent ones stay", async () => {
    const { attachments, upload, names, world } = await shelf();
    const old = await upload(new Uint8Array(3));
    const sent = await upload(new Uint8Array(3));
    attachments.claim(attachments.plan(plan([sent.id])), "op-1");
    world.now += 23 * HOUR;
    const young = await upload(new Uint8Array(3));
    expect(await attachments.sweepUnsent()).toBe(0);
    world.now += HOUR;
    expect(await attachments.sweepUnsent()).toBe(1);
    expect(await names()).toEqual([sent.id, young.id].sort());
    expect(await attachments.serve("ayse", old.id)).toBeNull();
    expect(() => attachments.plan(plan([old.id]))).toThrow("attach it again");
  });

  test("the start clears half-written parts, files without a row and folders of lost sessions", async () => {
    const { attachments, upload, names, sessions, dir, db } = await shelf();
    const kept = await upload(new Uint8Array(3));
    await upload(new Uint8Array(3), { session: "s_2" });
    sessions.delete("s_2");
    await writeFile(join(dir, "s_1", `${crypto.randomUUID()}.12.3.part`), "x");
    await writeFile(join(dir, "s_1", crypto.randomUUID()), "x");
    await mkdir(join(dir, "s_9"));
    await attachments.sweepDisk();
    expect(await names()).toEqual([kept.id]);
    expect(await readdir(dir)).toEqual(["s_1"]);
    expect(db.query<{ n: number }, []>("SELECT count(*) AS n FROM attachments").get()?.n).toBe(1);
  });

  test("a file that shrank on the hub's disk is not served as whole", async () => {
    const { attachments, upload, dir, log } = await shelf();
    const file = await upload(new Uint8Array(3));
    await writeFile(join(dir, "s_1", file.id), "x");
    expect(await attachments.serve("ayse", file.id)).toBeNull();
    expect(log.entries.at(-1)?.message).toBe("a stored file is missing or damaged");
  });
});

describe("how files travel", () => {
  const file = (mediaType: string, size: number): UploadedFile => ({
    id: crypto.randomUUID(),
    name: "x",
    size,
    mediaType,
    image: mediaType.startsWith("image/"),
  });
  const place = (mediaType: string, size: number, mode: FileMode, room = 10 * MB) =>
    placeOf(file(mediaType, size), mode, room, ATTACHMENT_LIMITS);

  test("images go in the message, PDF and text only when asked for, all others to the folder", () => {
    for (const mode of ["folder", "message"] as const) {
      expect(place("image/png", 5 * MB, mode)).toBe("inline");
      expect(place("image/png", 5 * MB + 1, mode)).toBe("folder");
      expect(place("application/zip", 10, mode)).toBe("folder");
      expect(place("application/octet-stream", 10, mode)).toBe("folder");
      expect(place("text/plain", 0, mode)).toBe("folder");
      expect(place("image/png", 100, mode, 99)).toBe("folder");
      expect(place("image/png", 100, mode, -5)).toBe("folder");
    }
    expect(place("application/pdf", 5 * MB, "folder")).toBe("folder");
    expect(place("application/pdf", 5 * MB, "message")).toBe("inline");
    expect(place("application/pdf", 5 * MB + 1, "message")).toBe("folder");
    expect(place("text/plain", 256 * KB, "message")).toBe("inline");
    expect(place("text/plain", 256 * KB + 1, "message")).toBe("folder");
    expect(place("text/plain", 10, "folder")).toBe("folder");
  });

  test("a message holds at most 10 MB inside, and less next to a very long text", async () => {
    const { attachments, upload } = await shelf();
    const png = new Uint8Array(4 * MB);
    png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const ids: string[] = [];
    for (let index = 0; index < 3; index += 1) {
      ids.push((await upload(png, { name: `${index}.png` })).id);
    }
    const places = (textBytes: number): string[] =>
      attachments.plan(plan(ids, textBytes)).map((entry) => entry.place);
    expect(places(10)).toEqual(["inline", "inline", "folder"]);
    expect(places(6 * MB)).toEqual(["inline", "folder", "folder"]);
    const worst = 6 * MB + Math.ceil((4 * MB * 4) / 3);
    expect(worst).toBeLessThan(16 * MB);
  });

  test("plan takes each file once, from this session, while it is unsent", async () => {
    const { attachments, upload } = await shelf();
    const mine = await upload(new Uint8Array(3));
    const elsewhere = await upload(new Uint8Array(3), { session: "s_2" });
    const foreign = await upload(new Uint8Array(3), { user: "mert", session: "s_3" });
    for (const ids of [[elsewhere.id], [foreign.id], [mine.id, crypto.randomUUID()]]) {
      expect(() => attachments.plan(plan(ids))).toThrow("a file is no longer on the hub; attach it again");
    }
    expect(() => attachments.plan(plan([mine.id, mine.id]))).toThrow("different files");
    const planned = attachments.plan(plan([mine.id]));
    attachments.claim(planned, "op-1");
    expect(() => attachments.plan(plan([mine.id]))).toThrow("already sent");
    expect(() => attachments.claim(planned, "op-2")).toThrow("already sent");
    expect(attachments.ofMessage("s_1", "op-1")).toMatchObject([{ id: mine.id, place: "folder" }]);
  });
});

describe("folders on machines", () => {
  test("a deleted session's folder is tried again until the machine answers", async () => {
    const { folders, machine, folderRows } = await shelf();
    machine.files.set("/home/dev/shop/.tmp/apex-hub/s_1/1a2b3c4d-a.txt", Buffer.from("x"));
    machine.files.set("/home/dev/shop/.tmp/apex-hub/s_2/1a2b3c4d-a.txt", Buffer.from("x"));
    folders.used("s_1", "g_1", "~/shop");
    folders.used("s_2", "g_1", "~/shop");
    machine.offline = true;
    await folders.drop("s_1");
    await folders.retry();
    expect([folderRows(), machine.files.size]).toEqual([["s_1", "s_2"], 2]);
    machine.offline = false;
    await folders.retry();
    expect(folderRows()).toEqual(["s_2"]);
    expect([...machine.files.keys()]).toEqual(["/home/dev/shop/.tmp/apex-hub/s_2/1a2b3c4d-a.txt"]);
    await folders.drop("s_unknown");
    expect(machine.removals).toHaveLength(1);
  });

  test("blocked access is left alone for now, removed access for good, and nothing is tried after 30 days", async () => {
    const { folders, machine, folderRows, world } = await shelf();
    for (const sessionId of ["s_1", "s_2"]) {
      folders.used(sessionId, "g_1", "~");
      world.access = "blocked";
      await folders.drop(sessionId);
    }
    expect([folderRows(), machine.removals]).toEqual([["s_1", "s_2"], []]);
    world.now += KEEP_TRYING_MS;
    world.access = "open";
    await folders.retry();
    expect([folderRows(), machine.removals]).toEqual([[], []]);
    folders.used("s_1", "g_1", "~");
    world.access = "gone";
    await folders.drop("s_1");
    expect([folderRows(), machine.removals]).toEqual([[], []]);
  });

  test("removing waits for a save of the same session, and a stopped hub removes nothing", async () => {
    const { folders, machine } = await shelf();
    const order: string[] = [];
    folders.used("s_1", "g_1", "~");
    const saving = folders.alone("s_1", async () => {
      await Bun.sleep(20);
      order.push(`saved ${machine.removals.length}`);
    });
    const removing = folders.drop("s_1").then(() => order.push(`removed ${machine.removals.length}`));
    await Promise.all([saving, removing]);
    expect(order).toEqual(["saved 0", "removed 1"]);
    folders.used("s_2", "g_1", "~");
    folders.stop();
    await folders.drop("s_2");
    expect(machine.removals).toHaveLength(1);
  });

  test("a session that vanished without its hook is noticed at the start", async () => {
    const { folders, machine, folderRows } = await shelf();
    folders.used("s_1", "g_1", "~");
    folders.used("s_8", "g_1", "~");
    folders.dropMissing((sessionId) => sessionId === "s_1");
    await folders.retry();
    expect(folderRows()).toEqual(["s_1"]);
    expect(machine.removals).toEqual(["/home/dev/.tmp/apex-hub/s_8"]);
  });

  test("the hub's own folder of a session goes at once", async () => {
    const { attachments, upload, dir } = await shelf();
    await upload(new Uint8Array(3));
    await attachments.dropSession("s_1");
    expect(existsSync(join(dir, "s_1"))).toBe(false);
    expect(attachments.dropSession("../x")).rejects.toThrow("invalid session id");
  });
});
