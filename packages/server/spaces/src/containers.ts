import { createHash } from "node:crypto";
import {
  CONTAINER_USER,
  type ErrorDetail,
  HubError,
  INCUS_MANAGER,
  isReasonKey,
  reasonDetail,
  reasonText,
  refuse,
} from "@apex-hub/protocol";
import { exitOnly, exitReason, Failure } from "./failures";
import ISOLATION_SCRIPT from "./scripts/isolate.sh" with { type: "text" };

export { CONTAINER_USER, INCUS_MANAGER, ISOLATION_SCRIPT };
export const CONTAINER_IMAGE = "images:debian/13";
export const PROVISION_TIMEOUT_MS = 10 * 60_000;
export const IMAGE_TIMEOUT_MS = 30 * 60_000;
export const REMOVE_TIMEOUT_MS = 2 * 60_000;
export const ISOLATION_TIMEOUT_MS = 2 * 60_000;

export const QUOTA_DRIVERS = ["btrfs", "zfs", "lvm"] as const;

export interface IncusNames {
  readonly network: string;
  readonly acl: string;
  readonly profile: string;
}

export function incusNames(hubId: string): IncusNames {
  return { network: `ah${hubId.slice(0, 8)}`, acl: `ah-${hubId}-isolation`, profile: `ah-${hubId}` };
}

export const NETWORK_WAIT = `i=0; until getent hosts deb.debian.org >/dev/null 2>&1 && timeout 5 bash -c "exec 3<>/dev/tcp/deb.debian.org/80" 2>/dev/null; do i=$((i + 1)); [ $i -ge 30 ] && exit 1; sleep 2; done`;

export const IMAGE_RECIPE = `set -e
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
apt-get install -y -qq --no-install-recommends openssh-server sudo curl ca-certificates git python3 unzip tmux nano less procps iproute2 iputils-ping poppler-utils docker.io docker-cli docker-compose >/dev/null
id ${CONTAINER_USER} >/dev/null 2>&1 || useradd -m -s /bin/bash -G sudo,docker ${CONTAINER_USER}
printf '${CONTAINER_USER} ALL=(ALL) NOPASSWD:ALL\\n' > /etc/sudoers.d/${CONTAINER_USER}
chmod 440 /etc/sudoers.d/${CONTAINER_USER}
install -d -m 700 -o ${CONTAINER_USER} -g ${CONTAINER_USER} /home/${CONTAINER_USER}/.ssh
printf 'PasswordAuthentication no\\nKbdInteractiveAuthentication no\\nPermitRootLogin no\\n' > /etc/ssh/sshd_config.d/10-apex-hub.conf
printf '[Unit]\\nDescription=Make SSH host keys on first boot\\nConditionPathExists=!/etc/ssh/ssh_host_ed25519_key\\nBefore=ssh.service\\n\\n[Service]\\nType=oneshot\\nExecStart=/usr/bin/ssh-keygen -A\\n\\n[Install]\\nWantedBy=multi-user.target\\n' > /etc/systemd/system/ssh-hostkeys.service
systemctl enable ssh-hostkeys.service ssh.service docker.service >/dev/null 2>&1
su - ${CONTAINER_USER} -c 'curl -fsSL https://claude.ai/install.sh | bash' >/dev/null 2>&1
test -x /home/${CONTAINER_USER}/.local/bin/claude
apt-get clean
rm -rf /var/lib/apt/lists/* /home/${CONTAINER_USER}/.cache /root/.cache /tmp/* /var/tmp/*
rm -f /etc/ssh/ssh_host_* /var/lib/dbus/machine-id
truncate -s 0 /etc/machine-id
`;

export const IMAGE_MAX_AGE_SECONDS = 14 * 24 * 3600;

export interface ImageNames {
  readonly alias: string;
  readonly prefix: string;
  readonly build: string;
}

export function imageNames(hubId: string): ImageNames {
  const recipe = createHash("sha256").update(IMAGE_RECIPE).digest("hex").slice(0, 8);
  const prefix = `ah-${hubId}-base-`;
  return { alias: `${prefix}${recipe}`, prefix, build: `ah-${hubId}-imagebuild` };
}

