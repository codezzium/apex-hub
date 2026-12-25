import { remoteCommand } from "@apex-hub/machine-scripts";
import {
  type CloneInfo,
  type ErrorDetail,
  type GithubCheck,
  HubError,
  reasonDetail,
  refuse,
  type SshKeyInfo,
} from "@apex-hub/protocol";
import { type Fleet, type Grant, machineRefusal } from "@apex-hub/server-fleet";
import { hostBlock, refuseBlocked } from "@apex-hub/server-sessions";

export const KEY_NAMES = ["id_ed25519", "id_ecdsa", "id_rsa"] as const;
export const PRIVATE_KEY_LIMIT = 16_384;

const GITHUB_HOST_KEYS = [
  "github.com ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl",
  "github.com ecdsa-sha2-nistp256 AAAAE2VjZHNhLXNoYTItbmlzdHAyNTYAAAAIbmlzdHAyNTYAAABBBEmKSENjQEezOmxkZMy7opKgwFB9nkt5YRrYMjNuG5N87uRgg6CLrbo5wAdT/y6v0mKV0U2w0WZ2YB/++Tpockg=",
  "github.com ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAABgQCj7ndNxQowgcQnjshcLrqPEiiphnt+VTTvDP6mHBL9j1aNUkY4Ue1gvwnGLVlOhGeYrnZaMgRK6+PKCUXaDbC7qtbW8gIkhL7aGCsOr/C56SJMy/BCZfxd1nWzAOxSDPgVsmerOBYfNqltV9/hWCqBywINIR+5dIg6JTJ72pcEpEjcYgXkE2YEFXV1JHnsKgbLWNlhScqb2UmyRkQyytRLtL+38TGxkxCflmO+5Z8CSSNY7GidjMIZ7Q4zMjA2n1nGrlTDkzwDCsw+wqFPGQA179cnfGWOWRVruj16z6XyvxvjJwbz0wQZ75XK5tKSb7FNyeIEs4TT4jk+S4dhPeAUC5y+bDYirYgM4GC7uEnztnZyaVWQ7B381AK4Qdrwt51ZqExKbQpTUNn+EjqoTwvqNj4kqx5QUCI0ThS/YkOxJCXmPUWZbhjpCg56i+2aB6CmK2JGhn57K5mj0MNdBXA4/WnwH6XoPWJzK5Nyu2zB3nAZp+S5hpQs+p1vN1/wsjk=",
] as const;

const CLONE_STATE = "$HOME/.cache/apex-hub/clones";

const PIN_GITHUB = `d="$HOME/.ssh"
mkdir -p "$d" && chmod 700 "$d" || exit 70
kh="$d/known_hosts"
[ -f "$kh" ] || { : > "$kh" && chmod 644 "$kh"; }
for line in ${GITHUB_HOST_KEYS.map((key) => `'${key}'`).join(" ")}; do
  grep -qxF "$line" "$kh" 2>/dev/null || printf '%s\\n' "$line" >> "$kh"
done`;

export const KEYS_SCRIPT = `d="$HOME/.ssh"
command -v ssh-keygen >/dev/null 2>&1 || exit 79
printf 'apex\\n'
[ -d "$d" ] || exit 0
for f in "$d"/*.pub; do
  [ -f "$f" ] || continue
  name=\${f##*/}; name=\${name%.pub}
  line=$(ssh-keygen -l -f "$f" 2>/dev/null) || continue
  private=0; [ -f "$d/$name" ] && private=1
  printf '%s\\t%s\\t%s\\t%s\\n' "$name" "$private" "$line" "$(head -n 1 "$f" | tr -d '\\t')"
done
for name in ${KEY_NAMES.join(" ")}; do
  [ -f "$d/$name" ] && [ ! -f "$d/$name.pub" ] || continue
  printf '%s\\t1\\t\\t\\n' "$name"
done
`;

