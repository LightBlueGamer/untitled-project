import type { Migration } from "../core/migrations.js";
import casinoLobbyEscrow from "./0001_casino_lobby_escrow.js";

export const migrations: readonly Migration[] = [
    { version: 1, name: "casino_lobby_escrow", sql: casinoLobbyEscrow },
];
