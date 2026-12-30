import { type Row, userKey } from "@apex-hub/core-transcript";
import {
  CopyLine,
  type I18n,
  type Problem,
  type ProblemReason,
  reasonOf,
  reasonText,
  useLater,
} from "@apex-hub/web-kit";
import { CircleAlert, KeyRound } from "lucide-react";
import { type ReactNode, useState } from "react";

export interface NoticeActions {
  readonly onFix?: ((fix: Fix) => void) | undefined;
  readonly onTakeBack?: ((messageId?: string, drop?: boolean) => void | Promise<void>) | undefined;
  readonly onSendNow?: ((messageId: string) => void | Promise<void>) | undefined;
  readonly member?: boolean | undefined;
}

export type Fix = "accounts" | "addAccount" | "machines" | "newSession" | "updateClaude";

const FIXES: ReadonlyMap<string, Fix> = new Map([
  ["claude_missing", "machines"],
  ["claude_start_failed", "machines"],
  ["claude_too_old", "updateClaude"],
  ["claude_signed_out", "addAccount"],
  ["sign_in_shared_run", "addAccount"],
  ["account_refused", "accounts"],
  ["token_missing", "accounts"],
  ["no_account_here", "accounts"],
  ["account_not_on_machine", "accounts"],
  ["chosen_account_not_here", "accounts"],
  ["machine_key_unknown", "machines"],
  ["machine_key_changed", "machines"],
  ["machine_refused_key", "machines"],
  ["machine_config", "machines"],
  ["machine_handshake", "machines"],
  ["machine_lacks_tools", "machines"],
  ["user_unchecked", "machines"],
  ["folder_gone", "newSession"],
  ["folder_missing", "newSession"],
]);

const MACHINE_AWAY: ReadonlySet<string> = new Set(["machine_away", "machine_lost"]);
const MACHINE_CLOSED: ReadonlySet<string> = new Set([
  ...MACHINE_AWAY,
  "machine_key_unknown",
  "machine_key_changed",
  "machine_refused_key",
  "machine_config",
  "machine_handshake",
  "container_away",
  "container_host_away",
]);
const FOR_MANAGERS: ReadonlySet<string> = new Set([
  "machine_key_unknown",
  "machine_key_changed",
  "machine_refused_key",
  "machine_config",
  "machine_handshake",
]);
const STILL_TRYING: ReadonlySet<string> = new Set([
  ...MACHINE_AWAY,
  "machine_stalled",
  "claude_ended",
  "file_not_saved",
  "message_lost",
]);
const NEEDS_ADVICE: ReadonlySet<string> = new Set([...FIXES.keys(), "claude_unwritable"]);
const ANSWERS: ReadonlySet<Row["type"]> = new Set(["assistant", "thinking", "tool", "result", "permission"]);

const INSTALL_CLAUDE = "curl -fsSL https://claude.ai/install.sh | bash";
const STANDING_MS = 600;
const PASSING_MS = 1500;
const CARD_HOLD_MS = 800;
const LIMIT_WORDS = /limit/i;
const LIMIT_WORDS_MAX = 200;

type After = "waits" | "resend" | null;

type Notice = Extract<Row, { type: "notice" }>;

export function isMachineClosed(problem: ProblemReason | null): boolean {
  return problem !== null && MACHINE_CLOSED.has(problem.problem);
}

export function fixOf(problem: string): Fix | undefined {
  return FIXES.get(problem);
}

export function noticeReason(data: unknown): ProblemReason | null {
  return typeof data === "object" && data !== null ? reasonOf(Reflect.get(data, "detail")) : null;
}

const asNotice = (row: Row, ...subtypes: readonly string[]): Notice | null =>
  row.type === "notice" && subtypes.includes(row.subtype) ? row : null;

const isNotice = (row: Row, ...subtypes: readonly string[]): boolean => asNotice(row, ...subtypes) !== null;

const accountIn = (data: unknown): unknown =>
  typeof data === "object" && data !== null ? Reflect.get(data, "account") : undefined;

const saidAgain = (rows: readonly Row[], index: number, { subtype, data }: Notice): boolean => {
  const [next, then] = rows.slice(index + 1).filter((row) => row.type === "notice");
  if (subtype === "accounts_exhausted") {
    return next?.subtype === "account_limited" && then?.subtype === subtype;
  }
  return (
    next?.subtype === "accounts_exhausted" ||
    (next?.subtype === subtype && accountIn(next.data) === accountIn(data))
  );
};

