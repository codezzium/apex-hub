import { shQuote } from "./quote";
import { LOCAL_BIN } from "./runs";

export const VAULT_EXIT = {
  badArguments: 64,
  badToken: 65,
  setupFailed: 66,
  missing: 67,
  noCommand: 68,
} as const;

const PRELUDE = `set -u
umask 077
case $1 in ''|*[!A-Za-z0-9_-]*) exit ${VAULT_EXIT.badArguments} ;; esac
case \${2:-} in ''|*[!A-Za-z0-9_-]*) exit ${VAULT_EXIT.badArguments} ;; esac
s="$HOME/.local/state/apex-hub/$1/slots"
f="$s/$2"`;

export const SLOT_WRITE_SCRIPT = `${PRELUDE}
t=$(cat)
case $t in sk-ant-oat[0-9][0-9]-*) ;; *) exit ${VAULT_EXIT.badToken} ;; esac
case $t in *[!A-Za-z0-9_-]*) exit ${VAULT_EXIT.badToken} ;; esac
mkdir -p -- "$s" && chmod 700 -- "$s" || exit ${VAULT_EXIT.setupFailed}
printf '%s' "$t" >"$f.tmp" && chmod 600 -- "$f.tmp" && mv -f -- "$f.tmp" "$f" || { rm -f -- "$f.tmp"; exit ${VAULT_EXIT.setupFailed}; }
echo stored`;

export const SLOT_READ_SCRIPT = `${PRELUDE}
[ -s "$f" ] || exit ${VAULT_EXIT.missing}
cat -- "$f"`;

export const SLOT_CHECK_SCRIPT = `${PRELUDE}
if [ -s "$f" ]; then echo present; else echo missing; fi`;

export const SLOT_REMOVE_SCRIPT = `${PRELUDE}
rm -f -- "$f" "$f.tmp" || exit ${VAULT_EXIT.setupFailed}
echo removed`;

export const SLOT_IDENTIFY_SCRIPT = `${PRELUDE}
[ -s "$f" ] || exit ${VAULT_EXIT.missing}
shift 2
[ $# -gt 0 ] || exit ${VAULT_EXIT.badArguments}
unset ANTHROPIC_API_KEY ANTHROPIC_AUTH_TOKEN
${LOCAL_BIN}
CLAUDE_CODE_OAUTH_TOKEN=$(cat -- "$f"); export CLAUDE_CODE_OAUTH_TOKEN
exec "$@" auth status --json`;

export const USAGE_PROBE_ARGS: readonly string[] = [
  "-p",
  "ok",
  "--model",
  "haiku",
  "--effort",
  "low",
  "--system-prompt",
  "Reply with OK.",
  "--tools",
  "",
  "--setting-sources",
  "",
  "--strict-mcp-config",
  "--disable-slash-commands",
  "--no-session-persistence",
  "--max-turns",
  "1",
  "--output-format",
  "stream-json",
  "--verbose",
];

export const SLOT_USAGE_SCRIPT = `${PRELUDE}
[ -s "$f" ] || exit ${VAULT_EXIT.missing}
w="$HOME/.local/state/apex-hub/$1/probe"
shift 2
[ $# -gt 0 ] || exit ${VAULT_EXIT.badArguments}
mkdir -p -- "$w" && chmod 700 -- "$w" && cd -- "$w" || exit ${VAULT_EXIT.setupFailed}
unset ANTHROPIC_API_KEY ANTHROPIC_AUTH_TOKEN
${LOCAL_BIN}
command -v "$1" >/dev/null 2>&1 || exit ${VAULT_EXIT.noCommand}
CLAUDE_CODE_OAUTH_TOKEN=$(cat -- "$f"); export CLAUDE_CODE_OAUTH_TOKEN
CLAUDE_CODE_MAX_RETRIES=1 API_TIMEOUT_MS=10000; export CLAUDE_CODE_MAX_RETRIES API_TIMEOUT_MS
exec "$@" ${USAGE_PROBE_ARGS.map(shQuote).join(" ")} </dev/null`;

export const SETUP_TOKEN_SCRIPT = `set -u
[ $# -gt 0 ] || exit ${VAULT_EXIT.badArguments}
unset ANTHROPIC_API_KEY ANTHROPIC_AUTH_TOKEN CLAUDE_CODE_OAUTH_TOKEN
${LOCAL_BIN}
exec "$@" setup-token`;

export function slotPath(hubId: string, slotId: string): string {
  return `~/.local/state/apex-hub/${hubId}/slots/${slotId}`;
}
