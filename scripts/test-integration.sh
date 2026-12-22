#!/usr/bin/env sh
# Runs the PostgreSQL/Redis integration tests against the disposable
# containers from compose.test.yaml (start them with `npm run test:db:up`).
# Each test file gets its own freshly created database, and files run one at
# a time, so results don't depend on leftovers from other files.
# Usage: npm run test:integration [-- tests/<file>.test.ts ...]
set -eu

COMPOSE="docker compose -f compose.test.yaml"
PG_USER=prestigious_test
REDIS_URL_TEST="redis://127.0.0.1:56379"

if ! $COMPOSE ps --status running --services 2>/dev/null | grep -qx postgres; then
    echo "Test database is not running. Start it with: npm run test:db:up" >&2
    exit 1
fi

if [ "$#" -gt 0 ]; then
    files="$*"
else
    files="$(ls tests/*Integration.test.ts) tests/companionStorage.test.ts tests/recipePins.test.ts"
fi

export BASE_TEST_REDIS_URL="$REDIS_URL_TEST" ROB_TEST_REDIS_URL="$REDIS_URL_TEST" \
    TRADE_TEST_REDIS_URL="$REDIS_URL_TEST" TEST_REDIS_URL="$REDIS_URL_TEST"

failed=""
for file in $files; do
    db="it_$(basename "$file" .test.ts | tr 'A-Z' 'a-z' | tr -c 'a-z0-9\n' '_')"
    $COMPOSE exec -T postgres dropdb -U "$PG_USER" --if-exists "$db" >/dev/null
    $COMPOSE exec -T postgres createdb -U "$PG_USER" "$db"
    $COMPOSE exec -T redis redis-cli FLUSHALL >/dev/null
    url="postgresql://$PG_USER:$PG_USER@127.0.0.1:55432/$db"
    for name in AUCTION BASE BOT_SHOP GUILD_LEVEL HOME HOUSE NOTIFICATION PRICE_HISTORY \
        PROFILE_ART ROB SKILL TRADE; do
        export "${name}_TEST_DATABASE_URL=$url"
    done
    export TEST_POSTGRES_URL="$url" TEST_BATTLE_DATABASE_URL="$url"
    echo "▶ $file"
    if ! npx vitest run "$file"; then
        failed="$failed $file"
    fi
    $COMPOSE exec -T postgres dropdb -U "$PG_USER" --if-exists "$db" >/dev/null
done

if [ -n "$failed" ]; then
    echo "Integration test files failed:$failed" >&2
    exit 1
fi
echo "All integration test files passed."
