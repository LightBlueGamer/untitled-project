import { spawn } from "node:child_process";
import { createWriteStream } from "node:fs";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { StringDecoder } from "node:string_decoder";

const service = process.argv[2];
if (service !== "api" && service !== "bot") {
    throw new Error("Expected api or bot");
}

await mkdir("/var/log/prestigious", { recursive: true, mode: 0o700 });
const file = createWriteStream(join("/var/log/prestigious", "combined.log"), { flags: "a", mode: 0o600 });
const child = spawn(process.execPath, [service === "api" ? "dist/server.js" : "dist/index.js"], {
    stdio: ["ignore", "pipe", "pipe"],
});

let failed = false;
file.on("error", error => {
    failed = true;
    console.error("Could not write persistent log:", error);
    child.stdout.resume();
    child.stderr.resume();
    child.kill("SIGTERM");
    const timer = setTimeout(() => child.kill("SIGKILL"), 5_000);
    timer.unref();
    child.once("close", () => clearTimeout(timer));
});
child.on("error", error => {
    failed = true;
    console.error("Could not start service:", error);
});
for (const [source, destination, stream] of [[child.stdout, process.stdout, "stdout"], [child.stderr, process.stderr, "stderr"]] as const) {
    const decoder = new StringDecoder("utf8");
    let pending = "";
    let timer: NodeJS.Timeout | undefined;
    const record = (line: string) => {
        if (!failed && !file.write(`[${new Date().toISOString()}] [${service}] [${stream}] ${line}\n`)) {
            child.stdout.pause();
            child.stderr.pause();
        }
    };
    source.on("data", (chunk: Buffer) => {
        destination.write(chunk);
        pending += decoder.write(chunk);
        let newline: number;
        while ((newline = pending.indexOf("\n")) !== -1) {
            record(pending.slice(0, newline).replace(/\r$/, ""));
            pending = pending.slice(newline + 1);
        }
        if (pending && !timer) {
            timer = setTimeout(() => {
                if (pending) record(pending);
                pending = "";
                timer = undefined;
            }, 250);
            timer.unref();
        }
    });
    source.on("end", () => {
        if (timer) clearTimeout(timer);
        pending += decoder.end();
        if (pending) record(pending);
    });
}
file.on("drain", () => {
    child.stdout.resume();
    child.stderr.resume();
});
for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.on(signal, () => child.kill(signal));
}
child.on("close", (code, signal) => {
    process.exitCode = failed ? 1 : code ?? (signal ? 1 : 0);
    if (!file.destroyed) file.end();
});