export const UPLOAD_KEY_SCRIPT = `command -v ssh-keygen >/dev/null 2>&1 || exit 79
umask 077
set -f
${PIN_GITHUB}
tmp="$d/.apex-upload.$$"
trap 'rm -f "$tmp" "$tmp.err"' EXIT
cat > "$tmp" || exit 70
if ! derived=$(ssh-keygen -y -P '' -f "$tmp" 2>"$tmp.err"); then
  grep -qi passphrase "$tmp.err" && exit 71
  exit 72
fi
set -- $derived
kind=$1; body=$2
shift 2
comment="$*"
case $kind in
  ssh-ed25519) name=id_ed25519 ;;
  ecdsa-sha2-nistp256|ecdsa-sha2-nistp384|ecdsa-sha2-nistp521) name=id_ecdsa ;;
  ssh-rsa) name=id_rsa ;;
  *) exit 73 ;;
esac
target="$d/$name"
if [ -f "$target" ]; then
  set -- $(ssh-keygen -y -P '' -f "$target" 2>/dev/null)
  if [ "$1 $2" != "$kind $body" ]; then
    stamp=$(date +%Y%m%d%H%M%S)
    mv "$target" "$target.bak-$stamp" || exit 70
    [ ! -f "$target.pub" ] || mv "$target.pub" "$target.pub.bak-$stamp" || exit 70
  fi
fi
mv "$tmp" "$target" || exit 70
chmod 600 "$target"
printf '%s %s %s\\n' "$kind" "$body" "$comment" > "$target.pub" && chmod 644 "$target.pub" || exit 70
printf 'apex\\n%s\\n' "$name"
`;

export const GENERATE_KEY_SCRIPT = `comment=$1
command -v ssh-keygen >/dev/null 2>&1 || exit 79
umask 077
${PIN_GITHUB}
[ ! -e "$d/id_ed25519" ] && [ ! -e "$d/id_ed25519.pub" ] || exit 74
ssh-keygen -q -t ed25519 -N '' -C "$comment" -f "$d/id_ed25519" </dev/null >/dev/null 2>&1 || exit 70
chmod 644 "$d/id_ed25519.pub"
printf 'apex\\nid_ed25519\\n%s\\n' "$(head -n 1 "$d/id_ed25519.pub")"
`;

export const REMOVE_KEY_SCRIPT = `name=$1
case $name in ${KEY_NAMES.join("|")}) ;; *) exit 75 ;; esac
rm -f "$HOME/.ssh/$name" "$HOME/.ssh/$name.pub" || exit 70
printf 'apex\\nremoved\\n'
`;

export const GITHUB_SCRIPT = `command -v ssh >/dev/null 2>&1 || exit 79
${PIN_GITHUB}
out=$(ssh -T -o BatchMode=yes -o ConnectTimeout=10 -o StrictHostKeyChecking=yes git@github.com </dev/null 2>&1)
printf 'apex\\n%s\\n' "$(printf '%s' "$out" | tr '\\n\\t' '  ' | cut -c 1-300)"
`;

export const CLONE_SCRIPT = `url=$1; dir=$2
command -v git >/dev/null 2>&1 || exit 78
${PIN_GITHUB}
cd "$HOME" || exit 70
s="${CLONE_STATE}"
mkdir -p "$s" || exit 70
[ ! -e "$dir" ] && [ ! -e ".apex-clone-$dir" ] || exit 76
if [ "$(cat "$s/$dir.state" 2>/dev/null)" = running ] && kill -0 "$(cat "$s/$dir.pid" 2>/dev/null)" 2>/dev/null; then exit 76; fi
printf 'running\\n' > "$s/$dir.state"
printf '%s\\n' "$url" > "$s/$dir.url"
: > "$s/$dir.log"
export GIT_TERMINAL_PROMPT=0 GIT_SSH_COMMAND='ssh -o BatchMode=yes -o StrictHostKeyChecking=accept-new'
job='tmp=".apex-clone-$2"; if git clone --progress -- "$1" "$tmp" >>"$3/$2.log" 2>&1 && mv "$tmp" "$2"; then echo done > "$3/$2.state"; else rm -rf "$tmp"; echo failed > "$3/$2.state"; fi'
if command -v setsid >/dev/null 2>&1; then
  setsid sh -c "$job" sh "$url" "$dir" "$s" </dev/null >/dev/null 2>&1 &
else
  nohup sh -c "$job" sh "$url" "$dir" "$s" </dev/null >/dev/null 2>&1 &
fi
printf '%s\\n' "$!" > "$s/$dir.pid"
printf 'apex\\nstarted\\n'
`;