const endsAtLimit = (rows: readonly Row[], index: number): boolean => {
  const next = rows.slice(index + 1).find((row) => row.type !== "result");
  return next !== undefined && isNotice(next, "account_limited");
};

const isRefusedSwitch = (row: Row): boolean => {
  const data = asNotice(row, "account_switch")?.data;
  return typeof data === "object" && data !== null && Reflect.get(data, "reason") === "refused";
};

const isFault = (row: Row): boolean => isNotice(row, "delivery_retry", "delivery_failed", "sign_in_needed");

function withMore(row: Notice, more: Readonly<Record<string, unknown>>): Notice {
  return { ...row, data: { ...(typeof row.data === "object" ? row.data : {}), ...more } };
}

function wentOut(rows: readonly Row[], sentUpTo: number): ReadonlySet<string> {
  const gone = new Set<string>();
  let fate: "open" | "answered" | "lost" = "open";
  for (const row of [...rows].reverse()) {
    if (ANSWERS.has(row.type)) {
      fate = "answered";
    } else if (isNotice(row, "delivery_failed", "delivery_dropped")) {
      fate = "lost";
    } else if (
      isNotice(row, "delivery_retry") &&
      (fate === "answered" || (fate === "open" && row.seq <= sentUpTo))
    ) {
      gone.add(row.key);
    }
  }
  return gone;
}

function withFilesAdded(rows: readonly Row[]): readonly Row[] {
  const sent = rows.findLastIndex((row) => row.type === "user");
  return rows.some((row, index) => index < sent && isNotice(row, "forked"))
    ? rows.map((row, index) => {
        const forked = index < sent ? asNotice(row, "forked") : null;
        return forked === null ? row : withMore(forked, { files: false });
      })
    : rows;
}

function withLostFiles(rows: readonly Row[]): readonly Row[] {
  const last = rows.findLastIndex((row) => row.type === "user" || isNotice(row, "delivery_dropped"));
  const row = rows[last];
  const dropped = row === undefined ? null : asNotice(row, "delivery_dropped");
  const ids: unknown =
    typeof dropped?.data === "object" && dropped.data !== null ? Reflect.get(dropped.data, "opIds") : null;
  if (dropped === null || !Array.isArray(ids)) {
    return rows;
  }
  const keys = new Set(ids.map((id) => userKey(String(id))));
  return rows.some((sent) => sent.type === "user" && sent.files !== undefined && keys.has(sent.key))
    ? rows.with(last, withMore(dropped, { files: true }))
    : rows;
}

function explained(rows: readonly Row[], gone: ReadonlySet<string>): readonly Row[] {
  const lastFault = rows.findLastIndex(isFault);
  if (lastFault < 0 && !rows.some((row) => isNotice(row, "work_cut"))) {
    return rows;
  }
  const over = rows.some((row) => isNotice(row, "delivery_failed", "delivery_dropped"));
  const cut = rows.some((row) => isNotice(row, "work_cut"));
  const lastNotice = rows.findLastIndex((row) => row.type === "notice");
  const said = rows
    .slice(0, Math.max(0, lastFault))
    .flatMap((row) => (row.type === "stderr" ? [row.text.trim()] : []))
    .filter((text) => text !== "")
    .join("\n");
  return rows.flatMap((row, index): readonly Row[] => {
    if (row.type === "stderr") {
      return index < lastFault ? [] : [row];
    }
    const notice = row.type === "notice" ? row : null;
    if (notice === null) {
      return [row];
    }
    const retry = isNotice(notice, "delivery_retry");
    if ((retry && (over || (cut && index !== lastNotice))) || (cut && isNotice(notice, "run_ended"))) {
      return [];
    }
    const more = {
      ...(index === lastFault && said !== "" ? { said } : {}),
      ...(retry && gone.has(notice.key) ? { gone: true } : {}),
    };
    return [Object.keys(more).length === 0 ? notice : withMore(notice, more)];
  });
}

