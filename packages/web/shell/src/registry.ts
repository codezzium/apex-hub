import { type ModuleManifest, qualify, resolveModules } from "@apex-hub/protocol";
import { createI18n, type I18n, LOCALES, type Locale } from "@apex-hub/web-kit";
import type {
  ActionInput,
  AdminAction,
  AdminSection,
  Contribution,
  MachineAction,
  NavEntry,
  SessionAction,
  SessionPanel,
  SettingsSection,
  ViewInput,
  WebModule,
  WebModuleContext,
} from "./module";

export interface WebRegistry {
  readonly modules: readonly string[];
  nav(): readonly NavEntry[];
  settings(): readonly SettingsSection[];
  sessionPanels(): readonly SessionPanel[];
  sessionActions(): readonly SessionAction[];
  machineActions(): readonly MachineAction[];
  adminSections(): readonly AdminSection[];
  adminActions(): readonly AdminAction[];
}

export interface ActiveWeb {
  readonly registry: WebRegistry;
  readonly i18n: I18n;
}

export const SHELL_STRINGS: Readonly<Record<Locale, Readonly<Record<string, string>>>> = {
  en: { "shell.nav": "Main menu", "shell.empty": "Nothing here yet." },
  tr: { "shell.nav": "Ana menü", "shell.empty": "Burada henüz bir şey yok." },
};

const DEFAULT_ORDER = 100;

interface HubOnlyModule {
  readonly manifest: ModuleManifest;
  readonly hubOnly: true;
}

const byOrder = (a: Contribution, b: Contribution): number => a.order - b.order || a.id.localeCompare(b.id);

class Slot<T extends Contribution> {
  private readonly items = new Map<string, T>();

  constructor(private readonly what: string) {}

  add(item: T): void {
    if (this.items.has(item.id)) {
      throw new Error(`${this.what} "${item.id}" is already registered`);
    }
    this.items.set(item.id, item);
  }

  list(): readonly T[] {
    return [...this.items.values()].sort(byOrder);
  }

  labelKeys(): readonly string[] {
    return [...this.items.values()].map((item) => item.labelKey);
  }
}

export function activateWebModules(
  available: readonly WebModule[],
  activeIds: readonly string[],
  locale: Locale,
): ActiveWeb {
  const known = new Set(available.map((module) => module.manifest.id));
  const active = [...new Set(activeIds)];
  const hubOnly: HubOnlyModule[] = active
    .filter((id) => !known.has(id))
    .map((id) => ({ manifest: { id, phase: 1, core: true }, hubOnly: true }));
  const selection = new Map(active.filter((id) => known.has(id)).map((id) => [id, true] as const));
  const modules = resolveModules<WebModule | HubOnlyModule>([...hubOnly, ...available], selection).filter(
    (module): module is WebModule => !("hubOnly" in module),
  );

  const i18n = createI18n(locale);
  for (const l of LOCALES) {
    i18n.add("shell", l, SHELL_STRINGS[l]);
  }

  const nav = new Slot<NavEntry>("navigation entry");
  const settings = new Slot<SettingsSection>("settings section");
  const sessionPanels = new Slot<SessionPanel>("session panel");
  const sessionActions = new Slot<SessionAction>("session action");
  const machineActions = new Slot<MachineAction>("machine action");
  const adminSections = new Slot<AdminSection>("admin section");
  const adminActions = new Slot<AdminAction>("admin action");

  for (const module of modules) {
    const owner = module.manifest.id;
    for (const l of LOCALES) {
      const catalog = module.strings?.[l];
      if (catalog !== undefined) {
        i18n.add(owner, l, catalog);
      }
    }
    const base = (name: string, input: { labelKey: string; order?: number }): Contribution => ({
      id: qualify(owner, name),
      owner,
      labelKey: input.labelKey,
      order: input.order ?? DEFAULT_ORDER,
    });
    const view = <P>(name: string, input: ViewInput<P>) => ({ ...base(name, input), view: input.view });
    const action = <T extends string>(name: string, input: ActionInput<T>) => ({
      ...base(name, input),
      run: input.run,
    });
    const context: WebModuleContext = {
      id: owner,
      nav: { add: (name, input) => nav.add(view(name, input)) },
      settings: { add: (name, input) => settings.add(view(name, input)) },
      session: {
        panel: (name, input) => sessionPanels.add(view(name, input)),
        action: (name, input) => sessionActions.add(action(name, input)),
      },
      machine: { action: (name, input) => machineActions.add(action(name, input)) },
      admin: {
        section: (name, input) => adminSections.add(view(name, input)),
        action: (name, input) => adminActions.add(action(name, input)),
      },
    };
    module.setup?.(context);
  }

  const slots = [nav, settings, sessionPanels, sessionActions, machineActions, adminSections, adminActions];
  for (const slot of slots) {
    for (const key of slot.labelKeys()) {
      if (!i18n.has(key, "en")) {
        throw new Error(`label "${key}" has no English string`);
      }
    }
  }

  return {
    i18n,
    registry: {
      modules: modules.map((module) => module.manifest.id),
      nav: () => nav.list(),
      settings: () => settings.list(),
      sessionPanels: () => sessionPanels.list(),
      sessionActions: () => sessionActions.list(),
      machineActions: () => machineActions.list(),
      adminSections: () => adminSections.list(),
      adminActions: () => adminActions.list(),
    },
  };
}
