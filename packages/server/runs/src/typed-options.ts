import type { ModelChoice } from "@apex-hub/protocol";
import type { ClaudeSettings } from "./claude";

export interface TypedOption {
  readonly name: "model" | "effort";
  readonly value: string;
}

const DEFAULT_MODEL = "default";
const DEFAULT_EFFORT = "auto";
const TYPED = /^\s*\/(model|effort)[ \t]+(\S+)\s*$/;

export function typedOption(text: string): TypedOption | null {
  const [, name, value] = TYPED.exec(text) ?? [];
  return (name === "model" || name === "effort") && value !== undefined ? { name, value } : null;
}

export function takenOver(
  { name, value }: TypedOption,
  settings: ClaudeSettings,
  models: readonly ModelChoice[],
): { readonly model: string | null } | { readonly effort: string | null } | null {
  if (name === "effort") {
    if (value === DEFAULT_EFFORT) {
      return { effort: null };
    }
    return settings.effort === value ? { effort: value } : null;
  }
  if (settings.model === undefined) {
    return null;
  }
  const choice =
    models.find((entry) => entry.value === value) ??
    models.find((entry) => entry.value !== DEFAULT_MODEL && entry.resolved === value);
  const resolved = choice === undefined ? value : (choice.resolved ?? choice.value);
  if (resolved !== settings.model) {
    return null;
  }
  return { model: choice?.value === DEFAULT_MODEL ? null : (choice?.value ?? value) };
}
