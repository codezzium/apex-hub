set -e
mkdir -p /data/ssh
cat >/data/ssh/config <<'C'
Host m1
  HostName 127.0.0.1
  User dev

Host *
  IdentityFile /data/ssh/id_ed25519
  IdentitiesOnly yes
  BatchMode yes
C
pin() { ssh-keygen -lf "/etc/ssh/ssh_host_$1_key.pub" | grep -o 'SHA256:[^ ]*'; }
printf '{"configPath":"/data/ssh/config","identityFile":"/data/ssh/id_ed25519","marker":"/tmp/lab-ran","pins":{"127.0.0.1:22":[{"type":"ssh-ed25519","fingerprint":"%s"},{"type":"ecdsa-sha2-nistp256","fingerprint":"%s"},{"type":"ssh-rsa","fingerprint":"%s"}]}}' "$(pin ed25519)" "$(pin ecdsa)" "$(pin rsa)" >/data/ssh/env.json
