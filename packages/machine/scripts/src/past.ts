import { remoteCommand, ScriptError } from "./quote";
import { ONLY_MESSAGES } from "./record";
import { isSafeId } from "./runs";

const LIST_HEAD = "/apex-past";
const WHOLE_HEAD = "/apex-whole";
const PLACE_HEAD = "/apex-place";
const END = "/end";
const NAME = "????????-????-????-????-????????????.jsonl";

const PAST_MOST = 200;
const PAST_PART = 256 * 1024;
const NAME_MOST = 200;

export const PAST_BYTES = 4 * 1024 * 1024;
export const WHOLE_BYTES = 1024 * 1024 * 1024;

export const PAST_SCRIPT = `where=$1 most=$2 part=$3 here= names='*' like=-path
export LC_ALL=C
leave() { printf '\\n${END}\\n'; exit 0; }
printf '${LIST_HEAD}\\n'
if [ -n "$where" ]; then
  case $where in "~") where=$HOME ;; "~/"*) where=$HOME/\${where#"~/"} ;; esac
  here=$(cd -- "$where" 2>/dev/null && pwd -P) || { printf 'missing\\n'; leave; }
  if real=$(LC_ALL=C.UTF-8 cygpath -w -- "$here" 2>/dev/null); then like=-ipath real=\${real#'\\\\?\\'}; else real=$here; fi
  names=$(printf %s "$real" | sed "s/[$(printf '\\360-\\367')]/--/g" | tr -d '\\200-\\277' | tr -c 'A-Za-z0-9' '-')
  [ "\${#names}" -le ${NAME_MOST} ] || names=$(printf %.${NAME_MOST}s "$names")-'*'
fi
printf 'here %s\\n' "$here"
cd -- "\${CLAUDE_CONFIG_DIR:-$HOME/.claude}/projects" 2>/dev/null || leave
found=$(find . -mindepth 2 -maxdepth 2 -type f "$like" "./$names/${NAME}" -exec stat -c '%Y %s %n' -- {} + 2>/dev/null | sort -rn)
[ -n "$found" ] || leave
printf 'now %s\\ncount %s\\n' "$(date +%s)" "$(printf '%s\\n' "$found" | wc -l)"
found=$(printf '%s\\n' "$found" | head -n "$most")
printf '%s\\n' "$found"
set -f
IFS='
'
set -- $(printf '%s\\n' "$found" | cut -d ' ' -f 3-)
printf '/folders\\n'
grep -a -H -m 1 -o '"cwd":"\\([^"\\\\]\\|\\\\.\\)*"' -- "$@" 2>/dev/null
printf '/marks\\n'
tail -v -c "$part" -- "$@" 2>/dev/null | awk '
function out(k) { for (k in kept) print kept[k]; split("", kept) }
/^==> \\.\\// { out(); print; next }
/^[{]"type":"(custom-title|ai-title|last-prompt|summary)"/ { split($0, part, "\\""); kept[part[4]] = $0 }
END { out() }'
leave
`;

const AS_WRITTEN = `if command -v cygpath >/dev/null 2>&1; then
  case $project in -[a-z]-*) drive=\${project#-} drive=\${drive%%-*}; project="[$drive$(printf %s "$drive" | tr a-z A-Z)]--\${project#-?-}" ;; esac
fi`;

export const WHOLE_RECORD_SCRIPT = `id=$1 most=$2 project=$3 found=
${AS_WRITTEN}
for f in "\${CLAUDE_CONFIG_DIR:-$HOME/.claude}"/projects/$project/"$id".jsonl; do
  [ -f "$f" ] && found=$f
done
printf '${WHOLE_HEAD}\\n'
if [ -n "$found" ]; then
  now=$(date +%s)
  at=$(stat -c %Y -- "$found" 2>/dev/null || echo "$now")
  size=$(stat -c %s -- "$found" 2>/dev/null || echo 0)
  printf 'found %s %s\\n' "$((now - at))" "$size"
  tail -c "$most" -- "$found" | LC_ALL=C sed -n -e '/^{"type":"\\(custom-title\\|ai-title\\)"/{p;d;}' -e 's/"type":"base64",\\("media_type":"[^"]*",\\)*"data":"[^"]*"/"type":"base64","data":""/g' -e 's/"base64":"[^"]*"/"base64":""/g' -e 's/"signature":"[^"]*"/"signature":""/g' ${ONLY_MESSAGES}
fi
printf '\\n${END}\\n'
exit 0
`;

export const RECORD_PLACE_SCRIPT = `id=$1 project=$2 found= place=none
${AS_WRITTEN}
for f in "\${CLAUDE_CONFIG_DIR:-$HOME/.claude}"/projects/$project/"$id".jsonl; do
  [ -f "$f" ] && found=$f
done
if [ -n "$found" ]; then
  place=newest
  for f in "\${CLAUDE_CONFIG_DIR:-$HOME/.claude}"/projects/*/"$id".jsonl; do
    [ "$f" -nt "$found" ] && place=older
  done
fi
printf '\\n${PLACE_HEAD} %s\\n' "$place"
exit 0
`;

export interface PastRecord {
  readonly id: string;
  readonly project: string;
  readonly bytes: number;
  readonly quietMs: number;
  readonly startedIn: string | null;
  readonly title: string;
  readonly asked: string;
}

export interface PastRecords {
  readonly here: string;
  readonly total: number;
  readonly records: readonly PastRecord[];
}

