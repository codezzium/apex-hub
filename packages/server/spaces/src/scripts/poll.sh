d=$1
printf 'apex\n'
if [ -f "$d/exit" ]; then printf 'exit %s\n' "$(cat "$d/exit")"
elif systemctl is-active -q apex-hub-prepare 2>/dev/null; then printf 'running\n'
else printf 'lost\n'; fi
tail -n 200 "$d/log" 2>/dev/null
