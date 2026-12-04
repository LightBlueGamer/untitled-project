import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import path from "node:path";
import { runInNewContext } from "node:vm";
import { afterEach, describe, expect, test, vi } from "vitest";

describe("desktop window and tray", () => {
    test("hides on close, reopens from the tray, and exits only from the tray menu", async () => {
        class FakeWebContents extends EventEmitter {
            mainFrame = {};
            setWindowOpenHandler() {}
        }
        class FakeWindow extends EventEmitter {
            webContents = new FakeWebContents();
            hide = vi.fn();
            show = vi.fn();
            focus = vi.fn();
            restore = vi.fn();
            isMinimized = () => false;
            loadFile = vi.fn();
            constructor() { super(); windows.push(this); }
        }
        class FakeTray extends EventEmitter {
            setToolTip = vi.fn();
            setContextMenu = vi.fn();
            constructor() { super(); trays.push(this); }
        }
        const windows: FakeWindow[] = [];
        const trays: FakeTray[] = [];
        const app = Object.assign(new EventEmitter(), {
            requestSingleInstanceLock: () => true,
            whenReady: () => Promise.resolve(),
            quit: vi.fn(),
        });

        const menu = { setApplicationMenu: vi.fn(), buildFromTemplate: vi.fn(items => items) };
        const electron = {
            app, BrowserWindow: FakeWindow, Tray: FakeTray, Menu: menu,
            ipcMain: { handle: vi.fn() },
            dialog: { showErrorBox: vi.fn(), showMessageBoxSync: vi.fn(() => 0) },
        };
        const code = readFileSync(path.resolve("desktop/admin/main.cjs"), "utf8");
        runInNewContext(code, {
            require: (name: string) => {
                if (name === "electron") return electron;
                if (name === "node:child_process") return { spawn: vi.fn() };
                if (name === "node:path") return path;
                throw new Error(`Unexpected dependency ${name}`);
            },
            __dirname: path.resolve("desktop/admin"),
        });
        await Promise.resolve();
        const window = windows[0];
        const tray = trays[0];
        expect(menu.setApplicationMenu).toHaveBeenCalledWith(null);
        const close = { preventDefault: vi.fn() };
        window.emit("close", close);
        expect(close.preventDefault).toHaveBeenCalledOnce();
        expect(window.hide).toHaveBeenCalledOnce();
        tray.emit("click");
        expect(window.show).toHaveBeenCalledOnce();
        const keepEditing = { preventDefault: vi.fn() };
        window.webContents.emit("will-prevent-unload", keepEditing);
        expect(keepEditing.preventDefault).not.toHaveBeenCalled();
        electron.dialog.showMessageBoxSync.mockReturnValueOnce(1);
        const discard = { preventDefault: vi.fn() };
        window.webContents.emit("will-prevent-unload", discard);
        expect(discard.preventDefault).toHaveBeenCalledOnce();
        const items = menu.buildFromTemplate.mock.calls[0][0];
        items.find((item: { label?: string }) => item.label === "Exit").click();
        expect(app.quit).toHaveBeenCalledOnce();
        const finalClose = { preventDefault: vi.fn() };
        window.emit("close", finalClose);
        expect(finalClose.preventDefault).not.toHaveBeenCalled();
    });
});

