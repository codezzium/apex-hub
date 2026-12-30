import { isEnvName, ScriptError, shQuote } from "./quote";

export const RUN_SCRIPTS_VERSION = 1;
export const MAX_FRAME_BYTES = 16 * 1024 * 1024;
export const LOCAL_BIN =
  'case ":$PATH:" in *":$HOME/.local/bin:"*) ;; *) PATH="$HOME/.local/bin:$PATH"; export PATH ;; esac';

export const EXIT = {
  badArguments: 64,
  missingTools: 65,
  setupFailed: 66,
  runMissing: 67,
  notRunning: 68,
  stillRunning: 69,
  startTimeout: 70,
  superseded: 71,
  cwdFailed: 91,
  secretFailed: 92,
  historyMissing: 93,
} as const;

const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/;

export function isSafeId(value: string): boolean {
  return SAFE_ID.test(value);
}

const PRELUDE = `set -u
umask 077
case $1 in ''|*[!A-Za-z0-9_-]*) exit ${EXIT.badArguments} ;; esac
h="$HOME/.local/state/apex-hub/$1"
r="$h/runs"`;

const RUN = `case \${2:-} in ''|*[!A-Za-z0-9_-]*) exit ${EXIT.badArguments} ;; esac
d="$r/$2"`;

const OWNED = `owned() {
  [ -n "$1" ] && [ "$1" != "$$" ] && kill -0 "$1" 2>/dev/null && tr '\\000' ' ' <"/proc/$1/cmdline" 2>/dev/null | grep -q -- "$2"
}`;

const BOOT = `boot_of() {
  cat /proc/sys/kernel/random/boot_id 2>/dev/null ||
    { tr '\\000' ' ' 2>/dev/null <"/proc/$(cat "$1/pid")/cmdline" | grep -q -- "/\${1##*/}/wrapper" && cat "$1/pid"; } 2>/dev/null
}
same_boot() {
  [ -s "$1/boot" ] || return 0
  read -r was _ <"$1/boot"
  [ "$was" = "$(boot_of "$1")" ]
}`;

const STATE = `${BOOT}
state_of() {
  e=$1
  c=$(cat "$e/child" 2>/dev/null)
  if [ -s "$e/exit" ]; then s=exited
  elif ! same_boot "$e"; then s=lost
  elif [ -n "$c" ] && kill -0 "$c" 2>/dev/null; then s=running
  elif [ -z "$c" ] && [ -s "$e/pid" ] && kill -0 "$(cat "$e/pid")" 2>/dev/null; then s=starting
  else s=lost
  fi
}
describe() {
  e=$1
  state_of "$e"
  printf 'run=%s state=%s exit=%s reason=%s pid=%s out=%s err=%s\\n' "$(basename "$e")" "$s" "$(cat "$e/exit" 2>/dev/null || echo -)" "$(cat "$e/reason" 2>/dev/null || echo -)" "$(cat "$e/pid" 2>/dev/null || echo -)" "$(wc -c <"$e/out" 2>/dev/null || echo 0)" "$(wc -c <"$e/err" 2>/dev/null || echo 0)"
}`;

export const START_SCRIPT = `${PRELUDE}
${RUN}
for t in setsid mkfifo tail dd; do command -v "$t" >/dev/null 2>&1 || exit ${EXIT.missingTools}; done
tail --pid=$$ -c 0 /dev/null </dev/null >/dev/null 2>&1 || exit ${EXIT.missingTools}
if [ -d "$d" ]; then
  if [ -s "$d/pid" ]; then echo "existing $(cat "$d/pid")"; exit 0; fi
  exit ${EXIT.setupFailed}
fi
mkdir -p -- "$r" && chmod 700 -- "$h" "$r" || exit ${EXIT.setupFailed}
mkdir -m 700 -- "$d" || exit ${EXIT.setupFailed}
mkfifo -m 600 -- "$d/in" && : >"$d/out" && : >"$d/err" || exit ${EXIT.setupFailed}
printf '%s\\n' "$3" >"$d/wrapper" || exit ${EXIT.setupFailed}
setsid sh "$d/wrapper" "$d" </dev/null >/dev/null 2>&1 &
i=0
until [ -s "$d/child" ] || [ -s "$d/exit" ]; do
  i=$((i+1))
  [ "$i" -gt 200 ] && exit ${EXIT.startTimeout}
  sleep 0.05
done
echo "started $(cat "$d/pid")"`;

