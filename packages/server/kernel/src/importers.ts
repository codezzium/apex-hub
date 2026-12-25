import type { z } from "zod";

export interface ImportTarget<T> {
  readonly record: z.ZodType<T>;
  apply(record: T): Promise<void>;
}

export interface ImportRegistry {
  target<T>(owner: string, name: string, def: ImportTarget<T>): void;
  names(): readonly string[];
  apply(name: string, record: unknown): Promise<void>;
}

export function createImportRegistry(): ImportRegistry {
  const targets = new Map<string, { owner: string; def: ImportTarget<unknown> }>();
  return {
    target(owner, name, def) {
      if (targets.has(name)) {
        throw new Error(`import target "${name}" is already registered`);
      }
      targets.set(name, { owner, def });
    },
    names() {
      return [...targets.keys()].sort();
    },
    async apply(name, record) {
      const entry = targets.get(name);
      if (entry === undefined) {
        throw new Error(`unknown import target "${name}"`);
      }
      await entry.def.apply(entry.def.record.parse(record));
    },
  };
}
