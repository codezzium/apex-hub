import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { classifyLine } from "./classify";
import {
  CALL_LIMIT,
  carrySchedules,
  closeSchedules,
  hasSchedules,
  JOB_LIMIT,
  liveSchedules,
  NO_SCHEDULES,
  parseSchedules,
  reduceSchedules,
  type Schedules,
  schedulesText,
  UNLISTED_SCHEDULES,
  WAKEUP_JOB,
  WAKEUP_MAX_SECONDS,
  WAKEUP_MIN_SECONDS,
} from "./schedules";

const NOW = 1_796_650_000_000;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const JOB = "job1";
const FIRE = {
  type: "command_lifecycle",
  command_uuid: "u1",
  state: "started",
  wakeup_source: "schedule_wakeup",
};
const LOOP_FIRE = { ...FIRE, wakeup_source: "loop_wakeup" };
const INIT = { type: "system", subtype: "init" };
const RESULT = { type: "result", subtype: "success", is_error: false };

const call = (id: string, name: string, input: object) => ({
  type: "assistant",
  message: { content: [{ type: "tool_use", id, name, input }] },
});
const reply = (id: string, detail?: object, error = false) => ({
  type: "user",
  message: { content: [{ type: "tool_result", tool_use_id: id, is_error: error }] },
  ...(detail === undefined ? {} : { tool_use_result: detail }),
});
const CRON = call("c1", "CronCreate", { cron: "13 * * * *", prompt: "check", recurring: true });
const CRON_DONE = reply("c1", { id: JOB, recurring: true, nextFireAt: NOW + 50 * MINUTE });
const DELETE = call("d1", "CronDelete", { id: JOB });
const DELETE_DONE = reply("d1", { id: JOB });
const WAKE = call("w1", "ScheduleWakeup", { delaySeconds: 30, prompt: "go on" });
const WAKE_DONE = reply("w1");
const once = (at: number) => [
  call("o1", "CronCreate", { cron: "30 14 7 12 *", recurring: false }),
  reply("o1", { id: "once", recurring: false, nextFireAt: at }),
];

const feed = (schedules: Schedules, lines: readonly object[], at = NOW): Schedules =>
  lines.reduce(
    (state: Schedules, line) => reduceSchedules(state, classifyLine(JSON.stringify(line)), at),
    schedules,
  );
const idsOf = (schedules: Schedules): string[] => schedules.jobs.map((job) => job.id).sort();
const jobOf = (schedules: Schedules, id: string) => schedules.jobs.find((job) => job.id === id);

