const ENTRY_LIMIT = 3000;
const MOST_MATCHES = 15;
const HEAD = "/apex-entries";
const END = "/end";

export const ENTRIES_SCRIPT = `p=$1
case $p in "~") p=$HOME ;; "~/"*) p=$HOME/\${p#"~/"} ;; esac
printf '${HEAD}\\0'
if cd -- "$p" 2>/dev/null && { [ -z "$2" ] || cd -- "./$2" 2>/dev/null; }; then
  n=0
  for e in * .[!.]* ..?*; do
    [ -e "$e" ] || continue
    n=$((n + 1))
    [ "$n" -le ${ENTRY_LIMIT} ] || break
    if [ -d "$e" ]; then printf 'd%s\\0' "$e"; else printf 'f%s\\0' "$e"; fi
  done
fi
printf '${END}\\0'
exit 0
`;

export interface FolderEntry {
  readonly name: string;
  readonly folder: boolean;
}

export function parseEntries(stdout: string): readonly FolderEntry[] | null {
  const fields = stdout.split("\0");
  const start = fields.indexOf(HEAD);
  const end = fields.indexOf(END, start + 1);
  if (start < 0 || end < 0) {
    return null;
  }
  return fields
    .slice(start + 1, Math.min(end, start + 1 + ENTRY_LIMIT))
    .filter((field) => field.length > 1 && !field.includes("/"))
    .map((field) => ({ name: field.slice(1), folder: field.startsWith("d") }));
}

export function splitQuery(query: string): { readonly folder: string; readonly rest: string } | null {
  const at = query.lastIndexOf("/") + 1;
  const folder = query.slice(0, at);
  return query.startsWith("/") || folder.split("/").includes("..") ? null : { folder, rest: query.slice(at) };
}

const byName = new Intl.Collator("en", { sensitivity: "base", numeric: true });

export function matchingEntries(entries: readonly FolderEntry[], folder: string, rest: string): string[] {
  const wanted = rest.toLowerCase();
  const rank = ({ name }: FolderEntry): number => {
    const at = name.toLowerCase().indexOf(wanted);
    return at < 0 || (name.startsWith(".") && !wanted.startsWith(".")) ? 2 : at === 0 ? 0 : 1;
  };
  return entries
    .map((entry) => ({ entry, rank: rank(entry) }))
    .filter((found) => found.rank < 2)
    .sort(
      (a, b) =>
        a.rank - b.rank ||
        Number(b.entry.folder) - Number(a.entry.folder) ||
        byName.compare(a.entry.name, b.entry.name),
    )
    .slice(0, MOST_MATCHES)
    .map(({ entry }) => `${folder}${entry.name}${entry.folder ? "/" : ""}`);
}