function settleTurn(given: readonly Row[], working: boolean, gone: ReadonlySet<string>): readonly Row[] {
  const rows = explained(given, gone);
  const signIn = rows.some((row) => isNotice(row, "sign_in_needed") || isRefusedSwitch(row));
  const limited = rows.some((row) => isNotice(row, "account_limited"));
  const refused = signIn || limited || rows.some((row) => row.type === "signin");
  if (!refused && !rows.some((row) => isNotice(row, "delivery_retry", "delivery_failed"))) {
    return rows;
  }
  const undelivered = rows.some((row) => isNotice(row, "delivery_failed"));
  let said: string | null = null;
  return rows.filter((row, index) => {
    if (row.type === "signin") {
      return !signIn && !working;
    }
    if (row.type === "result") {
      return row.ok || !refused;
    }
    if (row.type === "assistant") {
      return !(row.text.length <= LIMIT_WORDS_MAX && LIMIT_WORDS.test(row.text) && endsAtLimit(rows, index));
    }
    const limit = asNotice(row, "account_limited", "accounts_exhausted");
    if (limit !== null) {
      return !saidAgain(rows, index, limit);
    }
    if (isNotice(row, "run_ended")) {
      return !undelivered;
    }
    const retry = asNotice(row, "delivery_retry");
    if (retry !== null) {
      const reason = JSON.stringify(noticeReason(retry.data) ?? retry.data);
      const repeated = reason === said;
      said = reason;
      return !repeated;
    }
    return true;
  });
}

export function settleNotices(given: Row[], working = false, sentUpTo = 0): Row[] {
  if (!given.some((row) => row.type === "notice" || row.type === "signin")) {
    return given;
  }
  const rows = withLostFiles(withFilesAdded(given));
  const gone = wentOut(rows, sentUpTo);
  const settled: Row[] = [];
  let start = 0;
  for (let index = 1; index <= rows.length; index++) {
    if (index === rows.length || rows[index]?.type === "user") {
      settled.push(...settleTurn(rows.slice(start, index), working && index === rows.length, gone));
      start = index;
    }
  }
  return settled;
}

export function coversStanding(row: Row | undefined, { problem }: ProblemReason): boolean {
  const notice = row?.type === "notice" ? row : null;
  return (
    notice !== null &&
    (noticeReason(notice.data)?.problem === problem ||
      (notice.subtype === "delivery_failed" && MACHINE_AWAY.has(problem)))
  );
}

export function openNotice(rows: readonly Row[], standing: string | undefined): string | null {
  for (let index = rows.length - 1; index >= 0; index--) {
    const row = rows[index];
    if (row === undefined || row.type === "user" || row.type === "assistant") {
      return null;
    }
    if (row.type === "signin" || isNotice(row, "delivery_failed", "sign_in_needed", "accounts_exhausted")) {
      return row.key;
    }
    if (isNotice(row, "limit_resume", "account_switch")) {
      return null;
    }
    const limited = asNotice(row, "account_limited");
    if (limited !== null) {
      return accountIn(limited.data) === null ? row.key : null;
    }
    const retry = asNotice(row, "delivery_retry");
    if (retry !== null) {
      return standing !== undefined && noticeReason(retry.data)?.problem === standing ? row.key : null;
    }
  }
  return null;
}

export function droppedOutOfReach(rows: readonly Row[]): string | null {
  const last = rows.at(-1);
  const dropped = last === undefined ? null : asNotice(last, "delivery_dropped");
  return dropped !== null && unreachedOf(dropped.data) !== null ? dropped.key : null;
}

export function unreachedOf(data: unknown): ProblemReason | null {
  return typeof data === "object" && data !== null ? reasonOf(Reflect.get(data, "unreached")) : null;
}

export function NoticeCard({
  i18n,
  title,
  text,
  said,
  fix,
  command,
  details,
  onFix,
  onTakeBack,
}: {
  readonly i18n: I18n;
  readonly title: string;
  readonly text: string;
  readonly said?: string | undefined;
  readonly fix?: Fix | undefined;
  readonly command?: string | undefined;
  readonly details?: string | undefined;
  readonly onFix?: ((fix: Fix) => void) | undefined;
  readonly onTakeBack?: NoticeActions["onTakeBack"];
}) {
  const Icon = fix === "accounts" || fix === "addAccount" ? KeyRound : CircleAlert;
  return (
    <div className="alert alert-soft alert-warning chat-notice" role="alert">
      <Icon />
      <div className="alert-title">{title}</div>
      {said === undefined || said === "" ? null : <div className="alert-desc notice-said">{said}</div>}
      <div className="alert-desc">{text}</div>
      {command === undefined ? null : (
        <CopyLine text={command} label={i18n.t("chat.copyLine")} copiedLabel={i18n.t("chat.copied")} />
      )}
      {details === undefined ? null : (
        <details className="notice-more">
          <summary>{i18n.t("chat.notice.details")}</summary>
          <pre className="code-block">{details}</pre>
        </details>
      )}
      <div className="notice-acts">
        {fix === undefined || onFix === undefined ? null : (
          <button type="button" className="btn btn-outline btn-sm" onClick={() => onFix(fix)}>
            {i18n.t(`chat.fix.${fix}`)}
          </button>
        )}
        {onTakeBack === undefined ? null : (
          <button type="button" className="btn btn-outline btn-sm" onClick={() => void onTakeBack()}>
            {i18n.t("chat.notice.takeBack")}
          </button>
        )}
      </div>
    </div>
  );
}

