import { afterEach, describe, expect, test } from "bun:test";
import { fakeShells } from "@apex-hub/machine-terminals/testing";
import { INCUS_MANAGER } from "@apex-hub/protocol";
import { readTerminalTold, type TerminalSummary, type TerminalTold } from "@apex-hub/protocol/terminals";
import { FLEET } from "@apex-hub/server-fleet";
import { SPACE_CONSOLE } from "@apex-hub/server-spaces";
import type { Hub } from "./compose";
import { serveHub } from "./start";
import {
  boot,
  cleanup,
  data,
  hubs,
  op,
  people,
  type SessionView,
  uuid,
  type World,
  until as waitUntil,
  world,
} from "./test-support";

const servers: { stop(close?: boolean): Promise<void> }[] = [];
const sockets: WebSocket[] = [];
const SIZE = { cols: 80, rows: 24 };
const LOOK = { dark: true, foreground: "#ffffff", background: "#000000", cursor: "#ffffff" };

afterEach(async () => {
  for (const socket of sockets.splice(0)) {
    socket.close();
  }
  for (const server of servers.splice(0)) {
    await server.stop(true);
  }
  await cleanup();
});

async function until(met: () => boolean): Promise<void> {
  await waitUntil(async () => met(), "the terminal");
}

const newId = (): string => `t${crypto.randomUUID().replaceAll("-", "")}`;

async function start(w: World, shells = fakeShells()): Promise<{ hub: Hub; address: string }> {
  const hub = await boot(w, {}, undefined, (made) => made.service(FLEET).setConnector(() => shells));
  const server = serveHub(hub, { hostname: "127.0.0.1", port: 0 });
  servers.push(server);
  return { hub, address: `ws://127.0.0.1:${server.port}` };
}

class Window {
  readonly told: TerminalTold[] = [];
  text = "";
  opened = false;
  closed: number | null = null;
  readonly socket: WebSocket;

  constructor(address: string, userId: string | null, id: string, headers: Record<string, string> = {}) {
    this.socket = Reflect.construct(WebSocket, [
      `${address}/ws/terminals/${id}`,
      { headers: { ...(userId === null ? {} : { "x-test-user": userId }), ...headers } },
    ]);
    this.socket.binaryType = "arraybuffer";
    sockets.push(this.socket);
    this.socket.onopen = () => {
      this.opened = true;
      this.socket.send(JSON.stringify({ t: "hi", ...SIZE, take: true, look: LOOK }));
    };
    this.socket.onclose = ({ code }) => {
      this.closed = code;
    };
    this.socket.onmessage = ({ data: message }) => {
      if (typeof message !== "string") {
        this.text += new TextDecoder().decode(message);
        return;
      }
      const told = readTerminalTold(message);
      if (told !== null) {
        this.told.push(told);
        this.text += told.t === "snap" ? told.data : "";
      }
    };
  }

  type(text: string): void {
    this.socket.send(new TextEncoder().encode(text));
  }

  get end() {
    return this.told.find((one) => one.t === "end");
  }
}

async function sessionOf(hub: Hub, userId: string, grantId: string): Promise<SessionView> {
  return data<SessionView>(hub, userId, "sessions.create", { grantId, cwd: "/srv/app" }, uuid());
}

