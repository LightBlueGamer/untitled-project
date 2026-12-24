import { brotliCompressSync, brotliDecompressSync, constants } from "node:zlib";

export interface ProbabilityMinute {
    minute: number;
    probabilities: Record<string, number>;
}

const FORMAT_VERSION = 1;
const WORD_BYTES = 8;
const MISSING = 0x7ff8000000000001n;

const word = new DataView(new ArrayBuffer(WORD_BYTES));

function toBits(value: number): bigint {
    word.setFloat64(0, value);
    return word.getBigInt64(0);
}

function fromBits(bits: bigint): number {
    word.setBigInt64(0, bits);
    return word.getFloat64(0);
}

const signed = (value: bigint) => BigInt.asIntN(64, value);

export function packProbabilities(rows: readonly ProbabilityMinute[]): Buffer {
    rows.forEach((row, index) => {
        if (!Number.isInteger(row.minute) || row.minute < 0 || row.minute > 59 || (index > 0 && row.minute <= rows[index - 1].minute)) {
            throw new Error("Probability minutes must be unique, ordered and within one hour");
        }
        for (const value of Object.values(row.probabilities)) {
            if (typeof value !== "number" || !Number.isFinite(value)) throw new Error("Probabilities must be finite numbers");
        }
    });
    if (!rows.length) throw new Error("There are no probabilities to pack");
    const keys = [...new Set(rows.flatMap(row => Object.keys(row.probabilities)))].sort();
    const header = Buffer.from(JSON.stringify({ minutes: rows.map(row => row.minute), keys }));
    const count = keys.length * rows.length;
    const body = Buffer.alloc(count * WORD_BYTES);
    let position = 0;
    for (const key of keys) {
        let previous = 0n;
        let previousChange = 0n;
        rows.forEach((row, index) => {
            const bits = Object.hasOwn(row.probabilities, key) ? toBits(row.probabilities[key]) : MISSING;
            const change = signed(bits - previous);
            const step = index > 1 ? signed(change - previousChange) : change;
            word.setBigInt64(0, signed((step << 1n) ^ (step >> 63n)));
            for (let byte = 0; byte < WORD_BYTES; byte++) body[byte * count + position] = word.getUint8(byte);
            position++;
            previous = bits;
            previousChange = change;
        });
    }
    const length = Buffer.alloc(4);
    length.writeUInt32LE(header.length);
    const compressed = brotliCompressSync(Buffer.concat([length, header, body]), {
        params: { [constants.BROTLI_PARAM_QUALITY]: 6 },
    });
    return Buffer.concat([Buffer.from([FORMAT_VERSION]), compressed]);
}

export function unpackProbabilities(data: Buffer, onlyKey?: string): ProbabilityMinute[] {
    if (data[0] !== FORMAT_VERSION) throw new Error(`Unknown probability block format: ${data[0]}`);
    const content = brotliDecompressSync(data.subarray(1));
    const headerEnd = 4 + content.readUInt32LE(0);
    const { minutes, keys } = JSON.parse(content.subarray(4, headerEnd).toString()) as { minutes: number[]; keys: string[] };
    const body = content.subarray(headerEnd);
    const count = keys.length * minutes.length;
    if (body.length !== count * WORD_BYTES) throw new Error("Probability block has an unexpected length");
    const rows = minutes.map(minute => ({ minute, probabilities: {} as Record<string, number> }));
    for (const [keyIndex, key] of keys.entries()) {
        if (onlyKey !== undefined && key !== onlyKey) continue;
        let position = keyIndex * minutes.length;
        let previous = 0n;
        let previousChange = 0n;
        rows.forEach((row, index) => {
            for (let byte = 0; byte < WORD_BYTES; byte++) word.setUint8(byte, body[byte * count + position]);
            position++;
            const encoded = word.getBigUint64(0);
            const step = signed((encoded >> 1n) ^ -(encoded & 1n));
            const change = index > 1 ? signed(step + previousChange) : step;
            const bits = signed(previous + change);
            if (bits !== MISSING) row.probabilities[key] = fromBits(bits);
            previous = bits;
            previousChange = change;
        });
    }
    return rows;
}

export function sameProbabilities(left: readonly ProbabilityMinute[], right: readonly ProbabilityMinute[]): boolean {
    return left.length === right.length && left.every((row, index) => {
        const other = right[index];
        const keys = Object.keys(row.probabilities);
        return row.minute === other.minute && keys.length === Object.keys(other.probabilities).length
            && keys.every(key => Object.hasOwn(other.probabilities, key) && Object.is(row.probabilities[key], other.probabilities[key]));
    });
}
