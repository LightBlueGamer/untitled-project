import { defineConfig, devices } from "@playwright/test";
import { browserDeveloperId } from "./tests/browser/developer.js";

const databaseUrl = process.env.BROWSER_TEST_DATABASE_URL;
const redisUrl = process.env.BROWSER_TEST_REDIS_URL;
if (!databaseUrl || !redisUrl) throw new Error("Run the browser tests with: npm run test:browser");

export default defineConfig({
    testDir: "tests/browser",
    testMatch: "*.browser.ts",
    outputDir: "test-results",
    fullyParallel: true,
    workers: process.env.CI ? 2 : 4,
    forbidOnly: Boolean(process.env.CI),
    retries: 0,
    timeout: 45_000,
    expect: { timeout: 10_000 },
    reporter: process.env.CI ? [["list"], ["github"]] : "list",
    use: {
        baseURL: "http://127.0.0.1:6969",
        screenshot: "only-on-failure",
        trace: "retain-on-failure",
    },
    projects: [
        { name: "desktop", use: { ...devices["Desktop Chrome"] } },
        { name: "phone", use: { ...devices["Pixel 7"] } },
    ],
    webServer: {
        command: "node dist/server.js",
        port: 6969,
        reuseExistingServer: false,
        timeout: 60_000,
        gracefulShutdown: { signal: "SIGTERM", timeout: 10_000 },
        env: {
            DOTENV_CONFIG_PATH: "/dev/null",
            NODE_ENV: "production",
            PORT: "6969",
            POSTGRES_URL: databaseUrl,
            REDIS_URL: redisUrl,
            DEVELOPERS: browserDeveloperId,
            COMPANION_ANIMATION_CACHE_DIR: "test-results/companion-animations",
        },
    },
});