describe("terminals through the hub's address", () => {
  test("open beside a session, type, list and close", async () => {
    const { hub, address } = await start(await world());
    const { ayse, ayseGrant } = await people(hub);
    const session = await sessionOf(hub, ayse.id, ayseGrant.id);
    const id = newId();
    const opened = await data<TerminalSummary>(hub, ayse.id, "terminals.open", {
      id,
      beside: { sessionId: session.id },
      size: SIZE,
    });
    expect(opened).toMatchObject({
      id,
      grantId: ayseGrant.id,
      machineName: "dev box",
      home: "/srv/app",
      kept: true,
    });
    const window = new Window(address, ayse.id, id);
    await until(() => window.text.includes("$ "));
    window.type("echo merhaba dünya\r");
    await until(() => window.text.includes("\r\nmerhaba dünya\r\n"));
    expect(await data(hub, ayse.id, "terminals.list", {})).toMatchObject({ items: [{ id }] });
    window.type("sleep 9\r");
    await until(() => window.told.some((one) => one.t === "info" && one.busy));
    expect(await data(hub, ayse.id, "terminals.close", { id, sure: false })).toEqual({ busy: "sleep" });
    expect(await data(hub, ayse.id, "terminals.close", { id, sure: true })).toEqual({ busy: null });
    await until(() => window.end !== undefined && window.closed !== null);
    expect(window.end).toMatchObject({ how: "closed" });
    expect(await data(hub, ayse.id, "terminals.list", {})).toEqual({ items: [] });
  });

  test("only its own person, signed in, from the hub's own page", async () => {
    const { hub, address } = await start(await world());
    const { ayse, mert, ayseGrant, mertGrant } = await people(hub);
    const id = newId();
    const place = { grantId: ayseGrant.id, cwd: "/srv" };
    await data(hub, ayse.id, "terminals.open", { id, beside: place, size: SIZE });
    const stranger = new Window(address, mert.id, id);
    await until(() => stranger.closed !== null);
    expect(stranger.told).toEqual([{ t: "end", how: "gone", code: null, quick: false }]);
    const nobody = new Window(address, null, id);
    await until(() => nobody.closed !== null);
    expect(nobody.opened).toBe(false);
    const elsewhere = new Window(address, ayse.id, id, { origin: "https://evil.example" });
    await until(() => elsewhere.closed !== null);
    expect(elsewhere.opened).toBe(false);
    const refused = async (userId: string, name: string, args: object): Promise<string | undefined> =>
      (await op(hub, userId, name, args)).body.err?.detail?.problem;
    expect(await refused(mert.id, "terminals.open", { id: newId(), beside: place, size: SIZE })).toBe(
      "access_gone",
    );
    expect(
      await refused(mert.id, "terminals.open", { id: newId(), beside: { terminalId: id }, size: SIZE }),
    ).toBe("terminal_gone");
    const taken = { grantId: mertGrant.id, cwd: "/srv" };
    expect(await refused(mert.id, "terminals.open", { id, beside: taken, size: SIZE })).toBe("terminal_gone");
    expect(await data(hub, mert.id, "terminals.close", { id, sure: true })).toEqual({ busy: null });
    expect(await data(hub, ayse.id, "terminals.list", {})).toMatchObject({ items: [{ id }] });
    expect((await op(hub, ayse.id, "terminals.open", { id: "x", beside: place, size: SIZE })).status).toBe(
      400,
    );
  });

  test("a machine user that could reach other people's containers gets no terminal", async () => {
    const { hub, address } = await start(await world());
    const { ayse, mert, ayseGrant } = await people(hub);
    const session = await sessionOf(hub, ayse.id, ayseGrant.id);
    const id = newId();
    const place = { grantId: ayseGrant.id, cwd: "/srv" };
    await data(hub, ayse.id, "terminals.open", { id, beside: place, size: SIZE });
    const window = new Window(address, ayse.id, id);
    await until(() => window.text.includes("$ "));
    const fleet = hub.service(FLEET);
    const manager = fleet.addGrant({
      userId: mert.id,
      machineId: ayseGrant.machineId,
      osUser: INCUS_MANAGER,
    });
    fleet.recordPower(ayseGrant.id, "strong");
    await until(() => window.closed !== null);
    expect(window.end).toMatchObject({ how: "gone" });
    const refused = async (userId: string, beside: object): Promise<string | undefined> =>
      (await op(hub, userId, "terminals.open", { id: newId(), beside, size: SIZE })).body.err?.detail
        ?.problem;
    expect(await refused(ayse.id, place)).toBe("can_be_root");
    expect(await refused(ayse.id, { sessionId: session.id })).toBe("can_be_root");
    expect(await refused(ayse.id, { terminalId: id })).toBe("terminal_gone");
    expect(await refused(mert.id, { grantId: manager.id, cwd: "/" })).toBe("runs_incus");
    const again = new Window(address, ayse.id, id);
    await until(() => again.closed !== null);
    expect(again.end).toMatchObject({ how: "gone" });
  });

  test("a restart of the hub leaves the shell and its screen as they were", async () => {
    const w = await world();
    const shells = fakeShells();
    const first = await start(w, shells);
    const { ayse, ayseGrant } = await people(first.hub);
    const id = newId();
    const beside = { grantId: ayseGrant.id, cwd: "/srv" };
    await data(first.hub, ayse.id, "terminals.open", { id, beside, size: SIZE });
    const before = new Window(first.address, ayse.id, id);
    await until(() => before.text.includes("$ "));
    before.type("echo kaldı\r");
    await until(() => before.text.includes("\r\nkaldı\r\n"));
    await servers.pop()?.stop(true);
    await hubs.pop()?.close();
    const second = await start(w, shells);
    expect(await data(second.hub, ayse.id, "terminals.list", {})).toMatchObject({
      items: [{ id, home: "/srv" }],
    });
    const after = new Window(second.address, ayse.id, id);
    await until(() => after.text.includes("kaldı"));
    after.type("echo sürüyor\r");
    await until(() => after.text.includes("\r\nsürüyor\r\n"));
  });

  test("losing access to the machine ends its terminals", async () => {
    const { hub, address } = await start(await world());
    const { ayse, mert, ayseGrant, mertGrant } = await people(hub);
    const [mine, other] = [newId(), newId()];
    await data(hub, ayse.id, "terminals.open", {
      id: mine,
      beside: { grantId: ayseGrant.id, cwd: "/srv" },
      size: SIZE,
    });
    await data(hub, mert.id, "terminals.open", {
      id: other,
      beside: { grantId: mertGrant.id, cwd: "/srv" },
      size: SIZE,
    });
    const window = new Window(address, mert.id, other);
    await until(() => window.text.includes("$ "));
    const console = hub.service(SPACE_CONSOLE);
    await console.removeGrant({ kind: "user", id: ayse.id }, mertGrant.id, undefined);
    await until(() => window.closed !== null);
    expect(window.end).toMatchObject({ how: "closed" });
    expect(await data(hub, mert.id, "terminals.list", {})).toEqual({ items: [] });
    expect(await data(hub, ayse.id, "terminals.list", {})).toMatchObject({ items: [{ id: mine }] });
  });
});
