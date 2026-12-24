#!/usr/bin/env sh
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

npm run --silent build
node scripts/test-db-admin.mjs reset-db browser_tests
node scripts/test-db-admin.mjs flush-redis
export BROWSER_TEST_DATABASE_URL="${TEST_DB_ADMIN_URL%/*}/browser_tests"
export BROWSER_TEST_REDIS_URL="$TEST_DB_REDIS_URL"

status=0
npx playwright test "$@" || status=$?
node scripts/test-db-admin.mjs drop-db browser_tests
exit "$status"
