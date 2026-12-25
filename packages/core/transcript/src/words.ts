import { FORM_TOOL, PLAN_TOOL, QUESTION_TOOL, type QuickQuestion } from "@apex-hub/protocol";
import type { ClassifiedLine } from "./classify";
import { withoutLoginAdvice } from "./escapes";
import { informedIn, toolSummary } from "./present";
import { questionsOf } from "./questions";

export interface Spoken {
  readonly content: boolean;
  readonly said: string | null;
}

export const GIST_CHARS = 200;
const GIST_MARKS = /^(?:#{1,6}\s+|>\s*|[-*+]\s+|\d+[.)]\s+)+/;
const TEXT_LINES = /[^\n\r\v\f\u0085\u2028\u2029]+/g;
const HALF_CHARACTER = /[\ud800-\udbff]$/;
const SILENT: Spoken = { content: false, said: null };
const HEARD: Spoken = { content: true, said: null };

export function gistLine(text: string): string {
  for (const [line] of text.matchAll(TEXT_LINES)) {
    const found = line.trim().replace(GIST_MARKS, "").replaceAll("**", "").replaceAll("`", "").trim();
    if (found !== "") {
      return found.slice(0, GIST_CHARS).replace(HALF_CHARACTER, "");
    }
  }
  return "";
}

export function requestGist(toolName: string | null, input: unknown): string {
  if (toolName === QUESTION_TOOL) {
    return gistLine(questionsOf(input)[0]?.question ?? "");
  }
  if (toolName === PLAN_TOOL) {
    const plan: unknown = typeof input === "object" && input !== null ? Reflect.get(input, "plan") : null;
    return typeof plan === "string" ? gistLine(plan) : "";
  }
  if (toolName === FORM_TOOL) {
    const message: unknown =
      typeof input === "object" && input !== null ? Reflect.get(input, "message") : null;
    return typeof message === "string" ? gistLine(message) : "";
  }
  const name = toolName ?? "";
  const summary = toolSummary(name, input);
  return gistLine(summary === "" ? name : `${name}: ${summary}`);
}

const QUICK = { choices: 6, chars: 80 };

export function quickQuestion(toolName: string | null, input: unknown): QuickQuestion | null {
  const [first, ...more] = toolName === QUESTION_TOOL ? questionsOf(input) : [];
  if (first === undefined || more.length > 0 || first.multiSelect) {
    return null;
  }
  const choices = first.options.map(({ label }) => label);
  return choices.length === 0 ||
    choices.length > QUICK.choices ||
    first.question.length > GIST_CHARS ||
    choices.some((choice) => choice.length > QUICK.chars)
    ? null
    : { question: first.question, choices };
}

function interrupted(json: Readonly<Record<string, unknown>>): boolean {
  return typeof json.terminal_reason === "string" && json.terminal_reason.startsWith("aborted");
}

export function spokenIn(classified: ClassifiedLine): Spoken {
  const json = classified.json;
  if (json === null || classified.lane === "sub") {
    return SILENT;
  }
  if (classified.isResult) {
    return classified.isError && !interrupted(json) ? HEARD : SILENT;
  }
  if (classified.kind === "system" && classified.subtype === "informational") {
    const informed = informedIn(json);
    return informed?.blocked === true ? { content: true, said: gistLine(informed.text) || null } : SILENT;
  }
  if (classified.kind !== "assistant") {
    return SILENT;
  }
  const message = json.message;
  const blocks: unknown =
    typeof message === "object" && message !== null ? Reflect.get(message, "content") : null;
  let content = Boolean(json.error);
  let said: string | null = null;
  for (const block of Array.isArray(blocks) ? blocks : []) {
    if (typeof block !== "object" || block === null) {
      continue;
    }
    const type: unknown = Reflect.get(block, "type");
    const text: unknown = type === "text" ? Reflect.get(block, "text") : null;
    if (typeof text === "string" && text.trim() !== "") {
      content = true;
      said = (classified.signedOut ? withoutLoginAdvice(gistLine(text)) : gistLine(text)) || said;
    } else if (type === "image") {
      content = true;
    }
  }
  return content ? { content, said } : SILENT;
}