describe("desktop JSON editor and logs", () => {
    class Element {
        children: Element[] = [];
        parent: Element | null = null;
        listeners: Record<string, () => void> = {};
        attributes: Record<string, string> = {};
        value = "";
        textContent = "";
        disabled = false;
        className = "";
        open = false;
        constructor(public tag: string) {}
        append(...children: Element[]) {
            for (const child of children) { child.parent = this; this.children.push(child); }
        }
        prepend(child: Element) { child.parent = this; this.children.unshift(child); }
        add(child: Element) { this.append(child); }
        replaceChildren(...children: Element[]) { this.children = []; this.append(...children); }
        replaceWith(child: Element) {
            if (!this.parent) throw new Error("Missing parent");
            child.parent = this.parent;
            this.parent.children[this.parent.children.indexOf(this)] = child;
        }
        setAttribute(name: string, value: string) { this.attributes[name] = value; }
        addEventListener(name: string, listener: () => void) { this.listeners[name] = listener; }
        fire(name: string) { this.listeners[name]?.(); }
        find(predicate: (element: Element) => boolean): Element[] {
            return [...(predicate(this) ? [this] : []), ...this.children.flatMap(child => child.find(predicate))];
        }
    }
    class Option extends Element {
        constructor(text: string, value: string) { super("option"); this.textContent = text; this.value = value; }
    }
    const code = readFileSync(path.resolve("desktop/admin/renderer.js"), "utf8");
    const helpers = runInNewContext(
        `${code.slice(code.indexOf("function parseJsonTree"), code.indexOf("const saved"))}
        ({ parseJsonTree, serializeJsonTree, createJsonEditor, formatLogLine });`,
        { document: { createElement: (tag: string) => new Element(tag) }, Option, window: { confirm: () => true } },
    ) as {
        parseJsonTree: (source: string) => unknown;
        serializeJsonTree: (node: unknown) => string;
        createJsonEditor: (source: string, editable: boolean, changed: () => void) => {
            container: Element; value: () => string; validNumbers: () => boolean; uniqueKeys: () => boolean;
        };
        formatLogLine: (line: string) => string;
    };

    test("round trips nested JSON without losing large or precise numbers", () => {
        const source = '{"escaped\\"key":[900719925474099312345,0.1234567890123456789,-1.2e+400,true,null,"hi\\nthere",{}]}';
        expect(helpers.serializeJsonTree(helpers.parseJsonTree(source))).toBe(source);
    });

    test("edits nested values, adds and removes entries, and validates numbers and duplicate JSONB keys", () => {
        const changed = vi.fn();
        const editor = helpers.createJsonEditor('{"items":[{"amount":900719925474099312345}],"name":"old"}', true, changed);
        const inputs = () => editor.container.find(element => element.tag === "input");
        const amount = inputs().find(element => element.attributes["aria-label"] === "number value")!;
        amount.value = "1,2";
        amount.fire("input");
        expect(editor.validNumbers()).toBe(false);
        amount.value = "123456789012345678901";
        amount.fire("input");
        const name = inputs().find(element => element.attributes["aria-label"] === "string value")!;
        name.value = "new";
        name.fire("input");
        expect(editor.value()).toBe('{"items":[{"amount":123456789012345678901}],"name":"new"}');
        const add = editor.container.find(element => element.textContent === "Add property").at(-1)!;
        add.fire("click");
        const newKey = inputs().filter(element => element.attributes["aria-label"] === "Object key").at(-1)!;
        newKey.value = "name";
        newKey.fire("input");
        expect(editor.uniqueKeys()).toBe(false);
        const remove = editor.container.find(element => element.textContent === "Remove").at(-1)!;
        remove.fire("click");
        expect(editor.uniqueKeys()).toBe(true);
        expect(editor.value()).toBe('{"items":[{"amount":123456789012345678901}],"name":"new"}');
        expect(changed).toHaveBeenCalled();
    });

    test("read-only trees do not expose editing controls", () => {
        const editor = helpers.createJsonEditor('{"nested":[false]}', false, vi.fn());
        expect(editor.container.find(element => element.textContent === "Add property" || element.textContent === "Add item")).toHaveLength(0);
        expect(editor.container.find(element => element.tag === "input" || element.tag === "select" || element.tag === "button").every(element => element.disabled)).toBe(true);
    });

    test("changes JSON null into an array and adds typed values", () => {
        const editor = helpers.createJsonEditor("null", true, vi.fn());
        const rootType = editor.container.find(element => element.attributes["aria-label"] === "JSON value type")[0];
        rootType.value = "array";
        rootType.fire("change");
        editor.container.find(element => element.textContent === "Add item")[0].fire("click");
        const itemType = editor.container.find(element => element.attributes["aria-label"] === "JSON value type")[1];
        itemType.value = "boolean";
        itemType.fire("change");
        const value = editor.container.find(element => element.attributes["aria-label"] === "boolean value")[0];
        value.value = "true";
        value.fire("change");
        expect(editor.value()).toBe("[true]");
    });

    test("formats debug entries while leaving other and malformed lines untouched", () => {
        const prefix = "[2026-11-23T21:28:46.533Z] [bot] [stdout] [debug:chance]";
        expect(helpers.formatLogLine(`${prefix} {"timestamp":"2026-11-23T21:28:46.533Z","topic":"chance","message":"47/1000","userId":"123","channel":"town-square"}`))
            .toBe(`${prefix} 47/1000\n    userId: 123 | channel: town-square`);
        expect(helpers.formatLogLine(`${prefix} not json`)).toBe(`${prefix} not json`);
        const ordinary = "[time] [api] [stderr] {\"message\":\"error\"}";
        expect(helpers.formatLogLine(ordinary)).toBe(ordinary);
        expect(helpers.formatLogLine(`${prefix} {"timestamp":"later","topic":"other","message":"ok"}`))
            .toContain("timestamp: later | topic: other");
    });
});

