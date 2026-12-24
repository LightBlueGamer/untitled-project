import { afterEach, describe, expect, test, vi } from "vitest";
import { PermissionFlagsBits, type ButtonInteraction, type Message } from "discord.js";

const mocks = vi.hoisted(() => ({
    circulation: vi.fn(), findById: vi.fn(), create: vi.fn(), setMessage: vi.fn(),
    cancel: vi.fn(), expire: vi.fn(), open: vi.fn(), catch: vi.fn(), debugLog: vi.fn(),
    recordActivity: vi.fn().mockResolvedValue(undefined), aura: vi.fn().mockResolvedValue(1), report: vi.fn(),
    ...(() => {
        const channelStates = new Map<string, { chance: number; lastUserId: string }>();
        return {
            channelStates,
            getChannelState: vi.fn(async (channelId: string) => channelStates.get(channelId) ?? null),
            saveChannelState: vi.fn(async (channelId: string, state: { chance: number; lastUserId: string }) => {
                channelStates.set(channelId, { ...state });
            }),
        };
    })(),
}));
vi.mock("../src/web/debugSettings.js", () => ({ debugLog: mocks.debugLog }));
vi.mock("../src/bot/errorReporting.js", () => ({ reportBotError: mocks.report }));
vi.mock("../src/bot/companionAura.js", () => ({
    recordCompanionActivity: mocks.recordActivity,
    getCompanionAura: mocks.aura,
}));
vi.mock("../src/classes/Player.js", () => ({ default: { findById: mocks.findById } }));
vi.mock("../src/game/companions/companionStorage.js", () => ({
    getCompanionCirculation: mocks.circulation,
    createCompanionEncounter: mocks.create,
    setEncounterMessage: mocks.setMessage,
    cancelCompanionEncounter: mocks.cancel,
    expireCompanionEncounter: mocks.expire,
    getOpenCompanionEncounters: mocks.open,
    catchCompanionEncounter: mocks.catch,
    getCompanionChannelState: mocks.getChannelState,
    saveCompanionChannelState: mocks.saveChannelState,
}));

import { chooseCompanion, handleCatchButton, handleEncounterMessage, restoreCompanionEncounters } from "../src/bot/companionEncounters.js";
import { companionSelectionWeights, companions } from "../src/resources/companions.js";
import { companionSkillMultiplier, SkillEffect } from "../src/resources/skills.js";

afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
    mocks.debugLog.mockClear();
    mocks.findById.mockReset();
    mocks.getChannelState.mockClear();
    mocks.saveChannelState.mockClear();
    mocks.channelStates.clear();
    mocks.report.mockClear();
    mocks.recordActivity.mockReset().mockResolvedValue(undefined);
    mocks.aura.mockReset().mockResolvedValue(1);
});

