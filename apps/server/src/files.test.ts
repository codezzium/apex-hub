import { afterEach, describe, expect, test } from "bun:test";
import { readdir, readFile } from "node:fs/promises";
import { connect } from "node:net";
import { join } from "node:path";
import { UploadResultSchema, uploadPath } from "@apex-hub/protocol";
import { AUTH } from "@apex-hub/server-identity";
import { SESSIONS } from "@apex-hub/server-sessions";
import { contentDisposition, countedBody } from "./files";
import { serveHub } from "./start";
import { boot, cleanup, people, uuid, type World, world } from "./test-support";

const servers: { stop(close?: boolean): Promise<void> }[] = [];

afterEach(async () => {
  for (const server of servers.splice(0)) {
    await server.stop(true);
  }
  await cleanup();
});

const ORIGIN = "https://hub.test";
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const OWN = { origin: ORIGIN, "sec-fetch-site": "same-origin" };
const PAGE = { "sec-fetch-site": "same-origin" };

interface Reply {
  readonly status: number;
  readonly code: string | null;
  readonly headers: Headers;
  readonly body: Uint8Array;
}

async function open() {
  const w = await world();
  const hub = await boot(w);
  const { ayse, mert, ayseGrant, mertGrant } = await people(hub);
  const signIn = async (userId: string): Promise<string> => {
    const token = hub.service(AUTH).issueLink(userId, "setup");
    const response = await hub.fetch(
      new Request(`${ORIGIN}/api/auth/link/use`, {
        method: "POST",
        headers: { host: "hub.test", origin: ORIGIN, "content-type": "application/json" },
        body: JSON.stringify({ token, password: "uzun-bir-parola-42" }),
      }),
    );
    return response.headers.get("set-cookie")?.split(";")[0] ?? "";
  };
  const reply = async (response: Response): Promise<Reply> => {
    const body = new Uint8Array(await response.arrayBuffer());
    let code: string | null = null;
    if (response.headers.get("content-type")?.startsWith("application/json") === true) {
      const parsed: unknown = JSON.parse(new TextDecoder().decode(body));
      const err = typeof parsed === "object" && parsed !== null ? Reflect.get(parsed, "err") : null;
      const found = typeof err === "object" && err !== null ? Reflect.get(err, "code") : null;
      code = typeof found === "string" ? found : null;
    }
    return { status: response.status, code, headers: response.headers, body };
  };
  const post = async (
    path: string,
    headers: Record<string, string>,
    body: Uint8Array<ArrayBuffer> | string | ReadableStream<Uint8Array> = PNG,
  ): Promise<Reply> =>
    reply(
      await hub.fetch(
        new Request(`${ORIGIN}${path}`, {
          method: "POST",
          headers: { host: "hub.test", "content-type": "application/octet-stream", ...headers },
          body,
        }),
      ),
    );
  const get = async (path: string, headers: Record<string, string>): Promise<Reply> =>
    reply(await hub.fetch(new Request(`${ORIGIN}${path}`, { headers: { host: "hub.test", ...headers } })));
  const ayseCookie = await signIn(ayse.id);
  const mertCookie = await signIn(mert.id);
  const session = hub.service(SESSIONS).create(ayse.id, { grantId: ayseGrant.id, cwd: "~/shop" });
  const mertSession = hub.service(SESSIONS).create(mert.id, { grantId: mertGrant.id, cwd: "~" });
  const upload = async (
    name: string,
    body: Uint8Array<ArrayBuffer> | string,
    id = uuid(),
  ): Promise<string> => {
    const sent = await post(uploadPath(session.id, id, name), { ...OWN, cookie: ayseCookie }, body);
    expect(sent.status).toBe(200);
    return UploadResultSchema.parse(JSON.parse(new TextDecoder().decode(sent.body))).file.id;
  };
  const rows = (): number =>
    hub.db.query<{ n: number }, []>("SELECT count(*) AS n FROM attachments").get()?.n ?? -1;
  return { w, hub, ayse, mert, ayseCookie, mertCookie, session, mertSession, post, get, upload, rows };
}

async function stored(w: World): Promise<string[]> {
  const entries = await readdir(join(w.dir, "attachments"), { withFileTypes: true, recursive: true }).catch(
    () => [],
  );
  return entries.filter((entry) => entry.isFile()).map((entry) => entry.name);
}