describe("live desktop logs", () => {
    afterEach(() => vi.useRealTimers());

    function setup() {
        vi.useFakeTimers();
        class Element {
            value = "";
            textContent = "";
            checked = false;
            disabled = false;
            hidden = false;
            scrollHeight = 0;
            scrollTop = 0;
            clientHeight = 0;
            classList = { toggle: vi.fn() };
            listeners: Record<string, () => void> = {};
            addEventListener(event: string, handler: () => void) { this.listeners[event] = handler; }
            fire(event: string) { this.listeners[event]?.(); }
            append(node: { textContent: string }) {
                if (node instanceof Element) this.children.push(node);
                else this.textContent += node.textContent;
            }
            children: Element[] = [];
            replaceChildren(...children: Element[]) { this.children = children; this.textContent = ""; }
            setAttribute() {}
        }
        const elements = new Map<string, Element>();
        const element = (id: string) => {
            if (!elements.has(id)) elements.set(id, new Element());
            return elements.get(id)!;
        };
        element("host").value = "server";
        element("user").value = "admin";
        element("port").value = "22";
        element("directory").value = "/app";
        element("live").checked = true;
        element("database").hidden = true;
        element("monitor").hidden = true;
        const listeners: Record<string, () => void> = {};
        const document = {
            hidden: false,
            getElementById: element,
            querySelectorAll: () => [],
            createTextNode: (text: string) => ({ textContent: text }),
            createElement: () => new Element(),
            addEventListener: (event: string, handler: () => void) => { listeners[event] = handler; },
        };
        const request = vi.fn();
        const window = {
            admin: { request }, addEventListener: vi.fn(),
            setTimeout, clearTimeout, confirm: () => true,
        };
        const code = readFileSync(path.resolve("desktop/admin/renderer.js"), "utf8");
        const api = runInNewContext(`${code}\n({ setConnectionStatus, loadLogs, loadStatus })`, {
            document, window, localStorage: { getItem: () => null }, Option: class {},
        }) as { setConnectionStatus: (active: boolean, message: string) => void; loadLogs: (reset: boolean, tail?: boolean) => Promise<void>; loadStatus: () => Promise<void> };
        api.setConnectionStatus(true, "Connected");
        return { api, document, element, listeners, request };
    }

    test("loads the latest lines and polls from the last offset only while visible", async () => {
        const { api, document, element, listeners, request } = setup();
        request.mockResolvedValueOnce({ lines: ["first"], offset: 10, more: false, tail: true })
            .mockResolvedValueOnce({ lines: ["second"], offset: 20, more: false })
            .mockResolvedValueOnce({ lines: ["third"], offset: 30, more: false });
        element("filter").value = "match";
        await api.loadLogs(true, true);
        expect(request.mock.calls[0][1]).toEqual({ action: "logs", filter: "match", offset: 0, tail: true });
        await vi.advanceTimersByTimeAsync(5000);
        expect(request.mock.calls[1][1]).toEqual({ action: "logs", filter: "match", offset: 10 });
        expect(element("log-output").textContent).toBe("first\nsecond\n");
        document.hidden = true;
        listeners.visibilitychange();
        await vi.advanceTimersByTimeAsync(15000);
        expect(request).toHaveBeenCalledTimes(2);
        document.hidden = false;
        listeners.visibilitychange();
        await vi.advanceTimersByTimeAsync(5000);
        expect(element("log-output").textContent).toBe("first\nsecond\nthird\n");
    });

    test("ignores an in-flight live response after switching to history", async () => {
        const { api, element, request } = setup();
        let finish: (value: { lines: string[]; offset: number; more: boolean }) => void = () => {};
        request.mockResolvedValueOnce({ lines: ["latest"], offset: 10, more: false, tail: true })
            .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
            .mockResolvedValueOnce({ lines: ["old"], offset: 5, more: true });
        await api.loadLogs(true, true);
        await vi.advanceTimersByTimeAsync(5000);
        element("history").fire("click");
        await vi.advanceTimersByTimeAsync(0);
        finish({ lines: ["stale"], offset: 20, more: false });
        await vi.advanceTimersByTimeAsync(0);
        expect(element("log-output").textContent).toBe("old\n");
        expect(element("live").checked).toBe(false);
        await vi.advanceTimersByTimeAsync(10000);
        expect(request).toHaveBeenCalledTimes(3);
    });

    test("reports unsupported servers and stops polling after failures", async () => {
        const { api, element, request } = setup();
        request.mockResolvedValueOnce({ lines: ["old"], offset: 10, more: false });
        await api.loadLogs(true, true);
        expect(element("log-status").textContent).toContain("server does not support live log viewing");
        expect(element("live").checked).toBe(false);
        await vi.advanceTimersByTimeAsync(10000);
        expect(request).toHaveBeenCalledOnce();
    });

    test("surfaces a live polling failure and stops retrying", async () => {
        const { api, element, request } = setup();
        request.mockResolvedValueOnce({ lines: ["latest"], offset: 10, more: false, tail: true })
            .mockRejectedValueOnce(new Error("SSH unavailable"));
        await api.loadLogs(true, true);
        await vi.advanceTimersByTimeAsync(5000);
        expect(element("log-status").textContent).toContain("SSH unavailable");
        expect(element("live").checked).toBe(false);
        await vi.advanceTimersByTimeAsync(10000);
        expect(request).toHaveBeenCalledTimes(2);
    });

    test("renders bot statistics and per-container usage, polling only while visible", async () => {
        const { api, document, element, listeners, request } = setup();
        element("monitor").hidden = false;
        element("logs").hidden = true;
        request.mockResolvedValue({
            summary: { value: { bot: { uptimeSeconds: 90061, ready: true, guildCount: 2 }, members: { value: 3, error: null, updatedAt: "2026-12-03T19:00:00Z" } }, error: null },
            containers: [
                { service: "bot", name: "project-bot-1", state: "running", cpu: "2.50%", memory: "20MiB / 1GiB", memoryPercent: "2%", writableBytes: 1024, diskIO: "1MB / 2MB", mounts: [{ destination: "/logs", bytes: 2048, error: null }] },
                { service: "redis", name: "project-redis-1", state: "exited", cpu: null, memory: null, writableBytes: 0, diskIO: null, mounts: [] },
            ],
            sampledAt: "2026-12-03T19:00:00Z",
        });
        await api.loadStatus();
        expect(element("bot-uptime").textContent).toBe("1d 1h 1m 1s");
        expect(element("bot-guilds").textContent).toBe("2");
        expect(element("bot-humans").textContent).toBe("3");
        const rows = element("container-rows").children;
        expect(rows).toHaveLength(2);
        expect(rows[0].children[2].textContent).toBe("2.50%");
        expect(rows[0].children[5].textContent).toContain("/logs: 2.0 KiB");
        expect(rows[1].children[2].textContent).toBe("Unavailable");
        await vi.advanceTimersByTimeAsync(15000);
        expect(request).toHaveBeenCalledTimes(2);
        document.hidden = true;
        listeners.visibilitychange();
        await vi.advanceTimersByTimeAsync(30000);
        expect(request).toHaveBeenCalledTimes(2);
    });

    test("discards stale status responses and clears old numbers after a failed refresh", async () => {
        const { api, element, request } = setup();
        let finish: (value: unknown) => void = () => {};
        request.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
        const pending = api.loadStatus();
        api.setConnectionStatus(false, "Disconnected");
        finish({ invalid: true });
        await pending;
        expect(element("bot-uptime").textContent).toBe("Unavailable");
        api.setConnectionStatus(true, "Connected");
        element("bot-guilds").textContent = "old";
        request.mockRejectedValueOnce(new Error("SSH unavailable"));
        await api.loadStatus();
        expect(element("bot-guilds").textContent).toBe("Unavailable");
        expect(element("monitor-message").textContent).toContain("SSH unavailable");
        await vi.advanceTimersByTimeAsync(30000);
        expect(request).toHaveBeenCalledTimes(2);
    });

    test("a failed manual refresh cancels the previously scheduled automatic refresh", async () => {
        const { api, element, request } = setup();
        element("monitor").hidden = false;
        request.mockResolvedValueOnce({ summary: { value: null, error: "Bot offline" }, containers: [], sampledAt: "2026-12-03T19:00:00Z" })
            .mockRejectedValueOnce(new Error("Connection lost"));
        await api.loadStatus();
        await api.loadStatus();
        expect(element("monitor-message").textContent).toContain("Automatic updates stopped");
        await vi.advanceTimersByTimeAsync(30000);
        expect(request).toHaveBeenCalledTimes(2);
    });
});