export const ATTACH_SCRIPT = `${PRELUDE}
${RUN}
${OWNED}
case \${3:-}:\${4:-} in *[!0-9:]*|:*|*:) exit ${EXIT.badArguments} ;; esac
[ -d "$d" ] || exit ${EXIT.runMissing}
p=$PPID
a=
b=
w=
trap 'kill $a $b $w 2>/dev/null; exit ${EXIT.superseded}' TERM
o=$(cat "$d/reader" 2>/dev/null)
if owned "$o" "$2"; then
  kill -TERM "$o" 2>/dev/null
  i=0
  while kill -0 "$o" 2>/dev/null && [ "$i" -lt 40 ]; do i=$((i+1)); sleep 0.05; done
fi
{ echo "$$" >"$d/reader.$$" && mv -f -- "$d/reader.$$" "$d/reader"; } 2>/dev/null
c=$(cat "$d/child" 2>/dev/null)
if [ -z "$c" ] || ! kill -0 "$c" 2>/dev/null; then
  tail -c +$(($3+1)) -- "$d/out"
  tail -c +$(($4+1)) -- "$d/err" >&2
  exit 0
fi
tail -c +$(($3+1)) --pid="$c" -f -- "$d/out" &
a=$!
tail -c +$(($4+1)) --pid="$c" -f -- "$d/err" >&2 &
b=$!
(
  while kill -0 "$p" 2>/dev/null; do
    kill -0 "$a" 2>/dev/null || kill -0 "$b" 2>/dev/null || exit 0
    sleep 1
  done
  kill "$a" "$b" 2>/dev/null
) </dev/null >/dev/null 2>&1 &
w=$!
wait "$a"
wait "$b"
kill "$w" 2>/dev/null
exit 0`;

export const SEND_SCRIPT = `${PRELUDE}
${RUN}
${OWNED}
[ -p "$d/in" ] || exit ${EXIT.runMissing}
c=$(cat "$d/child" 2>/dev/null)
[ -n "$c" ] && kill -0 "$c" 2>/dev/null || exit ${EXIT.notRunning}
o=$(cat "$d/writer" 2>/dev/null)
if owned "$o" "$2"; then
  kill -TERM "$o" 2>/dev/null
  i=0
  while kill -0 "$o" 2>/dev/null && [ "$i" -lt 60 ]; do i=$((i+1)); sleep 0.05; done
  kill -0 "$o" 2>/dev/null && kill -KILL "$o" 2>/dev/null
fi
echo "$$" >"$d/writer"
t="$d/frame.$$"
trap 'rm -f -- "$t"; [ "$(cat "$d/writer" 2>/dev/null)" = "$$" ] && rm -f -- "$d/writer"' EXIT
trap 'exit 0' TERM HUP
exec 3>"$d/in"
echo ready
while IFS= read -r n; do
  case $n in ''|*[!0-9]*) exit 0 ;; esac
  [ "$n" -gt 0 ] && [ "$n" -le ${MAX_FRAME_BYTES} ] || exit 0
  dd bs="$n" count=1 iflag=fullblock of="$t" 2>/dev/null
  [ "$(wc -c <"$t")" -eq "$n" ] || exit 0
  cat -- "$t" >&3 || exit 0
  echo "ok $n"
done
exit 0`;

