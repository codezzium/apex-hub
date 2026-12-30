import { afterEach, describe, expect, test } from "bun:test";
import {
  type AttachEnd,
  LOOP_GUARD,
  RunError,
  type RunLine,
  type RunOffsets,
  type RunSpec,
} from "@apex-hub/machine-runs";
import { SshError, type Transport } from "@apex-hub/machine-ssh";
import { stubTransport } from "@apex-hub/machine-ssh/testing";
import { type ErrorDetail, HubError, type SentFile, type StopResult } from "@apex-hub/protocol";
import type { Fleet, Machine as FleetMachine, Grant } from "@apex-hub/server-fleet";
import { createJournal, type EventRow, journalModule, type LocalJournal } from "@apex-hub/server-journal";
import { memoryLogger, systemClock } from "@apex-hub/server-kernel";
import { createProjections, type Projections, projectionsModule } from "@apex-hub/server-projections";
import { type Database, openDatabase } from "@apex-hub/server-store";
import { type LineToWrite, type LineWriter, runsModule } from "./index";
import { createRuns, type RunCredentials, type Runs } from "./service";
import { MemoryHost } from "./testing";
import { withoutTokens } from "./tokens";

const SESSION = "s_ayse1";
const GRANT = "g_ayse1";
const CWD = "/srv/shop";
const CLAUDE = "6f1c0e2a-1b7e-4b8e-9a51-0c2d5f7e9b11";

const file: SentFile = {
  id: "0a1b2c3d-1111-4111-8111-000000000001",
  name: "Çalışma Raporu.pdf",
  size: 60_946,
  mediaType: "application/pdf",
  image: false,
  place: "folder",
};
const PATH = `${CWD}/.tmp/apex-hub/${SESSION}/0a1b2c3d-Çalışma-Raporu.pdf`;

interface Gate {
  readonly open: Promise<void>;
  readonly pass: () => void;
}

const gate = (): Gate => {
  let pass: () => void = () => undefined;
  const open = new Promise<void>((resolve) => {
    pass = resolve;
  });
  return { open, pass };
};

function textOf(line: string): string {
  const { message }: { message: { content: { text: string }[] } } = JSON.parse(line);
  return message.content.at(-1)?.text ?? "";
}

class Machine extends MemoryHost {
  swallow = 0;
  readonly swallowed: string[] = [];
  inspectGate: Promise<void> | null = null;
  inspectFirst: string | null = null;
  writerGate: Promise<void> | null = null;
  atGate = 0;
  away = false;
  loseStartAnswer = false;
  loseStopAnswer = false;
  loseInterrupts = false;
  readonly guards: RunSpec["guard"][] = [];
  hangAt = 0;
  hanging = 0;
  beforeWrite: (text: string) => Promise<void> = async () => undefined;
  thinksItLost = false;
  refusesWriters = false;
  readersHang = false;
  private written = 0;
  private readonly links = new Set<() => void>();
  private readonly writers = new Set<() => void>();

  private reachable(): void {
    if (this.away) {
      throw new RunError("failed", "machine unreachable");
    }
  }

  override async start(spec: RunSpec) {
    this.reachable();
    this.guards.push(spec.guard);
    const answer = await super.start(spec);
    if (this.loseStartAnswer) {
      this.loseStartAnswer = false;
      throw new RunError("failed", "the link dropped");
    }
    return answer;
  }

  readonly slowStops: Promise<void>[] = [];
  beforeStop: () => Promise<void> = async () => undefined;
  inspectDelayMs = 0;

  override async stop(runId: string, reason: "stopped" | "idle") {
    this.reachable();
    await this.beforeStop();
    const slow = this.slowStops.shift();
    const info = await super.stop(runId, reason);
    await slow;
    if (this.loseStopAnswer) {
      this.loseStopAnswer = false;
      throw new RunError("failed", "the link dropped");
    }
    return info;
  }

  loseLinks(): void {
    for (const lose of this.links) {
      lose();
    }
    this.links.clear();
  }

  loseWriters(): void {
    for (const lose of this.writers) {
      lose();
    }
    this.writers.clear();
  }

  override async attach(runId: string, offsets: RunOffsets, onLines: (lines: readonly RunLine[]) => void) {
    this.reachable();
    let cut = false;
    const attachment = await super.attach(runId, offsets, (lines) => {
      if (!cut) {
        onLines(lines);
      }
    });
    const lost = new Promise<AttachEnd>((resolve) => {
      this.links.add(() => {
        cut = true;
        resolve({ kind: "lost", offsets: attachment.offsets() });
      });
    });
    const over = attachment.done.then((end) =>
      this.readersHang && end.kind === "ended" ? new Promise<AttachEnd>(() => undefined) : end,
    );
    return { ...attachment, done: Promise.race([over, lost]) };
  }

  override async inspect(runId: string) {
    if (this.inspectGate !== null && runId === this.inspectFirst) {
      await this.inspectGate;
    }
    if (this.inspectDelayMs > 0) {
      await Bun.sleep(this.inspectDelayMs);
    }
    this.reachable();
    const info = await super.inspect(runId);
    return this.thinksItLost && info.state === "running" ? { ...info, state: "lost" as const } : info;
  }

  override async writer(runId: string) {
    if (this.writerGate !== null) {
      this.atGate += 1;
      await this.writerGate;
    }
    this.reachable();
    if (typeof this.runs.get(runId)?.exitCode === "number") {
      throw new RunError("not_running", "not running");
    }
    if (this.refusesWriters) {
      throw new RunError("write_lost", "the writer was not ready in time");
    }
    const writer = await super.writer(runId);
    const link = gate();
    let lost = false;
    const lose = (): void => {
      lost = true;
      link.pass();
    };
    this.links.add(lose);
    this.writers.add(lose);
    return {
      ...writer,
      done: link.open,
      send: async (line: string): Promise<void> => {
        if (line.startsWith('{"type":"user"')) {
          this.written += 1;
          if (this.written === this.hangAt) {
            this.hanging += 1;
            await link.open;
          }
        }
        if (lost || (this.loseInterrupts && line.includes('"subtype":"interrupt"'))) {
          throw new RunError("write_lost", "the link dropped");
        }
        if (line.startsWith('{"type":"user"')) {
          await this.beforeWrite(textOf(line));
        }
        if (this.swallow > 0 && line.startsWith('{"type":"user"')) {
          this.swallow -= 1;
          this.swallowed.push(line);
          return;
        }
        await writer.send(line);
      },
    };
  }

  messages(): string[] {
    return [...this.runs.entries()]
      .filter(([runId]) => runId.startsWith("r_"))
      .flatMap(([, run]) => run.inputs.filter((line) => line.startsWith('{"type":"user"')));
  }

  texts(): string[] {
    return this.messages().map(textOf);
  }

  alive(): number {
    return [...this.runs].filter(([runId, run]) => runId.startsWith("r_") && run.exitCode === null).length;
  }

  stops(): number {
    return this.calls.filter((call) => call.startsWith("stop")).length;
  }
}

const FLEET_MACHINE: FleetMachine = {
  id: "m_shop1",
  spaceId: "s_1",
  name: "shop",
  sshAlias: "shop",
  hostName: "shop.test",
  port: 22,
  proxyJump: [],
  isHubHost: false,
  createdAt: 0,
  kind: "host",
  parentId: null,
  hostGrantId: null,
  containerName: null,
  diskGb: null,
  diskUsed: null,
  diskUsedAt: null,
  state: "ready",
  stateNote: null,
  chargedTo: null,
};

const FLEET_GRANT: Grant = {
  id: GRANT,
  userId: "u_ayse1",
  machineId: FLEET_MACHINE.id,
  spaceId: "s_1",
  machineName: "shop",
  osUser: "ayse",
  kind: "direct",
  removedAt: null,
  claudeVersion: null,
  checkedAt: null,
  incus: null,
  power: null,
};

interface World {
  access: "unknown" | "open" | "removed";
  readonly clock: { ahead: number };
  readonly closed: string[];
  readonly db: Database;
  readonly journal: LocalJournal;
  readonly projections: Projections;
  readonly machine: Machine;
  readonly heard: { readonly name: string; readonly event: object }[];
}

const started: Runs[] = [];

afterEach(async () => {
  for (const runs of started.splice(0)) {
    await runs.closeAll();
  }
});

function world(): World {
  const db = openDatabase(":memory:");
  db.run("CREATE TABLE sessions (id TEXT PRIMARY KEY) STRICT");
  db.run("CREATE TABLE grants (id TEXT PRIMARY KEY) STRICT");
  for (const module of [journalModule, projectionsModule, runsModule]) {
    for (const migration of module.migrations ?? []) {
      db.run(migration.sql);
    }
  }
  db.run("INSERT INTO sessions (id) VALUES (?)", [SESSION]);
  db.run("INSERT INTO grants (id) VALUES (?)", [GRANT]);
  const clock = { ahead: 0 };
  const projections = createProjections(db, () => systemClock.now() + clock.ahead);
  projections.create(SESSION, {
    permissionMode: "default",
    model: null,
    effort: null,
    appliedModel: null,
    appliedEffort: null,
    ultracodeAvailable: null,
  });
  return {
    access: "unknown",
    clock,
    closed: [],
    db,
    journal: createJournal(db, systemClock, () => undefined),
    projections,
    machine: new Machine(),
    heard: [],
  };
}

function hub(
  w: World,
  writer: LineWriter | null,
  account: () => RunCredentials | null = () => null,
  transport: Transport | (() => Transport) | null = null,
  claude: Partial<Pick<Fleet, "checkClaude" | "problemOf" | "setAway">> = {},
): Runs {
  const runs = createRuns({
    db: w.db,
    journal: w.journal,
    projections: w.projections,
    fleet: {
      hubId: "h_1",
      transportFor: () => {
        if (transport === null) {
          throw new Error("no machine is reached in this test");
        }
        return typeof transport === "function" ? transport() : transport;
      },
      grant: () =>
        w.access === "unknown" ? null : { ...FLEET_GRANT, removedAt: w.access === "removed" ? 1 : null },
      machine: () => (w.access === "unknown" ? null : FLEET_MACHINE),
      cleaning: async (grants, work) => {
        try {
          return await work();
        } finally {
          if (w.access === "removed") {
            w.closed.push(...[grants].flat());
          }
        }
      },
      ...claude,
    },
    now: () => systemClock.now() + w.clock.ahead,
    log: memoryLogger(),
    emit: (name, event) => {
      w.heard.push({ name, event });
    },
  });
  if (transport === null) {
    runs.setHostFactory(() => w.machine);
  }
  runs.setRetryDelays([10, 10, 10]);
  runs.setCredentials(() => account() ?? { accountId: null, tokenFile: null });
  runs.setStartInput((sessionId) => ({
    sessionId,
    grantId: GRANT,
    cwd: CWD,
    claudeSessionId: CLAUDE,
    resume: runs.claudeKnows(sessionId),
    permissionMode: "default",
    model: null,
    effort: null,
    ultracode: false,
  }));
  runs.setLineWriter(writer);
  started.push(runs);
  return runs;
}

const uuid = (): string => crypto.randomUUID();
const LOST: ErrorDetail = { problem: "machine_lost", params: { machine: "?" } };

const say = (runs: Runs, text: string, files?: readonly SentFile[], id = uuid()): string => {
  runs.accept({
    sessionId: SESSION,
    claudeSessionId: CLAUDE,
    text,
    uuid: id,
    ...(files === undefined ? {} : { files }),
  });
  runs.deliver(SESSION);
  return id;
};

function finish(line: string): string {
  const stored: { files: SentFile[]; message: { role: string; content: unknown[] } } = JSON.parse(line);
  const { files, message, ...rest } = stored;
  const paths = { type: "text", text: `Attached files\n${files.map(() => `- ${PATH}`).join("\n")}` };
  return JSON.stringify({ ...rest, message: { ...message, content: [paths, ...message.content] } });
}

class Desk {
  readonly asked: LineToWrite[] = [];
  saves = 0;
  private path: string | null = null;
  before: () => Promise<void> = async () => undefined;
  failures: Error[] = [];

  readonly write = async (message: LineToWrite): Promise<string> => {
    this.asked.push(message);
    await this.before();
    const failure = this.failures.shift();
    if (failure !== undefined) {
      throw failure;
    }
    if (this.path === null) {
      this.saves += 1;
      this.path = PATH;
    }
    return finish(message.line);
  };
}

async function until(check: () => boolean, what: string, ms = 5000): Promise<void> {
  const from = Date.now();
  while (!check()) {
    if (Date.now() - from > ms) {
      throw new Error(`timed out waiting for ${what}`);
    }
    await Bun.sleep(5);
  }
}

const events = (w: World): readonly EventRow[] => w.journal.after(SESSION, 0, 1000);

const notices = (w: World, subtype: string): Record<string, unknown>[] =>
  events(w)
    .filter((row) => row.kind === "notice" && row.subtype === subtype)
    .map((row) => JSON.parse(row.payload));

const dropCounts = (w: World): unknown[] => notices(w, "delivery_dropped").map(({ count }) => count);

const answers = (w: World): number =>
  events(w).filter((row) => row.kind === "result" && row.payload.includes('"is_error":false')).length;

const status = (w: World): string | undefined => w.projections.get(SESSION)?.status;

const outbox = (w: World): number =>
  w.db.query<{ n: number }, []>("SELECT count(*) AS n FROM outbox WHERE acked_at IS NULL").get()?.n ?? -1;

const starts = (w: World): number => w.machine.calls.filter((call) => call.startsWith("start")).length;

const openRuns = (w: World): number =>
  w.db.query<{ n: number }, []>("SELECT count(*) AS n FROM runs WHERE ended_at IS NULL").get()?.n ?? -1;

const offline = (): HubError => new HubError("machine_offline", "the machine is away");
const full = (): HubError => new HubError("conflict", "there is no room left on this machine's disk");

