import { errorText } from "@apex-hub/machine-ssh";
import { cleanProbeError, type UsageProbe, VaultError } from "@apex-hub/machine-vault";
import type { ErrorDetail } from "@apex-hub/protocol";
import type { Logger } from "@apex-hub/server-kernel";
import type { UsageStore } from "./usage";

export const PROBE_TICK_MS = 15_000;
export const TOKEN_LIFETIME_MS = 365 * 86_400_000;

export interface MeterAccount {
  readonly id: string;
  readonly userId: string;
  readonly createdAt: number;
  readonly holders: readonly string[];
}

export interface UsageMeterDeps {
  readonly everyMs: number | null;
  readonly now: () => number;
  readonly log: Logger;
  readonly usage: UsageStore;
  readonly accountIds: (userId: string) => readonly string[];
  readonly account: (accountId: string) => MeterAccount | null;
  readonly busy: () => ReadonlySet<string>;
  readonly ready: (grantId: string) => boolean;
  readonly probe: (grantId: string, accountId: string) => Promise<UsageProbe>;
  readonly unreached: ErrorDetail;
  readonly whyFailed: (grantId: string, probe: UsageProbe & { readonly ok: false }) => ErrorDetail;
  readonly whyUnreached: (grantId: string, error: unknown) => ErrorDetail;
  readonly missing: (accountId: string, grantId: string) => void;
  readonly limited: (accountId: string, info: object, startedAt: number) => void;
  readonly changed: (userId: string) => void;
}

export interface UsageMeter {
  focus(userId: string, focused: boolean): void;
  turnEnded(accountId: string): void;
  measureDue(): Promise<void>;
  stop(): void;
}

type Outcome =
  | {
      readonly kind: "answered";
      readonly grantId: string;
      readonly probe: UsageProbe;
      readonly startedAt: number;
    }
  | { readonly kind: "unreached"; readonly text: string; readonly reason: ErrorDetail }
  | { readonly kind: "dropped" };

export function createUsageMeter(deps: UsageMeterDeps): UsageMeter {
  const { everyMs, usage, log } = deps;
  const tickMs = everyMs === null ? null : Math.min(PROBE_TICK_MS, everyMs);
  const focused = new Set<string>();
  const turnEnds = new Map<string, number>();
  let timer: ReturnType<typeof setTimeout> | null = null;
  const lanes = new Map<string, { again: boolean; readonly done: Promise<void> }>();
  let stopped = false;

  const due = (account: MeterAccount, at: number, every: number): boolean => {
    if (at >= account.createdAt + TOKEN_LIFETIME_MS || account.holders.length === 0) {
      return false;
    }
    const last = Math.max(
      usage.lastAttempt(account.id) ?? 0,
      usage.measuredAt(account.id) ?? 0,
      turnEnds.get(account.id) ?? 0,
    );
    return at - last >= every && !deps.busy().has(account.id);
  };

  const wanted = (account: MeterAccount): boolean =>
    !stopped && focused.has(account.userId) && !deps.busy().has(account.id);

  const reach = async (account: MeterAccount): Promise<Outcome> => {
    const ready = account.holders.filter((grantId) => deps.ready(grantId));
    const others = account.holders.filter((grantId) => !ready.includes(grantId));
    let text = "no machine that holds this account could be reached";
    let reason = deps.unreached;
    let tried = false;
    for (const grantId of [...ready, ...others]) {
      if (tried && !wanted(account)) {
        return { kind: "dropped" };
      }
      tried = true;
      const startedAt = deps.now();
      try {
        return { kind: "answered", grantId, probe: await deps.probe(grantId, account.id), startedAt };
      } catch (error) {
        if (stopped) {
          return { kind: "unreached", text, reason };
        }
        const missing = error instanceof VaultError && error.code === "missing";
        if (missing) {
          deps.missing(account.id, grantId);
        }
        text = missing ? "the token copy is missing on the machine" : cleanProbeError(errorText(error));
        reason = deps.whyUnreached(grantId, error);
        log.warn("usage probe could not run on a machine", { accountId: account.id, grantId, reason: text });
      }
    }
    return { kind: "unreached", text, reason };
  };

  const settle = (account: MeterAccount, outcome: Outcome): void => {
    const at = deps.now();
    if (outcome.kind === "dropped") {
      return;
    }
    if (outcome.kind === "unreached") {
      usage.failed(account.id, null, outcome.text, outcome.reason, at);
    } else if (outcome.probe.ok) {
      if (usage.record(account.id, outcome.probe.info, at, "replace")) {
        usage.succeeded(account.id, outcome.grantId);
        deps.limited(account.id, outcome.probe.info, outcome.startedAt);
      }
    } else {
      const { grantId, probe } = outcome;
      usage.failed(account.id, grantId, probe.error, deps.whyFailed(grantId, probe), at);
      log.warn("usage probe failed", {
        accountId: account.id,
        grantId: outcome.grantId,
        reason: outcome.probe.error,
      });
    }
    deps.changed(account.userId);
  };

  const measure = async (userId: string, accountId: string, every: number): Promise<void> => {
    const account = deps.account(accountId);
    const at = deps.now();
    if (account === null || account.userId !== userId || !due(account, at, every)) {
      return;
    }
    usage.attempted(account.id, at);
    const outcome = await reach(account);
    if (stopped || deps.account(accountId) === null) {
      return;
    }
    settle(account, outcome);
  };

  const round = async (userId: string): Promise<void> => {
    if (everyMs === null) {
      return;
    }
    for (const accountId of deps.accountIds(userId)) {
      if (stopped || !focused.has(userId)) {
        return;
      }
      try {
        await measure(userId, accountId, everyMs);
      } catch (error) {
        if (!stopped) {
          log.error("usage measurement failed", { accountId, error });
        }
      }
    }
  };

  const laneOf = (userId: string): Promise<void> => {
    const running = lanes.get(userId);
    if (running !== undefined) {
      running.again = true;
      return running.done;
    }
    const run = async (): Promise<void> => {
      await Promise.resolve();
      do {
        lane.again = false;
        try {
          await round(userId);
        } catch (error) {
          if (!stopped) {
            log.error("usage round failed", { error });
          }
        }
      } while (lane.again && !stopped);
      lanes.delete(userId);
    };
    const lane = { again: false, done: run() };
    lanes.set(userId, lane);
    return lane.done;
  };

  const measureDue = async (): Promise<void> => {
    await Promise.all([...focused].map(laneOf));
  };

  const clear = (): void => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };

  const schedule = (delay: number): void => {
    clear();
    if (stopped || tickMs === null || focused.size === 0) {
      return;
    }
    timer = setTimeout(() => {
      timer = null;
      void measureDue();
      schedule(tickMs);
    }, delay);
    timer.unref();
  };

  return {
    focus(userId, on) {
      if (on && !focused.has(userId)) {
        focused.add(userId);
        schedule(0);
      } else if (!on && focused.delete(userId) && focused.size === 0) {
        clear();
      }
    },
    turnEnded(accountId) {
      turnEnds.set(accountId, deps.now());
    },
    measureDue,
    stop() {
      stopped = true;
      clear();
    },
  };
}