export const STOP_SCRIPT = `${PRELUDE}
${RUN}
${OWNED}
${BOOT}
holds() {
  case $(readlink "/proc/$1/fd/$2" 2>/dev/null) in */"$3"/in) return 0 ;; esac
  return 1
}
case \${3:-} in stopped|idle) ;; *) exit ${EXIT.badArguments} ;; esac
case \${4:-} in ''|*[!0-9]*) exit ${EXIT.badArguments} ;; esac
[ -d "$d" ] || exit ${EXIT.runMissing}
if [ -s "$d/exit" ]; then echo "exit $(cat "$d/exit")"; exit 0; fi
[ -s "$d/reason" ] || { printf '%s\\n' "$3" >"$d/reason.tmp" && mv -f -- "$d/reason.tmp" "$d/reason"; }
c=$(cat "$d/child" 2>/dev/null)
g=$(cat "$d/pid" 2>/dev/null)
if ! same_boot "$d"; then
  c= g=
elif ! owned "$g" "$2"; then
  g=
  holds "$c" 0 "$2" || c=
fi
[ -n "$c" ] && kill -TERM "$c" 2>/dev/null
i=0
while [ -n "$c" ] && kill -0 "$c" 2>/dev/null && [ "$i" -lt "$4" ]; do i=$((i+1)); sleep 0.1; done
if [ -n "$c" ] && kill -0 "$c" 2>/dev/null; then
  echo killed >"$d/reason.tmp" && mv -f -- "$d/reason.tmp" "$d/reason"
  [ -n "$g" ] && kill -KILL -"$g" 2>/dev/null
  i=0
  while kill -0 "$c" 2>/dev/null && [ "$i" -lt 20 ]; do i=$((i+1)); sleep 0.05; done
  [ -s "$d/exit" ] || { echo 137 >"$d/exit.tmp" && mv -f -- "$d/exit.tmp" "$d/exit"; }
fi
i=0
while [ ! -s "$d/exit" ] && [ "$i" -lt 30 ]; do i=$((i+1)); sleep 0.1; done
if [ ! -s "$d/exit" ]; then
  [ -n "$g" ] && kill -KILL -"$g" 2>/dev/null
  echo 137 >"$d/exit.tmp" && mv -f -- "$d/exit.tmp" "$d/exit"
fi
k=$(cat "$d/keeper" 2>/dev/null)
holds "$k" 1 "$2" && kill "$k" 2>/dev/null
w=$(cat "$d/writer" 2>/dev/null)
owned "$w" "$2" && kill -TERM "$w" 2>/dev/null
echo "exit $(cat "$d/exit")"`;

export const INSPECT_SCRIPT = `${PRELUDE}
${RUN}
${STATE}
if [ -d "$d" ]; then describe "$d"; else echo "run=$2 state=missing exit=- reason=- pid=- out=0 err=0"; fi`;

export const LIST_SCRIPT = `${PRELUDE}
${STATE}
[ -d "$r" ] || exit 0
for e in "$r"/*/; do
  [ -d "$e" ] || continue
  describe "\${e%/}"
done`;

export const FORGET_SCRIPT = `${PRELUDE}
${RUN}
${STATE}
[ -d "$d" ] || exit 0
state_of "$d"
case $s in running|starting) exit ${EXIT.stillRunning} ;; esac
rm -rf -- "$d"`;

export const NAMES_LIMIT = 500;

export const NAMES_SCRIPT = `${PRELUDE}
[ -d "$r" ] || exit 0
ls -A -- "$r" | head -n ${NAMES_LIMIT}`;

export const CLEAR_SCRIPT = `${PRELUDE}
${OWNED}
${STATE}
shift
for i in "$@"; do
  case $i in ''|*[!A-Za-z0-9_-]*) exit ${EXIT.badArguments} ;; esac
  d="$r/$i"
  [ -d "$d" ] || continue
  state_of "$d"
  case $s in
    running|starting)
      if owned "$(cat "$d/pid" 2>/dev/null)" "$i"; then echo "$i"; continue; fi
      case $(readlink "/proc/$c/fd/0" 2>/dev/null) in */"$i"/in) echo "$i"; continue ;; esac
      ;;
  esac
  rm -rf -- "$d" || exit ${EXIT.setupFailed}
done`;

export interface GuardTimes {
  readonly stepSeconds: number;
  readonly idleSteps: number;
  readonly aloneSteps: number;
}

