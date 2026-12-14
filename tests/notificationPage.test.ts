import { readFileSync } from "node:fs";
import { createContext, runInContext } from "node:vm";
import { describe, expect, test, vi } from "vitest";

function setup(supported = true) {
    const nodes = new Map<string, {
        innerHTML: string; textContent: string; disabled: boolean;
        classList: { add: ReturnType<typeof vi.fn>; toggle: ReturnType<typeof vi.fn> };
        addEventListener: ReturnType<typeof vi.fn>; insertAdjacentHTML: ReturnType<typeof vi.fn>;
    }>();
    const node = (selector: string) => {
        if (!nodes.has(selector)) nodes.set(selector, {
            innerHTML: "", textContent: "", disabled: false,
            classList: { add: vi.fn(), toggle: vi.fn() }, addEventListener: vi.fn(), insertAdjacentHTML: vi.fn(),
        });
        return nodes.get(selector)!;
    };
    const key = Buffer.alloc(65, 1).toString("base64url");
    let active = false;
    const subscription = {
        endpoint: "https://fcm.googleapis.com/fcm/send/test", options: { applicationServerKey: Uint8Array.from(Buffer.alloc(65, 1)).buffer },
        toJSON: () => ({ endpoint: "https://fcm.googleapis.com/fcm/send/test", keys: {} }),
        unsubscribe: vi.fn(async () => { active = false; return true; }),
    };
    const registration = { pushManager: {
        getSubscription: vi.fn(async () => active ? subscription : null),
        subscribe: vi.fn(async () => { active = true; return subscription; }),
    } };
    const request = vi.fn(async (path = "", body?: unknown) => {
        if (path === "/push") return { publicKey: key, endpoints: active ? [subscription.endpoint] : [] };
        if (path === "/push/subscribe" || path === "/push/unsubscribe") return { ok: true };
        if (path === "?before=30") return { notifications: [{ id: "29" }], unread: 2, hasMore: false };
        if (path === "/read-all" || path === "/30/read") return { ok: true };
        if (!path && body === undefined) return { notifications: [{ id: "30" }], unread: 2, hasMore: true };
        throw new Error(`Unexpected request ${path}`);
    });
    const window = {
        isSecureContext: supported, PushManager: class {}, Notification: {},
        notificationCenter: { request, cards: (items: { id: string }[]) => items.map(item => `item:${item.id}`).join(""), refresh: vi.fn() },
    };
    const navigator = { serviceWorker: {
        register: vi.fn().mockResolvedValue(registration), getRegistration: vi.fn().mockResolvedValue(registration),
    } };
    const context = createContext({
        document: { querySelector: node }, window, navigator, Notification: { permission: "default" },
        authReady: Promise.resolve({ user: { id: "me" } }), atob: (value: string) => Buffer.from(value, "base64").toString("binary"),
        Uint8Array, encodeURIComponent, console,
    });
    runInContext(readFileSync("public/scripts/device-notifications.js", "utf8"), context);
    runInContext(readFileSync("public/scripts/notifications.js", "utf8"), context);
    const click = (selector: string) => node(selector).addEventListener.mock.calls.find(([type]: [string]) => type === "click")![1];
    return { node, click, request, registration, subscription, context };
}

