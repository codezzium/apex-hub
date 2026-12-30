const HEAD = "/apex-worktree";
const PATCH = "/apex-patch";
const END = "/end";

const SEEN_LIMIT = 2000;
const FILE_LIMIT = 500;
const PATCH_BYTES = 400_000;
const PATH_CHARS = 4096;
const BRANCH_CHARS = 300;
const GIT_SECONDS = 15;
const BIG_FILE_MB = 16;
const INNER_LIMIT = 20;
const SLOW_PATCH = 3;

export const GIT_ENTER = `p=$1 f=\${2:-} o=\${3:-} c=\${4:+-U$4} h=\${5:-}
case $p in "~") p=$HOME ;; "~/"*) p=$HOME/\${p#"~/"} ;; esac
export LC_ALL=C GIT_OPTIONAL_LOCKS=0 GIT_LITERAL_PATHSPECS=1 GIT_NO_LAZY_FETCH=1 GIT_ALLOW_PROTOCOL=none
leave() { printf '\\0${HEAD}\\0%s\\0${END}\\0' "$1"; exit 0; }
stuck() { case $1 in 124 | 143) leave slow ;; *) leave refused ;; esac; }
cd -- "$p" 2>/dev/null || leave missing
command -v git >/dev/null 2>&1 || leave none
t=
timeout 5 true 2>/dev/null && t='timeout ${GIT_SECONDS}'
w=$($t git rev-parse --is-inside-work-tree --show-prefix 2>/dev/null)
e=$?
if [ $e != 0 ]; then
  case $($t git rev-parse --git-dir 2>&1) in
    *"not a git repository"*) leave none ;;
    *"dubious ownership"*) leave owner ;;
    *) stuck $e ;;
  esac
fi
case $w in true*) ;; *) leave none ;; esac
k=$($t git config --name-only --get-regexp '^filter\\..*\\.(clean|smudge|process|required)$' 2>/dev/null)
e=$?
[ $e -le 1 ] || stuck $e
set -f
IFS='
'
set --
for n in $k; do
  case $n in
    *=*) leave refused ;;
    *.required) set -- "$@" -c "$n=false" ;;
    *) set -- "$@" -c "$n=" ;;
  esac
done
unset IFS
g="$t git --no-pager -c core.fsmonitor= -c core.hooksPath=/dev/null -c core.bigFileThreshold=${BIG_FILE_MB}m"
q='--no-color --no-ext-diff --no-textconv'
d="$q -M --relative --submodule=short --ignore-submodules=dirty"
b=$($g rev-parse -q --verify HEAD 2>/dev/null)
e=$?
[ $e != 1 ] || { b=$($g hash-object -t tree --stdin </dev/null 2>/dev/null); e=$?; }
[ $e = 0 ] || stuck $e`;

export const WORKTREE_SCRIPT = `${GIT_ENTER}
X=\${w#true}
X=\${X#?}
export X
[ -z "$X" ] || ! GIT_LITERAL_PATHSPECS=0 $g check-ignore -q . 2>/dev/null || leave none
lines() { tr '\\n\\000' '\\001\\n'; }
back() { tr '\\n\\001' '\\000\\n'; }
capped() {
  lines | awk '
    more > 0 { more--; if (seen <= ${SEEN_LIMIT}) print; next }
    /^\\// { code = $0; next }
    /^[?] / && ("/" substr($0, 3 + length(ENVIRON["X"]))) ~ /\\/(node_modules|site-packages)\\// { left++; next }
    /^[?] .*\\/$/ { $0 = "S " substr($0, 3, length($0) - 3) }
    /^S / { if (++inner <= ${INNER_LIMIT}) print; next }
    /^[0-9-]+\\t[0-9-]+\\t$/ { more = 2 }
    ++seen <= ${SEEN_LIMIT} { print; next }
    { left++ }
    END { print code "/" (left + 0) }
  '
}
s=$({
  $g "$@" status --porcelain=v2 -z --no-renames --untracked-files=all --ignore-submodules=dirty -- .
  e=$?
  $g ls-files -s -z --full-name -- . | lines | awk '/^160000 / { sub(/^[^\\t]*\\t/, "S "); print }' | back
  printf '/%d\\000' $e
} </dev/null 2>/dev/null | capped)
case \${s##*'
'} in /0/*) ;; /124/* | /143/*) leave slow ;; *) leave refused ;; esac
printf '\\0${HEAD}\\0ok\\0%s\\0%s\\0' "$X" "$($g symbolic-ref --short -q HEAD 2>/dev/null)"
printf '%s\\n' "$s" | back
{
  $g "$@" diff-index --numstat -z $d "$b" -- .
  printf '/%d\\000' $?
} </dev/null 2>/dev/null | capped | back
printf '%s\\n' "$s" | awk '/^[?] / { print "./" substr($0, 3 + length(ENVIRON["X"])) }' | back |
  $t xargs -0 sh -c '[ $# = 0 ] || find "$@" -type f -size -${BIG_FILE_MB * 2048} -exec grep -cHIZ "" {} +' sh 2>/dev/null
printf '\\0${END}\\0'
exit 0
`;

