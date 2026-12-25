export interface ServiceKey<T> {
  readonly owner: string;
  readonly name: string;
  readonly witness?: (value: T) => T;
}

export function serviceKey<T>(owner: string, name: string): ServiceKey<T> {
  return { owner, name };
}

export interface ServiceRegistry {
  provide<T>(provider: string, key: ServiceKey<T>, value: T): void;
  use<T>(consumer: string, reachable: ReadonlySet<string>, key: ServiceKey<T>): T;
  names(): readonly string[];
}

export type StopHook = () => void | Promise<void>;

export function createServiceRegistry(): ServiceRegistry {
  const values = new Map<string, unknown>();
  const full = (key: { readonly owner: string; readonly name: string }): string => `${key.owner}.${key.name}`;
  return {
    provide(provider, key, value) {
      if (key.owner !== provider) {
        throw new Error(
          `module "${provider}" cannot provide "${full(key)}", which belongs to "${key.owner}"`,
        );
      }
      if (values.has(full(key))) {
        throw new Error(`service "${full(key)}" is already provided`);
      }
      values.set(full(key), value);
    },
    use<T>(consumer: string, reachable: ReadonlySet<string>, key: ServiceKey<T>): T {
      if (key.owner !== consumer && !reachable.has(key.owner)) {
        throw new Error(`module "${consumer}" uses "${full(key)}" without depending on "${key.owner}"`);
      }
      if (!values.has(full(key))) {
        throw new Error(`service "${full(key)}" is not provided`);
      }
      return values.get(full(key)) as T;
    },
    names() {
      return [...values.keys()].sort();
    },
  };
}