describe("the loops of a session", () => {
  test("a cron loop lives until it is deleted", () => {
    const asked = feed(NO_SCHEDULES, [CRON]);
    expect(hasSchedules(asked, NOW)).toBe(false);
    const made = feed(asked, [CRON_DONE]);
    expect(made.jobs).toEqual([
      {
        id: JOB,
        cron: "13 * * * *",
        recurring: true,
        nextAt: NOW + 50 * MINUTE,
        createdAt: NOW,
        fired: false,
      },
    ]);
    const fired = feed(made, [FIRE, INIT, RESULT], NOW + 50 * MINUTE);
    expect([hasSchedules(fired, NOW + HOUR), fired.firedAt]).toEqual([true, NOW + 50 * MINUTE]);
    expect(hasSchedules(feed(fired, [DELETE]), NOW + HOUR)).toBe(true);
    expect(feed(fired, [DELETE, DELETE_DONE]).jobs).toEqual([]);
  });

  test("a failed or unmatched call changes nothing", () => {
    const after = feed(NO_SCHEDULES, [CRON, reply("c1", { id: JOB }, true), CRON_DONE, DELETE_DONE]);
    expect(after).toEqual(NO_SCHEDULES);
    expect(feed(NO_SCHEDULES, [CRON, reply("c1")])).toEqual(NO_SCHEDULES);
  });

  test("a wakeup loop ends when Claude does not schedule again", () => {
    let state = feed(NO_SCHEDULES, [WAKE, WAKE_DONE, RESULT]);
    expect(jobOf(state, WAKEUP_JOB)?.nextAt).toBe(NOW + WAKEUP_MIN_SECONDS * 1000);
    state = feed(state, [LOOP_FIRE, INIT], NOW + MINUTE);
    expect([hasSchedules(state, NOW + MINUTE), jobOf(state, WAKEUP_JOB)?.fired]).toEqual([true, true]);
    const again = [call("w2", "ScheduleWakeup", { delaySeconds: 7200 }), reply("w2"), RESULT];
    state = feed(state, again, NOW + 90_000);
    expect(jobOf(state, WAKEUP_JOB)).toMatchObject({
      fired: false,
      nextAt: NOW + 90_000 + WAKEUP_MAX_SECONDS * 1000,
    });
    state = feed(state, [LOOP_FIRE, INIT, RESULT], NOW + 3_700_000);
    expect(state.jobs).toEqual([]);
    state = feed(state, [call("w3", "ScheduleWakeup", { delaySeconds: 600 }), reply("w3")]);
    expect(hasSchedules(state, NOW)).toBe(true);
    state = feed(state, [call("w4", "ScheduleWakeup", { stop: true }), reply("w4")]);
    expect(state.jobs).toEqual([]);
  });

  test("a job that runs once goes after its own run", () => {
    let state = feed(NO_SCHEDULES, once(NOW + 10 * MINUTE));
    state = feed(state, [FIRE, RESULT], NOW + 10_000);
    expect(jobOf(state, "once")?.fired).toBe(false);
    state = feed(state, [FIRE], NOW + 10 * MINUTE);
    expect(jobOf(state, "once")?.fired).toBe(true);
    expect(feed(state, [RESULT], NOW + 11 * MINUTE).jobs).toEqual([]);
  });

  test("a list of Claude replaces what the hub remembered", () => {
    const state = feed(NO_SCHEDULES, [CRON, CRON_DONE, WAKE, WAKE_DONE]);
    const listed = feed(state, [
      call("l1", "CronList", {}),
      reply("l1", {
        jobs: [{ id: "b2", cron: "*/5 * * * *", recurring: true, nextFireAt: NOW }, { id: 4 }, null],
      }),
    ]);
    expect(idsOf(listed)).toEqual(["b2", WAKEUP_JOB]);
    expect(jobOf(listed, "b2")?.cron).toBe("*/5 * * * *");
    const empty = feed(listed, [call("l2", "CronList", {}), reply("l2", { jobs: [] })]);
    expect(idsOf(empty)).toEqual([WAKEUP_JOB]);
    expect(hasSchedules(carrySchedules(empty, NOW), NOW)).toBe(false);
    expect(feed(state, [call("l3", "CronList", {}), reply("l3")]).jobs).toEqual(state.jobs);
  });

  test("a resumed run keeps only the cron jobs that still wait", () => {
    let state = feed(NO_SCHEDULES, [CRON, CRON_DONE, WAKE, WAKE_DONE, ...once(NOW + MINUTE)]);
    state = feed(state, [FIRE], NOW + MINUTE);
    const carried = carrySchedules(state, NOW + MINUTE);
    expect([idsOf(carried), carried.firedAt, carried.calls]).toEqual([[JOB], NOW + MINUTE, []]);
    const late = feed(NO_SCHEDULES, once(NOW + MINUTE));
    expect(idsOf(carrySchedules(late, NOW))).toEqual(["once"]);
    expect(idsOf(carrySchedules(late, NOW + 60 * MINUTE))).toEqual([]);
  });

  test("a closed run has no loop, and a resume brings its cron jobs back", () => {
    const state = feed(NO_SCHEDULES, [CRON, CRON_DONE, WAKE, WAKE_DONE]);
    const closed = closeSchedules(closeSchedules(state, NOW), NOW);
    expect([hasSchedules(closed, NOW), closed.jobs]).toEqual([false, []]);
    expect(idsOf(carrySchedules(closed, NOW))).toEqual([JOB]);
    expect(hasSchedules(carrySchedules(feed(closed, [DELETE, DELETE_DONE]), NOW), NOW)).toBe(false);
    const listed = feed(closed, [call("l1", "CronList", {}), reply("l1", { jobs: [] })]);
    expect(hasSchedules(carrySchedules(listed, NOW), NOW)).toBe(false);
  });

  test("a loop from before the hub kept schedules stays until Claude lists or loses it", () => {
    expect(hasSchedules(feed(UNLISTED_SCHEDULES, [FIRE, INIT, RESULT]), NOW)).toBe(true);
    expect(hasSchedules(carrySchedules(UNLISTED_SCHEDULES, NOW), NOW)).toBe(true);
    expect(hasSchedules(closeSchedules(UNLISTED_SCHEDULES, NOW), NOW)).toBe(false);
    const listed = feed(UNLISTED_SCHEDULES, [call("l1", "CronList", {}), reply("l1", { jobs: [] })]);
    expect(hasSchedules(listed, NOW)).toBe(false);
  });

  test("lines read late count from the time they were written", () => {
    const at = (line: object, key: string, time: number) => ({
      ...line,
      [key]: new Date(time).toISOString(),
    });
    const late = feed(
      NO_SCHEDULES,
      [
        call("w1", "ScheduleWakeup", { delaySeconds: 1800 }),
        at(WAKE_DONE, "timestamp", NOW),
        at(LOOP_FIRE, "written_at", NOW + 30 * MINUTE),
        RESULT,
      ],
      NOW + 45 * MINUTE,
    );
    expect(late.jobs).toEqual([]);
  });

  test("a real run: the job Claude makes once is gone after it ran", () => {
    const file = join(import.meta.dir, "..", "fixtures", "claude-2.1.346", "loop.jsonl");
    let state = NO_SCHEDULES;
    const seen: boolean[] = [];
    for (const line of readFileSync(file, "utf8").split("\n").filter(Boolean)) {
      state = reduceSchedules(state, classifyLine(line), NOW);
      const looping = hasSchedules(state, NOW);
      if (seen.at(-1) !== looping) {
        seen.push(looping);
      }
    }
    expect(seen).toEqual([false, true, false]);
  });

  test("a job that was missed is over ten minutes later, one that runs is not", () => {
    const cases = [feed(NO_SCHEDULES, [WAKE, WAKE_DONE]), feed(NO_SCHEDULES, once(NOW + MINUTE))];
    for (const state of cases) {
      const seen = [NOW, NOW + 11 * MINUTE, NOW + 11 * MINUTE + 1].map((at) => hasSchedules(state, at));
      expect(seen).toEqual([true, true, false]);
      expect(liveSchedules(state, NOW + 11 * MINUTE)).toBe(state);
      expect(liveSchedules(state, NOW + 12 * MINUTE)).toEqual(NO_SCHEDULES);
    }
    const running = feed(cases[0] ?? NO_SCHEDULES, [LOOP_FIRE, INIT], NOW + MINUTE);
    expect(hasSchedules(running, NOW + 3 * HOUR)).toBe(true);
    const missed = feed(NO_SCHEDULES, once(NOW + MINUTE));
    expect(hasSchedules(carrySchedules(missed, NOW + 5 * MINUTE), NOW + 5 * MINUTE)).toBe(true);
    expect(hasSchedules(carrySchedules(missed, NOW + 12 * MINUTE), NOW + 12 * MINUTE)).toBe(false);
  });

  test("a repeating job is over a week after it was made, however often Claude lists it", () => {
    const made = feed(NO_SCHEDULES, [CRON, CRON_DONE]);
    const list = [
      call("l1", "CronList", {}),
      reply("l1", { jobs: [{ id: JOB, recurring: true, nextFireAt: NOW + 7 * DAY }] }),
    ];
    for (const state of [made, feed(made, list, NOW + 6 * DAY), closeSchedules(made, NOW + DAY)]) {
      const at = [NOW + 7 * DAY - 1, NOW + 7 * DAY];
      expect(at.map((time) => hasSchedules(carrySchedules(state, time), time))).toEqual([true, false]);
    }
    expect([NOW + 7 * DAY - 1, NOW + 7 * DAY].map((at) => hasSchedules(made, at))).toEqual([true, false]);
    const timeless = feed(NO_SCHEDULES, [
      call("o1", "CronCreate", { recurring: false }),
      reply("o1", { id: "x" }),
    ]);
    expect([NOW + 6 * DAY, NOW + 7 * DAY].map((at) => hasSchedules(timeless, at))).toEqual([true, false]);
  });

  test("a machine whose clock is ahead does not make a job younger than it is", () => {
    const ahead = { ...CRON_DONE, timestamp: new Date(NOW + 400 * DAY).toISOString() };
    expect(jobOf(feed(NO_SCHEDULES, [CRON, ahead]), JOB)?.createdAt).toBe(NOW);
  });

  test("a turn that is cut off takes the wakeup with it, but no cron job", () => {
    const state = feed(NO_SCHEDULES, [CRON, CRON_DONE, WAKE, WAKE_DONE]);
    for (const reason of ["aborted_streaming", "aborted_tools"]) {
      expect(idsOf(feed(state, [{ ...RESULT, is_error: true, terminal_reason: reason }]))).toEqual([JOB]);
    }
    for (const reason of ["completed", "max_turns", 7]) {
      expect(feed(state, [{ ...RESULT, terminal_reason: reason }])).toBe(state);
    }
  });

  test("a wakeup Claude did not set is none, and one it set has the time Claude gave it", () => {
    expect(feed(NO_SCHEDULES, [WAKE, reply("w1", { scheduledFor: 0 })]).jobs).toEqual([]);
    const set = feed(NO_SCHEDULES, [WAKE, reply("w1", { scheduledFor: NOW + 90_000 })]);
    expect(jobOf(set, WAKEUP_JOB)?.nextAt).toBe(NOW + 90_000);
    const odd = feed(NO_SCHEDULES, [WAKE, reply("w1", { scheduledFor: "soon" })]);
    expect(jobOf(odd, WAKEUP_JOB)?.nextAt).toBe(NOW + MINUTE);
  });

  test("a fire counts for the one job it is about", () => {
    const second = [
      call("o2", "CronCreate", { recurring: false }),
      reply("o2", { id: "second", recurring: false, nextFireAt: NOW + 2 * MINUTE }),
    ];
    const state = feed(NO_SCHEDULES, [...second, ...once(NOW + MINUTE), WAKE, WAKE_DONE]);
    const firedIn = (schedules: Schedules) => schedules.jobs.flatMap((job) => (job.fired ? [job.id] : []));
    expect(firedIn(feed(state, [LOOP_FIRE], NOW + MINUTE))).toEqual([WAKEUP_JOB]);
    expect(firedIn(feed(state, [FIRE], NOW + MINUTE - 10_000))).toEqual([]);
    expect(firedIn(feed(state, [FIRE], NOW + MINUTE - 1000))).toEqual(["once"]);
    const later = feed(state, [FIRE], NOW + 5 * MINUTE);
    expect(firedIn(later)).toEqual(["once"]);
    expect(firedIn(feed(later, [FIRE], NOW + 5 * MINUTE)).sort()).toEqual(["once", "second"]);
    expect(idsOf(feed(later, [RESULT], NOW + 5 * MINUTE))).toEqual(["second", WAKEUP_JOB]);
    expect(firedIn(feed(state, [{ ...FIRE, wakeup_source: "other" }], NOW + 5 * MINUTE))).toEqual([]);
  });

  test("a wakeup that waited in line does not end the newer one Claude set meanwhile", () => {
    const set = feed(NO_SCHEDULES, [WAKE, reply("w1", { scheduledFor: NOW + 5 * MINUTE })]);
    const old = feed(set, [{ ...LOOP_FIRE, scheduled_for: NOW + MINUTE }, RESULT], NOW + 2 * MINUTE);
    expect(jobOf(old, WAKEUP_JOB)?.fired).toBe(false);
    const own = feed(old, [{ ...LOOP_FIRE, scheduled_for: NOW + 5 * MINUTE }], NOW + 4 * MINUTE);
    expect(jobOf(own, WAKEUP_JOB)?.fired).toBe(true);
  });

  test("a line about something else gives the very same state back", () => {
    const state = feed(NO_SCHEDULES, [CRON, CRON_DONE]);
    for (const line of [call("t1", "Bash", {}), reply("t1"), INIT, RESULT, { type: "command_lifecycle" }]) {
      expect(feed(state, [line])).toBe(state);
    }
  });
});

