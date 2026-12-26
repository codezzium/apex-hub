target=$1
version() { dpkg-query -W -f='${Version}' incus-base 2>/dev/null; }
case $target in ''|*[!A-Za-z0-9.:~+-]*) stop 60 "the version is not valid" ;; esac
step check
noted incus || stop 57 "this hub did not install Incus on this machine"
dpkg --configure -a </dev/null >>"$dir/apt.log" 2>&1
now=$(version)
[ -n "$now" ] || stop 57 "Incus is not installed any more"
if [ "$now" != "$target" ]; then
  dpkg --compare-versions "$target" gt "$now" </dev/null || stop 54 "Incus $now is newer than $target, and Incus cannot go back to an older version"
  timeout 90 incus admin waitready --timeout=60 </dev/null >/dev/null 2>&1 || stop 75 "the Incus service does not answer; look at it first (journalctl -u incus)"
  step source
  if [ -f "$keyfile" ] && command -v gpg >/dev/null 2>&1; then
    tmp=$(mktemp -d)
    got=$(fingerprint "$tmp" "$keyfile")
    rm -rf "$tmp"
    [ "$got" = "$fpr" ] || stop 73 "$keyfile holds the fingerprint ${got:-none}, not only $fpr"
  fi
  apt_ update -o Dir::Etc::sourcelist="$sources" -o Dir::Etc::sourceparts=- -o APT::Get::List-Cleanup=0 || stop 74 "apt-get update failed (see $dir/apt.log)"
  apt-cache madison incus-base </dev/null 2>/dev/null | awk '{print $3}' | grep -qxF "$target" || stop 53 "Incus $target is not offered any more; check again"
  step package
  trap 'apt-mark hold $held </dev/null >/dev/null 2>&1' EXIT
  apt_ install -y --allow-change-held-packages "incus-base=$target" "incus-client=$target" || stop 74 "could not install Incus $target (see $dir/apt.log)"
fi
step service
timeout 330 incus admin waitready --timeout=300 </dev/null >/dev/null 2>&1 || stop 75 "the Incus service did not come back after the update (journalctl -u incus)"
[ "$(version)" = "$target" ] || stop 74 "Incus $target did not get installed (see $dir/apt.log)"
apt-mark hold $held </dev/null >/dev/null 2>&1 && note hold
start_at_boot
step done
printf 'apex\nok\n'
