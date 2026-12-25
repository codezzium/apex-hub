import { type ClassifiedLine, idText } from "./classify";

export interface ScheduleCall {
  readonly id: string;
  readonly name: string;
  readonly cron: string;
  readonly recurring: boolean;
  readonly seconds: number;
  readonly stop: boolean;
  readonly jobId: string | null;
}

export interface ScheduledJob {
  readonly id: string;
  readonly cron: string;
  readonly recurring: boolean;
  readonly nextAt: number | null;
  readonly createdAt: number;
  readonly fired: boolean;
}

export interface Schedules {
  readonly calls: readonly ScheduleCall[];
  readonly jobs: readonly ScheduledJob[];
  readonly left: readonly ScheduledJob[];
  readonly firedAt: number | null;
  readonly unlisted: boolean;
}

export const NO_SCHEDULES: Schedules = { calls: [], jobs: [], left: [], firedAt: null, unlisted: false };
export const UNLISTED_SCHEDULES: Schedules = { ...NO_SCHEDULES, unlisted: true };

export const WAKEUP_JOB = "wakeup";
export const WAKEUP_MIN_SECONDS = 60;
export const WAKEUP_MAX_SECONDS = 3600;
export const CALL_LIMIT = 32;
export const JOB_LIMIT = 64;
const FIRE_SLACK_MS = 5000;
const MISSED_MS = 10 * 60_000;
const JOB_LIFE_MS = 7 * 24 * 60 * 60_000;
const CRON_CHARS = 200;
const SCHEDULE_TOOLS: ReadonlySet<string> = new Set([
  "CronCreate",
  "CronDelete",
  "CronList",
  "ScheduleWakeup",
]);

type Json = Readonly<Record<string, unknown>>;

const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const numberOf = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;

const cronOf = (value: unknown): string => (typeof value === "string" ? value.slice(0, CRON_CHARS) : "");

function blocksOf(json: Json): Json[] {
  const content = isObject(json.message) ? json.message.content : null;
  return Array.isArray(content) ? content.filter(isObject) : [];
}

function timeOf(json: Json, now: number): number {
  const written = json.written_at ?? json.timestamp;
  const at = typeof written === "string" ? Date.parse(written) : Number.NaN;
  return Number.isNaN(at) ? now : at;
}

function withJob(jobs: readonly ScheduledJob[], job: ScheduledJob): ScheduledJob[] {
  return [...jobs.filter((item) => item.id !== job.id), job].slice(-JOB_LIMIT);
}

function keepJobs(schedules: Schedules, keep: (job: ScheduledJob) => boolean): Schedules {
  const jobs = schedules.jobs.filter(keep);
  return jobs.length === schedules.jobs.length ? schedules : { ...schedules, jobs };
}

function without(schedules: Schedules, jobId: string | null): Schedules {
  const jobs = schedules.jobs.filter((job) => job.id !== jobId);
  const left = schedules.left.filter((job) => job.id !== jobId);
  return jobs.length === schedules.jobs.length && left.length === schedules.left.length
    ? schedules
    : { ...schedules, jobs, left };
}

function callFrom(block: Json): ScheduleCall | null {
  const id = idText(block.id);
  if (block.type !== "tool_use" || id === null || typeof block.name !== "string") {
    return null;
  }
  if (!SCHEDULE_TOOLS.has(block.name)) {
    return null;
  }
  const input = isObject(block.input) ? block.input : {};
  const delay = numberOf(input.delaySeconds) ?? WAKEUP_MIN_SECONDS;
  return {
    id,
    name: block.name,
    cron: cronOf(input.cron),
    recurring: input.recurring !== false,
    seconds: Math.min(Math.max(delay, WAKEUP_MIN_SECONDS), WAKEUP_MAX_SECONDS),
    stop: Boolean(input.stop),
    jobId: idText(input.id),
  };
}