describe("the stored loops", () => {
  test("come back as they were, and nothing is stored without one", () => {
    const state = feed(NO_SCHEDULES, [CRON, CRON_DONE, WAKE, WAKE_DONE, DELETE]);
    expect(parseSchedules(schedulesText(state), NOW)).toEqual(state);
    const closed = closeSchedules(state, NOW);
    expect(parseSchedules(schedulesText(closed), NOW)).toEqual(closed);
    expect(parseSchedules(schedulesText(UNLISTED_SCHEDULES), NOW)).toEqual(UNLISTED_SCHEDULES);
    expect(schedulesText(feed(NO_SCHEDULES, [FIRE, RESULT]))).toBe("");
  });

  test("a broken text is read as far as it can be", () => {
    for (const raw of [null, "", "{", "[]", "3", '"x"', '{"jobs":4,"calls":{},"left":null}']) {
      expect(parseSchedules(raw, NOW)).toEqual(NO_SCHEDULES);
    }
    const mixed = {
      jobs: [null, 1, {}, { id: 3 }, { id: "a" }],
      calls: [{ id: "x", name: "Bash" }],
      firedAt: "x",
    };
    expect(parseSchedules(JSON.stringify(mixed), NOW)).toEqual({
      ...NO_SCHEDULES,
      jobs: [{ id: "a", cron: "", recurring: false, nextAt: null, createdAt: NOW, fired: false }],
    });
  });

  test("a job from before the hub kept its age counts from the time given, and never from later", () => {
    const stored = (createdAt?: unknown): Schedules =>
      parseSchedules(JSON.stringify({ jobs: [{ id: "a", recurring: true, createdAt }] }), NOW);
    for (const value of [undefined, null, "x", NOW + DAY]) {
      expect(jobOf(stored(value), "a")?.createdAt).toBe(NOW);
    }
    expect(jobOf(stored(NOW - DAY), "a")?.createdAt).toBe(NOW - DAY);
  });

  test("a flood of calls and jobs stays small", () => {
    const large = "x".repeat(20_000);
    let state = NO_SCHEDULES;
    for (let index = 0; index < 500; index += 1) {
      const id = `t${index}`;
      state = feed(state, [
        call(`open${index}`, "CronCreate", { cron: large }),
        call(id, "CronCreate", { cron: large, prompt: large }),
        reply(id, { id: `j${index}` }),
        call(large, "CronCreate", {}),
      ]);
    }
    expect([state.calls.length, state.jobs.length]).toEqual([CALL_LIMIT - 1, JOB_LIMIT]);
    expect(schedulesText(state).length).toBeLessThan(50_000);
  });
});
