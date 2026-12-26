import {
  classifyLine,
  gistLine,
  type Outside,
  type OutsideEvent,
  outsideOf,
  type RecordLine,
  recordLine,
} from "@apex-hub/core-transcript";
import {
  type ClaudeRecord,
  parseRecord,
  RECORD_BYTES,
  RECORD_SCRIPT,
  remoteCommand,
} from "@apex-hub/machine-scripts";
import { type OutsideTaken, refuse } from "@apex-hub/protocol";
import { type Fleet, machineRefusal } from "@apex-hub/server-fleet";
import type { EventInput, EventRow, Journal } from "@apex-hub/server-journal";
import type { Projections } from "@apex-hub/server-projections";
import { type Runs, withoutTokens } from "@apex-hub/server-runs";
import type { Place } from "./asks";

const PAGE = 500;
const PARSED_AT_ONCE = 200;
const READ_WAIT_MS = 30_000;
const LEFT_AFTER_MINUTES = 15;
const RESTING: ReadonlySet<string | null> = new Set([null, "ready", "stopped", "failed", "limited"]);

export interface TakeInDeps {
  readonly journal: Journal;
  readonly fleet: Pick<Fleet, "transportFor">;
  readonly projections: Pick<Projections, "get" | "statusOf" | "patch">;
  readonly runs: Pick<Runs, "isLive" | "letRest">;
}

const IN_RECORD: ReadonlySet<string> = new Set(["assistant", "user", "system"]);

const nameIn = ({ kind, lane, opId, payload }: EventRow): string | null => {
  if (opId !== null) {
    return opId;
  }
  const uuid = lane === "main" && IN_RECORD.has(kind) ? classifyLine(payload).json?.uuid : undefined;
  return typeof uuid === "string" ? uuid : null;
};

async function readLines(record: ClaudeRecord): Promise<RecordLine[]> {
  const lines: RecordLine[] = [];
  for (let at = 0; at < record.lines.length; at += PARSED_AT_ONCE) {
    for (const text of record.lines.slice(at, at + PARSED_AT_ONCE)) {
      const line = recordLine(text);
      if (line !== null) {
        lines.push(line);
      }
    }
    await Bun.sleep(0);
  }
  return lines;
}

async function namesOf(journal: Journal, sessionId: string): Promise<Set<string>> {
  const names = new Set<string>();
  for (let before: number | null = journal.head(sessionId) + 1; before !== null; ) {
    const page = await journal.window(sessionId, { before, limit: PAGE });
    for (const row of page.items) {
      const name = nameIn(row);
      if (name !== null) {
        names.add(name);
      }
    }
    before = page.olderSeq;
    await journal.pressure();
    await Bun.sleep(0);
  }
  return names;
}

const inputOf = ({ kind, subtype, visible, opId, ts, payload }: OutsideEvent): EventInput => ({
  runId: null,
  stream: "hub",
  offFrom: null,
  offTo: null,
  kind,
  subtype,
  lane: "main",
  visible,
  opId,
  payload: withoutTokens(JSON.stringify(payload)),
  ts,
});

export function createTakeIn({ journal, fleet, projections, runs }: TakeInDeps) {
  const requireRest = (sessionId: string): void => {
    if (!RESTING.has(projections.statusOf(sessionId))) {
      throw refuse("outside_busy");
    }
  };
  const read = async ({ grant }: Place, claudeId: string): Promise<ClaudeRecord> => {
    let stdout: string;
    try {
      const answer = await fleet
        .transportFor(grant.id)
        .exec(remoteCommand(RECORD_SCRIPT, [claudeId, String(RECORD_BYTES)]), {
          timeoutMs: READ_WAIT_MS,
          maxOutputBytes: RECORD_BYTES + 64 * 1024,
        });
      if (answer.lost) {
        throw refuse("machine_lost", { machine: grant.machineName });
      }
      stdout = answer.stdout;
    } catch (error) {
      throw machineRefusal(error, { machine: grant.machineName, user: grant.osUser });
    }
    const record = parseRecord(stdout);
    if (record === "none") {
      throw refuse("record_gone", { machine: grant.machineName });
    }
    if (record === null) {
      throw refuse("machine_lost", { machine: grant.machineName });
    }
    return record;
  };
  const look = async (place: Place, claudeId: string): Promise<Outside> => {
    const record = await read(place, claudeId);
    const lines = await readLines(record);
    const names = await namesOf(journal, place.id);
    return outsideOf(lines, (name) => names.has(name), {
      abandoned: record.quietMinutes >= LEFT_AFTER_MINUTES,
    });
  };
  return async (place: Place, claudeId: string): Promise<OutsideTaken> => {
    const { id } = place;
    requireRest(id);
    const found = await look(place, claudeId);
    const { messages, working, apart, events, from, to } = found;
    const taken = { messages, working, apart, older: messages > 0 && !found.whole };
    if (messages === 0) {
      if (!found.whole && !working) {
        throw refuse("record_unread", { machine: place.grant.machineName });
      }
      return taken;
    }
    requireRest(id);
    const before = journal.head(id);
    const live = runs.isLive(id);
    if (found.newest && live && !(await runs.letRest(id))) {
      throw refuse("outside_busy");
    }
    const since = await journal.after(id, before, PAGE);
    requireRest(id);
    if (runs.isLive(id) !== (!found.newest && live) || since.some(({ kind }) => kind === "user_input")) {
      throw refuse("outside_busy");
    }
    const notice: EventInput = {
      runId: null,
      stream: "hub",
      offFrom: null,
      offTo: null,
      kind: "notice",
      subtype: "outside",
      lane: "main",
      visible: true,
      opId: null,
      payload: JSON.stringify({ messages, from, to }),
    };
    journal.append(id, [notice, ...events.map(inputOf)]);
    const state = projections.get(id);
    const head = journal.head(id);
    const latest = state === null || to >= state.lastActivityAt;
    projections.patch(id, {
      headSeq: head,
      contentSeq: head,
      readSeq: head,
      lastActivityAt: Math.max(state?.lastActivityAt ?? 0, to),
      ...(latest && found.asked !== null ? { asked: found.asked } : {}),
      ...(latest && found.said !== null ? { said: gistLine(found.said) } : {}),
    });
    return taken;
  };
}
