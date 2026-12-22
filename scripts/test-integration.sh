#!/usr/bin/env sh
# Runs the PostgreSQL/Redis integration tests against disposable databases.
# By default it uses the containers from compose.test.yaml (start them with
# `npm run test:db:up`). To use other disposable servers (CI service
# containers), set TEST_DB_ADMIN_URL (a PostgreSQL URL allowed to create
# databases) and TEST_DB_REDIS_URL. Never point these at production.
# Each test file gets its own freshly created database, and files run one at
# a time, so results don't depend on leftovers from other files.
# Usage: npm run test:integration [-- tests/<file>.test.ts ...]
set -eu

if [ -z "${TEST_DB_ADMIN_URL:-}" ] || [ -z "${TEST_DB_REDIS_URL:-}" ]; then
    if ! docker compose -f compose.test.yaml ps --status running --services 2>/dev/null | grep -qx postgres; then
        echo "Test database is not running. Start it with: npm run test:db:up" >&2
        exit 1
    fi
    TEST_DB_ADMIN_URL="postgresql://prestigious_test:prestigious_test@127.0.0.1:55432/prestigious_test"
    TEST_DB_REDIS_URL="redis://127.0.0.1:56379"
fi
export TEST_DB_ADMIN_URL TEST_DB_REDIS_URL
admin() { node scripts/test-db-admin.mjs "$@"; }

if [ "$#" -gt 0 ]; then
    files="$*"
else
    files="$(ls tests/*Integration.test.ts) tests/companionStorage.test.ts tests/recipePins.test.ts"
fi

export BASE_TEST_REDIS_URL="$TEST_DB_REDIS_URL" ROB_TEST_REDIS_URL="$TEST_DB_REDIS_URL" \
    TRADE_TEST_REDIS_URL="$TEST_DB_REDIS_URL" TEST_REDIS_URL="$TEST_DB_REDIS_URL"

failed=""
for file in $files; do
    db="it_$(basename "$file" .test.ts | tr 'A-Z' 'a-z' | tr -c 'a-z0-9\n' '_')"
    admin reset-db "$db"
    admin flush-redis
    # Same server and credentials as the admin URL, with the per-file database name.
    url="${TEST_DB_ADMIN_URL%/*}/$db"
    for name in AUCTION BASE BOT_SHOP GUILD_LEVEL HOME HOUSE NOTIFICATION PRICE_HISTORY \
        PROFILE_ART ROB SKILL TRADE; do
        export "${name}_TEST_DATABASE_URL=$url"
    done
    export TEST_POSTGRES_URL="$url" TEST_BATTLE_DATABASE_URL="$url"
    echo "▶ $file"
    if ! npx vitest run "$file"; then
        failed="$failed $file"
    fi
    admin drop-db "$db"
done

if [ -n "$failed" ]; then
    echo "Integration test files failed:$failed" >&2
    exit 1
fi
echo "All integration test files passed."