describe("companion encounters", () => {
    test("selection uses rarity, circulation and the triggering player's companion bonus", () => {
        const catalog = Object.entries(companions);
        const weights = companionSelectionWeights([{ key: "mossprout", quantity: "100" }], companions.glimmerfox)
            .map(entry => entry.weight);
        const total = weights.reduce((sum, weight) => sum + weight, 0);
        let lower = 0;
        for (let i = 0; i < catalog.length; i++) {
            const midpoint = (lower + weights[i] / 2) / total;
            expect(chooseCompanion([{ key: "mossprout", quantity: "100" }], companions.glimmerfox, midpoint))
                .toBe(catalog[i][0]);
            lower += weights[i];
        }
    });

    test("companion skill multipliers stack only for their own effect", () => {
        const keys = ["field_notes", "lucky_trails", "keen_senses", "rare_insight", "experience_gain_1", "unknown"];
        expect(companionSkillMultiplier(keys, SkillEffect.CompanionSpawn)).toBeCloseTo(1.5);
        expect(companionSkillMultiplier(keys, SkillEffect.CompanionRarity)).toBeCloseTo(1.5);
        expect(companionSkillMultiplier([], SkillEffect.CompanionRarity)).toBe(1);
    });

    test("sender bonuses modify only that roll and preserve the shared channel counter", async () => {
        vi.spyOn(Math, "random").mockReturnValue(0.5);
        mocks.findById.mockImplementation(async (id: string) =>
            id === "skilled" ? { skills: ["field_notes", "lucky_trails"] } : null);
        const message = (id: string) => ({
            guild: {}, channelId: "channel-skill-ownership", author: { id, bot: false },
        }) as unknown as Message;
        await handleEncounterMessage(message("skilled"));
        await handleEncounterMessage(message("skilled"));
        await handleEncounterMessage(message("unskilled"));
        await handleEncounterMessage(message("skilled"));
        expect(mocks.findById).toHaveBeenCalledTimes(3);
        expect(mocks.debugLog.mock.calls.map(call => call[2])).toEqual([
            "Channel channel-skill-ownership: 1.5/1000",
            "Channel channel-skill-ownership: no roll (same sender as previous eligible message); base chance 7/1000",
            "Channel channel-skill-ownership: 7/1000",
            "Channel channel-skill-ownership: 19.5/1000",
        ]);
    });

    test("ignores bot and direct messages and surfaces activity tracking failures", async () => {
        await handleEncounterMessage({ guild: {}, author: { bot: true } } as Message);
        await handleEncounterMessage({ guild: null, author: { bot: false } } as Message);
        expect(mocks.recordActivity).not.toHaveBeenCalled();
        mocks.recordActivity.mockRejectedValueOnce(new Error("Redis unavailable"));
        await expect(handleEncounterMessage({
            guild: {}, channelId: "channel", author: { id: "player", bot: false },
        } as unknown as Message)).rejects.toThrow("Redis unavailable");
        expect(mocks.getChannelState).not.toHaveBeenCalled();
    });

    test("a spawn combines the channel aura with the sender's rarity skills and prestige", async () => {
        vi.useFakeTimers();
        mocks.aura.mockResolvedValue(1.25);
        const circulation = [{ key: "mossprout", quantity: "100" }];
        const roll = Array.from({ length: 10_000 }, (_, i) => (i + 0.5) / 10_000)
            .find(value => chooseCompanion(circulation, companions.glimmerfox, value, 1.5 * 1.1)
                !== chooseCompanion(circulation, companions.glimmerfox, value, 1.5));
        if (roll === undefined) throw new Error("No distinguishing selection roll found");
        const expected = chooseCompanion(circulation, companions.glimmerfox, roll, 1.5 * 1.1);
        vi.spyOn(Math, "random").mockReturnValue(0.5).mockReturnValueOnce(0).mockReturnValueOnce(roll);
        mocks.findById.mockResolvedValue({
            skills: ["keen_senses", "rare_insight"], equippedCompanions: ["glimmerfox"],
            prestigeCompanionRarityMultiplier: 1.1,
        });
        mocks.circulation.mockResolvedValue(circulation);
        mocks.create.mockResolvedValue({});
        mocks.setMessage.mockImplementation(async (id: string) => ({
            id, channel_id: "channel-rarity", message_id: "message", companion_key: expected,
            expires_at: new Date(Date.now() + 30_000),
        }));
        const send = vi.fn().mockResolvedValue({ id: "message", edit: vi.fn() });
        await handleEncounterMessage({
            guild: {}, channelId: "channel-rarity", author: { id: "skilled", bot: false },
            client: {}, channel: { isSendable: () => true, send },
        } as unknown as Message);
        expect(mocks.create).toHaveBeenLastCalledWith(expect.any(String), "channel-rarity", expected);
        expect(send).toHaveBeenCalledWith(expect.objectContaining({ content: expect.stringContaining(companions[expected].name) }));
        expect(send).toHaveBeenCalledWith(expect.objectContaining({ content: expect.stringContaining("Channel rarity aura: **1.25×**") }));
        expect(mocks.aura).toHaveBeenCalledWith("channel-rarity");
    });

    test("a spawn applies every equipped rarity companion's bonus", async () => {
        vi.useFakeTimers();
        mocks.aura.mockResolvedValue(1.25 * 1.5);
        const equipped = [companions.glimmerfox, companions.prismoth];
        const roll = Array.from({ length: 10_000 }, (_, i) => (i + 0.5) / 10_000)
            .find(value => chooseCompanion([], equipped, value) !== chooseCompanion([], equipped[0], value));
        if (roll === undefined) throw new Error("No distinguishing selection roll found");
        const expected = chooseCompanion([], equipped, roll);
        vi.spyOn(Math, "random").mockReturnValue(0.5).mockReturnValueOnce(0).mockReturnValueOnce(roll);
        mocks.findById.mockResolvedValue({
            skills: [], equippedCompanions: ["glimmerfox", "prismoth"],
        });
        mocks.circulation.mockResolvedValue([]);
        mocks.create.mockResolvedValue({});
        mocks.setMessage.mockImplementation(async (id: string) => ({
            id, channel_id: "channel-multiple-rarity", message_id: "message", companion_key: expected,
            expires_at: new Date(Date.now() + 30_000),
        }));
        const send = vi.fn().mockResolvedValue({ id: "message", edit: vi.fn() });
        await handleEncounterMessage({
            guild: {}, channelId: "channel-multiple-rarity", author: { id: "skilled", bot: false },
            client: {}, channel: { isSendable: () => true, send },
        } as unknown as Message);
        expect(mocks.create).toHaveBeenLastCalledWith(expect.any(String), "channel-multiple-rarity", expected);
    });

    test("rolls a variant when spawning and announces the same identity", async () => {
        vi.useFakeTimers();
        vi.spyOn(Math, "random").mockReturnValue(0.5).mockReturnValueOnce(0).mockReturnValueOnce(0).mockReturnValueOnce(0);
        mocks.findById.mockResolvedValue(null);
        mocks.circulation.mockResolvedValue([]);
        mocks.create.mockResolvedValue({});
        mocks.setMessage.mockImplementation(async (id: string) => ({
            id, channel_id: "variant-channel", message_id: "message", companion_key: "mossprout~rainbow",
            expires_at: new Date(Date.now() + 30_000),
        }));
        const edit = vi.fn();
        const send = vi.fn().mockResolvedValue({ id: "message", edit });
        await handleEncounterMessage({
            guild: {}, channelId: "variant-channel", author: { id: "one", bot: false },
            client: {}, channel: { isSendable: () => true, send },
        } as unknown as Message);
        expect(mocks.create).toHaveBeenLastCalledWith(expect.any(String), "variant-channel", "mossprout~rainbow");
        expect(send).toHaveBeenCalledWith(expect.objectContaining({ content: expect.stringContaining("Rainbow Mossprout") }));
        expect(edit).toHaveBeenCalledWith(expect.objectContaining({ content: expect.stringContaining("Rainbow Mossprout") }));
    });

    test("appearance skills change the actual roll threshold, not just its display", async () => {
        vi.useFakeTimers();
        vi.spyOn(Math, "random")
            .mockReturnValueOnce(0.00125).mockReturnValueOnce(0)
            .mockReturnValueOnce(0.00125).mockReturnValueOnce(0);
        mocks.findById.mockImplementation(async (id: string) =>
            id === "skilled" ? { skills: ["field_notes", "lucky_trails"] } : null);
        mocks.circulation.mockResolvedValue([]);
        mocks.create.mockResolvedValue({});
        mocks.setMessage.mockImplementation(async (id: string) => ({
            id, channel_id: "channel-boosted-threshold", message_id: "message", companion_key: "mossprout",
            expires_at: new Date(Date.now() + 30_000),
        }));
        const send = vi.fn().mockResolvedValue({ id: "message", edit: vi.fn() });
        const message = (id: string, channelId: string) => ({
            guild: {}, channelId, author: { id, bot: false },
            client: {}, channel: { isSendable: () => true, send },
        }) as unknown as Message;
        await handleEncounterMessage(message("unskilled", "channel-baseline-threshold"));
        expect(send).not.toHaveBeenCalled();
        await handleEncounterMessage(message("skilled", "channel-boosted-threshold"));
        expect(send).toHaveBeenCalledTimes(1);
    });

    test("prestige appearance bonus stacks with skills for the eligible sender only", async () => {
        vi.spyOn(Math, "random").mockReturnValue(0.5);
        mocks.findById.mockImplementation(async (id: string) => id === "boosted"
            ? { skills: ["field_notes"], prestigeCompanionSpawnMultiplier: 1.1 } : null);
        const message = (id: string) => ({
            guild: {}, channelId: "channel-prestige-bonus", author: { id, bot: false },
        }) as unknown as Message;
        await handleEncounterMessage(message("boosted"));
        await handleEncounterMessage(message("other"));
        expect(mocks.debugLog.mock.calls.map(call => call[2])).toEqual([
            "Channel channel-prestige-bonus: 1.375/1000",
            "Channel channel-prestige-bonus: 7/1000",
        ]);
    });

    test("eligible messages retain their order while player lookups are pending, even after an error", async () => {
        vi.spyOn(Math, "random").mockReturnValue(0.5);
        let release!: () => void;
        const pending = new Promise<void>(resolve => { release = resolve; });
        mocks.findById.mockImplementation(async (id: string) => {
            if (id === "first") await pending;
            if (id === "second") throw new Error("lookup failed");
            return null;
        });
        const message = (id: string) => ({
            guild: {}, channelId: "channel-skill-queue", author: { id, bot: false },
        }) as unknown as Message;
        const first = handleEncounterMessage(message("first"));
        const second = handleEncounterMessage(message("second"));
        const failure = expect(second).rejects.toThrow("lookup failed");
        const third = handleEncounterMessage(message("third"));
        await vi.waitFor(() =>
            expect(mocks.findById.mock.calls.map(call => call[0])).toEqual(["first"]),
        );
        release();
        await Promise.all([first, failure, third]);
        expect(mocks.findById.mock.calls.map(call => call[0])).toEqual(["first", "second", "third"]);
        expect(mocks.debugLog.mock.calls.map(call => call[2])).toEqual([
            "Channel channel-skill-queue: 1/1000",
            "Channel channel-skill-queue: 7/1000",
        ]);
    });

    test("a boosted appearance chance is capped at certainty", async () => {
        vi.useFakeTimers();
        vi.spyOn(Math, "random").mockReturnValue(0.99999);
        mocks.findById.mockImplementation(async (id: string) =>
            id === "boosted" ? { skills: ["field_notes", "lucky_trails"] } : null);
        mocks.circulation.mockResolvedValue([]);
        mocks.create.mockResolvedValue({});
        mocks.setMessage.mockImplementation(async (id: string) => ({
            id, channel_id: "channel-cap", message_id: "message", companion_key: "mossprout",
            expires_at: new Date(Date.now() + 30_000),
        }));
        const send = vi.fn().mockResolvedValue({ id: "message", edit: vi.fn() });
        const message = (id: string) => ({
            guild: {}, channelId: "channel-cap", author: { id, bot: false },
            client: {}, channel: { isSendable: () => true, send },
        }) as unknown as Message;
        for (let i = 0; i < 67; i++) await handleEncounterMessage(message(i % 2 ? "a" : "b"));
        await handleEncounterMessage(message("boosted"));
        expect(mocks.debugLog.mock.calls.at(-1)?.[2]).toBe("Channel channel-cap: 1000/1000");
        expect(send).toHaveBeenCalledTimes(1);
        await handleEncounterMessage(message("a"));
        expect(mocks.debugLog.mock.calls.at(-1)?.[2]).toBe("Channel channel-cap: 1/1000");
    });

    test("only alternating users roll and chance persists beyond 30 minutes of inactivity", async () => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
        const random = vi.spyOn(Math, "random")
            .mockReturnValueOnce(0.5).mockReturnValueOnce(0)
            .mockReturnValueOnce(0.5).mockReturnValueOnce(0.999)
            .mockReturnValueOnce(0.5).mockReturnValueOnce(0);
        const message = {
            guild: {}, channelId: "channel-chance", author: { id: "owner", bot: false },
            content: "hello",
        } as unknown as Message;
        await handleEncounterMessage(message);
        vi.advanceTimersByTime(29 * 60 * 1000);
        await handleEncounterMessage(message);
        expect(random).toHaveBeenCalledTimes(2);
        vi.advanceTimersByTime(60 * 1000);
        await handleEncounterMessage(message);
        expect(random).toHaveBeenCalledTimes(2);
        Object.assign(message, { author: { id: "other", bot: false } });
        await handleEncounterMessage(message);
        Object.assign(message, { author: { id: "owner", bot: false } });
        await handleEncounterMessage(message);
        expect(mocks.debugLog.mock.calls.map(call => call[2])).toEqual([
            "Channel channel-chance: 1/1000",
            "Channel channel-chance: no roll (same sender as previous eligible message); base chance 2/1000",
            "Channel channel-chance: no roll (same sender as previous eligible message); base chance 2/1000",
            "Channel channel-chance: 2/1000",
            "Channel channel-chance: 12/1000",
        ]);
        expect(random).toHaveBeenCalledTimes(6);
    });

    test("restores the channel chance and previous sender from persistent state", async () => {
        mocks.channelStates.set("channel-restored", { chance: 37, lastUserId: "previous-sender" });
        vi.spyOn(Math, "random").mockReturnValue(0.5);
        const message = {
            guild: { name: "A guild" }, channel: { name: "general" },
            channelId: "channel-restored", author: { id: "next-sender", username: "Alice", bot: false },
        } as unknown as Message;

        await handleEncounterMessage(message);

        expect(mocks.debugLog).toHaveBeenCalledWith(
            "chance",
            "channel-restored",
            "Channel channel-restored: 37/1000",
            { userId: "next-sender", username: "Alice", guild: "A guild", channel: "general" },
        );
        expect(mocks.channelStates.get("channel-restored")).toEqual({
            chance: 43,
            lastUserId: "next-sender",
        });
    });

    test("logs the unchanged base chance when the previous sender sends again", async () => {
        mocks.channelStates.set("channel-repeat", { chance: 37, lastUserId: "same-sender" });
        const random = vi.spyOn(Math, "random");
        const message = {
            guild: { name: "A guild" }, channel: { name: "general" }, channelId: "channel-repeat",
            author: { id: "same-sender", username: "Alice", bot: false },
        } as unknown as Message;

        await handleEncounterMessage(message);

        expect(mocks.debugLog).toHaveBeenCalledWith(
            "chance", "channel-repeat",
            "Channel channel-repeat: no roll (same sender as previous eligible message); base chance 37/1000",
            { userId: "same-sender", username: "Alice", guild: "A guild", channel: "general" },
        );
        expect(mocks.channelStates.get("channel-repeat")).toEqual({ chance: 37, lastUserId: "same-sender" });
        expect(mocks.saveChannelState).not.toHaveBeenCalled();
        expect(mocks.recordActivity).toHaveBeenCalledWith("channel-repeat", "same-sender");
        expect(mocks.findById).not.toHaveBeenCalled();
        expect(random).not.toHaveBeenCalled();
    });

    test("chance survives prolonged inactivity and still requires another user", async () => {
        vi.useFakeTimers();
        const random = vi.spyOn(Math, "random").mockReturnValue(0.5);
        const message = {
            guild: {}, channelId: "channel-activity", author: { id: "owner", bot: false },
            content: "hello",
        } as unknown as Message;
        await handleEncounterMessage(message);
        vi.advanceTimersByTime(7 * 24 * 60 * 60 * 1000);
        Object.assign(message, { author: { id: "other", bot: false } });
        await handleEncounterMessage(message);
        Object.assign(message, { author: { id: "owner", bot: false } });
        await handleEncounterMessage(message);
        expect(mocks.debugLog.mock.calls.map(call => call[2])).toEqual([
            "Channel channel-activity: 1/1000",
            "Channel channel-activity: 7/1000",
            "Channel channel-activity: 13/1000",
        ]);
        expect(random).toHaveBeenCalledTimes(6);
    });

    test("eligibility is tracked separately for each channel", async () => {
        const random = vi.spyOn(Math, "random").mockReturnValue(0.5);
        const message = {
            guild: {}, channelId: "channel-one", author: { id: "same-user", bot: false },
            content: "hello",
        } as unknown as Message;
        await handleEncounterMessage(message);
        await handleEncounterMessage(message);
        Object.assign(message, { channelId: "channel-two" });
        await handleEncounterMessage(message);
        expect(random).toHaveBeenCalledTimes(4);
    });

    test("a successful roll publishes a catch button and resets the channel chance", async () => {
        vi.useFakeTimers();
        const now = new Date("2026-01-01T00:00:00Z");
        vi.setSystemTime(now);
        vi.spyOn(Math, "random")
            .mockReturnValueOnce(0.5).mockReturnValueOnce(0.9)
            .mockReturnValueOnce(0).mockReturnValueOnce(0)
            .mockReturnValueOnce(0.5).mockReturnValueOnce(0);
        mocks.circulation.mockResolvedValue([]);
        mocks.findById.mockResolvedValue(null);
        mocks.create.mockResolvedValue({});
        mocks.setMessage.mockImplementation(async (id: string) => ({
            id, channel_id: "channel-spawn", message_id: "message",
            companion_key: "mossprout", expires_at: new Date(now.getTime() + 30_000),
        }));
        const edit = vi.fn();
        const send = vi.fn().mockResolvedValue({ id: "message", edit });
        const message = {
            guild: {}, channelId: "channel-spawn", author: { id: "owner", bot: false },
            content: "hello", reply: vi.fn(), client: {},
            channel: { isSendable: () => true, send },
        } as unknown as Message;
        await handleEncounterMessage(message);
        Object.assign(message, { author: { id: "other", bot: false } });
        await handleEncounterMessage(message);
        expect(send).toHaveBeenCalledWith(expect.objectContaining({ content: expect.stringContaining("Mossprout") }));
        const payload = edit.mock.calls[0][0];
        expect(payload.content).toContain("within 30 seconds");
        expect(payload.components[0].components[0].data.custom_id).toMatch(/^companion_catch:/);
        await handleEncounterMessage(message);
        expect(mocks.debugLog).toHaveBeenCalledTimes(3);
        Object.assign(message, { author: { id: "owner", bot: false } });
        await handleEncounterMessage(message);
        expect(mocks.debugLog.mock.calls.map(call => call[2])).toEqual([
            "Channel channel-spawn: 1/1000",
            "Channel channel-spawn: 11/1000",
            "Channel channel-spawn: no roll (same sender as previous eligible message); base chance 1/1000",
            "Channel channel-spawn: 1/1000",
        ]);
    });

    test("first interaction is queued before waiting for acknowledgement", async () => {
        let acknowledge!: () => void;
        const delayed = new Promise<void>(resolve => { acknowledge = resolve; });
        mocks.catch.mockReset().mockResolvedValueOnce("mossprout").mockResolvedValueOnce(null);
        mocks.findById.mockResolvedValueOnce({ name: "Custom name" });
        const editMessage = vi.fn();
        const firstReply = vi.fn();
        const secondReply = vi.fn();
        const base = {
            customId: "companion_catch:b9c9b0a7-2342-4c8f-a016-000000000001",
            channelId: "channel", message: { id: "message", edit: editMessage },
        };
        const first = { ...base, user: { id: "first", username: "First" }, deferReply: () => delayed, editReply: firstReply } as unknown as ButtonInteraction;
        const second = { ...base, user: { id: "second", username: "Second" }, deferReply: async () => {}, editReply: secondReply } as unknown as ButtonInteraction;
        const requests = [handleCatchButton(first), handleCatchButton(second)];
        acknowledge();
        await Promise.all(requests);
        expect(mocks.catch.mock.calls.map(call => call[3])).toEqual(["first", "second"]);
        expect(firstReply).toHaveBeenCalledWith("You caught Mossprout!");
        expect(editMessage).toHaveBeenCalledWith(expect.objectContaining({ content: "**Custom name** (<@first>) caught **Mossprout**!" }));
        expect(secondReply).toHaveBeenCalledWith(expect.stringContaining("already been caught"));
    });

    test("restores outstanding encounters and removes expired buttons", async () => {
        vi.useFakeTimers();
        const now = new Date("2026-01-01T00:00:00Z");
        vi.setSystemTime(now);
        mocks.open.mockResolvedValue([{ id: "id", channel_id: "channel", message_id: "message", companion_key: "mossprout", expires_at: new Date(now.getTime() + 1000) }]);
        mocks.expire.mockResolvedValue(true);
        const edit = vi.fn();
        const deleteMessage = vi.fn().mockResolvedValue(undefined);
        const client = { channels: { fetch: async () => ({ isTextBased: () => true, messages: { fetch: async () => ({ edit, delete: deleteMessage }) } }) } };
        await restoreCompanionEncounters(client as never);
        await vi.advanceTimersByTimeAsync(1100);
        expect(edit).toHaveBeenCalledWith({ content: "Mossprout escaped!", components: [] });
        await vi.advanceTimersByTimeAsync(60_000);
        expect(deleteMessage).toHaveBeenCalledOnce();
    });
});

