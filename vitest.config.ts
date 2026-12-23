import { defineConfig } from "vitest/config";

export default defineConfig({
    test: {
        testTimeout: 20_000,
        env: {
            // src/core/database.ts requires these at import time and loads .env through dotenv, which
            // never overrides variables that are already set. Defining unreachable values here keeps
            // tests from ever seeing the real (production) database settings in .env, and lets them
            // run in a clean checkout such as CI. Integration tests set their own test URLs.
            POSTGRES_URL: "postgresql://unit-tests@127.0.0.1:1/unit_tests",
            REDIS_URL: "redis://127.0.0.1:1",
        },
    },
});
