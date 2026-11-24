import { readFileSync } from "node:fs";
import { createContext, runInContext } from "node:vm";
import { describe, expect, test, vi } from "vitest";

function element() {
    return {
        textContent: "", className: "", href: "", title: "", src: "", alt: "",
        children: [] as ReturnType<typeof element>[],
        setAttribute: vi.fn(),
        addEventListener: vi.fn(),
        remove: vi.fn(),
        appendChild(item: ReturnType<typeof element>) { this.children.push(item); },
    };
}

function setup(response: { ok: boolean; data: object }, pathname = "/admin", initiallyEnabled = true) {
    const status = { textContent: "" };
    const list = element();
    const reconnect = { classList: { remove: vi.fn() } };
    const back = { classList: { remove: vi.fn() } };
    const invite = { href: "", classList: { remove: vi.fn() } };
    const title = { textContent: "" };
    const description = { textContent: "" };
    const form = { classList: { remove: vi.fn() }, addEventListener: vi.fn() };
    const settingsStatus = { textContent: "" };
    const enabled = { checked: false, addEventListener: vi.fn() };
    const channel = { value: "", children: [] as ReturnType<typeof element>[], appendChild(item: ReturnType<typeof element>) { this.children.push(item); } };
    const levelFormula = { value: "" };
    const messageFormula = { value: "" };
    const save = { disabled: false };
    const resetLevel = { addEventListener: vi.fn() };
    const resetMessage = { addEventListener: vi.fn() };
    const nodes: Record<string, unknown> = {
        "#adminStatus": status, "#adminServerList": list, "#adminReconnect": reconnect,
        "#adminBack": back, "#adminTitle": title, "#adminDescription": description, "#adminInvite": invite,
        "#guildSettings": form, "#guildSettingsStatus": settingsStatus, "#guildLevelEnabled": enabled,
        "#guildLevelChannel": channel, "#guildLevelFormula": levelFormula, "#guildMessageFormula": messageFormula,
        "#guildSettingsSave": save,
        "#resetLevelFormula": resetLevel, "#resetMessageFormula": resetMessage,
    };
    const fetch = vi.fn(async (url: string, options?: { method?: string }) => ({
        ok: response.ok, json: async () => url.endsWith("/settings")
            ? options?.method === "POST" ? { saved: true } : {
                settings: { enabled: initiallyEnabled, channelId: "9", levelFormula: "level * 100", messageFormula: "baseXp" },
                channels: [{ id: "9", name: "<general>" }],
                defaultFormulas: { levelFormula: "default", messageFormula: "baseXp" },
            }
            : response.data,
    }));
    const setGuildManagementEnabled = vi.fn();
    const context = createContext({
        document: {
            querySelector: (selector: string) => nodes[selector],
            createElement: element,
        },
        location: { pathname },
        fetch,
        window: { setGuildManagementEnabled },
        console: { error: vi.fn() },
    });
    runInContext(readFileSync("public/scripts/admin.js", "utf8"), context);
    return { status, list, reconnect, title, back, invite, fetch, form, enabled, channel, levelFormula, messageFormula, settingsStatus, resetLevel, resetMessage, setGuildManagementEnabled };
}

