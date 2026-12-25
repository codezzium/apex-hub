command -v incus >/dev/null 2>&1 || exit 93
printf 'apex\n'
timeout 60 incus query '/1.0/instances?recursion=1' </dev/null 2>/dev/null || exit 92
