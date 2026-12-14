import { streamLogs, streamStatus } from "./admin/adminLive.js";

const controller = new AbortController();
const stop = () => controller.abort();
process.once("SIGINT", stop);
process.once("SIGTERM", stop);
process.stdin.once("end", stop);
process.stdin.resume();
const action = process.argv[2];
(action === "status" ? streamStatus(controller.signal) : action === "logs" ? streamLogs(controller.signal) : Promise.reject(new Error("Expected status or logs")))
    .catch(error => {
        process.stderr.write(`Live stream failed: ${error instanceof Error ? error.message : String(error)}\n`);
        process.exitCode = 1;
    }).finally(() => {
        process.removeListener("SIGINT", stop);
        process.removeListener("SIGTERM", stop);
        process.stdin.removeListener("end", stop);
        process.stdin.pause();
    });
