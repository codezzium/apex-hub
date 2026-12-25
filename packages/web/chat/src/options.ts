import type { FileMode } from "@apex-hub/protocol";
import type { I18n } from "@apex-hub/web-kit";

export interface ChatOptions {
  readonly model?: string | null;
  readonly effort?: string | null;
  readonly permissionMode?: string;
  readonly ultracode?: boolean;
  readonly fileMode?: FileMode | null;
}

export interface ModelState {
  readonly model: string | null;
  readonly appliedModel: string | null;
  readonly models: readonly ChatModel[];
  readonly named?: readonly ChatModel[];
}

export interface ChatModel {
  readonly value: string;
  readonly resolved: string | null;
  readonly label: string;
  readonly efforts: readonly string[];
}

export const EFFORT_CHOICES: readonly string[] = ["low", "medium", "high", "xhigh", "max"];
export const MODE_CHOICES: readonly string[] = ["default", "acceptEdits", "plan", "auto"];

const RESOLVED_NAME = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?(\[1m\])?$/;

export function hasModelName(model: ChatModel): boolean {
  return model.label !== model.value || RESOLVED_NAME.test(model.resolved ?? model.value);
}

export function modelName(model: ChatModel): string {
  const match = RESOLVED_NAME.exec(model.resolved ?? model.value);
  if (match === null || match[1] === undefined || match[2] === undefined) {
    return model.label;
  }
  const family = match[1].charAt(0).toUpperCase() + match[1].slice(1);
  const version = match[3] === undefined ? match[2] : `${match[2]}.${match[3]}`;
  const wide = match[4] !== undefined || model.label.includes("1M");
  return `${family} ${version}${wide ? " (1M)" : ""}`;
}

export function currentModel(session: ModelState): ChatModel | null {
  const wanted = session.model;
  const choices = session.models.filter((model) => model.value !== "default");
  if (wanted !== null) {
    const known = session.named?.find((model) => model.value === wanted);
    return (
      choices.find((model) => model.value === wanted) ??
      choices.find((model) => model.resolved === wanted) ?? {
        value: wanted,
        resolved: known?.resolved ?? (wanted === session.appliedModel ? wanted : null),
        label: known?.label ?? wanted,
        efforts: [],
      }
    );
  }
  const applied = session.appliedModel;
  if (applied === null) {
    return null;
  }
  return (
    choices.find((model) => model.resolved === applied) ?? {
      value: applied,
      resolved: applied,
      label: applied,
      efforts: [],
    }
  );
}

export function effortLabel(i18n: I18n, effort: string): string {
  return EFFORT_CHOICES.includes(effort) ? i18n.t(`chat.effort.${effort}`) : effort;
}

export function nextMode(mode: string): string {
  const index = MODE_CHOICES.indexOf(mode);
  return MODE_CHOICES[(index + 1) % MODE_CHOICES.length] ?? "default";
}
