key=$1; size=$2
track() { installed | comm -13 "$dir/before" - > "$dir/packages"; }
case $key in "ssh-ed25519 "*) ;; *) stop 60 "the hub key is not valid" ;; esac
case $size in ''|*[!0-9]*) stop 60 "the size is not valid" ;; esac
step check
. /etc/os-release
[ "$ID" = debian ] && [ "${VERSION_ID%%.*}" = 13 ] || stop 61 "only Debian 13 is supported; this is ${PRETTY_NAME:-unknown}"
if [ -d /etc/pve ] || command -v pveversion >/dev/null 2>&1; then stop 62 "this is a Proxmox host"; fi
arch=$(dpkg --print-architecture </dev/null)
case $arch in amd64|arm64) ;; *) stop 63 "the $arch architecture is not supported" ;; esac
[ "$(ps -p 1 -o comm= 2>/dev/null)" = systemd ] || stop 64 "systemd does not run this machine"
[ "$(stat -fc %T /sys/fs/cgroup 2>/dev/null)" = cgroup2fs ] || stop 64 "this machine does not use cgroup v2"
virt=$(systemd-detect-virt --container 2>/dev/null)
case ${virt:-none} in none) ;; *) stop 68 "this machine is itself a container ($virt)" ;; esac
if command -v lxd >/dev/null 2>&1 || [ -e /var/snap/lxd ] || [ -e /var/lib/lxd ]; then stop 65 "LXD is installed"; fi
if command -v incus >/dev/null 2>&1 && ! noted "begin incus"; then stop 66 "Incus is already installed, and not by this hub"; fi
for s in ufw firewalld; do
  if systemctl is-active -q "$s" 2>/dev/null; then stop 67 "$s is active"; fi
done
[ -f "$dir/before" ] || installed > "$dir/before"
if ! noted incus; then
  step source
  [ -e /var/lib/incus ] || note "dir /var/lib/incus"
  note "begin incus"
  need=
  command -v curl >/dev/null 2>&1 || need="$need curl"
  command -v gpg >/dev/null 2>&1 || need="$need gpg"
  if [ -n "$need" ]; then
    apt_ update || stop 70 "apt-get update failed (see $dir/apt.log)"
    apt_ install -y --no-install-recommends $need || stop 70 "could not install$need (see $dir/apt.log)"
    track
  fi
  tmp=$(mktemp -d)
  curl -fsSL --max-time 60 https://pkgs.zabbly.com/key.asc -o "$tmp/key.asc" </dev/null || { rm -rf "$tmp"; stop 71 "could not download the Incus package key"; }
  got=$(fingerprint "$tmp" "$tmp/key.asc")
  [ "$got" = "$fpr" ] || { rm -rf "$tmp"; stop 72 "the Incus package key file has the fingerprint ${got:-none}, not only $fpr"; }
  if [ -f "$keyfile" ]; then
    [ "$(fingerprint "$tmp" "$keyfile")" = "$fpr" ] || { rm -rf "$tmp"; stop 73 "$keyfile already holds another key"; }
  else
    install -D -m 644 "$tmp/key.asc" "$keyfile" && note "file $keyfile"
  fi
  printf 'Enabled: yes\nTypes: deb\nURIs: https://pkgs.zabbly.com/incus/stable\nSuites: %s\nComponents: main\nArchitectures: %s\nSigned-By: %s\n' "$VERSION_CODENAME" "$arch" "$keyfile" > "$tmp/sources"
  if [ -f "$sources" ]; then
    sed '/^[[:space:]]*$/d' "$sources" | cmp -s - "$tmp/sources" || { rm -rf "$tmp"; stop 73 "$sources already exists with other settings"; }
  else
    install -m 644 "$tmp/sources" "$sources" && note "file $sources"
  fi
  rm -rf "$tmp"
  step incus
  dpkg --configure -a </dev/null >>"$dir/apt.log" 2>&1
  apt_ update || stop 74 "apt-get update failed (see $dir/apt.log)"
  apt_ install -y incus-base || { track; stop 74 "could not install Incus (see $dir/apt.log)"; }
  track
  note incus
fi
if ! command -v btrfs >/dev/null 2>&1; then
  apt_ install -y btrfs-progs || { apt_ update && apt_ install -y btrfs-progs; } || stop 74 "could not install btrfs-progs (see $dir/apt.log)"
  track