export const CLONES_SCRIPT = `s="${CLONE_STATE}"
printf 'apex\\n'
[ -d "$s" ] || exit 0
for f in "$s"/*.state; do
  [ -f "$f" ] || continue
  dir=\${f##*/}; dir=\${dir%.state}
  state=$(cat "$f")
  if [ "$state" = running ] && ! kill -0 "$(cat "$s/$dir.pid" 2>/dev/null)" 2>/dev/null; then state=failed; fi
  log=$(tail -c 2000 "$s/$dir.log" 2>/dev/null | tr '\\r' '\\n' | grep -v '^[[:space:]]*$')
  last=$(printf '%s\\n' "$log" | grep -iE 'denied|fatal|error' | head -n 1)
  [ -n "$last" ] || last=$(printf '%s\\n' "$log" | tail -n 1)
  printf '%s\\t%s\\t%s\\t%s\\n' "$dir" "$state" "$(head -n 1 "$s/$dir.url" 2>/dev/null | tr -d '\\t')" "$(printf '%s' "$last" | tr -d '\\t' | cut -c 1-300)"
done
`;

export const DISMISS_CLONE_SCRIPT = `dir=$1
s="${CLONE_STATE}"
if [ "$(cat "$s/$dir.state" 2>/dev/null)" = running ] && kill -0 "$(cat "$s/$dir.pid" 2>/dev/null)" 2>/dev/null; then exit 76; fi
rm -f "$s/$dir.state" "$s/$dir.url" "$s/$dir.log" "$s/$dir.pid"
printf 'apex\\ngone\\n'
`;

const FAILURES: Readonly<Record<number, string>> = {
  70: "the machine could not save it in ~/.ssh or the home folder",
  71: "this key has a passphrase; upload a key without one",
  72: "this is not an SSH private key; upload the private key file (for example id_rsa), not the .pub file",
  73: "only ed25519, ecdsa and rsa keys are supported",
  74: "an id_ed25519 key already exists; delete it first to make a new one",
  75: "only id_ed25519, id_ecdsa and id_rsa can be deleted here",
  76: "that folder already exists in the home folder or is being cloned",
  78: "git is not installed on this machine",
  79: "the SSH tools are not installed on this machine",
};

function failure(machine: string, code: number | null, stderr: string): HubError {
  const detail = stderr.trim().split("\n").slice(-2).join(" ").slice(0, 300);
  const message = code === null ? undefined : FAILURES[code];
  const own = message === undefined ? {} : { message };
  switch (code) {
    case 70:
      return refuse("home_not_writable", { machine }, own);
    case 71:
      return refuse("key_has_passphrase", {}, own);
    case 72:
      return refuse("key_unreadable", {}, own);
    case 73:
      return refuse("key_type", {}, own);
    case 74:
      return refuse("key_exists", {}, own);
    case 76:
      return refuse("clone_exists", {}, own);
    case 78:
      return refuse("no_git", { machine }, own);
    case 79:
      return refuse("no_ssh_tools", { machine }, own);
    default:
      return detail === ""
        ? refuse("tool_exit_code", { code: code ?? "?" }, own)
        : refuse("tool_failed", { machine, detail }, { message: message ?? detail });
  }
}

function body(stdout: string): string[] | null {
  const lines = stdout.split("\n");
  const start = lines.lastIndexOf("apex");
  return start === -1 ? null : lines.slice(start + 1);
}

const FINGERPRINT = /^(\d+) (\S+) (.*) \(([A-Z0-9-]+)\)$/;

