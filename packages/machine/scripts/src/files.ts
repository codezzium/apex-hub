import { remoteCommand, ScriptError } from "./quote";
import { isSafeId } from "./runs";

export const FILES_FOLDER = ".tmp/apex-hub";
export const FILE_NAME_BYTES = 100;

export const FILE_EXIT = {
  badArguments: 64,
  folderMissing: 81,
  unsafe: 82,
  readOnly: 83,
  diskFull: 84,
  cut: 85,
} as const;

const HEAD = "/apex-files";
const END = "/end";

const ENTER = `set -u
umask 077
cwd=\${1:-}
sid=\${2:-}
case $sid in ''|*[!A-Za-z0-9_-]*) exit ${FILE_EXIT.badArguments} ;; esac
case $cwd in "~") cwd=$HOME ;; "~/"*) cwd=$HOME/\${cwd#"~/"} ;; esac
case $cwd in /*) ;; *) exit ${FILE_EXIT.badArguments} ;; esac
stuck() {
  [ -w . ] && [ "$(df -Pk . 2>/dev/null | awk 'NR > 1 { print $4; exit }')" = 0 ] && exit ${FILE_EXIT.diskFull}
  exit ${FILE_EXIT.readOnly}
}
into() {
  cd -P -- "./$1" 2>/dev/null || exit ${FILE_EXIT.readOnly}
  root=$root/$1
  [ "$(pwd -P)" = "$root" ] || exit ${FILE_EXIT.unsafe}
}`;

const ROOT = `cd -- "$cwd" 2>/dev/null || exit ${FILE_EXIT.folderMissing}
root=$(pwd -P)
[ "$root" = / ] && root=`;

export const SAVE_FILE_SCRIPT = `${ENTER}
name=\${3:-}
size=\${4:-}
case $name in ''|.*|-*|*/*) exit ${FILE_EXIT.badArguments} ;; esac
case $size in ''|*[!0-9]*) exit ${FILE_EXIT.badArguments} ;; esac
${ROOT}
mode=$(stat -c %a . 2>/dev/null) || exit ${FILE_EXIT.readOnly}
step() {
  [ -L "$1" ] && exit ${FILE_EXIT.unsafe}
  [ -d "$1" ] || mkdir -m "$2" -- "$1" 2>/dev/null || [ -d "$1" ] || stuck
  into "$1"
}
saved() {
  printf '${HEAD}\\0saved\\0%s\\0${END}\\0' "$root/$name"
  exit 0
}
step .tmp "$mode"
step apex-hub "$mode"
if [ -L .gitignore ] || [ ! -f .gitignore ] || [ "$(head -c 16 .gitignore 2>/dev/null)" != "*" ]; then
  seed=$(mktemp ./.ignore.XXXXXXXX 2>/dev/null) || stuck
  { printf '*\\n' >"$seed" && chmod 644 "$seed" && mv -fT -- "$seed" .gitignore; } 2>/dev/null || { rm -f -- "$seed"; stuck; }
fi
step "$sid" 700
[ -O . ] && chmod 700 . 2>/dev/null || exit ${FILE_EXIT.unsafe}
if [ -f "$name" ] && [ ! -L "$name" ] && [ "$(wc -c <"$name")" -eq "$size" ]; then
  cat >/dev/null
  saved
fi
find . -maxdepth 1 -type f -name '.part.*' -mmin +60 -exec rm -f -- {} + 2>/dev/null
part=
trap '[ -z "$part" ] || rm -f -- "$part"' EXIT
trap 'exit ${FILE_EXIT.cut}' HUP TERM INT
part=$(mktemp ./.part.XXXXXXXX 2>/dev/null) || stuck
cat >"$part" 2>/dev/null || exit ${FILE_EXIT.diskFull}
[ "$(wc -c <"$part")" -eq "$size" ] || exit ${FILE_EXIT.cut}
mv -fT -- "$part" "$name" 2>/dev/null || stuck
part=
saved`;

export const REMOVE_FILES_SCRIPT = `${ENTER}
gone() {
  printf '${HEAD}\\0gone\\0${END}\\0'
  exit 0
}
[ -d "$cwd" ] || gone
${ROOT}
for level in .tmp apex-hub; do
  [ -L "$level" ] && exit ${FILE_EXIT.unsafe}
  [ -d "$level" ] || gone
  into "$level"
done
[ -L "$sid" ] && exit ${FILE_EXIT.unsafe}
[ -d "$sid" ] || gone
if [ $# -gt 2 ]; then
  into "$sid"
  shift 2
  for name in "$@"; do
    case $name in ''|.*|-*|*/*) exit ${FILE_EXIT.badArguments} ;; esac
    rm -f -- "./$name" 2>/dev/null || exit ${FILE_EXIT.readOnly}
  done
else
  rm -rf -- "./$sid" 2>/dev/null
  [ -e "$sid" ] && exit ${FILE_EXIT.readOnly}
fi
printf '${HEAD}\\0removed\\0${END}\\0'
exit 0`;

export interface FileToSave {
  readonly cwd: string;
  readonly sessionId: string;
  readonly name: string;
  readonly size: number;
}

