import { basename } from "node:path/posix";
import {
  ENTRIES_SCRIPT,
  matchingEntries,
  PATCH_SCRIPT,
  parseEntries,
  parsePatch,
  parseRepos,
  parseWorktree,
  REPOS_SCRIPT,
  remoteCommand,
  repoName,
  splitQuery,
  WORKTREE_SCRIPT,
  worktreePath,
  worktreeRefusal,
} from "@apex-hub/machine-scripts";
import {
  type FileMatches,
  type FilePatch,
  HubError,
  type McpList,
  type McpSignIn,
  type Rewind,
  refuse,
  type TaskOutput,
  type Workspace,
} from "@apex-hub/protocol";
import { type Fleet, type Grant, machineRefusal, ranOut } from "@apex-hub/server-fleet";
import type { Projections } from "@apex-hub/server-projections";
import {
  callbackAddress,
  fileMatchesOf,
  mcpErrorOf,
  mcpServersOf,
  mentionQuery,
  type Runs,
  rewindOf,
  signInUrlOf,
  taskOutputOf,
} from "@apex-hub/server-runs";
import { readWorkspace } from "./workspace";

export interface Place {
  readonly id: string;
  readonly cwd: string;
  readonly grant: Grant;
}

export interface AskedPatch {
  readonly repo: string;
  readonly path: string;
  readonly from: string | null;
  readonly whole: boolean;
}

export interface Asks {
  mcp(place: Place): Promise<McpList>;
  mcpReconnect(place: Place, server: string): Promise<McpList>;
  mcpToggle(place: Place, server: string, on: boolean): Promise<McpList>;
  mcpSignIn(place: Place, server: string): Promise<McpSignIn>;
  mcpSignInDone(place: Place, server: string, address: string): Promise<McpList>;
  files(place: Place, query: string): Promise<FileMatches>;
  taskOutput(place: Place, taskId: string): Promise<TaskOutput>;
  toBackground(place: Place, toolUseId: string): Promise<void>;
  rewindPreview(place: Place, messageId: string): Promise<Rewind>;
  rewind(place: Place, messageId: string, mark: string): Promise<Rewind>;
  worktree(place: Place): Promise<Workspace>;
  patch(place: Place, asked: AskedPatch): Promise<FilePatch>;
}

export interface AsksDeps {
  readonly runs: Pick<Runs, "question" | "note" | "sawServers">;
  readonly fleet: Pick<Fleet, "transportFor">;
  readonly projections: Pick<Projections, "statusOf">;
}

const LIST_WAIT_MS = 10_000;
const SERVER_WAIT_MS = 40_000;
const FILES_WAIT_MS = 2000;
const INDEX_WAIT_MS = 250;
const REWIND_WAIT_MS = 20_000;
const SCRIPT_WAIT_MS = 20_000;
const LIST_CHANGES_WAIT_MS = 60_000;
const PATCH_WAIT_MS = 45_000;
const SCRIPT_BYTES = 2 * 1024 * 1024;
const WHOLE_FILE = "1000000";
const NO_REPOS = { names: [], more: 0 };
const WORKING: ReadonlySet<string | null> = new Set(["busy", "starting", "waiting_answer"]);
const NOT_KEEPING = /rewind\w* is not enabled/i;

const inRepo = (place: Place, repo: string): Place =>
  repo === "" ? place : { ...place, cwd: `${place.cwd.replace(/\/+$/, "")}/${repo}` };
const saidNo = (error: unknown): error is HubError =>
  error instanceof HubError && error.detail?.problem === "claude_said_no";
const countIn = (body: object, name: string): number => {
  const value: unknown = Reflect.get(body, name);
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : 0;
};
const filesIn = (view: Rewind | null): number => (view === null ? 0 : view.files.length + view.more);
const serverWords = (error: HubError): string => mcpErrorOf(error.detail?.params?.detail) ?? "?";
const isAway = (error: unknown): boolean =>
  error instanceof HubError && error.detail?.problem === "claude_at_rest";
const noAnswer = (error: unknown): boolean =>
  error instanceof HubError && error.detail?.problem === "claude_no_answer";