export function parseKeys(stdout: string): SshKeyInfo[] | null {
  const lines = body(stdout);
  if (lines === null) {
    return null;
  }
  return lines.flatMap((line) => {
    const [name, privateFlag, fingerprint, publicKey] = line.split("\t");
    if (name === undefined || name === "" || privateFlag === undefined) {
      return [];
    }
    const parsed = FINGERPRINT.exec(fingerprint ?? "");
    return [
      {
        name,
        private: privateFlag === "1",
        type: parsed?.[4] ?? null,
        bits: parsed?.[1] === undefined ? null : Number(parsed[1]),
        fingerprint: parsed?.[2] ?? null,
        comment: parsed?.[3] === undefined || parsed[3] === "no comment" ? null : parsed[3],
        publicKey: publicKey === undefined || publicKey === "" ? null : publicKey,
      },
    ];
  });
}

const GITHUB_HELLO = /Hi ([A-Za-z0-9-]{1,39})!/;

export function parseGithub(stdout: string): GithubCheck | null {
  const lines = body(stdout);
  if (lines === null) {
    return null;
  }
  const out = (lines[0] ?? "").trim();
  const hello = GITHUB_HELLO.exec(out);
  if (hello?.[1] !== undefined) {
    return { state: "ok", user: hello[1], detail: out };
  }
  return { state: /permission denied/i.test(out) ? "denied" : "unreachable", user: null, detail: out };
}

export function cloneReason(last: string, machine: string): ErrorDetail | null {
  if (/permission denied \(|host key verification failed/i.test(last)) {
    return reasonDetail("clone_key_unknown", { machine });
  }
  if (/could not resolve|timed out|connection refused|unreachable|no route to host/i.test(last)) {
    return reasonDetail("clone_no_host", { machine });
  }
  if (/not found|does not exist|could not read username|authentication failed|not appear to be/i.test(last)) {
    return reasonDetail("clone_no_repo");
  }
  return last === "" ? null : reasonDetail("clone_failed", { detail: last });
}

export function parseClones(stdout: string, machine: string): CloneInfo[] | null {
  const lines = body(stdout);
  if (lines === null) {
    return null;
  }
  return lines.flatMap((line) => {
    const [folder, state, url, last] = line.split("\t");
    if (
      folder === undefined ||
      folder === "" ||
      (state !== "running" && state !== "done" && state !== "failed")
    ) {
      return [];
    }
    const reason = state === "failed" ? cloneReason(last ?? "", machine) : null;
    return [{ folder, state, url: url ?? "", last: last ?? "", ...(reason === null ? {} : { reason }) }];
  });
}

const REPO = "[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})/[A-Za-z0-9._-]{1,100}";
const CLONE_URL = new RegExp(
  `^(?:git@github\\.com:${REPO}|https://github\\.com/${REPO}/?|(?:https://|ssh://(?:[A-Za-z0-9][A-Za-z0-9._-]*@)?)[A-Za-z0-9][A-Za-z0-9.-]*(?::\\d{1,5})?/[A-Za-z0-9._~/-]+|[A-Za-z0-9][A-Za-z0-9._-]*@[A-Za-z0-9][A-Za-z0-9.-]*:[A-Za-z0-9._~][A-Za-z0-9._~/-]*)$`,
);
const FOLDER = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,99}$/;

export function cloneTarget(
  url: string,
  folder: string | undefined,
): { readonly url: string; readonly folder: string } {
  const clean = url.trim();
  if (!CLONE_URL.test(clean)) {
    throw refuse("bad_git_address");
  }
  const named =
    folder?.trim() || (clean.replace(/\/+$/, "").split(/[/:]/).at(-1) ?? "").replace(/\.git$/, "");
  if (!FOLDER.test(named) || named === "." || named === "..") {
    throw refuse("bad_folder_name");
  }
  return { url: clean, folder: named };
}

export interface Workbench {
  keys(userId: string, grantId: string): Promise<SshKeyInfo[]>;
  uploadKey(userId: string, grantId: string, privateKey: string): Promise<{ readonly name: string }>;
  generateKey(
    userId: string,
    grantId: string,
  ): Promise<{ readonly name: string; readonly publicKey: string }>;
  removeKey(userId: string, grantId: string, name: string): Promise<void>;
  github(userId: string, grantId: string): Promise<GithubCheck>;
  clone(userId: string, grantId: string, url: string, folder?: string): Promise<{ readonly folder: string }>;
  clones(userId: string, grantId: string): Promise<CloneInfo[]>;
  dismissClone(userId: string, grantId: string, folder: string): Promise<void>;
}

