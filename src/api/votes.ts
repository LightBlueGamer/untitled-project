import { createHmac, timingSafeEqual } from "node:crypto";
import { REST, Routes } from "discord.js";
import express, { Router } from "express";
import { recordVote, type VoteEvent, type VoteReward } from "../game/players/voteStorage.js";
import { recordOpsEvent } from "../core/opsEvents.js";

export function verifyVoteSignature(body: Buffer, header: string, secret: string, now = Date.now()): boolean {
    const parts = header.split(",");
    if (parts.length !== 2) return false;
    const timestamp = /^t=(\d+)$/.exec(parts[0])?.[1];
    const signature = /^v1=([a-f0-9]{64})$/i.exec(parts[1])?.[1];
    if (!timestamp || !signature || Math.abs(now / 1000 - Number(timestamp)) > 300) return false;
    const expected = createHmac("sha256", secret).update(`${timestamp}.`).update(body).digest();
    return timingSafeEqual(expected, Buffer.from(signature, "hex"));
}

const router = Router();
const discord = new REST({ version: "10" });

async function thankVoter(vote: VoteEvent, reward: VoteReward, clientId: string): Promise<void> {
    const token = process.env.DISCORD_TOKEN;
    if (!token) throw new Error("DISCORD_TOKEN is not configured");
    const channel = await discord.setToken(token).post(Routes.userChannels(), { body: { recipient_id: vote.playerId } });
    if (!channel || typeof channel !== "object" || !("id" in channel) || typeof channel.id !== "string" || !/^\d{1,20}$/.test(channel.id)) {
        throw new Error("Discord returned an invalid DM channel");
    }
    const crates = reward.crateCount === 1 ? "a Vote Crate" : `${reward.crateCount} Vote Crates`;
    const percent = Math.round((reward.multiplier - 1) * 100);
    const boost = reward.durationMinutes > 0
        ? ` and **+${percent}% XP** from rewarded chat messages, scavenging, and XP items, plus **+${percent}% cash** from rewarded chat messages for **${reward.durationMinutes} minutes**`
        : "";
    await discord.post(Routes.channelMessages(channel.id), { body: {
        content: `Thanks for voting on Top.gg! You earned **${crates}**${boost}.\n`
            + `Use \`/lootbox open\` to open ${reward.crateCount === 1 ? "it" : "them"}. Vote again tomorrow for more rewards: <https://top.gg/bot/${clientId}/vote>`,
        nonce: vote.id,
        enforce_nonce: true,
    } });
}

router.post("/", express.raw({ type: "application/json", limit: "64kb" }), async (request, response) => {
    const secret = process.env.TOPGG_WEBHOOK_SECRET;
    const clientId = process.env.DISCORD_CLIENT_ID;
    if (!secret || !clientId) {
        console.error("Top.gg webhook is not configured");
        response.sendStatus(503);
        return;
    }
    if (!Buffer.isBuffer(request.body) || !verifyVoteSignature(request.body, request.get("x-topgg-signature") ?? "", secret)) {
        response.sendStatus(401);
        return;
    }
    let payload: unknown;
    try {
        payload = JSON.parse(request.body.toString("utf8"));
    } catch {
        response.sendStatus(400);
        return;
    }
    if (!payload || typeof payload !== "object" || !("type" in payload) || !("data" in payload)
        || !payload.data || typeof payload.data !== "object") {
        response.sendStatus(400);
        return;
    }
    const data = payload.data as Record<string, unknown>;
    const project = data.project;
    if (!project || typeof project !== "object" || !("platform_id" in project)
        || project.platform_id !== clientId || !("type" in project) || project.type !== "bot"
        || !("platform" in project) || project.platform !== "discord") {
        response.sendStatus(400);
        return;
    }
    if (payload.type === "webhook.test") {
        response.sendStatus(204);
        return;
    }
    const user = data.user;
    if (payload.type !== "vote.create" || typeof data.id !== "string" || !/^\d{1,20}$/.test(data.id)
        || typeof data.created_at !== "string" || !user || typeof user !== "object"
        || !("platform_id" in user) || typeof user.platform_id !== "string" || !/^\d{1,20}$/.test(user.platform_id)) {
        response.sendStatus(400);
        return;
    }
    const createdAt = new Date(data.created_at);
    if (!Number.isFinite(createdAt.getTime()) || createdAt.getTime() > Date.now() + 300_000) {
        response.sendStatus(400);
        return;
    }
    const vote = { id: data.id, playerId: user.platform_id, createdAt };
    let reward: VoteReward | "duplicate";
    try {
        reward = await recordVote(vote);
    } catch (error) {
        console.error("Failed to record Top.gg vote:", error);
        response.sendStatus(500);
        return;
    }
    response.sendStatus(204);
    if (reward === "duplicate") return;
    void recordOpsEvent({ source: "api", kind: "vote", title: "New vote on Top.gg", body: `User ${vote.playerId} voted and got ${reward.crateCount} Vote Crate${reward.crateCount === 1 ? "" : "s"}.` });
    try {
        await thankVoter(vote, reward, clientId);
    } catch (error) {
        console.error(`Failed to send thank-you DM for Top.gg vote ${vote.id}:`, error);
    }
});

export default router;
