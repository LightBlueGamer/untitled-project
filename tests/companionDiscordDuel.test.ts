import { beforeEach, describe, expect, test, vi } from "vitest";
import { MessageFlags, type ButtonInteraction, type ChatInputCommandInteraction, type Client } from "discord.js";
import { BATTLE_RULES, companionBattleView, companionDuelView, newCompanionDuel } from "../src/game/companions/companionBattle.js";

const mocks = vi.hoisted(() => ({
    create: vi.fn(), accept: vi.fn(), cancel: vi.fn(), get: vi.fn(), status: vi.fn(), update: vi.fn(),
    messages: vi.fn(), views: vi.fn(), remove: vi.fn(), track: vi.fn(),
    getPractice: vi.fn(), startPractice: vi.fn(), updatePractice: vi.fn(),
    practiceMessages: vi.fn(), removePractice: vi.fn(), trackPractice: vi.fn(),
}));
vi.mock("../src/game/companions/companionDuelStorage.js", () => ({
    MAX_DUEL_WAGER: 4503599627370495,
    createDuelChallenge: mocks.create, acceptDuelChallenge: mocks.accept, cancelDuelChallenge: mocks.cancel,
    getDuel: mocks.get, getDuelStatus: mocks.status, updateDuel: mocks.update,
    getDiscordDuelMessages: mocks.messages, getDiscordDuelViews: mocks.views,
    removeDiscordDuelMessage: mocks.remove, trackDiscordDuelMessage: mocks.track,
}));
vi.mock("../src/game/companions/companionBattleStorage.js", async importOriginal => ({
    ...await importOriginal<typeof import("../src/game/companions/companionBattleStorage.js")>(),
    getBattle: mocks.getPractice, startBattle: mocks.startPractice, updateBattle: mocks.updatePractice,
    getDiscordPracticeMessages: mocks.practiceMessages, removeDiscordPracticeMessage: mocks.removePractice,
    trackDiscordPracticeMessage: mocks.trackPractice,
}));

import command from "../src/bot/commands/battle.js";
import { duelBoard, handleDuelButton, handlePracticeButton, practiceBattle, practiceBoard, syncDiscordDuels } from "../src/bot/companionDuels.js";
import { companionBattleImage } from "../src/bot/companionBattleImage.js";
import { BattleRequestError } from "../src/game/companions/companionBattleStorage.js";

const id = "c9075a97-286d-4c5f-9f62-80de812de3c0";
function views() {
    const battle = newCompanionDuel(["mossprout", "coinling"], ["sparkit", "pebblepup"]);
    const base = {
        id, revision: 0, mode: "pvp" as const, rules: BATTLE_RULES, submitted: false, opponentSubmitted: false,
        deadline: new Date("2026-01-01T00:01:00Z"), serverNow: new Date("2026-01-01T00:00:00Z"), wager: 20, reason: null,
    };
    return {
        first: { ...base, battle: companionDuelView(battle, "player", { id: "two", name: "Two" }) },
        second: { ...base, battle: companionDuelView(battle, "bot", { id: "one", name: "One" }) },
        opponent: "two",
    };
}
beforeEach(() => {
    Object.values(mocks).forEach(mock => mock.mockReset());
    mocks.messages.mockResolvedValue([]);
    mocks.get.mockResolvedValue(views().first);
    mocks.update.mockResolvedValue({ ...views().first, submitted: true });
    mocks.create.mockResolvedValue({ id });
    mocks.getPractice.mockResolvedValue(null);
    mocks.practiceMessages.mockResolvedValue([]);
});

