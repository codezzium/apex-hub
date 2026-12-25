import {
  type FormValue,
  formContent,
  formOf,
  type PermissionUpdate,
  questionsOf,
} from "@apex-hub/core-transcript";
import {
  FORM_TOOL,
  HubError,
  PLAN_TOOL,
  type PlanMode,
  QUESTION_TOOL,
  type QuestionAnswers,
} from "@apex-hub/protocol";
import type { PermissionAnswer } from "./claude";

export interface RequestReply {
  readonly allow: boolean;
  readonly message?: string;
  readonly updatedInput?: unknown;
  readonly answers?: QuestionAnswers;
  readonly always?: boolean;
  readonly mode?: PlanMode;
  readonly form?: Readonly<Record<string, FormValue>>;
}

function denial(toolName: string | null, message: string | undefined): PermissionAnswer {
  if (message !== undefined && message.trim() !== "") {
    return { allow: false, message, typed: message };
  }
  return {
    allow: false,
    message: toolName === QUESTION_TOOL ? "The user skipped the questions." : "The user denied this.",
  };
}

function answered(input: object, answers: QuestionAnswers): PermissionAnswer {
  const asked = questionsOf(input).map(({ question }) => question);
  const given = new Map(Object.entries(answers));
  if ([...given.keys()].some((question) => !asked.includes(question))) {
    throw new HubError("invalid", "claude did not ask this question");
  }
  if (asked.length === 0 || asked.some((question) => (given.get(question) ?? "").trim() === "")) {
    throw new HubError("invalid", "every question needs an answer");
  }
  return { allow: true, updatedInput: { ...input, answers }, answers };
}

function filledIn(input: object, values: Readonly<Record<string, FormValue>>): PermissionAnswer {
  const { page, url, fields } = formOf(input);
  const content = page ? undefined : formContent(fields, values);
  if (content === null || (page && url === null)) {
    throw new HubError("invalid", "the form is not filled in as the server asked");
  }
  return {
    allow: true,
    updatedInput: {},
    elicited: { action: "accept", ...(content === undefined ? {} : { content }) },
  };
}

const OWN_CARDS: ReadonlySet<string | null> = new Set([QUESTION_TOOL, PLAN_TOOL, FORM_TOOL]);

function keptFor(
  toolName: string | null,
  reply: RequestReply,
  offered: () => readonly PermissionUpdate[],
): { readonly updates?: readonly PermissionUpdate[] } {
  if (reply.always !== true) {
    return {};
  }
  const updates = reply.allow && !OWN_CARDS.has(toolName) ? offered() : [];
  if (updates.length === 0) {
    throw new HubError("invalid", "claude offered no rule to keep for this request");
  }
  return { updates };
}

export function answerFor(
  toolName: string | null,
  reply: RequestReply,
  storedInput: () => object,
  offered: () => readonly PermissionUpdate[] = () => [],
): PermissionAnswer {
  if (reply.answers !== undefined && (!reply.allow || toolName !== QUESTION_TOOL)) {
    throw new HubError("invalid", "answers only go with an accepted question of claude");
  }
  if (reply.mode !== undefined && (!reply.allow || toolName !== PLAN_TOOL)) {
    throw new HubError("invalid", "a mode only goes with an approved plan");
  }
  if (reply.form !== undefined && (!reply.allow || toolName !== FORM_TOOL)) {
    throw new HubError("invalid", "form values only go with an accepted form of a server");
  }
  const kept = keptFor(toolName, reply, offered);
  if (toolName === FORM_TOOL) {
    return reply.allow
      ? filledIn(storedInput(), reply.form ?? {})
      : { allow: false, message: "", elicited: { action: "decline" } };
  }
  if (!reply.allow) {
    return denial(toolName, reply.message);
  }
  if (toolName === QUESTION_TOOL) {
    return answered(storedInput(), reply.answers ?? {});
  }
  if (toolName === PLAN_TOOL) {
    const { mode } = reply;
    return {
      allow: true,
      updatedInput: storedInput(),
      ...(mode === undefined ? {} : { mode, updates: [{ type: "setMode", mode, destination: "session" }] }),
    };
  }
  return { allow: true, updatedInput: reply.updatedInput ?? {}, ...kept };
}