describe("messages with files", () => {
  test("the history keeps the description, Claude gets the finished line, plain messages go as they are", async () => {
    const w = world();
    const desk = new Desk();
    const runs = hub(w, desk.write);
    const plain = say(runs, "say hello");
    const id = say(runs, "say read", [file]);
    await until(() => answers(w) === 2 && status(w) === "ready", "both answers");
    const [first, second] = w.machine.messages();
    expect(JSON.parse(first ?? "")).toMatchObject({ uuid: plain });
    expect(first).not.toContain("files");
    expect(JSON.parse(second ?? "")).toEqual({
      type: "user",
      message: {
        role: "user",
        content: [
          { type: "text", text: `Attached files\n- ${PATH}` },
          { type: "text", text: "say read" },
        ],
      },
      parent_tool_use_id: null,
      session_id: CLAUDE,
      uuid: id,
    });
    const stored = events(w).find((row) => row.opId === id)?.payload ?? "";
    expect(JSON.parse(stored)).toMatchObject({
      message: { content: [{ type: "text", text: "say read" }] },
      files: [file],
      uuid: id,
    });
    expect(desk.asked).toEqual([{ sessionId: SESSION, grantId: GRANT, cwd: CWD, uuid: id, line: stored }]);
    const sent = events(w).filter((row) => row.kind === "user_input");
    expect(sent.some((row) => row.payload.includes("Attached files"))).toBe(false);
    expect(outbox(w)).toBe(0);
  });

  test("text that only mentions files never reaches the writer", async () => {
    const w = world();
    const desk = new Desk();
    const runs = hub(w, desk.write);
    say(runs, 'say ,"files":[1]');
    await until(() => answers(w) === 1, "the answer");
    expect(desk.asked).toEqual([]);
  });

  test("Claude starts and is reported live while the file is still on its way, and later messages wait their turn", async () => {
    const w = world();
    const desk = new Desk();
    const slow = gate();
    desk.before = () => slow.open;
    const runs = hub(w, desk.write);
    say(runs, "say read", [file]);
    await until(() => desk.asked.length === 1, "the writer");
    say(runs, "say after");
    await Bun.sleep(40);
    expect(w.db.query("SELECT state FROM runs").all()).toEqual([{ state: "live" }]);
    expect(w.machine.texts()).toEqual([]);
    expect(status(w)).toBe("busy");
    slow.pass();
    await until(() => answers(w) === 2 && status(w) === "ready", "both answers");
    expect(w.machine.texts()).toEqual(["say read", "say after"]);
    expect(w.machine.calls).toEqual([`start --session-id ${CLAUDE}`]);
  });

  test("a file that cannot be saved ends only its own message, says why, and the one behind it arrives", async () => {
    const w = world();
    const desk = new Desk();
    const slow = gate();
    desk.before = () => slow.open;
    desk.failures = [full()];
    const runs = hub(w, desk.write);
    const id = say(runs, "say read", [file]);
    say(runs, "say plain");
    slow.pass();
    await until(() => answers(w) === 1 && status(w) === "ready", "the plain answer");
    expect(notices(w, "delivery_failed")).toEqual([
      { code: "conflict", message: "there is no room left on this machine's disk", uuid: id },
    ]);
    expect(notices(w, "delivery_retry")).toEqual([]);
    expect(w.machine.texts()).toEqual(["say plain"]);
    expect(w.machine.calls).toEqual([`start --session-id ${CLAUDE}`]);
    expect([desk.asked.length, outbox(w)]).toEqual([1, 0]);
    say(runs, "say again", [file]);
    await until(() => answers(w) === 2, "a later try");
    expect(w.machine.texts()).toEqual(["say plain", "say again"]);
  });

  test("a file that cannot be saved while its Claude ends leaves the session closed, not starting", async () => {
    const w = world();
    const desk = new Desk();
    const slow = gate();
    desk.before = () => slow.open;
    desk.failures = [full()];
    const runs = hub(w, desk.write);
    say(runs, "say read", [file]);
    await until(() => desk.asked.length === 1, "the save");
    const [runId = ""] = [...w.machine.runs.keys()];
    await w.machine.stop(runId, "stopped");
    await until(() => notices(w, "run_ended").length === 1 && !runs.isLive(SESSION), "the end");
    slow.pass();
    await until(() => notices(w, "delivery_failed").length === 1, "the refused file");
    await until(() => status(w) === "stopped", "a closed session");
    expect([outbox(w), starts(w)]).toEqual([0, 1]);
  });

  test("a lone message whose file cannot be saved leaves the session ready, not busy", async () => {
    const w = world();
    const desk = new Desk();
    desk.failures = [new HubError("delivery_failed", "the folder is a link", false)];
    const runs = hub(w, desk.write);
    say(runs, "", [file]);
    await until(() => notices(w, "delivery_failed").length === 1, "the notice");
    await until(() => status(w) === "ready", "a ready session");
    expect(notices(w, "delivery_failed")[0]).toMatchObject({
      code: "conflict",
      message: "the folder is a link",
    });
    expect([runs.isLive(SESSION), outbox(w)]).toEqual([true, 0]);
  });

  test("while the machine is away the hub tries again and sends one line; out of tries it says so", async () => {
    const w = world();
    const desk = new Desk();
    desk.failures = [offline(), new Error("the channel closed"), new HubError("internal", "odd")];
    const runs = hub(w, desk.write);
    say(runs, "say read", [file]);
    await until(() => answers(w) === 1, "the answer");
    expect(w.machine.texts()).toEqual(["say read"]);
    expect(desk.asked).toHaveLength(4);
    expect(notices(w, "delivery_retry")).toEqual([
      { code: "machine_offline", message: "the machine is away" },
    ]);
    expect(notices(w, "delivery_failed")).toEqual([]);
    desk.failures = [offline(), offline(), offline(), offline()];
    say(runs, "say more", [file]);
    await until(() => notices(w, "delivery_failed").length === 1, "giving up");
    expect([w.machine.texts(), status(w)]).toEqual([["say read"], "ready"]);
    expect(outbox(w)).toBe(0);
  });

  test("a line that got too large for Claude's input ends only its own message", async () => {
    const w = world();
    const runs = hub(w, async ({ line }) => line + "x".repeat(16 * 1024 * 1024));
    say(runs, "say read", [file]);
    say(runs, "say plain");
    await until(() => answers(w) === 1 && status(w) === "ready", "the plain answer");
    expect(notices(w, "delivery_failed")).toMatchObject([
      { code: "invalid", message: "the message is too large with its files" },
    ]);
    expect(w.machine.texts()).toEqual(["say plain"]);
  });

  test("a hub without a writer refuses the message instead of sending it without its files", async () => {
    const w = world();
    const runs = hub(w, null);
    say(runs, "say read", [file]);
    await until(() => notices(w, "delivery_failed").length === 1, "the notice");
    expect(notices(w, "delivery_failed")[0]).toMatchObject({ code: "unsupported" });
    expect(w.machine.texts()).toEqual([]);
  });

  test("Stop while a file is being saved drops the message for good", async () => {
    const w = world();
    const desk = new Desk();
    const slow = gate();
    desk.before = () => slow.open;
    const runs = hub(w, desk.write);
    say(runs, "say read", [file]);
    say(runs, "say behind");
    await until(() => desk.asked.length === 1, "the writer");
    await runs.stop(SESSION, "stopped");
    expect(dropCounts(w)).toEqual([2]);
    slow.pass();
    await until(() => status(w) === "stopped", "a stopped session");
    await Bun.sleep(50);
    expect(w.machine.texts()).toEqual([]);
    expect([notices(w, "delivery_failed"), notices(w, "delivery_retry"), outbox(w)]).toEqual([[], [], 0]);
    say(runs, "say next", [file]);
    await until(() => answers(w) === 1, "the next message");
    expect(w.machine.texts()).toEqual(["say next"]);
  });

  test("interrupting while a file is being saved drops the message and keeps Claude", async () => {
    const w = world();
    const desk = new Desk();
    const slow = gate();
    desk.before = () => slow.open;
    const runs = hub(w, desk.write);
    say(runs, "say read", [file]);
    await until(() => desk.asked.length === 1, "the writer");
    await runs.interrupt(SESSION);
    expect(dropCounts(w)).toEqual([1]);
    slow.pass();
    await Bun.sleep(50);
    expect([w.machine.texts(), status(w), runs.isLive(SESSION)]).toEqual([[], "ready", true]);
    say(runs, "say next");
    await until(() => answers(w) === 1, "the next message");
    expect(w.machine.texts()).toEqual(["say next"]);
  });

  test("an interrupt that cannot reach Claude still gives back what it dropped, and says why Claude goes on", async () => {
    const w = world();
    const desk = new Desk();
    const slow = gate();
    desk.before = () => slow.open;
    const runs = hub(w, desk.write);
    say(runs, "slow 60000");
    await until(() => status(w) === "busy" && w.machine.texts().length === 1, "the turn");
    const id = say(runs, "say read", [file]);
    await until(() => desk.asked.length === 1, "the writer");
    w.machine.loseInterrupts = true;
    const back = await runs.interrupt(SESSION);
    expect(back).toEqual({ opIds: [id], failed: { problem: "message_lost" } });
    expect(dropCounts(w)).toEqual([1]);
    slow.pass();
    await Bun.sleep(30);
    expect([w.machine.texts(), outbox(w)]).toEqual([["slow 60000"], 0]);
    await expect(runs.interrupt(SESSION)).rejects.toMatchObject({ detail: { problem: "message_lost" } });
    w.machine.loseInterrupts = false;
    expect(await runs.interrupt(SESSION)).toEqual({ opIds: [] });
    await until(() => status(w) === "ready", "the end of the turn");
  });

  test("a hub that restarts between saving and writing asks again, saves nothing twice and sends one line", async () => {
    const w = world();
    const desk = new Desk();
    const slow = gate();
    const first = hub(w, async (message) => {
      const line = await desk.write(message);
      await slow.open;
      return line;
    });
    const id = say(first, "say read", [file]);
    await until(() => desk.saves === 1, "the saved file");
    await first.closeAll();
    slow.pass();
    await Bun.sleep(30);
    expect([w.machine.texts(), outbox(w)]).toEqual([[], 1]);
    const second = hub(w, desk.write);
    await second.reattachAll();
    await until(() => answers(w) === 1, "the answer");
    await Bun.sleep(50);
    expect(w.machine.texts()).toEqual(["say read"]);
    expect(w.machine.calls).toEqual([`start --session-id ${CLAUDE}`]);
    expect(desk.asked.map((message) => message.uuid)).toEqual([id, id]);
    expect(desk.saves).toBe(1);
  });

  test("a line lost on its way is finished anew after a restart and after a dropped link, one line each time", async () => {
    const w = world();
    const desk = new Desk();
    const first = hub(w, desk.write);
    w.machine.swallow = 2;
    const id = say(first, "say read", [file]);
    say(first, "say behind");
    await until(() => w.machine.swallowed.length === 2, "the lost lines");
    await until(() => desk.asked.length === 1 && status(w) === "busy", "a waiting session");
    await first.closeAll();
    w.machine.swallow = 2;
    const second = hub(w, desk.write);
    await second.reattachAll();
    await until(() => w.machine.swallowed.length === 4, "the lines of the second hub");
    await Bun.sleep(30);
    w.machine.loseLinks();
    await until(() => answers(w) === 2 && status(w) === "ready", "the answers");
    await Bun.sleep(50);
    expect(w.machine.texts()).toEqual(["say read", "say behind"]);
    expect(new Set([...w.machine.swallowed, ...w.machine.messages()]).size).toBe(2);
    expect(desk.asked.map((message) => message.uuid)).toEqual([id, id, id]);
    expect([desk.saves, outbox(w), notices(w, "delivery_failed").length]).toEqual([1, 0, 0]);
  });

  test("a lost line whose file is gone after a restart is given up with its reason", async () => {
    const w = world();
    const desk = new Desk();
    const first = hub(w, desk.write);
    w.machine.swallow = 1;
    const id = say(first, "say read", [file]);
    await until(() => w.machine.swallowed.length === 1, "the lost line");
    await Bun.sleep(20);
    await first.closeAll();
    desk.failures = [new HubError("not_found", "a file is no longer on the hub")];
    const second = hub(w, desk.write);
    await second.reattachAll();
    await until(() => status(w) === "ready", "a ready session");
    expect(notices(w, "delivery_failed")).toEqual([
      { code: "not_found", message: "a file is no longer on the hub", uuid: id },
    ]);
    expect([w.machine.texts(), outbox(w)]).toEqual([[], 0]);
  });

  test("a link that drops while a file is being saved ends in one line on the new link", async () => {
    const w = world();
    const desk = new Desk();
    const slow = gate();
    desk.before = () => slow.open;
    const runs = hub(w, desk.write);
    say(runs, "say read", [file]);
    await until(() => desk.asked.length === 1, "the writer");
    w.machine.loseLinks();
    await until(() => status(w) === "offline", "an offline session");
    await Bun.sleep(2300);
    slow.pass();
    await until(() => answers(w) === 1 && status(w) === "ready", "the answer");
    await Bun.sleep(50);
    expect(w.machine.texts()).toEqual(["say read"]);
    expect(outbox(w)).toBe(0);
  });

  test("an account switch after a file was saved starts Claude anew and sends one line there", async () => {
    const w = world();
    const desk = new Desk();
    let accountId = "a_1";
    w.machine.secrets = (path) => path;
    const account = (): RunCredentials => ({ accountId, tokenFile: `~/slots/${accountId}` });
    const first = gate();
    const runs = hub(
      w,
      async (message) => {
        const line = await desk.write(message);
        if (desk.asked.length === 1) {
          first.pass();
          throw offline();
        }
        return line;
      },
      account,
    );
    say(runs, "say read", [file]);
    await first.open;
    accountId = "a_2";
    await until(() => answers(w) === 1, "the answer");
    expect(w.machine.calls.filter((call) => call.startsWith("start"))).toHaveLength(2);
    expect(notices(w, "account_switch")).toMatchObject([{ from: "a_1", to: "a_2" }]);
    const owners = [...w.machine.runs.values()]
      .filter((run) => run.inputs.some((line) => line.includes("say read")))
      .map((run) => run.token);
    expect(owners).toEqual(["~/slots/a_2"]);
    expect(w.machine.texts()).toEqual(["say read"]);
    expect([desk.saves, desk.asked.length, desk.asked[1]?.grantId]).toEqual([1, 2, GRANT]);
  });
});

describe("Stop holds", () => {
  const kinds = [
    ["with a file", [file]],
    ["without files", undefined],
  ] as const;

  const lostLine = async (w: World, runs: Runs, files: readonly SentFile[] | undefined): Promise<string> => {
    say(runs, "say zero");
    await until(() => answers(w) === 1 && status(w) === "ready", "the first answer");
    w.machine.swallow = 1;
    const id = say(runs, "say lost", files);
    await until(() => w.machine.swallowed.length === 1, "the lost line");
    await Bun.sleep(20);
    return id;
  };

  const letGo = async (w: World, stopping: Promise<StopResult>, lost: string): Promise<void> => {
    expect(await stopping).toEqual({ opIds: [lost] });
    expect(notices(w, "delivery_dropped")).toEqual([{ count: 1, opIds: [lost], because: "stopped" }]);
  };

  const stayedStopped = async (w: World, runs: Runs, desk: Desk): Promise<void> => {
    const seen = () => [w.machine.texts(), starts(w), desk.asked.length, outbox(w)];
    const before = seen();
    expect(["busy", "starting"]).not.toContain(status(w));
    await until(() => status(w) === "stopped", "a stopped session");
    await Bun.sleep(200);
    expect(seen()).toEqual(before);
    expect([status(w), runs.isLive(SESSION), outbox(w)]).toEqual(["stopped", false, 0]);
    expect(dropCounts(w)).toEqual([1]);
    expect(w.db.query("SELECT DISTINCT state FROM runs WHERE session_id = ?").all(SESSION)).toEqual([
      { state: "exited" },
    ]);
  };

  const nextGoesAlone = async (w: World, runs: Runs): Promise<void> => {
    say(runs, "say next");
    await until(() => answers(w) === 2 && status(w) === "ready", "the answer of the next Claude");
    expect(w.machine.texts()).toEqual(["say zero", "say next"]);
    expect([starts(w), outbox(w)]).toEqual([2, 0]);
  };

  for (const [kind, files] of kinds) {
    test(`for an unconfirmed message ${kind} whose run still waits to be picked up after a restart`, async () => {
      const w = world();
      const desk = new Desk();
      const first = hub(w, desk.write);
      const lost = await lostLine(w, first, files);
      await first.closeAll();
      w.db.run("INSERT INTO sessions (id) VALUES ('s_ahead')");
      w.db.run(
        "INSERT INTO runs (id, session_id, grant_id, claude_session_id, cwd, state, started_at) VALUES ('r_ahead', 's_ahead', ?, ?, ?, 'live', 0)",
        [GRANT, CLAUDE, CWD],
      );
      const ahead = gate();
      w.machine.inspectFirst = "r_ahead";
      w.machine.inspectGate = ahead.open;
      const second = hub(w, desk.write);
      const picked = second.reattachAll();
      expect(second.isLive(SESSION)).toBe(true);
      await letGo(w, second.stop(SESSION, "stopped"), lost);
      expect(w.machine.texts()).toEqual(["say zero"]);
      await stayedStopped(w, second, desk);
      ahead.pass();
      await picked;
      await nextGoesAlone(w, second);
    });

    test(`for an unconfirmed message ${kind} whose run is being picked up`, async () => {
      const w = world();
      const desk = new Desk();
      const first = hub(w, desk.write);
      const lost = await lostLine(w, first, files);
      await first.closeAll();
      const second = hub(w, desk.write);
      const picked = second.reattachAll();
      await letGo(w, second.stop(SESSION, "stopped"), lost);
      await picked;
      expect(w.machine.texts()).toEqual(["say zero"]);
      await stayedStopped(w, second, desk);
      await nextGoesAlone(w, second);
    });

    test(`for a message ${kind} that Claude has not read yet`, async () => {
      const w = world();
      const desk = new Desk();
      const runs = hub(w, desk.write);
      const lost = await lostLine(w, runs, files);
      await letGo(w, runs.stop(SESSION, "stopped"), lost);
      await stayedStopped(w, runs, desk);
      await nextGoesAlone(w, runs);
    });

    test(`for an unconfirmed message ${kind} on a lost link that comes back later`, async () => {
      const w = world();
      const desk = new Desk();
      const runs = hub(w, desk.write);
      const lost = await lostLine(w, runs, files);
      w.machine.loseLinks();
      expect(await runs.stop(SESSION, "stopped")).toEqual({ opIds: [] });
      await until(() => status(w) === "stopped", "the end that the new link brings");
      expect(notices(w, "delivery_dropped")).toEqual([{ count: 1, opIds: [lost], because: "stopped" }]);
      await stayedStopped(w, runs, desk);
      await nextGoesAlone(w, runs);
    });
  }

  for (const [when, linkFirst] of [
    ["Stop ends first", false],
    ["the link is back first", true],
  ] as const) {
    test(`for an unconfirmed message with a file while the link is remade and ${when}`, async () => {
      const w = world();
      const desk = new Desk();
      const runs = hub(w, desk.write);
      const lost = await lostLine(w, runs, [file]);
      const link = gate();
      w.machine.writerGate = link.open;
      w.machine.loseLinks();
      await until(() => w.machine.atGate === 1, "the reconnect");
      const stopping = runs.stop(SESSION, "stopped");
      if (linkFirst) {
        link.pass();
      }
      await letGo(w, stopping, lost);
      link.pass();
      expect(w.machine.texts()).toEqual(["say zero"]);
      await stayedStopped(w, runs, desk);
      await nextGoesAlone(w, runs);
    });
  }

  test("while Claude is starting: Stop waits for the start and ends it, and nothing goes with the next message", async () => {
    const w = world();
    const runs = hub(w, null);
    const boot = gate();
    w.machine.startGate = boot.open;
    const wrong = say(runs, "say wrong");
    await until(() => status(w) === "starting" && runs.isLive(SESSION), "a starting Claude");
    await Bun.sleep(20);
    const stopping = runs.stop(SESSION, "stopped");
    boot.pass();
    await letGo(w, stopping, wrong);
    await Bun.sleep(100);
    expect([w.machine.texts(), starts(w), status(w), outbox(w)]).toEqual([[], 1, "stopped", 0]);
    say(runs, "say right");
    await until(() => answers(w) === 1 && status(w) === "ready", "the answer of the next Claude");
    expect(w.machine.texts()).toEqual(["say right"]);
  });

  test("while Claude reads nothing yet: the first message comes back, one sent during the Stop goes alone", async () => {
    const w = world();
    const runs = hub(w, null);
    w.machine.swallow = 1;
    const wrong = say(runs, "say wrong");
    await until(() => w.machine.swallowed.length === 1, "the written line");
    w.machine.stopDelayMs = 60;
    const stopping = runs.stop(SESSION, "stopped");
    await Bun.sleep(10);
    say(runs, "say right");
    await letGo(w, stopping, wrong);
    await until(() => answers(w) === 1 && status(w) === "ready", "the answer of the next Claude");
    expect([w.machine.texts(), starts(w), outbox(w)]).toEqual([["say right"], 2, 0]);
  });

  test("but a message that Claude confirmed while it was being stopped does not come back", async () => {
    const w = world();
    const runs = hub(w, null);
    say(runs, "slow 60000");
    await until(() => status(w) === "busy" && outbox(w) === 0, "a running turn");
    expect(await runs.stop(SESSION, "stopped")).toEqual({ opIds: [] });
    expect(dropCounts(w)).toEqual([]);
  });

  test("but not against a message sent after it, whose Claude comes up while Stop still waits", async () => {
    const w = world();
    const sign = gate();
    let asked = 0;
    const runs = hub(w, null);
    runs.setCredentials(async () => {
      asked += 1;
      if (asked === 1) {
        await sign.open;
      }
      return { accountId: null, tokenFile: null };
    });
    say(runs, "say dropped");
    await until(() => asked === 1, "the first start");
    const stopping = runs.stop(SESSION, "stopped");
    say(runs, "say next");
    await Bun.sleep(10);
    sign.pass();
    await stopping;
    await until(() => answers(w) === 1 && status(w) === "ready", "the next answer");
    await Bun.sleep(100);
    expect([w.machine.texts(), starts(w), runs.isLive(SESSION)]).toEqual([["say next"], 1, true]);
    expect(w.machine.calls.filter((call) => call.startsWith("stop"))).toEqual([]);
  });

  test("and never leaves busy behind: not without a run, and not while the link is away", async () => {
    const w = world();
    const runs = hub(w, null);
    w.projections.patch(SESSION, { status: "busy" });
    await runs.stop(SESSION, "stopped");
    expect(status(w)).toBe("stopped");
    say(runs, "say zero");
    await until(() => answers(w) === 1 && status(w) === "ready", "the first answer");
    runs.setRetryDelays([10_000]);
    w.machine.loseLinks();
    await until(() => status(w) === "offline", "an offline session");
    say(runs, "say late");
    await until(() => notices(w, "delivery_retry").length === 1, "the retry");
    expect(status(w)).toBe("message_waiting");
    await runs.stop(SESSION, "stopped");
    expect(status(w)).toBe("offline");
    await until(() => status(w) === "stopped", "a stopped session");
    expect([w.machine.texts(), outbox(w), runs.isLive(SESSION)]).toEqual([["say zero"], 0, false]);
  });

  test("a Stop the machine never heard keeps the message, which goes out when the link is back", async () => {
    const w = world();
    const desk = new Desk();
    const runs = hub(w, desk.write);
    await lostLine(w, runs, [file]);
    w.machine.loseLinks();
    w.machine.unreachable = true;
    await expect(runs.stop(SESSION, "stopped")).rejects.toThrow("machine unreachable");
    w.machine.unreachable = false;
    await until(() => answers(w) === 2 && status(w) === "ready", "the answer after the link is back");
    expect(w.machine.texts()).toEqual(["say zero", "say lost"]);
    expect(starts(w)).toBe(1);
  });

  test("a refused Stop leaves a Claude that still takes messages, the unconfirmed one first", async () => {
    const w = world();
    const desk = new Desk();
    const runs = hub(w, desk.write);
    await lostLine(w, runs, undefined);
    w.machine.unreachable = true;
    await expect(runs.stop(SESSION, "stopped")).rejects.toMatchObject({ code: "machine_offline" });
    w.machine.unreachable = false;
    expect([status(w), runs.isLive(SESSION)]).toEqual(["offline", true]);
    runs.setRetryDelays([60_000]);
    say(runs, "say next");
    await until(() => answers(w) === 3 && status(w) === "ready", "the answers");
    expect(w.machine.texts()).toEqual(["say zero", "say lost", "say next"]);
    expect([starts(w), outbox(w)]).toEqual([1, 0]);
  });

  test("a message sent while Stop is still at work waits for it and goes to a new Claude", async () => {
    const w = world();
    const runs = hub(w, null);
    runs.setRetryDelays([100, 100]);
    say(runs, "say zero");
    await until(() => answers(w) === 1 && status(w) === "ready", "the first answer");
    w.machine.stopDelayMs = 60;
    const stopping = runs.stop(SESSION, "stopped");
    await Bun.sleep(10);
    say(runs, "say next");
    await stopping;
    await until(() => answers(w) === 2 && status(w) === "ready", "the next answer");
    expect(w.machine.texts()).toEqual(["say zero", "say next"]);
    expect(starts(w)).toBe(2);
  });
});

