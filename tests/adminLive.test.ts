import { EventEmitter } from "node:events";
import { appendFile, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

const mocks = vi.hoisted(() => ({ create: vi.fn() }));
vi.mock("redis", () => ({ createClient: mocks.create }));
import { streamLogs, streamStatus } from "../src/admin/adminLive.js";

beforeEach(() => vi.stubEnv("REDIS_URL", "redis://example.invalid"));
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

describe("live admin streams", () => {
    test("cancels while Redis is still connecting instead of leaving a remote process running", async () => {
        const subscriber = Object.assign(new EventEmitter(), { isOpen: false, destroy: vi.fn() });
        const cache = Object.assign(new EventEmitter(), {
            isOpen: true, connect: vi.fn(() => new Promise<void>(() => {})),
            duplicate: () => subscriber, destroy: vi.fn(),
        });
        mocks.create.mockReturnValue(cache);
        const controller = new AbortController();
        const output = vi.fn();
        const running = streamStatus(controller.signal, output);
        controller.abort();
        await running;
        expect(cache.destroy).toHaveBeenCalled();
        expect(output).not.toHaveBeenCalled();
    });

    test("pushes initial status and member changes without waiting for a refresh timer, and expires missing heartbeats", async () => {
        vi.useFakeTimers();
        const now = Date.parse("2026-12-13T17:00:00Z");
        vi.setSystemTime(now);
        let heartbeat: string | null = JSON.stringify({ updatedAt: new Date(now).toISOString(), uptimeSeconds: 42, ready: true, guildCount: 2 });
        let members = JSON.stringify({ updatedAt: new Date(now).toISOString(), uniqueUsers: 7, guildCount: 2 });
        let update!: () => void;
        const subscriber = Object.assign(new EventEmitter(), {
            isOpen: true, connect: vi.fn().mockResolvedValue(undefined),
            subscribe: vi.fn(async (_channel: string, listener: () => void) => { update = listener; }),
            destroy: vi.fn(),
        });
        const cache = Object.assign(new EventEmitter(), {
            isOpen: true, connect: vi.fn().mockResolvedValue(undefined),
            duplicate: () => subscriber,
            mGet: vi.fn(async () => [heartbeat, members]), destroy: vi.fn(),
        });
        mocks.create.mockReturnValue(cache);
        const controller = new AbortController();
        const messages: unknown[] = [];
        const output = vi.fn(async (value: unknown) => { messages.push(value); });
        const running = streamStatus(controller.signal, output);
        await vi.advanceTimersByTimeAsync(0);
        expect(subscriber.subscribe).toHaveBeenCalledWith("admin:status-changed", expect.any(Function));
        expect(messages).toMatchObject([{ kind: "status", result: { members: { value: 7 } } }]);
        members = JSON.stringify({ updatedAt: new Date(now).toISOString(), uniqueUsers: 8, guildCount: 2 });
        update();
        await vi.advanceTimersByTimeAsync(0);
        expect(messages.at(-1)).toMatchObject({ kind: "status", result: { members: { value: 8 } } });
        let release!: () => void;
        cache.mGet.mockImplementationOnce(() => new Promise<Array<string | null>>(resolve => {
            release = () => resolve([heartbeat, members]);
        }));
        update();
        await vi.advanceTimersByTimeAsync(0);
        for (let i = 0; i < 100; i++) update();
        release();
        await vi.advanceTimersByTimeAsync(0);
        expect(cache.mGet).toHaveBeenCalledTimes(4);
        await vi.advanceTimersByTimeAsync(30_001);
        expect(messages.at(-1)).toMatchObject({ kind: "unavailable", error: expect.stringContaining("expired") });
        heartbeat = null;
        update();
        await vi.advanceTimersByTimeAsync(0);
        expect(messages.at(-1)).toMatchObject({ kind: "unavailable" });
        controller.abort();
        await running;
        expect(subscriber.destroy).toHaveBeenCalled();
        expect(cache.destroy).toHaveBeenCalled();
    });

    test("pushes complete log lines on file writes and follows truncation and rotation", async () => {
        const directory = await mkdtemp(join(tmpdir(), "prestigious-live-"));
        const file = join(directory, "combined.log");
        const controller = new AbortController();
        let listener: ((value: unknown) => void) | undefined;
        let fail: ((error: unknown) => void) | undefined;
        const output = vi.fn(async (value: unknown) => listener?.(value));
        const next = (kind: string, line?: string, reset?: boolean) => new Promise<unknown>((done, reject) => {
            const timeout = setTimeout(() => reject(new Error(`Missing log event: ${kind} / ${line}`)), 1000);
            listener = value => {
                if (typeof value !== "object" || value === null || !("kind" in value) || value.kind !== kind) return;
                if (line !== undefined) {
                    if (!("result" in value) || typeof value.result !== "object" || value.result === null ||
                        !("lines" in value.result) || !Array.isArray(value.result.lines) || !value.result.lines.includes(line)) return;
                    if (reset !== undefined && (!("reset" in value.result) || value.result.reset !== reset)) return;
                }
                clearTimeout(timeout); listener = undefined; fail = undefined; done(value);
            };
            fail = error => { clearTimeout(timeout); reject(error); };
        });
        await writeFile(file, "old\n");
        let received = next("logs", "old", true);
        const running = streamLogs(controller.signal, output, directory);
        void running.catch(error => fail?.(error));
        try {
            expect(await received).toMatchObject({ kind: "logs", result: { lines: ["old"], reset: true } });
            received = next("logs", "new");
            await appendFile(file, "new\npartial");
            expect(await received).toMatchObject({ kind: "logs", result: { lines: ["new"] } });
            received = next("logs", "partial complete");
            await appendFile(file, " complete\n");
            expect(await received).toMatchObject({ kind: "logs", result: { lines: ["partial complete"] } });
            received = next("logs", "reset", true);
            await writeFile(file, "reset\n");
            expect(await received).toMatchObject({ kind: "logs", result: { lines: ["reset"], reset: true } });
            received = next("log-waiting");
            await rename(file, join(directory, "old.log"));
            await received;
            received = next("logs", "replacement", true);
            await writeFile(file, "replacement\n");
            await received;
        } finally {
            controller.abort();
            try { await running; }
            finally { await rm(directory, { recursive: true, force: true }); }
        }
    });
});
