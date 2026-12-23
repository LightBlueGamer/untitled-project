import { createHmac } from "node:crypto";
import type { AddressInfo } from "node:net";
import { REST } from "discord.js";
import express from "express";
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";

const storage = vi.hoisted(() => ({ recordVote: vi.fn() }));
vi.mock("../src/game/players/voteStorage.js", () => storage);
import votesRouter from "../src/api/votes.js";

describe("Top.gg webhook", () => {
    const secret = "test-webhook-secret";
    const post = vi.spyOn(REST.prototype, "post").mockResolvedValue({ id: "987" });
    let url: string;
    let server: ReturnType<express.Express["listen"]>;
    const event = {
        type: "vote.create",
        data: {
            id: "123", created_at: "2026-01-01T00:00:00Z",
            project: { platform_id: "456", type: "bot", platform: "discord" },
            user: { platform_id: "789" },
        },
    };

    beforeAll(async () => {
        vi.stubEnv("TOPGG_WEBHOOK_SECRET", secret);
        vi.stubEnv("DISCORD_CLIENT_ID", "456");
        vi.stubEnv("DISCORD_TOKEN", "test-bot-token");
        const app = express();
        app.use("/vote", votesRouter);
        await new Promise<void>(resolve => { server = app.listen(0, "127.0.0.1", resolve); });
        url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/vote`;
    });

    beforeEach(() => {
        storage.recordVote.mockReset();
        post.mockClear();
    });

    afterAll(async () => {
        await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
        post.mockRestore();
        vi.unstubAllEnvs();
    });

    async function send(payload: unknown, timestamp = Math.floor(Date.now() / 1000), signingSecret = secret) {
        const body = JSON.stringify(payload);
        const signature = createHmac("sha256", signingSecret).update(`${timestamp}.${body}`).digest("hex");
        return fetch(url, {
            method: "POST",
            headers: { "content-type": "application/json", "x-topgg-signature": `t=${timestamp},v1=${signature}` },
            body,
        });
    }

    test.each([
        { crateCount: 1, multiplier: 1.01, durationMinutes: 60, crates: "a Vote Crate", pronoun: "it", boost: "+1%" },
        { crateCount: 2, multiplier: 1.12, durationMinutes: 200, crates: "2 Vote Crates", pronoun: "them", boost: "+12%" },
    ])("thanks the voter with $crates and the awarded boost", async ({ crateCount, multiplier, durationMinutes, crates, boost, pronoun }) => {
        storage.recordVote.mockResolvedValue({ crateCount, multiplier, durationMinutes });
        expect((await send(event)).status).toBe(204);
        expect(storage.recordVote).toHaveBeenCalledWith({
            id: "123", playerId: "789", createdAt: new Date("2026-01-01T00:00:00Z"),
        });
        expect(post).toHaveBeenNthCalledWith(1, "/users/@me/channels", { body: { recipient_id: "789" } });
        expect(post).toHaveBeenNthCalledWith(2, "/channels/987/messages", { body: {
            content: `Thanks for voting on Top.gg! You earned **${crates}** and **${boost} XP** from rewarded chat messages, scavenging, and XP items, plus **${boost} cash** from rewarded chat messages for **${durationMinutes} minutes**.\n`
                + `Use \`/lootbox open\` to open ${pronoun}. Vote again tomorrow for more rewards: <https://top.gg/bot/456/vote>`,
            nonce: "123", enforce_nonce: true,
        } });
    });

    test("thanks a late vote for its crates without promising a boost", async () => {
        storage.recordVote.mockResolvedValue({ crateCount: 1, multiplier: 1.04, durationMinutes: 0 });
        expect((await send(event)).status).toBe(204);
        expect(post).toHaveBeenNthCalledWith(2, "/channels/987/messages", { body: {
            content: "Thanks for voting on Top.gg! You earned **a Vote Crate**.\n"
                + "Use `/lootbox open` to open it. Vote again tomorrow for more rewards: <https://top.gg/bot/456/vote>",
            nonce: "123", enforce_nonce: true,
        } });
    });

    test("acknowledges duplicate votes without sending another DM", async () => {
        storage.recordVote.mockResolvedValue("duplicate");
        expect((await send(event)).status).toBe(204);
        expect(post).not.toHaveBeenCalled();
    });

    test("closed DMs are logged without failing the recorded vote", async () => {
        storage.recordVote.mockResolvedValue({ crateCount: 1, multiplier: 1.01, durationMinutes: 60 });
        const error = new Error("Cannot send messages to this user");
        post.mockResolvedValueOnce({ id: "987" }).mockRejectedValueOnce(error);
        const log = vi.spyOn(console, "error").mockImplementation(() => {});
        try {
            expect((await send(event)).status).toBe(204);
            expect(log).toHaveBeenCalledWith(expect.stringContaining("123"), error);
        } finally {
            log.mockRestore();
        }
    });

    test("rejects invalid signatures, expired signatures and other projects", async () => {
        expect((await send(event, Math.floor(Date.now() / 1000), "wrong")).status).toBe(401);
        expect((await send(event, Math.floor(Date.now() / 1000) - 301)).status).toBe(401);
        expect((await send({ ...event, data: { ...event.data, project: { ...event.data.project, platform_id: "999" } } })).status).toBe(400);
        expect(storage.recordVote).not.toHaveBeenCalled();
        expect(post).not.toHaveBeenCalled();
    });

    test("acknowledges test events without issuing rewards and retries storage failures", async () => {
        expect((await send({ type: "webhook.test", data: event.data })).status).toBe(204);
        expect(storage.recordVote).not.toHaveBeenCalled();
        const log = vi.spyOn(console, "error").mockImplementation(() => {});
        storage.recordVote.mockRejectedValueOnce(new Error("database down"));
        expect((await send(event)).status).toBe(500);
        expect(log).toHaveBeenCalled();
        expect(post).not.toHaveBeenCalled();
        log.mockRestore();
    });
});