describe("a start that fails", () => {
  const workingThenCut = async (w: World, runs: Runs): Promise<void> => {
    runs.setRetryDelays([60_000]);
    w.machine.hangAt = 2;
    say(runs, "slow 60");
    say(runs, "say second");
    await until(
      () => w.machine.hanging === 1 && status(w) === "busy",
      "a running turn, and the second message on a dying link",
    );
    expect(openRuns(w)).toBe(1);
  };

  test("after Claude began to work is a lost link: the same Claude goes on and gets the rest", async () => {
    const w = world();
    const runs = hub(w, null);
    await workingThenCut(w, runs);
    w.machine.loseLinks();
    await until(() => status(w) === "message_waiting", "a waiting message");
    expect([w.machine.alive(), openRuns(w), runs.isLive(SESSION)]).toEqual([1, 1, true]);
    await until(() => answers(w) === 2 && status(w) === "ready", "both answers");
    expect(w.machine.texts()).toEqual(["slow 60", "say second"]);
    expect(w.machine.calls).toEqual([`start --session-id ${CLAUDE}`]);
    expect([outbox(w), notices(w, "delivery_retry").length, notices(w, "run_ended")]).toEqual([0, 1, []]);
    expect(w.db.query("SELECT state FROM runs").all()).toEqual([{ state: "live" }]);
  });

  test("while Stop waits for it: Stop ends that Claude, and the late link brings nothing back", async () => {
    const w = world();
    const runs = hub(w, null);
    await workingThenCut(w, runs);
    const stopping = runs.stop(SESSION, "stopped");
    await Bun.sleep(20);
    w.machine.loseLinks();
    const from = Date.now();
    await stopping;
    expect(Date.now() - from).toBeLessThan(1000);
    expect([w.machine.alive(), w.machine.stops()]).toEqual([0, 1]);
    expect(status(w)).toMatch(/^(offline|stopped)$/);
    await until(() => status(w) === "stopped", "a stopped session");
    expect([runs.isLive(SESSION), openRuns(w)]).toEqual([false, 0]);
    await runs.stop(SESSION, "stopped");
    await Bun.sleep(100);
    expect([status(w), w.machine.stops(), starts(w), w.machine.texts()]).toEqual([
      "stopped",
      1,
      1,
      ["slow 60"],
    ]);
  });

  test("while the machine is away: Stop is refused, and one Claude is taken up again later", async () => {
    const w = world();
    const runs = hub(w, null);
    await workingThenCut(w, runs);
    const stopping = runs.stop(SESSION, "stopped");
    w.machine.away = true;
    w.machine.loseLinks();
    await expect(stopping).rejects.toMatchObject({ code: "machine_offline", retry: true });
    expect([status(w), runs.isLive(SESSION), openRuns(w), w.machine.alive()]).toEqual([
      "offline",
      true,
      1,
      1,
    ]);
    w.machine.away = false;
    await until(() => status(w) === "ready", "the link");
    say(runs, "say next");
    await until(() => answers(w) === 2 && status(w) === "ready", "the next answer");
    expect([w.machine.texts(), starts(w)]).toEqual([["slow 60", "say next"], 1]);
    await runs.stop(SESSION, "stopped");
    expect([status(w), w.machine.alive(), openRuns(w)]).toEqual(["stopped", 0, 0]);
  });

  test("is still on record after a restart: the next hub finds that Claude and ends it on Stop", async () => {
    const w = world();
    const first = hub(w, null);
    await workingThenCut(w, first);
    w.machine.away = true;
    w.machine.loseLinks();
    await until(() => status(w) === "message_waiting", "a waiting message");
    await first.closeAll();
    expect([openRuns(w), w.machine.alive()]).toEqual([1, 1]);
    w.machine.away = false;
    const second = hub(w, null);
    await second.reattachAll();
    await until(() => answers(w) === 2 && status(w) === "ready", "both answers");
    expect([w.machine.texts(), starts(w)]).toEqual([["slow 60", "say second"], 1]);
    await second.stop(SESSION, "stopped");
    expect([status(w), w.machine.alive(), openRuns(w)]).toEqual(["stopped", 0, 0]);
  });

  test("because its answer was lost starts no second Claude", async () => {
    const w = world();
    const runs = hub(w, null);
    runs.setRetryDelays([60_000]);
    w.machine.loseStartAnswer = true;
    say(runs, "say hello");
    await until(() => notices(w, "delivery_retry").length === 1, "the retry");
    expect([status(w), runs.isLive(SESSION), openRuns(w)]).toEqual(["message_waiting", true, 1]);
    await until(() => answers(w) === 1 && status(w) === "ready", "the answer");
    expect([w.machine.texts(), starts(w), w.machine.alive()]).toEqual([["say hello"], 1, 1]);
  });

  test("without ever reaching the machine leaves nothing to end: Stop works at once", async () => {
    const w = world();
    const commands: string[] = [];
    const runs = hub(
      w,
      null,
      undefined,
      stubTransport({
        connect: () => Promise.reject(new SshError("unreachable", "no route to host")),
        exec: async (command) => {
          commands.push(command);
          throw new SshError("unreachable", "no route to host");
        },
      }),
    );
    runs.setRetryDelays([60_000]);
    say(runs, "say hello");
    await until(() => notices(w, "delivery_retry").length === 1, "the retry");
    expect([status(w), runs.isLive(SESSION), openRuns(w)]).toEqual(["message_waiting", false, 0]);
    await runs.stop(SESSION, "stopped");
    expect([status(w), outbox(w), commands]).toEqual(["stopped", 0, []]);
  });

  test("after the machine was reached counts as maybe started: Stop is refused while it is away", async () => {
    const w = world();
    let asked = 0;
    const runs = hub(
      w,
      null,
      undefined,
      stubTransport({
        exec: async () => {
          asked += 1;
          throw new SshError("timeout", "command did not finish in 30000 ms");
        },
      }),
    );
    runs.setRetryDelays([60_000]);
    const id = say(runs, "say hello");
    await until(() => notices(w, "delivery_retry").length === 1, "the retry");
    expect([asked, status(w), runs.isLive(SESSION), openRuns(w)]).toEqual([1, "message_waiting", true, 1]);
    expect(await runs.stop(SESSION, "stopped")).toEqual({ opIds: [id], unreached: LOST });
    expect([asked, status(w), openRuns(w)]).toEqual([2, "offline", 1]);
  });

  test("before anything ran there starts anew as soon as the machine says so", async () => {
    const w = world();
    const runs = hub(w, null);
    runs.setRetryDelays([60_000]);
    w.machine.away = true;
    say(runs, "say hello");
    await until(() => notices(w, "delivery_retry").length === 1, "the retry");
    expect([status(w), openRuns(w)]).toEqual(["message_waiting", 1]);
    w.machine.away = false;
    await until(() => answers(w) === 1 && status(w) === "ready", "the answer");
    expect([w.machine.texts(), w.machine.calls]).toEqual([["say hello"], [`start --session-id ${CLAUDE}`]]);
    expect([openRuns(w), outbox(w)]).toEqual([1, 0]);
    expect(events(w).filter((row) => row.subtype === "run_ended" && row.visible)).toEqual([]);
  });

  test("before anything ran there: Stop ends at once when the machine says so, and the next one keeps its link", async () => {
    const w = world();
    const runs = hub(w, null);
    runs.setRetryDelays([60_000]);
    w.machine.away = true;
    const id = say(runs, "say dropped");
    await until(() => notices(w, "delivery_retry").length === 1, "the retry");
    expect(await runs.stop(SESSION, "stopped")).toEqual({ opIds: [id], unreached: LOST });
    expect([status(w), runs.isLive(SESSION)]).toEqual(["offline", true]);
    w.machine.away = false;
    await runs.stop(SESSION, "stopped");
    expect([status(w), runs.isLive(SESSION), openRuns(w)]).toEqual(["stopped", false, 0]);
    say(runs, "say next");
    await until(() => answers(w) === 1 && status(w) === "ready", "the next answer");
    w.machine.loseLinks();
    await until(() => status(w) === "offline", "an offline session");
    await until(() => status(w) === "ready", "the link of the second Claude");
    expect([w.machine.texts(), starts(w)]).toEqual([["say next"], 1]);
  });

  test("before anything ran there: Stop and the new link find out together, and Stop still waits for the end", async () => {
    const w = world();
    const runs = hub(w, null);
    runs.setRetryDelays([60_000]);
    w.machine.away = true;
    say(runs, "say dropped");
    await until(() => notices(w, "delivery_retry").length === 1, "the retry");
    w.machine.away = false;
    w.machine.inspectDelayMs = 300;
    w.machine.stopDelayMs = 2450;
    await runs.stop(SESSION, "stopped");
    expect([status(w), runs.isLive(SESSION), openRuns(w)]).toEqual(["stopped", false, 0]);
  });

  test("while the hub closes: Stop is refused, writes nothing, and the next hub ends that Claude", async () => {
    const w = world();
    const boot = gate();
    w.machine.startGate = boot.open;
    const first = hub(w, null);
    say(first, "say dropped");
    await until(() => status(w) === "starting" && first.isLive(SESSION), "a starting Claude");
    await Bun.sleep(20);
    const stopping = first.stop(SESSION, "stopped");
    const closing = first.closeAll();
    boot.pass();
    await expect(stopping).rejects.toMatchObject({ code: "machine_offline", retry: true });
    await closing;
    await expect(first.stop(SESSION, "stopped")).rejects.toMatchObject({ retry: true });
    expect([status(w), w.machine.alive(), openRuns(w)]).toEqual(["starting", 1, 1]);
    const second = hub(w, null);
    await second.reattachAll();
    await second.stop(SESSION, "stopped");
    expect([status(w), w.machine.alive(), openRuns(w), w.machine.texts()]).toEqual(["stopped", 0, 0, []]);
  });
});

describe("a hub that closes", () => {
  test("starts no Claude for a message that waited, so one session never has two", async () => {
    const w = world();
    const first = hub(w, null);
    say(first, "say zero");
    await until(() => answers(w) === 1 && status(w) === "ready", "the first answer");
    await first.closeAll();
    const second = hub(w, null);
    const slow = gate();
    w.machine.inspectFirst = [...w.machine.runs.keys()][0] ?? null;
    w.machine.inspectGate = slow.open;
    const picked = second.reattachAll();
    say(second, "say waiting");
    await Bun.sleep(20);
    await second.closeAll();
    slow.pass();
    await picked;
    await Bun.sleep(50);
    expect([starts(w), openRuns(w), w.machine.alive(), outbox(w)]).toEqual([1, 1, 1, 1]);
    const third = hub(w, null);
    await third.reattachAll();
    await until(() => answers(w) === 2 && status(w) === "ready", "the answer of the next hub");
    expect([w.machine.texts(), starts(w)]).toEqual([["say zero", "say waiting"], 1]);
  });
});

