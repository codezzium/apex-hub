import { namedServers, withoutEscapes } from "@apex-hub/core-transcript";
import { MCP_STATES, type McpServer, type McpState } from "@apex-hub/protocol";
import { withoutTokens } from "./tokens";

const MOST_SERVERS = 100;
const ERROR_CHARS = 300;
const ERROR_READ_CHARS = 4000;
const SIGN_IN_CHARS = 4000;
const CALLBACK_CHARS = 8000;
const CONFIG_READ_CHARS = 20_000;
const SHORTEST_SECRET = 8;
const PRIVATE_FLAG = /^--?[\w-]*(?:auth|credential|header|key|pass|secret|token)[\w-]*$/i;

const HIDDEN = /[\p{Cf}\p{Cs}]|(?!\s)\p{Cc}/gu;
const SCOPE = /^[a-z][a-z-]{0,39}$/i;
const ADDRESS = /https?(?::|%3a)(?:[\\/]|%2f)\S*/gi;
const CLOSING = /["'`)\]}>.,:;!?…]{1,3}$/;
const HOST = /^(?:[a-z0-9._-]+|\[[0-9a-f:.]+\])$/;
const NO_ORIGIN = "https://…";
const AROUND = /^[\s"'`“”‘’«»<]{1,9}|[\s"'`“”‘’«»>]{1,9}$/g;
const CALLBACK =
  /^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\]):\d{1,5}[/?](?:(?![\s\\])[^\p{Cc}\p{Cf}\p{Cs}])*$/iu;

const RANK: Readonly<Record<McpState, number>> = {
  failed: 0,
  "needs-auth": 1,
  connected: 2,
  pending: 2,
  disabled: 2,
};
const byName = new Intl.Collator("en", { numeric: true, sensitivity: "base" });

type Named = Pick<McpServer, "name" | "state">;

const troubleFirst = (a: Named, b: Named): number =>
  RANK[a.state] - RANK[b.state] || byName.compare(a.name, b.name);

function objectOf(value: unknown): object | null {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value : null;
}

const textOf = (value: unknown): string => (typeof value === "string" ? value : "");

function shortened(text: string, most: number): string {
  return text.length <= most ? text : `${text.slice(0, most - 1).replace(/\p{Cs}$/u, "")}…`;
}

function privateArgs(raw: unknown): string[] {
  const args = Array.isArray(raw) ? raw.map(textOf) : [];
  return args.flatMap((arg, index) => {
    const [flag = "", ...value] = arg.split("=");
    return PRIVATE_FLAG.test(args[index - 1] ?? "")
      ? [arg]
      : value.length > 0 && PRIVATE_FLAG.test(flag)
        ? [value.join("=")]
        : [];
  });
}

function secretsOf(raw: unknown): string[] {
  const config = objectOf(raw) ?? {};
  const values = ["env", "headers"]
    .flatMap((key) => Object.values(objectOf(Reflect.get(config, key)) ?? {}))
    .map(textOf)
    .concat(privateArgs(Reflect.get(config, "args")))
    .join(" ");
  const url = URL.parse(textOf(Reflect.get(config, "url")));
  const inUrl = url === null ? "" : [url.username, url.password, url.pathname, url.search].join("/");
  return [
    ...values.slice(0, CONFIG_READ_CHARS).split(/\s+/),
    ...inUrl.slice(0, CONFIG_READ_CHARS).split(/[/?&=]+/),
  ]
    .filter((part) => part.length >= SHORTEST_SECRET)
    .sort((a, b) => b.length - a.length);
}

function originOnly(address: string): string {
  const closing = CLOSING.exec(address)?.[0] ?? "";
  const url = URL.parse(address.slice(0, address.length - closing.length));
  return `${url !== null && HOST.test(url.hostname) ? url.origin : NO_ORIGIN}${closing}`;
}

export function mcpErrorOf(raw: unknown, config?: unknown): string | null {
  const line = withoutEscapes(textOf(raw)).replace(HIDDEN, "").replace(/\s+/g, " ").trim();
  const read =
    line.length <= ERROR_READ_CHARS
      ? line
      : `${line.slice(0, Math.max(0, line.lastIndexOf(" ", ERROR_READ_CHARS)))}…`;
  const masked = secretsOf(config).reduce((text, secret) => text.replaceAll(secret, "***"), read);
  const text = withoutTokens(masked).replace(ADDRESS, originOnly);
  return text === "" ? null : shortened(text, ERROR_CHARS);
}

export function mcpServersOf(body: object): McpServer[] {
  return [...namedServers(Reflect.get(body, "mcpServers"))]
    .map(([name, entry]): McpServer => {
      const status: unknown = Reflect.get(entry, "status");
      const scope: unknown = Reflect.get(entry, "scope");
      const tools: unknown = Reflect.get(entry, "tools");
      const error = mcpErrorOf(Reflect.get(entry, "error"), Reflect.get(entry, "config"));
      return {
        name,
        state: MCP_STATES.find((known) => known === status) ?? (error === null ? "pending" : "failed"),
        scope: typeof scope === "string" && SCOPE.test(scope) ? scope : null,
        tools: Array.isArray(tools) ? tools.length : null,
        error,
      };
    })
    .sort(troubleFirst)
    .slice(0, MOST_SERVERS);
}

export function signInUrlOf(body: object): string | null {
  const raw: unknown = Reflect.get(body, "authUrl");
  const url = typeof raw === "string" && raw.length <= SIGN_IN_CHARS ? URL.parse(raw) : null;
  const usable =
    url !== null &&
    (url.protocol === "https:" || url.protocol === "http:") &&
    url.username === "" &&
    url.password === "" &&
    url.href.length <= SIGN_IN_CHARS;
  return usable ? url.href : null;
}

export function callbackAddress(text: string): string | null {
  const address = text.trim().replace(AROUND, "");
  if (address.length > CALLBACK_CHARS || !CALLBACK.test(address)) {
    return null;
  }
  const query = URL.parse(address)?.searchParams;
  const has = (name: string): boolean => (query?.get(name) ?? "") !== "";
  return (has("code") && has("state")) || has("error") ? address : null;
}
