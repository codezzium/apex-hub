import {
  gistLine,
  leanLine,
  type Outside,
  type OutsideEvent,
  outsideOf,
  type RecordLine,
  unixPath,
} from "@apex-hub/core-transcript";
import {
  isProjectOf,
  markOf,
  PAST_BYTES,
  parsePast,
  parseRecordPlace,
  pastCommand,
  projectOf,
  type RecordPlace,
  recordPlaceCommand,
  titleIn,
  WHOLE_BYTES,
  wholeRecordCommand,
  wholeRecordReader,
} from "@apex-hub/machine-scripts";
import {
  type BroughtNotice,
  type PastConversation,
  type PastConversations,
  refuse,
} from "@apex-hub/protocol";
import { type Fleet, type Grant, type MachineUser, machineRefusal } from "@apex-hub/server-fleet";
import type { EventInput, Journal } from "@apex-hub/server-journal";
import { withoutTokens } from "@apex-hub/server-runs";
import { hubLine, rested } from "./forks";
import { inputOf, LEFT_AFTER_MINUTES } from "./outside";
import { type Session, type Sessions, titleFrom } from "./sessions";

const LIST_WAIT_MS = 30_000;
const STALL_MS = 60_000;
const KEPT_CHARS = 128 * 1024 * 1024;
const LINE_CHARS = 64 * 1024 * 1024;
const AT_ONCE = 200;
const BATCH_CHARS = 2 * 1024 * 1024;
const SHOWN_CHARS = 300;

export interface PastDeps {
  readonly journal: Journal;
  readonly fleet: Pick<Fleet, "transportFor">;
  readonly sessions: Pick<Sessions, "grantFor" | "holderOf" | "get" | "bring" | "move">;
  readonly now: () => number;
}

export interface Past {
  list(userId: string, grantId: string, folder: string | null): Promise<PastConversations>;
  bring(userId: string, grantId: string, folder: string, id: string, move?: boolean): Promise<Session>;
}

interface Whole {
  readonly lines: readonly RecordLine[];
  readonly quietMs: number;
  readonly title: string;
  readonly cut: boolean;
}

const oneLine = (text: string): string =>
  withoutTokens(text).replace(/\s+/g, " ").trim().slice(0, SHOWN_CHARS);
const whoOf = ({ machineName, osUser }: Grant): MachineUser => ({ machine: machineName, user: osUser });

function wordsIn({ payload }: OutsideEvent): string {
  const message: unknown = Reflect.get(payload, "message");
  const content: unknown =
    typeof message === "object" && message !== null ? Reflect.get(message, "content") : [];
  const [first]: readonly unknown[] = Array.isArray(content) ? content : [];
  const text: unknown = typeof first === "object" && first !== null ? Reflect.get(first, "text") : "";
  return typeof text === "string" ? text : "";
}

async function readWhole(
  { transportFor }: Pick<Fleet, "transportFor">,
  grant: Grant,
  folder: string,
  id: string,
): Promise<Whole> {
  const { machineName: machine } = grant;
  const command = wholeRecordCommand(id, folder);
  const step = wholeRecordReader();
  const decoder = new TextDecoder();
  const marks = new Map<string, unknown>();
  const kept: { readonly line: RecordLine; readonly chars: number }[] = [];
  let first = 0;
  let chars = 0;
  let waiting: string[] = [];
  let waitingChars = 0;
  let quietMs: number | null = null;
  let missing = false;
  let ended = false;
  let cut = false;
  let heardAt = performance.now();

  const keep = (text: string): void => {
    const mark = markOf(text);
    if (mark !== null) {
      marks.set(...mark);
      return;
    }
    const line = leanLine(text);
    if (line === null) {
      return;
    }
    kept.push({ line, chars: text.length });
    chars += text.length;
    for (let oldest = kept[first]; chars > KEPT_CHARS && oldest !== undefined; oldest = kept[first]) {
      chars -= oldest.chars;
      first += 1;
      cut = true;
    }
    if (first > AT_ONCE) {
      kept.splice(0, first);
      first = 0;
    }
  };
  const take = (text: string): void => {
    const found = step(text);
    if (found?.kind === "found") {
      quietMs = found.quietMs;
      cut = found.bytes > WHOLE_BYTES;
    } else if (found?.kind === "none") {
      missing = true;
    } else if (found?.kind === "end") {
      ended = true;
    } else if (found?.kind === "line") {
      keep(found.text);
    }
  };
  const onStdout = (chunk: Uint8Array): void => {
    heardAt = performance.now();
    const pieces = decoder.decode(chunk, { stream: true }).split("\n");
    for (const [at, piece] of pieces.entries()) {
      waitingChars += piece.length;
      if (waitingChars <= LINE_CHARS) {
        waiting.push(piece);
      }
      if (at < pieces.length - 1) {
        if (waitingChars <= LINE_CHARS) {
          take(waiting.join(""));
        }
        waiting = [];
        waitingChars = 0;
      }
    }
  };

  const transport = transportFor(grant.id);
  const process = await transport
    .connect()
    .then(() => transport.stream(command, { onStdout }))
    .catch((error: unknown) => {
      throw machineRefusal(error, whoOf(grant));
    });
  let watch: ReturnType<typeof setInterval> | undefined;
  const stalled = new Promise<null>((resolve) => {
    watch = setInterval(() => {
      if (performance.now() - heardAt > STALL_MS) {
        resolve(null);
      }
    }, STALL_MS / 10);
  });
  const exit = await Promise.race([process.done, stalled]).finally(() => clearInterval(watch));
  if (exit === null) {
    void process.kill().catch(() => undefined);
  }
  if (missing) {
    throw refuse("record_gone", { machine });
  }
  if (exit === null || exit.lost || !ended || quietMs === null) {
    throw refuse("machine_lost", { machine });
  }
  return { lines: kept.slice(first).map(({ line }) => line), quietMs, title: titleIn(marks), cut };
}

