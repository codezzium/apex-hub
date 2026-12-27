import { withoutEscapes } from "./escapes";
import { type PeerMessage, peerMessageIn } from "./mail";

type Json = Readonly<Record<string, unknown>>;

export interface RecordLine {
  readonly uuid: string;
  readonly name: string;
  readonly parent: string | null;
  readonly type: "user" | "assistant" | "other";
  readonly side: boolean;
  readonly at: number | null;
  readonly json: Json;
}

export interface OutsideEvent {
  readonly kind: "user_input" | "assistant" | "user" | "system" | "result" | "command_lifecycle";
  readonly subtype: string | null;
  readonly visible: boolean;
  readonly opId: string | null;
  readonly ts: number;
  readonly payload: object;
}

export interface Outside {
  readonly events: readonly OutsideEvent[];
  readonly messages: number;
  readonly asked: string | null;
  readonly said: string | null;
  readonly from: number;
  readonly to: number;
  readonly newest: boolean;
  readonly whole: boolean;
  readonly working: boolean;
  readonly apart: number;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const COMMAND_NAME = /<command-name>([\s\S]*?)<\/command-name>/;
const COMMAND_ARGS = /<command-args>([\s\S]*?)<\/command-args>/;
const TYPED_SHELL = /<bash-input>([\s\S]*?)<\/bash-input>/;
const PRINTED = /<local-command-(?:stdout|stderr)>([\s\S]*?)<\/local-command-(?:stdout|stderr)>/;
const NOISE =
  /^<(?:system-reminder|local-command-|task-notification|bash-stdout|bash-stderr|browser_instruction|ide_selection|ide_opened_file|user-prompt-submit-hook)/;
const SERVER_ANSWER = /^[a-z_]{1,60}_tool_result$/;
const INTERRUPTED = /^\[Request interrupted by user/;
const TEXT_CHARS = 200_000;
const RESULT_CHARS = 64_000;
const DETAIL_CHARS = 256_000;
const PICTURE_CHARS = 2_000_000;
const LEAN_CHARS = 32_000;
const ID_CHARS = 200;
const CUT = "\n…";
const ENDS: ReadonlySet<unknown> = new Set(["end_turn", "stop_sequence", "max_tokens", "refusal"]);

const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const idOf = (value: unknown): string | null =>
  typeof value === "string" && UUID.test(value) ? value : null;
const clip = (text: string, most: number): string =>
  text.length <= most ? text : `${text.slice(0, most)}${CUT}`;
const named = (value: unknown): string => (typeof value === "string" ? value.slice(0, ID_CHARS) : "");

export function recordLine(text: string): RecordLine | null {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return null;
  }
  const uuid = isObject(json) ? idOf(json.uuid) : null;
  if (!isObject(json) || uuid === null) {
    return null;
  }
  const attachment = isObject(json.attachment) ? json.attachment : null;
  const at = typeof json.timestamp === "string" ? Date.parse(json.timestamp) : Number.NaN;
  return {
    uuid,
    name: (attachment?.type === "queued_command" ? idOf(attachment.source_uuid) : null) ?? uuid,
    parent: idOf(json.parentUuid) ?? idOf(json.logicalParentUuid),
    type: json.type === "user" || json.type === "assistant" ? json.type : "other",
    side: json.isSidechain === true,
    at: Number.isFinite(at) ? at : null,
    json,
  };
}

const contentOf = ({ json }: RecordLine): readonly Json[] => {
  const content = isObject(json.message) ? json.message.content : null;
  if (typeof content === "string") {
    return [{ type: "text", text: content }];
  }
  return Array.isArray(content) ? content.filter(isObject) : [];
};

const messageId = ({ json }: RecordLine): string | null =>
  isObject(json.message) && typeof json.message.id === "string" ? json.message.id : null;

const isAnswer = (line: RecordLine): boolean =>
  line.type === "user" && contentOf(line).some(({ type }) => type === "tool_result");

function words(text: string): string | null {
  const trimmed = text.trim();
  const command = COMMAND_NAME.exec(trimmed)?.[1]?.trim();
  if (command !== undefined && command !== "") {
    return `${command} ${COMMAND_ARGS.exec(trimmed)?.[1]?.trim() ?? ""}`.trim();
  }
  const shell = TYPED_SHELL.exec(trimmed)?.[1]?.trim();
  if (shell !== undefined && shell !== "") {
    return `! ${shell}`;
  }
  return trimmed === "" || NOISE.test(trimmed) ? null : clip(withoutEscapes(text), TEXT_CHARS);
}

function promptOf(line: RecordLine): string | null {
  const { json } = line;
  if (json.type === "system" && json.subtype === "local_command") {
    return typeof json.content === "string" && COMMAND_NAME.test(json.content) ? words(json.content) : null;
  }
  const attachment = isObject(json.attachment) ? json.attachment : null;
  const queued = line.type === "other" && attachment?.type === "queued_command";
  const origin = queued ? (attachment.origin ?? json.origin) : json.origin;
  if (
    (line.type !== "user" && !queued) ||
    json.isMeta === true ||
    (queued && (attachment.isMeta === true || attachment.commandMode !== "prompt")) ||
    json.isCompactSummary === true ||
    json.isVisibleInTranscriptOnly === true ||
    (isObject(origin) && origin.kind !== "human") ||
    isAnswer(line)
  ) {
    return null;
  }
  const blocks = queued
    ? typeof attachment.prompt === "string"
      ? [{ type: "text", text: attachment.prompt }]
      : Array.isArray(attachment.prompt)
        ? attachment.prompt.filter(isObject)
        : []
    : contentOf(line);
  const texts = blocks.flatMap(({ type, text }) => {
    const said = type === "text" && typeof text === "string" ? words(text) : null;
    return said === null || INTERRUPTED.test(said.trim()) ? [] : [said];
  });
  const pictures = blocks.filter(({ type }) => type === "image" || type === "document").length;
  return texts.length > 0 ? texts.join("\n\n") : pictures > 0 ? "[image]" : null;
}

function peerOf({ json, type }: RecordLine): (PeerMessage & { readonly inTurn: boolean }) | null {
  const attachment = isObject(json.attachment) ? json.attachment : null;
  const inTurn = type === "other" && attachment?.type === "queued_command";
  const origin = inTurn ? (attachment.origin ?? json.origin) : json.origin;
  const message = type === "user" || inTurn ? peerMessageIn({ type: "user", origin }) : null;
  return message === null || message.text === "" ? null : { ...message, inTurn };
}

function answeredPeers(
  lines: readonly RecordLine[],
  knows: (uuid: string) => boolean,
): ReadonlySet<RecordLine> {
  const answered = new Set<RecordLine>();
  let waiting: RecordLine[] = [];
  for (const line of lines) {
    if (peerOf(line) !== null) {
      waiting.push(line);
    } else if (line.type === "assistant") {
      for (const peer of knows(line.name) ? [] : waiting) {
        answered.add(peer);
      }
      waiting = [];
    }
  }
  return answered;
}

function printedBy(line: RecordLine): string | null {
  const { json } = line;
  const text =
    json.type === "system" && json.subtype === "local_command"
      ? json.content
      : line.type === "user" && isObject(json.message)
        ? json.message.content
        : null;
  const printed = typeof text === "string" ? PRINTED.exec(text)?.[1] : undefined;
  const said = withoutEscapes(printed ?? "").trim();
  return said === "" ? null : clip(said, TEXT_CHARS);
}

const interrupted = (line: RecordLine): boolean =>
  line.type === "user" &&
  contentOf(line).some(({ text }) => typeof text === "string" && INTERRUPTED.test(text.trim()));

function spokenBlocks(line: RecordLine): Json[] {
  return contentOf(line).flatMap((block): Json[] => {
    const { type } = block;
    if (type === "text" && typeof block.text === "string" && block.text.trim() !== "") {
      return [{ type, text: clip(block.text, TEXT_CHARS) }];
    }
    if (type === "thinking" && typeof block.thinking === "string" && block.thinking.trim() !== "") {
      return [{ type, thinking: clip(block.thinking, TEXT_CHARS) }];
    }
    if ((type === "tool_use" || type === "server_tool_use") && typeof block.id === "string") {
      const input = isObject(block.input) ? block.input : {};
      return [
        {
          type,
          id: named(block.id),
          name: named(block.name),
          input: JSON.stringify(input).length > DETAIL_CHARS ? {} : input,
        },
      ];
    }
    if (typeof type === "string" && SERVER_ANSWER.test(type) && typeof block.tool_use_id === "string") {
      const content = JSON.stringify(block.content ?? "").length > DETAIL_CHARS ? "" : (block.content ?? "");
      return [{ type, tool_use_id: named(block.tool_use_id), content }];
    }
    return [];
  });
}

function pictureOf(block: Json): Json[] {
  const source = isObject(block.source) ? block.source : null;
  return source?.type === "base64" &&
    typeof source.media_type === "string" &&
    typeof source.data === "string" &&
    source.data !== "" &&
    source.data.length <= PICTURE_CHARS
    ? [{ type: "image", source: { type: "base64", media_type: named(source.media_type), data: source.data } }]
    : [];
}

function answerBlocks(line: RecordLine): Json[] {
  return contentOf(line).flatMap((block): Json[] => {
    if (block.type !== "tool_result" || typeof block.tool_use_id !== "string") {
      return [];
    }
    const { content } = block;
    const kept = Array.isArray(content)
      ? content.filter(isObject).flatMap((part): Json[] => {
          if (part.type === "text" && typeof part.text === "string") {
            return [{ type: "text", text: clip(part.text, RESULT_CHARS) }];
          }
          return part.type === "image" ? pictureOf(part) : [];
        })
      : typeof content === "string"
        ? clip(content, RESULT_CHARS)
        : "";
    return [
      {
        type: "tool_result",
        tool_use_id: named(block.tool_use_id),
        content: kept,
        ...(block.is_error === true ? { is_error: true } : {}),
      },
    ];
  });
}

function leanJson(line: RecordLine, chars: number): Json {
  const { json, type } = line;
  const message = isObject(json.message) ? json.message : {};
  if (type === "assistant") {
    const { id, role, stop_reason } = message;
    const { isApiErrorMessage } = json;
    return { type, isApiErrorMessage, message: { id, role, stop_reason, content: spokenBlocks(line) } };
  }
  if (!isAnswer(line)) {
    return json;
  }
  const { toolUseResult: detail } = json;
  const fits = chars <= DETAIL_CHARS || JSON.stringify(detail ?? null).length <= DETAIL_CHARS;
  return {
    type,
    message: { role: "user", content: answerBlocks(line) },
    ...(fits && detail !== undefined ? { toolUseResult: detail } : {}),
  };
}

export function leanLine(text: string): RecordLine | null {
  const line = recordLine(text);
  if (line === null || line.type === "other") {
    return line;
  }
  const json = leanJson(line, text.length);
  return { ...line, json: text.length <= LEAN_CHARS ? json : JSON.parse(JSON.stringify(json)) };
}

const goesOn = (line: RecordLine): boolean =>
  !(
    interrupted(line) ||
    (line.type === "assistant" &&
      (line.json.isApiErrorMessage === true ||
        (isObject(line.json.message) && ENDS.has(line.json.message.stop_reason))))
  );

function chainOf(lines: readonly RecordLine[]): {
  readonly chain: Set<string>;
  readonly leaf: string | null;
} {
  const byId = new Map(lines.filter(({ side }) => !side).map((line) => [line.uuid, line]));
  const leaf = lines.findLast(({ side, type }) => !side && type !== "other")?.uuid ?? null;
  const chain = new Set<string>();
  for (let at = leaf; at !== null && !chain.has(at); at = byId.get(at)?.parent ?? null) {
    if (!byId.has(at)) {
      break;
    }
    chain.add(at);
  }
  const messages = new Set<string>();
  for (const uuid of chain) {
    const line = byId.get(uuid);
    const id = line?.type === "assistant" ? messageId(line) : null;
    if (id !== null) {
      messages.add(id);
    }
  }
  for (const line of byId.values()) {
    const id = line.type === "assistant" ? messageId(line) : null;
    if (id !== null && messages.has(id)) {
      chain.add(line.uuid);
    }
  }
  for (const line of byId.values()) {
    if (line.parent !== null && chain.has(line.parent) && isAnswer(line)) {
      chain.add(line.uuid);
    }
  }
  return { chain, leaf };
}

export function outsideOf(
  lines: readonly RecordLine[],
  knows: (uuid: string) => boolean,
  { abandoned = false }: { readonly abandoned?: boolean } = {},
): Outside {
  const { chain, leaf } = chainOf(lines);
  const main = lines.filter(({ side }) => !side);
  const fresh = main.filter(({ uuid, name }) => chain.has(uuid) && !knows(name));
  const counts = (line: RecordLine): boolean =>
    promptOf(line) !== null || (line.type === "assistant" && spokenBlocks(line).length > 0);
  const last = fresh.findLast((line) => counts(line) || isAnswer(line) || interrupted(line));
  const newest = leaf !== null && !knows(leaf);
  const open = newest && last !== undefined && goesOn(last);
  const start = open && !abandoned ? fresh.findLastIndex((line) => promptOf(line) !== null) : -1;
  const working = open && !abandoned;
  const taken = working ? fresh.slice(0, Math.max(0, start)) : fresh;

  const heard = answeredPeers(
    main.filter(({ uuid }) => chain.has(uuid)),
    knows,
  );
  const events: OutsideEvent[] = [];
  let messages = 0;
  let asked: string | null = null;
  let said: string | null = null;
  let from = Number.POSITIVE_INFINITY;
  let ts = 0;
  let turn: { readonly uuid: string | null; spoken: boolean; cut: boolean } | null = null;
  const lifecycle = (uuid: string, state: string): void => {
    events.push({
      kind: "command_lifecycle",
      subtype: null,
      visible: false,
      opId: null,
      ts,
      payload: { type: "command_lifecycle", command_uuid: uuid, state },
    });
  };
  const close = (): void => {
    if (turn === null) {
      return;
    }
    if (turn.spoken || turn.cut) {
      events.push({
        kind: "result",
        subtype: "success",
        visible: true,
        opId: null,
        ts,
        payload: turn.cut
          ? { type: "result", subtype: "error_during_execution", is_error: true, terminal_reason: "aborted" }
          : { type: "result", subtype: "success", is_error: false },
      });
    }
    if (turn.uuid !== null) {
      lifecycle(turn.uuid, "completed");
    }
    turn = null;
  };
  for (const line of taken) {
    const prompt = promptOf(line);
    const base = { parent_tool_use_id: null, uuid: line.uuid };
    if (prompt !== null) {
      close();
      ts = line.at ?? ts;
      from = Math.min(from, ts);
      messages += 1;
      asked = prompt;
      events.push({
        kind: "user_input",
        subtype: null,
        visible: true,
        opId: line.name,
        ts,
        payload: { type: "user", message: { role: "user", content: [{ type: "text", text: prompt }] } },
      });
      lifecycle(line.name, "started");
      turn = { uuid: line.name, spoken: false, cut: false };
      continue;
    }
    const peer = heard.has(line) ? peerOf(line) : null;
    if (peer !== null) {
      if (!peer.inTurn) {
        close();
      }
      ts = line.at ?? ts;
      from = Math.min(from, ts);
      messages += 1;
      events.push({
        kind: "user",
        subtype: null,
        visible: true,
        opId: null,
        ts,
        payload: {
          type: "user",
          message: { role: "user", content: [] },
          origin: {
            kind: "peer",
            ...(peer.address === null ? {} : { from: peer.address }),
            ...(peer.from === null ? {} : { name: peer.from }),
            body: clip(peer.text, TEXT_CHARS),
          },
          ...base,
        },
      });
      continue;
    }
    if (interrupted(line)) {
      ts = line.at ?? ts;
      turn = { ...(turn ?? { uuid: null, spoken: false }), cut: true };
      close();
      continue;
    }
    const printed = printedBy(line);
    if (line.type === "assistant" || (printed !== null && turn !== null)) {
      const content = printed === null ? spokenBlocks(line) : [{ type: "text", text: printed }];
      if (content.length === 0) {
        continue;
      }
      ts = line.at ?? ts;
      from = Math.min(from, ts);
      const text = content.findLast(({ type }) => type === "text")?.text;
      if (typeof text === "string") {
        messages += 1;
        said = text;
      }
      const id = messageId(line);
      events.push({
        kind: "assistant",
        subtype: null,
        visible: true,
        opId: null,
        ts,
        payload: {
          type: "assistant",
          message: { ...(id === null ? {} : { id: named(id) }), role: "assistant", content },
          ...base,
        },
      });
      turn = { ...(turn ?? { uuid: null, cut: false }), spoken: true };
      continue;
    }
    if (isAnswer(line)) {
      const content = answerBlocks(line);
      const detail = line.json.toolUseResult;
      const small = detail !== undefined && JSON.stringify(detail).length <= DETAIL_CHARS;
      ts = line.at ?? ts;
      events.push({
        kind: "user",
        subtype: null,
        visible: true,
        opId: null,
        ts,
        payload: {
          type: "user",
          message: { role: "user", content },
          ...base,
          ...(small ? { tool_use_result: detail } : {}),
        },
      });
      continue;
    }
    if (line.json.type === "system" && line.json.subtype === "compact_boundary") {
      const meta = isObject(line.json.compactMetadata) ? line.json.compactMetadata : {};
      ts = line.at ?? ts;
      events.push({
        kind: "system",
        subtype: "compact_boundary",
        visible: false,
        opId: null,
        ts,
        payload: {
          type: "system",
          subtype: "compact_boundary",
          compact_metadata: {
            trigger: meta.trigger === "auto" ? "auto" : "manual",
            ...(typeof meta.preTokens === "number" ? { pre_tokens: meta.preTokens } : {}),
            ...(typeof meta.postTokens === "number" ? { post_tokens: meta.postTokens } : {}),
          },
          uuid: line.uuid,
        },
      });
    }
  }
  close();
  const found = messages > 0;
  return {
    events: found ? events : [],
    messages,
    asked,
    said,
    from: found ? from : 0,
    to: found ? ts : 0,
    newest,
    whole: main.some(({ uuid }) => chain.has(uuid) && knows(uuid)),
    working,
    apart: main.filter((line) => !chain.has(line.uuid) && !knows(line.name) && promptOf(line) !== null)
      .length,
  };
}