fi
apt-mark hold $held </dev/null >/dev/null 2>&1 && note hold
start_at_boot
step storage
incus admin waitready --timeout=120 </dev/null >/dev/null 2>&1 || stop 75 "the Incus service did not start"
pool=$(incus profile device get default root pool </dev/null 2>/dev/null)
if [ -z "$pool" ]; then
  if ! incus storage show apex-hub </dev/null >/dev/null 2>&1; then
    [ "$size" -ge 10 ] || stop 76 "choose at least 10 GB for containers"
    free=$(df -B1 --output=avail /var/lib/incus 2>/dev/null | tail -n 1 | tr -d ' ')
    [ $((size * 1073741824 + 2147483648)) -le "${free:-0}" ] || stop 77 "the disk has room for less than $size GB and 2 GB spare"
    err=$(incus storage create apex-hub btrfs size="${size}GiB" </dev/null 2>&1 >/dev/null) || stop 76 "Incus could not make the storage pool: $err"
    note "pool apex-hub"
  fi
  err=$(incus profile device add default root disk path=/ pool=apex-hub </dev/null 2>&1 >/dev/null) || stop 76 "Incus could not use the storage pool: $err"
  note "profile root"
  pool=apex-hub
fi
driver=$(incus storage show "$pool" </dev/null 2>/dev/null | sed -n 's/^driver: *//p')
case $driver in
  btrfs|zfs|lvm) ;;
  *) stop 78 "the storage pool $pool uses ${driver:-an unknown driver}, which cannot limit disk size" ;;
esac
step user
if ! id "$user" >/dev/null 2>&1; then
  useradd -m -s /bin/bash "$user" || stop 79 "could not make the user $user"
  usermod -p '*' "$user"
  note "user $user"
fi
usermod -aG incus-admin "$user" || stop 79 "could not add $user to incus-admin"
home=$(getent passwd "$user" | cut -d : -f 6)
install -d -m 700 -o "$user" -g "$user" "$home/.ssh" || stop 79 "could not set up $home/.ssh"
ak=$home/.ssh/authorized_keys
[ -f "$ak" ] || install -m 600 -o "$user" -g "$user" /dev/null "$ak"
grep -qxF "$key" "$ak" || printf '%s\n' "$key" >> "$ak" || stop 79 "could not add the hub key for $user"
others=$(getent group incus-admin | cut -d : -f 4 | tr ',' '\n' | grep -vx "$user" | paste -sd ' ')
[ -z "$others" ] || printf '.. also in incus-admin: %s\n' "$others"
step docker
cat > "$dir/docker-net" <<NET
#!/bin/sh
command -v iptables >/dev/null 2>&1 || exit 0
rule() { iptables -w 30 "\$@" 2>/dev/null; }
rule -n -L DOCKER-USER >/dev/null || exit 0
case \$1 in
  add)
    rule -C DOCKER-USER -o $net -m conntrack --ctstate RELATED,ESTABLISHED -j ACCEPT || rule -I DOCKER-USER -o $net -m conntrack --ctstate RELATED,ESTABLISHED -j ACCEPT
    rule -C DOCKER-USER -i $net -j ACCEPT || rule -I DOCKER-USER -i $net -j ACCEPT
    ;;
  remove)
    rule -D DOCKER-USER -i $net -j ACCEPT
    rule -D DOCKER-USER -o $net -m conntrack --ctstate RELATED,ESTABLISHED -j ACCEPT
    exit 0
    ;;
esac
NET
printf '[Unit]\nDescription=apex-hub: let the container network through the firewall of Docker\nAfter=docker.service\nPartOf=docker.service\n\n[Service]\nType=oneshot\nRemainAfterExit=yes\nExecStart=/bin/sh %s/docker-net add\nExecStop=/bin/sh %s/docker-net remove\n\n[Install]\nWantedBy=docker.service\n' "$dir" "$dir" > "/etc/systemd/system/$unit" || stop 69 "could not write the Docker network unit"
note docker
systemctl daemon-reload </dev/null
systemctl enable -q "$unit" </dev/null >/dev/null 2>&1 || stop 69 "could not enable the Docker network unit"
if systemctl is-active -q docker 2>/dev/null; then
  systemctl restart "$unit" </dev/null || stop 69 "could not let the container network through the firewall of Docker"
fi
step done
printf 'apex\nok\n'
