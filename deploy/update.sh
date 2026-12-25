#!/usr/bin/env bash
set -euo pipefail

set_value() {
  if grep -q "^$1=" .env; then
    sed -i "s|^$1=.*|$1=$2|" .env
  else
    printf '%s=%s\n' "$1" "$2" >>.env
  fi
}

main() {
  cd "$(dirname "$0")/.."

  if [ "${1:-}" != --no-pull ]; then
    git pull --ff-only
  fi
  version=$(git rev-parse --short HEAD)
  image="apex-hub:$version"
  git archive --format=tar HEAD | docker buildx build --load --quiet --build-arg "APEX_HUB_BUILD=$version" -t "$image" -f deploy/Dockerfile -

  touch .env && chmod 600 .env
  before=$(sed -n 's/^APEX_HUB_IMAGE=//p' .env)
  set_value APEX_HUB_IMAGE "$image"
  set_value APEX_HUB_BUILD "$version"

  if ! grep -q '^COMPOSE_FILE=' .env; then
    set_value COMPOSE_FILE deploy/compose.example.yaml
  fi
  docker compose --env-file .env up -d --no-build --wait
  echo "running $image, before: ${before:-none}"
}

main "$@"
exit