describe("one Claude per session", () => {
  test("an older run still on record at boot is ended, and only the newest is taken up", async () => {
    const w = world();
    const first = hub(w, null);
    say(first, "say zero");
    await until(() => answers(w) === 1 && status(w) === "ready", "the first answer");
    await first.closeAll();
    await w.machine.start({ runId: "r_0older", argv: ["claude"], cwd: CWD });
    w.db.run(
      "INSERT INTO runs (id, session_id, grant_id, claude_session_id, cwd, state, started_at) VALUES ('r_0older', ?, ?, ?, ?, 'live', 0)",
      [SESSION, GRANT, CLAUDE, CWD],
    );
    expect([w.machine.alive(), openRuns(w)]).toEqual([2, 2]);
    const second = hub(w, null);
    const picked = second.reattachAll();
    say(second, "say next");
    await picked;
    await until(() => answers(w) === 2 && status(w) === "ready", "the next answer");
    expect([starts(w), w.machine.alive(), openRuns(w)]).toEqual([2, 1, 1]);
    expect(w.machine.texts()).toEqual(["say zero", "say next"]);
    expect(w.db.query("SELECT state, reason FROM runs WHERE id = 'r_0older'").get()).toEqual({
      state: "exited",
      reason: "superseded",
    });
  });

  test("an older run that cannot be ended yet stays on record for the next start of the hub", async () => {
    const w = world();
    const first = hub(w, null);
    say(first, "say zero");
    await until(() => answers(w) === 1 && status(w) === "ready", "the first answer");
    await first.closeAll();
    await w.machine.start({ runId: "r_0older", argv: ["claude"], cwd: CWD });
    w.db.run(
      "INSERT INTO runs (id, session_id, grant_id, claude_session_id, cwd, state, started_at) VALUES ('r_0older', ?, ?, ?, ?, 'live', 0)",
      [SESSION, GRANT, CLAUDE, CWD],
    );
    w.machine.unreachable = true;
    const second = hub(w, null);
    await second.reattachAll();
    await Bun.sleep(20);
    expect([w.machine.alive(), openRuns(w), status(w)]).toEqual([2, 2, "ready"]);
    await second.closeAll();
    w.machine.unreachable = false;
    await hub(w, null).reattachAll();
    await until(() => openRuns(w) === 1, "the older run");
    expect([w.machine.alive(), status(w)]).toEqual([1, "ready"]);
  });

  test("a Claude that ends while it is taken up again leaves the session stopped, not offline", async () => {
    const w = world();
    const first = hub(w, null);
    say(first, "say zero");
    await until(() => answers(w) === 1 && status(w) === "ready", "the first answer");
    await first.closeAll();
    const link = gate();
    w.machine.writerGate = link.open;
    const second = hub(w, null);
    const picked = second.reattachAll();
    await until(() => w.machine.atGate === 1, "the writer");
    const [runId = ""] = [...w.machine.runs.keys()].filter((id) => id.startsWith("r_"));
    void w.machine.stop(runId, "stopped");
    await until(() => status(w) === "stopped", "a stopped session");
    link.pass();
    await picked;
    await Bun.sleep(20);
    expect([status(w), second.isLive(SESSION), openRuns(w)]).toEqual(["stopped", false, 0]);
  });

  test("the late end of an older run does not touch the state of the next Claude", async () => {
    const w = world();
    const runs = hub(w, null);
    say(runs, "say zero");
    await until(() => answers(w) === 1 && status(w) === "ready", "the first answer");
    const [older = ""] = [...w.machine.runs.keys()].filter((runId) => runId.startsWith("r_"));
    const late = gate();
    w.machine.inspectFirst = older;
    w.machine.inspectGate = late.open;
    void w.machine.stop(older, "idle");
    await until(() => !runs.isLive(SESSION), "the end of the first Claude");
    say(runs, "say next");
    await until(() => answers(w) === 2 && status(w) === "ready", "the next answer");
    late.pass();
    await until(() => notices(w, "run_ended").length === 1, "the late end");
    await Bun.sleep(20);
    expect([status(w), runs.isLive(SESSION), openRuns(w)]).toEqual(["ready", true, 1]);
  });
});

const writtenAgo = (w: World, hours: number): void => {
  w.db.run("UPDATE outbox SET created_at = ? WHERE sent_at IS NULL", [
    systemClock.now() - hours * 60 * 60 * 1000,
  ]);
};

const inLine = (w: World, ...ids: readonly string[]): boolean =>
  ids.every((id) =>
    events(w).some(
      (row) =>
        row.kind === "command_lifecycle" && row.payload.includes(id) && row.payload.includes('"queued"'),
    ),
  );

const spoken = (w: World): string[] =>
  events(w).flatMap((row) => (row.kind === "assistant" ? [textOf(row.payload)] : []));

const problemOf = async (job: Promise<unknown>): Promise<unknown> => {
  try {
    await job;
    return null;
  } catch (error) {
    return error instanceof HubError ? error.detail?.problem : error;
  }
};

describe("messages that stand in line at Claude", () => {
  const busy = async (work = "wait 60000", shows = "busy") => {
    const w = world();
    const runs = hub(w, null);
    const running = say(runs, work);
    await until(() => status(w) === shows && inLine(w, running), "a running turn");
    const next = say(runs, "say next");
    const last = say(runs, "say last");
    await until(() => inLine(w, next, last), "two messages in line");
    return { w, runs, running, next, last };
  };

  test("are taken back one by one, and the others are answered", async () => {
    const { w, runs, next, last } = await busy("tool ls", "waiting_answer");
    expect(await runs.takeOneBack(SESSION, next)).toEqual({ opIds: [next] });
    expect(await runs.takeOneBack(SESSION, next)).toEqual({ opIds: [] });
    const requestId = w.projections.get(SESSION)?.pending[0]?.requestId ?? "";
    const updatedInput = runs.requestInput(SESSION, requestId);
    await runs.answer(SESSION, requestId, { allow: true, updatedInput });
    await until(() => spoken(w).includes("last"), "the last answer");
    await until(() => status(w) === "ready", "a quiet session");
    expect(spoken(w)).not.toContain("next");
    expect(await problemOf(runs.takeOneBack(SESSION, last))).toBe("message_taken");
    expect(notices(w, "delivery_dropped")).toEqual([]);
  });

  test("are read at once when the person says so: the running work is cut and nothing is lost", async () => {
    const { w, runs, running, last } = await busy();
    await runs.sendNow(SESSION, last);
    await until(() => status(w) === "ready", "a quiet session");
    expect(spoken(w)).toContain("next");
    expect(spoken(w)).toContain("last");
    expect(notices(w, "delivery_dropped")).toEqual([]);
    expect(await runs.interrupt(SESSION)).toEqual({ opIds: [] });
    await runs.sendNow(SESSION, running);
    expect(await problemOf(runs.takeOneBack(SESSION, last))).toBe("message_taken");
  });

  test("cannot be taken back once Claude reads them", async () => {
    const { runs, running } = await busy();
    expect(await problemOf(runs.takeOneBack(SESSION, running))).toBe("message_taken");
  });

  test("come back with an interrupt, once", async () => {
    const { w, runs, next, last } = await busy();
    expect(await runs.takeOneBack(SESSION, last)).toEqual({ opIds: [last] });
    expect(await runs.interrupt(SESSION)).toEqual({ opIds: [next] });
    await until(() => status(w) === "ready", "a quiet session");
    expect(await runs.interrupt(SESSION)).toEqual({ opIds: [] });
    expect(spoken(w)).not.toContain("next");
  });

  test("come back once also when Claude answers late, and one asked for while the link broke", async () => {
    const { w, runs, next, last } = await busy();
    w.machine.failNextSend = true;
    await expect(runs.takeOneBack(SESSION, next)).rejects.toThrow();
    const [run] = w.machine.runs.values();
    const real = run?.fake.input.bind(run.fake);
    Object.assign(run?.fake ?? {}, {
      input: (raw: string) => {
        setTimeout(() => real?.(raw), raw.includes("cancel_async_message") ? 60 : 0);
      },
    });
    expect(await runs.takeOneBack(SESSION, last)).toEqual({ opIds: [last] });
    expect(await runs.takeOneBack(SESSION, last)).toEqual({ opIds: [] });
    expect(await runs.interrupt(SESSION)).toEqual({ opIds: [next] });
    expect(await runs.interrupt(SESSION)).toEqual({ opIds: [] });
  });

  test("come back when the session is stopped", async () => {
    const { runs, next, last } = await busy();
    expect(await runs.stop(SESSION, "stopped")).toEqual({ opIds: [next, last] });
  });

  test("are still known after the hub started again", async () => {
    const { w, runs, next, last } = await busy();
    await runs.closeAll();
    const again = hub(w, null);
    await again.reattachAll();
    expect(await again.takeOneBack(SESSION, last)).toEqual({ opIds: [last] });
    expect(await again.interrupt(SESSION)).toEqual({ opIds: [next] });
  });

  test("a quiet question works beside a turn, and every way to get no answer has a name", async () => {
    const { w, runs } = await busy("slow 80");
    expect(await runs.question(SESSION, { subtype: "get_settings" })).toMatchObject({ applied: {} });
    expect(await problemOf(runs.question(SESSION, { subtype: "nothing_like_this" }))).toBe(
      "claude_lacks_this",
    );
    const [run] = w.machine.runs.values();
    Object.assign(run?.fake ?? {}, { input: () => undefined });
    expect(await problemOf(runs.question(SESSION, { subtype: "get_settings" }, 30))).toBe("claude_no_answer");
    await runs.stop(SESSION, "stopped");
    expect(await problemOf(runs.question(SESSION, { subtype: "get_settings" }))).toBe("claude_at_rest");
    expect(events(w).filter((row) => row.payload.includes("apex-a-"))).toEqual([]);
  });

  test("a question while Claude starts waits for it", async () => {
    const w = world();
    const boot = gate();
    w.machine.startGate = boot.open;
    const runs = hub(w, null);
    say(runs, "say one");
    await until(() => status(w) === "starting" && runs.isLive(SESSION), "a starting Claude");
    let answered = false;
    const question = runs.question(SESSION, { subtype: "get_settings" }).then((answer) => {
      answered = true;
      return answer;
    });
    await Bun.sleep(30);
    expect(answered).toBe(false);
    boot.pass();
    expect(await question).toMatchObject({ applied: {} });
  });

  test("a Claude that gives no answer is told as such, and the message stays", async () => {
    const { w, runs, next } = await busy("slow 80");
    const [run] = w.machine.runs.values();
    const real = run?.fake.input.bind(run.fake);
    Object.assign(run?.fake ?? {}, {
      input: (raw: string) => {
        if (!raw.includes("cancel_async_message")) {
          real?.(raw);
        }
      },
    });
    expect(await problemOf(runs.takeOneBack(SESSION, next))).toBe("claude_no_answer");
    await until(() => spoken(w).includes("next"), "its answer");
  }, 10_000);
});

describe("a machine that is away", () => {
  test("one of several waiting messages can be taken back alone", async () => {
    const w = world();
    const runs = hub(w, null);
    say(runs, "say zero");
    await until(() => answers(w) === 1 && status(w) === "ready", "the first answer");
    runs.setRetryDelays([60_000]);
    w.machine.away = true;
    w.machine.loseLinks();
    await until(() => status(w) === "offline", "an offline session");
    const first = say(runs, "say first");
    const second = say(runs, "say second");
    await until(() => status(w) === "message_waiting", "waiting messages");
    expect(await runs.takeOneBack(SESSION, first)).toEqual({ opIds: [first], unreached: LOST });
    expect([status(w), outbox(w)]).toEqual(["message_waiting", 1]);
    expect(events(w).filter((row) => row.subtype === "delivery_dropped" && row.visible)).toEqual([]);
    w.machine.away = false;
    runs.wake(GRANT);
    await until(() => answers(w) === 2 && status(w) === "ready", "the second answer");
    expect(w.machine.texts()).toEqual(["say zero", "say second"]);
    expect(await problemOf(runs.takeOneBack(SESSION, second))).toBe("message_taken");
  });

  test("Stop takes the waiting message back and says that Claude may still work there", async () => {
    const w = world();
    const runs = hub(w, null);
    say(runs, "say zero");
    await until(() => answers(w) === 1 && status(w) === "ready", "the first answer");
    runs.setRetryDelays([60_000]);
    w.machine.away = true;
    w.machine.loseLinks();
    await until(() => status(w) === "offline", "an offline session");
    const id = say(runs, "say late");
    await until(() => notices(w, "delivery_retry").length === 1, "the retry");
    expect(status(w)).toBe("message_waiting");
    expect(await runs.stop(SESSION, "stopped")).toEqual({ opIds: [id], unreached: LOST });
    expect(notices(w, "delivery_dropped")).toEqual([
      { count: 1, opIds: [id], because: "stopped", unreached: LOST },
    ]);
    await expect(runs.stop(SESSION, "stopped")).rejects.toThrow("machine unreachable");
    expect([status(w), outbox(w), runs.isLive(SESSION)]).toEqual(["offline", 0, true]);
    w.machine.away = false;
    await until(() => status(w) === "ready", "the link");
    expect([w.machine.texts(), starts(w)]).toEqual([["say zero"], 1]);
  });

  test("a message waits for it far beyond the retries, and goes out when it is back", async () => {
    const w = world();
    const runs = hub(w, null);
    say(runs, "say zero");
    await until(() => answers(w) === 1 && status(w) === "ready", "the first answer");
    w.machine.away = true;
    w.machine.loseLinks();
    await until(() => status(w) === "offline", "an offline session");
    say(runs, "say late");
    writtenAgo(w, 23);
    await Bun.sleep(150);
    expect([status(w), outbox(w)]).toEqual(["message_waiting", 1]);
    expect([notices(w, "delivery_retry").length, notices(w, "delivery_failed")]).toEqual([1, []]);
    w.machine.away = false;
    runs.wake(GRANT);
    await until(() => answers(w) === 2 && status(w) === "ready", "the late answer");
    expect(w.machine.texts()).toEqual(["say zero", "say late"]);
  });

  test("a long wait does not use up the tries for another fault", async () => {
    const w = world();
    w.access = "open";
    let link = failing(reset);
    let away: ErrorDetail | null = null;
    const runs = hub(w, null, undefined, () => link, {
      setAway: (_grantId, problem) => {
        away = problem;
      },
      problemOf: () => away,
    });
    say(runs, "say hello");
    await until(() => notices(w, "delivery_retry").length === 1, "the retry");
    await Bun.sleep(100);
    expect(notices(w, "delivery_failed")).toEqual([]);
    link = stubTransport({
      state: "ready",
      connect: async () => undefined,
      exec: async () => ({ code: 1, signal: null, lost: false, stdout: "", stderr: "no space left" }),
    });
    away = null;
    const from = Date.now();
    await until(() => notices(w, "delivery_failed").length === 1, "giving up");
    expect(Date.now() - from).toBeGreaterThan(25);
    expect(outbox(w)).toBe(0);
  });

  test("after a day the message is given up, the session is offline, not busy, and the notice says it", async () => {
    const w = world();
    const runs = hub(w, null);
    say(runs, "say zero");
    await until(() => answers(w) === 1 && status(w) === "ready", "the first answer");
    w.machine.away = true;
    w.machine.loseLinks();
    await until(() => status(w) === "offline", "an offline session");
    say(runs, "say late");
    writtenAgo(w, 25);
    const from = Date.now();
    await until(() => notices(w, "delivery_failed").length === 1, "giving up");
    expect(Date.now() - from).toBeGreaterThan(20);
    await until(() => status(w) === "offline", "an offline session again", 500);
    expect(outbox(w)).toBe(0);
    expect(notices(w, "delivery_failed")[0]).toMatchObject({
      gaveUp: true,
      detail: { problem: "message_given_up", params: { machine: "?" } },
    });
  });

  test("a choice made meanwhile is kept, says so, and reaches the same Claude later", async () => {
    const w = world();
    const runs = hub(w, null);
    say(runs, "say zero");
    await until(() => answers(w) === 1 && status(w) === "ready", "the first answer");
    expect(await runs.configure(SESSION, { model: "opus" })).toBeNull();
    w.machine.away = true;
    w.machine.loseLinks();
    expect(await runs.configure(SESSION, { permissionMode: "acceptEdits", model: "sonnet" })).toEqual(LOST);
    expect(await runs.configure(SESSION, { effort: "low" })).toEqual(LOST);
    expect(w.projections.get(SESSION)).toMatchObject({
      permissionMode: "acceptEdits",
      model: "sonnet",
      effort: "low",
    });
    w.machine.away = false;
    runs.wake(GRANT);
    const [run] = w.machine.runs.values();
    const inputs = (): string => run?.inputs.join("\n") ?? "";
    await until(() => inputs().includes("effortLevel"), "the choices on the new link");
    const asked = inputs();
    expect(asked).toContain('{"subtype":"set_permission_mode","mode":"acceptEdits"}');
    expect(asked).toContain('{"subtype":"set_model","model":"sonnet"}');
    expect(asked).toContain('"effortLevel":"low"');
    expect(starts(w)).toBe(1);
  });

  test("a restarted machine ends an idle session as closed, not as failed", async () => {
    const w = world();
    const runs = hub(w, null);
    say(runs, "say zero");
    await until(() => answers(w) === 1 && status(w) === "ready", "the first answer");
    const inspect = w.machine.inspect.bind(w.machine);
    w.machine.away = true;
    w.machine.loseLinks();
    await until(() => status(w) === "offline", "an offline session");
    for (const runId of w.machine.runs.keys()) {
      w.machine.lose(runId);
    }
    w.machine.inspect = async (runId) => ({ ...(await inspect(runId)), state: "lost", exitCode: null });
    w.machine.away = false;
    runs.wake(GRANT);
    await until(() => !runs.isLive(SESSION), "the end of the run");
    await until(() => status(w) !== "offline", "a settled session");
    expect(status(w)).toBe("stopped");
  });

  for (const [what, text, there] of [
    ["was quiet", "say zero", (w: World) => answers(w) === 1 && status(w) === "ready"],
    ["was working", "slow 60000", (w: World) => status(w) === "busy"],
  ] as const) {
    for (const answers of [true, false]) {
      test(`a Claude that ${what} and vanishes before its link breaks ends as closed on a machine that ${answers ? "still answers" : "is gone too"}`, async () => {
        const w = world();
        const runs = hub(w, null);
        say(runs, text);
        await until(() => there(w), what);
        const inspect = w.machine.inspect.bind(w.machine);
        w.machine.inspect = async (runId) => {
          if (!answers) {
            throw new RunError("failed", "machine unreachable");
          }
          return { ...(await inspect(runId)), state: "lost", exitCode: null };
        };
        for (const runId of w.machine.runs.keys()) {
          w.machine.lose(runId);
        }
        await until(() => notices(w, "run_ended").length === 1, "the end of the run");
        expect(status(w)).toBe("stopped");
        expect(notices(w, "run_ended")).toEqual([{ exitCode: null, reason: null }]);
        expect(notices(w, "work_cut").map((notice) => notice.detail)).toEqual(
          what === "was quiet" ? [] : [{ problem: "claude_cut_off", params: { machine: "?" } }],
        );
      });
    }
  }

  test("a Claude that ends with an error is still told as failed", async () => {
    const w = world();
    const runs = hub(w, null);
    say(runs, "say zero");
    await until(() => answers(w) === 1 && status(w) === "ready", "the first answer");
    for (const runId of w.machine.runs.keys()) {
      w.machine.lose(runId);
    }
    await until(() => !runs.isLive(SESSION), "the end of the run");
    await until(() => status(w) !== "ready", "a settled session");
    expect(status(w)).toBe("failed");
    expect(notices(w, "run_ended")).toEqual([{ exitCode: 137, reason: null }]);
  });

  test("a refused key stays the reason when the machine then closes the door", async () => {
    const w = world();
    w.access = "open";
    const known: { problem: ErrorDetail | null } = { problem: null };
    let link = failing(refusedKey);
    const runs = hub(w, null, undefined, () => link, {
      setAway: (_grantId, problem) => {
        known.problem = problem;
      },
      problemOf: () => known.problem,
    });
    runs.setRetryDelays([10, 10, 10, 60_000]);
    say(runs, "say hello");
    await until(() => notices(w, "delivery_retry").length === 1, "the retry");
    link = failing(reset);
    await Bun.sleep(80);
    const refused = { problem: "machine_refused_key" };
    expect([known.problem, w.projections.get(SESSION)?.problem]).toMatchObject([refused, refused]);
    expect(notices(w, "delivery_retry").length).toBe(1);
  });

  test("a Claude that does not end is told as such", async () => {
    const w = world();
    w.access = "open";
    const runs = hub(w, null);
    say(runs, "say zero");
    await until(() => answers(w) === 1 && status(w) === "ready", "the first answer");
    for (const runId of w.machine.runs.keys()) {
      w.machine.stuck.add(runId);
    }
    await expect(runs.stop(SESSION, "stopped")).rejects.toMatchObject({
      detail: { problem: "claude_still_running", params: { machine: "shop" } },
    });
  });

  const box = { alias: "shop", name: "shop.test", port: 22 };
  const refusedKey = new SshError("auth_failed", "shop.test refused the hub's key", {
    hop: box,
    user: "ayse",
  });
  const reset = new SshError("unreachable", "cannot reach shop.test: read ECONNRESET", { hop: box });
  const failing = (error: SshError): Transport =>
    stubTransport({
      state: "failed",
      connect: () => Promise.reject(error),
      exec: () => Promise.reject(error),
    });
  const runFromBefore = (w: World): void => {
    w.db.run(
      "INSERT INTO runs (id, session_id, grant_id, claude_session_id, cwd, state, started_at, out_offset) VALUES ('r_1', ?, ?, ?, ?, 'live', 1, 9)",
      [SESSION, GRANT, CLAUDE, CWD],
    );
  };

  test("a run from before the key was fixed uses the new connection and stops blaming the machine", async () => {
    const w = world();
    w.access = "open";
    runFromBefore(w);
    let link = failing(refusedKey);
    const told: (string | null)[] = [];
    const runs = hub(w, null, undefined, () => link, {
      setAway: (_grantId, problem) => {
        told.push(problem?.problem ?? null);
      },
      problemOf: () => null,
    });
    await runs.reattachAll();
    await until(() => status(w) === "offline", "an offline session");
    runs.wake(GRANT);
    await until(() => told.length > 0, "the refused key");
    expect(new Set(told)).toEqual(new Set(["machine_refused_key"]));
    link = stubTransport({
      exec: async () => ({
        code: 0,
        signal: null,
        lost: false,
        stdout: "run=r_1 state=missing exit=- reason=- pid=- out=0 err=0\n",
        stderr: "",
      }),
    });
    const before = told.length;
    runs.wake(GRANT);
    await until(() => status(w) === "stopped", "the end of the old run", 1000);
    expect([told.slice(before), runs.isLive(SESSION)]).toEqual([[], false]);
  });

  test("an account switch waits for it instead of leaving the old Claude behind", async () => {
    const w = world();
    let accountId = "a_1";
    w.machine.secrets = (secret) => secret;
    const runs = hub(w, null, () => ({ accountId, tokenFile: `~/slots/${accountId}` }));
    say(runs, "say zero");
    await until(() => answers(w) === 1 && status(w) === "ready", "the first answer");
    accountId = "a_2";
    runs.setRetryDelays([60_000]);
    w.machine.away = true;
    say(runs, "say next");
    await until(() => notices(w, "delivery_retry").length === 1, "the retry");
    expect([w.machine.alive(), starts(w), openRuns(w), runs.accountOf(SESSION)]).toEqual([1, 1, 1, "a_1"]);
    expect(notices(w, "account_switch")).toEqual([]);
    w.machine.away = false;
    runs.setRetryDelays([10, 10, 10]);
    w.machine.loseLinks();
    await until(() => status(w) === "ready", "the link");
    say(runs, "say more");
    await until(() => status(w) === "ready" && outbox(w) === 0, "the answers");
    expect(new Set(w.machine.texts())).toEqual(new Set(["say zero", "say next", "say more"]));
    expect([w.machine.alive(), openRuns(w)]).toEqual([1, 1]);
  });
});

