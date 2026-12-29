import { createPolicy, type Policy } from "@apex-hub/core-policy";
import { qualify } from "@apex-hub/protocol";
import type { BlobRoot, HubStore } from "@apex-hub/server-store";
import { type AuthRegistry, createAuthRegistry } from "./auth";
import type { Clock } from "./clock";
import { createFileRegistry, type FileRegistry } from "./files";
import { createHookBus, type HookBus } from "./hooks";
import { createHostRegistry, type HostRegistry } from "./hosts";
import { createImportRegistry, type ImportRegistry } from "./importers";
import { createLaunchRegistry, type LaunchRegistry } from "./launch";
import type { Logger } from "./log";
import type { ModuleContext, ServerModule } from "./module";
import { createOpRegistry, type OpRegistry } from "./ops";
import { createServiceRegistry, type ServiceRegistry, type StopHook } from "./services";
import { createSocketRegistry, type SocketRegistry } from "./sockets";
import { createTopicRegistry, type TopicRegistry } from "./topics";

export interface Registries {
  readonly ops: OpRegistry;
  readonly topics: TopicRegistry;
  readonly hooks: HookBus;
  readonly hosts: HostRegistry;
  readonly files: FileRegistry;
  readonly sockets: SocketRegistry;
  readonly auth: AuthRegistry;
  readonly policy: Policy;
  readonly launch: LaunchRegistry;
  readonly importers: ImportRegistry;
  readonly services: ServiceRegistry;
  readonly startHooks: { readonly module: string; readonly fn: StopHook }[];
  readonly stopHooks: { readonly module: string; readonly fn: StopHook }[];
}

export function createRegistries(log: Logger): Registries {
  return {
    ops: createOpRegistry(log),
    topics: createTopicRegistry(log),
    hooks: createHookBus(log),
    hosts: createHostRegistry(log),
    files: createFileRegistry(),
    sockets: createSocketRegistry(),
    auth: createAuthRegistry(log),
    policy: createPolicy(),
    launch: createLaunchRegistry(),
    importers: createImportRegistry(),
    services: createServiceRegistry(),
    startHooks: [],
    stopHooks: [],
  };
}

export interface ContextInput<S> {
  readonly module: ServerModule<S>;
  readonly settings: S;
  readonly registries: Registries;
  readonly store: HubStore;
  readonly clock: Clock;
  readonly log: Logger;
  readonly blobs: BlobRoot;
  readonly dataDir: string;
  readonly bootId: string;
  readonly reachable: ReadonlySet<string>;
}

export function createModuleContext<S>(input: ContextInput<S>): ModuleContext<S> {
  const { module, registries } = input;
  const id = module.manifest.id;
  const core = module.manifest.core === true;
  const name = (local: string): string => qualify(id, local);
  return {
    id,
    core,
    settings: input.settings,
    dataDir: input.dataDir,
    bootId: input.bootId,
    db: input.store.db,
    store: input.store,
    clock: input.clock,
    log: input.log.child({ module: id }),
    blobs: input.blobs.forModule(id),
    ops: {
      register: (local, def) => registries.ops.register(id, name(local), def),
    },
    topics: {
      register: (local, def) => registries.topics.register(id, core ? local : name(local), def),
    },
    hooks: {
      on: (hook, fn) => registries.hooks.on(id, hook, fn),
      emit: (hook, payload) => {
        if (!core) {
          return Promise.reject(new Error(`module "${id}" may not emit core hooks`));
        }
        return registries.hooks.emit(hook, payload);
      },
    },
    hosts: {
      register: (kind, def) => registries.hosts.register(id, name(kind), def),
    },
    files: {
      register: (def) => registries.files.register(id, def),
    },
    sockets: {
      register: (route) => registries.sockets.register(id, route),
    },
    auth: {
      provider: (local, def) => registries.auth.provider(id, name(local), def),
      signInStep: (local, def) => registries.auth.signInStep(id, name(local), def),
    },
    policy: {
      action: (local) => registries.policy.addAction(name(local)),
      visibility: (local, rule) => registries.policy.addVisibilityRule(name(local), rule),
    },
    launch: {
      hook: (local, fn) => registries.launch.hook(id, name(local), fn),
      plan: (context) => {
        if (!core) {
          throw new Error(`module "${id}" may not plan a launch`);
        }
        return registries.launch.plan(context);
      },
    },
    importers: {
      target: (local, def) => registries.importers.target(id, name(local), def),
    },
    services: {
      provide: (key, value) => registries.services.provide(id, key, value),
      use: (key) => registries.services.use(id, input.reachable, key),
    },
    gateway: {
      dispatch: (principal, op, args, opId) => registries.ops.dispatch(principal, op, args, opId),
      canSubscribe: (principal, topic) => registries.topics.canSubscribe(principal, topic),
    },
    lifecycle: {
      onStart: (fn) => {
        registries.startHooks.push({ module: id, fn });
      },
      onStop: (fn) => {
        registries.stopHooks.push({ module: id, fn });
      },
    },
  };
}
