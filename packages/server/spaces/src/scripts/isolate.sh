net=$1; acl=$2; prof=$3; cpus=$4; mem=$5; tries=${6:-10}
blocked="0.0.0.0/8 10.0.0.0/8 100.64.0.0/10 127.0.0.0/8 169.254.0.0/16 172.16.0.0/12 192.0.0.0/24 192.168.0.0/16 198.18.0.0/15 224.0.0.0/3"
command -v incus >/dev/null 2>&1 || exit 93
fail() { printf '%s\n' "$2" >&2; exit "$1"; }
kept() { incus profile get "$prof" "$1" </dev/null 2>/dev/null | sed -n 's/^\([0-9]\{1,\}\)\(GiB\)\{0,1\}$/\1/p'; }
if [ "$cpus" = keep ]; then cpus=$(kept limits.cpu); mem=$(kept limits.memory); fi
case "$cpus$mem" in *[!0-9]*) exit 84 ;; esac
pool=$(incus profile device get default root pool </dev/null 2>/dev/null)
[ -n "$pool" ] || exit 80
driver=$(incus storage show "$pool" </dev/null 2>/dev/null | sed -n 's/^driver: *//p')
case "$driver" in
  btrfs|zfs|lvm) ;;
  *) fail 81 "the storage pool $pool uses the ${driver:-unknown} driver" ;;
esac
if ! incus network acl show "$acl" </dev/null >/dev/null 2>&1; then
  err=$(incus network acl create "$acl" </dev/null 2>&1 >/dev/null) || fail 82 "$err"
fi
if ! incus network show "$net" </dev/null >/dev/null 2>&1; then
  err=$(incus network create "$net" ipv4.address=auto ipv4.nat=true ipv6.address=none </dev/null 2>&1 >/dev/null) || fail 83 "$err"
fi
err=$(incus network set "$net" ipv4.nat=true ipv6.address=none </dev/null 2>&1 >/dev/null) || fail 83 "$err"
[ "$(cat "/proc/sys/net/ipv6/conf/$net/disable_ipv6" 2>/dev/null || echo 1)" = 1 ] || fail 83 "the container network still speaks IPv6"
gw=$(incus network get "$net" ipv4.address </dev/null 2>/dev/null | cut -d / -f 1)
[ -n "$gw" ] || exit 83
rules=$(
  printf 'description: apex-hub container isolation\negress:\n'
  for d in $blocked $(ip -4 -o addr show scope global 2>/dev/null | awk '{print $4}' | cut -d / -f 1 | sed 's|$|/32|'); do
    printf -- '- action: reject\n  destination: %s\n  state: enabled\n' "$d"
  done
  printf -- '- action: reject\n  protocol: tcp\n  destination_port: "25"\n  state: enabled\n'
  printf 'ingress:\n- action: allow\n  source: %s/32\n  state: enabled\n' "$gw"
)
err=$(printf '%s\n' "$rules" | incus network acl edit "$acl" 2>&1 >/dev/null) || fail 82 "$err"
err=$(incus network set "$net" security.acls="$acl" security.acls.default.egress.action=allow security.acls.default.ingress.action=reject </dev/null 2>&1 >/dev/null) || fail 82 "$err"
if ! incus profile show "$prof" </dev/null >/dev/null 2>&1; then
  err=$(incus profile create "$prof" </dev/null 2>&1 >/dev/null) || fail 84 "$err"
fi
wanted=$(
  printf 'config:\n'
  [ -z "$cpus" ] || printf '  limits.cpu: "%s"\n' "$cpus"
  [ -z "$mem" ] || printf '  limits.memory: %sGiB\n' "$mem"
  printf '  security.nesting: "true"\n  security.syscalls.deny: |-\n'
  for request in 1342215182 1342215192 1342215169 1342215191; do
    printf '    ioctl errno 1 [1,%s,SCMP_CMP_MASKED_EQ,4294967295]\n' "$request"
  done
  printf 'description: apex-hub containers\ndevices:\n'
  printf '  eth0:\n    name: eth0\n    network: %s\n    security.ipv4_filtering: "true"\n    security.mac_filtering: "true"\n    security.port_isolation: "true"\n    type: nic\n' "$net"
  printf '  root:\n    path: /\n    pool: %s\n    type: disk\n' "$pool"
)
put() { printf '%s\n' "$1" | incus profile edit "$prof" 2>&1 >/dev/null; }
before=$(incus profile show "$prof" </dev/null 2>/dev/null | sed '/^name:/,$d')
if [ "$before" != "$wanted" ]; then
  i=0
  until err=$(put "$wanted"); do
    put "$before" >/dev/null
    i=$((i + 1))
    case $err in *'profile change still saved'*) ;; *) fail 84 "$err" ;; esac
    [ $i -lt "$tries" ] || fail 84 "$err"
    sleep 2
  done
fi
printf 'apex\n%s\n%s\n%s\n' "$net" "$pool" "$driver"
