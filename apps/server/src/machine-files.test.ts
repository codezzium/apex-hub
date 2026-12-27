import { afterEach, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import {
  LOOK_BYTES,
  type MachineFile,
  type MachineFileView,
  machineFilePath,
  reasonText,
} from "@apex-hub/protocol";
import { DiskOfFiles } from "@apex-hub/server-files/testing";
import { FLEET } from "@apex-hub/server-fleet";
import { AUTH } from "@apex-hub/server-identity";
import type { Clock } from "@apex-hub/server-kernel";
import { serveHub } from "./start";
import { boot, cleanup, data, op, people, until, uuid, world } from "./test-support";

const MB = 1024 * 1024;
const LONG = 20_000;
const ORIGIN = "https://hub.test";
const PAGE = { host: "hub.test", "sec-fetch-site": "same-origin" };
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const servers: { stop(close?: boolean): Promise<void> }[] = [];

afterEach(async () => {
  for (const server of servers.splice(0)) {
    await server.stop(true);
  }
  await cleanup();
});

async function start() {
  let ahead = 0;
  const clock: Clock = { now: () => Date.now() + ahead };
  const w = await world();
  const hub = await boot(w, {}, clock);
  const { ayse, mert, ayseGrant } = await people(hub);
  const disk = new DiskOfFiles();
  hub.service(FLEET).setConnector(() => disk.transport);
  const { id: sessionId } = await data<{ id: string }>(
    hub,
    ayse.id,
    "sessions.create",
    { grantId: ayseGrant.id, cwd: "/home/dev/shop" },
    uuid(),
  );
  const cookieOf = async (userId: string): Promise<string> => {
    const response = await hub.fetch(
      new Request(`${ORIGIN}/api/auth/link/use`, {
        method: "POST",
        headers: { host: "hub.test", origin: ORIGIN, "content-type": "application/json" },
        body: JSON.stringify({
          token: hub.service(AUTH).issueLink(userId, "setup"),
          password: "uzun-bir-parola-42",
        }),
      }),
    );
    return response.headers.get("set-cookie")?.split(";")[0] ?? "";
  };
  const refused = async (name: string, path: string, userId = ayse.id): Promise<string | undefined> => {
    const { body } = await op(hub, userId, `files.${name}`, { sessionId, path });
    return body.ok ? "accepted" : (body.err?.detail?.problem ?? body.err?.code);
  };
  return {
    hub,
    disk,
    sessionId,
    ayse,
    mert,
    cookie: await cookieOf(ayse.id),
    otherCookie: await cookieOf(mert.id),
    look: (path: string) => data<MachineFileView>(hub, ayse.id, "files.look", { sessionId, path }),
    offer: (path: string) => data<MachineFile>(hub, ayse.id, "files.offer", { sessionId, path }),
    refused,
    get: (id: string, headers: Record<string, string>) =>
      hub.fetch(new Request(`${ORIGIN}${machineFilePath(id)}`, { headers })),
    later: (ms: number) => {
      ahead += ms;
    },
  };
}

describe("files of a machine", () => {
  test("text, pictures and other files are told apart, and long text is cut", async () => {
    const { disk, look, refused, mert } = await start();
    disk.put("/home/dev/shop/docs/ödeme planı.md", "\ufeff# Ödeme\r\n");
    disk.put("/home/dev/shop/a.png", PNG);
    disk.put("/home/dev/shop/a.svg", "<svg onload='alert(1)'/>");
    disk.put("/home/dev/shop/a.bin", new Uint8Array([1, 0, 2]));
    disk.put("/home/dev/shop/empty.txt", "");
    disk.put("/home/dev/shop/latin.txt", new Uint8Array([0x73, 0xfe, 0x6b]));
    disk.put("/home/dev/shop/long.log", `${"x".repeat(LOOK_BYTES - 1)}ş and more`);
    expect(await look("docs/ödeme planı.md")).toMatchObject({
      path: "/home/dev/shop/docs/ödeme planı.md",
      name: "ödeme planı.md",
      size: 13,
      kind: "text",
      text: "# Ödeme\r\n",
      cut: false,
    });
    expect((await look("~/shop/a.svg")).kind).toBe("text");
    expect(await look("a.png")).toMatchObject({ kind: "image", text: "" });
    expect(await look("a.bin")).toMatchObject({ kind: "binary", text: "" });
    expect(await look("empty.txt")).toMatchObject({ kind: "empty", size: 0 });
    expect((await look("latin.txt")).text).toBe("s\ufffdk");
    const long = await look("long.log");
    expect([long.cut, long.text.length, long.text.endsWith("x")]).toEqual([true, LOOK_BYTES - 1, true]);
    disk.answers.set("/home/dev/shop/src", "folder");
    expect(await refused("look", "src")).toBe("file_is_folder");
    expect(await refused("offer", "nope.md")).toBe("file_not_there");
    expect(await refused("look", "a\nb.md")).toBe("bad_input");
    expect(await refused("look", "a.png", mert.id)).toBe("session_gone");
    expect(disk.running).toBe(0);
  });

  test("a file is given only to the person who asked, never shown as a page and never kept", async () => {
    const { disk, offer, get, cookie, otherCookie, later } = await start();
    disk.put("/home/dev/shop/çizim.svg", "<svg/>");
    disk.put("/home/dev/shop/a.png", PNG);
    const { id, name, size } = await offer("çizim.svg");
    expect([name, size]).toEqual(["çizim.svg", 6]);
    const given = await get(id, { ...PAGE, cookie });
    expect(given.status).toBe(200);
    expect(await given.text()).toBe("<svg/>");
    expect(given.headers.get("content-disposition")).toBe(
      "attachment; filename=\"_izim.svg\"; filename*=UTF-8''%C3%A7izim.svg",
    );
    expect(given.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    expect(given.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");
    expect(given.headers.get("cache-control")).toBe("no-store");
    expect(given.headers.get("etag")).toBeNull();
    const picture = await get((await offer("a.png")).id, { ...PAGE, cookie, "if-none-match": `"${id}"` });
    expect(picture.headers.get("content-type")).toBe("image/png");
    expect(new Uint8Array(await picture.arrayBuffer())).toEqual(PNG);
    expect((await get(id, { ...PAGE, cookie: otherCookie })).status).toBe(404);
    expect((await get(id, PAGE)).status).toBe(401);
    expect((await get(id, { host: "hub.test", cookie, "sec-fetch-site": "cross-site" })).status).toBe(403);
    expect((await get(uuid(), { ...PAGE, cookie })).status).toBe(404);
    later(61 * 60 * 1000);
    const late: unknown = await (await get(id, { ...PAGE, cookie })).json();
    expect(JSON.stringify(late)).toContain(reasonText("file_link_old"));
    expect(disk.running).toBe(0);
  });

  test("a bare name that is not in the project is found beside the file named with it", async () => {
    const { hub, ayse, sessionId, disk } = await start();
    disk.put("/home/dev/shop/a.mp4", "a");
    disk.put("/out/a.mp4", "other");
    disk.put("/out/b.mp4", "b");
    disk.put("/out/two.mp4", "two");
    disk.answers.set("/home/dev/shop/two.mp4", "several");
    disk.answers.set("/home/dev/shop/src", "folder");
    const found = async (path: string, beside?: string): Promise<string | undefined> => {
      const args = { sessionId, path, ...(beside === undefined ? {} : { beside }) };
      const { body } = await op(hub, ayse.id, "files.offer", args);
      return body.ok
        ? (body.data as MachineFile).path
        : `${body.err?.detail?.problem} ${body.err?.detail?.params?.path ?? ""}`;
    };
    expect(await found("a.mp4", "/out/a.mp4")).toBe("/home/dev/shop/a.mp4");
    expect(await found("b.mp4", "/out/b.mp4")).toBe("/out/b.mp4");
    expect(await found("two.mp4", "/out/two.mp4")).toBe("/out/two.mp4");
    expect(await found("b.mp4")).toBe("file_not_there /home/dev/shop/b.mp4");
    expect(await found("gone.mp4", "/out/gone.mp4")).toBe("file_not_there /home/dev/shop/gone.mp4");
    expect(await found("src", "/out/b.mp4")).toBe("file_is_folder /home/dev/shop/src");
    expect(await found("b.mp4", "/out/b\n.mp4")).toStartWith("bad_input");
    expect(disk.running).toBe(0);
  });

  test("films, sounds and PDFs are told apart by what is in them", async () => {
    const { disk, look, offer, get, cookie } = await start();
    const film = Buffer.from("\0\0\0\x20ftypisom\0\0\x02\0isomiso2avc1mp41 and the rest", "latin1");
    disk.put("/home/dev/shop/film.mp4", film);
    disk.put("/home/dev/shop/ses.mp3", Buffer.from("ID3\x04\0\0\0\0\0\x23TSSE", "latin1"));
    disk.put("/home/dev/shop/plan.pdf", "%PDF-1.7\n");
    const kinds = await Promise.all(["film.mp4", "ses.mp3", "plan.pdf"].map(look));
    expect(kinds.map(({ kind, text }) => [kind, text])).toEqual([
      ["video", ""],
      ["audio", ""],
      ["pdf", ""],
    ]);
    const typeOf = (id: string, headers: Record<string, string> = {}): Promise<string | null> =>
      get(id, { ...PAGE, cookie, ...headers }).then(async (answer) => {
        await answer.arrayBuffer();
        return answer.headers.get("content-type");
      });
    expect(await Promise.all(kinds.map(({ id }) => typeOf(id)))).toEqual([
      "video/mp4",
      "audio/mpeg",
      "application/pdf",
    ]);
    expect(await typeOf(kinds[0]?.id ?? "", { range: "bytes=20-" })).toBe("video/mp4");
    const saved = await offer("film.mp4");
    expect(await typeOf(saved.id)).toBe("video/mp4");
    expect(await typeOf(saved.id, { range: "bytes=20-" })).toBe("application/octet-stream");
    await until(async () => disk.running === 0, "the end of the readings");
  });

  test("any part of a file can be asked for, and what is no part of it is refused", async () => {
    const { disk, look, get, cookie, otherCookie } = await start();
    const bytes = randomBytes(3 * MB);
    bytes.set(PNG);
    disk.put("/home/dev/shop/a.png", bytes);
    const { id } = await look("a.png");
    const part = async (range: string, headers: Record<string, string> = {}) => {
      const answer = await get(id, { ...PAGE, cookie, range, ...headers });
      return {
        status: answer.status,
        range: answer.headers.get("content-range"),
        length: answer.headers.get("content-length"),
        data: Buffer.from(await answer.arrayBuffer()),
      };
    };
    const size = bytes.length;
    for (const [asked, start, end] of [
      ["bytes=0-1", 0, 2],
      ["bytes=0-", 0, size],
      ["bytes=2000000-", 2_000_000, size],
      ["bytes=5-99999999", 5, size],
      ["bytes=-7", size - 7, size],
      ["bytes=-99999999", 0, size],
    ] as const) {
      const got = await part(asked);
      expect([got.status, got.range, got.length]).toEqual([
        206,
        `bytes ${start}-${end - 1}/${size}`,
        String(end - start),
      ]);
      expect(got.data.equals(bytes.subarray(start, end))).toBe(true);
    }
    for (const asked of [`bytes=${size}-`, "bytes=-0"]) {
      const none = await part(asked);
      expect([none.status, none.range, none.data.length]).toEqual([416, `bytes */${size}`, 0]);
    }
    for (const asked of ["bytes=9-5", "bytes=-", "bytes=0-1,5-6", "lines=0-1", "bytes=a-"]) {
      expect((await part(asked)).status).toBe(200);
    }
    expect((await part("bytes=0-1", { "if-range": '"x"' })).status).toBe(200);
    expect((await get(id, { ...PAGE, cookie: otherCookie, range: "bytes=0-1" })).status).toBe(404);
    await until(async () => disk.running === 0, "the end of the readings");
  });

  test("a player that names no origin is known by the page it came from", async () => {
    const { disk, look, get, cookie } = await start();
    disk.put("/home/dev/shop/a.png", PNG);
    const { id } = await look("a.png");
    const from = async (headers: Record<string, string>): Promise<number> =>
      (await get(id, { host: "hub.test", cookie, range: "bytes=0-1", ...headers })).status;
    expect(await from({ referer: `${ORIGIN}/#/s/1` })).toBe(206);
    expect(await from({})).toBe(403);
    expect(await from({ referer: "https://box-3000.hub.test/" })).toBe(403);
    expect(await from({ referer: "https://hub.test.evil.example/" })).toBe(403);
    expect(await from({ referer: "nonsense" })).toBe(403);
    expect(await from({ referer: `${ORIGIN}/`, "sec-fetch-site": "same-site" })).toBe(403);
    expect(await from({ referer: `${ORIGIN}/`, origin: "https://evil.example" })).toBe(403);
  });

  test("a link that is in use stays valid", async () => {
    const { disk, look, get, cookie, later } = await start();
    disk.put("/home/dev/shop/a.png", PNG);
    const { id } = await look("a.png");
    for (let at = 0; at < 3; at++) {
      later(50 * 60 * 1000);
      expect((await get(id, { ...PAGE, cookie })).status).toBe(200);
    }
    later(61 * 60 * 1000);
    expect((await get(id, { ...PAGE, cookie })).status).not.toBe(200);
  });

  test("four files at once from one machine, also when they are asked for in the same moment", async () => {
    const { disk, offer, look, refused } = await start();
    disk.put("/home/dev/shop/a.md", "a");
    disk.delayMs = 20;
    const answers = await Promise.all(Array.from({ length: 7 }, () => refused("offer", "a.md")));
    expect(answers.filter((answer) => answer === "accepted")).toHaveLength(4);
    expect(answers.filter((answer) => answer === "files_many")).toHaveLength(3);
    const looks = await Promise.all(Array.from({ length: 5 }, () => refused("look", "a.md")));
    expect(looks.filter((answer) => answer === "files_many")).toHaveLength(1);
    expect((await look("a.md")).text).toBe("a");
    expect((await offer("a.md")).size).toBe(1);
  });

  test("many links push out the oldest of the same person only", async () => {
    const { disk, offer, get, cookie } = await start();
    disk.put("/home/dev/shop/a.md", "a");
    const first = await offer("a.md");
    const second = await offer("a.md");
    for (let at = 0; at < 199; at++) {
      await offer("a.md");
    }
    expect((await get(first.id, { ...PAGE, cookie })).status).not.toBe(200);
    expect((await get(second.id, { ...PAGE, cookie })).status).toBe(200);
  });

  test(
    "a large file streams whole, and leaving in the middle ends the reading on the machine",
    async () => {
      const { hub, disk, offer, cookie, refused } = await start();
      const bytes = randomBytes(24 * MB);
      disk.put("/home/dev/shop/dump.tar", bytes);
      const server = serveHub(hub, { hostname: "127.0.0.1", port: 0 });
      servers.push(server);
      const headers = { "sec-fetch-site": "same-origin", cookie };
      const { id } = await offer("dump.tar");
      const link = `${server.url.origin}${machineFilePath(id)}`;
      const whole = await fetch(link, { headers });
      expect(Buffer.from(await whole.arrayBuffer()).equals(bytes)).toBe(true);
      expect(disk.running).toBe(0);

      const between = (first: number, last: number) =>
        fetch(link, { headers: { ...headers, range: `bytes=${first}-${last}` } });
      const known = await between(5, 5 + 3 * MB);
      expect([known.status, known.headers.get("content-length")]).toEqual([206, String(3 * MB + 1)]);
      expect(Buffer.from(await known.arrayBuffer()).equals(bytes.subarray(5, 6 + 3 * MB))).toBe(true);
      const large = await between(5, 24 * MB - 1);
      expect(Buffer.from(await large.arrayBuffer()).equals(bytes.subarray(5))).toBe(true);
      expect(disk.running).toBe(0);

      const leave = new AbortController();
      const before = disk.sent;
      const cut = await fetch(link, { headers, signal: leave.signal });
      await cut.body?.getReader().read();
      expect(disk.running).toBe(1);
      leave.abort();
      await until(async () => disk.running === 0, "the end of the reading");
      expect(disk.sent - before).toBeLessThan(bytes.length);

      const many = [1, 2, 3, 4].map(() => new AbortController());
      const answers = await Promise.all(many.map(({ signal }) => fetch(link, { headers, signal })));
      expect(answers.map(({ status }) => status)).toEqual([200, 200, 200, 200]);
      expect(await refused("offer", "dump.tar")).toBe("files_many");
      for (const one of many) {
        one.abort();
      }
      await until(async () => (await refused("offer", "dump.tar")) === "accepted", "room for the next one");

      const held = [1, 2, 3, 4].map(() => new AbortController());
      await Promise.all(held.map(({ signal }) => fetch(link, { headers, signal })));
      const jumps = Array.from({ length: 12 }, () => new AbortController());
      const left = jumps.map(({ signal }, at) =>
        fetch(link, { headers: { ...headers, range: `bytes=${at * MB}-` }, signal }).then(
          () => "came",
          () => "left",
        ),
      );
      const last = fetch(link, { headers: { ...headers, range: "bytes=20971520-" } });
      await Bun.sleep(100);
      for (const one of [...held, ...jumps]) {
        one.abort();
      }
      expect(new Set(await Promise.all(left))).toEqual(new Set(["left"]));
      const end = await last;
      expect(end.status).toBe(206);
      expect(Buffer.from(await end.arrayBuffer()).equals(bytes.subarray(20 * MB))).toBe(true);
      await until(async () => disk.running === 0, "the end of all readings");

      disk.cutAt = 5 * MB;
      const broken = await fetch(link, { headers })
        .then((answer) => answer.arrayBuffer())
        .then(
          () => "whole",
          () => "cut",
        );
      expect(broken).toBe("cut");
      expect(disk.running).toBe(0);
    },
    LONG,
  );
});
