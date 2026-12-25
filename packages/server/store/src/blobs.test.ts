import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type BlobRoot, createBlobRoot } from "./blobs";

let dir = "";
let root: BlobRoot;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "apex-blobs-"));
  root = createBlobRoot(dir);
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("blob store", () => {
  test("stores, lists, reads and removes blobs", async () => {
    const blobs = root.forModule("fixture");
    await blobs.put("s_1", "b.txt", "bee");
    await blobs.put("s_1", "a.bin", new Uint8Array([0, 1, 255]));
    expect(await blobs.list("s_1")).toEqual(["a.bin", "b.txt"]);
    expect(await blobs.get("s_1", "a.bin")).toEqual(new Uint8Array([0, 1, 255]));
    expect(new TextDecoder().decode((await blobs.get("s_1", "b.txt")) ?? new Uint8Array())).toBe("bee");
    expect(await blobs.remove("s_1", "a.bin")).toBe(true);
    expect(await blobs.remove("s_1", "a.bin")).toBe(false);
    expect(await blobs.get("s_1", "a.bin")).toBeNull();
    expect(await blobs.list("s_unknown")).toEqual([]);
  });

  test("overwrites atomically and leaves no temp files", async () => {
    const blobs = root.forModule("fixture");
    await Promise.all(Array.from({ length: 20 }, (_, i) => blobs.put("s_1", "same", `v${i}`)));
    const value = new TextDecoder().decode((await blobs.get("s_1", "same")) ?? new Uint8Array());
    expect(value).toMatch(/^v\d+$/);
    expect(await readdir(join(dir, "s_1", "fixture"))).toEqual(["same"]);
  });

  test("modules cannot see each other's blobs", async () => {
    await root.forModule("one").put("s_1", "x", "1");
    expect(await root.forModule("two").get("s_1", "x")).toBeNull();
    expect(await root.forModule("two").list("s_1")).toEqual([]);
  });

  test("removing a session removes every module's blobs", async () => {
    await root.forModule("one").put("s_1", "x", "1");
    await root.forModule("two").put("s_1", "y", "2");
    await root.forModule("one").put("s_2", "z", "3");
    await root.removeSession("s_1");
    expect(await root.forModule("one").list("s_1")).toEqual([]);
    expect(await root.forModule("two").list("s_1")).toEqual([]);
    expect(await root.forModule("one").list("s_2")).toEqual(["z"]);
    await root.removeSession("s_never");
  });

  test("rejects names and ids that could leave the folder", async () => {
    const blobs = root.forModule("fixture");
    for (const name of ["..", ".hidden", "a/b", "a\\b", "", "x".repeat(201), "/etc/passwd"]) {
      await expect(blobs.put("s_1", name, "x")).rejects.toThrow("invalid blob name");
    }
    for (const sessionId of ["..", "a/b", "", "s 1", "x".repeat(129)]) {
      await expect(blobs.put(sessionId, "ok", "x")).rejects.toThrow("invalid session id");
      await expect(root.removeSession(sessionId)).rejects.toThrow("invalid session id");
    }
    expect(() => root.forModule("../x")).toThrow("invalid module id");
    expect(await readdir(dir)).toEqual([]);
  });
});
