const activityTextLimit = 128;
const helpHint = " · /help for commands";

export function botActivityText(worldCount: number, playerCount: number): string {
    const stats = `Watching ${worldCount} worlds with ${playerCount} players!`;
    const maxStatsLength = activityTextLimit - helpHint.length;
    const visibleStats = stats.length > maxStatsLength
        ? `${stats.slice(0, maxStatsLength - 1)}…`
        : stats;
    return `${visibleStats}${helpHint}`;
}