describe("companion encounter channel state", () => {
    const postable = (allowed: bigint[] | null, extra: object = {}) => ({
        guild: { members: { me: { id: "bot" } } },
        channelId: "channel-permissions", author: { id: "player", bot: false }, client: {},
        channel: {
            isThread: () => false,
            isSendable: () => true,
            permissionsFor: () => allowed && { has: (needed: bigint[]) => needed.every(flag => allowed.includes(flag)) },
            ...extra,
        },
    }) as unknown as Message;

    test("saves the channel state once per roll", async () => {
        vi.spyOn(Math, "random").mockReturnValue(0.5);
        mocks.findById.mockResolvedValue(null);
        await handleEncounterMessage(postable([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.AttachFiles]));
        expect(mocks.saveChannelState).toHaveBeenCalledTimes(1);
        expect(mocks.channelStates.get("channel-permissions")).toEqual({ chance: 7, lastUserId: "player" });
    });

    test("does not roll or save where the bot cannot post", async () => {
        const random = vi.spyOn(Math, "random");
        await handleEncounterMessage(postable([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.AttachFiles]));
        await handleEncounterMessage(postable(null));
        expect(random).not.toHaveBeenCalled();
        expect(mocks.saveChannelState).not.toHaveBeenCalled();
        expect(mocks.findById).not.toHaveBeenCalled();
        expect(mocks.debugLog.mock.calls.at(-1)?.[2]).toBe("Channel channel-permissions: no roll (the bot cannot post encounters here)");
    });

    test("reports a failed spawn and cancels the encounter", async () => {
        vi.spyOn(Math, "random").mockReturnValue(0);
        mocks.findById.mockResolvedValue(null);
        mocks.circulation.mockResolvedValue([]);
        mocks.create.mockResolvedValue({});
        mocks.cancel.mockResolvedValue(undefined);
        const send = vi.fn().mockRejectedValue(new Error("Missing Access"));
        await handleEncounterMessage(postable([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.AttachFiles], { send }));
        expect(mocks.cancel).toHaveBeenCalled();
        expect(mocks.report).toHaveBeenCalledWith("Companion spawn", expect.objectContaining({ message: "Missing Access" }));
        expect(mocks.channelStates.get("channel-permissions")?.chance).toBe(1);
    });
});
