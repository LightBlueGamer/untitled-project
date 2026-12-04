# Prestigious Ledger

A Discord adventure bot where chatting builds your character. Earn money and
experience, collect companions, craft equipment, build a personal base, and
play with your community.

[Website](https://prestigious.mot-dnd.org) |
[Game guide](https://prestigious.mot-dnd.org/wiki) |
[Leaderboard](https://prestigious.mot-dnd.org/leaderboard) |
[Changelog](https://prestigious.mot-dnd.org/changelog)

## Getting started

1. Add the bot to your server from the website and start chatting. Eligible
   messages earn XP and money, with a 30-second reward cooldown per player.
2. Use `/profile` to see your progress, then sign in to the website with Discord
   to manage your character.
3. Try `/scavenge`, catch companions that appear in chat, and spend your first
   skill points with `/skills`.
4. Build a companion team, explore the arena, and deposit supplies in your base.

You can also add the app to your Discord account from the homepage to use public
slash commands in supported servers, DMs, and group DMs. Chat rewards and wild
companion encounters still require a server where the bot is active.

## Explore the guide

- [Your profile](#your-profile)
- [Leveling, skills, and prestige](#leveling-skills-and-prestige)
- [Companions and variants](#companions-and-variants)
- [Teams and battles](#teams-and-battles)
- [Scavenging, crafting, and equipment](#scavenging-crafting-and-equipment)
- [Your player base](#your-player-base)
- [Breeding and hatching](#breeding-and-hatching)
- [Lootboxes and temporary boosts](#lootboxes-and-temporary-boosts)
- [Trading and the store](#trading-and-the-store)
- [Wallet robbery](#wallet-robbery)
- [Casino games](#casino-games)
- [Voting rewards](#voting-rewards)
- [Server leveling and administration](#server-leveling-and-administration)
- [Discord command reference](#discord-command-reference)

## Your profile

Your Discord commands and website share the same character and inventory.
Visit [your profile](https://prestigious.mot-dnd.org/profile) to:

| Tab | What you can do |
| --- | --- |
| Overview | Check prestige, level, XP, balance, reward bonuses, and voting progress. |
| Companions | Browse individual copies, inspect Potential, rename companions, equip them, add them to your team, or send them to your base. |
| Team | Manage the companions you take into battle. |
| Items | View backpack space, equip tools, use scavenging consumables, and sell items individually or in batches. |
| Boosts | Review temporary effects, skills, prestige bonuses, and equipment bonuses. |
| Skill tree | Explore upgrade paths and spend skill points. |
| Base | Store valuables, construct buildings, manage breeding, and speed up eggs. |
| Settings | Choose your display name, website palette, detailed overview, and recipe-sale protection. |

Other players' profiles are read-only. Use `/profile` to inspect a player or
`/leaderboard` to browse the global, prestige-first rankings.

Newly acquired companions highlight the **Companions** tab, their species group,
and their individual copies. New copies appear first, including hatchlings still
in your base (marked **In base**). Open a group to inspect them; markers remain
while you view that page and clear for the copies you viewed when you leave.
Unviewed copies stay marked across reloads. New arrivals are checked every
15 seconds while your profile is visible; **Refresh** checks the collection now.

The website's Compendium lets you search companions and items, compare variants,
inspect circulation and approximate chances, and look up recipes. Use
`/compendium` for the same lookups from Discord.

## Leveling, skills, and prestige

### Earn XP and choose your upgrades

Chatting and scavenging award XP. Leveling grants skill points, which you can
spend in `/skills` or the website's interactive skill tree.

Skill paths improve:

- XP, money, and skill-point rewards.
- Special message rewards and occasional windfalls.
- Companion appearances and rare encounters.
- Scavenging cooldowns, rare finds, extra finds, tool slots, and scavenging XP.
- Lootbox drops and rewards.
- Winning payouts in supported house casino games.
- Breeding chances, incubation time, and offspring Potential.

Skills may require earlier skills. Selecting one shows its effect and cost
before you confirm the purchase. Drag and zoom the website tree to explore;
its balance chart shows how many skills you have unlocked in each category.

### Prestige for lasting bonuses

Your first prestige becomes available at level 10. Later requirements follow
`10 * 2^prestige`.

Use `/prestige` to choose from randomly offered buffs. Prestiging resets your
level, current XP, unlocked skills, and unspent skill points, while increasing
your prestige level and awarding a lootbox. Lifetime XP remains recorded.

Most prestige buffs are permanent and can improve earnings, companions,
lootboxes, casino payouts, or breeding. Some choices instead grant starting
skill points for the new prestige. Read each choice before selecting it.

## Companions and variants

Companions can appear while players chat. Press the catch button on an encounter
before it expires to try to add that companion to your collection.

Each individual copy has its own identity, gender, and five Potential stats:
HP, Damage, Defense, Speed, and Crit. Potential ranges from 1 to 31 and improves
the corresponding combat stat, up to 30% at Potential 31. It does not improve
equipped economy bonuses.

From your collection, you can:

- Equip companions for their listed bonuses.
- Rename individual copies and inspect their traits.
- Search and sort by combat stats.
- Assign copies to a battle team or send them to base storage.
- Trade or auction eligible copies without losing their traits or nickname.

You start with one companion equipment slot. Skills and prestige can unlock
additional slots. Equipment and battle teams are separate systems.

### Rare variants

Wild and lootbox companions can have one of four variants:

| Variant | Base chance | Combat-stat and equipped-bonus multiplier |
| --- | --- | --- |
| Silver | 1 in 1,000 | 1.10x |
| Gold | 1 in 5,000 | 1.25x |
| Shimmering | 1 in 25,000 | 1.50x |
| Rainbow | 1 in 50,000 | 2x |

Variants are separate outcomes, not bonuses that stack on one copy. Breeding
uses different variant rules, described below.

Encounter chances depend on rarity, species circulation, and active bonuses.
Equipped rarity bonuses from recently active players also contribute to a
shared channel aura, capped at 5x Rare-or-higher encounter weights. Catalog
chances are estimates, not guarantees.

## Teams and battles

Build a team of one to five companions through your profile or `/team`.
Duplicate species and variants are allowed if you own enough individual copies.
Team membership does not grant equipment bonuses.

Visit the [Companion Arena](https://prestigious.mot-dnd.org/battle) to:

- **Practice against a computer:** test your team without entry fees, rewards,
  lasting damage, or a round timer.
- **Join free matchmaking:** find another player to battle.
- **Challenge a player:** play for free or agree to equal bets.

You can also use `/battle practice`, `/battle challenge`, and `/battle view`
in a Discord server channel. Discord and website battles are shared, so you can
switch between them and resume an active battle.

### How battles work

Choose attacks, species-specific specials, defense, rest, or a companion switch.
Switching happens first; other actions follow the battle's priority and speed
rules. Attacks and specials spend stamina, while resting restores it. Specials
can heal, poison, drain stamina, shield, or change the next round.

Player battles keep choices private until both players submit. Each round has
a 60-second timer: a player who acts while the other times out wins; if neither
acts, the battle is a draw. Forfeiting gives the opponent the win.

Bets are held when a challenge is accepted. The winner receives the pot, and
draws refund both stakes. Free matchmaking never requires a bet. Companions
assigned to a team must be removed before those copies can be traded.

## Scavenging, crafting, and equipment

Use `/scavenge` to find items and earn XP. The base cooldown is five minutes,
which skills can reduce. Finds span seven rarities, from Common to Eternal,
and include materials, components, consumables, treasures, and Hatch Crystals.

### Backpack space

Every player starts with a 10-slot Small Pouch. Each carried item, including an
equipped tool, uses one slot. Upgrade your backpack in order with `/craft`:

| Backpack | Capacity |
| --- | --- |
| Small Pouch | 10 items |
| Shoulder Bag | 20 items |
| Travel Pack | 35 items |
| Explorer's Backpack | 55 items |
| Adventurer's Rucksack | 80 items |

Each upgrade consumes the previous backpack and its recipe ingredients.
A full backpack blocks scavenging without starting its cooldown. Sell, use,
trade, or deposit items to make room.

### Craft and equip useful gear

- Look up recipes in the [item catalog](https://prestigious.mot-dnd.org/items)
  or with `/compendium`, then use `/craft` to make them.
- Equip scavenging tools through `/tool equip` or your profile. Tools can
  improve category or rarity odds, but some exclude particular finds.
- Use `/use` or the Items tab to activate timed scavenging consumables.
  Extra-find chances add together; rarity bonuses multiply.
- Pin up to three recipes to highlight their ingredients. Enable recipe-sale
  protection in Settings to prevent accidentally selling those item types.
- Use `/sell` or the Items tab to sell items at their listed prices.

Hatch Crystals are used on individual eggs in the Base tab, rather than through
the ordinary scavenging-consumable controls.

## Your player base

Your private **Adventurer's lodge** is available in your profile's Base tab.
It starts with storage for:

- **$50,000** in a vault, separate from your wallet.
- **50 individual items**, separate from your backpack.
- **5 individual companions**, separate from your carried collection.

Deposit or withdraw money and items in the Base tab. Send companions from
their individual cards in the Companions tab, then withdraw them from the base.
Stored assets cannot be equipped, used, sold, or traded until withdrawn.
Withdrawn items must fit in your backpack.

Sending an equipped tool or companion removes it from equipment. Sending a
team companion removes that copy from the team. Finish or forfeit an active
battle before storing companions.

### Build on your two plots

A level 1 lodge has two building plots. You can own at most one of each
building, and construction costs come from the **base vault**, not your wallet.

| Building | Cost | Construction time | Benefit when complete |
| --- | --- | --- | --- |
| Bank | $20,000 | 30 minutes | Earn 1% of deposited money every 24 hours. |
| Storage | $12,000 | 10 minutes | Store 20 more items. |
| Vault | $15,000 | 15 minutes | Store $10,000 more. |
| Barn | $18,000 | 20 minutes | Store 2 more companions. |
| Hatchery | $25,000 | 30 minutes | Breed companions and hold up to 2 eggs. |

Bank income continues offline, compounds daily, rounds down, and stops at
vault capacity. Construction and hatchery timers show live countdowns.

Demolishing a building or cancelling construction gives no refund. You must
first withdraw any assets that would exceed the remaining storage capacity.

## Breeding and hatching

Complete a Hatchery, then assign one male and one female companion of the
**same species** from base storage.

- One breeding pair can be assigned at a time.
- Each 30-minute attempt has a base **25% egg chance**.
- The Hatchery holds at most **two eggs**; breeding pauses while both slots
  are full.
- Base incubation is a random **2-168 whole hours** per egg.
- Eggs hatch automatically when their timer ends and your base has companion
  space. Otherwise, they wait.
- Breeding and incubation continue while you are offline.

Assigned parents cannot be withdrawn until unassigned. Unassigning them does
not stop existing eggs. Before demolishing the Hatchery, unassign the pair and
let all eggs hatch.

### Inherited traits

Offspring inherit three distinct Potential stats, each chosen from a random
parent. The remaining two stats roll normally, and gender follows species odds.

Only variants carried by the parents can appear:

- **One variant parent:** half that variant's normal wild chance.
- **Two matching variant parents:** double that variant's normal wild chance.
- **Different parental variants:** each gets half its normal wild chance.

Hatched companions count toward circulation; unhatched eggs do not.

### Breeding upgrades

The breeding skill path branches from Scavenging Efficiency:

| Skill | Cost | Effect |
| --- | --- | --- |
| Egg Luck | 3 skill points | Add 5 percentage points to egg chance. |
| Warm Nest | 4 skill points; requires Egg Luck | Shorten new egg incubation by 10%. |
| Selective Breeding | 5 skill points; requires Egg Luck | Roll each non-inherited Potential stat twice and keep the higher result. |

**Hatchery Keeper**, a randomly offered prestige buff, permanently adds
5 percentage points to egg chance and multiplies new egg incubation by 0.9 per
selection. Skills and prestige stack, with egg chance capped at 100%.

Chance bonuses apply to newly scheduled breeding. Incubation and Potential
bonuses apply to newly produced eggs; existing egg timers are not recalculated.
Selective Breeding does not alter inherited stats or variant odds.

### Speed up an egg with Hatch Crystals

Find crystals while scavenging or in the rotating Bot Shop. Use one from your
player inventory on a selected egg in the Base tab.

| Crystal rarity | Time removed | Upgrade ingredients |
| --- | --- | --- |
| Common | 1 hour | Find it; no crafting recipe. |
| Uncommon | 2 hours | 2 Common crystals + 2 Moonleaf |
| Rare | 4 hours | 2 Uncommon crystals + 2 Amber Shards |
| Epic | 8 hours | 2 Rare crystals + 2 Silver Ore |
| Legendary | 16 hours | 2 Epic crystals + 2 Sunstones |
| Mythic | 32 hours | 2 Legendary crystals + 2 Echo Crystals |
| Eternal | 64 hours | 2 Mythic crystals + 2 Worldglass |

Every tier can be scavenged; crafting is an alternative way to upgrade.
One crystal is consumed per use, and excess time reduction is lost. An egg
that reaches zero hatches immediately if there is space. Already-ready eggs
cannot consume more crystals.

## Lootboxes and temporary boosts

Eligible chat rewards have a base 1-in-500 lootbox drop chance. Prestiging also
awards a lootbox, with higher prestiges improving rarity chances.

Use `/lootbox list` to see your boxes and unused boosts, `/lootbox open` to
open a box, and `/lootbox boost` to activate a boost.

Ordinary lootboxes award an item, companion, or temporary lootbox boost.
Their rarity favors matching-rarity rewards without guaranteeing them.
Boosts can improve drop chances, box rarity, reward rarity, or the chance of
items and companions relative to boosts.

Boxes and unused boosts do not occupy backpack slots. If an item reward cannot
fit, it stays saved in its box until you make room; reopening cannot reroll it.
Check your profile's Boosts tab for active effects.

## Trading and the store

### Trade directly with another player

Open the [Trade page](https://prestigious.mot-dnd.org/trade) or use
`/trade invite`. Both players can manage the same trade from Discord or the
website.

1. Accept an invitation.
2. Add money, items, individual companions, unopened lootboxes, Vote Crates,
   or unused lootbox boosts.
3. Both players press **Ready**.
4. Both players press **Confirm trade** to complete the exchange.

Offered assets are reserved immediately. Changing either offer resets both
players' readiness and confirmation. Each player can have one active trade;
either may cancel, and unfinished trades expire after one hour without a change.

Backpacks, team companions, and boxes with saved rewards cannot be traded.
If incoming or returned assets cannot fit, collect them later through trade
claims on the website or `/trade claim`.

### Auction House

Visit the [Store](https://prestigious.mot-dnd.org/store) to auction eligible
items, companions, unopened ordinary lootboxes, and unused boosts.

- Choose a duration from **1 hour to 7 days**.
- Pay a listing fee of **1% of the starting price per 24 hours**, minimum $10.
- Bids are held until outbid or settled. New bids must increase by at least
  5% or $1.
- Ending an auction early awards it to the current highest bidder.
- Claim proceeds and won assets from the Store; item claims need backpack space.
- Optionally pay to occupy one of three promoted listing spots.

Vote Crates, backpacks, and boxes with saved rewards cannot be auctioned.

### Bot Shop

The Bot Shop offers a rotating selection of items with **globally shared stock**.
Selections normally refresh every 24 hours. Search by name, rarity, or type,
and check restock alerts for new stock.

Prices vary and can be much higher than an item's listed sale value. Purchases
require enough wallet money and backpack space. Backpacks are not sold.

## Wallet robbery

Use `/rob` to attempt to take money from another player's **wallet**.
Money in their base vault is safe.

- You can attempt a robbery even with an empty wallet.
- Eligible attempts have a **75% success chance**.
- Each attempt starts a **one-hour cooldown**, including failed attempts.
- A successful robbery protects the target for **one hour**.

The robbery pool ranges from 1% to 25% of the target's wallet, depending on how
similar your balances are. Equal wallets give the largest pool. A successful
robbery takes a random 10%-50% of that pool, rounded down with a $1 minimum.

## Casino games

Visit the [Casino](https://prestigious.mot-dnd.org/casino) for Plinko,
Blackjack, Pass the Bills, poker, multiplayer lobbies, and casino statistics.
Wagers use your wallet balance; read each game's rules before playing.

Companions, skills, and prestige buffs can improve winning payouts in supported
house games. They do not improve win odds or apply to multiplayer winnings.

### The House Learns

Challenge **Prestigious** to heads-up Texas Hold'em. Both sides start with
5,000 virtual chips regardless of your entry, and blinds rise each hand.
Win all the chips to win the tournament.

Prestigious adapts to your betting patterns and recent play. It considers
public information and its own cards, not your hidden cards or the undealt
deck, while a hand is active.

Entry starts at $100. A win returns your entry and pays a share of the shared
prize pool; losses, forfeits, and turn timeouts add your entry to that pool.
You can return to an interrupted game before your five-minute turn deadline.
Ordinary casino payout boosts do not apply to this mode.

## Voting rewards

Use `/vote` to see your Top.gg voting link and current streak. Each verified
vote awards a **Vote Crate**, a temporary XP bonus for chat and scavenging, and a
temporary money bonus for rewarded chat messages.

- Vote within 24 hours of your previous vote to extend the streak.
- The chat boost starts at **+1% for one hour**. Longer streaks improve its
  strength and duration.
- Lifetime milestones at **10, 25, 50, and 100 votes** award an extra crate
  and improve that vote's boost.
- Vote Crates retain the streak bonus they were earned with, improving reward
  rarity chances.

Open crates through `/lootbox open`. They can be traded directly, but not
auctioned. Your profile shows streak rewards and milestones, and the bot sends
a reward summary by DM when your settings allow it.

## Server leveling and administration

Server owners and members with Manage Server or Administrator permission can
open the website's **Admin** tab to manage their servers.

Optional server leveling is separate from global character progression:

- Enable or disable server XP without deleting existing progress.
- Customize XP-per-message and next-level formulas.
- Let members view progress with `/server-level profile` and
  `/server-level leaderboard`.
- Automatically prestige server progress at its level threshold, without
  granting global prestige buffs.
- Choose a channel for level-up announcements.
- With Manage Roles, configure role rewards and edit or reset eligible
  lower-ranked members' server progress.

The bot needs permission to grant configured roles and must outrank them and
their recipients. Roles already earned are not removed when progress resets.

## Desktop administration status

The SSH admin desktop app's **Status** page shows bot uptime, Discord connection,
server count, and unique human members deduplicated across servers (not just
registered players). It lists every container in the connected Compose project,
including the bot, API, PostgreSQL, Redis, and stopped services.

CPU, RAM usage/limit, writable-layer disk size, mounted-directory disk usage, and
cumulative disk read/write I/O refresh every 15 seconds while the page is visible.
Shared mounts are shown for each container using them and must not be summed.
Images and Docker's own logs are excluded. Mount measurements require `du` inside
running containers; unsupported or inaccessible metrics are explicitly unavailable.
GPU usage is unavailable because Docker stats has no per-container GPU metric
and the supplied Compose setup does not expose GPUs.

Rebuild and restart the server services to enable the bot's uptime heartbeat,
and update the desktop app. Use the same trusted SSH key/agent and host key as
the database and log views. If a refresh fails, use **Refresh** to retry.

## Optional Windows Discord presence

The Windows presence app can show your level, prestige, XP, and balance as
Discord Rich Presence while the Discord desktop app is open. Its tray menu lets
you open your profile, refresh, control startup, or quit. Visibility follows
your Discord activity-sharing settings.

## Discord command reference

| Command | What it does |
| --- | --- |
| `/help` | Open the quick guide and full game-guide link. |
| `/profile` | View your profile or another player's. |
| `/leaderboard` | Browse global rankings. |
| `/skills` | Browse and unlock available skills. |
| `/prestige` | Choose a buff and prestige when eligible. |
| `/compendium` | Look up an item or companion. |
| `/companion list`, `/companion equip`, `/companion unequip` | Manage companion equipment and your collection. |
| `/team view`, `/team add`, `/team remove` | Manage a battle team. |
| `/battle practice`, `/battle challenge`, `/battle view` | Start or resume battles in a server channel. |
| `/scavenge` | Search for items and earn XP. |
| `/craft` | Make recipe items, tools, backpack upgrades, and higher-tier Hatch Crystals. |
| `/tool list`, `/tool equip`, `/tool unequip` | Manage scavenging tools. |
| `/use` | Activate a timed scavenging consumable. |
| `/sell` | Sell inventory items at their listed prices. |
| `/lootbox list`, `/lootbox open`, `/lootbox boost` | Manage lootboxes, Vote Crates, and boosts. |
| `/trade invite`, `/trade list`, `/trade view` | Start or find a player trade. |
| `/trade add`, `/trade remove`, `/trade claim` | Manage offers and collect overflow claims. |
| `/rob` | Attempt to rob another player's wallet. |
| `/vote` | View your voting streak and reward links. |
| `/server-level profile`, `/server-level leaderboard` | View server-specific progression. |

Base construction, breeding, egg acceleration, auctions, the Bot Shop, and
casino games are available through the website.
