import { once } from "node:events";
import { watch } from "node:fs";
import { stat } from "node:fs/promises";
import { join } from "node:path";
import { createClient } from "redis";
import { LogShortenedError, readLogs } from "./adminLogs.js";
import { adminStatusChannel, botHeartbeatKey, botHeartbeatMaxAgeMs, statusSnapshot } from "./adminStatus.js";
import { websiteDiscordStatsKey } from "../web/websiteStats.js";

async function send(value: unknown) {
    if (!process.stdout.write(JSON.stringify(value) + "\n")) await once(process.stdout, "drain");
}

export async function streamStatus(signal: AbortSignal, output: (value: unknown) => Promise<void> = send) {
    if (!process.env.REDIS_URL) throw new Error("REDIS_URL is not configured");
    // The socket signal also cancels TCP connections Redis has not finished opening.
    const cache = createClient({ url: process.env.REDIS_URL, socket: { connectTimeout: 5000, reconnectStrategy: false, signal } });
    const subscriber = cache.duplicate();
    let expiry: NodeJS.Timeout | undefined;
    let pending = Promise.resolve();
    let stopping = false;
    let changed = false;
    let reading = false;
    let failure: Error | undefined;
    let finish!: () => void;
    const finished = new Promise<void>(resolve => { finish = resolve; });
    const fail = (error: Error) => {
        if (stopping) return;
        stopping = true;
        failure = error;
        finish();
        if (expiry) clearTimeout(expiry);
        if (cache.isOpen) cache.destroy();
        if (subscriber.isOpen) subscriber.destroy();
    };
    cache.on("error", fail);
    subscriber.on("error", fail);
    const update = () => {
        changed = true;
        if (reading) return;
        reading = true;
        pending = pending.then(async () => {
            while (changed && !stopping) {
                changed = false;
                const [heartbeat, members] = await cache.mGet([botHeartbeatKey, websiteDiscordStatsKey]);
                if (stopping) return;
                if (expiry) clearTimeout(expiry);
                let result: ReturnType<typeof statusSnapshot>;
                try { result = statusSnapshot(heartbeat, members); }
                catch (error) {
                    await output({ kind: "unavailable", error: error instanceof Error ? error.message : String(error) });
                    continue;
                }
                await output({ kind: "status", result });
                const remaining = botHeartbeatMaxAgeMs - (Date.now() - Date.parse(result.bot.updatedAt));
                expiry = setTimeout(() => {
                    pending = pending.then(() => output({ kind: "unavailable", error: "Bot heartbeat expired; the bot may be offline." })).catch(fail);
                }, Math.max(1, remaining + 1));
            }
        }).catch(fail).finally(() => { reading = false; if (changed && !stopping) update(); });
    };
    const stop = () => {
        stopping = true;
        finish();
        if (cache.isOpen) cache.destroy();
        if (subscriber.isOpen) subscriber.destroy();
    };
    signal.addEventListener("abort", stop, { once: true });
    subscriber.once("end", () => {
        if (!stopping) fail(new Error("Redis status subscription ended. Reconnect to resume."));
    });
    try {
        if (signal.aborted) stop();
        if (!stopping) await Promise.race([cache.connect(), finished]);
        if (!stopping) await Promise.race([subscriber.connect(), finished]);
        if (!stopping) await Promise.race([subscriber.subscribe(adminStatusChannel, update), finished]);
        if (!stopping) update();
        await finished;
    } finally {
        stopping = true;
        signal.removeEventListener("abort", stop);
        if (expiry) clearTimeout(expiry);
        await pending;
        if (subscriber.isOpen) subscriber.destroy();
        if (cache.isOpen) cache.destroy();
    }
    if (failure) throw failure;
}

export async function streamLogs(signal: AbortSignal, output: (value: unknown) => Promise<void> = send, directory = "/var/log/prestigious") {
    let offset = 0;
    let initial = true;
    let pending = Promise.resolve();
    let stopping = false;
    let failure: Error | undefined;
    let changed = false;
    let resetRequested = false;
    let reading = false;
    const watcher = watch(directory);
    const update = (reset = false) => {
        changed = true;
        resetRequested ||= reset;
        if (reading) return;
        reading = true;
        pending = pending.then(async () => {
            readChanges: while (changed && !stopping) {
                changed = false;
                if (resetRequested) { initial = true; offset = 0; resetRequested = false; }
                let size: number;
                try { size = (await stat(join(directory, "combined.log"))).size; }
                catch (error) {
                    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
                        await output({ kind: "log-waiting", error: "Log file rotated; waiting for its replacement." });
                        initial = true;
                        offset = 0;
                        continue;
                    }
                    throw error;
                }
                if (size < offset) { initial = true; offset = 0; }
                let more: boolean;
                do {
                    let result: Awaited<ReturnType<typeof readLogs>>;
                    try { result = await readLogs(directory, { offset, filter: "", ...(initial ? { tail: true } : {}) }); }
                    catch (error) {
                        if (error instanceof LogShortenedError) {
                            initial = true; offset = 0; changed = true;
                            continue readChanges;
                        }
                        if (error instanceof Error && "code" in error && error.code === "ENOENT") {
                            await output({ kind: "log-waiting", error: "Log file rotated; waiting for its replacement." });
                            initial = true; offset = 0;
                            continue readChanges;
                        }
                        throw error;
                    }
                    await output({ kind: "logs", result: { ...result, reset: initial } });
                    if (result.lines.length) initial = false;
                    offset = result.offset;
                    more = result.more;
                } while (more && !stopping);
            }
        }).catch(error => {
            failure = error instanceof Error ? error : new Error(String(error));
            stopping = true;
            watcher.close();
        }).finally(() => { reading = false; if (changed && !stopping) update(); });
    };
    watcher.on("change", (event, filename) => {
        if (filename === null || String(filename) === "combined.log") update(event === "rename");
    });
    watcher.on("error", error => {
        failure = error;
        stopping = true;
        watcher.close();
    });
    const stop = () => { stopping = true; watcher.close(); };
    signal.addEventListener("abort", stop, { once: true });
    const finished = new Promise<void>(resolve => {
        watcher.once("close", resolve);
    });
    if (signal.aborted) stop();
    else update();
    await finished;
    signal.removeEventListener("abort", stop);
    await pending;
    if (failure) throw failure;
}
