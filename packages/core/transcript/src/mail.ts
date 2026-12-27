import { withoutEscapes } from "./escapes";
import { withVisibleSigns } from "./signs";

type Json = Readonly<Record<string, unknown>>;

export const MAIL_TOOL = "SendMessage";

const NAME_CHARS = 200;
const ADDRESS = /^(?:uds|bridge):/;
const REF = / \[[0-9a-f]{4,}\]$/;

const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const textOf = (value: unknown): string | null =>
  typeof value === "string" && value.trim() !== "" ? value.trim() : null;

const nameOf = (value: unknown): string | null => {
  const name = textOf(value);
  return name === null ? null : withVisibleSigns(withoutEscapes(name)).slice(0, NAME_CHARS);
};

export interface PeerMessage {
  readonly address: string | null;
  readonly from: string | null;
  readonly text: string;
}

export function peerMessageIn(json: Json): PeerMessage | null {
  const { origin } = json;
  if (json.type !== "user" || !isObject(origin) || origin.kind !== "peer" || textOf(origin.senderTaskId)) {
    return null;
  }
  return {
    address: textOf(origin.from),
    from: nameOf(origin.name),
    text: withoutEscapes(textOf(origin.body) ?? ""),
  };
}

export function isEcho(json: Json | null): boolean {
  if (json?.type !== "user" || isObject(json.local_command_run)) {
    return false;
  }
  const fromPeer = isObject(json.origin) && json.origin.kind === "peer";
  return (json.isReplay === true || fromPeer) && peerMessageIn(json) === null;
}

export interface HeldMessage {
  readonly id: string;
  readonly from: string | null;
  readonly state: "held" | "dropped" | "released";
  readonly modes: boolean;
}

export function heldMessageIn(json: Json): HeldMessage | null {
  const id = textOf(json.message_uuid);
  const { state } = json;
  return id === null || (state !== "held" && state !== "dropped" && state !== "released")
    ? null
    : { id, from: nameOf(json.from_name), state, modes: json.cause === "mode-mismatch" };
}

const MAIL_NEWS = /^Cross-session message (held|released|expired) [^(]*\(recipient: @([^)]+)\)/;

export function mailNewsIn(text: string): { readonly state: string; readonly to: string | null } | null {
  const [, state, to] = MAIL_NEWS.exec(text) ?? [];
  return state === undefined ? null : { state, to: nameOf(to) };
}

export interface Mail {
  readonly to: string | null;
  readonly agent: boolean;
  readonly watch: boolean;
  readonly text: string;
}

export function mailOf(
  input: unknown,
  peers: ReadonlyMap<string, string>,
  agentOf: (to: string) => string | null,
): Mail {
  const given = isObject(input) ? input : {};
  const to = textOf(given.to) ?? "";
  const agent = agentOf(to) ?? (given.recipient_kind === "agent" ? "" : null);
  const text = withoutEscapes(textOf(given.message) ?? "");
  return {
    to: nameOf(agent ?? peers.get(to) ?? (ADDRESS.test(to) ? "" : to.replace(REF, ""))),
    agent: agent !== null,
    watch: text === "" && given.notify_when_idle === true,
    text,
  };
}

export function sentIn(text: string): { readonly ok: boolean; readonly said: string } | null {
  try {
    const json: unknown = JSON.parse(text);
    return isObject(json) && typeof json.success === "boolean"
      ? { ok: json.success, said: textOf(json.message) ?? "" }
      : null;
  } catch {
    return null;
  }
}