export const GUARD_TIMES: GuardTimes = { stepSeconds: 60, idleSteps: 30, aloneSteps: 24 * 60 };
export const LOOP_GUARD: GuardTimes = { ...GUARD_TIMES, idleSteps: GUARD_TIMES.aloneSteps };

export const QUIET = `quiet() {
  grep -aqE '^[{]"type":"assistant".*"type":"tool_use".*"name":"(CronCreate|ScheduleWakeup)"' "$d/out" && return 1
  t=$(grep -a '^{"type":"system","subtype":"background_tasks_changed"' "$d/out" | tail -n 1) || return 1
  case $t in
    *'"waiting_task_ids":["'*) return 1 ;;
    ''|*'"tasks":[]'*) ;;
    *) return 1 ;;
  esac
  ! grep -aE '^[{]("([^t]|t[^y])|"type":"(assistant|user|result)"|"type":"command_lifecycle".*("state":"(queued|started)"|"idle":true)|"type":"system","subtype":"(init"|status","status":"requesting"))' "$d/out" |
    grep -avE '^[{]"type":"(assistant|user)".*"parent_tool_use_id":"' | tail -n 1 |
    grep -aqvE '^[{]("([^t]|t[^y]).*"type":"result"|"type":"result"|"type":"command_lifecycle".*"idle":true)'
}`;

function guardScript(times: GuardTimes): string {
  return `(
export LC_ALL=C
${OWNED}
${QUIET}
seen() {
  o=$(cat "$d/reader")
  [ "$o" = "$l" ] && ! owned "$o" "\${d##*/}" && return 1
  l=$o
  u=0
  q=0
}
hold() {
  "$@" &
  s=$!
  [ -n "$x" ] || wait "$s"
  [ -z "$x" ] || { kill "$s"; exit; }
}
watch() {
  s=
  trap 'x=1; kill $s' TERM
  trap '[ -z "$x" ] && kill -0 "$c" && exec sleep ${times.stepSeconds * times.idleSteps}' EXIT
  u=0
  q=0
  z=
  l=
  while kill -0 "$c"; do
    hold sleep ${times.stepSeconds}
    n=$(wc -c <"$d/out")
    if seen; then z=$n; continue; fi
    u=$((u+1))
    if [ "$n" = "$z" ]; then q=$((q+1)); else q=0; z=$n; fi
    if [ "$u" -lt ${times.aloneSteps} ]; then
      [ "$q" -eq ${times.idleSteps} ] && quiet || continue
    fi
    seen && continue
    kill -0 "$c" || break
    [ -s "$d/reason" ] || { echo idle >"$d/reason.tmp" && mv -f -- "$d/reason.tmp" "$d/reason"; }
    kill -TERM "$c"
    i=0
    while kill -0 "$c" && [ "$i" -lt 100 ]; do i=$((i+1)); sleep 0.1; done
    kill -0 "$c" || break
    echo 137 >"$d/exit.tmp" && mv -f -- "$d/exit.tmp" "$d/exit"
    kill -KILL -"$$"
  done
}
s=
x=
trap 'x=1; kill $s' TERM
while kill -0 "$c"; do hold watch; done
) </dev/null >/dev/null 2>&1 &`;
}

export interface HistorySpec {
  readonly transcripts: readonly string[];
  readonly points: readonly string[];
}

export interface WrapperSpec {
  readonly argv: readonly string[];
  readonly cwd: string;
  readonly env?: Readonly<Record<string, string>>;
  readonly secretEnv?: Readonly<Record<string, string>>;
  readonly unsetEnv?: readonly string[];
  readonly history?: HistorySpec;
  readonly guard?: GuardTimes;
}

function cdLine(cwd: string): string {
  if (cwd === "~") {
    return 'cd -- "$HOME"';
  }
  if (cwd.startsWith("~/")) {
    return `cd -- "$HOME"/${shQuote(cwd.slice(2))}`;
  }
  if (cwd.startsWith("/")) {
    return `cd -- ${shQuote(cwd)}`;
  }
  throw new ScriptError(`the working folder must be absolute or start with ~/: ${cwd}`);
}

