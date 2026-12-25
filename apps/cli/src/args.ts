export type Command =
  | { readonly kind: "serve" }
  | { readonly kind: "recover"; readonly username: string | undefined }
  | { readonly kind: "help" }
  | { readonly kind: "error"; readonly message: string };

export const USAGE = `Usage: apex-hub <command>

Commands:
  serve                  start the hub
  admin recover [name]   make a one-time link that sets a new password for an admin
  help                   show this text

Environment:
  APEX_HUB_DATA       data folder (default ./data)
  APEX_HUB_HOST       address to listen on (default 127.0.0.1)
  APEX_HUB_PORT       port to listen on (default 8080)
  APEX_HUB_WEB_DIST   built web app to serve`;

export function parseArgs(argv: readonly string[]): Command {
  const [first, ...rest] = argv;
  if (first === undefined || first === "help" || first === "--help" || first === "-h") {
    return rest.length === 0 ? { kind: "help" } : { kind: "error", message: "help takes no arguments" };
  }
  if (first === "serve") {
    return rest.length === 0
      ? { kind: "serve" }
      : { kind: "error", message: `unexpected argument "${rest[0]}"` };
  }
  if (first === "admin") {
    const [action, username, extra] = rest;
    if (action !== "recover") {
      return {
        kind: "error",
        message: action === undefined ? "admin needs a command" : `unknown command "admin ${action}"`,
      };
    }
    const odd = username?.startsWith("-") ? username : extra;
    return odd === undefined
      ? { kind: "recover", username }
      : { kind: "error", message: `unexpected argument "${odd}"` };
  }
  return { kind: "error", message: `unknown command "${first}"` };
}
