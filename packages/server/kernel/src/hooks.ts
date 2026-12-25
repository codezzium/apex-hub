import type { Realm } from "@apex-hub/protocol";
import type { Logger } from "./log";

export interface HookMap {
  journalCommitted: { readonly sessionId: string; readonly fromSeq: number; readonly toSeq: number };
  sessionChanged: {
    readonly sessionId: string;
    readonly userId: string;
    readonly change: "created" | "updated" | "archived" | "deleted";
  };
  runStarted: { readonly runId: string; readonly sessionId: string; readonly machineId: string };
  runEnded: {
    readonly runId: string;
    readonly sessionId: string;
    readonly grantId: string;
    readonly accountId: string | null;
    readonly exitCode: number | null;
    readonly reason: string | null;
  };
  runStopAsked: { readonly sessionId: string };
  runPartial: {
    readonly sessionId: string;
    readonly runId: string;
    readonly message: string;
    readonly index: number;
    readonly text: string;
  };
  sessionState: { readonly sessionId: string };
  sessionNamed: { readonly sessionId: string; readonly title: string };
  sessionOpened: { readonly sessionId: string; readonly userId: string };
  machineUp: { readonly machineId: string };
  machineDown: { readonly machineId: string; readonly reason: string };
  chatLink: { readonly sessionId: string; readonly seq: number; readonly url: string };
  principalRevoked: { readonly realm: Realm; readonly principalId: string };
  grantAdded: { readonly grantId: string; readonly userId: string };
  grantRemoved: { readonly grantId: string; readonly userId: string };
  userFocus: { readonly userId: string; readonly focused: boolean };
  accountsChanged: { readonly userId: string };
  spacesChanged: { readonly userIds: readonly string[] };
  settingsChanged: { readonly userId: string };
}

export type HookName = keyof HookMap;
export type HookHandler<K extends HookName> = (payload: HookMap[K]) => void | Promise<void>;

export const HOOK_NAMES: readonly HookName[] = [
  "journalCommitted",
  "sessionChanged",
  "runStarted",
  "runEnded",
  "runStopAsked",
  "runPartial",
  "sessionState",
  "sessionNamed",
  "sessionOpened",
  "machineUp",
  "machineDown",
  "chatLink",
  "principalRevoked",
  "grantAdded",
  "grantRemoved",
  "userFocus",
  "accountsChanged",
  "spacesChanged",
  "settingsChanged",
];

interface Entry {
  readonly owner: string;
  readonly fn: (payload: unknown) => void | Promise<void>;
}

export interface HookBus {
  on<K extends HookName>(owner: string, name: K, fn: HookHandler<K>): void;
  emit<K extends HookName>(name: K, payload: HookMap[K]): Promise<void>;
  owners(name: HookName): readonly string[];
}

export function createHookBus(log: Logger): HookBus {
  const handlers = new Map<HookName, Entry[]>();
  return {
    on(owner, name, fn) {
      if (!HOOK_NAMES.includes(name)) {
        throw new Error(`unknown hook "${String(name)}"`);
      }
      const list = handlers.get(name) ?? [];
      list.push({ owner, fn: fn as Entry["fn"] });
      handlers.set(name, list);
    },
    async emit(name, payload) {
      const frozen = Object.freeze({ ...payload });
      for (const entry of handlers.get(name) ?? []) {
        try {
          await entry.fn(frozen);
        } catch (error) {
          log.error("hook handler failed", { hook: name, module: entry.owner, error });
        }
      }
    },
    owners(name) {
      return (handlers.get(name) ?? []).map((entry) => entry.owner);
    },
  };
}
