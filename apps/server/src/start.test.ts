import { afterEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { memoryLogger } from "@apex-hub/server-kernel";
import { startHub } from "./start";

const folders: string[] = [];

afterEach(async () => {
  for (const folder of folders.splice(0)) {
    await rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("stopping the hub does not wait for open pages", async () => {
  const folder = await mkdtemp(join(tmpdir(), "apex-start-"));
  folders.push(folder);
  const log = memoryLogger();
  const env = {
    APEX_HUB_DATA: folder,
    APEX_HUB_HOST: "127.0.0.1",
    APEX_HUB_PORT: "0",
    APEX_HUB_CLAUDE_UPDATES: "0",
  };
  const hub = await startHub(env, log);
  const { origin, host, port } = new URL(hub.url);
  const said = log.entries.find((entry) => entry.message.startsWith("first run:"))?.message ?? "";
  const signed = await fetch(`${origin}/api/auth/first-run`, {
    method: "POST",
    headers: { "content-type": "application/json", origin },
    body: JSON.stringify({ code: said.slice(-9), username: "ayse", password: "doğru-at-pil-zımba" }),
  });
  const cookie = signed.headers.get("set-cookie")?.split(";")[0] ?? "";
  const opened = Promise.withResolvers<string>();
  const closed = Promise.withResolvers<void>();
  await Bun.connect({
    hostname: "127.0.0.1",
    port: Number(port),
    socket: {
      open(page) {
        page.write(
          [
            "GET /ws HTTP/1.1",
            `host: ${host}`,
            `origin: ${origin}`,
            `cookie: ${cookie}`,
            "connection: Upgrade",
            "upgrade: websocket",
            "sec-websocket-version: 13",
            `sec-websocket-key: ${Buffer.from("0123456789abcdef").toString("base64")}`,
            "\r\n",
          ].join("\r\n"),
        );
      },
      data: (_page, bytes) => opened.resolve(bytes.toString("latin1")),
      close: () => closed.resolve(),
    },
  });
  expect(await opened.promise).toStartWith("HTTP/1.1 101");
  const stopped = await Promise.race([hub.stop().then(() => true), Bun.sleep(3000).then(() => false)]);
  expect(stopped).toBe(true);
  await closed.promise;
});