describe("admin server page", () => {
    test("renders accessible icon links, falls back without an icon, and handles an empty list", async () => {
        const page = setup({ ok: true, data: { servers: [
            { id: "1", name: "<server>", iconUrl: "https://cdn.discordapp.com/icon.png" },
            { id: "2", name: "Other", iconUrl: null },
        ] } });
        await vi.waitFor(() => expect(page.list.children).toHaveLength(2));
        const link = page.list.children[0].children[0];
        expect(link.href).toBe("/admin/1");
        expect(link.title).toBe("<server>");
        expect(link.setAttribute).toHaveBeenCalledWith("aria-label", "<server>");
        expect(link.children[0].src).toBe("https://cdn.discordapp.com/icon.png");
        link.children[0].addEventListener.mock.calls[0][1]();
        expect(link.textContent).toBe("<");
        expect(page.list.children[1].children[0].textContent).toBe("O");
        const empty = setup({ ok: true, data: { servers: [] } });
        await vi.waitFor(() => expect(empty.status.textContent).toContain("No servers with Manage Server permission"));
    });

    test("loads the selected server page and displays its name", async () => {
        const page = setup({ ok: true, data: { server: { id: "123", name: "<Server>" }, botInstalled: true, inviteUrl: null } }, "/admin/123");
        await vi.waitFor(() => expect(page.form.classList.remove).toHaveBeenCalledWith("hidden"));
        expect(page.fetch).toHaveBeenCalledWith("/api/admin/guilds/123", { cache: "no-store" });
        expect(page.back.classList.remove).toHaveBeenCalledWith("hidden");
        expect(page.status.textContent).toBe("");
        expect(page.invite.classList.remove).not.toHaveBeenCalled();
        expect(page.channel.children[1].textContent).toBe("#<general>");
        expect(page.channel.value).toBe("9");
        expect(page.levelFormula.value).toBe("level * 100");
        const submit = page.form.addEventListener.mock.calls.find(call => call[0] === "submit")![1];
        await submit({ preventDefault: vi.fn() });
        expect(page.fetch).toHaveBeenCalledWith("/api/admin/guilds/123/settings", expect.objectContaining({
            method: "POST",
            body: JSON.stringify({ enabled: true, channelId: "9", levelFormula: "level * 100", messageFormula: "baseXp" }),
        }));
        expect(page.settingsStatus.textContent).toBe("Settings saved.");
        page.messageFormula.value = "random(10, 20)";
        page.resetLevel.addEventListener.mock.calls[0][1]();
        page.resetMessage.addEventListener.mock.calls[0][1]();
        expect(page.levelFormula.value).toBe("default");
        expect(page.messageFormula.value).toBe("baseXp");
        expect(page.settingsStatus.textContent).toContain("Save settings");
        await submit({ preventDefault: vi.fn() });
        expect(page.fetch).toHaveBeenLastCalledWith("/api/admin/guilds/123/settings", expect.objectContaining({
            body: JSON.stringify({ enabled: true, channelId: "9", levelFormula: "default", messageFormula: "baseXp" }),
        }));
    });

    test("shows the invite when the bot is missing", async () => {
        const url = "https://discord.com/oauth2/authorize?guild_id=123";
        const page = setup({ ok: true, data: { server: { id: "123", name: "Server" }, botInstalled: false, inviteUrl: url } }, "/admin/123");
        await vi.waitFor(() => expect(page.invite.classList.remove).toHaveBeenCalledWith("hidden"));
        expect(page.invite.href).toBe(url);
        expect(page.status.textContent).toContain("refresh");
    });
    test("only enables management after leveling is saved, and disables it immediately when unchecked", async () => {
        const page = setup({ ok: true, data: { server: { id: "123", name: "Server" }, botInstalled: true } }, "/admin/123", false);
        await vi.waitFor(() => expect(page.setGuildManagementEnabled).toHaveBeenCalledWith("123", false));
        const change = page.enabled.addEventListener.mock.calls.find(call => call[0] === "change")![1];
        page.enabled.checked = true;
        change({ target: page.enabled });
        expect(page.setGuildManagementEnabled).toHaveBeenLastCalledWith("123", false);
        const submit = page.form.addEventListener.mock.calls.find(call => call[0] === "submit")![1];
        await submit({ preventDefault: vi.fn() });
        expect(page.setGuildManagementEnabled).toHaveBeenLastCalledWith("123", true);
        page.enabled.checked = false;
        change({ target: page.enabled });
        expect(page.setGuildManagementEnabled).toHaveBeenLastCalledWith("123", false);
        page.enabled.checked = true;
        change({ target: page.enabled });
        expect(page.setGuildManagementEnabled).toHaveBeenLastCalledWith("123", true);
    });
    test("shows the reconnect action when Discord access needs renewal", async () => {
        const page = setup({ ok: false, data: { error: "Please sign in again.", reconnect: true } });
        await vi.waitFor(() => expect(page.status.textContent).toBe("Please sign in again."));
        expect(page.reconnect.classList.remove).toHaveBeenCalledWith("hidden");
    });
});
