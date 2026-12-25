hub=$1
dir=/var/lib/apex-hub/$hub
. /etc/os-release 2>/dev/null
printf 'apex\n'
printf 'system=%s\n' "${PRETTY_NAME:-unknown}"
printf 'os=%s %s\n' "${ID:-unknown}" "${VERSION_ID:-unknown}"
printf 'arch=%s\n' "$(dpkg --print-architecture 2>/dev/null || uname -m)"
printf 'kernel=%s\n' "$(uname -r)"
printf 'init=%s\n' "$(ps -p 1 -o comm= 2>/dev/null)"
printf 'cgroup=%s\n' "$(stat -fc %T /sys/fs/cgroup 2>/dev/null)"
v=$(systemd-detect-virt --container 2>/dev/null); printf 'container=%s\n' "${v:-none}"
v=no; { [ -d /etc/pve ] || command -v pveversion >/dev/null 2>&1; } && v=yes; printf 'proxmox=%s\n' $v
v=no; { command -v lxd >/dev/null 2>&1 || [ -e /var/snap/lxd ] || [ -e /var/lib/lxd ]; } && v=yes; printf 'lxd=%s\n' $v
v=; command -v incus >/dev/null 2>&1 && { v=$(dpkg-query -W -f='${Version}' incus-client 2>/dev/null); [ -n "$v" ] || v=unknown; }
printf 'incus=%s\n' "$v"
v=no; grep -qxF 'begin incus' "$dir/manifest" 2>/dev/null && v=yes; printf 'byhub=%s\n' $v
v=no; { command -v dockerd >/dev/null 2>&1 || systemctl is-active -q docker 2>/dev/null; } && v=yes; printf 'docker=%s\n' $v
v=; for s in ufw firewalld; do systemctl is-active -q "$s" 2>/dev/null && v="$v $s"; done; printf 'firewall=%s\n' "${v# }"
printf 'free=%s\n' "$(df -B1 --output=avail /var/lib 2>/dev/null | tail -n 1 | tr -d ' ')"
v=no; id apex-incus >/dev/null 2>&1 && v=yes; printf 'user=%s\n' $v
printf 'admins=%s\n' "$(getent group incus-admin 2>/dev/null | cut -d : -f 4)"
v=no; [ "$(id -u)" = 0 ] && v=yes; printf 'root=%s\n' $v
v=no; [ "$(id -u)" = 0 ] || { sudo -n true </dev/null >/dev/null 2>&1 && v=yes; }; printf 'sudo=%s\n' $v
v=unknown; command -v curl >/dev/null 2>&1 && { v=no; curl -fsS -o /dev/null --max-time 10 https://pkgs.zabbly.com/key.asc </dev/null 2>/dev/null && v=yes; }; printf 'internet=%s\n' $v
v=; systemctl is-active -q apex-hub-prepare 2>/dev/null && { v=$(sed -n 's/^== task \([a-z]*\)$/\1/p' "$dir/log" 2>/dev/null | head -n 1); v=${v:-prepare}; }
printf 'running=%s\n' "$v"
printf 'manifest=%s\n' "$(paste -sd ',' "$dir/manifest" 2>/dev/null)"
