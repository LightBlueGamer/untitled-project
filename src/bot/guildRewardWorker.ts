import type { Client } from "discord.js";
import { getPool } from "../core/database.js";

export async function processGuildReward(client: Client): Promise<boolean> {
    const connection = await getPool().connect();
    try {
        await connection.query("BEGIN");
        const result = await connection.query<{ reward_id: string; user_id: string; guild_id: string; role_id: string }>(`
            SELECT q.reward_id, q.user_id, r.guild_id, r.role_id
            FROM guild_level_role_queue q JOIN guild_level_rewards r ON r.id = q.reward_id
            WHERE q.next_attempt <= now() ORDER BY q.next_attempt, q.reward_id, q.user_id
            FOR UPDATE OF q SKIP LOCKED LIMIT 1
        `);
        const job = result.rows[0];
        if (!job) {
            await connection.query("COMMIT");
            return false;
        }
        try {
            const guild = await client.guilds.fetch(job.guild_id);
            const [member, role] = await Promise.all([guild.members.fetch(job.user_id), guild.roles.fetch(job.role_id)]);
            if (!role || role.managed || !role.editable || !member.manageable) {
                throw new Error("Member or role cannot be managed by the bot.");
            }
            await member.roles.add(role, "Server leveling reward");
            await connection.query("DELETE FROM guild_level_role_queue WHERE reward_id = $1 AND user_id = $2", [job.reward_id, job.user_id]);
        } catch (error) {
            console.error("Could not grant server reward %s to %s:", job.reward_id, job.user_id, error);
            const message = error instanceof Error ? error.message.slice(0, 240) : "Unknown Discord error";
            await connection.query(`
                UPDATE guild_level_role_queue SET attempts = attempts + 1, last_error = $3,
                    next_attempt = now() + interval '5 minutes'
                WHERE reward_id = $1 AND user_id = $2
            `, [job.reward_id, job.user_id, message]);
        }
        await connection.query("COMMIT");
        return true;
    } catch (error) {
        await connection.query("ROLLBACK");
        throw error;
    } finally { connection.release(); }
}

export function startGuildRewardWorker(client: Client): void {
    let running = false;
    const tick = async () => {
        if (running) return;
        running = true;
        try {
            for (let i = 0; i < 10; i++) {
                if (!await processGuildReward(client)) break;
            }
        } catch (error) {
            console.error("Server reward processing failed:", error);
        } finally { running = false; }
    };
    void tick();
    setInterval(() => { void tick(); }, 15_000).unref();
}
