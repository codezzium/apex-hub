import { HUB_SERVER } from "./file-refs";

const TROUBLES = ["failed", "needs-auth"] as const;

export interface McpTrouble {
  readonly name: string;
  readonly state: (typeof TROUBLES)[number];
}

const MOST_READ = 1000;
const MOST_TROUBLES = 20;
const NAME_CHARS = 200;
const HIDDEN_IN_NAME = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/gu;

export function shownName(name: string): string {
  const shown = name.replace(HIDDEN_IN_NAME, "\ufffd");
  return shown.length <= NAME_CHARS ? shown : `${shown.slice(0, NAME_CHARS - 1).replace(/\p{Cs}$/u, "")}…`;
}

export function namedServers(raw: unknown): ReadonlyMap<string, object> {
  const named = new Map<string, object>();
  for (const entry of Array.isArray(raw) ? raw.slice(0, MOST_READ) : []) {
    const name: unknown = typeof entry === "object" && entry !== null ? Reflect.get(entry, "name") : null;
    if (typeof name === "string" && name !== "" && name !== HUB_SERVER) {
      named.set(shownName(name), entry);
    }
  }
  return named;
}

export function troublesIn(
  servers: readonly { readonly name: string; readonly state: string }[],
): McpTrouble[] {
  return TROUBLES.flatMap((state) =>
    servers.filter((server) => server.state === state).map(({ name }) => ({ name, state })),
  ).slice(0, MOST_TROUBLES);
}

export function mcpTroubles(raw: unknown): McpTrouble[] {
  return troublesIn(
    [...namedServers(raw)].map(([name, entry]) => ({ name, state: String(Reflect.get(entry, "status")) })),
  );
}

export function sameTroubles(a: readonly McpTrouble[], b: readonly McpTrouble[]): boolean {
  return (
    a.length === b.length && a.every(({ name, state }, at) => b[at]?.name === name && b[at]?.state === state)
  );
}

export function isTrouble(value: unknown): value is McpTrouble {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const state: unknown = Reflect.get(value, "state");
  return typeof Reflect.get(value, "name") === "string" && TROUBLES.some((known) => known === state);
}
