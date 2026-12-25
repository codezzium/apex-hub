import type { ClassifiedLine } from "@apex-hub/core-transcript";
import type { ModelChoice } from "@apex-hub/protocol";

const RENAMED = /^Session renamed to: (.+)$/s;

const textOf = (value: unknown): string | null =>
  typeof value === "string" && value.trim() !== "" ? value.trim() : null;

export function titleTold({ kind, subtype, json }: ClassifiedLine): string | null {
  return kind === "system" && subtype === "session_title_changed" ? textOf(json?.title) : null;
}

export function renamedTo({ isResult, isError, json }: ClassifiedLine, told: string | null): string | null {
  if (!isResult || isError || json?.local_command !== "rename") {
    return null;
  }
  return told ?? textOf(RENAMED.exec(textOf(json.result) ?? "")?.[1]);
}

export function handedOverTo({ kind, subtype, json, lane }: ClassifiedLine): string | null {
  return kind === "system" &&
    subtype === "model_refusal_fallback" &&
    lane === "main" &&
    json?.direction === "retry" &&
    json.scope !== "local"
    ? textOf(json.fallback_model)
    : null;
}

export function choiceOf(resolved: string, models: readonly ModelChoice[]): string {
  const found = models.find(
    ({ value, resolved: name }) => value !== "default" && (value === resolved || name === resolved),
  );
  return found?.value ?? resolved;
}
