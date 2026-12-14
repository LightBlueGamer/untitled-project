import { open } from "node:fs/promises";
import { join } from "node:path";

export class LogShortenedError extends Error {
    constructor() { super("Log file was shortened; reload from the beginning"); }
}

export async function readLogs(directory: string, request: { offset?: number; filter?: string; tail?: boolean }) {
    if (!Number.isSafeInteger(request.offset) || (request.offset ?? -1) < 0) throw new Error("Invalid offset");
    if (typeof request.filter !== "string") throw new Error("Invalid filter");
    if (request.tail !== undefined && typeof request.tail !== "boolean") throw new Error("Invalid tail option");
    const file = await open(join(directory, "combined.log"), "r");
    try {
        const stat = await file.stat();
        let offset = request.offset!;
        if (request.tail) {
            const buffer = Buffer.alloc(65536);
            let position = stat.size;
            let newlines = 0;
            offset = 0;
            while (position > 0 && newlines <= 200) {
                const start = Math.max(0, position - buffer.length);
                const { bytesRead } = await file.read(buffer, 0, position - start, start);
                if (bytesRead !== position - start) throw new Error("Could not read log tail; reload and try again");
                for (let i = bytesRead - 1; i >= 0; i--) {
                    if (buffer[i] === 10 && ++newlines === 201) {
                        offset = start + i + 1;
                        break;
                    }
                }
                position = start;
            }
        }
        if (offset > stat.size) throw new LogShortenedError();
        const lines: string[] = [];
        const buffer = Buffer.alloc(65536);
        let pending = Buffer.alloc(0);
        let position = offset;
        const filter = request.filter.toLocaleLowerCase();
        while (position < stat.size && lines.length < 200) {
            const { bytesRead } = await file.read(buffer, 0, Math.min(buffer.length, stat.size - position), position);
            if (!bytesRead) break;
            position += bytesRead;
            pending = Buffer.concat([pending, buffer.subarray(0, bytesRead)]);
            let newline: number;
            while ((newline = pending.indexOf(10)) !== -1) {
                const line = pending.subarray(0, newline).toString("utf8").replace(/\r$/, "");
                pending = pending.subarray(newline + 1);
                offset += newline + 1;
                if (!filter || line.toLocaleLowerCase().includes(filter)) lines.push(line);
                if (lines.length === 200) break;
            }
        }
        return { lines, offset, more: lines.length === 200 && offset < stat.size, ...(request.tail ? { tail: true } : {}) };
    } finally {
        await file.close();
    }
}
