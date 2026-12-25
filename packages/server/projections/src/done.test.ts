import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { activityDeadline, classifyLine, expireActivity } from "@apex-hub/core-transcript";
import { applyMigrations, openDatabase, tablesOf } from "@apex-hub/server-store";
import { createProjections, projectionsModule, type SessionState } from "./index";

const START = 1_796_650_000_000;
const QUEUED = "message-1";
const EXPIRY_LAG_MS = 25;

interface Timed {
  readonly at: number;
  readonly line: object;
}
interface Seen {
  readonly at: number;
  readonly kind: string;
  readonly status: string;
}

const recorded = (name: string): Timed[] =>
  readFileSync(join(import.meta.dir, "..", "fixtures", `${name}.jsonl`), "utf8")
    .split("\n")
    .filter(Boolean)
    .map((text) => JSON.parse(text));

function openStore() {
  const db = openDatabase(":memory:");
  for (const { sql } of projectionsModule.migrations ?? []) {
    db.run(sql);
  }
  return db;
}

class Session {
  readonly seen: Seen[] = [];
  readonly db = openStore();
  private id = "s1";
  private seq = 0;
  private at = 0;
  private readonly projections = createProjections(this.db, () => START + this.at);

  constructor(private readonly restarting = false) {
    this.projections.create(this.id, { permissionMode: "auto", model: null, effort: null });
  }

  get state(): SessionState {
    const state = this.projections.get(this.id);
    if (state === null) {
      throw new Error("no state");
    }
    return state;
  }

  send(text: string): this {
    this.seq += 1;
    this.projections.patch(this.id, { status: "busy", headSeq: this.seq, asked: text });
    return this;
  }

  read(): boolean {
    return this.projections.read(this.id);
  }

  private restart(): void {
    const next = `${this.id}x`;
    this.db.run("UPDATE session_state SET session_id = ? WHERE session_id = ?", [next, this.id]);
    this.id = next;
  }

  until(at: number): this {
    const deadline = activityDeadline(this.projections.activityOf(this.id));
    if (deadline !== null && deadline + EXPIRY_LAG_MS <= START + at) {
      this.at = deadline + EXPIRY_LAG_MS - START;
      const activity = expireActivity(this.projections.activityOf(this.id), START + this.at);
      const { status } = this.projections.refresh(this.id, false, activity);
      this.seen.push({ at: this.at, kind: "expired", status });
    }
    this.at = at;
    return this;
  }

  play(lines: readonly Timed[]): this {
    for (const { at, line } of lines) {
      this.until(at);
      if (this.restarting) {
        this.restart();
      }
      this.seq += 1;
      const classified = classifyLine(JSON.stringify(line));
      const { status } = this.projections.applyLines(this.id, [
        { classified, seq: this.seq, awaiting: false },
      ]);
      this.seen.push({ at, kind: classified.kind, status });
    }
    return this;
  }

  statusesBetween(first: number, last: number): string[] {
    return [...new Set(this.seen.slice(first, last).map(({ status }) => status))].sort();
  }

  results(): number[] {
    return this.seen.flatMap(({ kind }, index) => (kind === "result" ? [index] : []));
  }
}

const unread = ({ marked, contentSeq, readSeq }: SessionState): boolean => marked || contentSeq > readSeq;

const init = { type: "system", subtype: "init" };
const asks = { type: "system", subtype: "status", status: "requesting" };
const ends = { type: "result", subtype: "success", is_error: false };
const endsFor = (id: string) => ({ ...ends, origin: { kind: "task-notification", runId: `run-${id}` } });
const says = (text: string) => ({ type: "assistant", message: { content: [{ type: "text", text }] } });
const listed = (...ids: string[]) => ({
  type: "system",
  subtype: "background_tasks_changed",
  tasks: ids.map((id) => ({
    task_id: id,
    run_id: `run-${id}`,
    task_type: "local_agent",
    description: "work",
  })),
});
const completed = (id: string) => ({
  type: "system",
  subtype: "task_notification",
  task_id: id,
  run_id: `run-${id}`,
  status: "completed",
});
const message = (state: string) => ({ type: "command_lifecycle", command_uuid: QUEUED, state });
const timed = (at: number, ...lines: object[]): Timed[] =>
  lines.map((line, index) => ({ at: at + index, line }));
