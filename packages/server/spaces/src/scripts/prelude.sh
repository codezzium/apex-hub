mode=$1; hub=$2; shift 2
dir=/var/lib/apex-hub/$hub
manifest=$dir/manifest
user=apex-incus
held="incus-base incus-client"
keyfile=/etc/apt/keyrings/zabbly.asc
sources=/etc/apt/sources.list.d/zabbly-incus-stable.sources
unit=apex-hub-docker-net.service
boot=/etc/systemd/system/multi-user.target.wants/incus.service
fpr=4EFC590696CB15B87C73A3AD82CC8797C838DCFD
fingerprint() { GNUPGHOME=$1 gpg --batch --show-keys --with-colons "$2" </dev/null 2>/dev/null | awk -F: '/^pub:/{n++} /^fpr:/ && f == "" {f = $10} END {if (n == 1) print f; else if (n > 1) print "of more than one key"}'; }
export DEBIAN_FRONTEND=noninteractive LC_ALL=C
step() { printf '== %s\n' "$1"; }
stop() { printf '!! %s\n' "$2"; exit "$1"; }
noted() { grep -qxF "$1" "$manifest" 2>/dev/null; }
note() { noted "$1" || printf '%s\n' "$1" >> "$manifest"; }
apt_() { apt-get -o DPkg::Lock::Timeout=600 -q "$@" </dev/null >>"$dir/apt.log" 2>&1; }
start_at_boot() { [ -L "$boot" ] || { note boot; systemctl add-wants multi-user.target incus.service </dev/null >/dev/null 2>&1; }; }
installed() { dpkg-query -W -f='${Package} ${db:Status-Status}\n' 2>/dev/null | awk '$2 == "installed" {print $1}' | sort -u; }
case $hub in ''|*[!a-z0-9]*) stop 60 "the hub id is not valid" ;; esac
[ "$(id -u)" = 0 ] || stop 60 "run this as root"
mkdir -p "$dir" && chmod 755 /var/lib/apex-hub "$dir" || stop 60 "cannot write $dir"
if [ "$mode" = run ]; then
  rm -f "$dir/exit"
  sh "$0" apply "$hub" "$@" > "$dir/log" 2>&1
  printf '%s\n' "$?" > "$dir/exit"
  exit 0
fi
[ "$mode" = apply ] || stop 60 "unknown mode $mode"
(umask 077; : >> "$dir/lock") && chmod 600 "$dir/lock" || stop 60 "cannot write $dir/lock"
exec 8>"$dir/lock"
flock -n 8 || stop 58 "another job of this hub is still running on this machine"
net=ah$(printf '%.8s' "$hub")
printf '== task %s\n' "$task"