const SENDS_AGAIN = /send|gönder/i;

export function noticeText(i18n: I18n, reason: ProblemReason, member = false): Problem {
  const text = reasonText(i18n, reason, "machine_offline");
  return member && FOR_MANAGERS.has(reason.problem)
    ? { ...text, next: i18n.t("chat.notice.askManagers") }
    : text;
}

export function gaveUpNext(i18n: I18n, reason: ProblemReason, next: string | undefined): string | undefined {
  return STILL_TRYING.has(reason.problem) ? i18n.t("chat.notice.gaveUp") : next;
}

function restOf(i18n: I18n, reason: ProblemReason, next: string | undefined, after: After): string {
  if (reason.problem === "machine_away") {
    return i18n.t("chat.notice.awayNext");
  }
  if (after === "waits") {
    const waits = i18n.t("chat.notice.waits");
    return next === undefined || !NEEDS_ADVICE.has(reason.problem) ? waits : `${next} ${waits}`;
  }
  return after === null ? (next ?? "") : sendAgain(i18n, next);
}

export function sendAgain(i18n: I18n, next: string | undefined): string {
  if (next === undefined) {
    return i18n.t("chat.notice.fixAndResend");
  }
  return SENDS_AGAIN.test(next) ? next : `${next} ${i18n.t("chat.notice.resend")}`;
}

export function reasonCard(
  i18n: I18n,
  reason: ProblemReason,
  after: After,
  { onFix, onTakeBack, member }: NoticeActions,
  details?: string,
): ReactNode {
  const { why, next } = noticeText(i18n, reason, member);
  return (
    <NoticeCard
      i18n={i18n}
      title={why}
      text={restOf(i18n, reason, next, after)}
      fix={FIXES.get(reason.problem)}
      command={reason.problem === "claude_missing" ? INSTALL_CLAUDE : undefined}
      details={details}
      onFix={onFix}
      onTakeBack={after === "waits" ? onTakeBack : undefined}
    />
  );
}

export function StandingProblem({
  i18n,
  reason,
  covered,
  waits,
  seenAt,
  ...actions
}: NoticeActions & {
  readonly i18n: I18n;
  readonly covered: boolean;
  readonly seenAt?: string | undefined;
  readonly reason: ProblemReason | null;
  readonly waits: boolean;
}) {
  const [last, setLast] = useState(reason);
  if (reason !== null && reason !== last) {
    setLast(reason);
  }
  const passing = last !== null && MACHINE_AWAY.has(last.problem);
  const late = useLater(reason !== null, passing ? PASSING_MS : STANDING_MS, passing ? CARD_HOLD_MS : 0);
  const shown = waits && reason !== null ? reason : late ? (passing ? last : reason) : null;
  if (covered || shown === null) {
    return null;
  }
  const { machine, version } = shown.params ?? {};
  const seen =
    shown.problem === "claude_too_old" &&
    seenAt !== undefined &&
    machine !== undefined &&
    version !== undefined;
  return (
    <div className="log-problem">
      {seen ? (
        <NoticeCard
          i18n={i18n}
          title={i18n.t("chat.notice.lastSeen", { time: seenAt, machine, version })}
          text={`${noticeText(i18n, shown).next ?? ""} ${i18n.t("chat.notice.ifUpdated")}`.trim()}
          fix={FIXES.get(shown.problem)}
          onFix={actions.onFix}
        />
      ) : (
        reasonCard(i18n, shown, waits ? "waits" : null, actions)
      )}
    </div>
  );
}
