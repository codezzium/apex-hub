import type { ModuleManifest } from "@apex-hub/protocol";
import type { Catalog, Locale } from "@apex-hub/web-kit";
import type { ComponentType } from "react";

export interface Contribution {
  readonly id: string;
  readonly owner: string;
  readonly labelKey: string;
  readonly order: number;
}

export interface ViewContribution<P = Record<string, never>> extends Contribution {
  readonly view: ComponentType<P>;
}

export interface ActionContribution<T extends string> extends Contribution {
  run(target: Readonly<Record<T, string>>): void | Promise<void>;
}

export interface SessionPanelProps {
  readonly sessionId: string;
}

export type NavEntry = ViewContribution;
export type SettingsSection = ViewContribution;
export type SessionPanel = ViewContribution<SessionPanelProps>;
export type SessionAction = ActionContribution<"sessionId">;
export type MachineAction = ActionContribution<"machineId">;
export type AdminSection = ViewContribution;
export type AdminAction = ActionContribution<"targetId">;

export interface ViewInput<P = Record<string, never>> {
  readonly labelKey: string;
  readonly order?: number;
  readonly view: ComponentType<P>;
}

export interface ActionInput<T extends string> {
  readonly labelKey: string;
  readonly order?: number;
  run(target: Readonly<Record<T, string>>): void | Promise<void>;
}

export interface WebModuleContext {
  readonly id: string;
  readonly nav: { add(name: string, input: ViewInput): void };
  readonly settings: { add(name: string, input: ViewInput): void };
  readonly session: {
    panel(name: string, input: ViewInput<SessionPanelProps>): void;
    action(name: string, input: ActionInput<"sessionId">): void;
  };
  readonly machine: { action(name: string, input: ActionInput<"machineId">): void };
  readonly admin: {
    section(name: string, input: ViewInput): void;
    action(name: string, input: ActionInput<"targetId">): void;
  };
}

export interface WebModule {
  readonly manifest: ModuleManifest;
  readonly strings?: Readonly<Partial<Record<Locale, Catalog>>>;
  setup?(context: WebModuleContext): void;
}

export function defineWebModule(module: WebModule): WebModule {
  return module;
}
