import { type Principal, type Realm, splitTopic } from "@apex-hub/protocol";
import type { Logger } from "./log";

export interface TopicDefinition {
  readonly realm: Realm;
  readonly keyed: boolean;
  authorize(principal: Principal, key: string | null): boolean | Promise<boolean>;
}

export interface ResolvedTopic {
  readonly family: string;
  readonly key: string | null;
  readonly owner: string;
  readonly def: TopicDefinition;
}

export interface TopicRegistry {
  register(owner: string, family: string, def: TopicDefinition): void;
  has(family: string): boolean;
  families(): readonly string[];
  resolve(topic: string): ResolvedTopic | null;
  canSubscribe(principal: Principal, topic: string): Promise<boolean>;
}

export function createTopicRegistry(log: Logger): TopicRegistry {
  const families = new Map<string, { owner: string; def: TopicDefinition }>();
  const resolve = (topic: string): ResolvedTopic | null => {
    const parts = splitTopic(topic);
    if (parts === null) {
      return null;
    }
    const entry = families.get(parts.family);
    if (entry === undefined) {
      return null;
    }
    if (entry.def.keyed !== (parts.key !== null)) {
      return null;
    }
    return { family: parts.family, key: parts.key, owner: entry.owner, def: entry.def };
  };
  return {
    register(owner, family, def) {
      const parts = splitTopic(family);
      if (parts === null || parts.key !== null) {
        throw new Error(`invalid topic family "${family}"`);
      }
      if (families.has(family)) {
        throw new Error(
          `topic family "${family}" is already registered by module "${families.get(family)?.owner}"`,
        );
      }
      families.set(family, { owner, def });
    },
    has(family) {
      return families.has(family);
    },
    families() {
      return [...families.keys()].sort();
    },
    resolve,
    async canSubscribe(principal, topic) {
      const resolved = resolve(topic);
      if (resolved === null || resolved.def.realm !== principal.realm) {
        return false;
      }
      try {
        return (await resolved.def.authorize(principal, resolved.key)) === true;
      } catch (error) {
        log.error("topic authorize failed", { topic, module: resolved.owner, error });
        return false;
      }
    },
  };
}