const FILE = /^(\d+) (\d+) \.\/([^/]+)\/([0-9a-f-]{36})\.jsonl$/;
const FOLDER = /^\.\/[^/]+\/([0-9a-f-]{36})\.jsonl:"cwd":(".*")$/;
const MARKED = /^==> \.\/[^/]+\/([0-9a-f-]{36})\.jsonl <==$/;
const TITLES = [
  ["custom-title", "customTitle"],
  ["ai-title", "aiTitle"],
  ["summary", "summary"],
] as const;

function parsed(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

const field = (line: unknown, name: string): string => {
  const value: unknown = typeof line === "object" && line !== null ? Reflect.get(line, name) : null;
  return typeof value === "string" ? value : "";
};

export function titleIn(marks: ReadonlyMap<string, unknown>): string {
  for (const [type, name] of TITLES) {
    const title = field(marks.get(type), name).trim();
    if (title !== "") {
      return title;
    }
  }
  return "";
}

export function markOf(line: string): readonly [type: string, mark: unknown] | null {
  const mark = line.startsWith('{"type":"') ? parsed(line) : null;
  const type = field(mark, "type");
  return type === "" ? null : [type, mark];
}

export function projectOf(folder: string): string {
  const name = folder.replace(/[^A-Za-z0-9]/g, "-");
  return name.length > NAME_MOST ? `${name.slice(0, NAME_MOST)}-*` : name;
}

const unixProject = (name: string): string =>
  name.replace(/^([A-Za-z])--/, (_, drive: string) => `-${drive.toLowerCase()}-`);

export const isProjectOf = (project: string, folder: string): boolean => {
  const name = projectOf(folder);
  return name.endsWith("*") ? project.startsWith(name.slice(0, -1)) : project === name;
};

export function pastCommand(folder: string | null): string {
  return remoteCommand(PAST_SCRIPT, [folder ?? "", String(PAST_MOST), String(PAST_PART)]);
}

export function wholeRecordCommand(id: string, folder: string): string {
  if (!isSafeId(id) || !folder.startsWith("/")) {
    throw new ScriptError("a record needs its id and an absolute folder");
  }
  return remoteCommand(WHOLE_RECORD_SCRIPT, [id, String(WHOLE_BYTES), projectOf(folder)]);
}

export type RecordPlace = "newest" | "older" | "none";

export function recordPlaceCommand(id: string, folder: string): string {
  if (!isSafeId(id) || !folder.startsWith("/")) {
    throw new ScriptError("a record needs its id and an absolute folder");
  }
  return remoteCommand(RECORD_PLACE_SCRIPT, [id, projectOf(folder)]);
}

export function parseRecordPlace(stdout: string): RecordPlace | null {
  const place = /(?:^|\n)\/apex-place (newest|older|none)\n$/.exec(stdout)?.[1];
  return place === "newest" || place === "older" || place === "none" ? place : null;
}

export function parsePast(stdout: string): PastRecords | "missing" | null {
  const start = stdout.indexOf(`${LIST_HEAD}\n`);
  if (start === -1 || !stdout.endsWith(`\n${END}\n`)) {
    return null;
  }
  const lines = stdout.slice(start + LIST_HEAD.length + 1, -(END.length + 2)).split("\n");
  if (lines[0] === "missing") {
    return "missing";
  }
  if (lines[0]?.startsWith("here ") !== true) {
    return null;
  }
  const here = lines[0].slice(5);
  const now = Number(lines[1]?.slice(4) ?? 0);
  const total = Number(lines[2]?.slice(6) ?? 0);
  const startedIn = new Map<string, string>();
  const marks = new Map<string, Map<string, unknown>>();
  let current: Map<string, unknown> | null = null;
  for (const line of lines) {
    const [, about, folder] = FOLDER.exec(line) ?? [];
    if (about !== undefined && folder !== undefined && !startedIn.has(about)) {
      const path = parsed(folder);
      if (typeof path === "string") {
        startedIn.set(about, path);
      }
      continue;
    }
    const [, id] = MARKED.exec(line) ?? [];
    if (id !== undefined) {
      current = marks.get(id) ?? new Map<string, unknown>();
      marks.set(id, current);
      continue;
    }
    const mark = current === null ? null : markOf(line);
    if (mark !== null) {
      current?.set(...mark);
    }
  }
  const records = lines.flatMap((line): PastRecord[] => {
    const [, changed, bytes, project, id] = FILE.exec(line) ?? [];
    if (id === undefined || project === undefined) {
      return [];
    }
    const own = marks.get(id) ?? new Map<string, unknown>();
    return [
      {
        id,
        project: unixProject(project),
        bytes: Number(bytes),
        quietMs: Math.max(0, now - Number(changed)) * 1000,
        startedIn: startedIn.get(id) ?? null,
        title: titleIn(own),
        asked: field(own.get("last-prompt"), "lastPrompt").trim(),
      },
    ];
  });
  return { here, total: Math.max(total, records.length), records };
}

export type WholeStep =
  | { readonly kind: "found"; readonly quietMs: number; readonly bytes: number }
  | { readonly kind: "none" }
  | { readonly kind: "line"; readonly text: string }
  | { readonly kind: "end" };

export function wholeRecordReader(): (line: string) => WholeStep | null {
  let place: "before" | "head" | "lines" = "before";
  return (line) => {
    if (place === "before") {
      place = line === WHOLE_HEAD ? "head" : "before";
      return null;
    }
    if (place === "head") {
      place = "lines";
      const [, seconds, bytes] = /^found (-?\d+) (\d+)$/.exec(line) ?? [];
      return seconds === undefined
        ? { kind: "none" }
        : { kind: "found", quietMs: Math.max(0, Number(seconds)) * 1000, bytes: Number(bytes) };
    }
    return line === END ? { kind: "end" } : line === "" ? null : { kind: "line", text: line };
  };
}