function jobFrom(
  detail: Json,
  asked: Pick<ScheduleCall, "cron" | "recurring">,
  createdAt: number,
): ScheduledJob | null {
  const id = idText(detail.id);
  return id === null
    ? null
    : {
        id,
        cron: asked.cron,
        recurring: typeof detail.recurring === "boolean" ? detail.recurring : asked.recurring,
        nextAt: numberOf(detail.nextFireAt),
        createdAt,
        fired: false,
      };
}

function settle(
  schedules: Schedules,
  call: ScheduleCall,
  result: unknown,
  at: number,
  now: number,
): Schedules {
  if (call.name === "CronDelete") {
    return without(schedules, call.jobId);
  }
  const detail = isObject(result) ? result : {};
  const createdAt = Math.min(at, now);
  if (call.name === "ScheduleWakeup") {
    if (call.stop) {
      return without(schedules, WAKEUP_JOB);
    }
    const nextAt = numberOf(detail.scheduledFor) ?? at + call.seconds * 1000;
    if (nextAt <= 0) {
      return schedules;
    }
    const wakeup = { id: WAKEUP_JOB, cron: "", recurring: false, nextAt, createdAt, fired: false };
    return { ...schedules, jobs: withJob(schedules.jobs, wakeup) };
  }
  if (call.name === "CronList") {
    if (!Array.isArray(detail.jobs)) {
      return schedules;
    }
    const known = [...schedules.jobs, ...schedules.left];
    let jobs = schedules.jobs.filter((job) => job.id === WAKEUP_JOB);
    for (const entry of detail.jobs.slice(-JOB_LIMIT).filter(isObject)) {
      const madeAt = known.find((job) => job.id === entry.id)?.createdAt ?? createdAt;
      const job = jobFrom(entry, { cron: cronOf(entry.cron), recurring: true }, madeAt);
      jobs = job === null ? jobs : withJob(jobs, job);
    }
    return { ...schedules, jobs, left: [], unlisted: false };
  }
  const job = jobFrom(detail, call, createdAt);
  return job === null ? schedules : { ...schedules, jobs: withJob(schedules.jobs, job) };
}

function firedJob(jobs: readonly ScheduledJob[], fire: Json, at: number): ScheduledJob | undefined {
  if (fire.wakeup_source === "loop_wakeup") {
    const setFor = numberOf(fire.scheduled_for) ?? Number.POSITIVE_INFINITY;
    return jobs.find((job) => job.id === WAKEUP_JOB && (job.nextAt ?? 0) <= setFor + FIRE_SLACK_MS);
  }
  if (fire.wakeup_source !== "schedule_wakeup") {
    return undefined;
  }
  const dueAt = (job: ScheduledJob): number => job.nextAt ?? at;
  return jobs
    .filter(
      (job) => job.id !== WAKEUP_JOB && !job.recurring && !job.fired && dueAt(job) <= at + FIRE_SLACK_MS,
    )
    .sort((one, other) => dueAt(one) - dueAt(other))[0];
}

function isOver(job: ScheduledJob, now: number): boolean {
  if (job.fired) {
    return false;
  }
  return job.recurring || job.nextAt === null
    ? now >= job.createdAt + JOB_LIFE_MS
    : now > job.nextAt + MISSED_MS;
}

const wasAborted = (result: Json): boolean =>
  typeof result.terminal_reason === "string" && result.terminal_reason.startsWith("aborted");

export function reduceSchedules(schedules: Schedules, classified: ClassifiedLine, now: number): Schedules {
  const json = classified.json;
  if (json === null) {
    return schedules;
  }
  if (classified.kind === "assistant") {
    const calls = blocksOf(json).flatMap((block) => callFrom(block) ?? []);
    return calls.length === 0
      ? schedules
      : {
          ...schedules,
          calls: [
            ...schedules.calls.filter(({ id }) => !calls.some((call) => call.id === id)),
            ...calls,
          ].slice(-CALL_LIMIT),
        };
  }
  if (classified.kind === "user") {
    if (schedules.calls.length === 0) {
      return schedules;
    }
    let next = schedules;
    for (const block of blocksOf(json)) {
      const call =
        block.type === "tool_result" ? next.calls.find(({ id }) => id === block.tool_use_id) : undefined;
      if (call !== undefined) {
        next = { ...next, calls: next.calls.filter((item) => item !== call) };
        next =
          block.is_error === true ? next : settle(next, call, json.tool_use_result, timeOf(json, now), now);
      }
    }
    return next;
  }
  if (classified.lifecycle?.state === "started" && json.wakeup_source) {
    const at = timeOf(json, now);
    const fired = firedJob(schedules.jobs, json, at);
    return {
      ...schedules,
      firedAt: at,
      jobs: schedules.jobs.map((job) => (job === fired ? { ...job, fired: true } : job)),
    };
  }
  if (classified.isResult) {
    const aborted = wasAborted(json);
    return keepJobs(schedules, (job) => !job.fired && !(aborted && job.id === WAKEUP_JOB));
  }
  return schedules;
}