export const IMAGE_SCRIPT = `alias=$1; prefix=$2; build=$3; prof=$4; source=$5; maxage=$6; recipe=$7
command -v incus >/dev/null 2>&1 || exit 93
locks="$HOME/.cache/apex-hub"
mkdir -p "$locks" && chmod 700 "$locks" || exit 89
exec 9>"$locks/$prefix.lock"
flock -w 1500 9 || exit 89
born=$(incus image list "$alias" -f json </dev/null 2>/dev/null | grep -o '"created_at":"[^"]*"' | head -n 1 | cut -d '"' -f 4)
if [ -n "$born" ]; then
  at=$(date -d "$born" +%s 2>/dev/null || echo 0)
  if [ $(( $(date +%s) - at )) -lt "$maxage" ]; then printf 'apex\\n%s\\nready\\n' "$alias"; exit 0; fi
fi
gone() { incus delete -f "$build" </dev/null >/dev/null 2>&1; exit "$1"; }
incus delete -f "$build" </dev/null >/dev/null 2>&1
err=$(incus launch "$source" "$build" -q -p "$prof" </dev/null 2>&1 >/dev/null) || { printf '%s\\n' "$err" >&2; gone 87; }
incus exec "$build" -- sh -c '${NETWORK_WAIT}' </dev/null || gone 86
err=$(incus exec "$build" -- sh -c "$recipe" </dev/null 2>&1) || { printf '%s\\n' "$err" | tail -n 5 >&2; gone 87; }
err=$(incus stop "$build" </dev/null 2>&1 >/dev/null) || { printf '%s\\n' "$err" >&2; gone 88; }
old=$(incus image alias list -f csv </dev/null 2>/dev/null | cut -d , -f 1 | grep "^$prefix")
incus image delete "$alias" </dev/null >/dev/null 2>&1
err=$(incus publish "$build" --alias "$alias" </dev/null 2>&1 >/dev/null) || { printf '%s\\n' "$err" >&2; gone 88; }
incus delete -f "$build" </dev/null >/dev/null 2>&1
incus init "$alias" "$build" -q -p "$prof" </dev/null >/dev/null 2>&1
incus delete -f "$build" </dev/null >/dev/null 2>&1
for a in $old; do [ "$a" = "$alias" ] || incus image delete "$a" </dev/null >/dev/null 2>&1; done
printf 'apex\\n%s\\nbuilt\\n' "$alias"
`;

export const SAVE_FOR_BOOT = "timeout 20 incus admin sql global .sync </dev/null >/dev/null 2>&1 && sync";

export const PROVISION_SCRIPT = `c=$1; image=$2; key=$3; size=$4; prof=$5
command -v incus >/dev/null 2>&1 || exit 93
if incus info "$c" </dev/null >/dev/null 2>&1; then exit 94; fi
gone() { incus delete -f "$c" </dev/null >/dev/null 2>&1; exit "$1"; }
err=$(incus launch "$image" "$c" -q -p "$prof" -d root,size="$size" </dev/null 2>&1 >/dev/null) || { printf '%s\\n' "$err" >&2; gone 95; }
ip=
i=0
while [ $i -lt 90 ]; do
  ip=$(incus list "^$c\\$" -c 4 -f csv </dev/null 2>/dev/null | grep -o '[0-9.]* (eth0)' | head -n 1 | cut -d ' ' -f 1)
  [ -n "$ip" ] && break
  i=$((i + 1)); sleep 1
done
[ -n "$ip" ] || gone 96
incus config device override "$c" eth0 ipv4.address="$ip" </dev/null >/dev/null 2>&1
incus exec "$c" -- sh -c '${NETWORK_WAIT}' </dev/null || gone 86
incus exec "$c" -- id -u ${CONTAINER_USER} </dev/null >/dev/null 2>&1 || gone 97
printf '%s\\n' "$key" | incus exec "$c" -- sh -c 'umask 077; mkdir -p /home/${CONTAINER_USER}/.ssh && cat > /home/${CONTAINER_USER}/.ssh/authorized_keys && chown -R ${CONTAINER_USER}:${CONTAINER_USER} /home/${CONTAINER_USER}/.ssh' || gone 97
hk=
i=0
while [ $i -lt 60 ]; do
  hk=$(incus exec "$c" -- cat /etc/ssh/ssh_host_ed25519_key.pub </dev/null 2>/dev/null)
  [ -n "$hk" ] && break
  i=$((i + 1)); sleep 1
done
[ -n "$hk" ] || gone 98
claude=yes
incus exec "$c" -- test -x /home/${CONTAINER_USER}/.local/bin/claude </dev/null >/dev/null 2>&1 || claude=no
${SAVE_FOR_BOOT}
printf 'apex\\n%s\\n%s\\n%s\\n' "$ip" "$hk" "$claude"
`;

