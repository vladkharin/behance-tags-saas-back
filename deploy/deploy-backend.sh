#!/usr/bin/env bash
# Install root-owned as /usr/local/bin/deploy-beranked-backend.
set -euo pipefail
export PATH=/usr/local/bin:/usr/bin:/bin
export GIT_TERMINAL_PROMPT=0
repo=/home/vladkharin/projects/behance-tags-saas-back
exec 9>/home/vladkharin/.beranked-backend-deploy.lock
flock -w 120 9
# The frontend wrapper uses the same lock: builds cannot compete for RAM.
exec 8>/home/vladkharin/.beranked-build.lock
flock -w 600 8
cd "$repo"
test -r /etc/beranked/compose.resources.yml
systemctl is-active --quiet background.slice
git fetch origin master
git merge --ff-only origin/master
image=$(docker compose config --format json | python3 -c 'import json,sys; print(json.load(sys.stdin)["services"]["api"]["image"])')
# This host uses Docker 28's legacy builder. Explicitly fail a future build
# rather than silently dropping the cgroup/RAM limits in another builder.
DOCKER_BUILDKIT=0 docker build --cgroup-parent=background.slice \
  --memory=640m --memory-swap=896m --ulimit core=0:0 --cpu-period=100000 --cpu-quota=75000 \
  --tag "$image" .
# Database and Redis limits are updated online by the resource policy;
# never recreate stateful dependencies as a side effect of an API deploy.
docker compose up -d --no-deps --no-build api prisma-studio prisma-studio-proxy
docker exec behance_prisma_studio_proxy nginx -s reload
for attempt in $(seq 1 45); do
  if curl --fail --silent --max-time 6 http://127.0.0.1:3000/health > /dev/null; then
    curl --fail --silent --max-time 6 http://127.0.0.1:3000/health
    printf '\nBackend deployment verified.\n'
    exit 0
  fi
  sleep 2
done
printf 'Backend health check failed.\n' >&2
exit 1
