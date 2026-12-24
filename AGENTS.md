# Repository guide for coding agents

## Project map

- `src/api/`: Express API routes and HTTP handlers.
- `src/game/`: game rules and domain logic.
- `src/bot/`: Discord bot commands and events.
- `src/resources/`: shared game data and asset handling.
- `src/web/`: website serving and asset versioning.
- `public/`: website pages, styles, and browser scripts.
- `tests/`: Vitest unit, API, and integration tests.

TypeScript is strict and uses Node's ESM resolution. Keep `.js` suffixes on
relative imports in TypeScript source files.

## Validation

- Build and type-check: `npm run build`
- Run focused tests: `npx vitest run tests/<name>.test.ts`
- Run the full test suite: `npm test`
- Run the interactive test watcher: `npm run test:watch`
- Lint the repository: `npm run lint`
- Run build, lint, and tests: `npm run check`
- Lint only changed files: `npx eslint <file-or-directory>...`
- Check patch whitespace: `git diff --check`

For manual or browser-based testing that needs a local server, use port 6969.
If it is already occupied, report the conflict instead of silently choosing a
different port. In VS Code Remote, forward port 6969 when the user needs to
access the server. Automated tests that use ephemeral ports can keep doing so.

Prefer focused tests for the changed behavior; run broader checks when the
change affects shared code or targeted checks indicate regressions. There is
currently no formatter check.

PostgreSQL-backed notification integration tests are skipped unless
`NOTIFICATION_TEST_DATABASE_URL` is set. Use a disposable test database, never
a production database. The Compose PostgreSQL service does not publish a host
port; use an approved local connection method when running those tests.
Run database integration test files serially to avoid initialization races.

For a disposable local test database, use `compose.test.yaml` (separate
`prestigious-test` Compose project, localhost-only ports 55432/56379, tmpfs
storage): `npm run test:db:up`, then `npm run test:integration` (optionally
`-- tests/<file>.test.ts`), and `npm run test:db:down` when done. The runner
sets every `*_TEST_DATABASE_URL`/`*_TEST_REDIS_URL` variable and gives each
file its own fresh database.
To use other disposable servers instead (CI does, with service containers),
set `TEST_DB_ADMIN_URL` and `TEST_DB_REDIS_URL` before `npm run test:integration`.

Browser tests (`tests/browser/*.browser.ts`, Playwright) open every page in
`public/` on desktop and phone sizes and play a few games. They use the same
disposable database and port 6969: run `npx playwright install chromium` once,
then `npm run test:db:up` and `npm run test:browser` (optionally
`-- --project=phone` or `-- -g casino`). Failure screenshots and traces are in
`test-results/`. New pages in `public/` are covered automatically; add pages
that require login to `loginPages`. Don't run them at the same time as the
integration tests, because both clear the test Redis.

## Database schema changes

- Make every new schema change a migration: add
  `src/migrations/NNNN_short_name.ts` exporting the SQL as its default export,
  and register it in `src/migrations/index.ts` with the next version number.
- Migrations run in order at startup, after the existing `initialize*` setup in
  `initDatabase()`, each in its own transaction, and are recorded in
  `schema_migrations`. They can alter any table.
- Never edit or renumber a migration after it has been merged; add a new one.
- Prefer statements that are safe on the live database (`IF NOT EXISTS`, new
  nullable columns or defaults); old and new versions may briefly run together.
- Tables created before migrations existed stay in their `initialize*`
  functions. Do not move them.

## Change and deployment practices

- Make small, focused changes and follow nearby code and test patterns.
- Add or update tests for behavior changes; do not edit generated `dist/` output.
- Do not print or commit credentials from `.env` or other secret sources.
- Production database backups come from `scripts/backup-database.sh`, which runs
  nightly from cron and writes to `~/backups/prestigious`, outside the repository.
  Never commit database dumps.
- The deployed API runs with `NODE_ENV: production`, which makes login cookies
  HTTPS-only. Database encryption is separate: set `POSTGRES_SSL=true` only for a
  PostgreSQL server that supports it; the Compose one does not.
- Do not restart or recreate deployed API or bot services without explicit user
  approval. Building an image alone does not deploy it.
- Don't add comments.