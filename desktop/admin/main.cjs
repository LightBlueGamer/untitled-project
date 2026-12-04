const { app, BrowserWindow, dialog, ipcMain, Menu, Tray } = require("electron");
const { spawn } = require("node:child_process");
const path = require("node:path");

let window;
let tray;
let quitting = false;

function validateRequest(connection, request) {
    if (!connection || typeof connection !== "object" ||
        typeof connection.host !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9.-]*$/.test(connection.host) ||
        typeof connection.user !== "string" || !/^[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/.test(connection.user) ||
        !Number.isInteger(connection.port) || connection.port < 1 || connection.port > 65535 ||
        typeof connection.directory !== "string" || !connection.directory.startsWith("/") ||
        Array.from(connection.directory).some(char => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)) {
        throw new Error("Enter a valid SSH host, user, port, and absolute server project directory.");
    }
    if (!request || typeof request !== "object" ||
        !["tables", "browse", "update", "logs", "status", "bot-status"].includes(request.action)) {
        throw new Error("Invalid request.");
    }
}

function runSsh(connection, command, request) {
    return new Promise((resolve, reject) => {
        const ssh = spawn("ssh", [
            "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=yes",
            "-o", "ConnectTimeout=15", "-p", String(connection.port),
            `${connection.user}@${connection.host}`, command,
        ], { windowsHide: true });
        let stdout = "";
        let stderr = "";
        ssh.stdout.setEncoding("utf8").on("data", chunk => { stdout += chunk; });
        ssh.stderr.setEncoding("utf8").on("data", chunk => { stderr += chunk; });
        ssh.on("error", error => reject(new Error(`SSH failed: ${error.message}`)));
        ssh.stdin.on("error", error => {
            if (error.code !== "EPIPE") reject(error);
        });
        ssh.on("close", code => {
            if (code !== 0) return reject(new Error(stderr.trim() || `SSH exited with code ${code}`));
            resolve(stdout);
        });
        ssh.stdin.end(request ? JSON.stringify(request) : "");
    });
}

function jsonLines(source) {
    if (!source.trim()) return [];
    if (source.trim().startsWith("[")) return JSON.parse(source);
    return source.trim().split("\n").map(line => JSON.parse(line));
}

