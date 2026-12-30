import { type ChangedPath, GIT_ENTER, linesOf, PATCH_REST, PATCH_START_LINE } from "./worktree";

const LOG = "/apex-log";
const COMMIT = "/apex-commit";
const END = "/end";

export const COMMITS_AT_ONCE = 50;
const FILE_LIMIT = 500;
const LIST_BYTES = 700_000;
const PATH_CHARS = 4096;
const NAME_CHARS = 300;
const SUBJECT_CHARS = 2000;
const MESSAGE_CHARS = 20_000;

const PLAIN_LOG = "--no-color --no-show-signature --encoding=UTF-8";

export const LOG_SCRIPT = `${GIT_ENTER}
X=\${w#true}
X=\${X#?}
n=$($g symbolic-ref --short -q HEAD 2>/dev/null)
u=$($g rev-list --left-right --count 'HEAD...@{upstream}' 2>/dev/null)
printf '\\0${LOG}\\0%s\\0%s\\0' "$n" "$u"
e=0
if $g rev-parse -q --verify HEAD >/dev/null 2>&1; then
  l="-z ${PLAIN_LOG} --decorate=full --skip=$f --max-count=${COMMITS_AT_ONCE + 1} --format=%H%x00%P%x00%an%x00%at%x00%D%x00%s"
  if [ -z "$X" ]; then $g log $l </dev/null 2>/dev/null; else $g log $l -- . </dev/null 2>/dev/null; fi
  e=$?
fi
printf '\\0/%d\\0${END}\\0' $e
exit 0
`;

const SIDES = `h=$($g rev-parse -q --verify "$h^{commit}" 2>/dev/null) || leave gone
a=$($g rev-parse -q --verify "$h^1" 2>/dev/null) || a=$($g hash-object -t tree --stdin </dev/null 2>/dev/null)
[ -n "$a" ] || leave refused`;

export const COMMIT_SCRIPT = `${GIT_ENTER}
${SIDES}
printf '\\0${COMMIT}\\0'
$g log -1 -z ${PLAIN_LOG} --format=%B "$h" </dev/null 2>/dev/null
for k in --raw --numstat; do
  printf '\\0%s\\0' "/$k"
  $g diff-tree -r -z $k $d "$a" "$h" -- . </dev/null 2>/dev/null | head -c ${LIST_BYTES}
done
printf '\\0${END}\\0'
exit 0
`;

export const COMMIT_PATCH_SCRIPT = `${GIT_ENTER}
[ -n "$f" ] || leave refused
${SIDES}
${PATCH_START_LINE}
{
  $g diff-tree -p $c $d "$a" "$h" -- "$f" \${o:+"$o"}
  printf '/%d\\n' $?
${PATCH_REST}`;

export interface CommitRef {
  readonly kind: "head" | "branch" | "remote" | "tag";
  readonly name: string;
}

export interface Commit {
  readonly hash: string;
  readonly parents: number;
  readonly author: string;
  readonly at: number;
  readonly refs: CommitRef[];
  readonly subject: string;
}

export interface CommitLog {
  readonly branch: string | null;
  readonly ahead: number | null;
  readonly behind: number | null;
  readonly commits: Commit[];
  readonly more: boolean;
}

export interface CommitView {
  readonly message: string;
  readonly files: ChangedPath[];
  readonly more: number;
}

const HASH = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const COUNTS = /^(\d{1,9})\t(\d{1,9})$/;
const SECONDS = /^\d{1,12}$/;
const RAW = /^:\d{6} \d{6} [0-9a-f]+ [0-9a-f]+ ([A-Z])\d*$/;
const FIELDS = 6;
const REFS: readonly (readonly [start: string, kind: CommitRef["kind"]])[] = [
  ["HEAD -> refs/heads/", "head"],
  ["refs/heads/", "branch"],
  ["refs/remotes/", "remote"],
  ["tag: refs/tags/", "tag"],
];
const STATES: Readonly<Record<string, ChangedPath["state"]>> = {
  A: "added",
  C: "added",
  D: "deleted",
  M: "modified",
  R: "renamed",
  T: "modified",
};

const byPath = new Intl.Collator("en", { numeric: true });

export const commitHash = (text: string): boolean => HASH.test(text);

function refsOf(names: string): CommitRef[] {
  return names.split(", ").flatMap((whole): CommitRef[] => {
    const known = REFS.find(([start]) => whole.startsWith(start));
    const name = known === undefined ? "" : whole.slice(known[0].length, NAME_CHARS);
    return known === undefined || name === "" || (known[1] === "remote" && name.endsWith("/HEAD"))
      ? []
      : [{ kind: known[1], name }];
  });
}

function commitOf([
  hash = "",
  parents = "",
  author = "",
  at = "",
  refs = "",
  subject = "",
]: readonly string[]): Commit | null {
  return !HASH.test(hash) || !SECONDS.test(at)
    ? null
    : {
        hash,
        parents: parents.split(" ").filter(commitHash).length,
        author: author.slice(0, NAME_CHARS),
        at: Number(at) * 1000,
        refs: refsOf(refs),
        subject: subject.slice(0, SUBJECT_CHARS),
      };
}

export function parseLog(stdout: string): CommitLog | null {
  const fields = stdout.split("\0");
  const start = fields.indexOf(LOG);
  const end = fields.lastIndexOf(END);
  if (start < 0 || end < start + 4 || fields[end - 1] !== "/0") {
    return null;
  }
  const [branch = "", counts = ""] = fields.slice(start + 1);
  const [, ahead, behind] = COUNTS.exec(counts) ?? [];
  const body = fields.slice(start + 3, end - 1);
  const commits: Commit[] = [];
  for (let at = 0; at + FIELDS <= body.length; at += FIELDS) {
    const commit = commitOf(body.slice(at, at + FIELDS));
    if (commit === null) {
      return null;
    }
    commits.push(commit);
  }
  return {
    branch: branch.slice(0, NAME_CHARS) || null,
    ahead: ahead === undefined ? null : Number(ahead),
    behind: behind === undefined ? null : Number(behind),
    commits: commits.slice(0, COMMITS_AT_ONCE),
    more: commits.length > COMMITS_AT_ONCE,
  };
}

export function parseCommit(stdout: string): CommitView | null {
  const fields = stdout.split("\0");
  const start = fields.indexOf(COMMIT);
  const raw = fields.indexOf("/--raw", start + 1);
  const numbers = fields.indexOf("/--numstat", raw + 1);
  const end = fields.lastIndexOf(END);
  if (start < 0 || raw < 0 || numbers < 0 || end < numbers) {
    return null;
  }
  const lines = linesOf(fields.slice(numbers + 1, end), []);
  const files: ChangedPath[] = [];
  const records = fields.slice(raw + 1, numbers);
  for (let at = 0; at < records.length; at++) {
    const letter = RAW.exec(records[at] ?? "")?.[1];
    if (letter === undefined) {
      continue;
    }
    const from = letter === "R" || letter === "C" ? records[++at] : null;
    const path = records[++at];
    const state = STATES[letter];
    if (path !== undefined && from !== undefined && path !== "" && path.length <= PATH_CHARS) {
      const { added = null, removed = null } = lines.get(path) ?? {};
      const moved = state === "renamed" ? from : null;
      files.push({ path, from: moved, state: state ?? "modified", part: "work", added, removed });
    }
  }
  const message = (fields[start + 1] ?? "").trim().slice(0, MESSAGE_CHARS);
  return {
    message,
    files: files.slice(0, FILE_LIMIT).sort((a, b) => byPath.compare(a.path, b.path)),
    more: Math.max(0, files.length - FILE_LIMIT),
  };
}