export function createWorkbench(
  fleet: Fleet,
  username: (userId: string) => string,
  isAdmin: (userId: string) => boolean,
): Workbench {
  const own = (userId: string, grantId: string): Grant => {
    const grant = fleet.grant(grantId);
    if (grant === null || grant.userId !== userId || grant.removedAt !== null) {
      throw refuse("access_gone");
    }
    const block = hostBlock(fleet, grant, isAdmin(userId));
    if (block !== null) {
      throw refuseBlocked(grant, block);
    }
    return grant;
  };
  const run = async (
    grant: Grant,
    script: string,
    args: readonly string[] = [],
    stdin?: string,
    timeoutMs = 40_000,
  ): Promise<string[]> => {
    const result = await fleet
      .transportFor(grant.id)
      .exec(remoteCommand(script, args), {
        timeoutMs,
        maxOutputBytes: 64 * 1024,
        ...(stdin === undefined ? {} : { stdin }),
      })
      .catch((error: unknown) => {
        throw machineRefusal(error, { machine: grant.machineName, user: grant.osUser });
      });
    const lines = result.code === 0 ? body(result.stdout) : null;
    if (lines === null) {
      throw failure(grant.machineName, result.code, result.stderr);
    }
    return lines;
  };
  return {
    async keys(userId, grantId) {
      const grant = own(userId, grantId);
      return parseKeys(`apex\n${(await run(grant, KEYS_SCRIPT)).join("\n")}`) ?? [];
    },
    async uploadKey(userId, grantId, privateKey) {
      const grant = own(userId, grantId);
      const text = privateKey.replace(/\r\n?/g, "\n").trim();
      if (
        !/^-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----\n[\s\S]+\n-----END [A-Z0-9 ]*PRIVATE KEY-----$/.test(text)
      ) {
        throw refuse("not_a_private_key");
      }
      const [name] = await run(grant, UPLOAD_KEY_SCRIPT, [], `${text}\n`);
      return { name: name ?? "" };
    },
    async generateKey(userId, grantId) {
      const grant = own(userId, grantId);
      const [name, publicKey] = await run(grant, GENERATE_KEY_SCRIPT, [
        `${username(userId)}@apex-hub ${grant.machineName}`.slice(0, 100),
      ]);
      return { name: name ?? "", publicKey: publicKey ?? "" };
    },
    async removeKey(userId, grantId, name) {
      const grant = own(userId, grantId);
      if (!(KEY_NAMES as readonly string[]).includes(name)) {
        throw new HubError("invalid", "only id_ed25519, id_ecdsa and id_rsa can be deleted here");
      }
      await run(grant, REMOVE_KEY_SCRIPT, [name]);
    },
    async github(userId, grantId) {
      const grant = own(userId, grantId);
      const lines = await run(grant, GITHUB_SCRIPT);
      return parseGithub(`apex\n${lines.join("\n")}`) ?? { state: "unreachable", user: null, detail: "" };
    },
    async clone(userId, grantId, url, folder) {
      const grant = own(userId, grantId);
      const target = cloneTarget(url, folder);
      await run(grant, CLONE_SCRIPT, [target.url, target.folder]);
      return { folder: target.folder };
    },
    async clones(userId, grantId) {
      const grant = own(userId, grantId);
      const lines = await run(grant, CLONES_SCRIPT);
      return parseClones(`apex\n${lines.join("\n")}`, grant.machineName) ?? [];
    },
    async dismissClone(userId, grantId, folder) {
      const grant = own(userId, grantId);
      if (!FOLDER.test(folder)) {
        throw new HubError("invalid", "no such clone");
      }
      await run(grant, DISMISS_CLONE_SCRIPT, [folder]);
    },
  };
}
