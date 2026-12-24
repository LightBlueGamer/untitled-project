import { randomBytes, randomInt } from "node:crypto";
import { expect, test as base, type Request } from "@playwright/test";
import pg from "pg";
import { createClient } from "redis";

export interface TestPlayer {
    id: string;
    companionId: string;
}

function redisClient() {
    return createClient({ url: process.env.BROWSER_TEST_REDIS_URL });
}

interface Storage {
    pool: pg.Pool;
    redis: ReturnType<typeof redisClient>;
}

export const test = base.extend<{ problems: string[]; settled: () => Promise<void>; player: TestPlayer }, { storage: Storage }>({
    storage: [async ({ browserName: _browserName }, use) => {
        const pool = new pg.Pool({ connectionString: process.env.BROWSER_TEST_DATABASE_URL, max: 2 });
        const redis = redisClient();
        await redis.connect();
        await use({ pool, redis });
        await redis.close();
        await pool.end();
    }, { scope: "worker" }],

    problems: [async ({ context, page, storage }, use) => {
        await context.setExtraHTTPHeaders({ "CF-Connecting-IP": `10.${randomInt(256)}.${randomInt(256)}.${randomInt(1, 255)}` });
        await storage.redis.set("admin:bot-heartbeat", JSON.stringify({
            updatedAt: new Date().toISOString(), uptimeSeconds: 60, ready: true, guildCount: 1,
        }));
        const problems: string[] = [];
        page.on("pageerror", error => problems.push(`Page crashed: ${error.stack ?? error.message}`));
        page.on("response", response => {
            const { pathname } = new URL(response.url());
            const isPageFile = /^\/(scripts|styles)\//.test(pathname);
            if (response.status() >= 500 || (isPageFile && response.status() >= 400)) {
                problems.push(`${response.request().method()} ${pathname} returned ${response.status()}`);
            }
        });
        page.on("console", message => {
            if (message.type() === "error" && message.text().includes("Content Security Policy")) problems.push(message.text());
        });
        await use(problems);
        expect(problems).toEqual([]);
    }, { auto: true }],

    settled: async ({ page }, use) => {
        const pending = new Set<Request>();
        let changedAt = Date.now();
        const finish = (request: Request) => { pending.delete(request); changedAt = Date.now(); };
        page.on("request", request => { pending.add(request); changedAt = Date.now(); });
        page.on("response", response => finish(response.request()));
        page.on("requestfailed", finish);
        await use(() => expect.poll(() => pending.size === 0 && Date.now() - changedAt >= 400, {
            message: "page requests should finish", intervals: [100], timeout: 20_000,
        }).toBe(true));
    },

    player: async ({ baseURL, context, storage }, use) => {
        const id = `9${Array.from({ length: 17 }, () => randomInt(10)).join("")}`;
        const session = randomBytes(32).toString("base64url");
        await storage.pool.query("INSERT INTO players (id,data) VALUES ($1,$2)", [id, {
            name: "Browser Tester", balance: 50_000, level: 20, experience: 10, prestige: 2,
            skillPoints: 9, skills: ["experience_gain_1"],
        }]);
        const companions = await storage.pool.query<{ id: string }>(
            `INSERT INTO companion_instances (companion_key,player_id,gender,hp,dmg,def,spd,crit)
             VALUES ('sootsqueak',$1,'M',31,31,31,31,31),('coinling',$1,'F',31,31,31,31,31) RETURNING id::text`, [id]);
        await storage.pool.query("INSERT INTO player_companion_teams (player_id,members) VALUES ($1,$2)", [id, ["sootsqueak", "coinling"]]);
        for (const [index, companion] of companions.rows.entries()) {
            await storage.pool.query("INSERT INTO companion_team_instances (player_id,slot,instance_id) VALUES ($1,$2,$3)",
                [id, index + 1, companion.id]);
        }
        await storage.redis.set(`login-session:${session}`,
            JSON.stringify({ id, username: "browser-tester", displayName: "Browser Tester" }), { EX: 600 });
        await context.addCookies([{ name: "ledger_session", value: session, url: baseURL! }]);
        await use({ id, companionId: companions.rows[0].id });
    },
});

export { expect };
