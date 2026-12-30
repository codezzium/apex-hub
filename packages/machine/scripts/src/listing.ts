const HEAD = "/apex-listing";
const FOLDER = "/in";
const MORE = "/more";
const END = "/end";

const ENTRY_LIMIT = 2000;
const TOTAL_LIMIT = 12_000;
const GIT_SECONDS = 5;

export const LISTING_SCRIPT = `p=$1
shift
case $p in "~") p=$HOME ;; "~/"*) p=$HOME/\${p#"~/"} ;; esac
export GIT_OPTIONAL_LOCKS=0 GIT_NO_LAZY_FETCH=1 GIT_ALLOW_PROTOCOL=none
printf '\\0${HEAD}\\0'
cd -- "$p" 2>/dev/null || { printf 'missing\\0${END}\\0'; exit 0; }
printf 'ok\\0'
top=$(pwd)
g=
if command -v git >/dev/null 2>&1; then
  g='git --no-pager -c core.fsmonitor= -c core.hooksPath=/dev/null'
  timeout 5 true 2>/dev/null && g="timeout ${GIT_SECONDS} $g"
fi
all=0
for d in "$@"; do
  printf '${FOLDER}\\0%s\\0' "$d"
  if ! cd -- "$top" 2>/dev/null || { [ -n "$d" ] && ! cd -- "./$d" 2>/dev/null; }; then
    if [ -d "$top/$d" ]; then printf 'denied\\0'; else printf 'gone\\0'; fi
    printf '${MORE}\\0%d\\0' 0
    continue
  fi
  [ -r . ] || { printf 'denied\\0${MORE}\\0%d\\0' 0; continue; }
  printf 'ok\\0'
  n=0 left=0
  for e in * .[!.]* ..?*; do
    case $e in .git | .svn | .hg | .DS_Store | Thumbs.db) continue ;; esac
    k=
    if [ -L "$e" ]; then k=l; elif [ ! -e "$e" ]; then continue; fi
    if [ $n -ge ${ENTRY_LIMIT} ] || [ $all -ge ${TOTAL_LIMIT} ]; then left=$((left + 1)); continue; fi
    n=$((n + 1)) all=$((all + 1))
    if [ -d "$e" ]; then k=d$k; elif [ -f "$e" ]; then k=f$k; else k=o$k; fi
    printf '%s:%s\\0' "$k" "$e"
  done
  printf '${MORE}\\0%d\\0' $left
  [ -z "$g" ] || [ $n = 0 ] || printf './%s\\0' * .[!.]* ..?* | $g check-ignore -z --stdin 2>/dev/null
done
printf '${END}\\0'
exit 0
`;

export type ListingState = "ok" | "gone" | "denied";
export type ListedKind = "folder" | "file" | "other";

export interface ListedEntry {
  readonly name: string;
  readonly kind: ListedKind;
  readonly link: boolean;
  readonly ignored: boolean;
}

export interface Listing {
  readonly folder: string;
  readonly state: ListingState;
  readonly entries: ListedEntry[];
  readonly more: number;
}

const ENTRY = /^([dfo])(l?):([\s\S]+)$/;
const KINDS: Readonly<Record<string, ListedKind>> = { d: "folder", f: "file", o: "other" };
const STATES: ReadonlySet<string> = new Set(["ok", "gone", "denied"]);
const isState = (word: string | undefined): word is ListingState => word !== undefined && STATES.has(word);

const byName = new Intl.Collator("en", { sensitivity: "base", numeric: true });
const ORDER: Readonly<Record<ListedKind, number>> = { folder: 0, file: 1, other: 1 };

function listingOf(fields: readonly string[]): Listing | null {
  const [folder, state, ...rest] = fields;
  const more = rest.indexOf(MORE);
  const left = Number(rest[more + 1]);
  if (folder === undefined || !isState(state) || more < 0 || !Number.isSafeInteger(left)) {
    return null;
  }
  const ignored = new Set(rest.slice(more + 2));
  const entries = rest.slice(0, more).flatMap((field): ListedEntry[] => {
    const [, letter = "", link, name] = ENTRY.exec(field) ?? [];
    const kind = KINDS[letter];
    return kind === undefined || name === undefined || name.includes("/")
      ? []
      : [{ name, kind, link: link === "l", ignored: ignored.has(`./${name}`) }];
  });
  entries.sort((a, b) => ORDER[a.kind] - ORDER[b.kind] || byName.compare(a.name, b.name));
  return { folder, state, entries, more: left };
}

export function parseListings(stdout: string): readonly Listing[] | "missing" | null {
  const fields = stdout.split("\0");
  const start = fields.indexOf(HEAD);
  const end = fields.lastIndexOf(END);
  if (start < 0 || end < start) {
    return null;
  }
  if (fields[start + 1] !== "ok") {
    return fields[start + 1] === "missing" ? "missing" : null;
  }
  const listings: Listing[] = [];
  let from = start + 2;
  while (from < end) {
    const next = fields.indexOf(FOLDER, from + 1);
    const to = next < 0 || next > end ? end : next;
    const listing = fields[from] === FOLDER ? listingOf(fields.slice(from + 1, to)) : null;
    if (listing === null) {
      return null;
    }
    listings.push(listing);
    from = to;
  }
  return listings;
}
