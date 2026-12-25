c=$1; prof=$2; net=$3; image=$4
command -v incus >/dev/null 2>&1 || exit 93
incus delete -f "$c" </dev/null >/dev/null 2>&1
gone() { incus delete -f "$c" </dev/null >/dev/null 2>&1; exit "$1"; }
err=$(incus launch "$image" "$c" -q -p "$prof" -d root,size=4GiB </dev/null 2>&1 >/dev/null) || { printf '%s\n' "$err" >&2; gone 95; }
ip=
i=0
while [ $i -lt 90 ]; do
  ip=$(incus list "^$c\$" -c 4 -f csv </dev/null 2>/dev/null | grep -o '[0-9.]* (eth0)' | head -n 1 | cut -d ' ' -f 1)
  [ -n "$ip" ] && break
  i=$((i + 1)); sleep 1
done
[ -n "$ip" ] || gone 96
printf 'apex\n'
i=0
v=no
while [ $i -lt 15 ]; do
  incus exec "$c" -- timeout 5 bash -c 'getent hosts deb.debian.org >/dev/null 2>&1 && exec 3<>/dev/tcp/deb.debian.org/80' </dev/null >/dev/null 2>&1 && { v=yes; break; }
  i=$((i + 1)); sleep 2
done
printf 'internet %s\n' $v
if incus exec "$c" -- timeout 10 bash -c 'exec 3<>/dev/tcp/deb.debian.org/443' </dev/null >/dev/null 2>&1; then printf 'https yes\n'; else printf 'https no\n'; fi
gw=$(incus network get "$net" ipv4.address </dev/null 2>/dev/null | cut -d / -f 1)
for t in $({ printf '%s\n' "$gw"; ip -4 -o addr show scope global 2>/dev/null | awk '{print $4}' | cut -d / -f 1; } | sort -u); do
  if incus exec "$c" -- timeout 4 bash -c "exec 3<>/dev/tcp/$t/22" </dev/null >/dev/null 2>&1; then printf 'closed %s no\n' "$t"; else printf 'closed %s yes\n' "$t"; fi
done
incus delete -f "$c" </dev/null >/dev/null 2>&1
printf 'end\n'