export const REMOVE_SCRIPT = `c=$1
command -v incus >/dev/null 2>&1 || exit 93
names=$(incus list -c n -f csv </dev/null 2>/dev/null) || exit 92
if ! printf '%s\\n' "$names" | grep -qx "$c"; then printf 'apex\\ngone\\n'; exit 0; fi
incus delete -f "$c" </dev/null >/dev/null 2>&1 || exit 99
printf 'apex\\ndeleted\\n'
`;

const ROOT_USE = `incus query "/1.0/instances/$c/state" </dev/null 2>/dev/null | tr -d '[:space:]' | grep -o '"root":{[^}]*}' | head -n 1 | sed -n 's/.*"usage":\\([0-9]*\\).*/\\1/p'`;

export const USAGE_SCRIPT = `command -v incus >/dev/null 2>&1 || exit 93
incus list -c n -f csv </dev/null >/dev/null 2>&1 || exit 92
printf 'apex\\n'
for c in "$@"; do
  used=$(${ROOT_USE})
  printf '%s %s\\n' "$c" "\${used:--}"
done
`;

export const RESIZE_SCRIPT = `c=$1; size=$2; bytes=$3
command -v incus >/dev/null 2>&1 || exit 93
incus list -c n -f csv </dev/null >/dev/null 2>&1 || exit 92
used=$(${ROOT_USE})
if [ -n "$used" ] && [ $((used + 1073741824)) -gt "$bytes" ]; then printf 'it uses %s bytes now\\n' "$used" >&2; exit 79; fi
incus config device set "$c" root size="$size" </dev/null >/dev/null 2>&1 || incus config device override "$c" root size="$size" </dev/null >/dev/null 2>&1 || exit 78
printf 'apex\\n%s\\n%s\\n' "$(incus config device get "$c" root size </dev/null 2>/dev/null)" "\${used:--}"
`;

export interface DiskUse {
  readonly container: string;
  readonly used: number | null;
}

export function parseUsage(stdout: string): DiskUse[] | null {
  const lines = stdout.split("\n");
  const start = lines.lastIndexOf("apex");
  if (start === -1) {
    return null;
  }
  return lines.slice(start + 1).flatMap((line) => {
    const [container, used] = line.trim().split(" ");
    if (container === undefined || used === undefined || !INCUS_NAME.test(container)) {
      return [];
    }
    return [{ container, used: /^\d+$/.test(used) ? Number(used) : null }];
  });
}

export function parseResize(stdout: string): { readonly size: string; readonly used: number | null } | null {
  const lines = stdout.split("\n");
  const start = lines.lastIndexOf("apex");
  const size = start === -1 ? "" : (lines[start + 1] ?? "").trim();
  const used = start === -1 ? "" : (lines[start + 2] ?? "").trim();
  return /^\d+GiB$/.test(size) ? { size, used: /^\d+$/.test(used) ? Number(used) : null } : null;
}

const FAILURES: Readonly<Record<number, string>> = {
  78: "incus refused the new disk size",
  79: "the container already uses more than the new size leaves room for (it needs 1 GB spare)",
  80: "incus has no default storage pool on the host",
  81: `containers need a storage pool that can limit disk size (${QUOTA_DRIVERS.join(", ")})`,
  82: "incus could not set up the hub's network rules",
  83: "incus could not set up the hub's container network",
  84: "incus could not set up the hub's container profile",
  86: "the container cannot reach the internet; if Docker runs on the host, its firewall may block the hub's container network",
  87: "the hub could not build its container image",
  88: "the hub could not save its container image",
  89: "another container image build on the host did not finish in time",
  92: "this machine user cannot run Incus any more",
  93: "incus is not installed on the host",
  94: "a container with this name already exists on the host",
  95: "incus could not start the container",
  96: "the container did not get an address",
  97: "the container could not be set up (user or ssh key)",
  98: "the container did not create an ssh host key",
  99: "incus could not delete the container",
};

