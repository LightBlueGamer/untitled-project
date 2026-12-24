export const deletedPlayerPrefix = "deleted:";
export const deletedPlayerName = "Deleted Player";

export const isDeletedPlayer = (id: string): boolean => id.startsWith(deletedPlayerPrefix);

export const notDeletedPlayer = (column = "id"): string => `${column} NOT LIKE '${deletedPlayerPrefix}%'`;
