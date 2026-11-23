const { app, BrowserWindow, dialog, ipcMain, Menu, Tray } = require("electron");
const { spawn } = require("node:child_process");
const path = require("node:path");

let window;
let tray;
let quitting = false;

function remoteRequest(connection, request) {
    if (!connection || typeof connection !== "object" ||
        typeof connection.host !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9.-]*$/.test(connection.host) ||
        typeof connection.user !== "string" || !/^[a-zA-Z0-9_][a-zA-Z0-9_.-]*$/.test(connection.user) ||
        !Number.isInteger(connection.port) || connection.port < 1 || connection.port > 65535 ||
        typeof connection.directory !== "string" || !connection.directory.startsWith("/") ||
        Array.from(connection.directory).some(char => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)) {
        throw new Error("Enter a valid SSH host, user, port, and absolute server project directory.");
    }
    if (!request || typeof request !== "object" ||
        !["tables", "browse", "update", "logs", "status"].includes(request.action)) {
        throw new Error("Invalid request.");
    }
    const directory = "'" + connection.directory.replace(/'/g, "'\\''") + "'";
    const command = `cd ${directory} && docker compose run --rm --no-deps -T --entrypoint node api dist/adminCli.js`;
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
            try {
                const response = JSON.parse(stdout);
                if (!response.ok) throw new Error("Unexpected server response");
                resolve(response.result);
            } catch (error) {
                reject(new Error(`Invalid server response: ${error.message}`));
            }
        });
        ssh.stdin.end(JSON.stringify(request));
    });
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
