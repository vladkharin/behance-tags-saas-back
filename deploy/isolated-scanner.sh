#!/bin/sh
# Run on the Docker host. Stdin is trusted read-only Node code for the isolated scanner.
set -eu
exec 8>/home/vladkharin/.beranked-build.lock
flock -w 40 8
exec 7>/run/lock/beranked-isolated-scanner.lock
flock -w 15 7
image=$(docker inspect -f "{{.Image}}" behance_api)
for var in PROXY_HOST PROXY_PORT PROXY_USERNAME PROXY_PASSWORD; do
  value=$(docker inspect -f "{{range .Config.Env}}{{println .}}{{end}}" behance_api | sed -n "s/^$var=//p")
  export "$var=$value"
done
test -n "$PROXY_HOST" && test -n "$PROXY_PORT" || exit 32
log=$(mktemp)
trap 'rm -f "$log"' EXIT
lease=$(docker exec behance_api node scripts/scanner-window.cjs reserve)
test -n "$lease" || exit 33
rc=0
docker run --rm -i --init --cgroup-parent=background.slice \
  --memory=544m --memory-swap=640m --cpus=0.75 --pids-limit=256 --ulimit core=0:0 \
  --tmpfs /tmp:rw,nosuid,nodev,size=256m --cap-drop=ALL --security-opt=no-new-privileges \
  -e PROXY_HOST -e PROXY_PORT -e PROXY_USERNAME -e PROXY_PASSWORD "$image" \
  timeout -k 8 155 node - 2>"$log" || rc=$?
cat "$log" >&2
docker exec -i behance_api node scripts/scanner-window.cjs finish "$lease" <"$log"
exit "$rc"
