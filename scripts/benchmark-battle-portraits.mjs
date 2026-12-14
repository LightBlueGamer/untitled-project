import "dotenv/config";
import { performance } from "node:perf_hooks";
import process from "node:process";
import console from "node:console";
import { URL } from "node:url";

if (!process.env.POSTGRES_URL || !process.env.REDIS_URL) throw new Error("Database URLs must be configured");
if (process.env.BENCHMARK_POSTGRES_HOST) {
    const url = new URL(process.env.POSTGRES_URL);
    url.hostname = process.env.BENCHMARK_POSTGRES_HOST;
    process.env.POSTGRES_URL = url.toString();
}

const db = await import("../dist/core/database.js");
try {
    const { refreshCompanionCatalog } = await import("../dist/game/companions/companionCatalog.js");
    const { companionBattleView, newCompanionDuel } = await import("../dist/game/companions/companionBattle.js");
    await refreshCompanionCatalog();
    const battle = newCompanionDuel(["mossprout", "dewkip", "coinling"], ["sootsqueak"]);
    battle.player.team[1].gender = "M";
    const view = companionBattleView(battle);
    const cases = {
        active: [view.player.team[0], view.bot.team[0]],
        switch: view.player.team.slice(1),
    };
    const base = process.argv[2] ?? "http://127.0.0.1:3001";
    const results = {};
    for (const [name, portraits] of Object.entries(cases)) {
        const urls = portraits.map(portrait => {
            if (!portrait?.imageUrl) throw new Error("Missing battle portrait");
            return portrait.thumbnailUrl ?? portrait.imageUrl;
        });
        const samples = [];
        for (let round = 0; round < 8; round++) {
            let bytes = 0;
            const start = performance.now();
            for (const path of urls) {
                const response = await globalThis.fetch(new URL(path, base), { headers: { Accept: "image/avif,image/webp,image/apng,image/*,*/*;q=0.8" } });
                if (!response.ok || !response.headers.get("content-type")?.startsWith("image/")) {
                    throw new Error(`Image request failed (${response.status}): ${path}`);
                }
                bytes += (await response.arrayBuffer()).byteLength;
            }
            samples.push({ bytes, ms: Number((performance.now() - start).toFixed(2)) });
        }
        if (samples.some(sample => sample.bytes !== samples[0].bytes)) throw new Error("Image payload changed during measurement");
        const warm = samples.slice(1).map(sample => sample.ms).sort((a, b) => a - b);
        results[name] = { urls, bytes: samples[0].bytes, firstMs: samples[0].ms, warmMedianMs: warm[3], warmSamplesMs: warm };
    }
    console.log(JSON.stringify(results, null, 2));
} finally {
    await db.disconnect();
}
