import { classifyLine, spokenIn } from "@apex-hub/core-transcript";
import { type DroppedNotice, refuse, sentFilesOf } from "@apex-hub/protocol";
import type { EventInput, EventRow, EventWindow, Journal } from "@apex-hub/server-journal";
import { z } from "zod";

const PAGE = 500;
const MOST_POINTS = 5;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const IN_TRANSCRIPT: ReadonlySet<string> = new Set(["assistant", "user"]);
const WITHDRAWN: ReadonlySet<string> = new Set(["cancelled", "discarded"]);
const NoticeSchema = z.object({ opIds: z.array(z.string()).optional(), uuid: z.string().optional() });

export interface HistoryEnd {
  readonly seq: number;
  readonly points: readonly string[];
}

export interface Unread {
  readonly text: string;
  readonly files: boolean;
}

export interface History {
  readonly asked: string;
  readonly said: string;
  readonly unread: readonly Unread[];
}

export function messageOf(line: string): Unread {
  const json: { readonly message: { readonly content: readonly { readonly text?: string }[] } } =
    JSON.parse(line);
  return {
    text: json.message.content.flatMap(({ text }) => (text === undefined ? [] : [text])).join("\n"),
    files: sentFilesOf(json).length > 0,
  };
}

export const wordsOf = (line: string): string => messageOf(line).text;

export function joined(messages: readonly Unread[]): string | null {
  const texts = messages.map(({ text }) => text).filter((text) => text.trim() !== "");
  return texts.length === 0 ? null : texts.join("\n\n");
}

function transcriptId({ kind, lane, payload }: EventRow): string | null {
  const uuid = lane === "main" && IN_TRANSCRIPT.has(kind) ? classifyLine(payload).json?.uuid : undefined;
  return typeof uuid === "string" && UUID.test(uuid) ? uuid : null;
}

const REST_MOST_MS = 500;

export async function rested(journal: Journal, since: number): Promise<number> {
  await journal.pressure();
  await Bun.sleep(Math.min(REST_MOST_MS, performance.now() - since));
  return performance.now();
}

export interface ForkLine {
  next<T>(userId: string, work: () => Promise<T>): Promise<T>;
}

const FORKS_WAITING = 3;

export function createForkLine(): ForkLine {
  const lines = new Map<string, { count: number; last: Promise<unknown> }>();
  return {
    async next(userId, work) {
      const line = lines.get(userId) ?? { count: 0, last: Promise.resolve() };
      if (line.count > FORKS_WAITING) {
        throw refuse("history_busy");
      }
      line.count += 1;
      const done = line.last.then(work);
      line.last = done.catch(() => undefined);
      lines.set(userId, line);
      try {
        return await done;
      } finally {
        line.count -= 1;
        if (line.count === 0) {
          lines.delete(userId);
        }
      }
    },
  };
}

export async function endOf(journal: Journal, sessionId: string, last: number): Promise<HistoryEnd | null> {
  const points: string[] = [];
  let end: number | null = null;
  let answered = false;
  let since = performance.now();
  for (let before: number | null = last + 1; before !== null; ) {
    const page: EventWindow = await journal.window(sessionId, { before, limit: PAGE });
    for (const row of page.items.toReversed()) {
      const point = transcriptId(row);
      if (point === null) {
        continue;
      }
      end ??= row.seq;
      answered ||= row.kind === "assistant";
      if (points.length < MOST_POINTS) {
        points.push(point);
      }
      if (answered && points.length === MOST_POINTS) {
        return { seq: end, points };
      }
    }
    before = page.olderSeq;
    since = await rested(journal, since);
  }
  return end !== null && answered ? { seq: end, points } : null;
}

const copied = ({ ts, stream, kind, subtype, lane, visible, opId, payload }: EventRow): EventInput => ({
  ts,
  runId: null,
  stream,
  offFrom: null,
  offTo: null,
  kind,
  subtype,
  lane,
  visible,
  opId,
  payload,
});

interface Sent extends Unread {
  readonly seq: number;
}

export const hubLine = (subtype: string, visible: boolean, payload: object): EventInput => ({
  runId: null,
  stream: "hub",
  offFrom: null,
  offTo: null,
  kind: "notice",
  subtype,
  lane: "main",
  visible,
  opId: null,
  payload: JSON.stringify(payload),
});

