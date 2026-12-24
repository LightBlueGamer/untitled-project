import { createClient } from "redis";
import { botHeartbeatKey, readBotHeartbeat } from "./admin/adminStatus.js";

async function checkBot(): Promise<void> {
    if (!process.env.REDIS_URL) throw new Error("REDIS_URL is not configured");
    const cache = createClient({ url: process.env.REDIS_URL, socket: { connectTimeout: 5_000, reconnectStrategy: false } });
    cache.on("error", () => undefined);
    try {
        await cache.connect();
        if (!readBotHeartbeat(await cache.get(botHeartbeatKey)).ready) throw new Error("The bot is not connected to Discord.");
    } finally {
        if (cache.isOpen) cache.destroy();
    }
}

checkBot().then(() => {
    console.log("Bot is healthy.");
}).catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
});
