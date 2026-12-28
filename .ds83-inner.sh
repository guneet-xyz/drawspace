#!/bin/bash
set -uo pipefail
[ "$(hostname)" = kojiro ] || { echo "NOT RUN: not on kojiro"; exit 75; }
N=ds83-$$
cleanup() { c=$?; trap - EXIT INT TERM HUP; docker ps -aq --filter "label=run=$N" | xargs -r docker rm -fv >/dev/null 2>&1; echo "left over: $(docker ps -aq --filter "label=run=$N" | wc -l) containers"; exit $c; }
trap cleanup EXIT; trap 'exit 130' INT TERM HUP
CI=true pnpm install --frozen-lockfile >/dev/null 2>&1 || { echo install failed; exit 1; }
docker run -d --rm --label "run=$N" --name "$N-db" --tmpfs /var/lib/postgresql/data --memory 2g --cpus 2 -e POSTGRES_USER=drawspace -e POSTGRES_PASSWORD=ci -e POSTGRES_DB=drawspace --entrypoint timeout postgres:17-bookworm 5400 docker-entrypoint.sh postgres >/dev/null
for i in {1..60}; do docker exec "$N-db" pg_isready -h 127.0.0.1 -U drawspace -q && break; sleep 1; done
timeout -k 10 5300 docker run --rm --init -e TINI_KILL_PROCESS_GROUP=1 --label "run=$N" --ipc=host --cpus 6 --memory 8g --network "container:$N-db" -v "$PWD:/work" -w /work \
  -e NEXT_TELEMETRY_DISABLED=1 -e DATABASE_URL=postgres://drawspace:ci@localhost:5432/drawspace -e TEST_DATABASE_URL=postgres://drawspace:ci@localhost:5432/drawspace \
  -e APP_URL=http://localhost:3000 -e COOKIE_SECURE=false -e ALLOW_REGISTRATION=true -e DISCORD_CLIENT_ID=ci-discord-client-id -e DISCORD_CLIENT_SECRET=ci-discord-client-secret \
  -e EMAIL_FROM=ci@example.com -e AWS_REGION=us-east-1 -e AWS_ACCESS_KEY_ID=ci-test-only -e AWS_SECRET_ACCESS_KEY=ci-test-only -e AWS_ENDPOINT_URL_SESV2=http://127.0.0.1:4599 -e AWS_EC2_METADATA_DISABLED=true \
  -e CHECKS="$CHECKS" -e ENGINES="$ENGINES" -e SPECS="$SPECS" -e GREP="$GREP" -e REPEAT="$REPEAT" \
  mcr.microsoft.com/playwright:v1.63.0-noble timeout 5250 bash -c '
    export PATH="$PWD/node_modules/.bin:$PATH"; rm -f .ds83-inner.sh
    if [ -n "$CHECKS" ]; then
      prettier --check . && eslint . && tsc --noEmit && echo "FORMAT LINT TYPES OK" || { echo "CHECKS failed"; exit 1; }
      vitest run && echo "UNIT OK" || { echo "UNIT failed"; exit 1; }
    fi
    node scripts/migrate.mjs >/dev/null || exit 1
    if [ -n "$CHECKS" ]; then vitest run --config vitest.integration.config.ts && echo "INTEGRATION OK" || { echo "INTEGRATION failed"; exit 1; }; fi
    node scripts/copy-assets.mjs >/dev/null; rm -rf .next
    next build >/tmp/b.log 2>&1 && echo "BUILD OK" || { tail -30 /tmp/b.log; echo "BUILD failed"; exit 1; }
    [ "$ENGINES" != none ] || exit 0
    next start -p 3000 >/tmp/s.log 2>&1 &
    for i in {1..60}; do curl -fs localhost:3000/api/health >/dev/null && break; sleep 1; done
    s=0
    for e in $ENGINES; do echo "=== $e"; node -e "const s=require(\"postgres\")(process.env.DATABASE_URL);s\`DELETE FROM rate_limits\`.then(()=>s.end())" || s=1
      playwright test --browser "$e" $SPECS ${GREP:+--grep "$GREP"} ${REPEAT:+--repeat-each "$REPEAT"} || s=1; done
    exit $s'
