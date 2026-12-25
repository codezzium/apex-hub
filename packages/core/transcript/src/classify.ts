import { FORM_TOOL } from "@apex-hub/protocol";

export interface ControlRequest {
  readonly requestId: string;
  readonly subtype: string;
  readonly toolName: string | null;
  readonly input: unknown;
  readonly agentId: string | null;
}

export interface LimitHit {
  readonly window: string | null;
  readonly resetsAt: number | null;
}

export interface ClassifiedLine {
  readonly json: Readonly<Record<string, unknown>> | null;
  readonly kind: string;
  readonly subtype: string | null;
  readonly sessionId: string | null;
  readonly acks: readonly string[];
  readonly lifecycle: { readonly uuid: string; readonly state: string } | null;
  readonly isResult: boolean;
  readonly isError: boolean;
  readonly signedOut: boolean;
  readonly controlRequest: ControlRequest | null;
  readonly controlResponseFor: string | null;
  readonly limit: LimitHit | null;
  readonly lane: "main" | "sub";
}

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const text = (value: unknown): string | null => (typeof value === "string" && value !== "" ? value : null);

const ID_CHARS = 200;
const ACK_LIMIT = 256;

export const idText = (value: unknown): string | null => {
  const id = text(value);
  return id === null || id.length > ID_CHARS ? null : id;
};

const LIMIT_ERRORS: ReadonlySet<string> = new Set(["usage_limit_reached"]);

function onOverage(info: Json): boolean {
  return info.isUsingOverage === true || info.overageStatus === "allowed";
}

function epochSeconds(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null;
}

function limitFrom(info: unknown): LimitHit | null {
  if (!isObject(info) || info.status !== "rejected" || onOverage(info)) {
    return null;
  }
  let resetsAt = epochSeconds(info.resetsAt);
  const windows = info.unifiedWindows;
  if (isObject(windows)) {
    for (const window of Object.values(windows)) {
      if (isObject(window) && window.status === "rejected") {
        const at = epochSeconds(window.resetsAt);
        if (at !== null && (resetsAt === null || at > resetsAt)) {
          resetsAt = at;
        }
      }
    }
  }
  return { window: idText(info.rateLimitType), resetsAt };
}

const HUB_KINDS: ReadonlySet<string> = new Set(["user_input", "notice", "stderr"]);

const UNPARSED: ClassifiedLine = {
  json: null,
  kind: "raw",
  subtype: null,
  sessionId: null,
  acks: [],
  lifecycle: null,
  isResult: false,
  isError: false,
  signedOut: false,
  controlRequest: null,
  controlResponseFor: null,
  limit: null,
  lane: "main",
};

export function classifyLine(line: string): ClassifiedLine {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return UNPARSED;
  }
  if (!isObject(value)) {
    return UNPARSED;
  }
  const kind = text(value.type) ?? "unknown";
  if (HUB_KINDS.has(kind)) {
    return UNPARSED;
  }
  const acks: string[] = [];
  let lifecycle: ClassifiedLine["lifecycle"] = null;
  if (kind === "command_lifecycle") {
    const uuid = idText(value.command_uuid);
    const state = idText(value.state);
    if (uuid !== null && state !== null) {
      acks.push(uuid);
      lifecycle = { uuid, state };
    }
  }
  const isResult = kind === "result";
  if (isResult) {
    if (Array.isArray(value.user_message_uuids)) {
      for (const uuid of value.user_message_uuids.slice(0, ACK_LIMIT).map(idText)) {
        if (uuid !== null) {
          acks.push(uuid);
        }
      }
    }
    const single = idText(value.user_message_uuid);
    if (single !== null) {
      acks.push(single);
    }
  }
  let controlRequest: ControlRequest | null = null;
  if (kind === "control_request" && isObject(value.request)) {
    const requestId = idText(value.request_id);
    const subtype = text(value.request.subtype);
    if (requestId !== null && subtype !== null) {
      controlRequest = {
        requestId,
        subtype,
        toolName: subtype === "elicitation" ? FORM_TOOL : text(value.request.tool_name),
        input: subtype === "elicitation" ? value.request : (value.request.input ?? null),
        agentId: idText(value.request.agent_id),
      };
    }
  }
  let controlResponseFor: string | null = null;
  if (kind === "control_response" && isObject(value.response)) {
    controlResponseFor = text(value.response.request_id);
  }
  let limit: LimitHit | null = null;
  if (kind === "rate_limit_event") {
    limit = limitFrom(value.rate_limit_info);
  } else if (typeof value.api_error === "string" && LIMIT_ERRORS.has(value.api_error)) {
    const params = value.api_error_params;
    limit = limitFrom(isObject(params) ? params.rate_limit_info : null) ?? { window: null, resetsAt: null };
  }
  return {
    json: value,
    kind,
    subtype: text(value.subtype),
    sessionId: text(value.session_id),
    acks: [...new Set(acks)],
    lifecycle,
    isResult,
    isError: value.is_error === true,
    signedOut: value.error === "authentication_failed",
    controlRequest,
    controlResponseFor,
    limit,
    lane: text(value.parent_tool_use_id) === null ? "main" : "sub",
  };
}
