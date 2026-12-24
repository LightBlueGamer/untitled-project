import type { Migration } from "../core/migrations.js";
import casinoLobbyEscrow from "./0001_casino_lobby_escrow.js";
import opsEvents from "./0002_ops_events.js";
import statusMonitor from "./0003_status_monitor.js";
import casinoCashback from "./0004_casino_cashback.js";
import itemProbabilityBlocks from "./0005_item_probability_blocks.js";
import netWorth from "./0006_net_worth.js";
import accountDeletion from "./0007_account_deletion.js";

export const migrations: readonly Migration[] = [
    { version: 1, name: "casino_lobby_escrow", sql: casinoLobbyEscrow },
    { version: 2, name: "ops_events", sql: opsEvents },
    { version: 3, name: "status_monitor", sql: statusMonitor },
    { version: 4, name: "casino_cashback", sql: casinoCashback },
    { version: 5, name: "item_probability_blocks", sql: itemProbabilityBlocks },
    { version: 6, name: "net_worth", sql: netWorth },
    { version: 7, name: "account_deletion", sql: accountDeletion },
];
