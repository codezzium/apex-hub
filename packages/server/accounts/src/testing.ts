import { slotPath } from "@apex-hub/machine-scripts";
import type {
  ExecResult,
  ProcessExit,
  RemoteProcess,
  StreamHandlers,
  Transport,
} from "@apex-hub/machine-ssh";
import { stubTransport } from "@apex-hub/machine-ssh/testing";
import {
  type AuthInfo,
  TOKEN_PATTERN,
  type UsageProbe,
  usageFrom,
  VaultError,
  type VaultPort,
} from "@apex-hub/machine-vault";

export type { VaultPort };

export interface UsageWindowInput {
  readonly utilization: number;
  readonly resetsAt: number;
  readonly status?: string;
}

export function rateInfo(
  windows: Readonly<Record<string, UsageWindowInput>>,
  extra: Readonly<Record<string, unknown>> = {},
): Record<string, unknown> {
  const entries = Object.entries(windows);
  const rejected = entries.find(([, window]) => window.status === "rejected");
  const [name, lead] = rejected ?? entries[0] ?? ["unknown", { utilization: 0, resetsAt: 0 }];
  return {
    status: rejected === undefined ? "allowed" : "rejected",
    resetsAt: Math.floor(lead.resetsAt / 1000),
    rateLimitType: name,
    overageStatus: "rejected",
    isUsingOverage: false,
    unifiedWindows: Object.fromEntries(
      entries.map(([key, window]) => [
        key,
        {
          utilization: window.utilization,
          resetsAt: Math.floor(window.resetsAt / 1000),
          status: window.status ?? "allowed",
        },
      ]),
    ),
    ...extra,
  };
}

export function probeOutput(info: object): Partial<ExecResult> {
  const lines = [
    { type: "system", subtype: "init", model: "claude-haiku-5-5" },
    { type: "rate_limit_event", rate_limit_info: info },
    { type: "result", subtype: "success", is_error: false, result: "OK" },
  ];
  return { code: 0, stdout: `${lines.map((line) => JSON.stringify(line)).join("\n")}\n` };
}

export type UsageScript = (
  grantId: string,
  token: string,
) => Partial<ExecResult> | Promise<Partial<ExecResult>>;

function spread(token: string, salt: number): number {
  let hash = salt;
  for (const char of token) {
    hash = (hash * 31 + char.charCodeAt(0)) % 10_007;
  }
  return hash;
}

export type VaultUse = "read" | "write" | "remove" | "identify";

export class MemoryVault {
  readonly slots = new Map<string, Map<string, string>>();
  readonly offline = new Set<string>();
  readonly calls: string[] = [];
  readonly readings = new Map<string, UsageScript>();
  anonymous = false;
  onUse: (use: VaultUse, grantId: string) => void | Promise<void> = () => undefined;
  removed: (grantId: string) => boolean = () => false;
  place: (grantId: string) => string = (grantId) => grantId;
  now: () => number = () => Date.now();

  constructor(private readonly hubId = "hub") {}

  private folder(grantId: string): Map<string, string> {
    if (this.offline.has(grantId)) {
      throw new VaultError("failed", "machine unreachable");
    }
    const place = this.place(grantId);
    let folder = this.slots.get(place);
    if (folder === undefined) {
      folder = new Map();
      this.slots.set(place, folder);
    }
    return folder;
  }

  reading(token: string): Partial<ExecResult> {
    const now = this.now();
    return probeOutput(
      rateInfo({
        five_hour: { utilization: ((spread(token, 7) % 90) + 5) / 100, resetsAt: now + 3 * 3_600_000 },
        seven_day: { utilization: ((spread(token, 13) % 60) + 2) / 100, resetsAt: now + 4 * 86_400_000 },
      }),
    );
  }

  tokenAt(path: string): string | null {
    for (const [, folder] of this.slots) {
      for (const [slotId, token] of folder) {
        if (slotPath(this.hubId, slotId) === path) {
          return token;
        }
      }
    }
    return null;
  }

  tokenFor(grantId: string, path: string): string | null {
    const folder = this.slots.get(this.place(grantId));
    for (const [slotId, token] of folder ?? []) {
      if (slotPath(this.hubId, slotId) === path) {
        return token;
      }
    }
    return null;
  }