const launched = (...ids: string[]): Timed[] =>
  timed(
    0,
    message("queued"),
    message("started"),
    init,
    asks,
    listed(...ids),
    says("LAUNCHED"),
    { ...ends, user_message_uuids: [QUEUED] },
    message("completed"),
  );

describe("claude is really done", () => {
  for (const restarting of [false, true]) {
    const when = restarting ? ", also when the hub starts again before every line" : "";

    for (const [name, words] of [
      ["agents", "ALL REPORTED"],
      ["command", "COMMAND OVER"],
      ["nested", "NESTED OVER"],
    ] as const) {
      test(`work in the background (${name}) is not over before its last report${when}`, () => {
        const lines = recorded(name);
        const session = new Session(restarting).send("**Start** the work\nplease").play(lines);
        const [first = -1] = session.results();
        const report = lines.findLastIndex(({ line }) => JSON.stringify(line).includes(words));
        expect(first).toBeGreaterThan(0);
        expect(report).toBeGreaterThan(first);
        expect(session.statusesBetween(0, first)).toEqual(["busy"]);
        expect(session.statusesBetween(first, report + 1)).toEqual(["background", "busy"]);
        session.until(120_000);
        expect(session.state).toMatchObject({
          status: "ready",
          background: false,
          asked: "Start the work",
          said: words,
          contentSeq: report + 2,
          readSeq: 0,
        });
        expect(unread(session.state)).toBe(true);
        expect([session.read(), unread(session.state), session.read()]).toEqual([true, false, false]);
      });
    }

    for (const [name, words] of [
      ["front", "A report of Claude."],
      ["long", "LONG OVER."],
    ] as const) {
      test(`work in the foreground (${name}) is no background work${when}`, () => {
        const session = new Session(restarting).send("go").play(recorded(name));
        const [end = -1] = session.results();
        expect(session.results()).toHaveLength(1);
        expect(session.statusesBetween(0, end)).toEqual(["busy"]);
        expect(session.statusesBetween(end, session.seen.length)).toEqual(["ready"]);
        expect(session.state).toMatchObject({ status: "ready", said: words });
        expect(unread(session.state)).toBe(true);
      });
    }
  }

  test("a report that starts no turn does not keep the session at work for ever", () => {
    const session = new Session().play([...launched("a"), ...timed(5000, completed("a"), listed())]);
    expect(session.state.status).toBe("busy");
    session.until(20_000);
    expect(session.state.status).toBe("busy");
    session.until(60_000);
    expect(session.state).toMatchObject({ status: "ready", said: "LAUNCHED" });
  });

  test("a task that a person stopped ends the work at once", () => {
    const stopped = { ...completed("a"), status: "stopped" };
    const session = new Session().play([...launched("a"), ...timed(5000, stopped, listed())]);
    expect(session.state.status).toBe("background");
    session.until(10_000);
    expect(session.state.status).toBe("ready");
  });

  test("two agents that end in the same moment and are reported in one turn", () => {
    const session = new Session().play([
      ...launched("a", "b"),
      ...timed(5000, completed("a"), completed("b"), listed(), init, asks, says("BOTH"), endsFor("a")),
    ]);
    expect(session.statusesBetween(6, session.seen.length - 1)).toEqual(["background", "busy"]);
    session.until(60_000);
    expect(session.state).toMatchObject({ status: "ready", said: "BOTH" });
  });

  test("the question of an agent stays open when a turn ends, and its answer lets the work go on", () => {
    const question = {
      type: "control_request",
      request_id: "q1",
      request: { subtype: "can_use_tool", tool_name: "Bash", input: {}, agent_id: "a" },
    };
    const session = new Session().play([
      ...launched("a"),
      ...timed(5000, question, init, asks, says("still waiting"), ends),
    ]);
    expect(session.statusesBetween(8, session.seen.length)).toEqual(["waiting_answer"]);
    session.play(timed(9000, { type: "control_cancel_request", request_id: "q1" }));
    expect(session.state.status).toBe("background");
    session.play(timed(9500, completed("a"), listed(), init, asks, says("OVER"), endsFor("a")));
    expect(session.state).toMatchObject({ status: "ready", said: "OVER" });
  });

  test("a turn Claude starts on its own is work, and brings something new to read", () => {
    const session = new Session().play([...timed(0, init, asks, says("first"), ends)]);
    session.read();
    expect([session.state.status, unread(session.state)]).toEqual(["ready", false]);
    session.play(timed(60_000, init, asks));
    expect([session.state.status, unread(session.state)]).toEqual(["busy", false]);
    session.play(timed(61_000, says("second"), ends));
    expect([session.state.status, session.state.said, unread(session.state)]).toEqual([
      "ready",
      "second",
      true,
    ]);
  });

  test("a turn without words brings nothing to read, one that failed does", () => {
    const session = new Session().play(timed(0, init, asks, says("first"), ends));
    session.read();
    session.play(timed(1000, init, asks, ends));
    expect(unread(session.state)).toBe(false);
    session.play(timed(2000, init, asks, { ...ends, is_error: true }));
    expect([session.state.status, session.state.said, unread(session.state)]).toEqual([
      "ready",
      "first",
      true,
    ]);
  });
});

