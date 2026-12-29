import type { Transport } from "@apex-hub/machine-ssh";
import {
  attachShell,
  directShell,
  endShell,
  type Shell,
  ShellError,
  type ShellEvents,
  startShell,
} from "@apex-hub/machine-terminals";
import { type HubError, refuse } from "@apex-hub/protocol";
import {
  TERMINALS_EACH,
  type TerminalClosed,
  type TerminalFit,
  type TerminalSummary,
} from "@apex-hub/protocol/terminals";
import type { HostSocket, Logger, ServiceKey } from "@apex-hub/server-kernel";
import { serviceKey } from "@apex-hub/server-kernel";
import { type LiveRow, LiveTerminal } from "./live";
import type { KeptRow, TerminalStore } from "./store";

const END_TRY_MS = 60_000;
const END_KEEP_MS = 24 * 60 * 60 * 1000;
const CLOSE_WAIT_MS = 8000;
const FORGOTTEN_MS = 14 * 24 * 60 * 60 * 1000;
const SWEEP_MS = 60 * 60 * 1000;
const START_AT_ONCE = 4;

export interface TerminalPlace {
  readonly grantId: string;
  readonly cwd: string;
}

export interface TerminalsDeps {
  readonly hubId: string;
  readonly store: TerminalStore;
  readonly now: () => number;
  readonly log: Logger;
  readonly transport: (grantId: string, purpose?: "cleanup") => Transport;
  readonly holds: (userId: string, grantId: string) => boolean;
  readonly machineName: (grantId: string) => string;
  readonly refusal: (grantId: string, error: unknown) => HubError;
}

export interface Terminals {
  open(userId: string, id: string, place: TerminalPlace, size: TerminalFit): Promise<TerminalSummary>;
  placeOf(userId: string, id: string): TerminalPlace;
  list(userId: string): readonly TerminalSummary[];
  close(userId: string, id: string, sure: boolean): TerminalClosed;
  socket(userId: string, id: string): HostSocket;
  settleGrant(grantId: string, waitMs?: number): Promise<boolean>;
  signedOut(userId: string): void;
  sweep(): void;
  start(): Promise<void>;
  stop(): Promise<void>;
}

export const TERMINALS: ServiceKey<Terminals> = serviceKey<Terminals>("terminals", "api");

const gone: HostSocket = {
  open(link) {
    link.send(JSON.stringify({ t: "end", how: "gone", code: null, quick: false }));
    link.close(1000, "no such terminal");
  },
  message: () => undefined,
  close: () => undefined,
};