export function failureText(code: number | null, stderr: string): string {
  const known = code === null ? undefined : FAILURES[code];
  const detail = stderr.trim().split("\n").slice(-3).join(" ").slice(0, 300);
  if (known !== undefined) {
    return detail === "" ? known : `${known}: ${detail}`;
  }
  return detail === "" ? `the host answered with exit code ${code ?? "none"}` : detail;
}

export function hostFailed(code: number | null, stderr: string): Failure {
  const text = failureText(code, stderr);
  return new Failure(text, exitReason("container", code, text));
}

const RESIZE_REASONS: Readonly<Record<number, "disk_refused" | "disk_in_use">> = {
  78: "disk_refused",
  79: "disk_in_use",
};

export function resizeRefused(code: number | null, stderr: string): HubError {
  const message = failureText(code, stderr);
  const own = code === null ? undefined : RESIZE_REASONS[code];
  const key = own ?? `container_${code ?? "none"}`;
  return key === "disk_refused" || key === "disk_in_use"
    ? refuse(key, {}, { message })
    : new HubError(
        "conflict",
        message,
        false,
        isReasonKey(key)
          ? { problem: key }
          : (exitOnly(message) ?? reasonDetail("incus_refused", { detail: message })),
      );
}

export function noteReason(note: string, name: string): ErrorDetail {
  if (note === reasonText("container_host_away", { name })) {
    return reasonDetail("container_host_away", { name });
  }
  const known = Object.entries(FAILURES).find(([, text]) => note.startsWith(text))?.[0];
  return exitReason("container", known === undefined ? null : Number(known), note);
}

export interface Provisioned {
  readonly address: string;
  readonly hostKey: string;
  readonly claude: boolean;
}

const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
const HOST_KEY = /^ssh-ed25519 ([A-Za-z0-9+/]+={0,2})(\s|$)/;

export function parseProvision(stdout: string): Provisioned | null {
  const lines = stdout.split("\n");
  const start = lines.lastIndexOf("apex");
  if (start === -1) {
    return null;
  }
  const address = (lines[start + 1] ?? "").trim();
  const octets = IPV4.exec(address);
  if (octets === null || octets.slice(1).some((part) => Number(part) > 255)) {
    return null;
  }
  const hostKey = HOST_KEY.exec((lines[start + 2] ?? "").trim())?.[1];
  if (hostKey === undefined) {
    return null;
  }
  return { address, hostKey, claude: (lines[start + 3] ?? "").trim() === "yes" };
}

export interface Isolated {
  readonly network: string;
  readonly pool: string;
  readonly driver: string;
}

const INCUS_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/;

export function parseIsolation(stdout: string): Isolated | null {
  const lines = stdout.split("\n");
  const start = lines.lastIndexOf("apex");
  if (start === -1) {
    return null;
  }
  const [network, pool, driver] = [1, 2, 3].map((offset) => (lines[start + offset] ?? "").trim());
  if (network === undefined || pool === undefined || driver === undefined) {
    return null;
  }
  if (
    !INCUS_NAME.test(network) ||
    !INCUS_NAME.test(pool) ||
    !(QUOTA_DRIVERS as readonly string[]).includes(driver)
  ) {
    return null;
  }
  return { network, pool, driver };
}

export function parseImage(stdout: string): string | null {
  const lines = stdout.split("\n");
  const start = lines.lastIndexOf("apex");
  if (start === -1) {
    return null;
  }
  const alias = (lines[start + 1] ?? "").trim();
  const state = (lines[start + 2] ?? "").trim();
  return INCUS_NAME.test(alias) && (state === "built" || state === "ready") ? alias : null;
}

export function isOwnContainer(name: string, hubId: string): boolean {
  return name.startsWith(`ah-${hubId}-`) && /^[a-z][a-z0-9-]{1,62}$/.test(name);
}
