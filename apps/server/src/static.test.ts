import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createStaticHandler } from "./static";

let root = "";
let outside = "";
let serve: (request: Request) => Promise<Response>;

beforeAll(async () => {
  const base = await mkdtemp(join(tmpdir(), "apex-static-"));
  root = join(base, "dist");
  outside = base;
  await mkdir(join(root, "assets"), { recursive: true });
  await writeFile(join(root, "index.html"), "<!doctype html><title>hub</title>");
  await writeFile(join(root, "assets", "app-1a2b.js"), "console.log(1)");
  await writeFile(join(root, "robots.txt"), "no");
  await writeFile(join(base, "secret.txt"), "secret");
  serve = createStaticHandler(root);
});

afterAll(async () => {
  await rm(outside, { recursive: true, force: true });
});

const get = (path: string, method = "GET") => serve(new Request(`https://hub.test${path}`, { method }));

describe("static files", () => {
  test("serves files with long cache for hashed assets and no-cache otherwise", async () => {
    const asset = await get("/assets/app-1a2b.js");
    expect(asset.status).toBe(200);
    expect(await asset.text()).toBe("console.log(1)");
    expect(asset.headers.get("cache-control")).toContain("immutable");
    expect(asset.headers.get("content-type")).toContain("javascript");
    const robots = await get("/robots.txt");
    expect(robots.headers.get("cache-control")).toBe("no-cache");
  });

  test("falls back to index.html for app routes but not for missing files", async () => {
    for (const path of ["/", "/index.html", "/sessions/s_1", "/setup", "/administrator", "/admin/machines"]) {
      const response = await get(path);
      expect(response.status).toBe(200);
      expect(await response.text()).toContain("<title>hub</title>");
      expect(response.headers.get("cache-control")).toBe("no-cache");
    }
    for (const path of ["/admin", "/admin/"]) {
      const moved = await get(path);
      expect([moved.status, moved.headers.get("location")]).toEqual([302, "/#/admin"]);
    }
    expect((await get("/assets/missing.js")).status).toBe(404);
  });

  test("never leaves the folder", async () => {
    for (const path of [
      "/../secret.txt",
      "/%2e%2e/secret.txt",
      "/assets/..%2f..%2fsecret.txt",
      "/%2e%2e%5csecret.txt",
    ]) {
      const response = await get(path);
      expect(await response.text()).not.toBe("secret");
    }
    expect((await get("/%00")).status).toBe(400);
    expect((await get("/%E0%A4%A")).status).toBe(400);
  });

  test("answers HEAD without a body and refuses other methods", async () => {
    const head = await get("/robots.txt", "HEAD");
    expect(head.status).toBe(200);
    expect(await head.text()).toBe("");
    const post = await get("/", "POST");
    expect(post.status).toBe(405);
  });
});
