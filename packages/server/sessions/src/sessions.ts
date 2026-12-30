import { presentMore } from "@apex-hub/core-transcript";
import {
  FOLDERS_SCRIPT,
  type FolderListing,
  isFolderRequest,
  parseFolders,
  remoteCommand,
} from "@apex-hub/machine-scripts";
import {
  type ErrorDetail,
  HubError,
  INCUS_MANAGER,
  type ManyResult,
  type ModelCatalog,
  type OptionsResult,
  PROMPT_ABOVE_CHARS,
  type PromptAbove,
  type ReasonKey,
  refuse,
  type SentFile,
  type StopResult,
  type TakenBack,
} from "@apex-hub/protocol";
import { type Fleet, type Grant, machineRefusal } from "@apex-hub/server-fleet";
import type { Settings } from "@apex-hub/server-identity";
import type { EventWindow, Journal } from "@apex-hub/server-journal";
import { newId, type ServiceKey, serviceKey } from "@apex-hub/server-kernel";
import type { Projections, SessionState, StatePatch } from "@apex-hub/server-projections";
import {
  answerFor,
  type ClaudeDefaults,
  type PermissionMode,
  PICKABLE_MODES,
  type RequestReply,
  type RunOptions,
  type Runs,
  type StartInput,
  toPermissionMode,
} from "@apex-hub/server-runs";
import type { Database } from "@apex-hub/server-store";
import { z } from "zod";
import type { Place } from "./asks";
import { copyHistory, endOf, forkedLine, joined, messageOf, type Unread, wordsOf } from "./forks";
import { RESTING } from "./outside";

export interface Session {
  readonly id: string;
  readonly userId: string;
  readonly grantId: string;
  readonly spaceId: string;
  readonly machineName: string;
  readonly cwd: string;
  readonly title: string;
  readonly claudeSessionId: string;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly archived: boolean;
  readonly pinnedAt: number | null;
  readonly pinnedInFolder: boolean;
  readonly readOnly: boolean;
  readonly state: SessionState | null;
}

export interface CreateInput {
  readonly grantId: string;
  readonly cwd: string;
  readonly title?: string;
  readonly permissionMode?: PermissionMode;
  readonly model?: string | null;
  readonly effort?: string | null;
  readonly ultracode?: boolean;
  readonly accountMode?: string;
}

export type AccountCheck = (userId: string, grantId: string, mode: string) => void;

export interface FilePlanInput {
  readonly userId: string;
  readonly sessionId: string;
  readonly ids: readonly string[];
  readonly textBytes: number;
}

export interface FileDesk {
  plan(input: FilePlanInput): readonly SentFile[];
  claim(files: readonly SentFile[], opId: string): void;
}

export interface HiddenPrompt {
  readonly text: string;
  readonly uuid: string;
  readonly announced: string | null;
  readonly fits: () => boolean;
}

export interface BringInput {
  readonly grantId: string;
  readonly cwd: string;
  readonly claudeSessionId: string;
  readonly title: string;
  readonly from: number;
  readonly to: number;
  readonly asked: string;
  readonly said: string;
  readonly write: (sessionId: string, runId: string) => Promise<void>;
}

