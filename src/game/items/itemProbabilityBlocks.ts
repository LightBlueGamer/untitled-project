import { createHash } from "node:crypto";
import { getPool } from "../../core/database.js";
import { describeError, recordOpsEvent } from "../../core/opsEvents.js";
import { packProbabilities, sameProbabilities, unpackProbabilities, type ProbabilityMinute } from "./itemProbabilityCodec.js";

const HOUR_MS = 60 * 60_000;
const MINUTE_MS = 60_000;
const SETTLE_MS = 5 * MINUTE_MS;
export const KEEP_ORIGINALS_MS = 7 * 24 * HOUR_MS;
const HOURS_PER_RUN = 500;
const READ_BATCH = 50;

export const probabilityBlockTables = ["item_probability_blocks", "item_probability_block_copies"] as const;
type BlockTable = typeof probabilityBlockTables[number];

interface Block {
    hour: Date;
    first_at: Date;
    minutes: string;
    data: Buffer;
    checksum: string;
}

interface ValidBlock {
    block: Block;
    rows: ProbabilityMinute[];
}

type RepairResult = "repaired" | "unrepaired" | "lost";

export function isDatabaseDamage(error: unknown): boolean {
    const code = typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
    return code === "XX001" || code === "XX002";
}

function hourOf(time: number): number {
    return Math.floor(time / HOUR_MS) * HOUR_MS;
}

function minuteMask(rows: readonly ProbabilityMinute[]): string {
    return rows.reduce((mask, row) => mask | (1n << BigInt(row.minute)), 0n).toString();
}

function blockChecksum(block: Omit<Block, "checksum">): string {
    return createHash("sha256")
        .update(`${block.hour.toISOString()}\n${block.first_at.toISOString()}\n${block.minutes}\n`)
        .update(block.data)
        .digest("hex");
}

function createBlock(hour: number, rows: readonly ProbabilityMinute[]): Block {
    const block = {
        hour: new Date(hour), first_at: new Date(hour + rows[0].minute * MINUTE_MS),
        minutes: minuteMask(rows), data: packProbabilities(rows),
    };
    return { ...block, checksum: blockChecksum(block) };
}

function validate(block: Block | undefined, onlyKey?: string): ValidBlock | null {
    if (!block || blockChecksum(block) !== block.checksum) return null;
    try {
        const rows = unpackProbabilities(block.data, onlyKey);
        return minuteMask(rows) === block.minutes ? { block, rows } : null;
    } catch {
        return null;
    }
}

async function readBlocks(table: BlockTable, hours: readonly number[]): Promise<Map<number, Block>> {
    const read = async (wanted: readonly number[]) => (await getPool().query<Block>(
        `SELECT hour, first_at, minutes::text, data, checksum FROM ${table} WHERE hour = ANY($1::timestamptz[])`,
        [wanted.map(hour => new Date(hour))],
    )).rows;
    let blocks: Block[] = [];
    try {
        blocks = await read(hours);
    } catch (error) {
        if (!isDatabaseDamage(error)) throw error;
        for (const hour of hours) {
            try {
                blocks.push(...await read([hour]));
            } catch (hourError) {
                if (!isDatabaseDamage(hourError)) throw hourError;
            }
        }
    }
    return new Map(blocks.map(block => [block.hour.getTime(), block]));
}

async function writeBlock(table: BlockTable, block: Block): Promise<boolean> {
    try {
        await getPool().query(
            `INSERT INTO ${table} (hour, first_at, minutes, data, checksum) VALUES ($1,$2,$3,$4,$5)
             ON CONFLICT (hour) DO UPDATE SET first_at=EXCLUDED.first_at, minutes=EXCLUDED.minutes, data=EXCLUDED.data, checksum=EXCLUDED.checksum`,
            [block.hour, block.first_at, block.minutes, block.data, block.checksum],
        );
    } catch (error) {
        if (!isDatabaseDamage(error)) throw error;
        return false;
    }
    const hour = block.hour.getTime();
    return validate((await readBlocks(table, [hour])).get(hour))?.block.checksum === block.checksum;
}

async function readOriginals(hour: number): Promise<ProbabilityMinute[]> {
    const result = await getPool().query<{ sampled_at: Date; probabilities: Record<string, number> }>(
        `SELECT sampled_at, probabilities FROM item_scavenge_probability_samples
         WHERE sampled_at >= $1 AND sampled_at < $2 ORDER BY sampled_at`, [new Date(hour), new Date(hour + HOUR_MS)],
    );
    return result.rows.map(row => ({ minute: (row.sampled_at.getTime() - hour) / MINUTE_MS, probabilities: row.probabilities }));
}

