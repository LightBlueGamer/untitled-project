import { Worker } from "node:worker_threads";
import type { CompanionVariant } from "./companions.js";

export type CompanionAnimationFormat = "avif" | "webp" | "apng" | "gif";

interface AnimationJob {
    id: number;
    source: Buffer;
    variant: CompanionVariant;
    format: CompanionAnimationFormat;
    resolve: (data: Buffer) => void;
    reject: (error: Error) => void;
}

interface WorkerResponse {
    id: number;
    data?: ArrayBuffer;
    error?: { message: string };
}

interface WorkerSlot {
    worker: Worker;
    job?: AnimationJob;
}

const maxWorkers = 2;
const maxQueuedJobs = 32;
const workers: WorkerSlot[] = [];
const queue: AnimationJob[] = [];
let nextJobId = 0;

function pump(): void {
    while (queue.length > workers.filter(slot => !slot.job).length && workers.length < maxWorkers) {
        try {
            const worker = new Worker(new URL("./companionAnimationWorker.mjs", import.meta.url));
            const slot: WorkerSlot = { worker };
            workers.push(slot);
            worker.unref();
            worker.on("message", (response: WorkerResponse) => {
                if (!slot.job || response.id !== slot.job.id) {
                    retire(slot, new Error("Companion animation worker returned an unexpected response"));
                    return;
                }
                const job = slot.job;
                slot.job = undefined;
                if (response.error) job.reject(new Error(response.error.message));
                else if (response.data) job.resolve(Buffer.from(response.data));
                else job.reject(new Error("Companion animation worker returned no image data"));
                worker.unref();
                pump();
            });
            worker.on("error", error => retire(slot, error instanceof Error ? error : new Error(String(error))));
            worker.on("exit", code => {
                if (workers.includes(slot)) {
                    retire(slot, new Error(`Companion animation worker exited unexpectedly (${code})`));
                }
            });
        } catch (error) {
            queue.shift()?.reject(error instanceof Error ? error : new Error(String(error)));
        }
    }

    for (const slot of workers) {
        if (slot.job || !queue.length) continue;
        const job = queue.shift()!;
        const source = Uint8Array.from(job.source);
        slot.job = job;
        slot.worker.ref();
        try {
            slot.worker.postMessage({
                id: job.id,
                source,
                variant: job.variant,
                format: job.format,
            }, [source.buffer]);
        } catch (error) {
            retire(slot, error instanceof Error ? error : new Error(String(error)));
        }
    }
}

function retire(slot: WorkerSlot, error: Error): void {
    const index = workers.indexOf(slot);
    if (index === -1) return;
    workers.splice(index, 1);
    slot.job?.reject(error);
    slot.job = undefined;
    slot.worker.unref();
    void slot.worker.terminate().catch(terminationError => {
        console.error("Failed to terminate companion animation worker:", terminationError);
    });
    pump();
}

export function encodeCompanionAnimation(
    source: Buffer,
    variant: CompanionVariant,
    format: CompanionAnimationFormat,
): Promise<Buffer> {
    return new Promise((resolve, reject) => {
        if (queue.length >= maxQueuedJobs) {
            reject(new Error("Companion animation worker queue is full"));
            return;
        }
        queue.push({ id: nextJobId++, source, variant, format, resolve, reject });
        pump();
    });
}