describe("Compose container monitoring", () => {
    const code = readFileSync(path.resolve("desktop/admin/main.cjs"), "utf8");
    const { readProjectContainers } = runInNewContext(
        `${code.slice(code.indexOf("function jsonLines"), code.indexOf("async function remoteRequest"))}\n({ readProjectContainers })`,
    ) as { readProjectContainers: (run: (command: string) => Promise<string>) => Promise<Array<{ service: string; cpu: string | null; writableBytes: number; mounts: Array<{ bytes: number | null; error: string | null }> }>> };

    test("scopes Docker stats to project IDs and measures database and shared mounts", async () => {
        const bot = "a".repeat(64);
        const postgres = "b".repeat(64);
        const stopped = "c".repeat(64);
        const run = vi.fn(async (command: string) => {
            if (command.startsWith("docker compose ps")) return JSON.stringify([
                { ID: bot, Service: "bot", Name: "bot", State: "running" },
                { ID: postgres, Service: "postgres", Name: "postgres", State: "running" },
                { ID: stopped, Service: "api", Name: "api", State: "exited" },
            ]);
            if (command.startsWith("docker stats")) return [bot, postgres].map(ID => JSON.stringify({ ID: ID.slice(0, 12), CPUPerc: "1%", MemUsage: "10MiB / 1GiB", MemPerc: "1%", BlockIO: "0B / 0B" })).join("\n");
            if (command.startsWith("docker inspect")) return [bot, postgres, stopped].map(ID => JSON.stringify({ ID, bytes: 123, mounts: [{ Type: "volume", Destination: ID === postgres ? "/var/lib/postgresql" : "/var/log/prestigious" }] })).join("\n");
            if (command.includes(postgres)) throw new Error("Permission denied");
            return "12\t/var/log/prestigious\n";
        });
        const result = await readProjectContainers(run);
        const statsCommand = run.mock.calls.find(([command]) => command.startsWith("docker stats"))![0];
        expect(statsCommand).toContain(bot);
        expect(statsCommand).toContain(postgres);
        expect(statsCommand).not.toContain(stopped);
        expect(result[0].mounts[0].bytes).toBe(12288);
        expect(result[1].mounts[0].error).toBe("Permission denied");
        expect(result[2].cpu).toBeNull();
        expect(result[2].mounts[0].error).toContain("not running");
        expect(result[0].writableBytes).toBe(123);
    });

    test("rejects unexpected container IDs before constructing Docker commands", async () => {
        const run = vi.fn().mockResolvedValue('{"ID":"$(bad-command)","State":"running"}');
        await expect(readProjectContainers(run)).rejects.toThrow("Invalid container ID");
        expect(run).toHaveBeenCalledOnce();
    });
});

