d=$1; task=$2; shift 2
unit=apex-hub-prepare
case $d in /var/lib/apex-hub/*) ;; *) exit 60 ;; esac
case $task in prepare|update|undo) ;; *) exit 60 ;; esac
if systemctl is-active -q "$unit" 2>/dev/null; then cat >/dev/null; printf 'apex\nattached\n'; exit 0; fi
umask 022
mkdir -p "$d" && chmod 755 /var/lib/apex-hub "$d" || exit 60
cat > "$d/$task.new" && chmod 700 "$d/$task.new" && mv "$d/$task.new" "$d/$task.sh" || exit 60
rm -f "$d/exit" "$d/log"
systemd-run --unit="$unit" --collect --quiet --description="apex-hub $task" /bin/sh "$d/$task.sh" run "$@" </dev/null >/dev/null 2>&1 || exit 59
printf 'apex\nstarted\n'