export interface Sessions {
  setAccountCheck(check: AccountCheck): void;
  setFileDesk(desk: FileDesk): void;
  create(userId: string, input: CreateInput): Session;
  fork(userId: string, sessionId: string, from: ForkInput): Promise<Forked>;
  bring(userId: string, input: BringInput): Promise<Session>;
  move(userId: string, sessionId: string, cwd: string): Promise<Session>;
  holderOf(claudeSessionId: string): { readonly id: string; readonly userId: string } | null;
  grantFor(userId: string, grantId: string): Grant;
  placeOf(userId: string, sessionId: string): Place;
  get(userId: string, sessionId: string): Session;
  peek(sessionId: string): Session | null;
  ids(): readonly string[];
  list(userId: string, archived: boolean): readonly Session[];
  send(
    userId: string,
    sessionId: string,
    text: string,
    uuid: string,
    fileIds?: readonly string[],
  ): { readonly seq: number };
  held(
    userId: string,
    sessionId: string,
    opIds: readonly string[],
  ): { readonly held: string[]; readonly gone: boolean };
  answer(userId: string, sessionId: string, requestId: string, reply: RequestReply): Promise<void>;
  takeBack(userId: string, sessionId: string, messageId?: string): Promise<TakenBack>;
  sendNow(userId: string, sessionId: string, messageId: string): Promise<void>;
  interrupt(userId: string, sessionId: string): Promise<StopResult>;
  stopTask(userId: string, sessionId: string, taskId: string): Promise<void>;
  stop(userId: string, sessionId: string): Promise<StopResult>;
  resumeHidden(sessionId: string, prompt: HiddenPrompt): Promise<"sent" | "later" | "over">;
  setOptions(
    userId: string,
    sessionId: string,
    options: RunOptions,
  ): Promise<Session & Pick<OptionsResult, "later">>;
  rename(userId: string, sessionId: string, title: string): Session;
  named(sessionId: string, title: string): void;
  read(userId: string, sessionId: string, seq?: number): Session;
  unread(userId: string, sessionId: string): Session;
  readAll(userId: string, sessionIds?: readonly string[]): { readonly count: number };
  archive(userId: string, sessionId: string, archived: boolean): Promise<Session>;
  archiveMany(userId: string, sessionIds: readonly string[], archived: boolean): Promise<ManyResult>;
  pin(userId: string, sessionId: string, pinned: boolean, inFolder: boolean): Session;
  remove(userId: string, sessionId: string): Promise<void>;
  removeArchived(userId: string, sessionIds: readonly string[]): Promise<ManyResult>;
  hasCopies(sessionId: string): boolean;
  isShown(sessionId: string, opId: string): boolean;
  dropUnfinished(): void;
  window(
    userId: string,
    sessionId: string,
    before: number | undefined,
    limit: number,
  ): EventWindow | Promise<EventWindow>;
  after(userId: string, sessionId: string, after: number, limit: number): Promise<EventWindow>;
  promptAbove(userId: string, sessionId: string, before: number): Promise<PromptAbove>;
  models(userId: string, sessionId: string): Promise<ModelCatalog>;
  folders(userId: string, grantId: string, path: string): Promise<FolderListing>;
  ofGrant(grantId: string): readonly Session[];
  machineBack(grantId: string): readonly string[];
  ofUser(userId: string): readonly Session[];
  markReadOnly(grantId: string): void;
  purge(sessionId: string): Promise<void>;
}

export interface ForkInput {
  readonly messageId?: string | undefined;
  readonly after?: number | undefined;
  readonly title: string;
}

export interface Forked {
  readonly session: Session;
  readonly text: string | null;
}

export const SESSIONS: ServiceKey<Sessions> = serviceKey<Sessions>("sessions", "api");

const TITLE_LIMIT = 80;
const LANES = 6;
const DEFAULT_MODEL = "default";
const FOLDERS_WAIT_MS = 10_000;
const PROMPT_TRIES = 8;

interface Row {
  readonly id: string;
  readonly user_id: string;
  readonly grant_id: string;
  readonly space_id: string;
  readonly machine_name: string;
  readonly cwd: string;
  readonly title: string;
  readonly claude_session_id: string;
  readonly created_at: number;
  readonly updated_at: number;
  readonly archived_at: number | null;
  readonly pinned_at: number | null;
  readonly pinned_in_folder: number;
  readonly read_only: number;
}

const SourcesSchema = z.array(z.object({ session: z.string(), claude: z.string().nullable() }));
type Sources = z.infer<typeof SourcesSchema>;
const PointsSchema = z.array(z.string());

interface CopyRow {
  readonly sources: string;
  readonly points: string;
}

export interface SessionsDeps {
  readonly db: Database;
  readonly fleet: Fleet;
  readonly journal: Journal;
  readonly projections: Projections;
  readonly runs: Runs;
  readonly choices: Pick<Settings, "get" | "last" | "remember">;
  readonly now: () => number;
  readonly isAdmin: (userId: string) => boolean;
  readonly changed: (
    sessionId: string,
    userId: string,
    change: "created" | "updated" | "archived" | "deleted",
  ) => void;
}

const isMachineProblem = ({ problem }: ErrorDetail): boolean => /^(?:container|machine|probe)_/.test(problem);

export function titleFrom(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length <= TITLE_LIMIT ? flat : `${flat.slice(0, TITLE_LIMIT - 1)}…`;
}

export type HostBlock = "incus" | "strong" | "unknown";

export function hostBlock(fleet: Fleet, grant: Grant, admin: boolean): HostBlock | null {
  if (grant.osUser === INCUS_MANAGER) {
    return "incus";
  }
  if (grant.incus !== null && fleet.carriesContainers(grant.machineId)) {
    return "incus";
  }
  if (admin || grant.power === "plain" || !fleet.hostsContainers(grant.machineId)) {
    return null;
  }
  return grant.power === null ? "unknown" : "strong";
}

const BLOCK_REASONS = {
  incus: "runs_incus",
  strong: "can_be_root",
  unknown: "user_unchecked",
} as const satisfies Readonly<Record<HostBlock, ReasonKey>>;

export function refuseBlocked(grant: Grant, block: HostBlock): HubError {
  return refuse(BLOCK_REASONS[block], { user: grant.osUser, machine: grant.machineName });
}