describe("a Claude the hub reads but cannot write to", () => {
  const MUTE: ErrorDetail = { problem: "claude_unwritable", params: { machine: "?" } };

  const answered = async (): Promise<{ w: World; runs: Runs }> => {
    const w = world();
    const runs = hub(w, null);
    say(runs, "say zero");
    await until(() => answers(w) === 1 && status(w) === "ready", "the first answer");
    return { w, runs };
  };

  const relinked = async (w: World, runs: Runs): Promise<Runs> => {
    w.machine.loseLinks();
    await until(() => status(w) === "offline", "an offline session");
    runs.wake(GRANT);
    return runs;
  };

  const mute = async (w: World, runs: Runs): Promise<void> => {
    w.machine.thinksItLost = true;
    await relinked(w, runs);
    await until(() => w.projections.get(SESSION)?.problem?.problem === MUTE.problem, "the problem");
    expect(status(w)).toBe("offline");
  };

  const waitsFor = async (w: World): Promise<void> => {
    await until(() => notices(w, "delivery_retry").length > 0, "the word about the waiting message", 8000);
    expect(notices(w, "delivery_retry").map(({ detail }) => detail)).toEqual([MUTE]);
    await until(() => status(w) === "message_waiting", "a waiting message");
    expect([outbox(w), starts(w), w.projections.get(SESSION)?.problem]).toEqual([1, 1, MUTE]);
  };

  for (const [how, spoil] of [
    ["the machine takes it for gone", (m: Machine, on: boolean) => (m.thinksItLost = on)],
    ["its input does not open", (m: Machine, on: boolean) => (m.refusesWriters = on)],
  ] as const) {
    for (const [when, relink] of [
      ["after a dropped link", relinked],
      [
        "after a restart of the hub",
        async (w: World, runs: Runs) => {
          await runs.closeAll();
          const next = hub(w, null);
          await next.reattachAll();
          return next;
        },
      ],
    ] as const) {
      test(`keeps the message and hands it over once when it can: ${how}, ${when}`, async () => {
        const { w, runs: first } = await answered();
        spoil(w.machine, true);
        const runs = await relink(w, first);
        await until(() => w.projections.get(SESSION)?.problem?.problem === MUTE.problem, "the problem");
        say(runs, "say late");
        await waitsFor(w);
        await Bun.sleep(150);
        expect([notices(w, "delivery_failed"), outbox(w), status(w)]).toEqual([[], 1, "message_waiting"]);
        spoil(w.machine, false);
        runs.wake(GRANT);
        await until(() => answers(w) === 2 && status(w) === "ready", "the late answer");
        expect(w.machine.texts()).toEqual(["say zero", "say late"]);
        expect([w.projections.get(SESSION)?.problem, starts(w), outbox(w)]).toEqual([undefined, 1, 0]);
      });
    }
  }

  test("is linked anew by itself when only its input breaks, and takes a message sent meanwhile once", async () => {
    const { w, runs } = await answered();
    runs.setRetryDelays([1000, 1000, 1000, 1000]);
    w.machine.loseWriters();
    say(runs, "say next");
    await until(() => answers(w) === 2 && status(w) === "ready", "the next answer", 4000);
    expect(w.machine.texts()).toEqual(["say zero", "say next"]);
    expect([notices(w, "delivery_failed"), starts(w), outbox(w)]).toEqual([[], 1, 0]);
    w.machine.loseWriters();
    await Bun.sleep(5);
    runs.wake(GRANT);
    await Bun.sleep(100);
    expect([status(w), w.projections.get(SESSION)?.problem]).toEqual(["ready", undefined]);
    say(runs, "say more");
    await until(() => answers(w) === 3 && status(w) === "ready", "the third answer");
    expect(notices(w, "delivery_retry")).toHaveLength(1);
  });

  test("goes on showing its work while its input is broken, and says what is wrong", async () => {
    const w = world();
    const runs = hub(w, null);
    say(runs, "slow 60000");
    await until(() => status(w) === "busy" && w.machine.texts().length === 1, "the work");
    await until(() => w.projections.activityOf(SESSION).turn, "the turn");
    w.machine.refusesWriters = true;
    w.machine.loseWriters();
    await Bun.sleep(5);
    runs.wake(GRANT);
    await until(() => w.projections.get(SESSION)?.problem !== undefined, "the problem");
    expect([w.projections.get(SESSION)?.problem, status(w)]).toEqual([MUTE, "busy"]);
    w.machine.refusesWriters = false;
    runs.wake(GRANT);
    await until(() => w.projections.get(SESSION)?.problem === undefined, "the new link");
    expect([status(w), starts(w)]).toEqual(["busy", 1]);
  });

  test("gives the waiting message back to the person", async () => {
    const { w, runs } = await answered();
    await mute(w, runs);
    const id = say(runs, "say late");
    await waitsFor(w);
    expect(runs.takeBack(SESSION)).toEqual({ opIds: [id] });
    expect([status(w), outbox(w), w.projections.get(SESSION)?.problem]).toEqual(["offline", 0, MUTE]);
    w.machine.thinksItLost = false;
    runs.wake(GRANT);
    await until(() => status(w) === "ready", "the link");
    expect(w.machine.texts()).toEqual(["say zero"]);
  });

  test("ends with Stop, also when its output never closes, and the next message goes to a new one", async () => {
    const { w, runs } = await answered();
    w.machine.readersHang = true;
    await mute(w, runs);
    const id = say(runs, "say late");
    await waitsFor(w);
    expect((await runs.stop(SESSION, "stopped")).opIds).toEqual([id]);
    await until(() => !runs.isLive(SESSION), "the end of the run", 1000);
    expect([status(w), outbox(w), w.projections.get(SESSION)?.problem]).toEqual(["stopped", 0, undefined]);
    w.machine.thinksItLost = false;
    w.machine.readersHang = false;
    say(runs, "say again");
    await until(() => answers(w) === 2 && status(w) === "ready", "the answer of the next one");
    expect([w.machine.texts(), starts(w)]).toEqual([["say zero", "say again"], 2]);
  }, 15_000);

  test("that has ended while its output never closes makes room for the next one", async () => {
    const { w, runs: first } = await answered();
    await first.closeAll();
    w.machine.readersHang = true;
    for (const run of w.machine.runs.values()) {
      run.exitCode = 0;
    }
    const runs = hub(w, null);
    await runs.reattachAll();
    say(runs, "say again");
    await until(() => answers(w) === 2 && status(w) === "ready", "the answer of the next one", 12_000);
    expect([w.machine.texts(), starts(w)]).toEqual([["say zero", "say again"], 2]);
  }, 15_000);

  test("is named as the reason when a message is given up after a day", async () => {
    const { w, runs } = await answered();
    await mute(w, runs);
    say(runs, "say late");
    writtenAgo(w, 25);
    await until(() => notices(w, "delivery_failed").length === 1, "giving up");
    expect(notices(w, "delivery_failed")[0]).toMatchObject({ gaveUp: true, detail: MUTE });
    expect([status(w), outbox(w)]).toEqual(["offline", 0]);
  }, 15_000);

  test("is named as the reason for everything else that needs its input", async () => {
    const { w, runs } = await answered();
    await mute(w, runs);
    expect(await problemOf(runs.question(SESSION, { subtype: "mcp_status" }, 100))).toBe(MUTE.problem);
    expect(await problemOf(runs.interrupt(SESSION))).toBe(MUTE.problem);
    expect(await problemOf(runs.stopTask(SESSION, "t1"))).toBe(MUTE.problem);
    expect(await runs.configure(SESSION, { effort: "low" })).toEqual(MUTE);
    w.machine.thinksItLost = false;
    runs.wake(GRANT);
    const [run] = w.machine.runs.values();
    await until(() => run?.inputs.join("").includes('"effortLevel":"low"') === true, "the choice");
  });
});

describe("a turn Claude announced before the machine went away", () => {
  const announced = async () => {
    const w = world();
    const runs = hub(w, null);
    say(runs, "say zero");
    await until(() => answers(w) === 1 && status(w) === "ready", "the first answer");
    const run = [...w.machine.runs].find(([id]) => id.startsWith("r_"))?.[1];
    const task = { task_id: "b1", run_id: "br1", task_type: "local_bash", description: "npm test" };
    run?.emit({ type: "system", subtype: "task_started", ...task, is_backgrounded: true });
    run?.emit({ type: "system", subtype: "task_notification", ...task, status: "completed" });
    await until(() => status(w) === "busy", "the announced turn");
    return { w, runs };
  };
  const pass = (w: World, runs: Runs, ms: number): string | undefined => {
    w.clock.ahead += ms;
    runs.expireDue();
    return status(w);
  };

  test("leaves the session offline however long it is away, and is over once it is back", async () => {
    const { w, runs } = await announced();
    w.machine.away = true;
    w.machine.loseLinks();
    await until(() => status(w) === "offline", "an offline session");
    expect(pass(w, runs, 31_000)).toBe("offline");
    w.machine.away = false;
    runs.wake(GRANT);
    await until(() => status(w) === "ready", "the end of the announced turn");
  });

  test("is waited for again when the machine is back in time", async () => {
    const { w, runs } = await announced();
    w.machine.away = true;
    w.machine.loseLinks();
    await until(() => status(w) === "offline", "an offline session");
    expect(pass(w, runs, 10_000)).toBe("offline");
    w.machine.away = false;
    runs.wake(GRANT);
    await until(() => status(w) !== "offline", "the link");
    expect(status(w)).toBe("busy");
    expect(pass(w, runs, 21_000)).toBe("ready");
  });

  test("says nothing about a session whose machine did not take the stop", async () => {
    const { w, runs } = await announced();
    w.machine.away = true;
    await expect(runs.stop(SESSION, "stopped")).rejects.toThrow("machine unreachable");
    expect([status(w), runs.isLinked(SESSION)]).toEqual(["offline", true]);
    expect(pass(w, runs, 31_000)).toBe("offline");
  });
});

describe("Stop during an account switch", () => {
  test("answers when the old Claude has ended, and starts no new one", async () => {
    const w = world();
    let accountId = "a_1";
    w.machine.secrets = (secret) => secret;
    const first = hub(w, null, () => ({ accountId, tokenFile: `~/slots/${accountId}` }));
    say(first, "say zero");
    await until(() => answers(w) === 1 && status(w) === "ready", "the first answer");
    await first.closeAll();
    accountId = "a_2";
    const slow = gate();
    w.machine.inspectFirst = [...w.machine.runs.keys()].find((runId) => runId.startsWith("r_")) ?? null;
    w.machine.inspectGate = slow.open;
    const switching = gate();
    w.machine.slowStops.push(switching.open);
    const second = hub(w, null, () => ({ accountId, tokenFile: `~/slots/${accountId}` }));
    const picked = second.reattachAll();
    say(second, "say dropped");
    let answered = false;
    const stopping = second.stop(SESSION, "stopped").then(() => {
      answered = true;
    });
    slow.pass();
    await until(() => w.machine.stops() === 2, "both stops");
    await Bun.sleep(30);
    expect([answered, second.isLive(SESSION)]).toEqual([false, false]);
    await expect(second.interrupt(SESSION)).rejects.toMatchObject({ code: "conflict" });
    switching.pass();
    await stopping;
    expect([status(w), second.isLive(SESSION), w.machine.alive(), openRuns(w)]).toEqual([
      "stopped",
      false,
      0,
      0,
    ]);
    await picked;
    await Bun.sleep(50);
    expect([starts(w), w.machine.texts(), status(w)]).toEqual([1, ["say zero"], "stopped"]);
  });
});