async function listHours(slot: number | null = null): Promise<number[]> {
    const hours = new Set<number>();
    const damage: unknown[] = [];
    for (const table of probabilityBlockTables) {
        try {
            const result = await getPool().query<{ hour: Date }>(
                `SELECT hour FROM ${table} WHERE $1::int IS NULL OR EXTRACT(HOUR FROM hour AT TIME ZONE 'UTC') = $1`, [slot],
            );
            for (const row of result.rows) hours.add(row.hour.getTime());
        } catch (error) {
            if (!isDatabaseDamage(error)) throw error;
            damage.push(error);
        }
    }
    if (damage.length === probabilityBlockTables.length) throw damage[0];
    return [...hours].sort((left, right) => left - right);
}

async function readCopies(hours: readonly number[]): Promise<Map<number, (ValidBlock | null)[]>> {
    const tables = [await readBlocks(probabilityBlockTables[0], hours), await readBlocks(probabilityBlockTables[1], hours)];
    return new Map(hours.map(hour => [hour, tables.map(blocks => validate(blocks.get(hour)))]));
}

async function findSource(hour: number, copies: readonly (ValidBlock | null)[]): Promise<Block | null> {
    const copy = copies.find(candidate => candidate !== null);
    if (copy) return copy.block;
    const originals = await readOriginals(hour);
    return originals.length ? createBlock(hour, originals) : null;
}

async function rebuildTable(table: BlockTable): Promise<boolean> {
    const client = await getPool().connect();
    try {
        await client.query("BEGIN");
        await client.query(`LOCK TABLE ${table} IN EXCLUSIVE MODE`);
        await client.query(`CREATE TEMP TABLE rebuilt_blocks (LIKE ${table}) ON COMMIT DROP`);
        const hours = await listHours();
        for (let start = 0; start < hours.length; start += READ_BATCH) {
            for (const [hour, copies] of await readCopies(hours.slice(start, start + READ_BATCH))) {
                const block = await findSource(hour, copies);
                if (!block) {
                    await client.query("ROLLBACK");
                    return false;
                }
                await client.query("INSERT INTO rebuilt_blocks (hour, first_at, minutes, data, checksum) VALUES ($1,$2,$3,$4,$5)",
                    [block.hour, block.first_at, block.minutes, block.data, block.checksum]);
            }
        }
        await client.query(`TRUNCATE ${table}`);
        await client.query(`INSERT INTO ${table} (hour, first_at, minutes, data, checksum)
            SELECT hour, first_at, minutes, data, checksum FROM rebuilt_blocks ORDER BY hour`);
        await client.query("COMMIT");
        return true;
    } catch (error) {
        await client.query("ROLLBACK").catch(() => undefined);
        console.error(`Could not rebuild ${table}:`, error);
        return false;
    } finally {
        client.release();
    }
}

async function reportRepairs(results: readonly { hour: number; result: RepairResult }[]): Promise<void> {
    const reports: [RepairResult, string][] = [
        ["repaired", "Damaged item statistics were repaired"],
        ["unrepaired", "Item statistics have only one good copy"],
        ["lost", "Item statistics need restoring from a backup"],
    ];
    for (const [result, title] of reports) {
        const hours = results.filter(entry => entry.result === result).map(entry => new Date(entry.hour).toISOString());
        if (!hours.length) continue;
        await recordOpsEvent({
            source: "api", kind: "item_stats", level: "error", title,
            body: `${hours.length} affected ${hours.length === 1 ? "hour" : "hours"}, starting ${hours[0]}.\n${hours.slice(0, 50).join("\n")}`,
        });
    }
}

async function verifyHours(hours: readonly number[]): Promise<{ hour: number; result: RepairResult }[]> {
    const results: { hour: number; result: RepairResult }[] = [];
    const rebuilt = new Map<BlockTable, boolean>();
    for (let start = 0; start < hours.length; start += READ_BATCH) {
        for (const [hour, copies] of await readCopies(hours.slice(start, start + READ_BATCH))) {
            if (copies[0] && copies[0].block.checksum === copies[1]?.block.checksum) continue;
            const source = await findSource(hour, copies);
            if (!source) {
                results.push({ hour, result: "lost" });
                continue;
            }
            let result: RepairResult = "repaired";
            for (const [index, table] of probabilityBlockTables.entries()) {
                if (copies[index]?.block.checksum === source.checksum || await writeBlock(table, source)) continue;
                if (!rebuilt.has(table)) rebuilt.set(table, await rebuildTable(table));
                if (!rebuilt.get(table) || !await writeBlock(table, source)) result = "unrepaired";
            }
            results.push({ hour, result });
        }
    }
    await reportRepairs(results);
    return results;
}

const repairing = new Set<number>();

