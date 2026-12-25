import { z } from "zod";
import { MODULE_ID_PATTERN } from "./names";

const ModuleIdSchema = z.string().regex(MODULE_ID_PATTERN);

export const ModuleManifestSchema = z.strictObject({
  id: ModuleIdSchema,
  phase: z.number().int().min(1).max(99),
  core: z.boolean().optional(),
  dependsOn: z.array(ModuleIdSchema).readonly().optional(),
});

export type ModuleManifest = z.infer<typeof ModuleManifestSchema>;

export interface HasManifest {
  readonly manifest: ModuleManifest;
}

export class ModuleGraphError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ModuleGraphError";
  }
}

export function resolveModules<M extends HasManifest>(
  available: readonly M[],
  selection: ReadonlyMap<string, boolean | undefined>,
): M[] {
  const byId = new Map<string, M>();
  for (const module of available) {
    const parsed = ModuleManifestSchema.safeParse(module.manifest);
    if (!parsed.success) {
      throw new ModuleGraphError(
        `invalid manifest for module "${String(module.manifest?.id)}": ${z.prettifyError(parsed.error)}`,
      );
    }
    const id = module.manifest.id;
    if (byId.has(id)) {
      throw new ModuleGraphError(`duplicate module id "${id}"`);
    }
    if (module.manifest.dependsOn?.includes(id)) {
      throw new ModuleGraphError(`module "${id}" depends on itself`);
    }
    byId.set(id, module);
  }

  for (const [id, enabled] of selection) {
    const module = byId.get(id);
    if (module === undefined) {
      throw new ModuleGraphError(`unknown module "${id}" in config`);
    }
    if (module.manifest.core === true && enabled === false) {
      throw new ModuleGraphError(`core module "${id}" cannot be disabled`);
    }
  }

  const active = available.filter(
    (module) => module.manifest.core === true || selection.get(module.manifest.id) === true,
  );
  const activeIds = new Set(active.map((module) => module.manifest.id));

  for (const module of active) {
    for (const dep of module.manifest.dependsOn ?? []) {
      const target = byId.get(dep);
      if (target === undefined) {
        throw new ModuleGraphError(`module "${module.manifest.id}" depends on unknown module "${dep}"`);
      }
      if (module.manifest.core === true && target.manifest.core !== true) {
        throw new ModuleGraphError(`core module "${module.manifest.id}" depends on non-core module "${dep}"`);
      }
      if (!activeIds.has(dep)) {
        throw new ModuleGraphError(
          `module "${module.manifest.id}" needs module "${dep}", which is not enabled`,
        );
      }
    }
  }

  const ordered: M[] = [];
  const state = new Map<string, "visiting" | "done">();
  const visit = (module: M, path: readonly string[]): void => {
    const id = module.manifest.id;
    const current = state.get(id);
    if (current === "done") {
      return;
    }
    if (current === "visiting") {
      throw new ModuleGraphError(`module dependency cycle: ${[...path, id].join(" -> ")}`);
    }
    state.set(id, "visiting");
    for (const dep of module.manifest.dependsOn ?? []) {
      const target = byId.get(dep);
      if (target !== undefined) {
        visit(target, [...path, id]);
      }
    }
    state.set(id, "done");
    ordered.push(module);
  };
  for (const module of active) {
    visit(module, []);
  }
  return ordered;
}