export function hasSchedules(schedules: Schedules, now: number): boolean {
  return schedules.unlisted || schedules.jobs.some((job) => !isOver(job, now));
}

export function liveSchedules(schedules: Schedules, now: number): Schedules {
  return keepJobs(schedules, (job) => !isOver(job, now));
}

function waitingCrons({ jobs, left }: Schedules, now: number): ScheduledJob[] {
  const old = left.filter((job) => !jobs.some((item) => item.id === job.id));
  return [...old, ...jobs]
    .filter((job) => job.id !== WAKEUP_JOB && !job.fired && !isOver(job, now))
    .slice(-JOB_LIMIT);
}

export function closeSchedules(schedules: Schedules, now: number): Schedules {
  return { ...NO_SCHEDULES, left: waitingCrons(schedules, now) };
}

export function carrySchedules(schedules: Schedules, now: number): Schedules {
  const jobs = waitingCrons(schedules, now);
  return {
    ...NO_SCHEDULES,
    jobs,
    firedAt: jobs.length > 0 ? schedules.firedAt : null,
    unlisted: schedules.unlisted,
  };
}

export function schedulesText(schedules: Schedules): string {
  const { calls, jobs, left, unlisted } = schedules;
  return calls.length + jobs.length + left.length === 0 && !unlisted ? "" : JSON.stringify(schedules);
}

function storedCall(value: unknown): ScheduleCall[] {
  if (!isObject(value) || typeof value.name !== "string" || !SCHEDULE_TOOLS.has(value.name)) {
    return [];
  }
  const id = idText(value.id);
  return id === null
    ? []
    : [
        {
          id,
          name: value.name,
          cron: cronOf(value.cron),
          recurring: value.recurring !== false,
          seconds: numberOf(value.seconds) ?? WAKEUP_MIN_SECONDS,
          stop: value.stop === true,
          jobId: idText(value.jobId),
        },
      ];
}

function storedJob(value: unknown, readAt: number): ScheduledJob[] {
  const id = isObject(value) ? idText(value.id) : null;
  return !isObject(value) || id === null
    ? []
    : [
        {
          id,
          cron: cronOf(value.cron),
          recurring: value.recurring === true,
          nextAt: numberOf(value.nextAt),
          createdAt: Math.min(numberOf(value.createdAt) ?? readAt, readAt),
          fired: value.fired === true,
        },
      ];
}

const listOf = <T>(value: unknown, limit: number, read: (entry: unknown) => T[]): T[] =>
  Array.isArray(value) ? value.slice(-limit).flatMap(read) : [];

export function parseSchedules(raw: string | null, readAt: number): Schedules {
  if (raw === null || raw === "") {
    return NO_SCHEDULES;
  }
  try {
    const value: unknown = JSON.parse(raw);
    const readJob = (entry: unknown): ScheduledJob[] => storedJob(entry, readAt);
    return isObject(value)
      ? {
          calls: listOf(value.calls, CALL_LIMIT, storedCall),
          jobs: listOf(value.jobs, JOB_LIMIT, readJob),
          left: listOf(value.left, JOB_LIMIT, readJob),
          firedAt: numberOf(value.firedAt),
          unlisted: value.unlisted === true,
        }
      : NO_SCHEDULES;
  } catch {
    return NO_SCHEDULES;
  }
}