async function readProjectContainers(run) {
    const containers = jsonLines(await run("docker compose ps --all --format json"));
    if (!containers.length) throw new Error("No Docker Compose containers found in this project.");
    for (const container of containers) {
        if (typeof container.ID !== "string" || !/^[a-f0-9]{12,64}$/.test(container.ID)) throw new Error("Invalid container ID from Docker");
    }
    const running = containers.filter(container => container.State === "running");
    const [stats, sizes] = await Promise.all([
        running.length ? run(`docker stats --no-stream --format '{{json .}}' ${running.map(container => container.ID).join(" ")}`).then(jsonLines) : [],
        run(`docker inspect --size --format '{"ID":"{{.Id}}","bytes":{{.SizeRw}},"mounts":{{json .Mounts}}}' ${containers.map(container => container.ID).join(" ")}`).then(jsonLines),
    ]);
    return await Promise.all(containers.map(async container => {
        const usage = stats.find(stat => container.ID.startsWith(stat.ID));
        const size = sizes.find(item => item.ID.startsWith(container.ID));
        const mounts = await Promise.all((size?.mounts ?? []).filter(mount => mount.Type === "volume" || mount.Type === "bind").map(async mount => {
            try {
                if (container.State !== "running") throw new Error("Container is not running");
                if (typeof mount.Destination !== "string" || !mount.Destination.startsWith("/") || /[\x00-\x1f\x7f]/.test(mount.Destination)) throw new Error("Invalid mount path");
                const directory = "'" + mount.Destination.replace(/'/g, "'\\''") + "'";
                const output = await run(`docker exec ${container.ID} du -sk ${directory}`);
                const match = output.trim().match(/^(\d+)\s/);
                if (!match || !Number.isSafeInteger(Number(match[1]) * 1024)) throw new Error("Invalid disk usage response");
                return { destination: mount.Destination, bytes: Number(match[1]) * 1024, error: null };
            } catch (error) {
                return { destination: mount.Destination, bytes: null, error: error.message };
            }
        }));
        return {
            service: container.Service, name: container.Name, state: container.State,
            cpu: usage?.CPUPerc ?? null, memory: usage?.MemUsage ?? null,
            memoryPercent: usage?.MemPerc ?? null, diskIO: usage?.BlockIO ?? null,
            writableBytes: size?.bytes ?? null, mounts,
            error: container.State === "running" && !usage ? "Docker did not return resource statistics." : null,
        };
    }));
}

async function remoteRequest(connection, request) {
    validateRequest(connection, request);
    const directory = "'" + connection.directory.replace(/'/g, "'\\''") + "'";
    const run = command => runSsh(connection, `cd ${directory} && ${command}`);
    const read = async () => {
        const command = request.action === "bot-status"
            ? "docker compose exec -T bot node dist/adminCli.js"
            : "docker compose run --rm --no-deps -T --entrypoint node api dist/adminCli.js";
        const source = await runSsh(connection, `cd ${directory} && ${command}`, request);
        try {
            const response = JSON.parse(source);
            if (!response.ok) throw new Error("Unexpected server response");
            return response.result;
        } catch (error) {
            throw new Error(`Invalid server response: ${error.message}`);
        }
    };
    if (request.action !== "bot-status") return read();
    const [summary, containers] = await Promise.all([
        read().then(value => ({ value, error: null }), error => ({ value: null, error: error.message })),
        readProjectContainers(run),
    ]);
    return { summary, containers, sampledAt: new Date().toISOString() };
}

function showWindow() {
    if (window) {
        if (window.isMinimized()) window.restore();
        window.show();
        window.focus();
    }
}

const ownsInstance = app.requestSingleInstanceLock();
if (!ownsInstance) {
    app.quit();
} else app.on("second-instance", showWindow);

if (ownsInstance) app.whenReady().then(() => {
    Menu.setApplicationMenu(null);
    window = new BrowserWindow({
        width: 1200, height: 800, minWidth: 800, minHeight: 600,
        title: "Prestigious Ledger Admin",
        icon: path.join(__dirname, "icon.ico"),
        autoHideMenuBar: true,
        webPreferences: {
            preload: path.join(__dirname, "preload.cjs"),
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
        },
    });
    window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    window.webContents.on("will-navigate", event => event.preventDefault());
    window.webContents.on("will-prevent-unload", event => {
        showWindow();
        const choice = dialog.showMessageBoxSync(window, {
            type: "warning",
            buttons: ["Keep editing", "Discard and exit"],
            defaultId: 0,
            cancelId: 0,
            message: "You have unsaved changes.",
        });
        if (choice === 1) event.preventDefault();
        else quitting = false;
    });
    window.on("close", event => {
        if (!quitting) {
            event.preventDefault();
            window.hide();
        }
    });
    tray = new Tray(path.join(__dirname, "icon.ico"));
    tray.setToolTip("Prestigious Ledger Admin");
    tray.setContextMenu(Menu.buildFromTemplate([
        { label: "Open", click: showWindow },
        { type: "separator" },
        { label: "Exit", click: () => { quitting = true; app.quit(); } },
    ]));
    tray.on("click", showWindow);
    tray.on("double-click", showWindow);
    window.loadFile(path.join(__dirname, "index.html"));
}).catch(error => {
    dialog.showErrorBox("Could not start the desktop app", error.message);
    quitting = true;
    app.quit();
});

ipcMain.handle("request", (event, connection, request) => {
    if (!window || event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame) {
        throw new Error("Unauthorized request.");
    }
    return remoteRequest(connection, request);
});

app.on("before-quit", () => { quitting = true; });