export async function copyHistory(
  journal: Journal,
  from: string,
  to: string,
  end: HistoryEnd,
  last: number,
): Promise<History> {
  const open = new Map<string, Sent>();
  const inLine = new Set<string>();
  const begun = new Set<string>();
  const late = new Set<string>();
  let tracked = false;
  let asked = "";
  let said = "";
  const read = (uuid: string): void => {
    asked = open.get(uuid)?.text ?? asked;
    open.delete(uuid);
  };
  const readAll = (): void => {
    for (const [uuid, { seq }] of tracked ? [] : [...open]) {
      if (seq < end.seq) {
        read(uuid);
      }
    }
  };
  const lose = (uuids: Iterable<string>, at: number): void => {
    for (const uuid of [...uuids]) {
      const message = begun.has(uuid) ? undefined : open.get(uuid);
      if (message !== undefined) {
        open.delete(uuid);
        if (message.seq < end.seq && at > end.seq) {
          late.add(uuid);
        }
      }
    }
  };
  const move = ({ seq, payload }: EventRow): void => {
    const step = classifyLine(payload).lifecycle;
    tracked = true;
    if (step === null) {
      return;
    }
    const { uuid, state } = step;
    if (state === "queued") {
      inLine.add(uuid);
      return;
    }
    inLine.delete(uuid);
    if (WITHDRAWN.has(state)) {
      lose([uuid], seq);
    } else if (seq <= end.seq) {
      read(uuid);
    } else {
      begun.add(uuid);
    }
  };
  const tell = ({ seq, subtype, payload }: EventRow): void => {
    if (subtype === "run_ended") {
      if (seq <= end.seq) {
        lose(inLine, seq);
      }
      inLine.clear();
    } else if (subtype === "delivery_dropped" || subtype === "delivery_failed") {
      const about = NoticeSchema.safeParse(JSON.parse(payload)).data;
      lose(about?.opIds ?? (about?.uuid === undefined ? open.keys() : [about.uuid]), seq);
    }
  };
  const taken = (row: EventRow): boolean => {
    switch (row.kind) {
      case "user_input":
        if (row.visible && row.opId !== null) {
          open.set(row.opId, { ...messageOf(row.payload), seq: row.seq });
        }
        break;
      case "command_lifecycle":
        move(row);
        break;
      case "notice":
        tell(row);
        break;
      case "assistant":
        said = (row.lane === "main" ? spokenIn(classifyLine(row.payload)).said : null) ?? said;
        break;
      case "result":
        readAll();
        break;
    }
    return row.seq <= end.seq || (row.stream !== "hub" && row.kind !== "command_lifecycle");
  };
  let since = performance.now();
  for (let seq = 0; seq < last; ) {
    const rows = await journal.after(from, seq, PAGE);
    const copies = rows.filter((row) => row.seq <= last && taken(row)).map(copied);
    if (copies.length > 0) {
      journal.append(to, copies);
    }
    if (rows.length === 0) {
      break;
    }
    seq = rows.at(-1)?.seq ?? last;
    since = await rested(journal, since);
  }
  readAll();
  for (let seq = last; [...open.keys()].some((uuid) => !begun.has(uuid)); ) {
    const rows = await journal.after(from, seq, PAGE);
    for (const row of rows) {
      if (row.kind === "command_lifecycle") {
        move(row);
      } else if (row.kind === "notice") {
        tell(row);
      }
    }
    if (rows.length === 0) {
      break;
    }
    seq = rows.at(-1)?.seq ?? seq;
    since = await rested(journal, since);
  }
  const left = [...late, ...[...open].flatMap(([uuid, { seq }]) => (seq < end.seq ? [uuid] : []))];
  if (left.length > 0) {
    const notice: DroppedNotice = { count: left.length, opIds: left, because: "taken_back" };
    journal.append(to, [hubLine("delivery_dropped", false, notice)]);
  }
  return { asked, said, unread: [...open.values()] };
}

export function forkedLine(sessionId: string, title: string, files: boolean): EventInput {
  return hubLine("forked", true, { sessionId, title, ...(files ? { files } : {}) });
}
