import { afterEach, beforeEach, expect, test, vi } from "vitest";

const Pool = vi.hoisted(() => vi.fn(class { on = vi.fn(); }));
vi.mock("pg", async importOriginal => ({ ...await importOriginal<typeof import("pg")>(), Pool }));

beforeEach(() => { vi.resetModules(); Pool.mockClear(); });
afterEach(() => { vi.unstubAllEnvs(); });

test.each([
    ["production", "", false], ["production", "true", true], ["development", "true", true], ["development", "false", false],
])("in %s with POSTGRES_SSL=%s, database encryption is %s", async (environment, setting, ssl) => {
    vi.stubEnv("NODE_ENV", environment);
    vi.stubEnv("POSTGRES_SSL", setting);
    await import("../src/core/database.js");
    expect(Pool).toHaveBeenCalledWith(expect.objectContaining({ ssl }));
});
