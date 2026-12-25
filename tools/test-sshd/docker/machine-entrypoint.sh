#!/bin/sh
set -eu
ssh-keygen -A >/dev/null
if [ -n "${AUTHORIZED_KEY:-}" ]; then
  printf '%s\n' "$AUTHORIZED_KEY" > /home/dev/.ssh/authorized_keys
  chown dev:dev /home/dev/.ssh/authorized_keys
  chmod 600 /home/dev/.ssh/authorized_keys
fi
printf 'MaxSessions %s\n' "${MAX_SESSIONS:-10}" > /etc/ssh/sshd_config.d/apex-test.conf
exec /usr/sbin/sshd -D -e