export const PATCH_START_LINE = `printf '${PATCH}\\0'`;

export const PATCH_REST = `} </dev/null 2>/dev/null | awk '
  BEGIN { code = 2 }
  /^\\// { code = $0 == "/0" ? 0 : $0 ~ /^\\/(124|143)$/ ? ${SLOW_PATCH} : 2; next }
  { size += length($0) + 1; if (size > ${PATCH_BYTES}) { code = 1; exit } print }
  END { exit code }
'
printf '\\0%d\\0${END}\\0' $?
exit 0
`;

export const PATCH_SCRIPT = `${GIT_ENTER}
[ -n "$f" ] || leave refused
${PATCH_START_LINE}
{
  $g "$@" diff-index --quiet $d "$b" -- "$f" \${o:+"$o"}
  e=$?
  if [ $e = 1 ]; then
    $g "$@" diff-index -p $c $d "$b" -- "$f" \${o:+"$o"}
    e=$?
  elif [ $e = 0 ] && { [ -f "./$f" ] || [ -L "./$f" ]; }; then
    $g "$@" ls-files -o --exclude-standard --error-unmatch -- "$f" >/dev/null
    e=$?
    if [ $e = 0 ] && [ -L "./$f" ]; then
      printf '@@ -0,0 +1 @@\\n+%s\\n' "$(readlink "./$f" | head -n 1)"
    elif [ $e = 0 ]; then
      $g "$@" diff --no-index $q -- /dev/null "./$f"
      e=$?
    fi
    [ $e = 1 ] && e=0
  fi
  printf '/%d\\n' $e
${PATCH_REST}`;

type ChangeState = "added" | "modified" | "deleted" | "renamed" | "untracked" | "conflict";
type ChangePart = "merge" | "staged" | "work";

export interface ChangedPath {
  readonly path: string;
  readonly from: string | null;
  readonly state: ChangeState;
  readonly part: ChangePart;
  readonly added: number | null;
  readonly removed: number | null;
}

interface Worktree {
  readonly git: boolean;
  readonly branch: string | null;
  readonly files: ChangedPath[];
  readonly more: number;
  readonly inner: string[];
}

interface FilePatch {
  readonly path: string;
  readonly patch: string;
  readonly cut: boolean;
  readonly binary: boolean;
}

interface Part {
  readonly records: readonly string[];
  readonly finished: boolean;
  readonly left: number;
  readonly next: number;
}

type Lines = Pick<ChangedPath, "added" | "removed" | "from">;

interface Seen {
  readonly path: string;
  readonly state: ChangeState;
  readonly part: ChangePart;
  readonly sameMode: boolean;
}

const CLOSING = /^\/(\d{1,3})\/(\d{1,12})$/;
const TRACKED = /^1 \S(\S) \S{4} (\d{6}) \d{6} (\d{6}) [0-9a-f]+ [0-9a-f]+ ([\s\S]+)$/;
const UNMERGED = /^u \S\S \S{4} (?:\d{6} ){4}(?:[0-9a-f]+ ){3}([\s\S]+)$/;
const UNTRACKED = /^\? ([\s\S]+)$/;
const INNER = /^S ([\s\S]+)$/;
const NUMBERS = /^(\d{1,12}|-)\t(\d{1,12}|-)\t([\s\S]*)$/;
const COUNTED = /^(\d{1,12})\n([\s\S]*)$/;
const PATCH_START = `${PATCH}\0`;
const PATCH_END = `\0${END}\0`;
const BINARY = /^Binary files .+ differ$/m;
const HUNK = /^@@ /m;
const NO_FILE = "000000";

const byPath = new Intl.Collator("en", { numeric: true });

function partAt(fields: readonly string[], start: number): Part | null {
  for (let at = start; at < fields.length; at++) {
    const [, code, left] = CLOSING.exec(fields[at] ?? "") ?? [];
    if (code !== undefined) {
      return { records: fields.slice(start, at), finished: code === "0", left: Number(left), next: at + 1 };
    }
  }
  return null;
}

export function linesOf(records: readonly string[], texts: readonly string[]): ReadonlyMap<string, Lines> {
  const lines = new Map<string, Lines>();
  const count = (text: string | undefined): number | null =>
    text === undefined || text === "-" ? null : Number(text);
  for (let at = 0; at < records.length; at++) {
    const [, added, removed, name] = NUMBERS.exec(records[at] ?? "") ?? [];
    const from = name === "" ? records[++at] : null;
    const path = name === "" ? records[++at] : name;
    if (path !== undefined && from !== undefined) {
      lines.set(path, { added: count(added), removed: count(removed), from });
    }
  }
  let named = texts[0] ?? "";
  for (const field of texts.slice(1)) {
    const [, rows, next = field] = COUNTED.exec(field) ?? [];
    const path = named.startsWith("./") ? named.slice(2) : "";
    if (rows !== undefined && rows !== "0" && path !== "" && !lines.has(path)) {
      lines.set(path, { added: count(rows), removed: 0, from: null });
    }
    named = next;
  }
  return lines;
}

