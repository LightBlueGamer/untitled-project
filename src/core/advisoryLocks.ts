/**
 * PostgreSQL advisory lock keys. Every lock lives here so two features can
 * never share a key by accident: a shared key makes unrelated work wait on
 * each other. tests/advisoryLocks.test.ts checks that the values are unique.
 *
 * Changing a key that is taken during normal play changes which processes wait
 * on each other while old and new versions run side by side, so prefer adding
 * a new key over renumbering an existing one.
 */
export const ADVISORY_LOCKS = {
    /** Core table setup in initDatabase(). */
    databaseSetup: 1097823941,
    companionStorageSetup: 1097823942,
    itemStorageSetup: 1097823943,
    /**
     * Every auction operation. The notification timer job takes this same lock
     * on purpose: it reads auctions for "ending soon" reminders and must not
     * run while an auction is being processed or closed.
     */
    auctions: 1097823944,
    botShop: 1097823945,
    tradeSetup: 1097823946,
    /** Session lock: one bot process at a time syncs Discord trade messages. */
    discordTradeSync: 1097823947,
    houseLearnsSetup: 1097823948,
    /** Try-lock: one process per minute samples item prices. */
    itemPriceSampling: 1097823949,
    /** Both asset-highlight setup steps (tables, then indexes). */
    assetHighlightsSetup: 1097823950,
    recipePinsSetup: 1097823951,
    companionInstancesSetup: 1097823952,
    baseSetup: 1097823953,
    voteSetup: 1097823954,
    robSetup: 1097823955,
    migrations: 1097823956,
    statusMonitor: 1097823957,
    accountDeletion: 1097823958,
    companionDuels: 1937042131,
} as const;