describe("a dropped message ends its file save", () => {
  for (const how of ["interrupt", "stop"] as const) {
    test(`${how} tells the writer, does not wait for it and lets the next message go`, async () => {
      const w = world();
      const signals: AbortSignal[] = [];
      const runs = hub(w, (message, signal) => {
        signals.push(signal);
        return message.line.includes("say next")
          ? Promise.resolve(finish(message.line))
          : new Promise(() => undefined);
      });
      say(runs, "say read", [file]);
      await until(() => signals.length === 1, "the writer");
      expect(signals[0]?.aborted).toBe(false);
      await (how === "stop" ? runs.stop(SESSION, "stopped") : runs.interrupt(SESSION));
      expect(signals[0]?.aborted).toBe(true);
      expect(status(w)).toBe(how === "stop" ? "stopped" : "ready");
      say(runs, "say next", how === "stop" ? [file] : undefined);
      await until(() => answers(w) === 1 && status(w) === "ready", "the next message", 1000);
      expect(w.machine.texts()).toEqual(["say next"]);
      expect(dropCounts(w)).toEqual([1]);
      expect([notices(w, "delivery_failed"), notices(w, "delivery_retry"), outbox(w)]).toEqual([[], [], 0]);
    });

    for (const [what, failure] of [
      ["for good", full()],
      ["for now", offline()],
    ] as const) {
      test(`a save that fails ${what} because of ${how} adds no second notice`, async () => {
        const w = world();
        let asked = 0;
        const runs = hub(w, (_message, signal) => {
          asked += 1;
          return new Promise((_resolve, reject) => {
            signal.addEventListener("abort", () => reject(failure));
          });
        });
        say(runs, "say read", [file]);
        await until(() => asked === 1, "the writer");
        await (how === "stop" ? runs.stop(SESSION, "stopped") : runs.interrupt(SESSION));
        await Bun.sleep(60);
        expect(dropCounts(w)).toEqual([1]);
        expect([notices(w, "delivery_failed"), notices(w, "delivery_retry")]).toEqual([[], []]);
        expect([asked, outbox(w), status(w)]).toEqual([1, 0, how === "stop" ? "stopped" : "ready"]);
      });
    }
  }
});

describe("interrupting between two tries", () => {
  test("a message whose file waits for its next try is dropped with the ones behind it", async () => {
    const w = world();
    const desk = new Desk();
    desk.failures = [offline(), offline()];
    const runs = hub(w, desk.write);
    runs.setRetryDelays([200, 200]);
    say(runs, "say read", [file]);
    await until(() => notices(w, "delivery_retry").length === 1, "the retry");
    say(runs, "say behind");
    await until(() => desk.asked.length === 2, "the second try");
    await Bun.sleep(20);
    await runs.interrupt(SESSION);
    expect(dropCounts(w)).toEqual([2]);
    expect([status(w), outbox(w), runs.isLive(SESSION)]).toEqual(["ready", 0, true]);
    await Bun.sleep(300);
    expect([w.machine.texts(), desk.asked.length, status(w)]).toEqual([[], 2, "ready"]);
    say(runs, "say next");
    await until(() => answers(w) === 1, "the next message");
    expect([w.machine.texts(), starts(w)]).toEqual([["say next"], 1]);
  });

  test("while the machine is away the session does not stay busy with the dropped message", async () => {
    const w = world();
    const desk = new Desk();
    const runs = hub(w, desk.write);
    say(runs, "say zero");
    await until(() => answers(w) === 1 && status(w) === "ready", "the first answer");
    runs.setRetryDelays([10_000]);
    desk.failures = [offline()];
    w.machine.loseLinks();
    await until(() => status(w) === "offline", "an offline session");
    const id = say(runs, "say read", [file]);
    await until(() => notices(w, "delivery_retry").length === 1, "the retry");
    expect(status(w)).toBe("message_waiting");
    expect(await runs.interrupt(SESSION)).toEqual({ opIds: [id], unreached: LOST });
    expect(dropCounts(w)).toEqual([1]);
    expect([status(w), outbox(w)]).toEqual(["offline", 0]);
    await until(() => status(w) === "ready", "the link");
    expect(w.machine.texts()).toEqual(["say zero"]);
  });

  test("what is dropped while the messages before it are written is neither written nor saved", async () => {
    const w = world();
    const desk = new Desk();
    const runs = hub(w, desk.write);
    say(runs, "say zero");
    await until(() => answers(w) === 1 && status(w) === "ready", "the first answer");
    runs.setRetryDelays([60_000]);
    w.machine.loseLinks();
    await until(() => status(w) === "offline", "an offline session");
    const line = gate();
    let writing = 0;
    w.machine.beforeWrite = async (text) => {
      if (text === "say first") {
        writing += 1;
        await line.open;
      }
    };
    say(runs, "say first");
    say(runs, "say second");
    say(runs, "say read", [file]);
    await until(() => writing === 1, "the first message on the new link");
    const pressed = runs.interrupt(SESSION);
    expect(dropCounts(w)).toEqual([3]);
    line.pass();
    await pressed;
    await until(() => status(w) === "ready", "a ready session");
    await Bun.sleep(50);
    expect([w.machine.texts(), desk.asked.length, outbox(w)]).toEqual([["say zero", "say first"], 0, 0]);
  });

  test("a message without files keeps its place and arrives", async () => {
    const w = world();
    const runs = hub(w, null);
    runs.setRetryDelays([100]);
    say(runs, "say zero");
    await until(() => answers(w) === 1 && status(w) === "ready", "the first answer");
    const asked = (): boolean =>
      [...w.machine.runs.values()].some(
        ({ inputs }) => inputs.at(-1)?.includes("get_context_usage") === true,
      );
    await until(asked, "the hub's own question after the turn");
    w.machine.failNextSend = true;
    say(runs, "say plain");
    await until(() => notices(w, "delivery_retry").length === 1, "the retry");
    await runs.interrupt(SESSION);
    expect(notices(w, "delivery_dropped")).toEqual([]);
    await until(() => answers(w) === 2, "the message");
    expect(w.machine.texts()).toEqual(["say zero", "say plain"]);
  });
});

const wanted = (w: World): number =>
  w.db.query<{ n: number }, []>("SELECT count(*) AS n FROM run_leftovers").get()?.n ?? -1;

const deleteSession = async (w: World, runs: Runs): Promise<void> => {
  await runs.forget(SESSION);
  w.projections.remove(SESSION);
  w.db.run("DELETE FROM sessions WHERE id = ?", [SESSION]);
};

describe("a session nobody touched", () => {
  const DAY = 24 * 60 * 60 * 1000;

  const age = (w: World, ms: number): void => {
    w.db.run("UPDATE events SET ts = ts - ?", [ms]);
  };

  const runOf = (w: World) => {
    const run = [...w.machine.runs].findLast(([id]) => id.startsWith("r_"))?.[1];
    if (run === undefined) {
      throw new Error("no run");
    }
    return run;
  };

  const answered = async (w: World, runs: Runs, text = "say zero"): Promise<void> => {
    const before = answers(w);
    say(runs, text);
    await until(() => answers(w) === before + 1 && status(w) === "ready", `the answer to ${text}`);
  };

  const idleRuns = (w: World): unknown[] =>
    w.db.query("SELECT state, reason FROM runs WHERE reason = 'idle'").all();

  test("gets its Claude closed after its time, keeps its place in the list, and goes on with the next message", async () => {
    const w = world();
    const runs = hub(w, null);
    await answered(w, runs);
    await runs.closeIdle(DAY);
    expect([w.machine.stops(), status(w), runs.isLive(SESSION)]).toEqual([0, "ready", true]);
    age(w, DAY);
    await Bun.sleep(60);
    const place = w.projections.get(SESSION)?.lastActivityAt;
    await Bun.sleep(5);
    await runs.closeIdle(DAY);
    expect(w.machine.calls.at(-1)).toBe("stop idle");
    expect([status(w), runs.isLive(SESSION), w.machine.alive()]).toEqual(["stopped", false, 0]);
    expect(w.projections.get(SESSION)?.lastActivityAt).toBe(place);
    expect(idleRuns(w)).toEqual([{ state: "exited", reason: "idle" }]);
    expect(notices(w, "run_ended")).toEqual([{ exitCode: 143, reason: "idle" }]);
    age(w, DAY);
    await runs.closeIdle(DAY);
    expect([w.machine.stops(), notices(w, "run_ended").length]).toEqual([1, 1]);
    await answered(w, runs, "say next");
    expect([w.machine.texts(), starts(w), openRuns(w)]).toEqual([["say zero", "say next"], 2, 1]);
    expect(w.machine.argvs.at(-1)).toContain("--resume");
  });

  test("counts from the last line a person can see: hidden lines and a new hub do not start the day again", async () => {
    const w = world();
    const first = hub(w, null);
    await answered(w, first);
    age(w, DAY);
    runOf(w).emit({ type: "system", subtype: "vcs_state_changed", session_id: CLAUDE });
    await until(() => events(w).at(-1)?.subtype === "vcs_state_changed", "the hidden line");
    await first.closeAll();
    const second = hub(w, null);
    await second.reattachAll();
    await until(() => status(w) === "ready", "the new link");
    await second.closeIdle(DAY);
    expect([status(w), w.machine.alive()]).toEqual(["stopped", 0]);
    await answered(w, second, "say next");
    await second.closeIdle(DAY);
    expect([status(w), w.machine.alive()]).toEqual(["ready", 1]);
  });

  const busy: readonly (readonly [string, string, (w: World) => boolean])[] = [
    ["a turn is running", "slow 400", (w) => status(w) === "busy"],
    ["a background command is running", "bgrun 400", (w) => status(w) === "background"],
    ["a background agent is running", "bg 400", (w) => status(w) === "background"],
    ["a question is open", "ask", (w) => status(w) === "waiting_answer"],
    ["a permission is open", "tool ls", (w) => status(w) === "waiting_answer"],
    ["a loop is scheduled", "loop check", (w) => answers(w) === 1 && status(w) === "ready"],
  ];
  for (const [when, text, there] of busy) {
    test(`keeps its Claude while ${when}`, async () => {
      const w = world();
      const runs = hub(w, null);
      say(runs, text);
      await until(() => there(w), when);
      const before = status(w);
      await runs.closeIdle(0);
      expect([w.machine.stops(), status(w), w.machine.alive()]).toEqual([0, before, 1]);
    });
  }

  test("keeps its Claude while its accounts wait for their limit, and while the machine is away", async () => {
    const w = world();
    const runs = hub(w, null);
    await answered(w, runs);
    let waits = true;
    runs.setIdleGuard((sessionId) => waits && sessionId === SESSION);
    await runs.closeIdle(0);
    expect(w.machine.stops()).toBe(0);
    waits = false;
    w.machine.loseLinks();
    await until(() => status(w) === "offline", "a lost link");
    await runs.closeIdle(0);
    expect(w.machine.stops()).toBe(0);
    await until(() => status(w) === "ready", "the link");
    await runs.closeIdle(0);
    expect([w.machine.stops(), status(w)]).toEqual([1, "stopped"]);
  });

  test("a message that comes during the close waits for it and reaches one new Claude once", async () => {
    const w = world();
    const runs = hub(w, null);
    await answered(w, runs);
    const slow = gate();
    w.machine.slowStops.push(slow.open);
    const closing = runs.closeIdle(0);
    await until(() => w.machine.stops() === 1, "the close");
    say(runs, "say meanwhile");
    await Bun.sleep(30);
    expect([w.machine.texts(), starts(w), status(w)]).toEqual([["say zero"], 1, "busy"]);
    slow.pass();
    await closing;
    await until(() => answers(w) === 2 && status(w) === "ready", "the answer of the new Claude");
    expect([w.machine.texts().at(-1), starts(w), w.machine.alive(), outbox(w)]).toEqual([
      "say meanwhile",
      2,
      1,
      0,
    ]);
    expect(notices(w, "delivery_retry")).toEqual([]);
  });

  test("ends like every other run for those who listen, and its folder goes", async () => {
    const w = world();
    w.access = "open";
    const runs = hub(w, null);
    await answered(w, runs);
    await Bun.sleep(60);
    w.heard.length = 0;
    await runs.closeIdle(0);
    expect(w.heard.filter(({ name }) => name === "runEnded")).toEqual([
      {
        name: "runEnded",
        event: expect.objectContaining({ sessionId: SESSION, reason: "idle", exitCode: 143 }),
      },
    ]);
    expect(w.heard).toContainEqual({ name: "sessionState", event: { sessionId: SESSION } });
    await until(() => w.machine.folders.size === 0, "the folder to go");
  });

  test("whose last turn ended at a usage limit counts as quiet too", async () => {
    const w = world();
    w.machine.secrets = () => "token";
    const runs = hub(w, null, () => ({ accountId: "acc_lent", tokenFile: "~/slots/acc_lent" }));
    say(runs, "limit");
    await until(() => status(w) === "limited", "the limit");
    age(w, DAY);
    await runs.closeIdle(DAY);
    expect([w.machine.alive(), status(w)]).toEqual([0, "stopped"]);
    say(runs, "limit");
    await until(() => status(w) === "limited", "the limit again");
    expect([await runs.leaveAccount("acc_lent"), w.machine.alive()]).toEqual([0, 0]);
  });

  test("that cannot be read does not keep the others open", async () => {
    const w = world();
    w.db.run("INSERT INTO sessions (id) VALUES ('s_two')");
    w.projections.create("s_two", { permissionMode: "default", model: null, effort: null });
    const window = w.journal.window;
    w.journal.window = (sessionId, options) => {
      if (sessionId === SESSION) {
        throw new Error("cannot read");
      }
      return window(sessionId, options);
    };
    const runs = hub(w, null);
    await answered(w, runs);
    runs.accept({ sessionId: "s_two", claudeSessionId: uuid(), text: "say two", uuid: uuid() });
    runs.deliver("s_two");
    await until(() => w.projections.get("s_two")?.status === "ready", "the second session");
    await runs.closeIdle(0);
    expect([status(w), w.projections.get("s_two")?.status, w.machine.alive()]).toEqual([
      "ready",
      "stopped",
      1,
    ]);
  });

  test("answered while the hub was still reading how old it is stays open", async () => {
    const w = world();
    const read = gate();
    const window = w.journal.window;
    const slow = async (sessionId: string, options: { readonly limit: number }) => {
      const found = window(sessionId, options);
      await read.open;
      return found;
    };
    Object.assign(w.journal, { window: slow });
    const runs = hub(w, null);
    await answered(w, runs);
    age(w, DAY);
    const closing = runs.closeIdle(DAY);
    await answered(w, runs, "say meanwhile");
    read.pass();
    await closing;
    expect([status(w), w.machine.stops(), w.machine.alive()]).toEqual(["ready", 0, 1]);
  });

  test("takes back what Claude asked in its last moment, because nobody can answer it any more", async () => {
    const w = world();
    const runs = hub(w, null);
    await answered(w, runs);
    await Bun.sleep(60);
    const place = w.projections.get(SESSION)?.lastActivityAt;
    const slow = gate();
    w.machine.beforeStop = async () => {
      runOf(w).emit({
        type: "control_request",
        request_id: "late",
        request: { subtype: "can_use_tool", tool_name: "Bash", input: { command: "ls" }, tool_use_id: "t" },
      });
      await until(() => w.projections.get(SESSION)?.pending.length === 1, "the late question");
      slow.pass();
    };
    await runs.closeIdle(0);
    await slow.open;
    expect([status(w), w.projections.get(SESSION)?.pending]).toEqual(["stopped", []]);
    expect(w.projections.get(SESSION)?.lastActivityAt).toBe(place);
  });

  test("a new option during the close is kept for the next Claude instead of failing", async () => {
    const w = world();
    const runs = hub(w, null);
    await answered(w, runs);
    const slow = gate();
    w.machine.slowStops.push(slow.open);
    const closing = runs.closeIdle(0);
    await until(() => w.machine.stops() === 1, "the close");
    await runs.configure(SESSION, { effort: "high" });
    slow.pass();
    await closing;
    expect([status(w), w.projections.get(SESSION)?.effort]).toEqual(["stopped", "high"]);
  });

  test("a new option during a close the machine refuses reaches the Claude that goes on", async () => {
    const w = world();
    const runs = hub(w, null);
    await answered(w, runs);
    const tried = gate();
    const chosen = gate();
    w.machine.beforeStop = async () => {
      tried.pass();
      await chosen.open;
      throw new RunError("failed", "machine unreachable");
    };
    const closing = runs.closeIdle(0);
    await tried.open;
    await runs.configure(SESSION, { effort: "high", permissionMode: "plan" });
    chosen.pass();
    await closing;
    await until(() => status(w) === "ready", "the link");
    await until(() => runOf(w).inputs.some((line) => line.includes('"effortLevel":"high"')), "the option");
    expect(runOf(w).inputs.some((line) => line.includes('"mode":"plan"'))).toBe(true);
    expect([starts(w), w.machine.alive()]).toEqual([1, 1]);
  });

  test("Stop and removal during the close end it without a second Claude or a second end", async () => {
    for (const how of ["stop", "retire", "forget"] as const) {
      const w = world();
      const runs = hub(w, null);
      await answered(w, runs);
      const slow = gate();
      w.machine.slowStops.push(slow.open);
      const closing = runs.closeIdle(0);
      await until(() => w.machine.stops() === 1, "the close");
      const other =
        how === "stop"
          ? runs.stop(SESSION, "stopped")
          : how === "retire"
            ? runs.retire(SESSION, 1000)
            : runs.forget(SESSION);
      await Bun.sleep(20);
      slow.pass();
      await Promise.all([closing, other]);
      expect([how, w.machine.alive(), openRuns(w), runs.isLive(SESSION)]).toEqual([how, 0, 0, false]);
      expect(notices(w, "run_ended").length).toBe(how === "stop" ? 1 : 0);
    }
  });

  test("a close the machine refuses leaves Claude usable, and the next look tries again", async () => {
    const w = world();
    const runs = hub(w, null);
    await answered(w, runs);
    w.machine.unreachable = true;
    await runs.closeIdle(0);
    w.machine.unreachable = false;
    expect([w.machine.alive(), idleRuns(w)]).toEqual([1, []]);
    await until(() => status(w) === "ready", "the link");
    await answered(w, runs, "say next");
    expect([starts(w), w.machine.texts()]).toEqual([1, ["say zero", "say next"]]);
    await runs.closeIdle(0);
    expect([w.machine.alive(), status(w)]).toEqual([0, "stopped"]);
  });
});