const samePlace = (cwd: string, folder: string): boolean =>
  cwd.startsWith("~") ? folder.endsWith(cwd.slice(1)) : projectOf(cwd) === projectOf(folder);

export function createPast({ journal, fleet, sessions, now }: PastDeps): Past {
  const mine = (userId: string, id: string): string | null => {
    const holder = sessions.holderOf(id);
    return holder?.userId === userId ? holder.id : null;
  };
  const elsewhere = (session: Session, grantId: string, folder: string): boolean =>
    session.grantId === grantId && !session.archived && !session.readOnly && !samePlace(session.cwd, folder);
  const placeOf = async (grant: Grant, folder: string, id: string): Promise<RecordPlace> => {
    const who = whoOf(grant);
    const { stdout, lost } = await fleet
      .transportFor(grant.id)
      .exec(recordPlaceCommand(id, folder), { timeoutMs: LIST_WAIT_MS })
      .catch((error: unknown) => {
        throw machineRefusal(error, who);
      });
    const place = parseRecordPlace(stdout);
    if (lost || place === null) {
      throw refuse("machine_lost", { machine: who.machine });
    }
    return place;
  };
  const moved = async (userId: string, session: Session, folder: string, id: string): Promise<Session> => {
    const grant = sessions.grantFor(userId, session.grantId);
    const place = await placeOf(grant, folder, id);
    if (place !== "newest") {
      throw place === "older"
        ? refuse("record_older", { folder })
        : refuse("record_gone", { machine: grant.machineName });
    }
    return sessions.move(userId, session.id, folder);
  };
  const write = async (sessionId: string, runId: string, found: Outside, older: boolean): Promise<void> => {
    const { messages, from, to, events } = found;
    const notice: BroughtNotice = { messages, from, to, older };
    journal.append(sessionId, [{ ...hubLine("brought", true, notice), ts: from }]);
    let since = performance.now();
    let batch: EventInput[] = [];
    let chars = 0;
    for (const [at, event] of events.entries()) {
      const input = inputOf(event, runId);
      batch.push(input);
      chars += input.payload.length;
      if (batch.length === AT_ONCE || chars > BATCH_CHARS || at === events.length - 1) {
        journal.append(sessionId, batch);
        batch = [];
        chars = 0;
        since = await rested(journal, since);
      }
    }
  };
  return {
    async list(userId, grantId, folder) {
      const grant = sessions.grantFor(userId, grantId);
      const who = whoOf(grant);
      let stdout: string;
      try {
        const answer = await fleet.transportFor(grantId).exec(pastCommand(folder), {
          timeoutMs: LIST_WAIT_MS,
          maxOutputBytes: PAST_BYTES,
        });
        if (answer.lost) {
          throw refuse("machine_lost", { machine: who.machine });
        }
        stdout = answer.stdout;
      } catch (error) {
        throw machineRefusal(error, who);
      }
      const past = parsePast(stdout);
      if (past === "missing") {
        throw refuse("folder_gone", { folder: folder ?? "", ...who });
      }
      if (past === null) {
        throw refuse("no_past_list", { machine: who.machine });
      }
      const spoken = past.records.filter(({ startedIn }) => startedIn !== null);
      const placed = new Set<string>();
      const conversations = spoken.flatMap((record): PastConversation[] => {
        const { id, project, title, asked, bytes, quietMs } = record;
        const startedIn = record.startedIn === null ? null : unixPath(record.startedIn);
        const place = folder === null ? startedIn : past.here;
        if (place === null || !isProjectOf(project, place) || placed.has(id)) {
          return [];
        }
        placed.add(id);
        const sessionId = mine(userId, id);
        const session = sessionId === null || folder === null ? null : sessions.get(userId, sessionId);
        const away = session !== null && session.cwd !== folder && elsewhere(session, grantId, place);
        return [
          {
            id,
            title: oneLine(title),
            asked: oneLine(asked),
            folder: place,
            startedIn: startedIn === place ? null : startedIn,
            bytes,
            at: now() - quietMs,
            sessionId,
            elsewhere: away ? session.cwd : null,
          },
        ];
      });
      return {
        conversations,
        older: Math.max(0, past.total - past.records.length),
        lost: new Set(spoken.flatMap(({ id }) => (placed.has(id) ? [] : [id]))).size,
      };
    },
    async bring(userId, grantId, folder, id, move = false) {
      const known = mine(userId, id);
      if (known !== null) {
        const session = sessions.get(userId, known);
        return move && elsewhere(session, grantId, folder) ? moved(userId, session, folder, id) : session;
      }
      if (sessions.holderOf(id) !== null) {
        throw refuse("record_taken");
      }
      const grant = sessions.grantFor(userId, grantId);
      const { lines, quietMs, title, cut } = await readWhole(fleet, grant, folder, id);
      const found = outsideOf(lines, () => false, { abandoned: quietMs >= LEFT_AFTER_MINUTES * 60_000 });
      if (found.messages === 0) {
        throw refuse(found.working ? "outside_busy" : "record_empty");
      }
      const opening = found.events.find(({ kind }) => kind === "user_input");
      return sessions.bring(userId, {
        grantId,
        cwd: folder,
        claudeSessionId: id,
        title: titleFrom(
          withoutTokens(title.trim() !== "" ? title : opening === undefined ? "" : wordsIn(opening)),
        ),
        from: found.from,
        to: found.to,
        asked: withoutTokens(found.asked ?? ""),
        said: gistLine(withoutTokens(found.said ?? "")),
        write: (sessionId, runId) => write(sessionId, runId, found, cut),
      });
    },
  };
}
