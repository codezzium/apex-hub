import { remoteCommand, ScriptError } from "./quote";

const HEAD = "/apex-file";

export const READ_FILE_SCRIPT = `set -u
export LC_ALL=C
cwd=\${1:-} f=\${2:-}
say() { printf '\\0${HEAD}\\0%s\\0%s\\0%s\\0' "$1" "$2" "$3"; }
leave() { say "$1" 0 "$f"; exit 0; }
case $cwd in "~") cwd=$HOME ;; "~/"*) cwd=$HOME/\${cwd#"~/"} ;; esac
below() {
  found=
  for c in "$@"; do
    case $c in ./node_modules/* | ./*/node_modules/*) continue ;; esac
    [ -f "$c" ] || continue
    [ -z "$found" ] || leave several
    found=$c
  done
}
case $f in
  "") leave missing ;;
  "~/"*) f=$HOME/\${f#"~/"} ;;
  /*) ;;
  *)
    cd -- "$cwd" 2>/dev/null || leave missing
    f=./\${f#./}
    if [ ! -e "$f" ]; then
      below ./*/"\${f#./}"
      [ -n "$found" ] || below ./*/*/"\${f#./}"
      f=\${found:-$f}
    fi
    f=$(pwd -P)/\${f#./}
    ;;
esac
[ -e "$f" ] || leave missing
[ ! -d "$f" ] || leave folder
[ -f "$f" ] || leave special
[ -r "$f" ] || leave denied
dir=$(cd -- "\${f%/*}/" 2>/dev/null && pwd) && f=\${dir%/}/\${f##*/}
size=$(stat -L -c %s "$f" 2>/dev/null) || size=$(wc -c <"$f") || leave denied
exec 3<"$f"
say ok "$size" "$f"
while read -r n; do
  past=\${n#+}
  case $past in '' | *[!0-9]*) exit 64 ;; esac
  if [ "$past" = "$n" ]; then
    dd bs="$n" count=1 <&3 2>/dev/null || exit 0
  else
    dd bs=1 skip="$past" count=0 <&3 2>/dev/null || exit 0
  fi
done
exit 0
`;

export const FILE_ANSWERS = ["ok", "missing", "folder", "special", "denied", "several"] as const;
export type FileAnswer = (typeof FILE_ANSWERS)[number];

export interface FileHead {
  readonly answer: FileAnswer;
  readonly size: number;
  readonly path: string;
}

export function readFileCommand(cwd: string, path: string): string {
  if (!cwd.startsWith("/") && cwd !== "~" && !cwd.startsWith("~/")) {
    throw new ScriptError(`the working folder must be absolute or start with ~/: ${cwd}`);
  }
  return remoteCommand(READ_FILE_SCRIPT, [cwd, path]);
}

function counted(count: number): number {
  if (!Number.isSafeInteger(count) || count < 1) {
    throw new ScriptError(`invalid number of bytes ${count}`);
  }
  return count;
}

export const askForBytes = (count: number): string => `${counted(count)}\n`;

export const askToSkip = (count: number): string => `+${counted(count)}\n`;

const MARK = Buffer.from(`\0${HEAD}\0`);
const FIELDS = 3;

export function parseFileHead(
  bytes: Uint8Array,
): { readonly head: FileHead; readonly rest: Uint8Array } | null {
  const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const start = buffer.indexOf(MARK);
  if (start < 0) {
    return null;
  }
  const fields: string[] = [];
  let at = start + MARK.length;
  while (fields.length < FIELDS) {
    const end = buffer.indexOf(0, at);
    if (end < 0) {
      return null;
    }
    fields.push(buffer.toString("utf8", at, end));
    at = end + 1;
  }
  const [word, size = "", path = ""] = fields;
  const answer = FILE_ANSWERS.find((known) => known === word);
  const count = Number(size.trim());
  if (answer === undefined || !Number.isSafeInteger(count) || count < 0) {
    return null;
  }
  return { head: { answer, size: count, path }, rest: buffer.subarray(at) };
}