export function createTerminals(deps: TerminalsDeps): Terminals {
  const { store, hubId, log, now } = deps;
  const live = new Map<string, LiveTerminal>();
  const opening = new Map<string, { readonly userId: string; readonly done: Promise<TerminalSummary> }>();
  const ending = new Map<string, { readonly grantId: string; readonly done: Promise<boolean> }>();
  let ender: ReturnType<typeof setTimeout> | null = null;
  let sweeper: ReturnType<typeof setInterval> | null = null;
  let stopped = false;

  const mine = (userId: string, id: string): LiveTerminal | null => {
    const terminal = live.get(id);
    return terminal !== undefined &&
      terminal.row.userId === userId &&
      deps.holds(userId, terminal.row.grantId)
      ? terminal
      : null;
  };

  const make = (row: LiveRow, size: TerminalFit): LiveTerminal =>
    new LiveTerminal(row, size, {
      now,
      attach: (offset, _size, events) =>
        attachShell(deps.transport(row.grantId), hubId, row.id, offset, events),
      isGone: (error) => error instanceof ShellError && error.code === "gone",
      machineName: () => deps.machineName(row.grantId),
      allowed: () => deps.holds(row.userId, row.grantId),
      used: () => store.used(row.id, now()),
      over: (terminal) => {
        if (live.get(row.id) === terminal) {
          live.delete(row.id);
        }
        store.drop(row.id);
      },
      away: (error) => log.info("a terminal waits for its machine", { terminal: row.id, error }),
    });

  const starter =
    (row: LiveRow) =>
    async (_offset: number, size: TerminalFit, events: ShellEvents): Promise<Shell> => {
      const transport = deps.transport(row.grantId);
      try {
        return await startShell(transport, hubId, row, size, events);
      } catch (error) {
        if (error instanceof ShellError && error.code === "no_python") {
          store.drop(row.id);
          return directShell(transport, row.cwd, size, events);
        }
        throw error;
      }
    };

  const whyNot = (grantId: string, error: unknown): HubError => {
    if (!(error instanceof ShellError)) {
      return deps.refusal(grantId, error);
    }
    return error.code === "folder"
      ? refuse("folder_missing")
      : refuse("terminal_failed", { machine: deps.machineName(grantId), detail: error.message });
  };

  const begin = async (row: LiveRow, size: TerminalFit): Promise<TerminalSummary> => {
    const terminal = make(row, size);
    store.add(row);
    try {
      await terminal.connect(starter(row));
    } catch (error) {
      store.drop(row.id);
      await terminal.leave();
      throw whyNot(row.grantId, error);
    }
    live.set(row.id, terminal);
    return terminal.summary();
  };

  const finishOff = (row: KeptRow): Promise<boolean> => {
    const known = ending.get(row.id);
    if (known !== undefined) {
      return known.done;
    }
    const work = async (): Promise<boolean> => {
      try {
        const over = await endShell(deps.transport(row.grantId, "cleanup"), hubId, row.id);
        if (over) {
          store.drop(row.id);
        }
        return over;
      } catch (error) {
        log.info("a closed terminal is ended later", { terminal: row.id, error });
        if ((row.closedAt ?? now()) < now() - END_KEEP_MS) {
          store.drop(row.id);
        }
        return false;
      }
    };
    const done = work().finally(() => {
      ending.delete(row.id);
      laterEnds();
    });
    ending.set(row.id, { grantId: row.grantId, done });
    return done;
  };

  function laterEnds(): void {
    if (
      ender !== null ||
      stopped ||
      !store.all().some((row) => row.closedAt !== null && !ending.has(row.id))
    ) {
      return;
    }
    ender = setTimeout(() => {
      ender = null;
      for (const row of store.all()) {
        if (row.closedAt !== null) {
          void finishOff(row);
        }
      }
    }, END_TRY_MS);
  }

  const shut = async (terminal: LiveTerminal, waitMs: number): Promise<boolean> => {
    const { row, kept } = terminal;
    live.delete(row.id);
    if (kept) {
      store.closed(row.id, now());
    }
    if (terminal.up) {
      terminal.close();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<false>((resolve) => {
        timer = setTimeout(() => resolve(false), waitMs);
      });
      const over = await Promise.race([terminal.done.then(() => true as const), late]);
      clearTimeout(timer);
      if (over) {
        return true;
      }
    }
    await terminal.abandon();
    const left = kept ? store.all().find(({ id }) => id === row.id) : undefined;
    return left === undefined ? true : finishOff(left);
  };

  const sweep = (): void => {
    for (const row of store.all()) {
      const terminal = live.get(row.id);
      if (terminal?.up && !terminal.watched && terminal.busy === null && row.usedAt < now() - FORGOTTEN_MS) {
        log.info("a forgotten terminal is closed", { terminal: row.id });
        void shut(terminal, CLOSE_WAIT_MS).catch(() => undefined);
      }
    }
  };

  return {
    open(userId, id, place, size) {
      const known = mine(userId, id);
      if (known !== null) {
        return Promise.resolve(known.summary());
      }
      const already = opening.get(id);
      if (already?.userId === userId) {
        return already.done;
      }
      if (already !== undefined || live.has(id) || store.all().some((row) => row.id === id)) {
        return Promise.reject(refuse("terminal_gone"));
      }
      const open =
        [...live.values()].filter((terminal) => terminal.row.userId === userId).length +
        [...opening.values()].filter((entry) => entry.userId === userId).length;
      if (open >= TERMINALS_EACH) {
        return Promise.reject(refuse("terminals_full", { count: open }));
      }
      const done = begin({ id, userId, ...place, createdAt: now() }, size).finally(() => opening.delete(id));
      opening.set(id, { userId, done });
      return done;
    },
    placeOf(userId, id) {
      const terminal = mine(userId, id);
      if (terminal === null) {
        throw refuse("terminal_gone");
      }
      const { grantId, cwd } = terminal.summary();
      return { grantId, cwd };
    },
    list: (userId) =>
      [...live.values()]
        .filter(({ row }) => mine(userId, row.id) !== null)
        .map((terminal) => terminal.summary())
        .sort((a, b) => a.createdAt - b.createdAt),
    close(userId, id, sure) {
      const terminal = mine(userId, id);
      if (terminal === null) {
        return { busy: null };
      }
      if (!sure && terminal.busy !== null) {
        return { busy: terminal.busy };
      }
      void shut(terminal, CLOSE_WAIT_MS).catch((error: unknown) =>
        log.warn("closing a terminal failed", { terminal: id, error }),
      );
      return { busy: null };
    },
    socket: (userId, id) => mine(userId, id)?.viewer() ?? gone,
    async settleGrant(grantId, waitMs = CLOSE_WAIT_MS) {
      const open = [...live.values()].filter(({ row }) => row.grantId === grantId);
      const over = await Promise.all(open.map((terminal) => shut(terminal, waitMs)));
      const left = store.all().filter((row) => row.grantId === grantId);
      const ended = await Promise.all(
        left.map(async (row) => {
          const early = ending.has(row.id);
          return (await finishOff(row)) || (early && (await finishOff(row)));
        }),
      );
      return [...over, ...ended].every(Boolean);
    },
    signedOut(userId) {
      for (const terminal of live.values()) {
        if (terminal.row.userId === userId) {
          terminal.dropViewers(4001, "signed out");
        }
      }
    },
    sweep,
    async start() {
      sweeper = setInterval(sweep, SWEEP_MS);
      const rows = store.all();
      const waiting = rows.filter((row) => row.closedAt === null);
      for (const row of rows) {
        if (row.closedAt !== null) {
          void finishOff(row);
        }
      }
      for (const row of waiting) {
        live.set(row.id, make(row, { cols: 80, rows: 24 }));
      }
      const next = async (): Promise<void> => {
        for (let row = waiting.shift(); row !== undefined && !stopped; row = waiting.shift()) {
          await live.get(row.id)?.begin();
        }
      };
      await Promise.all(Array.from({ length: START_AT_ONCE }, next));
    },
    async stop() {
      stopped = true;
      if (ender !== null) {
        clearTimeout(ender);
      }
      if (sweeper !== null) {
        clearInterval(sweeper);
      }
      const all = [...live.values()];
      live.clear();
      await Promise.all(all.map((terminal) => terminal.leave().catch(() => undefined)));
    },
  };
}