function repairInBackground(hours: readonly number[]): void {
    const waiting = hours.filter(hour => !repairing.has(hour));
    if (!waiting.length) return;
    waiting.forEach(hour => repairing.add(hour));
    void verifyHours(waiting)
        .catch(error => recordOpsEvent({
            source: "api", kind: "item_stats", level: "error", title: "Item statistics repair failed", body: describeError(error),
        }))
        .finally(() => waiting.forEach(hour => repairing.delete(hour)));
}

export async function loadPackedProbabilities(key: string, times: readonly Date[]): Promise<Map<number, number>> {
    const wanted = new Set(times.map(time => time.getTime()));
    const found = new Map<number, number>();
    const damaged = new Set<number>();
    let missing = [...new Set(times.map(time => hourOf(time.getTime())))];
    for (const table of probabilityBlockTables) {
        const unread: number[] = [];
        for (let start = 0; start < missing.length; start += READ_BATCH) {
            const batch = missing.slice(start, start + READ_BATCH);
            const blocks = await readBlocks(table, batch);
            for (const hour of batch) {
                const copy = validate(blocks.get(hour), key);
                if (!copy) {
                    unread.push(hour);
                    damaged.add(hour);
                    continue;
                }
                for (const row of copy.rows) {
                    const time = hour + row.minute * MINUTE_MS;
                    if (wanted.has(time) && Object.hasOwn(row.probabilities, key)) found.set(time, row.probabilities[key]);
                }
            }
        }
        missing = unread;
    }
    repairInBackground([...damaged]);
    return found;
}

async function forEachHour(hours: readonly number[], action: string, task: (hour: number) => Promise<void>): Promise<number> {
    const failures: string[] = [];
    for (const hour of hours) {
        try {
            await task(hour);
        } catch (error) {
            failures.push(`${new Date(hour).toISOString()}: ${error instanceof Error ? error.message : String(error)}`);
        }
    }
    if (failures.length) throw new Error(`Could not ${action} ${failures.length} of ${hours.length} hours\n${failures.slice(0, 20).join("\n")}`);
    return hours.length;
}

export async function packItemProbabilities(now = Date.now()): Promise<number> {
    const pending = await getPool().query<{ hour: Date }>(
        `SELECT hour FROM (
             SELECT DISTINCT date_trunc('hour', sampled_at, 'UTC') AS hour FROM item_scavenge_probability_samples WHERE sampled_at < $1
         ) sampled WHERE NOT EXISTS (SELECT 1 FROM item_probability_blocks b WHERE b.hour = sampled.hour)
             AND NOT EXISTS (SELECT 1 FROM item_probability_block_copies c WHERE c.hour = sampled.hour)
         ORDER BY hour LIMIT $2`, [new Date(hourOf(now - SETTLE_MS)), HOURS_PER_RUN],
    );
    return forEachHour(pending.rows.map(row => row.hour.getTime()), "pack", async hour => {
        const originals = await readOriginals(hour);
        const block = createBlock(hour, originals);
        const unpacked = validate(block);
        if (!unpacked || !sameProbabilities(unpacked.rows, originals)) throw new Error("The packed values differ from the originals");
        for (const table of probabilityBlockTables) {
            if (!await writeBlock(table, block)) throw new Error("A stored copy could not be read back");
        }
    });
}

export async function removePackedOriginals(now = Date.now()): Promise<number> {
    const removable = await getPool().query<{ hour: Date }>(
        `SELECT DISTINCT date_trunc('hour', sampled_at, 'UTC') AS hour FROM item_scavenge_probability_samples
         WHERE sampled_at < $1 ORDER BY hour LIMIT $2`, [new Date(hourOf(now - KEEP_ORIGINALS_MS)), HOURS_PER_RUN],
    );
    return forEachHour(removable.rows.map(row => row.hour.getTime()), "remove the originals of", async hour => {
        const originals = await readOriginals(hour);
        for (const table of probabilityBlockTables) {
            const copy = validate((await readBlocks(table, [hour])).get(hour));
            if (!copy || !sameProbabilities(copy.rows, originals)) throw new Error("A packed copy does not match the originals");
        }
        await getPool().query("DELETE FROM item_scavenge_probability_samples WHERE sampled_at = ANY($1::timestamptz[])",
            [originals.map(row => new Date(hour + row.minute * MINUTE_MS))]);
    });
}

export async function checkPackedProbabilities(slot: number | null = null) {
    return verifyHours(await listHours(slot));
}

export async function maintainItemProbabilities(now = Date.now()): Promise<void> {
    await checkPackedProbabilities(new Date(now).getUTCHours());
    await packItemProbabilities(now);
    if (process.env.ITEM_STATS_REMOVE_PACKED === "true") await removePackedOriginals(now);
}