export function createSessions(deps: SessionsDeps): Sessions {
  const { db, fleet, journal, projections, runs, choices } = deps;
  const withWords = async (sessionId: string, { opIds, ...about }: StopResult): Promise<StopResult> => {
    const rows = await Promise.all(
      opIds.map(async (opId) => {
        const seq = journal.seqOf(sessionId, opId);
        return seq === null ? [] : await journal.after(sessionId, seq - 1, 1);
      }),
    );
    const said = rows.flat().filter(({ kind, visible }) => kind === "user_input" && visible);
    const text = said
      .map(({ payload }) => wordsOf(payload))
      .filter((words) => words.trim() !== "")
      .join("\n\n");
    return {
      ...about,
      opIds: said.flatMap(({ opId }) => (opId === null ? [] : [opId])),
      ...(text === "" ? {} : { text }),
    };
  };
  const requireOpen = (grant: Grant): void => {
    const block = hostBlock(fleet, grant, deps.isAdmin(grant.userId));
    if (block !== null) {
      throw refuseBlocked(grant, block);
    }
  };
  const select =
    "SELECT s.id, s.user_id, s.grant_id, m.space_id, coalesce(m.removed_name, m.name) AS machine_name, s.cwd, s.title, s.claude_session_id, s.created_at, s.updated_at, s.archived_at, s.pinned_at, s.pinned_in_folder, s.read_only FROM sessions s JOIN grants g ON g.id = s.grant_id JOIN machines m ON m.id = g.machine_id";
  const byId = db.query<Row, [string]>(`${select} WHERE s.id = ?`);
  const byUser = db.query<Row, [string, number]>(
    `${select} WHERE s.user_id = ? AND (s.archived_at IS NOT NULL) = ? ORDER BY s.updated_at DESC, s.id DESC`,
  );
  const insert = db.query<unknown, [string, string, string, string, string, string, number, number]>(
    "INSERT INTO sessions (id, user_id, grant_id, cwd, title, claude_session_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
  );
  const copyOf = db.query<CopyRow, [string]>(
    "SELECT sources, points FROM session_copies WHERE session_id = ?",
  );
  const beginCopy = db.query<unknown, [string, string, string]>(
    "INSERT INTO session_copies (session_id, sources, points) VALUES (?, ?, ?)",
  );
  const endCopy = db.query<unknown, [string]>("UPDATE session_copies SET finished = 1 WHERE session_id = ?");
  const dropCopy = db.query<unknown, [string]>("DELETE FROM session_copies WHERE session_id = ?");
  const unfinished = db.query<{ session_id: string }, []>(
    "SELECT session_id FROM session_copies WHERE finished = 0",
  );
  const copiesOf = db.query<{ id: string }, [string]>(
    "SELECT s.id FROM session_copies c JOIN sessions s ON s.id = c.session_id, json_each(c.sources) j WHERE json_extract(j.value, '$.session') = ?",
  );
  const byRecord = db.query<{ id: string; userId: string }, [string]>(
    "SELECT id, user_id AS userId FROM sessions WHERE claude_session_id = ?",
  );
  const touch = db.query<unknown, [number, string]>("UPDATE sessions SET updated_at = ? WHERE id = ?");
  const renew = db.query<unknown, [string, string]>("UPDATE sessions SET claude_session_id = ? WHERE id = ?");
  const setTitle = db.query<unknown, [string, number, string]>(
    "UPDATE sessions SET title = ?, updated_at = ? WHERE id = ?",
  );
  const setFolder = db.query<unknown, [string, string]>("UPDATE sessions SET cwd = ? WHERE id = ?");
  const setArchived = db.query<unknown, [number | null, string]>(
    "UPDATE sessions SET archived_at = ? WHERE id = ?",
  );
  const setPinned = db.query<unknown, [number | null, number, string]>(
    "UPDATE sessions SET pinned_at = ?, pinned_in_folder = ? WHERE id = ?",
  );
  const allIds = db.query<{ id: string }, []>("SELECT id FROM sessions ORDER BY updated_at DESC");
  const remove = db.query<unknown, [string]>("DELETE FROM sessions WHERE id = ?");
  const byGrant = db.query<Row, [string]>(`${select} WHERE s.grant_id = ? ORDER BY s.id`);
  const byOwner = db.query<Row, [string]>(`${select} WHERE s.user_id = ? ORDER BY s.id`);
  const lockGrant = db.query<unknown, [string]>("UPDATE sessions SET read_only = 1 WHERE grant_id = ?");

  const view = (row: Row): Session => ({
    id: row.id,
    userId: row.user_id,
    grantId: row.grant_id,
    spaceId: row.space_id,
    machineName: row.machine_name,
    cwd: row.cwd,
    title: row.title,
    claudeSessionId: row.claude_session_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    archived: row.archived_at !== null,
    pinnedAt: row.pinned_at,
    pinnedInFolder: row.pinned_in_folder === 1,
    readOnly: row.read_only === 1,
    state: projections.get(row.id),
  });

  const own = (userId: string, sessionId: string): Row => {
    const row = byId.get(sessionId);
    if (row === null || row.user_id !== userId) {
      throw refuse("session_gone");
    }
    return row;
  };

  const writable = (row: Row): void => {
    if (row.read_only === 1) {
      throw refuse("session_read_only");
    }
  };
  const steerable = (row: Row): void => {
    writable(row);
    const grant = fleet.grant(row.grant_id);
    if (grant !== null && barred(row)) {
      requireOpen(grant);
    }
  };
  const barred = (row: Row): boolean => {
    const grant = fleet.grant(row.grant_id);
    if (grant === null || grant.removedAt !== null) {
      return true;
    }
    const block = hostBlock(fleet, grant, deps.isAdmin(grant.userId));
    return block === "incus" || block === "strong";
  };

  const grantFor = (userId: string, grantId: string): Grant => {
    const grant = fleet.grant(grantId);
    if (grant === null || grant.userId !== userId || grant.removedAt !== null) {
      throw refuse("access_gone");
    }
    requireOpen(grant);
    return grant;
  };

  const chosenLast = (userId: string) => {
    const { model, effort, ultracode, permissionMode } = choices.last(userId);
    return {
      model,
      effort,
      ultracode: ultracode ?? false,
      permissionMode: PICKABLE_MODES.find((mode) => mode === permissionMode) ?? ("default" as const),
    };
  };

  const sourcesOf = (copy: CopyRow | null): Sources =>
    copy === null ? [] : SourcesSchema.parse(JSON.parse(copy.sources));

  const historyFor = (sessionId: string): Pick<StartInput, "history"> => {
    const copy = copyOf.get(sessionId);
    return copy === null
      ? {}
      : {
          history: {
            transcripts: sourcesOf(copy).flatMap(({ claude }) => claude ?? []),
            points: PointsSchema.parse(JSON.parse(copy.points)),
          },
        };
  };

  const startInput = (row: Row): StartInput => {
    const state = projections.get(row.id);
    const resume = runs.claudeKnows(row.id);
    return {
      sessionId: row.id,
      grantId: row.grant_id,
      cwd: row.cwd,
      claudeSessionId: row.claude_session_id,
      resume,
      ...(resume ? {} : historyFor(row.id)),
      permissionMode: toPermissionMode(state?.permissionMode),
      model: state?.model ?? null,
      effort: state?.effort ?? null,
      ultracode: state?.ultracode === true,
      ideas: choices.get(row.user_id).ideas === "on",
    };
  };

  const erase = async (sessionId: string, userId: string): Promise<void> => {
    await runs.forget(sessionId);
    db.transaction(() => {
      journal.deleteSession(sessionId);
      projections.remove(sessionId);
      dropCopy.run(sessionId);
      remove.run(sessionId);
    })();
    deps.changed(sessionId, userId, "deleted");
  };

  const archive = async (userId: string, sessionId: string, archived: boolean): Promise<Session> => {
    own(userId, sessionId);
    if (archived) {
      const { unreached } = await runs.stop(sessionId, "stopped");
      if (unreached !== undefined) {
        throw new HubError("machine_offline", "claude may still run on this machine", true, unreached);
      }
    }
    setArchived.run(archived ? deps.now() : null, sessionId);
    deps.changed(sessionId, userId, "archived");
    return view(own(userId, sessionId));
  };

  const ownOnes = (userId: string, sessionIds: readonly string[], archived: boolean): string[] =>
    [...new Set(sessionIds)].filter((id) => {
      const row = byId.get(id);
      return row !== null && row.user_id === userId && (row.archived_at !== null) === archived;
    });

  const each = async (
    sessionIds: readonly string[],
    work: (sessionId: string) => Promise<unknown>,
  ): Promise<ManyResult> => {
    const left = [...sessionIds];
    const done: string[] = [];
    let problem: ErrorDetail | undefined;
    const lane = async (): Promise<void> => {
      for (let id = left.shift(); id !== undefined; id = left.shift()) {
        try {
          await work(id);
          done.push(id);
        } catch (error) {
          problem ??=
            error instanceof HubError ? (error.detail ?? { problem: error.code }) : { problem: "internal" };
        }
      }
    };
    await Promise.all(Array.from({ length: LANES }, lane));
    return { done, ...(problem === undefined ? {} : { problem }) };
  };

  let accountCheck: AccountCheck | null = null;
  let fileDesk: FileDesk | null = null;

  const lacking = (state: SessionState, known: ClaudeDefaults): StatePatch => {
    const offered = (model: string) =>
      known.models.find((choice) => choice.value === model || choice.resolved === model);
    const lost = state.model !== null && known.models.length > 0 && offered(state.model) === undefined;
    const levels = offered((lost ? null : state.model) ?? DEFAULT_MODEL)?.efforts ?? [];
    return {
      ...(lost ? { model: null, appliedModel: null } : {}),
      ...(state.effort !== null && levels.length > 0 && !levels.includes(state.effort)
        ? { effort: null, appliedEffort: null }
        : {}),
      ...(state.ultracode && known.ultracodeAvailable === false ? { ultracode: false } : {}),
    };
  };

  const seed = (sessionId: string, known: ClaudeDefaults | null): boolean => {
    const stored = projections.get(sessionId);
    if (known === null || stored === null) {
      return false;
    }
    const fresh = !runs.isLive(sessionId) && !runs.claudeKnows(sessionId);
    const dropped = fresh ? lacking(stored, known) : {};
    const state = { ...stored, ...dropped };
    const patch = {
      ...dropped,
      ...(state.model === null && state.appliedModel === null && known.model !== null
        ? { appliedModel: known.model }
        : {}),
      ...(state.model === null &&
      state.effort === null &&
      state.appliedEffort === null &&
      known.effort !== null
        ? { appliedEffort: known.effort }
        : {}),
      ...(state.ultracodeAvailable === null && known.ultracodeAvailable !== null
        ? { ultracodeAvailable: known.ultracodeAvailable }
        : {}),
    };
    if (Object.keys(patch).length === 0) {
      return false;
    }
    projections.patch(sessionId, patch);
    return true;
  };

  const answering = new Map<string, Promise<void>>();

  const remember = (userId: string, chosen: RunOptions): void => {
    const { model, effort, ultracode, permissionMode } = chosen;
    choices.remember(userId, { model, effort, ultracode, permissionMode });
  };

  runs.setModeWatcher((sessionId, permissionMode) => {
    const row = byId.get(sessionId);
    if (row !== null) {
      remember(row.user_id, { permissionMode });
    }
  });
  runs.setRenewer((sessionId) => {
    renew.run(crypto.randomUUID(), sessionId);
  });
  runs.setStartInput((sessionId) => {
    const row = byId.get(sessionId);
    return row === null || row.archived_at !== null || row.read_only === 1 || barred(row)
      ? null
      : startInput(row);
  });

  return {
    setAccountCheck(check) {
      accountCheck = check;
    },
    setFileDesk(desk) {
      fileDesk = desk;
    },
    create(userId, input) {
      const grant = grantFor(userId, input.grantId);
      if (!input.cwd.startsWith("/") && input.cwd !== "~" && !input.cwd.startsWith("~/")) {
        throw refuse("folder_bad");
      }
      const accountMode = input.accountMode ?? "auto";
      if (accountMode !== "auto") {
        if (accountCheck === null) {
          throw new HubError("invalid", "accounts cannot be chosen on this hub");
        }
        accountCheck(userId, grant.id, accountMode);
      }
      const at = deps.now();
      const id = newId("s", at);
      const last = chosenLast(userId);
      const model = input.model === undefined ? last.model : input.model;
      const effort = input.effort === undefined ? last.effort : input.effort;
      const ultracode = input.ultracode ?? last.ultracode;
      db.transaction(() => {
        insert.run(id, userId, grant.id, input.cwd, input.title ?? "", crypto.randomUUID(), at, at);
        projections.create(id, {
          permissionMode: input.permissionMode ?? last.permissionMode,
          model,
          effort,
          appliedModel: null,
          appliedEffort: null,
          ultracodeAvailable: null,
        });
        if (accountMode !== "auto" || ultracode) {
          projections.patch(id, { accountMode, ultracode });
        }
        remember(userId, input);
      })();
      seed(id, runs.storedCatalog(id));
      const problem = fleet.problemOf(grant.id);
      if (problem !== null && isMachineProblem(problem)) {
        projections.setProblem(id, problem);
      }
      deps.changed(id, userId, "created");
      return view(own(userId, id));
    },
    placeOf(userId, sessionId) {
      const row = own(userId, sessionId);
      steerable(row);
      const grant = fleet.grant(row.grant_id);
      if (grant === null) {
        throw refuse("access_gone");
      }
      return { id: row.id, cwd: row.cwd, grant };
    },
    async fork(userId, sessionId, { messageId, after, title }) {
      const row = own(userId, sessionId);
      steerable(row);
      const seq = messageId === undefined ? null : journal.seqOf(sessionId, messageId);
      if (messageId !== undefined && seq === null) {
        throw refuse("message_gone");
      }
      const newest = journal.head(sessionId);
      const last = seq === null ? Math.min(after ?? newest, newest) : seq - 1;
      const sources: Sources = [
        { session: row.id, claude: runs.claudeKnows(row.id) ? row.claude_session_id : null },
        ...sourcesOf(copyOf.get(row.id)),
      ];
      const end = await endOf(journal, sessionId, last);
      if (end === null || sources.every(({ claude }) => claude === null)) {
        throw refuse("nothing_to_fork");
      }
      const chosen = seq === null ? [] : await journal.after(sessionId, seq - 1, 1);
      const state = projections.get(sessionId);
      const at = deps.now();
      const id = newId("s", at);
      beginCopy.run(id, JSON.stringify(sources), JSON.stringify(end.points));
      let back: readonly Unread[];
      try {
        const history = await copyHistory(journal, sessionId, id, end, last);
        back = [...history.unread, ...chosen.map(({ payload }) => messageOf(payload))];
        journal.append(id, [
          forkedLine(
            sessionId,
            row.title,
            back.some(({ files }) => files),
          ),
        ]);
        const head = journal.head(id);
        db.transaction(() => {
          steerable(own(userId, sessionId));
          insert.run(id, userId, row.grant_id, row.cwd, title, crypto.randomUUID(), at, at);
          endCopy.run(id);
          projections.create(id, {
            permissionMode: state?.permissionMode ?? "default",
            model: state?.model ?? null,
            effort: state?.effort ?? null,
          });
          projections.patch(id, {
            accountMode: state?.accountMode ?? "auto",
            ultracode: state?.ultracode === true,
            fileMode: state?.fileMode ?? null,
            headSeq: head,
            contentSeq: head,
            readSeq: head,
            asked: history.asked,
            said: history.said,
          });
        })();
      } catch (error) {
        journal.deleteSession(id);
        dropCopy.run(id);
        throw error;
      }
      seed(id, runs.storedCatalog(id));
      deps.changed(id, userId, "created");
      return { session: view(own(userId, id)), text: joined(back) };
    },
    async bring(userId, { grantId, cwd, claudeSessionId, title, from, to, asked, said, write }) {
      const at = deps.now();
      const id = newId("s", at);
      const runId = newId("r", at);
      beginCopy.run(id, "[]", "[]");
      try {
        await write(id, runId);
        const head = journal.head(id);
        const { ultracode, ...chosen } = chosenLast(userId);
        db.transaction(() => {
          grantFor(userId, grantId);
          if (byRecord.get(claudeSessionId) !== null) {
            throw refuse("record_taken");
          }
          insert.run(id, userId, grantId, cwd, title, claudeSessionId, from, to);
          runs.adopt({ id: runId, sessionId: id, grantId, cwd, claudeSessionId });
          dropCopy.run(id);
          projections.create(id, chosen);
          projections.patch(id, {
            ultracode,
            headSeq: head,
            contentSeq: head,
            readSeq: head,
            lastActivityAt: to,
            asked,
            said,
          });
        })();
      } catch (error) {
        journal.deleteSession(id);
        dropCopy.run(id);
        throw error;
      }
      seed(id, runs.storedCatalog(id));
      deps.changed(id, userId, "created");
      return view(own(userId, id));
    },
    async move(userId, sessionId, cwd) {
      const rests = (): boolean =>
        RESTING.has(projections.statusOf(sessionId)) && projections.get(sessionId)?.looping !== true;
      const movable = (): Row => {
        const row = own(userId, sessionId);
        steerable(row);
        if (row.archived_at !== null) {
          throw refuse("session_archived");
        }
        if (!rests()) {
          throw refuse("outside_busy");
        }
        return row;
      };
      if (movable().cwd === cwd) {
        return view(own(userId, sessionId));
      }
      if (!(await runs.letRest(sessionId))) {
        throw refuse("outside_busy");
      }
      movable();
      setFolder.run(cwd, sessionId);
      deps.changed(sessionId, userId, "updated");
      return view(own(userId, sessionId));
    },
    holderOf: (claudeSessionId) => byRecord.get(claudeSessionId),
    grantFor,
    hasCopies: (sessionId) => copiesOf.get(sessionId) !== null,
    isShown: (sessionId, opId) => copiesOf.all(sessionId).some(({ id }) => journal.seqOf(id, opId) !== null),
    dropUnfinished() {
      for (const { session_id } of unfinished.all()) {
        journal.deleteSession(session_id);
        dropCopy.run(session_id);
      }
    },
    get(userId, sessionId) {
      return view(own(userId, sessionId));
    },
    peek(sessionId) {
      const row = byId.get(sessionId);
      return row === null ? null : view(row);
    },
    ids() {
      return allIds.all().map(({ id }) => id);
    },
    list(userId, archived) {
      return byUser.all(userId, archived ? 1 : 0).map(view);
    },
    send(userId, sessionId, text, uuid, fileIds = []) {
      const row = own(userId, sessionId);
      const held = journal.seqOf(sessionId, uuid);
      if (held !== null) {
        if (row.archived_at === null && row.read_only !== 1) {
          runs.deliver(sessionId);
        }
        return { seq: held };
      }
      writable(row);
      const grant = fleet.grant(row.grant_id);
      if (grant !== null) {
        requireOpen(grant);
      }
      if (row.archived_at !== null) {
        throw refuse("session_archived");
      }
      if (text === "" && fileIds.length === 0) {
        throw new HubError("invalid", "a message needs text or a file");
      }
      const desk = fileDesk;
      if (desk === null && fileIds.length > 0) {
        throw new HubError("invalid", "files cannot be sent on this hub");
      }
      const files =
        desk === null || fileIds.length === 0
          ? []
          : desk.plan({
              userId,
              sessionId,
              ids: fileIds,
              textBytes: Buffer.byteLength(JSON.stringify(text)),
            });
      const accepted = runs.accept({
        sessionId,
        claudeSessionId: row.claude_session_id,
        text,
        uuid,
        ...(files.length === 0 ? {} : { files }),
        within: () => {
          const at = deps.now();
          if (files.length > 0) {
            desk?.claim(files, uuid);
          }
          if (row.title === "") {
            setTitle.run(titleFrom(text) || titleFrom(files[0]?.name ?? ""), at, sessionId);
          } else {
            touch.run(at, sessionId);
          }
          projections.patch(sessionId, { asked: text });
        },
      });
      if (accepted.fresh) {
        deps.changed(sessionId, userId, "updated");
      }
      runs.deliver(sessionId);
      return { seq: accepted.seq };
    },
    held(userId, sessionId, opIds) {
      const row = byId.get(sessionId);
      if (row === null || row.user_id !== userId) {
        return { held: [], gone: true };
      }
      return { held: opIds.filter((opId) => journal.seqOf(sessionId, opId) !== null), gone: false };
    },
    async answer(userId, sessionId, requestId, reply) {
      steerable(own(userId, sessionId));
      const slot = `${sessionId} ${requestId}`;
      for (let other = answering.get(slot); other !== undefined; other = answering.get(slot)) {
        await other.catch(() => undefined);
      }
      const request = projections.get(sessionId)?.pending.find((entry) => entry.requestId === requestId);
      if (request === undefined) {
        throw refuse("already_answered");
      }
      const job = runs.answer(
        sessionId,
        requestId,
        answerFor(
          request.toolName,
          reply,
          () => runs.requestInput(sessionId, requestId),
          () => runs.offeredUpdates(sessionId, requestId),
        ),
      );
      answering.set(slot, job);
      try {
        await job;
      } finally {
        answering.delete(slot);
      }
    },
    async takeBack(userId, sessionId, messageId) {
      own(userId, sessionId);
      return withWords(
        sessionId,
        messageId === undefined ? runs.takeBack(sessionId) : await runs.takeOneBack(sessionId, messageId),
      );
    },
    async sendNow(userId, sessionId, messageId) {
      writable(own(userId, sessionId));
      if (projections.statusOf(sessionId) === "waiting_answer") {
        throw refuse("answer_first");
      }
      await runs.sendNow(sessionId, messageId);
    },
    async interrupt(userId, sessionId) {
      writable(own(userId, sessionId));
      return withWords(sessionId, await runs.interrupt(sessionId));
    },
    async stopTask(userId, sessionId, taskId) {
      writable(own(userId, sessionId));
      if (!projections.get(sessionId)?.tasks.some((task) => task.taskId === taskId)) {
        throw refuse("task_over");
      }
      await runs.stopTask(sessionId, taskId);
    },
    async resumeHidden(sessionId, { text, uuid, announced, fits }) {
      const row = byId.get(sessionId);
      if (row === null || row.archived_at !== null || row.read_only === 1) {
        return "over";
      }
      const stops = runs.stopCount(sessionId);
      await runs.ensure(startInput(row), { force: true, ...(announced === null ? {} : { announced }) });
      if (runs.stopCount(sessionId) !== stops) {
        return "over";
      }
      if (runs.isLinked(sessionId) && !fits()) {
        return "later";
      }
      await runs.send(sessionId, text, uuid, true);
      deps.changed(sessionId, row.user_id, "updated");
      return "sent";
    },
    async stop(userId, sessionId) {
      own(userId, sessionId);
      return withWords(sessionId, await runs.stop(sessionId, "stopped"));
    },
    async setOptions(userId, sessionId, options) {
      steerable(own(userId, sessionId));
      const { permissionMode, ...others } = options;
      remember(userId, runs.isLive(sessionId) ? others : options);
      const later = await runs.configure(sessionId, options);
      deps.changed(sessionId, userId, "updated");
      return { ...view(own(userId, sessionId)), ...(later === null ? {} : { later }) };
    },
    rename(userId, sessionId, title) {
      own(userId, sessionId);
      setTitle.run(titleFrom(title), deps.now(), sessionId);
      deps.changed(sessionId, userId, "updated");
      return view(own(userId, sessionId));
    },
    named(sessionId, title) {
      const row = byId.get(sessionId);
      const name = titleFrom(title);
      if (row !== null && name !== "" && name !== row.title) {
        setTitle.run(name, deps.now(), sessionId);
        deps.changed(sessionId, row.user_id, "updated");
      }
    },
    read(userId, sessionId, seq) {
      own(userId, sessionId);
      if (projections.read(sessionId, seq)) {
        deps.changed(sessionId, userId, "updated");
      }
      return view(own(userId, sessionId));
    },
    unread(userId, sessionId) {
      own(userId, sessionId);
      if (projections.unread(sessionId)) {
        deps.changed(sessionId, userId, "updated");
      }
      return view(own(userId, sessionId));
    },
    readAll(userId, sessionIds) {
      const wanted = sessionIds === undefined ? null : new Set(sessionIds);
      const changed = db.transaction(() =>
        byUser.all(userId, 0).filter(({ id }) => wanted?.has(id) !== false && projections.read(id)),
      )();
      for (const { id } of changed) {
        deps.changed(id, userId, "updated");
      }
      return { count: changed.length };
    },
    archive,
    archiveMany(userId, sessionIds, archived) {
      const wanted = ownOnes(userId, sessionIds, !archived);
      return each(wanted, (id) => archive(userId, id, archived));
    },
    pin(userId, sessionId, pinned, inFolder) {
      const { pinned_at: at, pinned_in_folder: place } = own(userId, sessionId);
      const wanted = pinned && inFolder ? 1 : 0;
      if ((at !== null) !== pinned || place !== wanted) {
        setPinned.run(pinned ? (at ?? deps.now()) : null, wanted, sessionId);
        deps.changed(sessionId, userId, "updated");
      }
      return view(own(userId, sessionId));
    },
    async remove(userId, sessionId) {
      own(userId, sessionId);
      await erase(sessionId, userId);
    },
    removeArchived(userId, sessionIds) {
      return each(ownOnes(userId, sessionIds, true), async (id) => {
        if (byId.get(id)?.archived_at != null) {
          await erase(id, userId);
        }
      });
    },
    machineBack(grantId) {
      return byGrant.all(grantId).flatMap(({ id }) => {
        const state = projections.get(id);
        const idle = state !== null && state.status !== "offline" && !projections.isWaiting(id);
        return idle &&
          state.problem !== undefined &&
          isMachineProblem(state.problem) &&
          projections.setProblem(id, null)
          ? [id]
          : [];
      });
    },
    ofGrant(grantId) {
      return byGrant.all(grantId).map(view);
    },
    ofUser(userId) {
      return byOwner.all(userId).map(view);
    },
    markReadOnly(grantId) {
      const touched = byGrant.all(grantId);
      lockGrant.run(grantId);
      for (const row of touched) {
        deps.changed(row.id, row.user_id, "updated");
      }
    },
    async purge(sessionId) {
      const row = byId.get(sessionId);
      if (row === null) {
        return;
      }
      await erase(sessionId, row.user_id);
    },
    async folders(userId, grantId, path) {
      const grant = grantFor(userId, grantId);
      if (!isFolderRequest(path)) {
        throw refuse("folder_bad");
      }
      let stdout: string;
      try {
        const result = await fleet.transportFor(grantId).exec(remoteCommand(FOLDERS_SCRIPT, [path]), {
          timeoutMs: FOLDERS_WAIT_MS,
          maxOutputBytes: 1024 * 1024,
        });
        stdout = result.stdout;
      } catch (error) {
        throw machineRefusal(error, { machine: grant.machineName, user: grant.osUser });
      }
      const listing = parseFolders(stdout);
      if (listing === null) {
        throw refuse("no_folder_list");
      }
      return listing;
    },
    async models(userId, sessionId) {
      const row = own(userId, sessionId);
      const known = await runs.catalog(sessionId);
      if (seed(sessionId, known)) {
        deps.changed(sessionId, row.user_id, "updated");
      }
      return { models: [...(known?.models ?? [])] };
    },
    window(userId, sessionId, before, limit) {
      own(userId, sessionId);
      return journal.window(sessionId, before === undefined ? { limit } : { before, limit });
    },
    async after(userId, sessionId, after, limit) {
      own(userId, sessionId);
      return { items: await journal.after(sessionId, after, limit), olderSeq: after < 1 ? null : after + 1 };
    },
    async promptAbove(userId, sessionId, before) {
      own(userId, sessionId);
      let at = before;
      for (let tries = 0; tries < PROMPT_TRIES; tries++) {
        const found = await journal.prompt(sessionId, at);
        if (found === null) {
          return null;
        }
        const { rows, inLine } = presentMore(null, [found, ...(await journal.marks(sessionId, found.seq))]);
        const [row] = rows;
        if (row?.type === "user" && row.state === undefined && !inLine.has(found.opId ?? "")) {
          const text = row.text === "" ? (row.files ?? []).map(({ name }) => name).join(", ") : row.text;
          return { seq: found.seq, text: text.slice(0, PROMPT_ABOVE_CHARS) };
        }
        at = found.seq;
      }
      return null;
    },
  };
}