  port(grantId: string, purpose?: "cleanup"): VaultPort {
    if (purpose !== "cleanup" && this.removed(grantId)) {
      throw new Error(`access ${grantId} is removed`);
    }
    return {
      write: async (slotId, token) => {
        this.calls.push(`write ${grantId} ${slotId}`);
        if (!TOKEN_PATTERN.test(token)) {
          throw new VaultError("invalid", "not a token");
        }
        this.folder(grantId).set(slotId, token);
        await this.onUse("write", grantId);
      },
      read: async (slotId) => {
        this.calls.push(`read ${grantId} ${slotId}`);
        await this.onUse("read", grantId);
        const token = this.folder(grantId).get(slotId);
        if (token === undefined) {
          throw new VaultError("missing", "no slot");
        }
        return token;
      },
      has: async (slotId) => this.folder(grantId).has(slotId),
      remove: async (slotId) => {
        this.calls.push(`remove ${grantId} ${slotId}`);
        await this.onUse("remove", grantId);
        this.folder(grantId).delete(slotId);
      },
      identify: async (slotId): Promise<AuthInfo> => {
        await this.onUse("identify", grantId);
        const token = this.folder(grantId).get(slotId);
        if (token === undefined) {
          throw new VaultError("missing", "no slot");
        }
        return this.anonymous
          ? { email: null, plan: null }
          : { email: `fake-${token.slice(-4).toLowerCase()}@example.test`, plan: "max" };
      },
      usage: async (slotId): Promise<UsageProbe> => {
        this.calls.push(`usage ${grantId} ${slotId}`);
        const token = this.folder(grantId).get(slotId);
        if (token === undefined) {
          throw new VaultError("missing", "no slot");
        }
        const script = this.readings.get(slotId);
        const raw = script === undefined ? this.reading(token) : await script(grantId, token);
        return usageFrom({ code: 0, signal: null, lost: false, stdout: "", stderr: "", ...raw });
      },
      path: (slotId) => slotPath(this.hubId, slotId),
    };
  }
}

export interface ScriptedLogin {
  readonly transport: Transport;
  readonly commands: string[];
  readonly writes: string[];
}

export function scriptedSetupToken(token: string, code = "fake-code"): ScriptedLogin {
  const commands: string[] = [];
  const writes: string[] = [];
  const esc = String.fromCharCode(27);
  const bel = String.fromCharCode(7);
  const url = "https://claude.ai/oauth/authorize?code=true&client_id=fake&state=s";
  const transport = stubTransport({
    stream: async (command: string | null, handlers: StreamHandlers) => {
      commands.push(command ?? "");
      const say = (text: string): void => handlers.onStdout?.(new TextEncoder().encode(text));
      let finish: (exit: ProcessExit) => void = () => undefined;
      let typed = "";
      const process: RemoteProcess = {
        done: new Promise<ProcessExit>((resolve) => {
          finish = resolve;
        }),
        write: async (data) => {
          const text = typeof data === "string" ? data : new TextDecoder().decode(data);
          writes.push(text);
          if (text !== "\r") {
            typed += text;
            return;
          }
          setTimeout(() => {
            const given = typed;
            typed = "";
            if (given === code) {
              say(`\r\nYour OAuth token:\r\n${esc}[1m${token}${esc}[0m\r\n`);
            } else if (given.startsWith("half")) {
              say(
                "\r ✘ That doesn't look like the full code.\r   Copy all of it, including the # in the middle.\r\n",
              );
            } else if (given.startsWith("offline")) {
              say(
                `\r\n${esc}[31mOAuth error: Couldn't get an answer from the sign-in service (EAI_AGAIN).${esc}[0m\r\n`,
              );
              finish({ code: 1, signal: null, lost: false });
            } else if (given.startsWith("drop")) {
              finish({ code: null, signal: null, lost: true });
            } else if (!given.startsWith("silent")) {
              say(`\r\n${esc}[31mOAuth error: Invalid code${esc}[0m\r\n`);
              finish({ code: 1, signal: null, lost: false });
            }
          }, 1);
        },
        end: () => undefined,
        signal: () => undefined,
        kill: async () => {
          finish({ code: null, signal: "KILL", lost: false });
          return { code: null, signal: "KILL", lost: false };
        },
        resize: () => undefined,
      };
      setTimeout(() => say(`Sign in:\r\n${esc}]8;;${url}${bel}${url}${esc}]8;;${bel}\r\nPaste code > `), 1);
      return process;
    },
  });
  return { transport, commands, writes };
}
