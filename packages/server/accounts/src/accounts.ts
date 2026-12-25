import { createHash } from "node:crypto";
import { classifyLine, type LimitHit } from "@apex-hub/core-transcript";
import { SshError, type Transport } from "@apex-hub/machine-ssh";
import {
  type AuthInfo,
  cleanToken,
  type LoginFailure,
  LoginRelay,
  type LoginState,
  looksOffline,
  NO_FIGURES,
  type UsageProbe,
  Vault,
  VaultError,
  type VaultPort,
} from "@apex-hub/machine-vault";
import {
  ACCOUNT_MODE_AUTO,
  ACCOUNT_MODE_MACHINE,
  type Account,
  type AccountCopy,
  type AccountList,
  type ErrorDetail,
  HubError,
  REASONS,
  type ReasonKey,
  reasonDetail,
  reasonText,
  refuse,
} from "@apex-hub/protocol";
import { type Fleet, type Grant, machineRefusal, VeiledError } from "@apex-hub/server-fleet";
import type { Journal } from "@apex-hub/server-journal";
import { type Logger, newId, type ServiceKey, serviceKey } from "@apex-hub/server-kernel";
import type { Projections } from "@apex-hub/server-projections";
import { MACHINE_SIGN_IN, type RunContext, type RunCredentials, type Runs } from "@apex-hub/server-runs";
import type { Sessions } from "@apex-hub/server-sessions";
import type { Database } from "@apex-hub/server-store";
import { createLeftovers } from "./leftovers";
import { createUsageMeter, type MeterAccount } from "./meter";
import { createTurns } from "./turns";
import { createUsageStore, usageWindows, WINDOW_NAME_LIMIT } from "./usage";

export interface AddTokenInput {
  readonly label?: string;
  readonly token: string;
  readonly grantIds?: readonly string[];
}

export interface LoginInput {
  readonly grantId: string;
  readonly label?: string;
  readonly grantIds?: readonly string[];
}

export interface LoginView {
  readonly id: string;
  readonly state: LoginState;
  readonly url: string | null;
  readonly error: string | null;
  readonly reason?: ErrorDetail;
  readonly accountId: string | null;
}

export interface Accounts {
  setVaultFactory(factory: (grantId: string, purpose?: "cleanup") => VaultPort): void;
  setLoginTransport(factory: (grantId: string) => Transport): void;
  loginStart(userId: string, input: LoginInput): Promise<LoginView>;
  loginState(userId: string, loginId: string): LoginView;
  loginCode(userId: string, loginId: string, code: string): Promise<LoginView>;
  loginCancel(userId: string, loginId: string): LoginView;
  closeLogins(): void;
  list(userId: string): AccountList;
  addToken(userId: string, input: AddTokenInput): Promise<Account>;
  remove(
    userId: string,
    accountId: string,
  ): Promise<{ readonly leftovers: readonly string[]; readonly running: number }>;
  reorder(userId: string, accountIds: readonly string[]): AccountList;
  setCopies(userId: string, accountId: string, grantIds: readonly string[]): Promise<Account>;
  useInSession(userId: string, sessionId: string, mode: string): void;
  checkMode(userId: string, grantId: string, mode: string): void;
  credentials(sessionId: string, grantId: string): RunCredentials;
  slotMissing(accountId: string, grantId: string): void;
  copyToGrant(userId: string, grantId: string): Promise<{ readonly copied: number; readonly failed: number }>;
  dropGrant(grantId: string): Promise<{ readonly failed: number }>;
  dropUser(userId: string): Promise<{ readonly leftovers: readonly string[] }>;
  machineDeleted(machineId: string): void;
  clearLeftovers(): Promise<void>;
  stopClearing(): void;
  limited(context: RunContext, limit: LimitHit): void;
  rateInfo(context: RunContext, info: object): void;
  wakeDue(): Promise<void>;
  nextWake(): number | null;
  cancelWait(sessionId: string): void;
  waits(sessionId: string): boolean;
  focus(userId: string, focused: boolean): void;
  turnEnded(accountId: string): void;
  signedOut(context: RunContext): boolean;
  nameOf(accountId: string): string | null;
  measureDue(): Promise<void>;
  stopMeasuring(): void;
}

export const CONTINUE_PROMPT =
  "Your previous turn was cut off by an account usage limit. Continue the task from where you left off.";

export const NEXT_ACCOUNT_PROMPT =
  "A turn was cut off, because Claude did not accept the account. Another account is in use now. If a request of the user is still open, go on where its work stopped, or start it if it never began. Do nothing twice.";

export const ACCOUNT_LIMIT = 100;

const UNKNOWN_RESET_MS = 30 * 60_000;
const LOGIN_TIMEOUT_MS = 15 * 60_000;
const LOGIN_KEEP_MS = 10 * 60_000;

const ACTIVE_LOGINS: ReadonlySet<LoginState> = new Set(["starting", "waiting_code", "code_sent"]);

interface Claim {
  wanted(): boolean;
  stored(accountId: string): void;
}

interface Login {
  readonly id: string;
  readonly userId: string;
  readonly label: string | undefined;
  readonly grants: readonly Grant[];
  readonly relay: LoginRelay;
  state: LoginState;
  url: string | null;
  error: string | null;
  reason: ErrorDetail | null;
  accountId: string | null;
  timer: ReturnType<typeof setTimeout> | null;
}
const RETRY_MS = 60_000;
const BUSY_MS = 5000;
const MAX_ATTEMPTS = 5;
const PROMPTS_WITHIN_MS = 10 * 60_000;
const SPARE_PROMPTS = 3;

export const ACCOUNTS: ServiceKey<Accounts> = serviceKey<Accounts>("accounts", "api");

interface AccountRow {
  readonly id: string;
  readonly user_id: string;
  readonly label: string;
  readonly email: string | null;
  readonly plan: string | null;
  readonly position: number;
  readonly limited_until: number | null;
  readonly limited_window: string | null;
  readonly created_at: number;
  readonly token_digest: string | null;
}

interface SlotRow {
  readonly account_id: string;
  readonly grant_id: string;
  readonly state: AccountCopy["state"];
}

