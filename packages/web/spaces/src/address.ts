export interface SshAddress {
  readonly user: string;
  readonly host: string;
  readonly port?: number;
  readonly jumps: readonly string[];
}

export type AddressField = "address" | "jump" | "port";

export interface AddressTrouble {
  readonly field: AddressField;
  readonly key:
    | "alias"
    | "noUser"
    | "user"
    | "host"
    | "words"
    | "port"
    | "jumpUser"
    | "jumpWords"
    | "otherUser";
  readonly name: string;
}

export type AddressCheck =
  | { readonly address: SshAddress; readonly trouble: null }
  | { readonly address: null; readonly trouble: AddressTrouble | null };

const USER = /^[a-z_][a-z0-9_-]{0,31}$/;
const HOST = /^[A-Za-z0-9.-]{1,253}$|^\[[0-9A-Fa-f:.]+\]$/;
const BARE_IPV6 = /^[0-9A-Fa-f]*:[0-9A-Fa-f:.]*:[0-9A-Fa-f:.]*$/;
const PLAIN_FLAG = /^-[46AaCfGgKkMNnqsTtVvXxYy]+$/;

const LOOPBACK = /^(localhost|127(\.\d{1,3}){3}|\[?::1\]?)$/i;

export function isLoopback(host: string): boolean {
  return LOOPBACK.test(host);
}

export function nameFor(host: string): string {
  const plain = host.replace(/[[\]]/g, "").replaceAll(":", "-");
  return plain.replace(/^[^\p{L}\p{N}]+/u, "").slice(0, 64) || "machine";
}

function portOf(text: string | undefined): number | undefined | null {
  if (text === undefined || text === "") {
    return undefined;
  }
  const value = Number(text);
  return Number.isInteger(value) && value >= 1 && value <= 65535 ? value : null;
}

const refused = (field: AddressField, key: AddressTrouble["key"], name = ""): AddressCheck => ({
  address: null,
  trouble: { field, key, name },
});

function jumpTrouble(jumps: readonly string[]): AddressTrouble["key"] | null {
  for (const hop of jumps) {
    if (/\s/.test(hop)) {
      return "jumpWords";
    }
    const at = hop.lastIndexOf("@");
    if (at < 1) {
      return "jumpUser";
    }
    const [, host = "", port] = /^(\[[^\]]*\]|[^:]*)(?::(.*))?$/.exec(hop.slice(at + 1)) ?? [];
    if (!USER.test(hop.slice(0, at)) || !HOST.test(host) || portOf(port) === null) {
      return "jumpWords";
    }
  }
  return null;
}

export function checkAddress(raw: string, jump = "", portText = ""): AddressCheck {
  const words = raw
    .trim()
    .split(/\s+/)
    .filter((word) => word !== "");
  const jumps = jump
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry !== "");
  let port = portOf(portText.trim());
  if (port === null) {
    return refused("port", "port");
  }
  if (words[0] === "ssh") {
    words.shift();
  }
  let target: string | undefined;
  let login = "";
  for (let index = 0; index < words.length; index++) {
    const word = words[index] ?? "";
    if (word === "-J") {
      jumps.push(...(words[index + 1] ?? "").split(",").filter((entry) => entry !== ""));
      index += 1;
    } else if (word === "-p") {
      port = portOf(words[index + 1]);
      index += 1;
    } else if (word === "-l") {
      login = words[index + 1] ?? "";
      index += 1;
    } else if (word === "-i") {
      index += 1;
    } else if (word.startsWith("-") && !PLAIN_FLAG.test(word)) {
      return refused("address", "words", word);
    } else if (!word.startsWith("-") && target === undefined) {
      target = word;
    } else if (!word.startsWith("-")) {
      return refused("address", "words", word);
    }
  }
  if (target === undefined) {
    return { address: null, trouble: null };
  }
  const at = target.lastIndexOf("@");
  const user = at < 0 ? login : target.slice(0, at);
  let host = at < 0 ? target : target.slice(at + 1);
  if (BARE_IPV6.test(host)) {
    host = `[${host}]`;
  }
  const colon = /^(\[[^\]]*\]|[^:]*):(.*)$/.exec(host);
  if (colon !== null && !HOST.test(host)) {
    host = colon[1] ?? host;
    port = portOf(colon[2]);
  }
  if (port === null) {
    return refused("address", "port");
  }
  if (user === "") {
    return /[.:]/.test(host) ? refused("address", "noUser", host) : refused("address", "alias", host);
  }
  if (!USER.test(user)) {
    return refused("address", "user", user);
  }
  if (!HOST.test(host)) {
    return refused("address", "host", host);
  }
  const hop = jumpTrouble(jumps);
  if (hop !== null) {
    return refused("jump", hop);
  }
  return { address: { user, host, ...(port === undefined ? {} : { port }), jumps }, trouble: null };
}

export function parseAddress(raw: string, jump = "", portText = ""): SshAddress | null {
  return checkAddress(raw, jump, portText).address;
}

export function checkHost(user: string, raw: string, jump: string, portText: string): AddressCheck {
  const text = raw.trim();
  const found = checkAddress(text === "" || text.includes("@") ? text : `${user}@${text}`, jump, portText);
  return found.address === null || found.address.user === user
    ? found
    : refused("address", "otherUser", user);
}