describe("Discord practice battles", () => {
    function practice() {
        const battle = newCompanionDuel(["mossprout", "coinling"], ["sparkit", "pebblepup"]);
        battle.opponent = { id: "two", name: "Other" };
        return { id, revision: 0, rules: BATTLE_RULES, battle: companionBattleView(battle) };
    }

    test("starts a public practice battle and keeps both hidden benches out of the image data", async () => {
        mocks.startPractice.mockResolvedValue(practice());
        const editReply = vi.fn().mockResolvedValue({ id: "board" });
        const deferReply = vi.fn();
        await command.execute({
            inGuild: () => true, deferReply, user: { id: "one" }, editReply, channelId: "channel", client: {},
            options: { getSubcommand: () => "practice" },
        } as unknown as ChatInputCommandInteraction);
        expect(mocks.startPractice).toHaveBeenCalledWith("one", { channelId: "channel", messageId: "board" });
        expect(deferReply.mock.calls[0][0]).toEqual({});
        const board = practiceBoard(practice(), "One");
        expect(JSON.stringify(board)).not.toContain("Pebblepup");
        expect(JSON.stringify(board)).not.toContain("Coinling");
        expect(board.top.roster[1]).toBeNull();
        expect(board.bottom.roster[1]).toBeNull();
        expect(practiceBoard(practice(), "One", [0, 1]).bottom.roster[1]?.name).toBe("Coinling");
        expect((await companionBattleImage(board)).subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
        const longLog = await companionBattleImage({ ...board, log: Array.from({ length: 10 }, (_, index) => `Battle event ${index}`) });
        expect(longLog.readUInt32BE(20)).toBeGreaterThanOrEqual(940);
    });

    test("resumes a website practice battle instead of showing the duel lobby", async () => {
        mocks.getPractice.mockResolvedValue(practice());
        const editReply = vi.fn();
        await command.execute({
            inGuild: () => true, deferReply: vi.fn(), user: { id: "one" }, editReply,
            channelId: "channel", client: {}, channel: { isSendable: () => true, send: async () => ({ channelId: "channel", id: "board" }) },
            options: { getSubcommand: () => "view" },
        } as unknown as ChatInputCommandInteraction);
        expect(editReply.mock.calls[0][0]).toContain("/channel/board");
        expect(mocks.status).not.toHaveBeenCalled();
    });

    test("disables unaffordable moves and knocked-out switches, and shows battle results", async () => {
        const current = practice();
        current.battle.player.team[0].stamina = 0;
        current.battle.player.team[1].hp = 0;
        const response = practiceBattle(current, "one");
        const moves = response.components[0].toJSON().components;
        expect([moves[0].disabled, moves[1].disabled, moves[2].disabled, moves[3].disabled]).toEqual([true, true, false, false]);
        expect(response.components[1].toJSON().components[0].disabled).toBe(true);
        mocks.updatePractice.mockResolvedValue({ ...current, battle: { ...current.battle, result: "win" } });
        const editReply = vi.fn();
        await handlePracticeButton({
            user: { id: "one" }, deferUpdate: vi.fn(), editReply,
            customId: `practice:move:${id}:0:one:rest`,
        } as unknown as ButtonInteraction);
        expect(editReply.mock.calls[0][0].embeds[0].toJSON().title).toBe("Victory!");
        expect(editReply.mock.calls[0][0].components).toHaveLength(0);
    });

    test("updates the same private message and rejects stale or foreign controls", async () => {
        const next = { ...practice(), revision: 1 };
        mocks.updatePractice.mockResolvedValue(next);
        const editReply = vi.fn();
        const deferUpdate = vi.fn();
        const base = { user: { id: "one" }, deferUpdate, editReply };
        await handlePracticeButton({ ...base, customId: `practice:move:${id}:0:one:switch:1` } as unknown as ButtonInteraction);
        expect(mocks.updatePractice).toHaveBeenCalledWith("one", id, 0, { move: "switch", slot: 1 });
        expect(deferUpdate).toHaveBeenCalled();
        expect(editReply.mock.calls[0][0].components[0].toJSON().components[0].custom_id).toContain(":1:one:");
        mocks.updatePractice.mockClear();
        await handlePracticeButton({ ...base, customId: `practice:move:${id}:0:two:attack` } as unknown as ButtonInteraction);
        expect(mocks.updatePractice).not.toHaveBeenCalled();
        expect(editReply.mock.calls[1][0].content).toContain("not yours");
        mocks.updatePractice.mockRejectedValueOnce(new BattleRequestError("Battle changed.", 409));
        await handlePracticeButton({ ...base, customId: `practice:move:${id}:0:one:attack` } as unknown as ButtonInteraction);
        expect(editReply.mock.calls[2][0].content).toContain("Battle changed.");
    });

    test("allows canceling or confirming a practice forfeit", async () => {
        const current = practice();
        mocks.getPractice.mockResolvedValue(current);
        mocks.updatePractice.mockResolvedValue({ ...current, battle: { ...current.battle, result: "forfeit" } });
        const editReply = vi.fn();
        const base = { user: { id: "one" }, deferUpdate: vi.fn(), editReply };
        await handlePracticeButton({ ...base, customId: `practice:forfeit:${id}:0:one` } as unknown as ButtonInteraction);
        expect(mocks.updatePractice).not.toHaveBeenCalled();
        expect(editReply.mock.calls[0][0].content).toContain("Forfeit");
        await handlePracticeButton({ ...base, customId: `practice:cancel:${id}:0:one` } as unknown as ButtonInteraction);
        expect(editReply.mock.calls[1][0].embeds[0].toJSON().title).toContain("Round 1");
        await handlePracticeButton({ ...base, customId: `practice:confirm:${id}:0:one` } as unknown as ButtonInteraction);
        expect(mocks.updatePractice).toHaveBeenCalledWith("one", id, 0, "forfeit");
        expect(editReply.mock.calls[2][0].embeds[0].toJSON().title).toBe("Battle forfeited.");
        expect(editReply.mock.calls[2][0].components).toHaveLength(0);
    });

    test("only the owner can open private practice controls from the public board", async () => {
        mocks.getPractice.mockResolvedValue(practice());
        const editReply = vi.fn();
        const base = { deferReply: vi.fn(), editReply, user: { id: "two" } };
        await handlePracticeButton({ ...base, customId: `practice:open:${id}:one` } as unknown as ButtonInteraction);
        expect(mocks.getPractice).not.toHaveBeenCalled();
        expect(editReply).toHaveBeenCalledWith(expect.stringContaining("Only the player"));
        await handlePracticeButton({ ...base, user: { id: "one" }, customId: `practice:open:${id}:one` } as unknown as ButtonInteraction);
        expect(editReply.mock.calls[1][0].embeds[0].toJSON().description).toContain("Coinling");
    });

    test("plays on the public board, opens switches privately, and rejects spectators", async () => {
        mocks.getPractice.mockResolvedValue(practice());
        mocks.updatePractice.mockResolvedValue({ ...practice(), revision: 1 });
        const editReply = vi.fn();
        const deferReply = vi.fn();
        const deferUpdate = vi.fn();
        const base = { user: { id: "one" }, deferReply, deferUpdate, editReply, client: {} };
        await handlePracticeButton({ ...base, user: { id: "spectator" }, customId: `practice:board:${id}:0:one:attack` } as unknown as ButtonInteraction);
        expect(mocks.getPractice).not.toHaveBeenCalled();
        expect(mocks.updatePractice).not.toHaveBeenCalled();
        expect(editReply.mock.calls[0][0].content).toContain("not yours");
        await handlePracticeButton({ ...base, customId: `practice:board:${id}:0:one:switch` } as unknown as ButtonInteraction);
        expect(deferReply).toHaveBeenLastCalledWith({ flags: [MessageFlags.Ephemeral] });
        expect(editReply.mock.calls[1][0].components[0].toJSON().components[0]).toMatchObject({
            label: "Coinling", custom_id: `practice:boardpick:${id}:0:one:1`,
        });
        expect(mocks.updatePractice).not.toHaveBeenCalled();
        await handlePracticeButton({ ...base, customId: `practice:boardpick:${id}:0:one:1` } as unknown as ButtonInteraction);
        expect(deferUpdate).toHaveBeenCalled();
        expect(mocks.updatePractice).toHaveBeenCalledWith("one", id, 0, { move: "switch", slot: 1 });
        expect(editReply.mock.calls[2][0]).toEqual(expect.objectContaining({ content: expect.stringContaining("public board"), components: [] }));
        await handlePracticeButton({ ...base, customId: `practice:board:${id}:0:one:forfeit` } as unknown as ButtonInteraction);
        expect(editReply.mock.calls[3][0].components[0].toJSON().components[0].custom_id).toBe(`practice:boardconfirm:${id}:0:one`);
        await handlePracticeButton({ ...base, customId: `practice:boardconfirm:${id}:0:one` } as unknown as ButtonInteraction);
        expect(mocks.updatePractice).toHaveBeenLastCalledWith("one", id, 0, "forfeit");
    });

    test("updates and completes a public practice board after website changes", async () => {
        const match = practice();
        mocks.practiceMessages.mockResolvedValue([{
            channelId: "channel", messageId: "practice-live", playerId: "one", battleId: id, playerName: "One", match,
        }]);
        const edit = vi.fn();
        const client = { channels: { fetch: async () => ({ isTextBased: () => true, messages: { fetch: async () => ({ edit }) } }) } } as unknown as Client;
        await syncDiscordDuels(client);
        expect(edit.mock.calls[0][0].files[0].attachment.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
        expect(edit.mock.calls[0][0].embeds).toEqual([]);
        expect(edit.mock.calls[0][0].files[0].description).toContain("Round 1");
        expect(edit.mock.calls[0][0].attachments).toEqual([]);
        const buttons = edit.mock.calls[0][0].components[0].toJSON().components;
        expect(buttons.map((button: { label: string }) => button.label)).toEqual(["Attack · 12", "Special Attack · 30", "Defend", "Rest"]);
        expect(edit.mock.calls[0][0].components[1].toJSON().components.map((button: { label: string }) => button.label)).toEqual(["Switch", "Forfeit"]);
        expect(buttons[0].custom_id).toBe(`practice:board:${id}:0:one:attack`);
        await syncDiscordDuels(client);
        expect(edit).toHaveBeenCalledTimes(1);
        match.battle.player.team[0].hp -= 5;
        match.revision++;
        await syncDiscordDuels(client);
        expect(edit).toHaveBeenCalledTimes(2);
        match.battle.result = "loss";
        await syncDiscordDuels(client);
        expect(edit.mock.calls[2][0].files[0].description).toContain("Defeat.");
        expect(edit.mock.calls[2][0].components).toHaveLength(0);
        expect(mocks.removePractice).toHaveBeenCalledWith("channel", "practice-live", id);
    });
});

describe("Discord companion battles", () => {
    test("creates a direct challenge with an equal bet and a tracked public message", async () => {
        const editReply = vi.fn().mockResolvedValue({ id: "message" });
        await command.execute({
            inGuild: () => true, deferReply: vi.fn(),
            channelId: "channel", user: { id: "one" }, client: {}, editReply,
            options: { getSubcommand: () => "challenge", getUser: () => ({ id: "two", bot: false }), getInteger: () => 20 },
        } as unknown as ChatInputCommandInteraction);
        expect(mocks.create).toHaveBeenCalledWith("one", "two", 20, { channelId: "channel", messageId: "message" });
        expect(editReply).toHaveBeenCalledWith(expect.objectContaining({ allowedMentions: { users: ["two"] } }));
    });

    test("renders both hidden teams publicly but reveals the caller's own bench only privately", async () => {
        const { first, second, opponent } = views();
        const board = duelBoard(first, second);
        expect(JSON.stringify(board)).not.toContain("Coinling");
        expect(JSON.stringify(board)).not.toContain("Pebblepup");
        first.battle.player.team[0].stamina = 0;
        mocks.messages.mockResolvedValue([{ channel_id: "channel", message_id: "public", owner_id: "one", duel_id: id, challenge_id: null }]);
        mocks.views.mockResolvedValue({ first, second, opponent });
        const edit = vi.fn();
        const client = { channels: { fetch: async () => ({ isTextBased: () => true, messages: { fetch: async () => ({ edit }) } }) } };
        await syncDiscordDuels(client as unknown as Client);
        const payload = edit.mock.calls[0][0];
        expect(payload.embeds).toEqual([]);
        expect(edit.mock.calls[0][0].files[0].attachment.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
        expect(payload.files[0].description).toContain("hidden");
        expect(payload.files[0].description).not.toContain("Coinling");
        expect(payload.files[0].description).not.toContain("Pebblepup");
        expect(payload.components[0].toJSON().components.map((button: { label: string }) => button.label))
            .toEqual(["Attack · 12", "Special Attack · 30", "Defend", "Rest"]);
        expect(payload.components[0].toJSON().components[0].disabled).toBe(false);
        expect(payload.components[0].toJSON().components[1].disabled).toBe(false);
        expect(payload.components[1].toJSON().components.map((button: { label: string }) => button.label)).toEqual(["Switch", "Forfeit"]);
        const editReply = vi.fn();
        await handleDuelButton({
            customId: `duel:open:${id}`, user: { id: "one" }, deferReply: vi.fn(), editReply, client,
        } as unknown as ButtonInteraction);
        const privateEmbed = editReply.mock.calls[0][0].embeds[0].toJSON();
        expect(privateEmbed.description).toContain("Coinling");
        expect(privateEmbed.description).not.toContain("Pebblepup");
    });

    test("submits a private move and rejects controls belonging to another player", async () => {
        const editReply = vi.fn();
        const base = { user: { id: "one" }, deferReply: vi.fn(), editReply, client: {} };
        await handleDuelButton({ ...base, customId: `duel:move:${id}:0:one:switch:1` } as unknown as ButtonInteraction);
        expect(mocks.update).toHaveBeenCalledWith("one", id, 0, { move: "switch", slot: 1 });
        expect(editReply.mock.calls[0][0].embeds[0].toJSON().description).toContain("Move locked in");
        mocks.update.mockClear();
        await handleDuelButton({ ...base, customId: `duel:move:${id}:0:two:attack` } as unknown as ButtonInteraction);
        expect(mocks.update).not.toHaveBeenCalled();
        expect(editReply).toHaveBeenLastCalledWith(expect.stringContaining("not yours"));
    });

    test("shared buttons accept only participants and keep moves and switch choices private", async () => {
        mocks.get.mockImplementation(async (user: string) => {
            if (user === "spectator") throw new BattleRequestError("Battle not found.", 404);
            return user === "one" ? views().first : views().second;
        });
        const editReply = vi.fn();
        const deferReply = vi.fn();
        const base = { user: { id: "one" }, deferReply, deferUpdate: vi.fn(), editReply, client: {} };
        await handleDuelButton({ ...base, user: { id: "spectator" }, customId: `duel:board:${id}:0:shared:attack` } as unknown as ButtonInteraction);
        expect(mocks.update).not.toHaveBeenCalled();
        expect(editReply.mock.calls[0][0].content).toContain("Battle not found");
        await handleDuelButton({ ...base, customId: `duel:board:${id}:0:shared:attack` } as unknown as ButtonInteraction);
        expect(deferReply).toHaveBeenLastCalledWith({ flags: [MessageFlags.Ephemeral] });
        expect(mocks.update).toHaveBeenCalledWith("one", id, 0, { move: "attack" });
        expect(editReply.mock.calls[1][0].content).toContain("Move locked in");
        await handleDuelButton({ ...base, user: { id: "two" }, customId: `duel:board:${id}:0:shared:switch` } as unknown as ButtonInteraction);
        expect(editReply.mock.calls[2][0].components[0].toJSON().components[0]).toMatchObject({
            label: "Pebblepup", custom_id: `duel:boardpick:${id}:0:two:1`,
        });
        await handleDuelButton({ ...base, customId: `duel:boardpick:${id}:0:two:1` } as unknown as ButtonInteraction);
        expect(mocks.update).toHaveBeenCalledTimes(1);
        expect(editReply.mock.calls[3][0].content).toContain("not yours");
        await handleDuelButton({ ...base, user: { id: "two" }, customId: `duel:boardpick:${id}:0:two:1` } as unknown as ButtonInteraction);
        expect(mocks.update).toHaveBeenLastCalledWith("two", id, 0, { move: "switch", slot: 1 });
        mocks.get.mockResolvedValue({ ...views().first, submitted: true });
        await handleDuelButton({ ...base, customId: `duel:board:${id}:0:shared:switch` } as unknown as ButtonInteraction);
        expect(editReply.mock.calls[5][0].content).toContain("already chose");
        mocks.get.mockResolvedValue({ ...views().first, revision: 1 });
        await handleDuelButton({ ...base, customId: `duel:board:${id}:0:shared:defend` } as unknown as ButtonInteraction);
        expect(editReply.mock.calls[6][0].content).toContain("Battle changed");
        expect(mocks.update).toHaveBeenCalledTimes(2);
    });

    test("uses a generic special name in the public battle log", () => {
        const { first, second } = views();
        first.battle.log = ["Mossprout used Thorn Snare on Sparkit for 5 damage."];
        first.battle.events = [{
            kind: "special", side: "player", messages: first.battle.log,
            player: { slot: 0, name: "Mossprout", hp: 50, maxHp: 50, stamina: 70 },
            bot: { slot: 0, name: "Sparkit", hp: 45, maxHp: 50, stamina: 100 },
        }];
        expect(duelBoard(first, second).log).toEqual(["Mossprout used Special Attack on Sparkit for 5 damage."]);
    });

    test("requires confirmation to forfeit and surfaces stale actions", async () => {
        const editReply = vi.fn();
        const base = { user: { id: "one" }, deferReply: vi.fn(), editReply, client: {} };
        await handleDuelButton({ ...base, customId: `duel:forfeit:${id}:0:one` } as unknown as ButtonInteraction);
        expect(mocks.update).not.toHaveBeenCalled();
        expect(editReply.mock.calls[0][0].content).toContain("Forfeit");
        mocks.update.mockRejectedValueOnce(new BattleRequestError("Battle changed.", 409));
        await handleDuelButton({ ...base, customId: `duel:confirm:${id}:0:one` } as unknown as ButtonInteraction);
        expect(mocks.update).toHaveBeenCalledWith("one", id, 0, "forfeit");
        expect(editReply).toHaveBeenLastCalledWith(expect.stringContaining("Battle changed."));
    });

    test("updates the public board after website moves and removes tracking after timeout", async () => {
        const { first, second, opponent } = views();
        const row = { channel_id: "channel", message_id: "live", owner_id: "one", duel_id: id, challenge_id: null };
        mocks.messages.mockResolvedValue([row]);
        mocks.views.mockResolvedValue({ first, second, opponent });
        const edit = vi.fn();
        const client = { channels: { fetch: async () => ({ isTextBased: () => true, messages: { fetch: async () => ({ edit }) } }) } } as unknown as Client;
        await syncDiscordDuels(client);
        mocks.views.mockResolvedValue({ first: { ...first, submitted: true }, second: { ...second, opponentSubmitted: true }, opponent });
        await syncDiscordDuels(client);
        expect(edit).toHaveBeenCalledTimes(2);
        expect(edit.mock.calls[1][0].files[0].description).toContain("One: ready");
        const ended = { ...first, battle: { ...first.battle, result: "win" }, reason: "A player ran out of time." };
        mocks.views.mockResolvedValue({ first: ended, second: { ...second, battle: { ...second.battle, result: "loss" } }, opponent });
        await syncDiscordDuels(client);
        expect(edit.mock.calls[2][0].files[0].description).toContain("Winner: One");
        expect(edit.mock.calls[2][0].files[0].description).toContain("ran out of time");
        expect(edit.mock.calls[2][0].components).toHaveLength(0);
        expect(mocks.remove).toHaveBeenCalledWith("channel", "live", null, id);
    });

    test("accepts a website challenge and attaches live updates to the resulting battle", async () => {
        const first = views().first;
        mocks.accept.mockResolvedValue(first);
        const editReply = vi.fn();
        const channel = { isSendable: () => true, send: vi.fn(async () => ({ channelId: "channel", id: "board", edit: vi.fn() })) };
        await handleDuelButton({
            customId: `duel:accept:${id}`, user: { id: "one" }, deferReply: vi.fn(), editReply,
            inGuild: () => true, channel, channelId: "channel", client: {},
        } as unknown as ButtonInteraction);
        expect(mocks.accept).toHaveBeenCalledWith("one", id);
        expect(mocks.track).toHaveBeenCalledWith("one", "channel", "board", { duelId: id });
        expect(editReply.mock.calls[0][0]).toContain("/channel/board");
    });

    test("shows incoming bets and unclaimed winnings in the status command", async () => {
        mocks.status.mockResolvedValue({
            match: null, owed: "9007199254740993", queued: false,
            challenges: [{ id, incoming: true, opponent: "Other", wager: 200 }],
        });
        const editReply = vi.fn();
        await command.execute({
            inGuild: () => true, deferReply: vi.fn(), user: { id: "one" }, editReply,
            options: { getSubcommand: () => "view" },
        } as unknown as ChatInputCommandInteraction);
        const response = editReply.mock.calls[0][0];
        expect(response.content).toContain("Other: $200 per player");
        expect(response.content).toContain("9,007,199,254,740,993");
        expect(response.components[0].toJSON().components[0].custom_id).toBe(`duel:accept:${id}`);
    });
});
