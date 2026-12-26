step check
[ -s "$manifest" ] || stop 57 "this hub set nothing up on this machine"
if noted incus && command -v incus >/dev/null 2>&1; then
  timeout 90 incus admin waitready --timeout=60 </dev/null >/dev/null 2>&1 || stop 75 "the Incus service does not answer; look at it first (journalctl -u incus)"
  all=$(timeout 60 incus list --all-projects -c n -f csv </dev/null 2>/dev/null) || stop 75 "Incus could not list the containers; look at it first (journalctl -u incus)"
  left=$(printf '%s\n' "$all" | sed '/^$/d' | grep -vxF "ah-$hub-selftest" | grep -vxF "ah-$hub-imagebuild" | paste -sd ' ')
  [ -z "$left" ] || stop 56 "containers still live here: $left"
  step objects
  for c in selftest imagebuild; do incus delete -f "ah-$hub-$c" </dev/null >/dev/null 2>&1; done
  for f in $(incus image list -c f -f csv </dev/null 2>/dev/null); do incus image delete "$f" </dev/null >/dev/null 2>&1; done
  if noted "profile root"; then incus profile device remove default root </dev/null >/dev/null 2>&1; fi
  incus profile delete "ah-$hub" </dev/null >/dev/null 2>&1
  incus network delete "$net" </dev/null >/dev/null 2>&1
  incus network acl delete "ah-$hub-isolation" </dev/null >/dev/null 2>&1
  if noted "pool apex-hub" && incus storage show apex-hub </dev/null >/dev/null 2>&1; then
    err=$(incus storage delete apex-hub </dev/null 2>&1 >/dev/null) || stop 76 "Incus could not delete the room for containers: $err"
  fi
fi
step docker
if noted docker; then
  systemctl disable --now -q "$unit" </dev/null >/dev/null 2>&1
  rm -f "/etc/systemd/system/$unit"
  systemctl daemon-reload </dev/null
fi
step user
if noted "user $user" && id "$user" >/dev/null 2>&1; then
  uid=$(id -u "$user")
  loginctl terminate-user "$user" </dev/null >/dev/null 2>&1
  pkill -KILL -u "$user"
  sleep 1
  userdel -r "$user" </dev/null >/dev/null 2>&1
  ! id "$user" >/dev/null 2>&1 || stop 79 "could not remove the user $user"
  systemctl reset-failed "user@$uid.service" "user-runtime-dir@$uid.service" </dev/null >/dev/null 2>&1
fi
step packages
if noted boot; then
  rm -f "$boot"
  systemctl daemon-reload </dev/null
fi
apt-mark unhold $held </dev/null >/dev/null 2>&1
if noted "begin incus" && [ -s "$dir/packages" ]; then
  would() { apt-get -s -o APT::AutoRemove::SuggestsImportant=false "$@" </dev/null 2>/dev/null | sed -n 's/^Purg \([^ :]*\).*/\1/p' | sort -u; }
  safe() {
    extra=$(would purge "$@" | comm -23 - "$dir/packages" | paste -sd ' ')
    [ -z "$extra" ] || stop 55 "removing $1 would also remove $extra"
  }
  ours=$(installed | comm -12 - "$dir/packages")
  if [ -n "$ours" ]; then
    asked=$(printf '%s\n' "$ours" | grep -xE 'incus|incus-base|incus-client|incus-extra|btrfs-progs|curl|gpg' | paste -sd ' ')
    [ -z "$asked" ] || apt-mark auto $asked </dev/null >/dev/null 2>&1
    present=$(printf '%s\n' "$ours" | grep -xE 'incus|incus-base|incus-client|incus-extra' | paste -sd ' ')
    if [ -n "$present" ]; then
      safe $present
      apt_ purge -y $present || stop 74 "could not remove Incus (see $dir/apt.log)"
      systemctl reset-failed 'incus*' </dev/null >/dev/null 2>&1
      nft list tables </dev/null 2>/dev/null | awk '$3 == "incus" {print $2}' | while read -r family; do nft delete table "$family" incus </dev/null >/dev/null 2>&1; done
    fi
    rest=$(would autoremove --purge | comm -12 - "$dir/packages" | paste -sd ' ')
    if [ -n "$rest" ]; then
      safe $rest
      apt_ purge -y $rest || stop 74 "could not remove the packages Incus needed (see $dir/apt.log)"
    fi
  fi
fi
if noted "dir /var/lib/incus" && ! command -v incus >/dev/null 2>&1; then
  grep -o ' /var/lib/incus[^ ]*' /proc/mounts | sort -r | while read -r m; do umount -l "$m" </dev/null >/dev/null 2>&1; done
  grep -q ' /var/lib/incus' /proc/mounts || rm -rf --one-file-system /var/lib/incus /var/log/incus /var/cache/incus
fi
step source
sed -n 's/^file //p' "$manifest" | while read -r f; do rm -f -- "$f"; done
apt_ update
rm -f "$manifest" "$dir/before" "$dir/packages" "$dir/docker-net" "$dir/apt.log" "$dir/prepare.sh" "$dir/update.sh"
step done
printf 'apex\nok\n'