describe("notification inbox page", () => {
    test("loads pages and marks notifications read", async () => {
        const page = setup();
        await vi.waitFor(() => expect(page.node("#inboxList").innerHTML).toBe("item:30"));
        await page.click("#inboxMore")();
        await vi.waitFor(() => expect(page.node("#inboxList").insertAdjacentHTML).toHaveBeenCalledWith("beforeend", "item:29"));
        await page.click("#inboxReadAll")();
        expect(page.request).toHaveBeenCalledWith("/read-all", {});
    });

    test("push notifications show the payload contents and open the inbox", async () => {
        type WorkerEvent = { waitUntil: (promise: Promise<void>) => void; notification?: { close: () => void }; data?: { text: () => string } };
        const handlers = new Map<string, (event: WorkerEvent) => void>();
        const showNotification = vi.fn().mockResolvedValue(undefined);
        const existing = { url: "https://example.test/notifications", focus: vi.fn().mockResolvedValue(undefined) };
        const clients = { matchAll: vi.fn().mockResolvedValue([existing]), openWindow: vi.fn() };
        const context = createContext({
            self: { addEventListener: (type: string, handler: (event: WorkerEvent) => void) => handlers.set(type, handler),
                registration: { showNotification }, location: { origin: "https://example.test" } },
            clients, URL,
        });
        runInContext(readFileSync("public/notification-worker.js", "utf8"), context);
        let task: Promise<void> = Promise.resolve();
        handlers.get("push")!({ data: { text: () => JSON.stringify({ title: "Crop ready", body: "A crop in field 1 is ready to harvest." }) },
            waitUntil: (promise: Promise<void>) => { task = promise; } });
        await task;
        expect(showNotification).toHaveBeenCalledWith("Crop ready", expect.objectContaining({ body: "A crop in field 1 is ready to harvest." }));
        handlers.get("push")!({ data: { text: () => "not json" }, waitUntil: (promise: Promise<void>) => { task = promise; } });
        await task;
        expect(showNotification).toHaveBeenCalledWith("Prestigious", expect.objectContaining({ body: "You have a new notification." }));
        handlers.get("push")!({ waitUntil: (promise: Promise<void>) => { task = promise; } });
        await task;
        expect(showNotification).toHaveBeenLastCalledWith("Prestigious", expect.objectContaining({ body: "You have a new notification." }));
        handlers.get("notificationclick")!({ notification: { close: vi.fn() }, waitUntil: (promise: Promise<void>) => { task = promise; } });
        await task;
        expect(existing.focus).toHaveBeenCalledOnce();
        existing.url = "https://example.test/casino";
        handlers.get("notificationclick")!({ notification: { close: vi.fn() }, waitUntil: (promise: Promise<void>) => { task = promise; } });
        await task;
        expect(clients.openWindow).toHaveBeenCalledWith("/notifications");
    });

    test("subscribes only on a user click and can disable this device", async () => {
        const page = setup();
        await vi.waitFor(() => expect(page.node("#pushStatus").textContent).toContain("off"));
        expect(page.registration.pushManager.subscribe).not.toHaveBeenCalled();
        await page.click("#pushEnable")();
        expect(page.registration.pushManager.subscribe).toHaveBeenCalledOnce();
        expect(page.request).toHaveBeenCalledWith("/push/subscribe", page.subscription.toJSON());
        expect(page.node("#pushStatus").textContent).toContain("enabled");
        await runInContext("window.deviceNotifications.enable()", page.context);
        expect(page.registration.pushManager.subscribe).toHaveBeenCalledOnce();
        await page.click("#pushDisable")();
        expect(page.request).toHaveBeenCalledWith("/push/unsubscribe", { endpoint: page.subscription.endpoint });
        expect(page.subscription.unsubscribe).toHaveBeenCalledOnce();
        expect(page.node("#pushStatus").textContent).toContain("off");
    });

    test("explains unsupported browsers without requesting permission", async () => {
        const page = setup(false);
        await vi.waitFor(() => expect(page.node("#pushStatus").textContent).toContain("unavailable"));
        expect(page.registration.pushManager.subscribe).not.toHaveBeenCalled();
        await expect(runInContext("window.deviceNotifications.enable()", page.context)).rejects.toThrow("unavailable");
        expect(page.node("#pushStatus").textContent).toContain("unavailable");
    });

    test("reports a rejected browser permission and allows retry", async () => {
        const page = setup();
        await vi.waitFor(() => expect(page.node("#pushStatus").textContent).toContain("off"));
        page.registration.pushManager.subscribe.mockRejectedValueOnce(new Error("Permission denied"));
        const pending = runInContext("window.deviceNotifications.enable()", page.context);
        expect(page.registration.pushManager.subscribe).toHaveBeenCalledOnce();
        await expect(pending).rejects.toThrow("Permission denied");
        expect(page.node("#pushStatus").textContent).toContain("Permission denied");
        expect(page.request).not.toHaveBeenCalledWith("/push/subscribe", expect.anything());
        await page.click("#pushEnable")();
        expect(page.node("#pushStatus").textContent).toContain("enabled");
    });
});
