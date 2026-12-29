import type { VisibilityRule } from "@apex-hub/core-policy";
import type { ModuleManifest, Principal } from "@apex-hub/protocol";
import type { BlobStore, Database, HubStore, Migration } from "@apex-hub/server-store";
import type { z } from "zod";
import type { AuthProvider, SignInStep } from "./auth";
import type { Clock } from "./clock";
import type { FileRoute } from "./files";
import type { HookHandler, HookMap, HookName } from "./hooks";
import type { HostKindDefinition } from "./hosts";
import type { ImportTarget } from "./importers";
import type { LaunchContext, LaunchHook, LaunchPlan } from "./launch";
import type { Logger } from "./log";
import type { OpDefinition, OpResult } from "./ops";
import type { ServiceKey, StopHook } from "./services";
import type { SocketRoute } from "./sockets";
import type { TopicDefinition } from "./topics";

export interface ModuleContext<S> {
  readonly id: string;
  readonly core: boolean;
  readonly settings: S;
  readonly dataDir: string;
  readonly bootId: string;
  readonly db: Database;
  readonly store: HubStore;
  readonly clock: Clock;
  readonly log: Logger;
  readonly blobs: BlobStore;
  readonly ops: {
    register<I, O>(name: string, def: OpDefinition<I, O>): void;
  };
  readonly topics: {
    register(name: string, def: TopicDefinition): void;
  };
  readonly hooks: {
    on<K extends HookName>(name: K, fn: HookHandler<K>): void;
    emit<K extends HookName>(name: K, payload: HookMap[K]): Promise<void>;
  };
  readonly hosts: {
    register(kind: string, def: HostKindDefinition): void;
  };
  readonly files: {
    register(def: FileRoute): void;
  };
  readonly sockets: {
    register(route: SocketRoute): void;
  };
  readonly auth: {
    provider(name: string, def: AuthProvider): void;
    signInStep(name: string, def: SignInStep): void;
  };
  readonly policy: {
    action(name: string): void;
    visibility(name: string, rule: VisibilityRule): void;
  };
  readonly launch: {
    hook(name: string, fn: LaunchHook): void;
    plan(context: LaunchContext): LaunchPlan;
  };
  readonly importers: {
    target<T>(name: string, def: ImportTarget<T>): void;
  };
  readonly services: {
    provide<T>(key: ServiceKey<T>, value: T): void;
    use<T>(key: ServiceKey<T>): T;
  };
  readonly gateway: {
    dispatch(principal: Principal, op: string, args: unknown, opId?: string): Promise<OpResult>;
    canSubscribe(principal: Principal, topic: string): Promise<boolean>;
  };
  readonly lifecycle: {
    onStart(fn: StopHook): void;
    onStop(fn: StopHook): void;
  };
}

export interface ServerModule<S = Record<string, never>> {
  readonly manifest: ModuleManifest;
  readonly settings?: z.ZodType<S>;
  readonly migrations?: readonly Migration[];
  setup?(context: ModuleContext<S>): void | Promise<void>;
}

export function defineServerModule<S = Record<string, never>>(module: ServerModule<S>): ServerModule<S> {
  return module;
}
