import { HubError, type Principal, type Realm, refuse, type WireError } from "@apex-hub/protocol";
import { z } from "zod";
import type { Logger } from "./log";

export interface OpCall {
  readonly principal: Principal;
  readonly opId: string | undefined;
}

export interface OpDefinition<I, O> {
  readonly realm: Realm;
  readonly input: z.ZodType<I>;
  readonly mutation?: boolean;
  readonly allow?: (principal: Principal) => boolean;
  handler(args: I, call: OpCall): O | Promise<O>;
}

export type OpResult =
  | { readonly ok: true; readonly data: unknown }
  | { readonly ok: false; readonly err: WireError };

interface Entry {
  readonly owner: string;
  readonly def: OpDefinition<unknown, unknown>;
}

export interface OpRegistry {
  register<I, O>(owner: string, name: string, def: OpDefinition<I, O>): void;
  has(name: string): boolean;
  names(): readonly string[];
  dispatch(principal: Principal, name: string, args: unknown, opId?: string): Promise<OpResult>;
}

const MESSAGE_LIMIT = 2000;

const fail = (error: HubError): OpResult => ({ ok: false, err: error.toWire() });

export function createOpRegistry(log: Logger): OpRegistry {
  const ops = new Map<string, Entry>();
  return {
    register(owner, name, def) {
      if (ops.has(name)) {
        throw new Error(`op "${name}" is already registered by module "${ops.get(name)?.owner}"`);
      }
      ops.set(name, { owner, def });
    },
    has(name) {
      return ops.has(name);
    },
    names() {
      return [...ops.keys()].sort();
    },
    async dispatch(principal, name, args, opId) {
      const entry = ops.get(name);
      if (entry === undefined) {
        return fail(refuse("old_page", { name }));
      }
      if (entry.def.realm !== principal.realm) {
        return fail(new HubError("forbidden", `op "${name}" is not available here`));
      }
      if (entry.def.allow !== undefined && !entry.def.allow(principal)) {
        return fail(refuse("admin_only", { name }));
      }
      if (entry.def.mutation === true && (opId === undefined || opId === "")) {
        return fail(new HubError("invalid", `op "${name}" needs an opId`));
      }
      const parsed = entry.def.input.safeParse(args);
      if (!parsed.success) {
        return fail(
          refuse("bad_input", {}, { message: z.prettifyError(parsed.error).slice(0, MESSAGE_LIMIT) }),
        );
      }
      try {
        const data = await entry.def.handler(parsed.data, { principal, opId });
        return { ok: true, data: data === undefined ? null : data };
      } catch (error) {
        if (error instanceof HubError) {
          return fail(error);
        }
        log.error("op failed", { op: name, module: entry.owner, error });
        return fail(new HubError("internal"));
      }
    },
  };
}
