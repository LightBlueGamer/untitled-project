import type { Migration } from "../core/migrations.js";
import casinoLobbyEscrow from "./0001_casino_lobby_escrow.js";
import opsEvents from "./0002_ops_events.js";

export const migrations: readonly Migration[] = [
    { version: 1, name: "casino_lobby_escrow", sql: casinoLobbyEscrow },
    { version: 2, name: "ops_events", sql: opsEvents },
];