describe("who may upload", () => {
  test("only the hub's own page with a signed-in cookie gets a file in", async () => {
    const { w, ayseCookie: cookie, session, post, rows } = await open();
    const path = (): string => uploadPath(session.id, uuid(), "a.png");
    const refused: readonly [Record<string, string>, number][] = [
      [{ cookie }, 401],
      [{ ...OWN }, 401],
      [{ cookie: "__Host-apex_u=AAAAAAAAAAAAAAAAAAAAAAAAAAAA", ...OWN }, 401],
      [{ cookie, "sec-fetch-site": "same-origin" }, 401],
      [{ cookie, "sec-fetch-site": "none" }, 401],
      [{ cookie, "sec-fetch-site": "same-site" }, 401],
      [{ cookie, "sec-fetch-site": "cross-site" }, 403],
      [{ cookie, origin: ORIGIN, "sec-fetch-site": "cross-site" }, 403],
      [{ cookie, origin: "https://evil.test", "sec-fetch-site": "cross-site" }, 403],
      [{ cookie, origin: "https://evil.test" }, 403],
      [{ cookie, origin: "https://preview.hub.test", "sec-fetch-site": "same-site" }, 403],
      [{ cookie, origin: "https://hub.test:8443", "sec-fetch-site": "same-site" }, 403],
      [{ cookie, origin: "http://hub.test" }, 403],
      [{ cookie, origin: "null" }, 403],
    ];
    for (const [headers, status] of refused) {
      expect([JSON.stringify(headers), (await post(path(), headers)).status]).toEqual([
        JSON.stringify(headers),
        status,
      ]);
    }
    for (const type of [
      "multipart/form-data; boundary=x",
      "text/plain",
      "application/x-www-form-urlencoded",
      "application/json",
      "",
    ]) {
      expect((await post(path(), { ...OWN, cookie, "content-type": type })).status).toBe(400);
    }
    expect([rows(), await stored(w)]).toEqual([0, []]);
    expect((await post(path(), { ...OWN, cookie })).status).toBe(200);
    expect((await post(path(), { origin: ORIGIN, cookie })).status).toBe(200);
    expect(rows()).toBe(2);
  });

  test("a session of somebody else, a bad id and an unknown module take nothing", async () => {
    const { w, ayseCookie: cookie, session, mertSession, post, rows } = await open();
    const headers = { ...OWN, cookie };
    expect((await post(uploadPath(mertSession.id, uuid(), "a.png"), headers)).status).toBe(404);
    expect((await post(uploadPath("s_unknown", uuid(), "a.png"), headers)).status).toBe(404);
    for (const id of ["", "CLAUDE.md", "../../x", uuid().toUpperCase(), `${uuid()}/x`]) {
      expect((await post(uploadPath(session.id, id, "a.png"), headers)).status).toBe(400);
    }
    expect((await post(`/api/file/attachments?sessionId=${session.id}&id=${uuid()}`, headers)).status).toBe(
      400,
    );
    expect(
      (await post(uploadPath(session.id, uuid(), "a").replace("attachments", "x"), headers)).status,
    ).toBe(404);
    expect([rows(), await stored(w)]).toEqual([0, []]);
  });
});

