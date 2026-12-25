printf 'apex\n'
for name in "$@"; do
  power=plain
  if [ "$(id -u "$name" 2>/dev/null)" = 0 ]; then power=strong; fi
  case " $(id -nG "$name" 2>/dev/null) " in *" incus-admin "*|*" lxd "*|*" docker "*|*" disk "*|*" libvirt "*) power=strong ;; esac
  printf '%s %s\n' "$power" "$name"
done