function secretPath(path: string): string {
  if (path.startsWith("~/")) {
    return `"$HOME"/${shQuote(path.slice(2))}`;
  }
  if (path.startsWith("/")) {
    return shQuote(path);
  }
  throw new ScriptError("a secret file path must be absolute or start with ~/");
}

const HISTORY = '"$d/history.jsonl"';

function historyLines({ transcripts, points }: HistorySpec): string[] {
  const ways = points.flatMap((point) => transcripts.map((transcript) => [transcript, point]));
  if (ways.length === 0 || !ways.flat().every(isSafeId)) {
    throw new ScriptError("a history needs the ids of its transcripts and of its last line");
  }
  return [
    'found() { LC_ALL=C grep -a "$@" 2>/dev/null || LC_ALL=C grep "$@" 2>/dev/null; }',
    "upto() {",
    `  for f in "\${CLAUDE_CONFIG_DIR:-$HOME/.claude}"/projects/*/"$1".jsonl; do`,
    '    n=$(found -n -m 1 -F -e "\\"uuid\\":\\"$2\\"" -- "$f" | cut -d : -f 1)',
    `    [ -n "$n" ] && head -n "$n" -- "$f" >${HISTORY} 2>>"$d/err" && return 0`,
    "  done",
    "  return 1",
    "}",
    `${ways.map(([transcript, point]) => `upto ${transcript} ${point}`).join(" || ")} || { echo history >"$d/reason"; finish ${EXIT.historyMissing}; exit 0; }`,
  ];
}

export function wrapperScript(spec: WrapperSpec): string {
  if (spec.argv.length === 0) {
    throw new ScriptError("a run needs a command");
  }
  const names = [
    ...Object.keys(spec.env ?? {}),
    ...Object.keys(spec.secretEnv ?? {}),
    ...(spec.unsetEnv ?? []),
  ];
  for (const name of names) {
    if (!isEnvName(name)) {
      throw new ScriptError(`invalid environment variable name: ${name}`);
    }
  }
  const lines = [
    "d=$1",
    "umask 077",
    'echo "$$" >"$d/pid.tmp" && mv -f -- "$d/pid.tmp" "$d/pid"',
    BOOT,
    'boot_of "$d" >"$d/boot"',
    'sleep 2147483647 1<>"$d/in" &',
    'echo "$!" >"$d/keeper"',
    'finish() { echo "$1" >"$d/exit.tmp" && mv -f -- "$d/exit.tmp" "$d/exit"; kill "$(cat "$d/keeper")" 2>/dev/null; }',
    `${cdLine(spec.cwd)} 2>>"$d/err" || { echo cwd >"$d/reason"; finish ${EXIT.cwdFailed}; exit 0; }`,
    LOCAL_BIN,
  ];
  for (const name of spec.unsetEnv ?? []) {
    lines.push(`unset ${name}`);
  }
  for (const [name, value] of Object.entries(spec.env ?? {})) {
    lines.push(`${name}=${shQuote(value)}; export ${name}`);
  }
  for (const [name, path] of Object.entries(spec.secretEnv ?? {})) {
    lines.push(
      `${name}=$(cat -- ${secretPath(path)} 2>/dev/null) && [ -n "$${name}" ] || { echo secret >"$d/reason"; finish ${EXIT.secretFailed}; exit 0; }; export ${name}`,
    );
  }
  const words = spec.argv.map(shQuote);
  if (spec.history !== undefined) {
    lines.push(...historyLines(spec.history));
    words.push("--resume", HISTORY);
  }
  const command = words.join(" ");
  lines.push(
    "if command -v cygpath >/dev/null 2>&1; then",
    `( cat <"$d/in" 2>/dev/null & ) | ${command} >>"$d/out" 2>>"$d/err" &`,
    "else",
    `${command} <"$d/in" >>"$d/out" 2>>"$d/err" &`,
    "fi",
    "c=$!",
    'echo "$c" >"$d/child"',
    guardScript(spec.guard ?? GUARD_TIMES),
    "w=$!",
    'wait "$c"',
    "finish $?",
    'kill "$w" 2>/dev/null',
  );
  return lines.join("\n");
}
