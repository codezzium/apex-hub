export interface LaunchContext {
  readonly sessionId: string;
  readonly runId: string;
  readonly grantId: string;
  readonly cwd: string;
  readonly resume: boolean;
}

export interface LaunchContribution {
  readonly args?: readonly string[];
  readonly cwd?: string;
  readonly env?: Readonly<Record<string, string>>;
}

export type LaunchHook = (context: LaunchContext) => LaunchContribution | undefined;

export interface LaunchPlan {
  readonly args: readonly string[];
  readonly cwd: string;
  readonly env: Readonly<Record<string, string>>;
}

export interface LaunchRegistry {
  hook(owner: string, name: string, fn: LaunchHook): void;
  hooks(): readonly string[];
  plan(context: LaunchContext): LaunchPlan;
}

export class LaunchError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LaunchError";
  }
}

export const RESERVED_FLAGS: ReadonlySet<string> = new Set([
  "-p",
  "--print",
  "--input-format",
  "--output-format",
  "--verbose",
  "--permission-prompt-tool",
  "--permission-mode",
  "--session-id",
  "--resume",
  "-r",
  "--continue",
  "-c",
  "--model",
  "--effort",
  "--settings",
  "--dangerously-skip-permissions",
]);

export const RESERVED_ENV: ReadonlySet<string> = new Set([
  "CLAUDE_CODE_OAUTH_TOKEN",
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_AUTH_TOKEN",
  "ANTHROPIC_BASE_URL",
  "HOME",
  "PATH",
  "SHELL",
  "USER",
]);

const ENV_NAME = /^[A-Z_][A-Z0-9_]*$/;
const SAFE_ARG = /^[^\0\n\r]*$/;

export function createLaunchRegistry(): LaunchRegistry {
  const hooks: { owner: string; name: string; fn: LaunchHook }[] = [];
  return {
    hook(owner, name, fn) {
      if (hooks.some((entry) => entry.name === name)) {
        throw new Error(`launch hook "${name}" is already registered`);
      }
      hooks.push({ owner, name, fn });
    },
    hooks() {
      return hooks.map((entry) => entry.name);
    },
    plan(context) {
      const args: string[] = [];
      const env: Record<string, string> = {};
      const envOwner = new Map<string, string>();
      let cwd = context.cwd;
      let cwdOwner: string | null = null;
      for (const entry of hooks) {
        let contribution: LaunchContribution | undefined;
        try {
          contribution = entry.fn(context);
        } catch (error) {
          const reason = error instanceof Error ? error.message : String(error);
          throw new LaunchError(`launch hook "${entry.name}" failed: ${reason}`);
        }
        if (contribution === undefined) {
          continue;
        }
        for (const arg of contribution.args ?? []) {
          if (!SAFE_ARG.test(arg)) {
            throw new LaunchError(`launch hook "${entry.name}" passed an argument with a control character`);
          }
          const flag = arg.split("=", 1)[0] ?? arg;
          if (RESERVED_FLAGS.has(flag)) {
            throw new LaunchError(`launch hook "${entry.name}" may not set the core flag "${flag}"`);
          }
          args.push(arg);
        }
        if (contribution.cwd !== undefined) {
          if (cwdOwner !== null) {
            throw new LaunchError(
              `launch hooks "${cwdOwner}" and "${entry.name}" both change the working folder`,
            );
          }
          if (!contribution.cwd.startsWith("/") || !SAFE_ARG.test(contribution.cwd)) {
            throw new LaunchError(`launch hook "${entry.name}" set an invalid working folder`);
          }
          cwd = contribution.cwd;
          cwdOwner = entry.name;
        }
        for (const [key, value] of Object.entries(contribution.env ?? {})) {
          if (!ENV_NAME.test(key) || RESERVED_ENV.has(key)) {
            throw new LaunchError(`launch hook "${entry.name}" may not set the variable "${key}"`);
          }
          const previous = envOwner.get(key);
          if (previous !== undefined) {
            throw new LaunchError(`launch hooks "${previous}" and "${entry.name}" both set "${key}"`);
          }
          if (!SAFE_ARG.test(value)) {
            throw new LaunchError(
              `launch hook "${entry.name}" set "${key}" to a value with a control character`,
            );
          }
          env[key] = value;
          envOwner.set(key, entry.name);
        }
      }
      return { args, cwd, env };
    },
  };
}
