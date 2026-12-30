# Changelog

Notable changes to Prestigious are recorded here, newest release first.
For instructions and gameplay details, see the [feature guide](README.md).

## Unreleased

### Discord

- Harvest ready crops and plant seeds from `/base`.
- Add `/shop` to privately see the Bot Shop's current stock and buy items.

## [1.3.0] - 2026-12-30

### Base

- Rebalance Hatch Crystals to remove 5–320 minutes of remaining incubation
  (previously 1–64 hours).
- Storing a spare copy of an equipped tool in the base no longer unequips it;
  the tool is only unequipped when its last copy is stored.

### Items

- Require confirmation to sell tools; equipped tools cannot be sold, and tools
  are excluded from auto-sell and bulk sales.
- Stack temporary boosts additively: a second boost of the same kind adds its
  bonus to the active one (two ×1.2 boosts make ×1.4) and extends its duration.

### Votes

- Keep vote streaks for up to 36 hours between votes (previously 24 hours).
- Still credit a vote that arrives after a newer one: it counts toward the vote
  total and grants its crates, without a new boost.

### Trading and Auctions

- Use one rule for equipped tools in trades and auctions: spare copies can be
  offered, but the last copy must be unequipped first.
- Load auction lists, auction details, and the Bot Shop without waiting on
  other players' purchases and bids.

### Casino

- Replace the casino payout boost with daily cashback. Casino skills, prestige
  buffs, and casino companions now return a percentage of each UTC day's net
  losses in Plinko, Blackjack, Pass the Bills, and solo poker (at most 50% and
  $1,000 a day), paid after midnight UTC. Winning payouts are no longer boosted,
  and multiplayer lobbies and Paniataro do not count.
- Pay the solo Pass the Bills winner 95% of the pot at every table size instead
  of the pot times up to 4×, which returned more than was bet at 4 or more
  players.
- Rebalance Paniataro, which still returned more than was bet: round 1 now
  needs 325 points instead of 150, and Easy, Medium, and Hard bosses add
  0.02×, 0.10×, and 0.20× to the prize instead of 0.05×, 0.10×, and 0.15×.
- Prevent Blackjack hands from paying out twice when the connection drops or
  two requests settle the same hand.
- Save multiplayer lobby payouts together with the lobby state so a restart
  cannot pay a round twice.

### Discord

- Add `/auction browse` to page through auctions, and `/auction mine` to check
  your bids, listings, and unclaimed assets.
- Add `/base` to privately check your eggs, crops, buildings, and storage.
- Skip companion encounters in channels where the bot cannot post, and report
  failed commands, buttons, and menus to the developers instead of failing
  silently.

### Website

- Add anonymous mode to profile Settings: it hides your Discord username and
  avatar, and shows your display name or "Anonymous" instead.
- Add account deletion: send a request from profile Settings, and once a
  developer approves it your data is deleted after 7 days. Records shared with
  other players show "Deleted Player".
- Sell the items and companions of deleted accounts in The Mall, which has a new
  Companions section.
- Add a Privacy page explaining what is stored, who can see it, and how long
  backups are kept.
- Add a public Status page showing website and bot uptime for each day.
- Limit how often API endpoints and sign-in can be requested.
- Hide the Developer and Beta menu links, the Settings tab on other players'
  profiles, and the Blackjack buttons when they are not available to you.
- Reload open pages after an update only when that page changed, download only
  the changed files, and wait until your casino game or battle is over.
- Reload a page once when one of its scripts does not load, and show a message
  if it fails again.
- Keep companion pictures in your browser between visits, so collections, teams
  and The Mall load faster.

### Maintenance

- Run database schema changes as versioned migrations at startup.
- Copy nightly database backups off-site, encrypted, and remove those copies
  after 8 weeks.
- Alert developers on their phones about errors, outages, missed backups,
  votes, and new servers.
- Alert developers when a website page crashes in a player's browser. Repeats of
  the same error are grouped, and the number of alerts per hour is limited. When
  a script does not load, the alert names that script.
- Run builds, linting, and tests automatically for every change.
- Send login cookies only over HTTPS on the live website.
- Add website security headers that block outside scripts and framing by other
  sites.
- Report when the API or bot is running but not responding.
- Limit the public player list to leaderboard data instead of every player's
  full game data.
- Pack item probability history by the hour without losing any minute or value.
  Two checksummed copies are kept, and a damaged copy is repaired from the other.

### Profiles

- Show net worth on profiles with a chart over time, and rank players by it on
  the leaderboard. Anything stored in a base is shown only to its owner.
- Show developer, artist, and top-three money and XP badges as small symbols on
  profiles and Discord profile cards instead of on leaderboard rows.
- Center the symbols inside Discord profile card badges and make the artist
  pencil easier to see.

### Notifications

- Add a weekly recap on Mondays with XP, money, net worth, best new addition,
  duels and casino results. Turn it off under profile Settings.