describe("an account that is removed", () => {
  const LENT: RunCredentials = { accountId: "acc_lent", tokenFile: "~/slots/acc_lent" };

  const withAccount = async (text: string): Promise<{ w: World; runs: Runs }> => {
    const w = world();
    w.machine.secrets = () => "token";
    const runs = hub(w, null, () => LENT);
    say(runs, text);
    await until(() => w.machine.texts().length === 1, "the message");
    return { w, runs };
  };

  test("leaves a quiet Claude at once, without a word in the chat, also while a limit is waited for", async () => {
    const { w, runs } = await withAccount("say zero");
    await until(() => answers(w) === 1 && status(w) === "ready", "the answer");
    runs.setIdleGuard(() => true);
    expect([
      await runs.leaveAccount("acc_other"),
      await runs.leaveAccount("acc_lent", new Set(["g_2"])),
    ]).toEqual([0, 0]);
    expect(w.machine.alive()).toBe(1);
    expect(await runs.leaveAccount("acc_lent", new Set([GRANT]))).toBe(0);
    expect([w.machine.alive(), status(w), runs.isLive(SESSION)]).toEqual([0, "stopped", false]);
    expect(
      events(w)
        .filter((row) => row.subtype === "run_ended")
        .map((row) => row.visible),
    ).toEqual([false]);
  });

  test("ends without a word in the chat too when the answer of the machine is lost", async () => {
    const { w, runs } = await withAccount("say zero");
    await until(() => answers(w) === 1 && status(w) === "ready", "the answer");
    w.machine.loseStopAnswer = true;
    expect(await runs.leaveAccount("acc_lent")).toBe(1);
    expect(status(w)).toBe("offline");
    await until(() => status(w) === "stopped", "the new link");
    expect(events(w).filter((row) => row.kind === "notice" && row.visible)).toEqual([]);
    expect(notices(w, "run_ended")).toEqual([{ exitCode: 143, reason: "account_removed" }]);
  });

  for (const how of ["an idle close", "a removed account"] as const) {
    test(`${how} that failed is no reason for what ends that Claude later`, async () => {
      const { w, runs } = await withAccount("say zero");
      await until(() => answers(w) === 1 && status(w) === "ready", "the answer");
      w.machine.unreachable = true;
      await (how === "an idle close" ? runs.closeIdle(0) : runs.leaveAccount("acc_lent"));
      w.machine.unreachable = false;
      await until(() => status(w) === "ready", "the new link");
      say(runs, "slow 60000");
      await until(() => status(w) === "busy" && w.projections.activityOf(SESSION).turn, "a running turn");
      const [runId = ""] = [...w.machine.runs.keys()].filter((id) => id.startsWith("r_"));
      await w.machine.stop(runId, "idle");
      await until(() => status(w) === "stopped", "the end");
      expect(notices(w, "work_cut").map((notice) => notice.detail)).toEqual([
        { problem: "hub_was_away", params: { machine: "?" } },
      ]);
      expect(notices(w, "run_ended")).toEqual([{ exitCode: 143, reason: "idle" }]);
    });
  }

  test("stays with a Claude that works, and says how many there are", async () => {
    const { w, runs } = await withAccount("slow 400");
    await until(() => status(w) === "busy", "a running turn");
    expect([await runs.leaveAccount("acc_lent"), w.machine.alive(), w.machine.stops()]).toEqual([1, 1, 0]);
  });
});

describe("a token in what Claude prints", () => {
  const TOKEN = `sk-ant-oat01-${"Ab3_-".repeat(19)}`;

  test("is not stored, while everything around it is", async () => {
    const w = world();
    const runs = hub(w, null);
    say(runs, `say it is ${TOKEN}, keep it`);
    await until(() => answers(w) === 1, "the answer");
    const printed = events(w).filter((row) => row.kind === "assistant" || row.kind === "result");
    expect(printed.length).toBeGreaterThan(1);
    expect(printed.some((row) => row.payload.includes("it is sk-ant-***, keep it"))).toBe(true);
    expect(printed.filter((row) => row.payload.includes(TOKEN))).toEqual([]);
  });

  test("is not in what the hub says about it: not in a refused sign-in, not in a failed start", async () => {
    const refused = world();
    refused.machine.refusalFor = () => `Failed to authenticate with ${TOKEN} · Please run /login`;
    say(hub(refused, null), "say zero");
    await until(() => notices(refused, "sign_in_needed").length === 1, "the refused sign-in");

    const dead = world();
    const start = dead.machine.start.bind(dead.machine);
    dead.machine.start = async (spec) => {
      const answer = await start(spec);
      const run = dead.machine.runs.get(spec.runId);
      if (run !== undefined) {
        run.out = Buffer.alloc(0);
        run.exitCode = 1;
      }
      return answer;
    };
    const attach = dead.machine.attach.bind(dead.machine);
    dead.machine.attach = async (runId, offsets, onLines) => {
      const text = `bad token ${TOKEN}`;
      onLines([{ stream: "err", from: 0, to: text.length + 1, text, complete: true }]);
      return attach(runId, offsets, onLines);
    };
    say(hub(dead, null), "say zero");
    await until(() => notices(dead, "delivery_failed").length === 1, "the failed start");

    for (const w of [refused, dead]) {
      const told = events(w).map((row) => row.payload);
      expect(told.some((payload) => payload.includes("sk-ant-***"))).toBe(true);
      expect(told.filter((payload) => payload.includes(TOKEN))).toEqual([]);
    }
    expect(JSON.stringify(dead.projections.get(SESSION)?.problem)).toContain("bad token sk-ant-***");
  });

  test("is not in the name of a background task, neither while it runs nor afterwards", async () => {
    const w = world();
    const runs = hub(w, null);
    say(runs, "say zero");
    await until(() => answers(w) === 1 && status(w) === "ready", "the answer");
    const run = [...w.machine.runs].find(([id]) => id.startsWith("r_"))?.[1];
    const system = (subtype: string, data: object) =>
      run?.emit({ type: "system", subtype, ...data, uuid: uuid(), session_id: "x" });
    const task = {
      task_id: "b1",
      run_id: "br1",
      task_type: "local_bash",
      description: `CLAUDE_CODE_OAUTH_TOKEN=${TOKEN} npm test`,
    };
    const stored = (): string =>
      w.db.query<{ activity: string }, []>("SELECT activity FROM session_state").get()?.activity ?? "";
    system("task_started", { ...task, is_backgrounded: true, start_time: Date.now() });
    system("background_tasks_changed", { tasks: [task] });
    await until(() => status(w) === "background", "the task");
    const shown = JSON.stringify(w.projections.get(SESSION)?.tasks);
    expect(shown).toContain("CLAUDE_CODE_OAUTH_TOKEN=sk-ant-*** npm test");
    expect([shown, stored()].filter((text) => text.includes(TOKEN))).toEqual([]);
    system("task_notification", { task_id: "b1", run_id: "br1", status: "completed", summary: "done" });
    await until(() => w.projections.get(SESSION)?.tasks.length === 0, "the end of the task");
    await runs.stop(SESSION, "stopped");
    expect(stored()).toContain("sk-ant-***");
    expect(stored()).not.toContain(TOKEN);
  });

  test("stays in a command Claude asks about, which goes back to Claude as it was", async () => {
    const w = world();
    const runs = hub(w, null);
    say(runs, `tool login ${TOKEN}`);
    await until(() => status(w) === "waiting_answer", "the question");
    const requestId = w.projections.get(SESSION)?.pending[0]?.requestId ?? "";
    expect(runs.requestInput(SESSION, requestId)).toMatchObject({ command: `login ${TOKEN}` });
  });

  test("is taken out with the refresh token beside it, and told apart from code that only names it", () => {
    const refresh = TOKEN.replace("oat", "ort");
    expect(withoutTokens(JSON.stringify({ accessToken: TOKEN, refreshToken: refresh }))).toBe(
      '{"accessToken":"sk-ant-***","refreshToken":"sk-ant-***"}',
    );
    const code = "const TOKEN = /^sk-ant-oat[0-9][0-9]-/; // sk-ant-oat01-example";
    expect([withoutTokens(code), withoutTokens(`a ${TOKEN}\n${TOKEN} b`)]).toEqual([
      code,
      "a sk-ant-***\nsk-ant-*** b",
    ]);
  });
});

describe("a Claude closed on the machine while no hub was there", () => {
  const closedAway = (w: World): void => {
    const run = [...w.machine.runs].findLast(([id]) => id.startsWith("r_"))?.[1];
    if (run !== undefined) {
      run.exitCode = 143;
      run.reason = "idle";
    }
  };

  test("starts again at once for a message that waited, and gives it to Claude once", async () => {
    const w = world();
    const runs = hub(w, null);
    say(runs, "say zero");
    await until(() => answers(w) === 1 && status(w) === "ready", "the answer");
    runs.setRetryDelays([60_000]);
    w.machine.away = true;
    w.machine.loseLinks();
    await until(() => status(w) === "offline", "a lost link");
    say(runs, "say late");
    await until(() => notices(w, "delivery_retry").length === 1, "the retry");
    closedAway(w);
    w.machine.away = false;
    await until(() => answers(w) === 2 && status(w) === "ready", "the answer of the next Claude");
    expect([w.machine.texts(), starts(w), outbox(w)]).toEqual([["say zero", "say late"], 2, 0]);
  });

  for (const [what, text, there] of [
    ["was working", "slow 60000", (w: World) => status(w) === "busy"],
    ["waited for an answer", "ask", (w: World) => status(w) === "waiting_answer"],
    [
      "had a loop",
      "loop check",
      (w: World) => status(w) === "ready" && w.projections.get(SESSION)?.looping === true,
    ],
    ["was quiet", "say zero", (w: World) => status(w) === "ready" && answers(w) === 1],
  ] as const) {
    test(`tells the truth about one that ${what}`, async () => {
      const w = world();
      const first = hub(w, null);
      say(first, text);
      await until(() => there(w), what);
      await first.closeAll();
      closedAway(w);
      const next = hub(w, null);
      await next.reattachAll();
      await until(() => status(w) === "stopped", "the end");
      const told = events(w).filter(
        (row) => row.visible && (row.subtype === "work_cut" || row.subtype === "run_ended"),
      );
      expect(told.map((row) => row.subtype)).toEqual([what === "was quiet" ? "run_ended" : "work_cut"]);
      expect(notices(w, "run_ended")).toEqual([{ exitCode: 143, reason: "idle" }]);
      expect(notices(w, "work_cut").map((notice) => notice.detail)).toEqual(
        what === "was quiet" ? [] : [{ problem: "hub_was_away", params: { machine: "?" } }],
      );
      expect(w.projections.get(SESSION)?.looping).toBe(false);
    });
  }

  for (const [what, text, there] of [
    ["was working", "slow 60000", (w: World) => status(w) === "busy"],
    ["waited for an answer", "ask", (w: World) => status(w) === "waiting_answer"],
    [
      "had a loop",
      "loop check",
      (w: World) => status(w) === "ready" && w.projections.get(SESSION)?.looping === true,
    ],
  ] as const) {
    test(`tells the truth about one that ${what}, also when a waiting message starts the next one first`, async () => {
      const w = world();
      const first = hub(w, null);
      say(first, text);
      await until(() => there(w), what);
      first.setRetryDelays([60_000]);
      w.machine.away = true;
      w.machine.loseLinks();
      await until(() => status(w) === "offline", "a lost link");
      const before = answers(w);
      say(first, "say late");
      await until(() => notices(w, "delivery_retry").length === 1, "the retry");
      await first.closeAll();
      closedAway(w);
      w.machine.away = false;
      w.machine.inspectDelayMs = 60;
      const next = hub(w, null);
      await next.reattachAll();
      await until(() => answers(w) > before && status(w) === "ready", "the answer of the next Claude");
      expect(notices(w, "work_cut").map((notice) => notice.detail)).toEqual([
        { problem: "hub_was_away", params: { machine: "?" } },
      ]);
      expect(events(w).filter((row) => row.subtype === "run_ended" && row.visible)).toEqual([]);
      expect(starts(w)).toBe(2);
    });
  }

  test("a background task that ended without another turn is no work that was cut", async () => {
    const w = world();
    const first = hub(w, null);
    say(first, "say zero");
    await until(() => answers(w) === 1 && status(w) === "ready", "the answer");
    const run = [...w.machine.runs].find(([id]) => id.startsWith("r_"))?.[1];
    const tasks = (list: object[]) =>
      run?.emit({
        type: "system",
        subtype: "background_tasks_changed",
        tasks: list,
        uuid: uuid(),
        session_id: "x",
      });
    tasks([{ task_id: "b1", run_id: "br1", task_type: "local_bash", description: "npm run dev" }]);
    await until(() => status(w) === "background", "the task");
    await first.closeAll();
    tasks([]);
    closedAway(w);
    const next = hub(w, null);
    await next.reattachAll();
    await until(() => status(w) === "stopped", "the end");
    expect(notices(w, "work_cut")).toEqual([]);
    expect(
      events(w)
        .filter((row) => row.subtype === "run_ended")
        .map((row) => row.visible),
    ).toEqual([true]);
  });

  test("a Stop in the moment the machine closes it holds: the unread message starts no new Claude", async () => {
    const w = world();
    const runs = hub(w, null);
    say(runs, "say zero");
    await until(() => answers(w) === 1 && status(w) === "ready", "the answer");
    w.machine.swallow = 1;
    say(runs, "slow 60000");
    await until(() => w.machine.swallowed.length === 1 && status(w) === "busy", "the unread message");
    const stop = w.machine.stop.bind(w.machine);
    w.machine.stop = (runId) => stop(runId, "idle");
    await runs.stop(SESSION, "stopped");
    await Bun.sleep(100);
    expect([status(w), starts(w), w.machine.alive()]).toEqual(["stopped", 1, 0]);
  });

  test("a message written to it in its last moment goes to the next Claude", async () => {
    const w = world();
    const runs = hub(w, null);
    say(runs, "say zero");
    await until(() => answers(w) === 1 && status(w) === "ready", "the answer");
    w.machine.swallow = 1;
    say(runs, "say late");
    await until(() => w.machine.swallowed.length === 1 && outbox(w) === 1, "the unread message");
    const [runId = ""] = [...w.machine.runs.keys()].filter((id) => id.startsWith("r_"));
    await w.machine.stop(runId, "idle");
    await until(() => answers(w) === 2 && status(w) === "ready", "the answer of the next Claude");
    expect([w.machine.texts(), starts(w), outbox(w)]).toEqual([["say zero", "say late"], 2, 0]);
  });
});

