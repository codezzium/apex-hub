const HEAD = "/apex-record";
const END = "/end";
const MINUTE = 60;

export const RECORD_BYTES = 12 * 1024 * 1024;
export const GLANCE_BYTES = 256 * 1024;
export const GLANCE_PART = 4 * 1024 * 1024;

export const ONLY_MESSAGES = `-e '/^{"parentUuid":[^,]*,"isSidechain":true/d' -e '/"attachment":{"type":"queued_command"/{p;d;}' -e 's/^\\({"parentUuid":[^,]*,"isSidechain":[a-z]*\\),"attachment":.*\\("uuid":"[0-9a-f-]*","timestamp":"[^"]*"\\).*$/\\1,"type":"attachment",\\2}/' -e '/^{"parentUuid":/p'`;

export const RECORD_SCRIPT = `id=$1 most=$2 known=$3 part=$4 found=
for f in "\${CLAUDE_CONFIG_DIR:-$HOME/.claude}"/projects/*/"$id".jsonl; do
  [ -f "$f" ] || continue
  if [ -z "$found" ] || [ "$f" -nt "$found" ]; then found=$f; fi
done
printf '${HEAD}\\n'
if [ -n "$found" ]; then
  now=$(date +%s)
  at=$(stat -c %Y -- "$found" 2>/dev/null || echo "$now")
  stamp=$(stat -c %s-%Y -- "$found" 2>/dev/null || echo "$now")
  printf 'found %s %s\\n' "$((now - at))" "$stamp"
  [ "$stamp" = "$known" ] || if [ -n "$part" ]; then tail -c "$part" -- "$found"; else cat -- "$found"; fi | LC_ALL=C sed -n ${ONLY_MESSAGES} | tail -c "$most"
fi
printf '\\n${END}\\n'
exit 0
`;

export interface ClaudeRecord {
  readonly quietMinutes: number;
  readonly stamp: string;
  readonly lines: readonly string[];
}

export function parseRecord(stdout: string): ClaudeRecord | "none" | null {
  const start = stdout.indexOf(`${HEAD}\n`);
  if (start === -1 || !stdout.endsWith(`\n${END}\n`)) {
    return null;
  }
  const [first = "", ...rest] = stdout
    .slice(start + HEAD.length + 1, stdout.length - END.length - 1)
    .split("\n");
  const [, seconds, stamp] = /^found (\d+) ([\d-]+)$/.exec(first) ?? [];
  return seconds === undefined || stamp === undefined
    ? "none"
    : { quietMinutes: Number(seconds) / MINUTE, stamp, lines: rest.filter((line) => line !== "") };
}
