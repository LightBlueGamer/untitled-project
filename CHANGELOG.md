# Changelog

Notable changes to Prestigious Ledger are recorded here, newest release first.
For instructions and gameplay details, see the [feature guide](README.md).

## [1.1.0] - 2026-12-04

### Companions

- Highlight newly acquired companions on the profile tab, species groups, and
  individual cards, including hatchlings still stored in the base, with a compact
  mint-green **New** tag shaped like the **Equipped** badge.
- Use a subtle green notification dot on the Companions tab, with new-companion
  counts in its tooltip instead of a text badge.
- Keep new markers until their copies have been viewed and the page is left;
  refresh notifications automatically while the profile is visible.

### Desktop administration

- Add a live Status page with bot uptime, server count, and unique human members.
- Show CPU, RAM, writable-layer and mounted-data disk usage, and disk I/O for all
  project Docker containers, with explicit unavailable states for GPU and
  inaccessible metrics.

### Progression

- General XP gain skills now apply to all XP gains, including chat rewards and
  scavenging. Passive and percentage XP perks use the XP amount being awarded,
  while 1-in-X XP skills remain limited to rewarded chat messages.

## [1.0.0] - 2026-12-02

**First official release.** This release brings together the bot's progression,
collecting, economy, base-building, and multiplayer features.

### Progression and profiles

- Earn XP and money from eligible chat messages, level up, and collect skill
  points.
- Explore an interactive skill tree covering earnings, companions, scavenging,
  lootboxes, casino payouts, and breeding.
- Prestige for randomly offered bonuses and a lootbox, with permanent upgrades
  that carry into future prestiges.
- View profiles and global leaderboards through Discord and the website.
- Manage collections, equipment, teams, boosts, skills, and base storage from
  profile tabs.
- Customize display names, website appearance, detailed statistics, and
  recipe-sale protection.

### Companions and battles

- Catch wild companions that appear in server chat and equip them for bonuses.
- Collect individual copies with persistent identities, genders, nicknames,
  and Potential stats.
- Discover Silver, Gold, Shimmering, and Rainbow variants with improved stats
  and equipment bonuses.
- Browse the companion compendium, circulation counts, encounter odds, and
  variant comparisons.
- Build teams of up to five companions, separate from equipped companions.
- Practice against computer opponents, join free matchmaking, or challenge
  players with optional equal bets.
- Play and resume shared battles through Discord or the website, with private
  move selection, stamina, specials, switching, and round countdowns.

### Items, crafting, and lootboxes

- Scavenge items across seven rarities, from Common to Eternal, and earn XP.
- Craft tools, supplies, and sequential backpack upgrades from 10 to 80 slots.
- Equip tools and use timed consumables to improve scavenging.
- Pin crafting recipes, highlight their ingredients, and protect them from
  accidental sales.
- Sell items individually or in batches and browse item recipes, effects,
  circulation, and approximate finding chances.
- Earn lootboxes from rewarded messages and prestige, then open them for items,
  companions, or temporary boosts.
- Preserve item rewards in their boxes when backpack space is unavailable.

### Player bases and breeding

- Store money, items, and individual companions in a private Adventurer's lodge.
  Money deposited in the base vault is protected from robbery.
- Use two level 1 building plots to construct a Bank, Storage, Vault, Barn, or
  Hatchery, paying construction costs from base funds.
- Earn passive Bank income and expand item, money, or companion capacity.
- Assign a same-species male and female breeding pair in a completed Hatchery,
  with a base 25% egg chance per 30-minute attempt and space for two eggs.
- Hatch eggs after a base incubation of 2-168 whole hours, with offline progress
  and automatic hatching when companion space is available.
- Inherit three parental Potential stats and use parent-dependent variant odds.
- Track construction, breeding attempts, and incubation with live countdowns.
- Unlock Egg Luck, Warm Nest, and Selective Breeding skills to improve egg
  chance, incubation time, and non-inherited Potential rolls.
- Obtain the permanent Hatchery Keeper prestige buff to improve breeding
  chance and incubation time.
- Find Hatch Crystals at every rarity, upgrade higher tiers with recipes, and
  use them on individual eggs to remove 1-64 hours of remaining incubation.

### Trading, shopping, and robbery

- Trade money, items, companion copies, lootboxes, Vote Crates, and unused
  boosts through shared Discord and website trade sessions.
- Reserve offered assets and require both players to ready and confirm.
- Collect overflowed trade assets later through claims.
- Auction eligible assets, bid with held funds, claim winnings, and promote
  listings.
- Browse a rotating Bot Shop with globally shared stock, filters, restock
  alerts, and purchase history.
- Use `/rob` to attempt wallet-only robberies, with balance-dependent amounts,
  success chances, cooldowns, and target protection.

### Casino and voting

- Play Plinko, Blackjack, Pass the Bills, and poker, including multiplayer
  lobbies and casino statistics.
- Challenge Prestigious in The House Learns, an adaptive heads-up poker mode
  with a shared prize pool.
- Earn Vote Crates and temporary chat XP and money bonuses from verified
  Top.gg votes.
- Build voting streaks, reach lifetime milestones, and review rewards on your
  profile or through `/vote`.

### Server and website features

- Sign in with Discord and use supported public commands through server or
  account installations.
- Configure optional server-specific leveling, custom XP formulas,
  announcements, automatic server prestige, and role rewards.
- View server leaderboards and manage eligible members' server progress
  without affecting their global characters.
- Explore the game guide and searchable item and companion catalogs.
- Use the optional Windows presence app to display character progress as
  Discord Rich Presence.

### Documentation

- Reorganized the README into a player-facing feature guide with activity
  sections, gameplay tables, and a Discord command reference.
- Added this changelog to record official releases separately from the guide.