- Add a notification inbox and opt-in device alerts, with per-event settings for
  shop restocks, auctions, scavenging, base activity and pinned recipes. Existing
  alerts remain unchanged.
- Enable inbox notifications by default; device alerts remain opt-in.
- Prompt to enable this browser when choosing a device alert in profile settings,
  and show device controls there.

### Companions

- Load companion, credits, and auction artwork much faster, especially on phones.
- Load profiles and the leaderboard faster, with much smaller badge images.
- Show total Potential on individual companion cards and allow sorting copies
  within a group by that total.

### Skills

- Add repeatable Endless Knowledge, Growing Fortune, Nurturing Nest, and Quick
  Scavenger upgrades for XP, message money, new egg incubation, and scavenging
  cooldowns. Each rank costs one more point than the previous rank.

## [1.2.0] - 2026-12-06

### Base

- Sort hatchery parent selections by combined potential, highest first.
- Add the Farm building: buy rarity-based seeds that grow into Companion Feed
  (1 feed from Common up to 4-7 from Eternal).
- Set the base egg chance per breeding attempt to 50%.
- Raise base building plots from two to three.
- Replace auto-breeding with manual attempts that cost 2 Companion Feed and put
  both parents on a 5-minute rest.
- Successful breeding makes the female pregnant, with her pregnant image, until
  the egg hatches; eggs are named after the species and list their parents.
- New eggs hatch after any whole number of minutes between 30 minutes and 24
  hours.
- Offspring inherit three Potential stats and roll the other two evenly within
  five points of a randomly chosen parent, limited to 1-31. Selective Breeding
  keeps the better of two rolls for each of those stats.
- Add a family tree page, opened from a companion's Family button, showing
  each companion once with connections to their children and expected eggs.
  Father and mother connections are blue and pink, with compact lines that
  favor fewer bends and can share branches from the same parent.

### Website deployment

- Serve website files from read-only Compose mounts so frontend updates do not
  require rebuilding the image.

### Maintenance

- Organize backend source modules by domain while preserving entry points.

### Profiles

- Include active vote boosts in regular message reward ranges and multipliers,
  and show the boost and its remaining duration on the Boosts tab.
- Round displayed message reward multipliers to two decimals and show regular
  XP and money earned per message instead of only the added bonuses.
- Compare two or more companions side by side, with the best stats highlighted.
- Show live countdowns for temporary boosts instead of expiry timestamps.
- Simplify the extra-find boost description to show a percentage.
- Animate the website XP bar and add a subtle shimmer to the Discord profile.
  The website respects reduced-motion preferences.
- Simplify the Discord profile card and show equipped companions with their
  artwork when available, with balance alongside prestige and level.
- Show XP progress as a percentage on website and Discord profiles, and add a
  subtle border to the Discord card.

### Catalogs

- Update Sparkit's description and special move to reflect its electric theme.
- Show the latest recorded acquisition and largest owner on item and companion
  detail pages. Companion ownership combines all variants; acquisition tracking
  begins with new activity.

### Scavenging

- Roll extra finds independently and remove the extra-find bonus cap: each
  100% guarantees another item, with the remainder as a chance for one more.
- Scavenge from your profile's Items tab, sharing the Discord command's cooldown
  and rewards.
- Synchronize the website scavenging countdown with server time and refresh the
  shared cooldown while the Items tab is open and when the countdown ends.
- Use the higher of circulation and a seven-day half-life recent-drop score for
  item selection, and show that score in detailed item views. Prices still use
  actual circulation.
- Show Discord scavenging cooldowns as live relative timestamps.
- Increase rarity-based scavenging XP bonuses, especially for rarer items.
- Add XP, Insight, and Ascension Tomes at every rarity, granting fixed XP or a
  percentage of current-level progress or the next-level requirement.

### Skills

- Add four duration and four power skills for newly activated consumable and
  lootbox boosts.

### Bot Shop

- Add an optional Auto-Sell skill and profile setting for scavenged items,
  respecting pinned-recipe sale protection and sending sales to The Mall.
- Allow players to protect specific items, categories, and rarities from manual
  and automatic sales to the bot.
- Add The Mall, a persistent player-sold item tab at sell value. Its stock
  remains across restocks and counts toward item circulation except backpacks.
- Remove recent purchases from the Bot Shop page.
- Adjust sell values, shop prices, and scavenging XP using item circulation.
  Zero and one copy have the same value when other circulation is unchanged.
- Show the unadjusted base price in the detailed item overview.
- Chart sampled bot sell-value and circulation trends on item pages with
  selectable time ranges, clickable legend controls, and hover details.
  Earlier circulation is estimated.
- Exclude backpacks from item circulation.

### Discord

- Send `/companion list` and `/companion view` as public messages containing only
  a custom image (no embed), with each portrait on the left of its name, stats,
  and description. Team lists show all artwork in a single image.
- Add `/companion view` with search to look up one of your individual companions
  with its correct male, female, or pregnant artwork.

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

- Add a live Status page with bot uptime, server count, and unique members.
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