describe("the loop of a stored session", () => {
  const cron = {
    type: "assistant",
    message: {
      content: [{ type: "tool_use", id: "t1", name: "CronCreate", input: { cron: "*/5 * * * *" } }],
    },
  };
  const made = {
    type: "user",
    message: { content: [{ type: "tool_result", tool_use_id: "t1" }] },
    tool_use_result: { id: "job", recurring: true, nextFireAt: START + 300_000 },
  };
  const remove = {
    type: "assistant",
    message: { content: [{ type: "tool_use", id: "t2", name: "CronDelete", input: { id: "job" } }] },
  };
  const removed = { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t2" }] } };

  const stored = () => {
    const db = openStore();
    let at = START;
    const projections = createProjections(db, () => at);
    projections.create("s1", { permissionMode: "auto", model: null, effort: null });
    let seq = 0;
    const loopsAt = (ms: number): boolean | undefined => {
      at = START + ms;
      return projections.get("s1")?.looping;
    };
    const play = (...lines: object[]): boolean => {
      const applied = lines.map((line) => {
        seq += 1;
        return { classified: classifyLine(JSON.stringify(line)), seq, awaiting: false };
      });
      return projections.applyLines("s1", applied).looping;
    };
    const kept = (): string =>
      db.query<{ schedules: string }, []>("SELECT schedules FROM session_state").get()?.schedules ?? "";
    return { db, projections, play, kept, loopsAt };
  };

  test("begins when Claude has it and is over when Claude deletes it", () => {
    const { play, kept } = stored();
    expect(play(cron)).toBe(false);
    expect(play(made)).toBe(true);
    expect(play(ends)).toBe(true);
    expect(play(remove, removed)).toBe(false);
    expect(kept()).toBe("");
  });

  test("is over when its run ends, and comes back with a run that resumes", () => {
    const { projections, play } = stored();
    play(cron, made);
    expect(projections.loopsOnResume("s1")).toBe(true);
    expect(projections.patch("s1", { looping: true }).looping).toBe(true);
    expect(projections.patch("s1", { status: "stopped", looping: false }).looping).toBe(false);
    expect(projections.patch("s1", { status: "stopped", looping: false }).looping).toBe(false);
    expect(play(init)).toBe(false);
    expect(projections.loopsOnResume("s1")).toBe(true);
    expect(projections.patch("s1", { looping: true }).looping).toBe(true);
    play(remove, removed);
    expect(projections.loopsOnResume("s1")).toBe(false);
    expect(projections.patch("s1", { looping: true }).looping).toBe(false);
  });

  test("is over in every session that is stopped, whoever stops it", () => {
    const { projections, play } = stored();
    play(cron, made);
    expect(projections.patch("s1", { status: "offline" }).looping).toBe(true);
    expect(projections.patch("s1", { status: "stopped" }).looping).toBe(false);
    expect(projections.loopsOnResume("s1")).toBe(true);
  });

  test("is over for whoever reads it once its time has passed, though no line came", () => {
    const { projections, play, kept, loopsAt } = stored();
    const due = START + 300_000;
    play(cron, { ...made, tool_use_result: { id: "job", recurring: false, nextFireAt: due } });
    const text = kept();
    expect([loopsAt(900_000), loopsAt(900_001), projections.loopsOnResume("s1")]).toEqual([
      true,
      false,
      false,
    ]);
    expect(kept()).toBe(text);
    expect(projections.patch("s1", { status: "ready" }).looping).toBe(false);
    expect([kept(), projections.get("s1")?.looping]).toEqual(["", false]);
  });

  test("that repeats is over after a week, also when its age was not kept and nothing is written", () => {
    const week = 7 * 24 * 3_600_000;
    for (const text of [null, JSON.stringify({ jobs: [{ id: "job", recurring: true, nextAt: START }] })]) {
      const { db, play, loopsAt } = stored();
      play(cron, made);
      if (text !== null) {
        db.run("UPDATE session_state SET schedules = ?", [text]);
      }
      expect([loopsAt(week - 1), loopsAt(week)]).toEqual([true, false]);
    }
  });

  test("known only by its mark from an older hub stays until its run ends", () => {
    const { db, projections, play } = stored();
    db.run("UPDATE session_state SET looping = 1");
    expect(projections.get("s1")?.looping).toBe(true);
    expect(projections.patch("s1", { status: "ready" }).looping).toBe(true);
    expect(play(init, ends)).toBe(true);
    expect(projections.patch("s1", { looping: false }).looping).toBe(false);
    expect(play(init, ends)).toBe(false);
  });
});

describe("the read marks in the database", () => {
  test("an older hub's sessions are not unread, and Postgres can keep the new columns", () => {
    const db = openDatabase(":memory:");
    const migrations = projectionsModule.migrations ?? [];
    const set = (count: number) => [
      { module: "projections", core: true, migrations: migrations.slice(0, count) },
    ];
    applyMigrations(db, set(8));
    db.run(
      "INSERT INTO session_state (session_id, status, looping, head_seq, last_activity_at) VALUES ('old', 'ready', 1, 40, 7)",
    );
    applyMigrations(db, set(migrations.length));
    const projections = createProjections(db, () => START);
    expect(projections.get("old")).toMatchObject({
      contentSeq: 0,
      readSeq: 0,
      marked: false,
      asked: "",
      said: "",
      looping: true,
      headSeq: 40,
      lastActivityAt: 7,
    });
    const columns = tablesOf(db).flatMap((table) => (table.name === "session_state" ? table.columns : []));
    expect(columns.slice(-6).map(({ name, type, required }) => [name, type, required])).toEqual([
      ["content_seq", "bigint", true],
      ["read_seq", "bigint", true],
      ["marked", "bigint", true],
      ["asked", "text", true],
      ["said", "text", true],
      ["schedules", "text", true],
    ]);
  });

  test("reading never goes back, never past the end, and moves nothing else", () => {
    const db = openStore();
    let at = 100;
    const projections = createProjections(db, () => at);
    projections.create("s1", { permissionMode: "auto", model: null, effort: null });
    projections.patch("s1", { contentSeq: 10, headSeq: 12 });
    at = 900;
    const marks = () => {
      const state = projections.get("s1");
      return [state?.readSeq, state?.marked, state?.lastActivityAt];
    };
    expect([projections.read("s1", 4), ...marks()]).toEqual([true, 4, false, 100]);
    expect([projections.read("s1", 2), ...marks()]).toEqual([false, 4, false, 100]);
    expect([projections.read("s1", 999), ...marks()]).toEqual([true, 12, false, 100]);
    expect([projections.read("s1"), ...marks()]).toEqual([false, 12, false, 100]);
    expect([projections.unread("s1"), ...marks()]).toEqual([true, 12, true, 100]);
    expect([projections.unread("s1"), ...marks()]).toEqual([false, 12, true, 100]);
    expect([projections.read("s1", 0), ...marks()]).toEqual([true, 12, false, 100]);
    expect([projections.read("gone"), projections.unread("gone")]).toEqual([false, false]);
  });
});

describe("the moments between two turns Claude starts on its own", () => {
  test("two agents that end in the same moment and are reported one after the other", () => {
    const session = new Session().play([
      ...launched("a", "b"),
      ...timed(5000, completed("a"), completed("b"), listed(), init, asks, says("A is over"), endsFor("a")),
      ...timed(8000, init, asks, says("B is over"), endsFor("b")),
    ]);
    expect(session.statusesBetween(6, session.seen.length - 1)).toEqual(["background", "busy"]);
    expect(session.state).toMatchObject({ status: "ready", said: "B is over" });
  });

  test("a turn of a loop is over when it ends, not half a minute later", () => {
    const wakeup = { type: "command_lifecycle", command_uuid: "message-9", wakeup_source: "schedule_wakeup" };
    const session = new Session().play(
      timed(0, { ...wakeup, state: "started" }, init, asks, says("PING"), ends, {
        ...wakeup,
        state: "completed",
      }),
    );
    expect(session.state).toMatchObject({ status: "ready", said: "PING" });
  });
});
