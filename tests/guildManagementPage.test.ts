import { readFileSync } from "node:fs";
import { createContext, runInContext } from "node:vm";
import { expect, test, vi } from "vitest";

function node() {
    return {
        textContent: "", value: "", className: "", disabled: false,
        validity: { valid: true },
        children: [] as ReturnType<typeof node>[],
        classList: { remove: vi.fn(), toggle: vi.fn() },
        setAttribute: vi.fn(),
        addEventListener: vi.fn(),
        appendChild(child: ReturnType<typeof node>) { this.children.push(child); },
        replaceChildren() { this.children = []; },
    };
}

test("renders rewards and edits safely, and shows stale-progress errors", async () => {
    const selectors = [
        "#guildManagement", "#guildRewardStatus", "#rewardRole", "#guildRewardForm", "#guildRewardList",
        "#guildPlayerStatus", "#guildPlayers", "#guildPlayersPrevious", "#guildPlayersNext", "#guildPlayersPage",
        "#rewardPrestige", "#rewardLevel", "#adminReconnect", "#guildManagementControls", "#guildManagementDisabled",
    ];
    const nodes = Object.fromEntries(selectors.map(selector => [selector, node()]));
    const player = { userId: "123", name: "<member>", prestige: 1, level: 4, experience: 2 };
    const fetch = vi.fn(async (url: string, _options?: { method?: string; body?: string }) => {
        if (url.endsWith("/management")) return { ok: true, json: async () => ({
            canManage: true, botCanManage: true, roles: [{ id: "99", name: "<role>" }],
            rewards: [{ id: "1", prestige: 1, level: 4, roleId: "99", pending: 1, lastError: "<error>" }],
        }) };
        if (url.includes("/players?page=")) return { ok: true, json: async () => ({ players: [player], hasMore: false }) };
        if (url.endsWith("/players/123")) return { ok: false, json: async () => ({ error: "Progress changed. Refresh the leaderboard and try again." }) };
        return { ok: true, json: async () => ({ saved: true }) };
    });
    const window = { confirm: vi.fn().mockReturnValue(true), setGuildManagementEnabled: (_id: string, _enabled: boolean) => {} };
    const context = createContext({
        document: { querySelector: (selector: string) => nodes[selector], createElement: node },
        fetch, window, console: { error: vi.fn() },
    });
    runInContext(readFileSync("public/scripts/guild-management.js", "utf8"), context);
    window.setGuildManagementEnabled("1", true);
    await vi.waitFor(() => expect(nodes["#guildPlayers"].children).toHaveLength(1));
    expect(nodes["#guildRewardList"].children[0].children[0].textContent).toBe("Prestige 1 + Level 4 → <role>");
    expect(nodes["#guildRewardList"].children[0].children[1].textContent).toContain("<error>");
    const row = nodes["#guildPlayers"].children[0];
    expect(row.children[0].textContent).toBe("<member> (123)");
    row.children[2].children[0].value = "6";
    row.children[4].children[0].addEventListener.mock.calls[0][1]();
    await vi.waitFor(() => expect(nodes["#guildPlayerStatus"].textContent).toContain("Progress changed"));
    const edit = fetch.mock.calls.find(call => call[0].endsWith("/players/123"));
    expect(JSON.parse(edit![1]!.body!)).toEqual({
        before: { userId: "123", prestige: 1, level: 4, experience: 2 },
        after: { userId: "123", prestige: 1, level: 6, experience: 2 },
    });
    nodes["#rewardRole"].value = "99";
    nodes["#rewardPrestige"].value = "1";
    nodes["#rewardLevel"].value = "4";
    await nodes["#guildRewardForm"].addEventListener.mock.calls[0][1]({ preventDefault: vi.fn() });
    expect(fetch).toHaveBeenCalledWith("/api/admin/guilds/1/rewards", expect.objectContaining({
        body: JSON.stringify({ prestige: 1, level: 4, roleId: "99" }),
    }));
});

test("keeps controls disabled and does not request management data until enabled", async () => {
    const selectors = [
        "#guildManagement", "#guildManagementControls", "#guildManagementDisabled", "#guildRewardStatus", "#guildPlayerStatus",
        "#guildRewardList", "#guildPlayers", "#rewardRole", "#guildPlayersPage", "#guildRewardForm",
        "#guildPlayersPrevious", "#guildPlayersNext", "#adminReconnect",
    ];
    const nodes = Object.fromEntries(selectors.map(selector => [selector, node()]));
    let rejectManagement: (error: Error) => void = () => {};
    const fetch = vi.fn((url: string) => url.endsWith("/management")
        ? new Promise<never>((_resolve, reject) => { rejectManagement = reject; })
        : Promise.resolve({ ok: true, json: async () => ({ players: [], hasMore: false }) }));
    const window = { setGuildManagementEnabled: (_id: string, _enabled: boolean) => {} };
    const console = { error: vi.fn() };
    const context = createContext({ document: { querySelector: (selector: string) => nodes[selector] }, fetch, window, console });
    runInContext(readFileSync("public/scripts/guild-management.js", "utf8"), context);
    window.setGuildManagementEnabled("1", false);
    expect(nodes["#guildManagementControls"].disabled).toBe(true);
    expect(fetch).not.toHaveBeenCalled();
    window.setGuildManagementEnabled("1", true);
    expect(nodes["#guildManagementControls"].disabled).toBe(false);
    expect(fetch).toHaveBeenCalledOnce();
    window.setGuildManagementEnabled("1", false);
    rejectManagement(new Error("offline"));
    await vi.waitFor(() => expect(nodes["#guildManagementControls"].disabled).toBe(true));
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(nodes["#guildRewardStatus"].textContent).toBe("");
    expect(nodes["#guildPlayerStatus"].textContent).toBe("");
    expect(fetch).toHaveBeenCalledOnce();
});

test("shows a clear error rather than a JSON parser exception when enabled", async () => {
    const selectors = [
        "#guildManagement", "#guildManagementControls", "#guildManagementDisabled", "#guildRewardStatus", "#guildPlayerStatus",
        "#guildRewardList", "#guildPlayers", "#rewardRole", "#guildPlayersPage", "#guildRewardForm",
        "#guildPlayersPrevious", "#guildPlayersNext", "#adminReconnect",
    ];
    const nodes = Object.fromEntries(selectors.map(selector => [selector, node()]));
    const fetch = vi.fn(async () => ({ status: 404, json: async () => { throw new SyntaxError("Unexpected token '<'"); } }));
    const window = { setGuildManagementEnabled: (_id: string, _enabled: boolean) => {} };
    const context = createContext({ document: { querySelector: (selector: string) => nodes[selector] }, fetch, window, SyntaxError, console: { error: vi.fn() } });
    runInContext(readFileSync("public/scripts/guild-management.js", "utf8"), context);
    window.setGuildManagementEnabled("1", true);
    await vi.waitFor(() => expect(nodes["#guildPlayerStatus"].textContent).toContain("invalid response (HTTP 404)"));
    expect(nodes["#guildRewardStatus"].textContent).toContain("invalid response (HTTP 404)");
    expect(nodes["#guildRewardStatus"].textContent).not.toContain("Unexpected token");
});
