export class ScriptError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ScriptError";
  }
}

export function shQuote(value: string): string {
  if (value.includes("\0")) {
    throw new ScriptError("a shell argument cannot contain a NUL byte");
  }
  return `'${value.replace(/['\\]/g, (mark) => `'\\${mark}'`)}'`;
}

export function remoteCommand(script: string, args: readonly string[] = []): string {
  if (script.includes("\r")) {
    throw new ScriptError("a script cannot contain a carriage return");
  }
  return ["sh", "-c", shQuote(script), "apex", ...args.map(shQuote)].join(" ");
}

const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

export function isEnvName(value: string): boolean {
  return ENV_NAME.test(value);
}
