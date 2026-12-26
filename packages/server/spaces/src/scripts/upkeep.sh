hub=$1
setting() { apt-config shell v "$1" 2>/dev/null | sed -n "s/^v='\(.*\)'\$/\1/p" | head -n 1; }
printf 'apex\n'
printf 'running=%s\n' "$(uname -r)"
printf 'kernels=%s\n' "$(ls /boot 2>/dev/null | sed -n 's/^vmlinuz-//p' | tail -n 30 | paste -sd ' ')"
v=no; [ -e /run/reboot-required ] && v=yes; printf 'reboot=%s\n' $v
if command -v apt-config >/dev/null 2>&1; then
  printf 'auto=%s,%s,%s,%s\n' "$(dpkg-query -W -f='${db:Status-Status}' unattended-upgrades 2>/dev/null)" "$(setting APT::Periodic::Enable)" "$(setting APT::Periodic::Unattended-Upgrade)" "$(systemctl is-enabled apt-daily-upgrade.timer 2>/dev/null)"
fi
have=
for p in incus-base incus; do
  have=$(dpkg-query -W -f='${db:Status-Status} ${Version}' "$p" 2>/dev/null)
  case $have in 'installed '*) have=${have#installed }; break ;; esac
  have=
done
if [ -n "$have" ]; then
  printf 'installed=%s\n' "$have"
  v=no; grep -qxF incus "/var/lib/apex-hub/$hub/manifest" 2>/dev/null && v=yes; printf 'byhub=%s\n' $v
  v=no; apt-mark showhold 2>/dev/null | grep -qxF "$p" && v=yes; printf 'held=%s\n' $v
  if grep -qs 'pkgs.zabbly.com/incus/stable' /etc/apt/sources.list.d/* /etc/apt/sources.list; then
    . /etc/os-release
    offered=$(curl -fsS --max-time 20 "https://pkgs.zabbly.com/incus/stable/dists/$VERSION_CODENAME/main/binary-$(dpkg --print-architecture)/Packages.gz" </dev/null 2>/dev/null | gunzip -c 2>/dev/null | head -c 1000000 | awk -v p="$p" '/^Package: /{n = $2} /^Version: /{if (n == p) print $2}' | head -n 50)
  else
    offered=$(apt-cache policy "$p" 2>/dev/null | sed -n 's/^  Candidate: //p')
  fi
  newest=
  for v in $offered; do
    if [ -z "$newest" ] || dpkg --compare-versions "$v" gt "$newest" 2>/dev/null; then newest=$v; fi
  done
  printf 'newest=%s\n' "$newest"
  v=no; [ -n "$newest" ] && dpkg --compare-versions "$newest" gt "$have" 2>/dev/null && v=yes; printf 'newer=%s\n' $v
fi
case " $(id -nG) " in *" incus-admin "*) timeout 20 incus admin sql global .sync </dev/null >/dev/null 2>&1 && sync ;; esac
printf 'end=1\n'
