#!/usr/bin/env bash
set -euo pipefail

module_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
cd "$module_dir"
seed=${1:-minecraft-server-files/Integrated_Boogaloo-1.3.4_server_pack}
umask 077
mkdir -p .runtime/kube

if [[ ! -d .runtime/minecraft ]]; then
  if [[ ! -r "$seed/world/level.dat" ]]; then
    printf 'Minecraft world missing from %s\n' "$seed" >&2
    exit 1
  fi
  if [[ ! -r "$seed/libraries/net/neoforged/neoforge/21.1.267/unix_args.txt" ]] ||
    ! grep -Eq $'^eula=true\r?$' "$seed/eula.txt"; then
    printf 'The setup needs the prepared Integrated Boogaloo pack with an accepted EULA.\n' >&2
    exit 1
  fi
  work=$(mktemp -d .runtime/seed.XXXXXX)
  trap 'rm -rf -- "$work"' EXIT
  cp -a --reflink=auto -- "$seed" "$work/data"
  mv -T -- "$work/data" .runtime/minecraft
fi

if [[ ! -f .env ]]; then
  printf 'GAME_GUEST_PASSWORD=%s\nGAME_ADMIN_PASSWORD=%s\n' "$(openssl rand -hex 12)" "$(openssl rand -hex 12)" > .env
fi
if ! grep -q '^GAME_UID=' .env; then printf '\nGAME_UID=%s\n' "$(id -u)" >> .env; fi
if ! grep -q '^GAME_GID=' .env; then printf '\nGAME_GID=%s\n' "$(id -g)" >> .env; fi
if ! grep -Eq '^GAME_GUEST_PASSWORD=.+' .env || ! grep -Eq '^GAME_ADMIN_PASSWORD=.+' .env; then
  printf 'Set GAME_GUEST_PASSWORD and GAME_ADMIN_PASSWORD in .env before setup.\n' >&2
  exit 1
fi
chmod 600 .env

docker network inspect rydberg-net >/dev/null 2>&1 || docker network create rydberg-net >/dev/null
docker volume inspect rydberg-cluster-data-game >/dev/null 2>&1 || docker volume create rydberg-cluster-data-game >/dev/null

compose=(docker compose)
if [[ -f ../../bin/rydberg && -f ../../modules.list ]] && grep -q '^game ' ../../modules.list; then
  if [[ -f ../../docker-compose.generated.yml ]] && grep -q 'apps/game/docker-compose.yml' ../../docker-compose.generated.yml; then
    compose=(docker compose -f ../../docker-compose.generated.yml)
  else
    ../../bin/rydberg up cluster-game
    compose=(docker compose -f ../../docker-compose.generated.yml)
  fi
fi
"${compose[@]}" --profile game up -d cluster-game

kube() { docker exec -i rydberg-cluster-game k0s kubectl "$@"; }
for attempt in {1..30}; do
  if kube get --raw /readyz >/dev/null 2>&1; then break; fi
  sleep 2
done
kube get --raw /readyz >/dev/null
kube wait --for=create node/cluster-game --timeout=90s
kube wait --for=condition=Ready node/cluster-game --timeout=180s
kube apply -f - < deploy/access.yml
if [[ -z $(kube -n rydberg-game get statefulset minecraft --ignore-not-found -o name) ]]; then
  sed -e "s/@GAME_UID@/$(id -u)/g" -e "s/@GAME_GID@/$(id -g)/g" deploy/minecraft.yml | kube create -f -
fi

secret() { kube -n rydberg-game get secret game-controller -o "jsonpath={.data.$1}" | base64 -d; }
for attempt in {1..15}; do
  secret token > .runtime/kube/token.new
  if [[ -s .runtime/kube/token.new ]]; then break; fi
  sleep 1
done
secret 'ca\.crt' > .runtime/kube/ca.crt.new
test -s .runtime/kube/token.new && test -s .runtime/kube/ca.crt.new || exit 1
mv .runtime/kube/token.new .runtime/kube/token
mv .runtime/kube/ca.crt.new .runtime/kube/ca.crt

"${compose[@]}" --profile game up -d --build web-game
