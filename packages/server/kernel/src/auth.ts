import { type Principal, PrincipalSchema } from "@apex-hub/protocol";
import type { Logger } from "./log";

export interface AuthProvider {
  authenticate(request: Request): Principal | null | Promise<Principal | null>;
}

export type SignInStepResult = { readonly ok: true } | { readonly ok: false; readonly challenge: string };

export interface SignInStepInput {
  readonly principal: Principal;
  readonly request: Request;
}

export interface SignInStep {
  run(input: SignInStepInput): SignInStepResult | Promise<SignInStepResult>;
}

export interface AuthRegistry {
  provider(owner: string, name: string, def: AuthProvider): void;
  signInStep(owner: string, name: string, def: SignInStep): void;
  providers(): readonly string[];
  signInSteps(): readonly string[];
  authenticate(request: Request): Promise<Principal | null>;
  runSignInSteps(input: SignInStepInput): Promise<SignInStepResult>;
}

interface Named<T> {
  readonly owner: string;
  readonly name: string;
  readonly def: T;
}

export function createAuthRegistry(log: Logger): AuthRegistry {
  const providers: Named<AuthProvider>[] = [];
  const steps: Named<SignInStep>[] = [];
  const add = <T>(list: Named<T>[], what: string, owner: string, name: string, def: T): void => {
    if (list.some((entry) => entry.name === name)) {
      throw new Error(`${what} "${name}" is already registered`);
    }
    list.push({ owner, name, def });
  };
  return {
    provider(owner, name, def) {
      add(providers, "auth provider", owner, name, def);
    },
    signInStep(owner, name, def) {
      add(steps, "sign-in step", owner, name, def);
    },
    providers() {
      return providers.map((entry) => entry.name);
    },
    signInSteps() {
      return steps.map((entry) => entry.name);
    },
    async authenticate(request) {
      for (const entry of providers) {
        let result: Principal | null = null;
        try {
          result = await entry.def.authenticate(request);
        } catch (error) {
          log.error("auth provider failed", { provider: entry.name, module: entry.owner, error });
          continue;
        }
        if (result === null) {
          continue;
        }
        const parsed = PrincipalSchema.safeParse(result);
        if (!parsed.success) {
          log.error("auth provider returned an invalid principal", {
            provider: entry.name,
            module: entry.owner,
          });
          continue;
        }
        return parsed.data;
      }
      return null;
    },
    async runSignInSteps(input) {
      for (const entry of steps) {
        let result: SignInStepResult;
        try {
          result = await entry.def.run(input);
        } catch (error) {
          log.error("sign-in step failed", { step: entry.name, module: entry.owner, error });
          return { ok: false, challenge: "error" };
        }
        if (result.ok !== true) {
          return result;
        }
      }
      return { ok: true };
    },
  };
}