function stateOf(before: string | undefined, now: string | undefined): ChangeState | null {
  if (before === NO_FILE) {
    return now === NO_FILE ? null : "added";
  }
  return now === NO_FILE ? "deleted" : "modified";
}

function seenIn(record: string, prefix: string): Seen | null {
  const [, unstaged, before, now, tracked] = TRACKED.exec(record) ?? [];
  const unmerged = UNMERGED.exec(record)?.[1];
  const whole = tracked ?? unmerged ?? UNTRACKED.exec(record)?.[1];
  const state =
    tracked !== undefined ? stateOf(before, now) : unmerged !== undefined ? "conflict" : "untracked";
  const part = state === "conflict" ? "merge" : unstaged === "." ? "staged" : "work";
  const path = whole?.startsWith(prefix) === true ? whole.slice(prefix.length) : "";
  return state === null || path === "" || path.length > PATH_CHARS
    ? null
    : { path, state, part, sameMode: before === now };
}

function filesOf(
  changed: Part,
  counted: Part | null,
  texts: readonly string[],
  prefix: string,
): ChangedPath[] {
  const lines = linesOf(counted?.records ?? [], texts);
  const allCounted = counted?.finished === true && counted.left === 0;
  const seen = changed.records.flatMap((record) => seenIn(record, prefix) ?? []);
  const origins = new Set(
    seen.flatMap(({ path, state }) => (state === "added" ? (lines.get(path)?.from ?? []) : [])),
  );
  const files = new Map<string, ChangedPath>();
  for (const { path, state, part, sameMode } of seen) {
    const { added = null, removed = null, from = null } = lines.get(path) ?? {};
    const nothing = !lines.has(path) || (added === 0 && removed === 0);
    const reverted = state === "modified" && sameMode && allCounted && nothing;
    const moved = state === "deleted" && origins.has(path);
    if (!files.has(path) && !reverted && !moved) {
      files.set(
        path,
        state === "added" && from !== null
          ? { path, from, state: "renamed", part, added, removed }
          : { path, from: null, state, part, added, removed },
      );
    }
  }
  return [...files.values()];
}

function innerOf(records: readonly string[], prefix: string): string[] {
  const names = records.flatMap((record) => {
    const path = INNER.exec(record)?.[1];
    return path?.startsWith(prefix) === true && path.length <= PATH_CHARS ? [path.slice(prefix.length)] : [];
  });
  return [...new Set(names)]
    .filter((name) => name !== "")
    .slice(0, SEEN_LIMIT)
    .sort(byPath.compare)
    .slice(0, INNER_LIMIT);
}

const REFUSALS = ["missing", "owner", "slow", "none", "gone"] as const;
export type WorktreeRefusal = (typeof REFUSALS)[number] | "refused";

export function worktreeRefusal(stdout: string): WorktreeRefusal {
  const fields = stdout.split("\0");
  const start = fields.indexOf(HEAD);
  const word = start < 0 ? null : fields[start + 1];
  const known = REFUSALS.find((one) => one === word);
  if (known !== undefined) {
    return known;
  }
  const end = fields.lastIndexOf(END);
  return start < 0 && fields.includes(PATCH) && fields[end - 1] === String(SLOW_PATCH) ? "slow" : "refused";
}

export function parseWorktree(stdout: string): Worktree | null {
  const fields = stdout.split("\0");
  const start = fields.indexOf(HEAD);
  const end = fields.lastIndexOf(END);
  if (start < 0 || end < start) {
    return null;
  }
  const [word, prefix, branch] = fields.slice(start + 1, end);
  if (word === "none") {
    return { git: false, branch: null, files: [], more: 0, inner: [] };
  }
  const body = fields.slice(0, end);
  const changed = partAt(body, start + 4);
  if (word !== "ok" || prefix === undefined || branch === undefined || changed?.finished !== true) {
    return null;
  }
  const counted = partAt(body, changed.next);
  const texts = body.slice(counted?.next ?? end);
  const files = filesOf(changed, counted, texts, prefix);
  return {
    git: true,
    branch: branch.replace(/\p{Cc}/gu, "").slice(0, BRANCH_CHARS) || null,
    files: files.slice(0, FILE_LIMIT).sort((a, b) => byPath.compare(a.path, b.path)),
    more: changed.left + Math.max(0, files.length - FILE_LIMIT),
    inner: innerOf(changed.records, prefix),
  };
}

export function parsePatch(stdout: string, path: string): FilePatch | null {
  const head = stdout.indexOf(PATCH_START);
  const start = head + PATCH_START.length;
  const end = stdout.lastIndexOf(PATCH_END) - 2;
  const code = stdout[end + 1];
  if (head < 0 || end < start || end - start > PATCH_BYTES) {
    return null;
  }
  if (stdout[end] !== "\0" || (code !== "0" && code !== "1")) {
    return null;
  }
  const patch = stdout.slice(start, end);
  return { path, patch, cut: code === "1", binary: BINARY.test(patch) && !HUNK.test(patch) };
}

export function worktreePath(path: string): boolean {
  return (
    path.length <= PATH_CHARS &&
    !/\p{Cc}/u.test(path) &&
    path.split("/").every((part) => part !== "" && part !== "." && part !== "..")
  );
}
