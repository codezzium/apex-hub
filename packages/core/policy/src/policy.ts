import type { Principal } from "@apex-hub/protocol";

export interface SessionRef {
  readonly id: string;
  readonly ownerId: string;
}

export type VisibilityRule = (viewer: Principal, session: SessionRef) => boolean;

export interface Policy {
  addAction(name: string): void;
  hasAction(name: string): boolean;
  actions(): readonly string[];
  addVisibilityRule(name: string, rule: VisibilityRule): void;
  visibilityRules(): readonly string[];
  canViewSession(viewer: Principal, session: SessionRef): boolean;
}

export function createPolicy(): Policy {
  const actionNames = new Set<string>();
  const rules = new Map<string, VisibilityRule>();

  return {
    addAction(name) {
      if (actionNames.has(name)) {
        throw new Error(`policy action "${name}" is already registered`);
      }
      actionNames.add(name);
    },
    hasAction(name) {
      return actionNames.has(name);
    },
    actions() {
      return [...actionNames];
    },
    addVisibilityRule(name, rule) {
      if (rules.has(name)) {
        throw new Error(`visibility rule "${name}" is already registered`);
      }
      rules.set(name, rule);
    },
    visibilityRules() {
      return [...rules.keys()];
    },
    canViewSession(viewer, session) {
      if (viewer.id === session.ownerId) {
        return true;
      }
      for (const rule of rules.values()) {
        let allowed = false;
        try {
          allowed = rule(viewer, session) === true;
        } catch {
          allowed = false;
        }
        if (allowed) {
          return true;
        }
      }
      return false;
    },
  };
}