export function createAsks({ runs, fleet, projections }: AsksDeps): Asks {
  const list = async ({ id }: Place): Promise<McpList> => {
    const servers = mcpServersOf(await runs.question(id, { subtype: "mcp_status" }, LIST_WAIT_MS));
    runs.sawServers(id, servers);
    return { servers };
  };
  const askServer = async ({ id }: Place, request: object): Promise<object> => {
    try {
      return await runs.question(id, request, SERVER_WAIT_MS);
    } catch (error) {
      throw saidNo(error) ? refuse("claude_said_no", { detail: serverWords(error) }) : error;
    }
  };
  const tryServer = async (place: Place, request: object): Promise<McpList> => {
    try {
      await askServer(place, request);
    } catch (error) {
      if (!saidNo(error)) {
        throw error;
      }
    }
    return list(place);
  };
  const reconnect = (place: Place, serverName: string): Promise<McpList> =>
    tryServer(place, { subtype: "mcp_reconnect", serverName });
  const onMachine = async (
    { grant }: Place,
    script: string,
    args: readonly string[],
    timeoutMs = SCRIPT_WAIT_MS,
    tooSlow?: HubError,
  ): Promise<string> => {
    let started = false;
    try {
      const { stdout, lost } = await fleet.transportFor(grant.id).exec(remoteCommand(script, args), {
        timeoutMs,
        maxOutputBytes: SCRIPT_BYTES,
        onStart: () => {
          started = true;
        },
      });
      if (lost) {
        throw refuse("machine_lost", { machine: grant.machineName });
      }
      return stdout;
    } catch (error) {
      throw started && tooSlow !== undefined && ranOut(error)
        ? tooSlow
        : machineRefusal(error, { machine: grant.machineName, user: grant.osUser });
    }
  };
  const withGit = (place: Place, script: string, args: readonly string[], ms: number): Promise<string> => {
    const tooSlow = refuse("git_slow", { machine: place.grant.machineName });
    return onMachine(place, script, [place.cwd, ...args], ms, tooSlow);
  };
  const noChanges = ({ cwd: folder, grant }: Place, stdout: string): HubError => {
    const { machineName: machine, osUser: user } = grant;
    switch (worktreeRefusal(stdout)) {
      case "missing":
        return refuse("folder_gone", { folder, machine, user });
      case "owner":
        return refuse("git_owner", { folder, machine, user });
      case "slow":
        return refuse("git_slow", { machine });
      default:
        return refuse("no_worktree", { machine });
    }
  };
  const entries = async (place: Place, query: string): Promise<string[]> => {
    const parts = splitQuery(query);
    if (parts === null) {
      return [];
    }
    const found = parseEntries(await onMachine(place, ENTRIES_SCRIPT, [place.cwd, parts.folder])) ?? [];
    const paths = matchingEntries(found, parts.folder, parts.rest);
    return fileMatchesOf({ suggestions: paths.map((path) => ({ path })) });
  };
  const rewindFiles = async (id: string, messageId: string, dry: boolean): Promise<object> => {
    try {
      return await runs.question(
        id,
        { subtype: "rewind_files", user_message_id: messageId, ...(dry ? { dry_run: true } : {}) },
        REWIND_WAIT_MS,
      );
    } catch (error) {
      throw saidNo(error) && NOT_KEEPING.test(error.message) ? refuse("rewind_off") : error;
    }
  };
  const rewindAsk = async (
    { id, cwd }: Place,
    messageId: string,
    dry: boolean,
  ): Promise<{ readonly view: Rewind | null; readonly left: number; readonly unseen: number }> => {
    const body = await rewindFiles(id, messageId, dry);
    const answer = rewindOf(body, cwd);
    if (answer.kind === "none") {
      throw refuse("rewind_none");
    }
    if (answer.kind === "cannot") {
      throw NOT_KEEPING.test(answer.text)
        ? refuse("rewind_off")
        : refuse("claude_said_no", { detail: answer.text });
    }
    return {
      view: answer.kind === "can" ? answer.view : null,
      left: countIn(body, "skippedLinks"),
      unseen: countIn(body, "skippedForFailedBackup"),
    };
  };
  const atRest = ({ id }: Place): void => {
    if (WORKING.has(projections.statusOf(id))) {
      throw refuse("rewind_busy");
    }
  };
  const preview = async (place: Place, messageId: string): Promise<Rewind> => {
    atRest(place);
    const { view } = await rewindAsk(place, messageId, true);
    if (view === null) {
      throw refuse("rewind_nothing");
    }
    return view;
  };
  const takeBack = async (place: Place, messageId: string, mark: string): Promise<Rewind> => {
    const view = await preview(place, messageId);
    if (view.mark !== mark) {
      throw refuse("rewind_changed");
    }
    atRest(place);
    let left = 0;
    let unseen = 0;
    try {
      ({ left, unseen } = await rewindAsk(place, messageId, false));
    } catch (error) {
      if (!noAnswer(error)) {
        throw error;
      }
      left = filesIn((await rewindAsk(place, messageId, true)).view);
      if (left >= filesIn(view)) {
        throw error;
      }
    }
    runs.note(place.id, "rewound", {
      messageId,
      files: Math.max(0, filesIn(view) - Math.max(0, left - unseen)),
      ...(left === 0 ? {} : { left }),
    });
    return view;
  };
  const taking = new Map<string, Promise<unknown>>();

  return {
    mcp: list,
    mcpReconnect: reconnect,
    mcpToggle: (place, serverName, enabled) =>
      tryServer(place, { subtype: "mcp_toggle", serverName, enabled }),
    async mcpSignIn(place, serverName) {
      const answer = await askServer(place, { subtype: "mcp_authenticate", serverName });
      const url = signInUrlOf(answer);
      if (url === null) {
        throw refuse("mcp_no_page", { server: serverName });
      }
      return { url, paste: Reflect.get(answer, "callbackExpected") !== false };
    },
    async mcpSignInDone(place, serverName, address) {
      const callbackUrl = callbackAddress(address);
      if (callbackUrl === null) {
        throw refuse("mcp_bad_address");
      }
      await askServer(place, { subtype: "mcp_oauth_callback_url", serverName, callbackUrl });
      return reconnect(place, serverName);
    },
    async files(place, text) {
      const query = mentionQuery(text);
      if (query === null) {
        return { paths: [] };
      }
      if (projections.statusOf(place.id) === "starting") {
        return { paths: await entries(place, query) };
      }
      const suggested = async (): Promise<string[]> =>
        fileMatchesOf(await runs.question(place.id, { subtype: "file_suggestions", query }, FILES_WAIT_MS));
      try {
        const paths = await suggested();
        if (paths.length > 0 || query === "") {
          return { paths };
        }
        await Bun.sleep(INDEX_WAIT_MS);
        return { paths: await suggested() };
      } catch (error) {
        if (!isAway(error)) {
          throw error;
        }
        return { paths: await entries(place, query) };
      }
    },
    async taskOutput({ id }, taskId) {
      return taskOutputOf(await runs.question(id, { subtype: "get_task_output", task_id: taskId }));
    },
    async toBackground({ id }, toolUseId) {
      const answer = await runs.question(id, { subtype: "background_tasks", tool_use_id: toolUseId });
      if (Reflect.get(answer, "backgrounded") !== true) {
        throw refuse("task_not_moved");
      }
    },
    rewindPreview: preview,
    async rewind(place, messageId, mark) {
      const before = taking.get(place.id) ?? Promise.resolve();
      const job = before.then(() => takeBack(place, messageId, mark));
      const settled = job.catch(() => undefined);
      taking.set(place.id, settled);
      try {
        return await job;
      } finally {
        if (taking.get(place.id) === settled) {
          taking.delete(place.id);
        }
      }
    },
    worktree(place) {
      const until = Date.now() + LIST_CHANGES_WAIT_MS;
      return readWorkspace(basename(place.cwd) || place.cwd, {
        async repos() {
          return parseRepos(await withGit(place, REPOS_SCRIPT, [], SCRIPT_WAIT_MS)) ?? NO_REPOS;
        },
        async tree(name) {
          const there = inRepo(place, name);
          const left = until - Date.now();
          if (left <= 0) {
            throw refuse("git_slow", { machine: place.grant.machineName });
          }
          const stdout = await withGit(there, WORKTREE_SCRIPT, [], left);
          const view = parseWorktree(stdout);
          if (view === null) {
            throw noChanges(there, stdout);
          }
          return view;
        },
      });
    },
    async patch(place, { repo, path, from, whole }) {
      if ((repo !== "" && !repoName(repo)) || !worktreePath(path) || (from !== null && !worktreePath(from))) {
        throw refuse("path_bad");
      }
      const there = inRepo(place, repo);
      const read = async (context: string): Promise<FilePatch> => {
        const stdout = await withGit(there, PATCH_SCRIPT, [path, from ?? "", context], PATCH_WAIT_MS);
        const patch = parsePatch(stdout, path);
        if (patch === null) {
          throw noChanges(there, stdout);
        }
        return patch;
      };
      const patch = await read(whole ? WHOLE_FILE : "");
      return whole && patch.cut ? read("") : patch;
    },
  };
}
