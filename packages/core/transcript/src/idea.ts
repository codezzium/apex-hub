import type { ItemLike } from "./present";

export const IDEA_KIND = "prompt_suggestion";

const LONGEST_IDEA = 500;
const ENDS_IDEA: ReadonlySet<string> = new Set([
  "user_input",
  "assistant",
  "user",
  "control_request",
  "result",
]);

export function ideaOf(items: readonly ItemLike[]): string | null {
  const last = items.findLast(({ kind }) => kind === IDEA_KIND || ENDS_IDEA.has(kind));
  if (last === undefined || last.kind !== IDEA_KIND) {
    return null;
  }
  try {
    const json: unknown = JSON.parse(last.payload);
    const idea: unknown = typeof json === "object" && json !== null ? Reflect.get(json, "suggestion") : null;
    const text = typeof idea === "string" ? idea.replaceAll(/[\p{Cc}\p{Cf}\s]+/gu, " ").trim() : "";
    return text === "" || text.length > LONGEST_IDEA ? null : text;
  } catch {
    return null;
  }
}