function checkName(name: string): void {
  if (name === "" || /^[.-]|\//.test(name)) {
    throw new ScriptError(`invalid file name "${name}"`);
  }
}

function checkFolder(cwd: string, sessionId: string): void {
  if (!cwd.startsWith("/") && cwd !== "~" && !cwd.startsWith("~/")) {
    throw new ScriptError(`the working folder must be absolute or start with ~/: ${cwd}`);
  }
  if (!isSafeId(sessionId)) {
    throw new ScriptError(`invalid session id "${sessionId}"`);
  }
}

export function saveFileCommand(file: FileToSave): string {
  checkFolder(file.cwd, file.sessionId);
  checkName(file.name);
  if (!Number.isSafeInteger(file.size) || file.size < 0) {
    throw new ScriptError(`invalid file size ${file.size}`);
  }
  return remoteCommand(SAVE_FILE_SCRIPT, [file.cwd, file.sessionId, file.name, String(file.size)]);
}

export function removeFilesCommand(cwd: string, sessionId: string, names: readonly string[] = []): string {
  checkFolder(cwd, sessionId);
  names.forEach(checkName);
  return remoteCommand(REMOVE_FILES_SCRIPT, [cwd, sessionId, ...names]);
}

function answerOf(stdout: string): string[] | null {
  const fields = stdout.split("\0");
  const start = fields.indexOf(HEAD);
  const end = start < 0 ? -1 : fields.indexOf(END, start + 1);
  return end < 0 ? null : fields.slice(start + 1, end);
}

export function parseSavedFile(stdout: string, file: Pick<FileToSave, "sessionId" | "name">): string | null {
  const answer = answerOf(stdout);
  const path = answer?.[1];
  if (answer?.length !== 2 || answer[0] !== "saved" || path === undefined) {
    return null;
  }
  const whole =
    path.startsWith("/") &&
    path.endsWith(`/${FILES_FOLDER}/${file.sessionId}/${file.name}`) &&
    !/\p{Cc}/u.test(path);
  return whole ? path : null;
}

export function parseRemovedFiles(stdout: string): "removed" | "gone" | null {
  const answer = answerOf(stdout);
  const word = answer?.length === 1 ? answer[0] : undefined;
  return word === "removed" || word === "gone" ? word : null;
}

export type FileFailureReason = "folder_missing" | "unsafe" | "read_only" | "disk_full" | "cut" | "no_answer";

export interface FileFailure {
  readonly reason: FileFailureReason;
  readonly message: string;
  readonly retry: boolean;
}

const NO_ANSWER: FileFailure = {
  reason: "no_answer",
  message: "the machine did not say whether the file was saved",
  retry: true,
};

const FAILURES: ReadonlyMap<number, FileFailure> = new Map<number, FileFailure>([
  [
    FILE_EXIT.folderMissing,
    {
      reason: "folder_missing",
      message: "the project folder is missing on this machine or cannot be opened",
      retry: false,
    },
  ],
  [
    FILE_EXIT.unsafe,
    {
      reason: "unsafe",
      message: `${FILES_FOLDER} in the project folder is a link or belongs to someone else, so no file is put there`,
      retry: false,
    },
  ],
  [
    FILE_EXIT.readOnly,
    {
      reason: "read_only",
      message: `${FILES_FOLDER} in the project folder cannot be written on this machine`,
      retry: false,
    },
  ],
  [
    FILE_EXIT.diskFull,
    { reason: "disk_full", message: "there is no room left on this machine's disk", retry: false },
  ],
  [FILE_EXIT.cut, { reason: "cut", message: "the file did not reach the machine whole", retry: true }],
]);

export function fileFailure(exitCode: number | null): FileFailure {
  return (exitCode === null ? undefined : FAILURES.get(exitCode)) ?? NO_ANSWER;
}

const encoder = new TextEncoder();

function shorten(text: string, most: number): string {
  let kept = "";
  let bytes = 0;
  for (const char of text) {
    bytes += encoder.encode(char).length;
    if (bytes > most) {
      break;
    }
    kept += char;
  }
  return kept;
}

function tidy(text: string): string {
  return text.replaceAll(/[^\p{L}\p{N}._-]+/gu, "-").replace(/^[.-]+/, "");
}

export function cleanName(name: string): string {
  const last = (name.split(/[/\\]/).findLast((part) => part !== "") ?? "").normalize("NFC");
  const dot = last.lastIndexOf(".");
  const extension = dot > 0 ? tidy(last.slice(dot + 1)) : "";
  const tail =
    extension !== "" && encoder.encode(extension).length < FILE_NAME_BYTES / 2 ? `.${extension}` : "";
  const stem = tidy(tail === "" ? last : last.slice(0, dot)) || "file";
  return `${shorten(stem, FILE_NAME_BYTES - encoder.encode(tail).length)}${tail}`;
}

export function storedName(id: string, name: string): string {
  if (!/^[0-9a-f]{8}-/.test(id)) {
    throw new ScriptError(`invalid file id "${id}"`);
  }
  return `${id.slice(0, 8)}-${cleanName(name)}`;
}
