export const voteMilestones = [10, 25, 50, 100] as const;
export const voteStreakWindowMs = 24 * 60 * 60 * 1000;

export function voteBoost(streak: number, milestone: boolean): { multiplier: number; durationMinutes: number } {
    if (!Number.isSafeInteger(streak) || streak < 1) throw new Error("Invalid vote streak");
    const durationMinutes = 60 + 5 * Math.floor(streak / 5) + 10 * Math.floor(streak / 10);
    return {
        multiplier: 1 + (streak + (milestone ? 2 : 0)) / 100,
        durationMinutes: durationMinutes + (milestone ? 120 : 0),
    };
}

export function voteCrateRarityBonus(streak: number): number {
    if (!Number.isSafeInteger(streak) || streak < 1) throw new Error("Invalid vote streak");
    return 1 + (streak - 1) * 0.01;
}

export function currentVoteStreak(status: { streak: number; last_vote_at: Date | null } | null, now = Date.now()): number {
    return status?.last_vote_at && now - status.last_vote_at.getTime() < voteStreakWindowMs ? status.streak : 0;
}

export const voteMilestoneReward = { extraCrates: 1, boostPercent: 2, boostMinutes: 120 } as const;

export function voteStreakRewards(maxStreak = 100) {
    return Array.from({ length: maxStreak }, (_, index) => {
        const streak = index + 1;
        const boost = voteBoost(streak, false);
        return {
            streak,
            boostPercent: Math.round((boost.multiplier - 1) * 100),
            durationMinutes: boost.durationMinutes,
            crateRarityBonus: Math.round(voteCrateRarityBonus(streak) * 100) / 100,
        };
    });
}