export interface AccountsDeps {
  readonly db: Database;
  readonly fleet: Fleet;
  readonly journal: Journal;
  readonly projections: Projections;
  readonly runs: Runs;
  readonly sessions: Sessions;
  readonly now: () => number;
  readonly log: Logger;
  readonly probeEveryMs: number | null;
  readonly onWaitsChanged?: () => void;
  readonly onListChanged?: (userId: string) => void;
  readonly personalSpace?: (userId: string) => string;
}

interface WaitRow {
  readonly session_id: string;
  readonly wake_at: number;
  readonly prompt_uuid: string;
  readonly attempts: number;
  readonly next_account: string | null;
}

const LABEL_LIMIT = 80;
const LONGEST_RESET_MS = 31 * 86_400_000;
const BUSY_STATUSES: ReadonlySet<string> = new Set(["starting", "busy", "background", "waiting_answer"]);

function digestOf(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

function limitOf(info: object): LimitHit | null {
  return classifyLine(JSON.stringify({ type: "rate_limit_event", rate_limit_info: info })).limit;
}

function untilOf(limit: LimitHit, at: number): number {
  return limit.resetsAt === null
    ? at + UNKNOWN_RESET_MS
    : Math.min(Math.max(Math.floor(limit.resetsAt * 1000), at + RETRY_MS), at + LONGEST_RESET_MS);
}

interface LoginProblem {
  readonly text: string;
  readonly reason: ErrorDetail;
}

function startFailure(error: unknown, { machineName: machine, osUser }: Grant): LoginProblem {
  if (!(error instanceof SshError)) {
    return {
      text: "claude setup-token could not start on the machine",
      reason: reasonDetail("login_not_started", { machine }),
    };
  }
  if (error instanceof VeiledError) {
    const refusal = machineRefusal(error, { machine, user: osUser });
    return {
      text: refusal.message,
      reason: refusal.detail ?? reasonDetail("login_machine_away", { machine, detail: "" }),
    };
  }
  if (error.code === "host_key_unknown") {
    return {
      text: "the hub has never connected to this machine; test its connection on the Machines page first",
      reason: reasonDetail("login_key_unknown", { machine }),
    };
  }
  return {
    text: `the hub could not connect to this machine: ${error.message}`,
    reason:
      error.code === "host_key_mismatch"
        ? reasonDetail("login_key_changed", { machine })
        : error.code === "auth_failed"
          ? reasonDetail("login_refused_key", { machine, user: error.user ?? osUser })
          : reasonDetail("login_machine_away", { machine, detail: error.message }),
  };
}

const LOGIN_REASONS = {
  no_token: "login_no_token",
  no_claude: "login_no_claude",
  stopped: "login_stopped",
  lost: "login_connection_lost",
  code_refused: "login_code_refused",
  no_internet: "login_no_internet",
  no_answer: "login_no_answer",
  too_much: "login_too_much",
} as const satisfies Readonly<Record<LoginFailure, ReasonKey>>;

const TOKEN_REFUSED =
  /revoked|(?:token|session|login|credentials?)\b[^.]{0,40}\bexpired|not logged in|please run \/login|failed to authenticate|authentication_error|invalid (?:api key|bearer|token)|\b401\b/i;
const NOT_THE_TOKEN = /certificate|\bcert_|proxy/i;

export function measureReason(probe: UsageProbe & { readonly ok: false }, machine: string): ErrorDetail {
  if (probe.cut !== undefined) {
    return probe.cut === "lost"
      ? reasonDetail("machine_lost", { machine })
      : reasonDetail("measure_no_answer", { machine });
  }
  if (!NOT_THE_TOKEN.test(probe.error) && TOKEN_REFUSED.test(probe.error)) {
    return reasonDetail("measure_token_refused");
  }
  if (looksOffline(probe.error)) {
    return reasonDetail("measure_no_internet", { machine });
  }
  const code = /^claude exited with code (\d+)$/.exec(probe.error)?.[1];
  if (code !== undefined) {
    return reasonDetail("tool_exit_code", { code });
  }
  return probe.error === NO_FIGURES
    ? reasonDetail("measure_no_figures", { machine })
    : reasonDetail("measure_failed", { detail: probe.error });
}

export function unmeasuredReason(error: unknown, { machineName: machine, osUser: user }: Grant): ErrorDetail {
  if (error instanceof SshError || error instanceof HubError) {
    return machineRefusal(error, { machine, user }).detail ?? reasonDetail("measure_unreached");
  }
  if (!(error instanceof VaultError)) {
    return reasonDetail("measure_unreached");
  }
  if (error.code === "missing") {
    return reasonDetail("measure_no_token");
  }
  return error.noClaude
    ? reasonDetail("claude_missing", { machine, user })
    : reasonDetail("measure_failed", { detail: error.message });
}

const oldReason = (message: string): ErrorDetail | null =>
  message === REASONS.measure_no_token.text
    ? reasonDetail("measure_no_token")
    : message === REASONS.measure_token_refused.text
      ? reasonDetail("measure_token_refused")
      : null;

export function createAccounts(deps: AccountsDeps): Accounts {
  const { db, fleet, journal, projections, runs, sessions, log } = deps;
  let vaultFor: (grantId: string, purpose?: "cleanup") => VaultPort = (grantId, purpose) =>
    new Vault(fleet.transportFor(grantId, purpose), fleet.hubId);
  let loginTransport: (grantId: string) => Transport = (grantId) => fleet.transportFor(grantId);
  const logins = new Map<string, Login>();
  const refusedAt = new Map<string, number>();
  const inTurn = createTurns();
  const leftovers = createLeftovers({
    db,
    fleet,
    now: deps.now,
    log,
    vault: (grantId) => vaultFor(grantId, "cleanup"),
  });
  const waking = new Set<string>();

  const byUser = db.query<AccountRow, [string]>(
    "SELECT * FROM accounts WHERE user_id = ? ORDER BY position, created_at",
  );
  const byId = db.query<AccountRow, [string]>("SELECT * FROM accounts WHERE id = ?");
  const nextPosition = db.query<{ p: number | null }, [string]>(
    "SELECT max(position) AS p FROM accounts WHERE user_id = ?",
  );
  const insertAccount = db.query<
    unknown,
    [string, string, string, string | null, string | null, number, number, string]
  >(
    "INSERT INTO accounts (id, user_id, label, email, plan, position, created_at, token_digest) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
  );
  const describeAccount = db.query<unknown, [string | null, string | null, string | null, string]>(
    "UPDATE accounts SET email = ?, plan = ?, label = coalesce(?, label) WHERE id = ?",
  );
  const deleteAccount = db.query<unknown, [string]>("DELETE FROM accounts WHERE id = ?");
  const setPosition = db.query<unknown, [number, string]>("UPDATE accounts SET position = ? WHERE id = ?");
  const slotsOf = db.query<SlotRow, [string]>(
    "SELECT account_id, grant_id, state FROM account_slots WHERE account_id = ?",
  );
  const slotOf = db.query<SlotRow, [string, string]>(
    "SELECT account_id, grant_id, state FROM account_slots WHERE account_id = ? AND grant_id = ?",
  );
  const upsertSlot = db.query<unknown, [string, string, string, number | null, number]>(
    "INSERT INTO account_slots (account_id, grant_id, state, written_at, checked_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT (account_id, grant_id) DO UPDATE SET state = excluded.state, written_at = coalesce(excluded.written_at, account_slots.written_at), checked_at = excluded.checked_at",
  );
  const markSlot = db.query<unknown, [SlotRow["state"], number, string, string]>(
    "UPDATE account_slots SET state = ?, checked_at = ? WHERE account_id = ? AND grant_id = ?",
  );
  const slotsOnGrant = db.query<SlotRow, [string]>(
    "SELECT account_id, grant_id, state FROM account_slots WHERE grant_id = ?",
  );
  const deleteSlot = db.query<unknown, [string, string]>(
    "DELETE FROM account_slots WHERE account_id = ? AND grant_id = ?",
  );
  const modeUsers = db.query<{ session_id: string }, [string]>(
    "SELECT session_id FROM session_state WHERE account_mode = ?",
  );
  const setLimited = db.query<unknown, [number, string | null, string, number]>(
    "UPDATE accounts SET limited_window = CASE WHEN ?1 < coalesce(limited_until, 0) THEN limited_window WHEN limited_until > ?4 THEN coalesce(?2, limited_window) ELSE ?2 END, limited_until = max(coalesce(limited_until, 0), ?1) WHERE id = ?3",
  );
  const liftLimit = db.query<unknown, [string]>(
    "UPDATE accounts SET limited_until = NULL, limited_window = NULL WHERE id = ?",
  );
  const putWait = db.query<unknown, [string, number, string, number, string | null]>(
    "INSERT OR REPLACE INTO limit_waits (session_id, wake_at, prompt_uuid, created_at, next_account) VALUES (?, ?, ?, ?, ?)",
  );
  const moveWait = db.query<unknown, [number, string, string]>(
    "UPDATE limit_waits SET wake_at = ? WHERE session_id = ? AND prompt_uuid = ?",
  );
  const failWait = db.query<unknown, [number, string, string]>(
    "UPDATE limit_waits SET wake_at = ?, attempts = attempts + 1 WHERE session_id = ? AND prompt_uuid = ?",
  );
  const waitOf = db.query<WaitRow, [string]>("SELECT * FROM limit_waits WHERE session_id = ?");
  const dueWaits = db.query<WaitRow, [number]>(
    "SELECT * FROM limit_waits WHERE wake_at <= ? ORDER BY wake_at",
  );
  const allWaits = db.query<WaitRow, []>("SELECT * FROM limit_waits ORDER BY wake_at");
  const endWait = db.query<unknown, [string, string]>(
    "DELETE FROM limit_waits WHERE session_id = ? AND prompt_uuid = ?",
  );
  const usage = createUsageStore(db);

  const listChanged = (userId: string): void => deps.onListChanged?.(userId);

  const changed = (): void => deps.onWaitsChanged?.();

  const accountChanged = (accountId: string): void => {
    const row = byId.get(accountId);
    if (row !== null) {
      listChanged(row.user_id);
    }
  };

  const holdersOf = (accountId: string): string[] =>
    slotsOf
      .all(accountId)
      .filter((slot) => slot.state === "written")
      .map((slot) => slot.grant_id)
      .filter((grantId) => {
        const grant = fleet.grant(grantId);
        return grant !== null && grant.removedAt === null;
      });

  const busyAccounts = (): ReadonlySet<string> => {
    const busy = new Set<string>();
    for (const sessionId of runs.liveSessions()) {
      const accountId = runs.accountOf(sessionId);
      const status = projections.get(sessionId)?.status;
      if (typeof accountId === "string" && status !== undefined && BUSY_STATUSES.has(status)) {
        busy.add(accountId);
      }
    }
    return busy;
  };

  const machineOf = (grantId: string): string => fleet.grant(grantId)?.machineName ?? "?";

  const markMissing = (accountId: string, grantId: string): void => {
    if (slotOf.get(accountId, grantId) !== null) {
      markSlot.run("missing", deps.now(), accountId, grantId);
      accountChanged(accountId);
    }
  };

  const meterAccount = (accountId: string): MeterAccount | null => {
    const row = byId.get(accountId);
    return row === null
      ? null
      : { id: row.id, userId: row.user_id, createdAt: row.created_at, holders: holdersOf(row.id) };
  };

  const noteLimit = (accountId: string, limit: LimitHit, until: number, at: number): void => {
    refusedAt.set(accountId, at);
    setLimited.run(until, limit.window?.slice(0, WINDOW_NAME_LIMIT) ?? null, accountId, at);
  };

  const liftIfOpen = (accountId: string, info: object, startedAt: number, at: number): void => {
    const row = byId.get(accountId);
    if (
      row === null ||
      row.limited_until === null ||
      startedAt <= (refusedAt.get(accountId) ?? 0) ||
      !usageWindows(info).some(
        (window) => window.name === row.limited_window && window.status.startsWith("allowed"),
      )
    ) {
      return;
    }
    liftLimit.run(accountId);
    for (const wait of allWaits.all()) {
      const session = sessions.peek(wait.session_id);
      if (
        wait.wake_at > at &&
        session?.userId === row.user_id &&
        slotOf.get(accountId, session.grantId)?.state === "written"
      ) {
        moveWait.run(at, wait.session_id, wait.prompt_uuid);
      }
    }
    changed();
  };

  const meter = createUsageMeter({
    everyMs: deps.probeEveryMs,
    now: deps.now,
    log,
    usage,
    accountIds: (userId) => byUser.all(userId).map((row) => row.id),
    account: meterAccount,
    busy: busyAccounts,
    ready: (grantId) => fleet.linkState(grantId) === "ready",
    probe: (grantId, accountId) => vaultFor(grantId).usage(accountId, runs.command()),
    unreached: reasonDetail("measure_unreached"),
    whyFailed: (grantId, probe) => measureReason(probe, machineOf(grantId)),
    whyUnreached: (grantId, error) => {
      const grant = fleet.grant(grantId);
      return grant === null ? reasonDetail("measure_unreached") : unmeasuredReason(error, grant);
    },
    missing: markMissing,
    limited: (accountId, info, startedAt) => {
      const at = deps.now();
      liftIfOpen(accountId, info, startedAt, at);
      const limit = limitOf(info);
      if (limit !== null) {
        noteLimit(accountId, limit, untilOf(limit, at), at);
      }
    },
    changed: listChanged,
  });

  const measureErrorOf = (accountId: string): Account["measureError"] => {
    const found = usage.measureError(accountId);
    if (found === null) {
      return null;
    }
    const { at, message } = found;
    const reason = found.reason ?? oldReason(message);
    return { at, message, ...(reason === null ? {} : { reason }) };
  };

  const isRefused = (accountId: string): boolean =>
    measureErrorOf(accountId)?.reason?.problem === "measure_token_refused";

  const machinesOf = (grants: readonly Pick<Grant, "machineName">[]): string =>
    [...new Set(grants.map((grant) => grant.machineName))].join(", ");

  const view = (row: AccountRow): Account => ({
    id: row.id,
    label: row.label,
    email: row.email,
    plan: row.plan,
    position: row.position,
    limitedUntil: row.limited_until,
    limitedWindow: row.limited_window,
    createdAt: row.created_at,
    copies: slotsOf.all(row.id).flatMap((slot): AccountCopy[] => {
      const grant = fleet.grant(slot.grant_id);
      return grant === null || grant.removedAt !== null
        ? []
        : [{ grantId: grant.id, machineName: grant.machineName, osUser: grant.osUser, state: slot.state }];
    }),
    usage: usage.windows(row.id),
    measuredAt: usage.measuredAt(row.id),
    measureError: measureErrorOf(row.id),
  });

  const own = (userId: string, accountId: string): AccountRow => {
    const row = byId.get(accountId);
    if (row === null || row.user_id !== userId) {
      throw refuse("account_gone");
    }
    return row;
  };

  const ownGrants = (userId: string, grantIds: readonly string[] | undefined): Grant[] => {
    const mine = fleet.grantsOf(userId);
    if (grantIds === undefined) {
      const personal = deps.personalSpace?.(userId);
      return mine.filter((grant) => personal === undefined || grant.spaceId === personal);
    }
    return [...new Set(grantIds)].map((grantId) => {
      const grant = mine.find((candidate) => candidate.id === grantId);
      if (grant === undefined) {
        throw refuse("access_gone");
      }
      return grant;
    });
  };

  const sole = (grantId: string): boolean => {
    const grant = fleet.grant(grantId);
    return grant !== null && fleet.sharers(grant.machineId, grant.osUser, grant.userId).length === 0;
  };

  const checkMode = (userId: string, grantId: string, mode: string): void => {
    if (mode === ACCOUNT_MODE_MACHINE) {
      if (!sole(grantId)) {
        throw refuse("sign_in_shared");
      }
    } else if (mode !== ACCOUNT_MODE_AUTO) {
      const row = own(userId, mode);
      if (slotOf.get(mode, grantId)?.state !== "written") {
        throw refuse("account_not_on_machine", { account: row.label, machine: machineOf(grantId) });
      }
    }
  };

  const noteMode = (sessionId: string, mode: string): void => {
    journal.append(
      sessionId,
      [
        {
          runId: null,
          stream: "hub",
          offFrom: null,
          offTo: null,
          kind: "notice",
          subtype: "account_mode",
          lane: "main",
          visible: false,
          opId: null,
          payload: JSON.stringify({ mode }),
        },
      ],
      (range) => {
        projections.patch(sessionId, { accountMode: mode, headSeq: range.toSeq });
      },
    );
  };

  const usableGrant = (grantId: string): boolean => fleet.grant(grantId)?.removedAt === null;

  const recordCopies = db.transaction(
    (
      accountId: string,
      written: readonly Grant[],
      failed: readonly Grant[],
      at: number,
    ): readonly Grant[] => {
      if (byId.get(accountId) === null) {
        return [...written, ...failed];
      }
      for (const grant of written) {
        if (usableGrant(grant.id)) {
          upsertSlot.run(accountId, grant.id, "written", at, at);
          leftovers.copied(accountId, grant);
        }
      }
      for (const grant of failed) {
        if (usableGrant(grant.id)) {
          upsertSlot.run(accountId, grant.id, "failed", null, at);
          leftovers.forget(accountId, grant.id);
        }
      }
      return [...written, ...failed].filter((grant) => !usableGrant(grant.id));
    },
  );

  const readCopy = async (row: AccountRow, except: string | null): Promise<string | null> => {
    if (row.token_digest === null) {
      return null;
    }
    const holders = slotsOf
      .all(row.id)
      .filter((slot) => slot.state === "written" && slot.grant_id !== except)
      .map((slot) => ({ grantId: slot.grant_id, alone: sole(slot.grant_id) }))
      .sort((a, b) => Number(b.alone) - Number(a.alone) || a.grantId.localeCompare(b.grantId));
    for (const { grantId } of holders) {
      if (byId.get(row.id) === null) {
        return null;
      }
      try {
        const token = await vaultFor(grantId).read(row.id);
        if (digestOf(token) === row.token_digest) {
          return token;
        }
        log.warn("a machine holds another token than the one added", { accountId: row.id, grantId });
        markSlot.run("failed", deps.now(), row.id, grantId);
      } catch (error) {
        if (error instanceof VaultError && error.code === "missing") {
          markSlot.run("missing", deps.now(), row.id, grantId);
        }
      }
    }
    return null;
  };

  const writeAll = async (
    accountId: string,
    token: string,
    grants: readonly Grant[],
  ): Promise<{ readonly written: Grant[]; readonly failed: Grant[] }> => {
    const results = await Promise.all(
      grants.map(async (grant) => {
        if (!usableGrant(grant.id)) {
          return { grant, ok: false };
        }
        try {
          await vaultFor(grant.id).write(accountId, token);
          return { grant, ok: true };
        } catch (error) {
          log.warn("cannot store an account token", {
            accountId,
            grantId: grant.id,
            code: error instanceof VaultError ? error.code : "failed",
          });
          return { grant, ok: false };
        }
      }),
    );
    return {
      written: results.filter((result) => result.ok).map((result) => result.grant),
      failed: results.filter((result) => !result.ok).map((result) => result.grant),
    };
  };

  const copyTo = async (
    accountId: string,
    token: string,
    grants: readonly Grant[],
  ): Promise<{ readonly written: Grant[]; readonly gone: readonly Grant[] }> => {
    const result = await leftovers.writing(accountId, grants, async () => {
      const { written, failed } = await writeAll(accountId, token, grants);
      return { written, gone: recordCopies(accountId, written, failed, deps.now()) };
    });
    await leftovers.discard(accountId, result.gone);
    return result;
  };

  const copyOne = async (accountId: string, grant: Grant): Promise<boolean | null> => {
    const row = byId.get(accountId);
    if (row === null || slotOf.get(accountId, grant.id)?.state === "written") {
      return null;
    }
    const token = await readCopy(row, grant.id);
    if (byId.get(accountId) === null) {
      return null;
    }
    if (token === null || !usableGrant(grant.id)) {
      recordCopies(accountId, [], [grant], deps.now());
      return false;
    }
    const { written, gone } = await copyTo(accountId, token, [grant]);
    return byId.get(accountId) === null ? null : written.length > gone.length;
  };

  const notice = (sessionId: string, subtype: string, payload: object): void => {
    journal.append(sessionId, [
      {
        runId: null,
        stream: "hub",
        offFrom: null,
        offTo: null,
        kind: "notice",
        subtype,
        lane: "main",
        visible: true,
        opId: null,
        payload: JSON.stringify(payload),
      },
    ]);
  };

  const usable = (row: AccountRow, at: number): boolean =>
    row.limited_until === null || row.limited_until <= at;

  const readyOn = (userId: string, grantId: string): AccountRow[] =>
    byUser.all(userId).filter((row) => slotOf.get(row.id, grantId)?.state === "written");

  const accepted = (rows: readonly AccountRow[]): AccountRow[] => rows.filter((row) => !isRefused(row.id));

  const nextFor = (rows: readonly AccountRow[], at: number): AccountRow | undefined => {
    const good = accepted(rows);
    return good.find((row) => usable(row, at)) ?? good[0] ?? rows[0];
  };

  const credentials = (sessionId: string, grantId: string): RunCredentials => {
    const state = projections.get(sessionId);
    const mode = state?.accountMode ?? ACCOUNT_MODE_AUTO;
    const machineSignIn = (): RunCredentials => {
      if (!sole(grantId)) {
        throw refuse("sign_in_shared_run");
      }
      return MACHINE_SIGN_IN;
    };
    if (mode === ACCOUNT_MODE_MACHINE) {
      return machineSignIn();
    }
    const tokenFile = (accountId: string): RunCredentials => ({
      accountId,
      tokenFile: vaultFor(grantId).path(accountId),
    });
    if (mode !== ACCOUNT_MODE_AUTO) {
      if (slotOf.get(mode, grantId)?.state !== "written") {
        throw refuse("chosen_account_not_here", {
          account: byId.get(mode)?.label ?? "?",
          machine: machineOf(grantId),
        });
      }
      return tokenFile(mode);
    }
    const userId = sessions.peek(sessionId)?.userId;
    if (userId === undefined) {
      return machineSignIn();
    }
    const now = deps.now();
    const all = byUser.all(userId);
    if (all.length === 0) {
      return machineSignIn();
    }
    const ready = all.filter((row) => slotOf.get(row.id, grantId)?.state === "written");
    const next = nextFor(ready, now);
    if (next === undefined) {
      throw refuse("no_account_here", { machine: machineOf(grantId) });
    }
    return tokenFile(next.id);
  };

  const prompts = new Map<string, readonly number[]>();

  const latelyPrompted = (sessionId: string, at: number): readonly number[] =>
    (prompts.get(sessionId) ?? []).filter((sentAt) => sentAt > at - PROMPTS_WITHIN_MS);

  const wake = async (sessionId: string): Promise<void> => {
    const wait = waitOf.get(sessionId);
    if (wait === null) {
      return;
    }
    const uuid = wait.prompt_uuid;
    const refused = wait.next_account !== null;
    const session = sessions.peek(sessionId);
    if (session === null || session.archived || session.readOnly) {
      endWait.run(sessionId, uuid);
      return;
    }
    const { userId, grantId } = session;
    const at = deps.now();
    const ready = accepted(readyOn(userId, grantId));
    if (ready.length > 0 && !ready.some((row) => usable(row, at))) {
      moveWait.run(
        Math.max(at + RETRY_MS, Math.min(...ready.map((row) => row.limited_until ?? at))),
        sessionId,
        uuid,
      );
      runs.refresh(sessionId);
      return;
    }
    const failed = (error: unknown): void => {
      endWait.run(sessionId, uuid);
      runs.refresh(sessionId);
      notice(sessionId, "limit_resume_failed", {
        code: error instanceof HubError ? error.code : "internal",
        ...(error instanceof HubError && error.detail !== undefined ? { detail: error.detail } : {}),
        ...(refused ? { refused } : {}),
      });
    };
    const lately = latelyPrompted(sessionId, at);
    if (lately.length >= byUser.all(userId).length + SPARE_PROMPTS) {
      log.warn("a session was cut off again and again right after it was continued", { sessionId });
      failed(refuse("cut_off_again", { count: lately.length }));
      return;
    }
    try {
      const outcome = await sessions.resumeHidden(sessionId, {
        text: refused ? NEXT_ACCOUNT_PROMPT : CONTINUE_PROMPT,
        uuid,
        announced: wait.next_account,
        fits: () => runs.accountOf(sessionId) === credentials(sessionId, grantId).accountId,
      });
      if (outcome === "later") {
        moveWait.run(deps.now() + BUSY_MS, sessionId, uuid);
        return;
      }
      endWait.run(sessionId, uuid);
      if (outcome === "sent") {
        prompts.set(sessionId, [...latelyPrompted(sessionId, at), at]);
        if (!refused) {
          notice(sessionId, "limit_resume", { to: runs.accountOf(sessionId) ?? null });
        }
      }
    } catch (error) {
      log.warn("cannot continue after a usage limit", { sessionId, attempt: wait.attempts + 1, error });
      if (wait.attempts + 1 >= MAX_ATTEMPTS) {
        failed(error);
      } else {
        failWait.run(at + RETRY_MS * 2 ** wait.attempts, sessionId, uuid);
        runs.refresh(sessionId);
      }
    }
  };

  const startWake = async (sessionId: string): Promise<void> => {
    if (waking.has(sessionId)) {
      return;
    }
    waking.add(sessionId);
    try {
      await wake(sessionId);
    } catch (error) {
      log.error("limit wake failed", { sessionId, error });
    } finally {
      waking.delete(sessionId);
      changed();
    }
  };

  const refuseMore = (userId: string): void => {
    if (byUser.all(userId).length >= ACCOUNT_LIMIT) {
      throw refuse("too_many_accounts", { limit: ACCOUNT_LIMIT });
    }
  };

  const introduce = async (accountId: string, grantId: string, named: boolean): Promise<void> => {
    let identity: AuthInfo;
    try {
      identity = await vaultFor(grantId).identify(accountId, runs.command());
    } catch (error) {
      log.warn("cannot read the account identity", {
        accountId,
        code: error instanceof VaultError ? error.code : "failed",
      });
      return;
    }
    const label = named ? null : (identity.email?.slice(0, LABEL_LIMIT) ?? null);
    describeAccount.run(identity.email, identity.plan, label, accountId);
  };

  const save = async (
    userId: string,
    token: string,
    wantedLabel: string | undefined,
    grants: readonly Grant[],
    claim?: Claim,
  ): Promise<Account> => {
    refuseMore(userId);
    const at = deps.now();
    const id = newId("acc", at);
    const named = wantedLabel?.trim() ?? "";
    const store = async (): Promise<{ readonly written: Grant[]; readonly gone: readonly Grant[] }> => {
      const { written, failed } = await writeAll(id, token, grants);
      const refused =
        written.length === 0
          ? refuse("token_not_stored", { machines: machinesOf(failed) })
          : claim?.wanted() === false
            ? refuse("login_gone")
            : written.some((grant) => usableGrant(grant.id))
              ? null
              : refuse("machines_gone");
      if (refused !== null) {
        throw refused;
      }
      const gone = db.transaction(() => {
        refuseMore(userId);
        insertAccount.run(
          id,
          userId,
          (named || nextName(userId)).slice(0, LABEL_LIMIT),
          null,
          null,
          (nextPosition.get(userId)?.p ?? -1) + 1,
          at,
          digestOf(token),
        );
        return recordCopies(id, written, failed, at);
      })();
      claim?.stored(id);
      return { written, gone };
    };
    const { written, gone } = await leftovers.writing(id, grants, store).catch((error: unknown) => {
      leftovers
        .discard(id, grants)
        .catch((failure: unknown) =>
          log.warn("token copies are erased later", { accountId: id, error: failure }),
        );
      throw error;
    });
    const holder = written.find((grant) => usableGrant(grant.id));
    await Promise.all([
      leftovers.discard(id, gone),
      holder === undefined ? undefined : introduce(id, holder.id, named !== ""),
    ]);
    return view(own(userId, id));
  };

  const loginView = (login: Login): LoginView => ({
    id: login.id,
    state: login.state,
    url: login.url,
    error: login.error,
    ...(login.reason === null ? {} : { reason: login.reason }),
    accountId: login.accountId,
  });

  const settle = (login: Login, state: LoginState, problem: LoginProblem | null): void => {
    if (!ACTIVE_LOGINS.has(login.state)) {
      return;
    }
    login.state = state;
    login.error = problem?.text ?? null;
    login.reason = problem?.reason ?? null;
    if (login.timer !== null) {
      clearTimeout(login.timer);
    }
    login.timer = setTimeout(() => logins.delete(login.id), LOGIN_KEEP_MS);
    login.timer.unref();
  };

  const ownLogin = (userId: string, loginId: string): Login => {
    const login = logins.get(loginId);
    if (login === undefined || login.userId !== userId) {
      throw refuse("login_gone");
    }
    return login;
  };

  const nextName = (userId: string): string => {
    const taken = new Set(byUser.all(userId).map((row) => row.label));
    let index = 1;
    while (taken.has(`Claude ${index}`)) {
      index += 1;
    }
    return `Claude ${index}`;
  };

  const listOf = (userId: string): AccountList => ({
    accounts: byUser.all(userId).map(view),
    soleGrants: fleet
      .grantsOf(userId)
      .filter((grant) => sole(grant.id))
      .map((grant) => grant.id),
    probeEveryMs: deps.probeEveryMs,
  });

  return {
    setVaultFactory(factory) {
      vaultFor = factory;
    },
    setLoginTransport(factory) {
      loginTransport = factory;
    },
    async loginStart(userId, input) {
      const [grant] = ownGrants(userId, [input.grantId]);
      const grants = ownGrants(userId, input.grantIds);
      if (grant === undefined || grants.length === 0) {
        throw refuse("no_machine_picked");
      }
      refuseMore(userId);
      for (const old of logins.values()) {
        if (old.userId === userId && ACTIVE_LOGINS.has(old.state)) {
          old.relay.cancel();
          settle(old, "cancelled", null);
        }
      }
      const id = newId("login", deps.now());
      const login: Login = {
        id,
        userId,
        label: input.label,
        grants,
        relay: new LoginRelay({
          onUrl: (url) => {
            login.url = url;
            if (login.state === "starting") {
              login.state = "waiting_code";
            }
          },
          onToken: (token) => {
            login.state = "code_sent";
            save(userId, token, login.label, login.grants, {
              wanted: () => login.state === "code_sent",
              stored: (accountId) => {
                login.accountId = accountId;
                settle(login, "done", null);
                listChanged(userId);
                void meter.measureDue();
              },
            }).then(
              () => listChanged(userId),
              (error: unknown) => {
                const reason = reasonDetail("login_not_stored", { machine: grant.machineName });
                settle(
                  login,
                  "failed",
                  error instanceof HubError
                    ? { text: error.message, reason: error.detail ?? reason }
                    : { text: "the token could not be stored", reason },
                );
              },
            );
          },
          onFail: (text, failure) => {
            settle(login, "failed", {
              text,
              reason: reasonDetail(LOGIN_REASONS[failure], { machine: grant.machineName }),
            });
          },
          onHalfCode: () => {
            if (login.state === "code_sent" || login.state === "waiting_code") {
              login.state = "waiting_code";
              login.reason = reasonDetail("login_half_code", { machine: grant.machineName });
              login.error = reasonText("login_half_code", { machine: grant.machineName });
            }
          },
        }),
        state: "starting",
        url: null,
        error: null,
        reason: null,
        accountId: null,
        timer: null,
      };
      logins.set(id, login);
      login.timer = setTimeout(() => {
        if (ACTIVE_LOGINS.has(login.state)) {
          login.relay.cancel();
          settle(login, "failed", {
            text: "the sign-in took too long",
            reason: reasonDetail("login_too_long", { machine: grant.machineName }),
          });
        }
      }, LOGIN_TIMEOUT_MS);
      login.timer.unref();
      const known = fleet.problemOf(grant.id);
      if (known?.problem === "claude_too_old") {
        const { version = "?", least = "?" } = known.params ?? {};
        const about = { machine: grant.machineName, user: grant.osUser, version, least };
        settle(login, "failed", {
          text: reasonText("login_old_claude", about),
          reason: reasonDetail("login_old_claude", about),
        });
        return loginView(login);
      }
      try {
        await login.relay.start(loginTransport(grant.id), runs.command());
      } catch (error) {
        settle(login, "failed", startFailure(error, grant));
        log.warn("setup-token did not start", { grantId: grant.id, error });
      }
      return loginView(login);
    },
    loginState(userId, loginId) {
      return loginView(ownLogin(userId, loginId));
    },
    async loginCode(userId, loginId, code) {
      const login = ownLogin(userId, loginId);
      if (login.state !== "waiting_code") {
        throw refuse("login_not_waiting");
      }
      login.error = null;
      login.reason = null;
      try {
        await login.relay.submitCode(code);
      } catch {
        throw refuse("code_not_sent");
      }
      if (login.state === "waiting_code") {
        login.state = "code_sent";
      }
      return loginView(login);
    },
    closeLogins() {
      for (const login of logins.values()) {
        login.relay.cancel();
        if (login.timer !== null) {
          clearTimeout(login.timer);
        }
      }
      logins.clear();
    },
    loginCancel(userId, loginId) {
      const login = ownLogin(userId, loginId);
      if (ACTIVE_LOGINS.has(login.state)) {
        login.relay.cancel();
        settle(login, "cancelled", null);
      }
      return loginView(login);
    },
    list: listOf,
    async addToken(userId, input) {
      const token = cleanToken(input.token);
      if (token === null) {
        throw refuse("not_a_token");
      }
      const grants = ownGrants(userId, input.grantIds);
      if (grants.length === 0) {
        throw refuse("no_machine_picked");
      }
      const account = await save(userId, token, input.label, grants);
      listChanged(userId);
      void meter.measureDue();
      return account;
    },
    async remove(userId, accountId) {
      own(userId, accountId);
      const users = modeUsers.all(accountId).map((row) => row.session_id);
      db.transaction(() => {
        leftovers.takeSlots(slotsOf.all(accountId));
        deleteAccount.run(accountId);
      })();
      for (const sessionId of users) {
        noteMode(sessionId, ACCOUNT_MODE_AUTO);
      }
      listChanged(userId);
      const running = await runs.leaveAccount(accountId);
      const left = await leftovers.clear((row) => row.account_id === accountId);
      return { leftovers: [...new Set(left)].sort(), running };
    },
    reorder(userId, accountIds) {
      const current = byUser.all(userId).map((row) => row.id);
      if (accountIds.length !== current.length || !current.every((id) => accountIds.includes(id))) {
        throw refuse("accounts_changed");
      }
      db.transaction(() => {
        accountIds.forEach((id, index) => {
          setPosition.run(index, id);
        });
      })();
      listChanged(userId);
      return listOf(userId);
    },
    setCopies(userId, accountId, grantIds) {
      return inTurn(accountId, async () => {
        const row = own(userId, accountId);
        try {
          const wanted = ownGrants(userId, grantIds);
          if (wanted.length === 0) {
            throw refuse("account_needs_machine");
          }
          const slots = slotsOf.all(accountId);
          const holders = slots.filter((slot) => slot.state === "written").map((slot) => slot.grant_id);
          const adding = wanted.filter((grant) => !holders.includes(grant.id));
          const dropping = slots.filter(
            (slot) => usableGrant(slot.grant_id) && !wanted.some((grant) => grant.id === slot.grant_id),
          );
          const at = deps.now();
          if (adding.length > 0) {
            if (row.token_digest === null) {
              throw refuse("token_unknown");
            }
            const token = await readCopy(row, null);
            own(userId, accountId);
            if (token === null) {
              throw refuse("token_copy_away", {
                machines: machinesOf(
                  holders.flatMap((grantId) => {
                    const grant = fleet.grant(grantId);
                    return grant === null ? [] : [grant];
                  }),
                ),
              });
            }
            await copyTo(accountId, token, adding);
            own(userId, accountId);
          }
          const remaining = slotsOf
            .all(accountId)
            .filter((slot) => slot.state === "written" && wanted.some((grant) => grant.id === slot.grant_id));
          if (remaining.length === 0 && dropping.some((slot) => slot.state === "written")) {
            throw refuse("copies_kept", { machines: machinesOf(adding) });
          }
          for (const slot of dropping) {
            markSlot.run("failed", at, accountId, slot.grant_id);
          }
          if (dropping.length > 0) {
            await runs.leaveAccount(accountId, new Set(dropping.map((slot) => slot.grant_id)));
          }
          for (const slot of dropping.filter(({ grant_id }) => usableGrant(grant_id))) {
            try {
              await leftovers.erase(accountId, slot.grant_id);
              deleteSlot.run(accountId, slot.grant_id);
            } catch {
              log.warn("a token copy stays on a machine", { accountId, grantId: slot.grant_id });
            }
          }
          return view(own(userId, accountId));
        } finally {
          listChanged(userId);
        }
      });
    },
    useInSession(userId, sessionId, mode) {
      const session = sessions.get(userId, sessionId);
      if (session.readOnly) {
        throw refuse("session_read_only");
      }
      checkMode(userId, session.grantId, mode);
      noteMode(sessionId, mode);
    },
    checkMode,
    credentials,
    limited(context, limit) {
      const at = deps.now();
      const until = untilOf(limit, at);
      if (context.accountId !== null) {
        noteLimit(context.accountId, limit, until, at);
        accountChanged(context.accountId);
      }
      notice(context.sessionId, "account_limited", {
        account: context.accountId,
        window: limit.window,
        resetsAt: until,
      });
      const state = projections.get(context.sessionId);
      const session = sessions.peek(context.sessionId);
      if (
        session === null ||
        session.archived ||
        context.accountId === null ||
        (state?.accountMode ?? ACCOUNT_MODE_AUTO) !== ACCOUNT_MODE_AUTO
      ) {
        return;
      }
      const ready = accepted(readyOn(session.userId, context.grantId));
      const prompt = crypto.randomUUID();
      if (ready.some((row) => row.id !== context.accountId && usable(row, at))) {
        putWait.run(context.sessionId, at, prompt, at, null);
        queueMicrotask(() => {
          void startWake(context.sessionId);
        });
        return;
      }
      const resumeAt = Math.max(at, Math.min(...ready.map((row) => row.limited_until ?? until), until));
      putWait.run(context.sessionId, resumeAt, prompt, at, null);
      notice(context.sessionId, "accounts_exhausted", { resumeAt });
      changed();
    },
    rateInfo(context, info) {
      if (context.accountId !== null && usage.record(context.accountId, info, deps.now(), "merge")) {
        accountChanged(context.accountId);
      }
    },
    async wakeDue() {
      await Promise.all(dueWaits.all(deps.now()).map((wait) => startWake(wait.session_id)));
    },
    nextWake() {
      return allWaits.all().find((wait) => !waking.has(wait.session_id))?.wake_at ?? null;
    },
    cancelWait(sessionId) {
      prompts.delete(sessionId);
      const wait = waitOf.get(sessionId);
      if (wait !== null) {
        endWait.run(sessionId, wait.prompt_uuid);
        changed();
      }
    },
    waits(sessionId) {
      return waitOf.get(sessionId) !== null;
    },
    async copyToGrant(userId, grantId) {
      const grant = fleet.grant(grantId);
      let copied = 0;
      let failed = 0;
      for (const { id } of byUser.all(userId)) {
        const done = grant === null ? false : await inTurn(id, () => copyOne(id, grant));
        copied += done === true ? 1 : 0;
        failed += done === false ? 1 : 0;
      }
      listChanged(userId);
      return { copied, failed };
    },
    async dropGrant(grantId) {
      leftovers.takeSlots(slotsOnGrant.all(grantId));
      const left = await leftovers.clear((row) => row.grant_id === grantId);
      const owner = fleet.grant(grantId)?.userId;
      if (owner !== undefined) {
        listChanged(owner);
      }
      return { failed: left.length };
    },
    async dropUser(userId) {
      db.transaction(() => {
        for (const row of byUser.all(userId)) {
          leftovers.takeSlots(slotsOf.all(row.id));
          deleteAccount.run(row.id);
        }
      })();
      const left = await leftovers.clear((row) => fleet.grant(row.grant_id)?.userId === userId);
      return { leftovers: [...new Set(left)].sort() };
    },
    machineDeleted(machineId) {
      leftovers.machineDeleted(machineId);
    },
    clearLeftovers() {
      return leftovers.clearAll();
    },
    stopClearing() {
      leftovers.stop();
    },
    slotMissing: markMissing,
    focus(userId, focused) {
      meter.focus(userId, focused);
    },
    turnEnded(accountId) {
      meter.turnEnded(accountId);
    },
    signedOut({ accountId, grantId, sessionId }) {
      if (accountId === null) {
        return false;
      }
      const at = deps.now();
      if (byId.get(accountId) !== null) {
        const reason = reasonDetail("measure_token_refused");
        usage.attempted(accountId, at);
        usage.failed(accountId, grantId, REASONS.measure_token_refused.text, reason, at);
        accountChanged(accountId);
      }
      const session = sessions.peek(sessionId);
      const mode = projections.get(sessionId)?.accountMode ?? ACCOUNT_MODE_AUTO;
      if (session === null || session.archived || session.readOnly || mode !== ACCOUNT_MODE_AUTO) {
        return false;
      }
      const next = nextFor(readyOn(session.userId, grantId), at);
      if (next === undefined || next.id === accountId || isRefused(next.id) || !usable(next, at)) {
        return false;
      }
      if (waitOf.get(sessionId)?.next_account !== next.id) {
        notice(sessionId, "account_switch", { from: accountId, to: next.id, reason: "refused" });
      }
      putWait.run(sessionId, at, crypto.randomUUID(), at, next.id);
      queueMicrotask(() => {
        void startWake(sessionId);
      });
      return true;
    },
    nameOf(accountId) {
      return byId.get(accountId)?.label ?? null;
    },
    measureDue() {
      return meter.measureDue();
    },
    stopMeasuring() {
      meter.stop();
    },
  };
}
