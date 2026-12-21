#!/bin/bash
# Requires a built API, PostgreSQL tools and Valkey. Uses temporary Unix sockets only.
set -eu
cd "$(dirname "$0")/.."
valkey="${VALKEY_BIN:-valkey-server}"
command -v "$valkey" >/dev/null
tmp="$(mktemp -d /tmp/beranked-qa.XXXXXX)"
test -n "$tmp"
initdb -D "$tmp/data" --locale=C -E UTF8 -U qa --auth-local=trust --auth-host=reject >/dev/null
pg_ctl -D "$tmp/data" -o "-h '' -k $tmp -p 58917" -l "$tmp/log" -w start
cleanup() {
  pg_ctl -D "$tmp/data" -m fast -w stop && [[ "$tmp" == /tmp/beranked-qa.?????? ]] && rm -rf "$tmp"
}
trap cleanup EXIT
export DATABASE_URL="postgresql://qa@localhost:58917/postgres?host=$tmp"
mkdir -p "$tmp/prisma/migrations"
cp prisma/schema.prisma "$tmp/prisma/"
cp -R prisma/migrations/2026{06,07,08}* prisma/migrations/202612{0*,1*} prisma/migrations/migration_lock.toml "$tmp/prisma/migrations/"
cli="$PWD/node_modules/.bin/prisma"
(cd "$tmp" && "$cli" migrate deploy --schema prisma/schema.prisma)
psql -h "$tmp" -p 58917 -U qa -d postgres -v ON_ERROR_STOP=1 <<'SQL'
INSERT INTO "User" (id,email,"passwordHash","updatedAt",plan,"tagBalance") VALUES ('old','old@example.invalid','none',now(),'PRO_STREAM',17);
INSERT INTO "Project" (id,"userId","behanceId",url,title,"updatedAt","isScheduled") VALUES ('old-p','old','124','https://www.behance.net/gallery/124','Original',now(),false);
INSERT INTO "Tag" (id,name) VALUES ('old-tag','legacy');
INSERT INTO "ProjectTag" ("projectId","tagId","currentRank") VALUES ('old-p','old-tag',11);
INSERT INTO "TagPositionHistory" (id,"projectId","tagId",rank) VALUES ('old-h','old-p','old-tag',11);
SQL
node scripts/apply-maintenance-migrations.cjs
node scripts/apply-maintenance-migrations.cjs
export QA_SOCKET="$tmp/kv.sock"
"$valkey" --port 0 --unixsocket "$QA_SOCKET" --dir "$tmp" --save "" >"$tmp/kvlog" 2>&1 &
vpid=$!
trap 'kill -TERM "$vpid" 2>/dev/null || true; wait "$vpid" || true; cleanup' EXIT
for i in {1..100}; do test -S "$QA_SOCKET" && break; sleep 0.1; done
test -S "$QA_SOCKET" || { cat "$tmp/kvlog";exit 1; }
node test/independent.cjs