describe("who may open a file", () => {
  test("the owner's own page may, other sites, sibling subdomains and other people may not", async () => {
    const { ayseCookie: cookie, mertCookie, upload, get } = await open();
    const path = `/api/file/attachments/${await upload("a.png", PNG)}`;
    const answers: readonly [Record<string, string>, number][] = [
      [{ cookie, "sec-fetch-site": "same-origin" }, 200],
      [{ cookie, "sec-fetch-site": "none" }, 200],
      [{ cookie, origin: ORIGIN }, 200],
      [{ cookie, ...OWN }, 200],
      [{ cookie }, 403],
      [{ cookie, "sec-fetch-site": "same-site" }, 403],
      [{ cookie, "sec-fetch-site": "cross-site" }, 403],
      [{ cookie, "sec-fetch-site": "" }, 403],
      [{ cookie, "sec-fetch-site": "same-site", origin: ORIGIN }, 403],
      [{ cookie, "sec-fetch-site": "same-site", origin: "https://preview.hub.test" }, 403],
      [{ cookie, "sec-fetch-site": "same-origin", origin: "https://evil.test" }, 403],
      [{ cookie, origin: "null" }, 403],
      [{ ...PAGE }, 401],
      [{ cookie: mertCookie, ...PAGE }, 404],
    ];
    for (const [headers, status] of answers) {
      const reply = await get(path, headers);
      expect([JSON.stringify(headers), reply.status]).toEqual([JSON.stringify(headers), status]);
      expect(reply.headers.get("access-control-allow-origin")).toBeNull();
      if (status !== 200) {
        expect(new TextDecoder().decode(reply.body)).toStartWith('{"ok":false');
      }
    }
    for (const id of [uuid(), "CLAUDE.md", "..%2f..%2fhub.db", "%2e%2e", "x%00"]) {
      expect((await get(`/api/file/attachments/${id}`, { cookie, ...PAGE })).status).toBe(404);
    }
    expect((await get("/api/file/attachments", { cookie, ...PAGE })).status).toBe(404);
  });

  test("a signed-out cookie opens nothing", async () => {
    const { hub, ayseCookie: cookie, upload, get } = await open();
    const path = `/api/file/attachments/${await upload("a.png", PNG)}`;
    hub.service(AUTH).signOut(cookie.split("=")[1] ?? "");
    expect((await get(path, { cookie, ...PAGE })).status).toBe(401);
  });

  test("a file is shown from the browser's cache only after the hub said yes again", async () => {
    const { hub, ayseCookie: cookie, mertCookie, upload, get } = await open();
    const path = `/api/file/attachments/${await upload("a.png", PNG)}`;
    const etag = (await get(path, { cookie, ...PAGE })).headers.get("etag") ?? "";
    const again = await get(path, { cookie, ...PAGE, "if-none-match": etag });
    expect([again.status, again.body.byteLength]).toEqual([304, 0]);
    expect((await get(path, { cookie: mertCookie, ...PAGE, "if-none-match": etag })).status).toBe(404);
    hub.service(AUTH).signOut(cookie.split("=")[1] ?? "");
    expect((await get(path, { cookie, ...PAGE, "if-none-match": etag })).status).toBe(401);
  });

  test("only the four image types open in the browser; SVG, HTML, PDF and the rest are downloads", async () => {
    const { ayseCookie: cookie, upload, get } = await open();
    const samples: readonly [string, Uint8Array<ArrayBuffer> | string, string, string][] = [
      ["a.png", PNG, "image/png", "inline"],
      ["b.jpg", new Uint8Array([0xff, 0xd8, 0xff, 0xe0]), "image/jpeg", "inline"],
      ["c.gif", "GIF89a", "image/gif", "inline"],
      ["d.webp", "RIFF\x01\x01\x01\x01WEBP", "image/webp", "inline"],
      ["e.svg", "<svg onload='alert(1)'/>", "text/plain; charset=utf-8", "attachment"],
      ["f.html", "<script>alert(1)</script>", "text/plain; charset=utf-8", "attachment"],
      ["image.png", "<script>alert(1)</script>", "text/plain; charset=utf-8", "attachment"],
      ["g.pdf", "%PDF-1.7", "application/pdf", "attachment"],
      ["h.bin", new Uint8Array([0, 1, 2]), "application/octet-stream", "attachment"],
      ["i.zip", new Uint8Array([0x50, 0x4b, 3, 4]), "application/octet-stream", "attachment"],
      ["empty", "", "text/plain; charset=utf-8", "attachment"],
    ];
    for (const [name, content, type, way] of samples) {
      const id = await upload(name, content);
      const reply = await get(`/api/file/attachments/${id}`, { cookie, ...PAGE });
      const bytes = typeof content === "string" ? new TextEncoder().encode(content) : content;
      expect([name, reply.status, reply.headers.get("content-type")]).toEqual([name, 200, type]);
      expect(Buffer.from(reply.body).equals(Buffer.from(bytes))).toBe(true);
      expect(reply.headers.get("content-disposition")).toBe(
        `${way}; filename="${name}"; filename*=UTF-8''${name}`,
      );
      expect(reply.headers.get("content-length")).toBe(String(bytes.length));
      expect(reply.headers.get("x-content-type-options")).toBe("nosniff");
      expect(reply.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");
      expect(reply.headers.get("cache-control")).toBe("private, no-cache");
      expect(reply.headers.get("cross-origin-resource-policy")).toBe("same-origin");
      expect(reply.headers.get("x-frame-options")).toBe("DENY");
    }
  });

  test("a hostile name cannot leave its header, its folder or its line", async () => {
    const { w, ayseCookie: cookie, session, upload, get, hub } = await open();
    const name = `../..\\x/a"; filename="evil.html\r\nSet-Cookie: a=b\0 şu*'(1).png`;
    const id = await upload(name, PNG);
    const reply = await get(`/api/file/attachments/${id}`, { cookie, ...PAGE });
    const header = reply.headers.get("content-disposition") ?? "";
    expect(header).toBe(
      `inline; filename="a__ filename__evil.htmlSet-Cookie_ a_b _u___1_.png"; filename*=UTF-8''a%22%3B%20filename%3D%22evil.htmlSet-Cookie%3A%20a%3Db%20%C5%9Fu%2A%27%281%29.png`,
    );
    expect(reply.headers.get("set-cookie")).toBeNull();
    expect(await readdir(join(w.dir, "attachments"))).toEqual([session.id]);
    expect(await stored(w)).toEqual([id]);
    const row = hub.db.query<{ name: string }, [string]>("SELECT name FROM attachments WHERE id = ?").get(id);
    expect(row?.name).toBe(`a"; filename="evil.htmlSet-Cookie: a=b şu*'(1).png`);
    expect(contentDisposition("\uD83D\u202E\u2028.txt", false)).toBe(
      `attachment; filename="_.txt"; filename*=UTF-8''%EF%BF%BD.txt`,
    );
  });
});

describe("counting bytes", () => {
  const streamed = (parts: readonly Uint8Array[], fail = false): ReadableStream<Uint8Array> => {
    const queue = [...parts];
    return new ReadableStream({
      pull(controller) {
        const next = queue.shift();
        if (next !== undefined) {
          controller.enqueue(next);
        } else if (fail) {
          controller.error(new Error("the phone lost its signal"));
        } else {
          controller.close();
        }
      },
    });
  };
  const MB = 1024 * 1024;

  test("a file over 50 MB is refused while it comes in, whatever length was announced, and leaves nothing", async () => {
    const { w, ayseCookie: cookie, session, post, rows } = await open();
    const part = new Uint8Array(MB);
    const path = (): string => uploadPath(session.id, uuid(), "big.bin");
    const over = Array.from({ length: 51 }, () => part);
    const headers = { ...OWN, cookie };
    const quiet = await post(path(), headers, streamed(over));
    expect([quiet.status, quiet.code]).toEqual([413, "invalid"]);
    expect((await post(path(), { ...headers, "content-length": "10" }, streamed(over))).status).toBe(413);
    let read = 0;
    const honest = new ReadableStream<Uint8Array>({
      pull(controller) {
        read += 1;
        controller.enqueue(part);
      },
    });
    const announced = await post(path(), { ...headers, "content-length": String(51 * MB) }, honest);
    expect(announced.status).toBe(413);
    expect(read).toBeLessThan(3);
    expect([rows(), await stored(w)]).toEqual([0, []]);
    expect((await post(path(), headers, streamed(over.slice(1)))).status).toBe(200);
    expect(rows()).toBe(1);
  });

  test("an upload that is cut leaves nothing behind", async () => {
    const { w, ayseCookie: cookie, session, post, rows } = await open();
    const path = (): string => uploadPath(session.id, uuid(), "a.bin");
    const headers = { ...OWN, cookie };
    const broken = await post(path(), headers, streamed([new Uint8Array(MB)], true));
    expect([broken.status, broken.code]).toEqual([503, "delivery_failed"]);
    const short = await post(
      path(),
      { ...headers, "content-length": "2000" },
      streamed([new Uint8Array(1000)]),
    );
    expect([short.status, short.code]).toEqual([503, "delivery_failed"]);
    expect([rows(), await stored(w)]).toEqual([0, []]);
  });

  test("the op route still stops at 8 MB, by counting", async () => {
    const { ayseCookie: cookie, post } = await open();
    const headers = { ...OWN, cookie, "content-type": "application/json" };
    const part = new Uint8Array(MB).fill(0x20);
    const over = await post(
      "/api/op/sessions.list",
      headers,
      streamed(Array.from({ length: 9 }, () => part)),
    );
    expect(over.status).toBe(413);
    const lying = { ...headers, "content-length": "2" };
    const hidden = await post(
      "/api/op/sessions.list",
      lying,
      streamed(Array.from({ length: 9 }, () => part)),
    );
    expect(hidden.status).toBe(413);
    const small = new TextEncoder().encode('{"args":{}}');
    const fits = await post("/api/op/sessions.list", headers, streamed([part, small]));
    expect(fits.status).toBe(200);
  });

  test("a counted body gives every byte once", async () => {
    const request = new Request(ORIGIN, { method: "POST", body: streamed([PNG, PNG]) });
    const parts: number[] = [];
    for await (const chunk of countedBody(request, 100)) {
      parts.push(chunk.length);
    }
    expect(parts).toEqual([PNG.length, PNG.length]);
  });
});

describe("over a real connection", () => {
  async function listen() {
    const opened = await open();
    const server = serveHub(opened.hub, { hostname: "127.0.0.1", port: 0 });
    servers.push(server);
    const origin = `http://127.0.0.1:${server.port}`;
    return { ...opened, port: server.port ?? 0, origin };
  }

  test("20 MB goes in and comes out unchanged, whole or in part, with one content-disposition", async () => {
    const { origin, port, session, ayseCookie: cookie, w } = await listen();
    const id = uuid();
    const data = new Uint8Array(20 * 1024 * 1024).map((_, index) => (index * 31) % 251);
    const sent = await fetch(`${origin}${uploadPath(session.id, id, "büyük.bin")}`, {
      method: "POST",
      headers: { cookie, origin, "content-type": "application/octet-stream" },
      body: data,
    });
    expect(sent.status).toBe(200);
    const onDisk = await readFile(join(w.dir, "attachments", session.id, id));
    expect(onDisk.equals(Buffer.from(data))).toBe(true);
    const back = await fetch(`${origin}/api/file/attachments/${id}`, {
      headers: { cookie, "sec-fetch-site": "same-origin" },
    });
    expect([back.status, back.headers.get("content-length")]).toEqual([200, String(data.length)]);
    expect(Buffer.from(await back.arrayBuffer()).equals(Buffer.from(data))).toBe(true);
    const some = await fetch(`${origin}/api/file/attachments/${id}`, {
      headers: { cookie, "sec-fetch-site": "same-origin", range: "bytes=5-9" },
    });
    expect([some.status, some.headers.get("content-range")]).toEqual([206, `bytes 5-9/${data.length}`]);
    expect([...new Uint8Array(await some.arrayBuffer())]).toEqual([...data.subarray(5, 10)]);
    const head = await new Promise<string>((resolve) => {
      let text = "";
      const socket = connect(port, "127.0.0.1", () => {
        socket.write(
          `HEAD /api/file/attachments/${id} HTTP/1.1\r\nhost: 127.0.0.1:${port}\r\ncookie: ${cookie}\r\nsec-fetch-site: same-origin\r\nconnection: close\r\n\r\n`,
        );
      });
      socket.on("data", (chunk) => {
        text += chunk.toString("latin1");
      });
      socket.on("close", () => resolve(text));
    });
    expect(head.match(/^content-disposition:/gim)).toHaveLength(1);
    expect(head.match(/^content-type:/gim)).toHaveLength(1);
  });

  test("a connection that drops in the middle of an upload leaves nothing behind", async () => {
    const { origin, port, session, ayseCookie: cookie, w, rows, hub } = await listen();
    const drop = (head: string, body: string): Promise<void> =>
      new Promise((resolve) => {
        const path = uploadPath(session.id, uuid(), "a.bin");
        const socket = connect(port, "127.0.0.1", () => {
          socket.write(
            `POST ${path} HTTP/1.1\r\nhost: 127.0.0.1:${port}\r\norigin: ${origin}\r\ncookie: ${cookie}\r\ncontent-type: application/octet-stream\r\n${head}\r\n\r\n${body}`,
          );
          setTimeout(() => socket.destroy(), 100);
        });
        socket.on("close", () => resolve());
      });
    await drop("content-length: 100000", "a".repeat(5000));
    await drop("transfer-encoding: chunked", `1388\r\n${"a".repeat(5000)}\r\n`);
    await Bun.sleep(150);
    expect([rows(), await stored(w)]).toEqual([0, []]);
    expect(hub.registries.files.owners()).toEqual(["attachments", "files"]);
  });
});
