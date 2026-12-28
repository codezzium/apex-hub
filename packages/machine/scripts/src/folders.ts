export const FOLDER_LIMIT = 500;

const HEAD = "/apex-folders";
const END = "/end";

export const FOLDERS_SCRIPT = `p=$1
case $p in "~") p=$HOME ;; "~/"*) p=$HOME/\${p#"~/"} ;; esac
printf '${HEAD}\\0%s\\0' "$HOME"
d=$p
while [ ! -d "$d" ]; do
  n=$(dirname -- "$d")
  if [ "$n" = "$d" ]; then printf 'missing\\0\\0${END}\\0' ; exit 0; fi
  d=$n
done
if ! cd -- "$d" 2>/dev/null; then printf 'denied\\0%s\\0${END}\\0' "$d"; exit 0; fi
s=ok
[ "$d" = "$p" ] || s=moved
[ -r . ] || s=denied
printf '%s\\0%s\\0' "$s" "$(pwd)"
n=0
if [ "$s" != denied ]; then
  for e in * .[!.]* ..?*; do
    [ -d "$e" ] || continue
    n=$((n + 1))
    [ "$n" -le ${FOLDER_LIMIT} ] && printf '%s\\0' "$e"
  done
  if [ "$(pwd)" = / ] && command -v cygpath >/dev/null 2>&1; then
    for e in $(mount | sed -n 's|^[A-Z]: on /\\([a-z]\\) .*|\\1|p'); do n=$((n + 1)); printf '%s\\0' "$e"; done
  fi
fi
printf '${END}\\0%d\\0' "$n"
exit 0
`;

export type FolderStatus = "ok" | "moved" | "denied" | "missing";

export interface FolderListing {
  readonly home: string;
  readonly status: FolderStatus;
  readonly path: string;
  readonly folders: readonly string[];
  readonly total: number;
}

const STATUSES: ReadonlySet<string> = new Set(["ok", "moved", "denied", "missing"]);

function isStatus(value: string | undefined): value is FolderStatus {
  return value !== undefined && STATUSES.has(value);
}

const byName = new Intl.Collator(undefined, { sensitivity: "base" });

export function parseFolders(stdout: string): FolderListing | null {
  const fields = stdout.split("\0");
  const start = fields.indexOf(HEAD);
  if (start < 0) {
    return null;
  }
  const home = fields[start + 1];
  const status = fields[start + 2];
  const path = fields[start + 3];
  const end = fields.indexOf(END, start + 4);
  if (home === undefined || path === undefined || !isStatus(status) || end < 0) {
    return null;
  }
  const names = fields
    .slice(start + 4, Math.min(end, start + 4 + FOLDER_LIMIT))
    .filter((name) => name !== "" && !name.includes("/"));
  const counted = Number(fields[end + 1]);
  const folders = [...new Set(names)].sort(byName.compare);
  return {
    home,
    status,
    path,
    folders,
    total: Number.isInteger(counted) && counted >= folders.length ? counted : folders.length,
  };
}

export function isFolderRequest(path: string): boolean {
  return (
    path.length <= 4096 &&
    !path.includes("\0") &&
    (path === "~" || path.startsWith("~/") || path.startsWith("/"))
  );
}
