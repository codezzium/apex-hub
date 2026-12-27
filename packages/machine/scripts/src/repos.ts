import { worktreePath } from "./worktree";

const HEAD = "/apex-repos";
const END = "/end";

export const REPO_LIMIT = 20;

export const REPOS_SCRIPT = `p=$1
case $p in "~") p=$HOME ;; "~/"*) p=$HOME/\${p#"~/"} ;; esac
cd -- "$p" 2>/dev/null || { printf '\\0${HEAD}\\0missing\\0${END}\\0'; exit 0; }
printf '\\0${HEAD}\\0ok\\0'
n=0 more=0
for d in */; do
  d=\${d%/}
  [ "$d" != node_modules ] && [ ! -L "$d" ] && [ -e "$d/.git" ] || continue
  if [ $n -lt ${REPO_LIMIT} ]; then
    n=$((n + 1))
    printf '%s\\0' "$d"
  else
    more=$((more + 1))
  fi
done
printf '/%d\\0${END}\\0' "$more"
exit 0
`;

export interface FoundRepos {
  readonly names: readonly string[];
  readonly more: number;
}

const byName = new Intl.Collator("en", { numeric: true });

export const repoName = (name: string): boolean => worktreePath(name) && !name.includes("/");

export function parseRepos(stdout: string): FoundRepos | null {
  const fields = stdout.split("\0");
  const start = fields.indexOf(HEAD);
  const end = fields.lastIndexOf(END);
  const [, more] = /^\/(\d{1,9})$/.exec(fields[end - 1] ?? "") ?? [];
  if (start < 0 || fields[start + 1] !== "ok" || end < start + 3 || more === undefined) {
    return null;
  }
  const found = fields.slice(start + 2, end - 1);
  const names = found.filter(repoName).slice(0, REPO_LIMIT);
  return { names: names.sort(byName.compare), more: Number(more) + found.length - names.length };
}