describe("a loop", () => {
  test("comes back when a stopped session is resumed", async () => {
    const w = world();
    const runs = hub(w, null);
    say(runs, "loop check");
    await until(() => status(w) === "ready" && w.projections.get(SESSION)?.looping === true, "the loop");
    await runs.stop(SESSION, "stopped");
    expect([status(w), w.projections.get(SESSION)?.looping]).toEqual(["stopped", false]);
    say(runs, "say hello");
    await until(() => answers(w) === 2 && status(w) === "ready", "the next Claude");
    expect([starts(w), w.projections.get(SESSION)?.looping]).toEqual([2, true]);
    expect(w.machine.guards).toEqual([undefined, LOOP_GUARD]);
  });

  for (const lost of [false, true]) {
    test(`goes on with the next account at a limit, and is still known as a loop${
      lost ? ", also when the answer of the start is lost" : ""
    }`, async () => {
      const w = world();
      w.machine.secrets = () => "token";
      let account = "acc_one";
      const runs = hub(w, null, () => ({ accountId: account, tokenFile: `~/slots/${account}` }));
      say(runs, "loop check");
      await until(() => answers(w) === 1 && w.projections.get(SESSION)?.looping === true, "the loop");
      await until(() => status(w) === "ready", "a quiet loop");
      account = "acc_two";
      w.machine.loseStartAnswer = lost;
      const next = runs.ensure(
        {
          sessionId: SESSION,
          grantId: GRANT,
          cwd: CWD,
          claudeSessionId: CLAUDE,
          resume: true,
          permissionMode: "default",
          model: null,
          effort: null,
          ultracode: false,
        },
        { force: true },
      );
      expect(
        await next.then(
          () => "started",
          () => "lost",
        ),
      ).toBe(lost ? "lost" : "started");
      await until(() => status(w) === "ready", "the next Claude");
      expect([starts(w), runs.accountOf(SESSION), w.projections.get(SESSION)?.looping]).toEqual([
        2,
        "acc_two",
        true,
      ]);
      expect(w.machine.guards).toEqual([undefined, LOOP_GUARD]);
      await runs.closeIdle(0);
      expect(w.machine.alive()).toBe(1);
    });
  }

  test("is over when the next Claude cannot start", async () => {
    const w = world();
    w.machine.secrets = () => "token";
    let account = "acc_one";
    const runs = hub(w, null, () => ({ accountId: account, tokenFile: `~/slots/${account}` }));
    say(runs, "loop check");
    await until(() => status(w) === "ready" && w.projections.get(SESSION)?.looping === true, "the loop");
    account = "acc_two";
    w.machine.failStarts = 1;
    const input = {
      sessionId: SESSION,
      grantId: GRANT,
      cwd: CWD,
      claudeSessionId: CLAUDE,
      resume: true,
      permissionMode: "default",
      model: null,
      effort: null,
      ultracode: false,
    } as const;
    await expect(runs.ensure(input, { force: true })).rejects.toThrow();
    expect([status(w), w.projections.get(SESSION)?.looping, w.machine.alive()]).toEqual(["failed", false, 0]);
  });
});

describe("the folders of old runs", () => {
  const working = async (): Promise<{ w: World; runs: Runs }> => {
    const w = world();
    w.access = "open";
    const runs = hub(w, null);
    say(runs, "say hello");
    await until(() => answers(w) === 1 && status(w) === "ready", "the first answer");
    return { w, runs };
  };

  test("go when their run ends, while the folder of a running Claude stays", async () => {
    const { w, runs } = await working();
    await w.machine.start({ runId: "r_forgotten", argv: ["claude"], cwd: CWD });
    await w.machine.start({ runId: "p_forgotten", argv: ["claude"], cwd: CWD });
    const [current] = [...w.machine.folders];
    w.db.run("INSERT INTO run_leftovers (grant_id, wanted_at) VALUES (?, ?)", [GRANT, systemClock.now()]);
    await runs.clearLeftovers();
    expect([...w.machine.folders]).toEqual([current ?? ""]);
    expect([w.machine.alive(), wanted(w)]).toEqual([1, 0]);
    await runs.stop(SESSION, "stopped");
    await until(() => w.machine.folders.size === 0 && wanted(w) === 0, "the last folder");
  });

  test("go with a deleted session, and its Claude ends first", async () => {
    const { w, runs } = await working();
    await deleteSession(w, runs);
    await until(() => w.machine.folders.size === 0 && wanted(w) === 0, "the folder");
    expect(w.machine.alive()).toBe(0);
  });

  test("a session deleted while its machine is away: its Claude ends as soon as the machine is back", async () => {
    const { w, runs } = await working();
    w.machine.away = true;
    w.machine.unreachable = true;
    await deleteSession(w, runs);
    await runs.clearLeftovers();
    expect([w.machine.alive(), wanted(w)]).toEqual([1, 1]);
    w.machine.away = false;
    w.machine.unreachable = false;
    await runs.closeAll();
    const next = hub(w, null);
    await next.reattachAll();
    await next.clearLeftovers();
    expect([w.machine.alive(), w.machine.folders.size, wanted(w)]).toEqual([0, 0, 0]);
  });

  test("a Claude that only read the model list leaves nothing, also when the hub closed in between", async () => {
    const { w, runs } = await working();
    await runs.stop(SESSION, "stopped");
    await until(() => w.machine.folders.size === 0, "the folder");
    await runs.probe(SESSION);
    await until(() => w.machine.folders.size === 0 && wanted(w) === 0, "the folder of the short run");
    const hold = gate();
    w.machine.writerGate = hold.open;
    const probing = runs.probe(SESSION);
    await until(() => w.machine.atGate === 1, "the short run");
    await runs.clearLeftovers();
    expect([w.machine.folders.size, wanted(w)]).toEqual([1, 1]);
    await runs.closeAll();
    const next = hub(w, null);
    await next.clearLeftovers();
    expect([w.machine.folders.size, wanted(w)]).toEqual([0, 0]);
    hold.pass();
    await probing;
  });

  test("on removed access are tried for a day, and the hub leaves the machine again", async () => {
    const { w, runs } = await working();
    await runs.closeAll();
    w.access = "removed";
    w.machine.unreachable = true;
    w.db.run("UPDATE runs SET state = 'exited', ended_at = 1");
    const mark = (at: number): void => {
      w.db.run("INSERT OR REPLACE INTO run_leftovers (grant_id, wanted_at) VALUES (?, ?)", [GRANT, at]);
    };
    const next = hub(w, null);
    mark(systemClock.now());
    await next.clearLeftovers();
    expect([w.closed, wanted(w)]).toEqual([[GRANT], 1]);
    mark(systemClock.now() - 25 * 60 * 60 * 1000);
    await next.clearLeftovers();
    expect([wanted(w), w.machine.folders.size]).toEqual([0, 1]);
  });

  test("are forgotten with a machine that is no longer in the hub, and otherwise after 30 days", async () => {
    const { w, runs } = await working();
    await runs.stop(SESSION, "stopped");
    await until(() => wanted(w) === 0, "the first folder");
    w.machine.unreachable = true;
    const day = 24 * 60 * 60 * 1000;
    for (const [days, left] of [
      [29, 1],
      [31, 0],
    ] as const) {
      w.db.run("INSERT OR REPLACE INTO run_leftovers (grant_id, wanted_at) VALUES (?, ?)", [
        GRANT,
        systemClock.now() - days * day,
      ]);
      await runs.clearLeftovers();
      expect(wanted(w)).toBe(left);
    }
    w.db.run("INSERT INTO run_leftovers (grant_id, wanted_at) VALUES (?, ?)", [GRANT, systemClock.now()]);
    w.access = "unknown";
    await runs.clearLeftovers();
    expect(wanted(w)).toBe(0);
  });
});

describe("a Claude that cannot start", () => {
  const dies = (w: World, exitCode: number, reason: string | null): { off(): void } => {
    const start = w.machine.start.bind(w.machine);
    w.machine.start = async (spec) => {
      const started = await start(spec);
      const run = w.machine.runs.get(spec.runId);
      if (run !== undefined) {
        run.exitCode = exitCode;
        run.reason = reason;
      }
      return started;
    };
    return {
      off: () => {
        w.machine.start = start;
      },
    };
  };
  const missing: ErrorDetail = { problem: "claude_missing", params: { machine: "shop", user: "ayse" } };
  const detailOf = (notice: Record<string, unknown> | undefined): unknown => notice?.detail;

  test("a missing Claude is told once, the message waits and goes out by itself", async () => {
    const w = world();
    w.access = "open";
    const claude = { installed: false, checked: 0 };
    const runs = hub(w, null, undefined, null, {
      checkClaude: async () => {
        claude.checked += 1;
        return claude.installed ? "2.1.346" : null;
      },
      problemOf: () => (claude.installed ? null : missing),
    });
    say(runs, "say hello");
    await until(() => claude.checked > 5, "some checks");
    expect(notices(w, "delivery_retry")).toEqual([
      { code: "conflict", message: "Claude is not installed on shop for ayse", detail: missing },
    ]);
    expect([starts(w), outbox(w), status(w)]).toEqual([0, 1, "message_waiting"]);
    expect(w.projections.get(SESSION)?.problem).toEqual(missing);
    claude.installed = true;
    await until(() => answers(w) === 1 && status(w) === "ready", "the answer");
    expect([w.machine.texts(), notices(w, "delivery_failed")]).toEqual([["say hello"], []]);
    expect(w.projections.get(SESSION)?.problem).toBeUndefined();
  });

  test("a waiting message can be taken back without a machine, and is not sent later", async () => {
    const w = world();
    w.access = "open";
    let installed = false;
    const runs = hub(w, null, undefined, null, {
      checkClaude: async () => null,
      problemOf: () => (installed ? null : missing),
    });
    const id = say(runs, "say hello");
    await until(() => status(w) === "message_waiting", "a waiting message");
    expect(runs.takeBack(SESSION)).toEqual({ opIds: [id] });
    expect(notices(w, "delivery_dropped")).toEqual([{ count: 1, opIds: [id], because: "taken_back" }]);
    expect([status(w), outbox(w)]).toEqual(["stopped", 0]);
    expect(runs.takeBack(SESSION)).toEqual({ opIds: [] });
    installed = true;
    runs.wake(GRANT);
    await Bun.sleep(60);
    expect([w.machine.texts(), notices(w, "delivery_dropped").length]).toEqual([[], 1]);
    say(runs, "say next");
    await until(() => answers(w) === 1 && status(w) === "ready", "the next answer");
    expect(w.machine.texts()).toEqual(["say next"]);
  });

  test("a message that is on its way to Claude is not taken back, one on a lost link is, with a warning", async () => {
    const w = world();
    const runs = hub(w, null);
    say(runs, "say zero");
    await until(() => answers(w) === 1 && status(w) === "ready", "the first answer");
    const line = gate();
    let writing = false;
    w.machine.beforeWrite = async () => {
      writing = true;
      await line.open;
    };
    say(runs, "say first");
    await until(() => writing, "the first message");
    expect(runs.takeBack(SESSION)).toEqual({ opIds: [] });
    line.pass();
    await until(() => answers(w) === 2 && status(w) === "ready", "its answer");
    runs.setRetryDelays([60_000]);
    w.machine.away = true;
    w.machine.failNextSend = true;
    const id = say(runs, "say lost");
    await Bun.sleep(5);
    w.machine.loseLinks();
    await until(() => status(w) === "message_waiting", "a waiting message");
    expect(runs.takeBack(SESSION)).toEqual({ opIds: [id], unreached: LOST });
    expect([status(w), outbox(w)]).toEqual(["offline", 0]);
    w.machine.away = false;
    runs.wake(GRANT);
    await until(() => status(w) === "ready", "the link");
    expect(w.machine.texts()).toEqual(["say zero", "say first"]);
  });

  test("a Claude that turns out to be missing gives the message back to the queue", async () => {
    const w = world();
    w.access = "open";
    const broken = dies(w, 127, null);
    const known: { problem: ErrorDetail | null } = { problem: null };
    const runs = hub(w, null, undefined, null, {
      checkClaude: async () => {
        known.problem = missing;
        return null;
      },
      problemOf: () => known.problem,
    });
    runs.setRetryDelays([60_000]);
    say(runs, "say hello");
    await until(() => notices(w, "delivery_retry").length === 1, "the notice");
    expect(detailOf(notices(w, "delivery_retry")[0])).toEqual(missing);
    expect([starts(w), outbox(w)]).toEqual([1, 1]);
    broken.off();
    known.problem = null;
    runs.wake(GRANT);
    await until(() => answers(w) === 1, "the answer after the wake");
    expect(w.machine.texts().at(-1)).toBe("say hello");
  });

  test("a folder that is gone, an old Claude and an unknown error end the message once", async () => {
    const old: ErrorDetail = {
      problem: "claude_too_old",
      params: { machine: "shop", user: "ayse", version: "1.0.30", least: "2.1.150" },
    };
    for (const [exitCode, reason, problem, wanted] of [
      [91, "cwd", null, { problem: "folder_gone", params: { folder: CWD, machine: "shop", user: "ayse" } }],
      [1, null, old, old],
      [1, null, null, { problem: "claude_start_failed", params: { machine: "shop", detail: "" } }],
    ] as const) {
      const w = world();
      w.access = "open";
      dies(w, exitCode, reason);
      const runs = hub(w, null, undefined, null, {
        checkClaude: async () => null,
        problemOf: () => (starts(w) === 0 ? null : problem),
      });
      say(runs, "say hello");
      await until(() => notices(w, "delivery_failed").length === 1, "the notice");
      expect(detailOf(notices(w, "delivery_failed")[0])).toEqual(wanted);
      await Bun.sleep(60);
      expect([starts(w), outbox(w), status(w)]).toEqual([1, 0, "failed"]);
      expect([notices(w, "delivery_retry"), notices(w, "delivery_failed").length]).toEqual([[], 1]);
    }
  });

  test("a Claude that dies again and again is started with the pauses of the retries, not in a loop", async () => {
    const w = world();
    w.access = "open";
    const start = w.machine.start.bind(w.machine);
    w.machine.start = async (spec) => {
      const started = await start(spec);
      const run = w.machine.runs.get(spec.runId);
      if (run !== undefined) {
        run.emit({ type: "system", subtype: "status" });
        run.exitCode = 1;
      }
      return started;
    };
    const runs = hub(w, null);
    runs.setRetryDelays([60_000]);
    say(runs, "say hello");
    await until(() => notices(w, "delivery_retry").length === 1, "the retry");
    await Bun.sleep(150);
    expect([starts(w), outbox(w)]).toEqual([1, 1]);
  });

  test("an account that Claude refuses is named, once for each message", async () => {
    const w = world();
    w.access = "open";
    w.machine.refusalFor = () => "OAuth token has been revoked · Please run /login";
    const runs = hub(w, null, () => ({ accountId: "acc_1", tokenFile: "/token" }));
    w.machine.secrets = () => "sk-ant-oat01-x";
    runs.setAccountName(() => "Work");
    const marked: string[] = [];
    runs.setWatcher({
      limited: () => undefined,
      rateInfo: () => undefined,
      turnEnded: () => undefined,
      signedOut: (context) => {
        marked.push(context.accountId ?? "");
        return false;
      },
    });
    say(runs, "say hello");
    await until(() => notices(w, "sign_in_needed").length === 1, "the notice");
    expect(notices(w, "sign_in_needed")[0]).toEqual({
      code: "conflict",
      message: "OAuth token has been revoked · Please run /login",
      detail: { problem: "account_refused", params: { account: "Work", machine: "shop" } },
    });
    expect(marked).toEqual(["acc_1"]);
  });

  test("a lost machine is a reason in the state for as long as it lasts", async () => {
    const w = world();
    w.access = "open";
    const runs = hub(w, null);
    say(runs, "say zero");
    await until(() => answers(w) === 1 && status(w) === "ready", "the first answer");
    w.machine.away = true;
    w.machine.loseLinks();
    await until(() => status(w) === "offline", "an offline session");
    expect(w.projections.get(SESSION)?.problem).toEqual({
      problem: "machine_lost",
      params: { machine: "shop" },
    });
    say(runs, "say late");
    await until(() => notices(w, "delivery_retry").length === 1, "the retry");
    expect(detailOf(notices(w, "delivery_retry")[0])).toEqual({
      problem: "machine_lost",
      params: { machine: "shop" },
    });
    w.machine.away = false;
    runs.wake(GRANT);
    await until(() => answers(w) === 2 && status(w) === "ready", "the link", 1000);
    expect(w.projections.get(SESSION)?.problem).toBeUndefined();
  });

  test("a machine that comes back without the run is no longer lost", async () => {
    const w = world();
    w.access = "open";
    const runs = hub(w, null);
    say(runs, "say zero");
    await until(() => answers(w) === 1 && status(w) === "ready", "the first answer");
    w.machine.away = true;
    w.machine.loseLinks();
    await until(() => status(w) === "offline", "an offline session");
    w.machine.runs.clear();
    w.machine.away = false;
    runs.wake(GRANT);
    await until(() => status(w) === "stopped", "the end of the run", 1000);
    expect(w.projections.get(SESSION)?.problem).toBeUndefined();
    expect(runs.isLive(SESSION)).toBe(false);
  });
});
