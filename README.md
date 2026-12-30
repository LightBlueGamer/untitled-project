# Prestigious

A Discord adventure bot where chatting builds your character. Earn money and
experience, collect companions, craft equipment, build a personal base, and
play with your community.

[Website](https://prestigious.mot-dnd.org) |
[Game guide](https://prestigious.mot-dnd.org/wiki) |
[Leaderboard](https://prestigious.mot-dnd.org/leaderboard) |
[Changelog](https://prestigious.mot-dnd.org/changelog) |
[Credits](https://prestigious.mot-dnd.org/credits)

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
| Overview | Check prestige, level, XP, balance, net worth, reward bonuses, and voting progress. |
| Companions | Browse individual copies, inspect Potential, rename companions, equip them, add them to your team, or send them to your base. |
| Team | Manage the companions you take into battle. |
| Items | View backpack space, equip tools, use scavenging consumables, and sell items individually or in batches. |
| Boosts | Review temporary effects, skills, prestige bonuses, and equipment bonuses. |
| Skill tree | Explore upgrade paths and spend skill points. |
| Base | Store valuables, construct buildings, manage breeding, and speed up eggs. |
| Settings | Choose your display name, anonymous mode, website palette, detailed overview, and recipe-sale protection. |

Net worth adds up your wallet, items at their current sell value, and companions
valued by rarity, variant, and Potential. Lootboxes, and anything currently held
by an auction, trade, or casino table, are not counted. Your base is private, so
its contents are shown only to you and stay out of the public total and the
leaderboard.

Turn on **anonymous mode** in Settings to hide your Discord username and avatar on
the website and use your display name instead of a mention in bot messages. If you
have not chosen a display name, you appear as "Anonymous". Every feature keeps
working. Trade invitations and battle challenges sent to you in Discord still
mention you so that you are notified.

### Deleting your account

Open [Delete account](https://prestigious.mot-dnd.org/delete-account) from
Settings to ask for your data to be deleted. Finish open trades, auctions, and
bets first. A developer reviews the request; once approved, your data is deleted
after 7 days. Until then you can keep playing and can change your mind, but you
cannot start new trades, auctions, bids, or bets.

Your items and companions are sold in The Mall. Records shared with other
players are kept and show "Deleted Player". If you play again later, you start
from zero. The [Privacy page](https://prestigious.mot-dnd.org/privacy) lists what
is stored and how long backups are kept.

Other players' profiles are read-only. Use `/profile` to inspect a player or
`/leaderboard` to browse the global, prestige-first rankings.

The website's XP bar fills and shimmers unless reduced motion is enabled. Both
profiles show XP progress as a percentage. The Discord profile image shows
prestige, level, balance, and current XP with a
subtle animated shimmer. The fixed-size card also shows equipped companions and
their artwork when available. In profile settings, players can submit a PNG, JPEG,
or non-animated WebP
(up to 10 MB, 4096 pixels per side and 8 megapixels) as Discord card artwork.
The recommended size is 1100 × 500 pixels; images are center-cropped and converted
to PNG for review, and only moderator-approved art appears on cards.
The settings tab privately previews the rendered Discord card, including a
selected image before submission. Card text adapts to the artwork, and the XP
panel is translucent. The default card can be restored at any time.

Set `PROFILE_ART_MODERATOR_IDS` to a comma-separated list of trusted Discord
user IDs for the API service. Those users can review submissions at
`/profile-art-review` and remove approved artwork by user ID. Uploads are
disabled until at least one moderator is configured. Pending artwork is private
to its owner and moderators; submitting a replacement leaves the previously
approved artwork active until the replacement is approved. Rejected uploads
are removed, and using the default card removes both approved and pending art.

Newly acquired companions highlight the **Companions** tab, their species group,
and their individual copies. New copies appear first, including hatchlings still
in your base (marked **In base**). Open a group to inspect them; markers remain
while you view that page and clear for the copies you viewed when you leave.
Unviewed copies stay marked across reloads. New arrivals are checked every
15 seconds while your profile is visible; **Refresh** checks the collection now.

The notification bell beside your name opens a recent inbox, with a link to
view all notifications and controls to mark them read. In profile Settings,
choose Off, Inbox only, or Inbox and device for each notification type. Inbox
notifications are enabled by default; device alerts are opt-in. Available
updates cover shop restocks, auction bids, endings,
outbids and separate 5-, 15- and 60-minute reminders for auctions you bid on,
scavenging, base buildings and crops, bank income, hatched eggs, pinned
recipes, and a weekly recap sent on Mondays (UTC). Recipe alerts track ingredients in your backpack (including the
equipped backpack for upgrades), and can repeat after the recipe becomes
unready and ready again. Timers do not notify for deadlines that passed before
you enabled them. Auction reminders apply if you bid before their threshold;
missed reminders are not sent after the auction ends.
Bank alerts report the actual credited amount and distinguish older accrued
income from income earned after notifications were enabled. Existing auction, shop, and
companion alerts continue to work as before.

Selecting Inbox and device in profile Settings prompts you to enable device
notifications on that browser. You can also manage the device from Settings or
the full inbox page. Web
Push requires HTTPS and server configuration; on iPhone and iPad, add the inbox
page to the Home Screen and open it there. Push messages contain only a generic
alert, not inbox contents.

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

Four repeatable skills can be upgraded without a rank cap. Their first rank
costs 2 skill points and each subsequent rank costs 1 more. They reset on
prestige:

| Skill | Prerequisite | Effect per rank |
| --- | --- | --- |
| Endless Knowledge | Deep Focus | +1% general XP; ranks add together. |
| Growing Fortune | Compound Interest | +1% regular message money; ranks add together. |
| Nurturing Nest | Warm Nest | Multiply incubation time for new eggs by 0.99. |
| Quick Scavenger | Scavenging Efficiency | Multiply scavenging cooldown by 0.995. |

Nurturing Nest and Quick Scavenger compound with each rank. Existing egg
deadlines and scavenging cooldowns do not change. Incubation and cooldown times
have a minimum of 1 millisecond; Quick Scavenger applies after the existing
60-second minimum for other cooldown reductions.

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
- Search and sort by combat stats. Individual cards show total Potential (out
  of 155), and copies within a group can be sorted by that total.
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
You can also scavenge from your profile's Items tab; it shares the same
cooldown and rewards as the Discord command. The website counts down locally
and refreshes the cooldown when you open or return to the tab; the server
checks the cooldown again whenever you scavenge.
Within each rarity, scavenging odds use the higher of current circulation and
the item's recent-drop score. Each successful search adds one to the score of
each distinct item found. The score halves every seven days; drops before
tracking began are not
included. The detailed item overview shows the current score. Item prices
continue to use actual circulation.
Extra finds are rolled independently. Every 100% extra-find bonus guarantees
one extra roll, and the remainder is the chance of another; available backpack
space still limits the number of items.

Scavenging grants a base 15 XP plus a rarity bonus per item: Common 0,
Uncommon 15, Rare 40, Epic 100, Legendary 250, Mythic 600, and Eternal 1,500.
Each item also grants up to 1,000 XP based on its circulation-adjusted sell
value. Scavenging and general XP bonuses apply afterward.

XP Tomes can be found through scavenging or lootboxes and used with `/use` or
from your profile. Each rarity has three types:

| Rarity | XP Tome (base XP) | Insight Tome (current-level XP) | Ascension Tome (level requirement) |
| --- | ---: | ---: | ---: |
| Common | 25 | 5% | 1% |
| Uncommon | 100 | 10% | 2% |
| Rare | 500 | 15% | 3% |
| Epic | 2,000 | 20% | 5% |
| Legendary | 10,000 | 30% | 8% |
| Mythic | 50,000 | 40% | 12% |
| Eternal | 250,000 | 50% | 20% |

Insight uses your accumulated XP toward your current level; Ascension uses the
total requirement for the next level. Percentage rewards round down to a
minimum of 1 base XP. General XP skills, prestige, equipped companion and vote
bonuses apply; scavenging-only and temporary-boost skills do not.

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
- In profile Settings, protect individual items, categories, or rarities from
  both manual bot sales and auto-sell. These protections do not block player
  auctions; matching any selection is enough to protect an item.
- Use `/sell` or the Items tab to sell items at their listed prices. Selling a
  tool to The Mall requires confirmation; equipped tools cannot be sold, and
  tools are excluded from auto-sell and bulk sales.
- After Experience Gain II, unlock Auto-Sell for one point and turn it on in your
  profile Settings. New scavenged items are sold to The Mall at their current
  circulation-adjusted value; protected recipe ingredients and tools are kept.
  Other item sources are unaffected, and a full backpack still blocks scavenging.
  Prestige resets the setting until you unlock the skill and enable it again.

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

### Build on your three plots

A level 1 lodge has three building plots. You can own at most one of each
building, and construction costs come from the **base vault**, not your wallet.

| Building | Cost | Construction time | Benefit when complete |
| --- | --- | --- | --- |
| Bank | $20,000 | 30 minutes | Earn 1% of deposited money every 24 hours. |
| Storage | $12,000 | 10 minutes | Store 20 more items. |
| Vault | $15,000 | 15 minutes | Store $10,000 more. |
| Barn | $18,000 | 20 minutes | Store 2 more companions. |
| Hatchery | $25,000 | 30 minutes | Breed companions and hold up to 2 eggs. |
| Farm | $22,000 | 25 minutes | Grow Companion Feed from seeds. |

Bank income continues offline, compounds daily, rounds down, and stops at
vault capacity. Construction and hatchery timers show live countdowns.

Demolishing a building or cancelling construction gives no refund. You must
first withdraw any assets that would exceed the remaining storage capacity.

## Breeding and hatching

Complete a Hatchery, then manually pick one male and one female companion of
the **same species** from base storage and attempt breeding.

- Each attempt costs **2 Companion Feed**, spent even if it fails.
- Each attempt has a base **50% egg chance**.
- Both parents rest for **5 minutes** after an attempt.
- A successful attempt makes the female **pregnant**: she shows her pregnant
  image and cannot breed again until the egg hatches.
- The Hatchery holds at most **two eggs**. Eggs are named after the species
  and list their parents.
- Base incubation is a random **30-1440 whole minutes (30 minutes to 24 hours)** per egg.
- Eggs hatch automatically when their timer ends and your base has companion
  space. Otherwise, they wait. Incubation continues while you are offline.
- Companions no longer breed automatically.

Click **Family** on a companion (or select one in the Hatchery) to see its
parents and children. Before demolishing the Hatchery, let all eggs hatch.

### Farm and Companion Feed

Plant seeds in up to four fields; each seed matches a companion rarity.
Higher rarities cost more, grow longer, and yield more feed. Seeds are paid
from the base vault, and you harvest ready fields for Companion Feed. Use the
Base tab on the website, or plant and harvest with `/base` in Discord.

| Seed | Cost | Growth | Feed |
| --- | --- | --- | --- |
| Common | $140 | 30 minutes | 1 |
| Uncommon | $250 | 1 hour | 1-2 |
| Rare | $430 | 2 hours | 2-3 |
| Epic | $720 | 4 hours | 2-4 |
| Legendary | $1,150 | 8 hours | 3-5 |
| Mythic | $1,700 | 16 hours | 3-6 |
| Eternal | $2,600 | 24 hours | 4-7 |

The Farm cannot be demolished while crops are planted.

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
| Common | 5 minutes | Find it; no crafting recipe. |
| Uncommon | 10 minutes | 2 Common crystals + 2 Moonleaf |
| Rare | 20 minutes | 2 Uncommon crystals + 2 Amber Shards |
| Epic | 40 minutes | 2 Rare crystals + 2 Silver Ore |
| Legendary | 80 minutes | 2 Epic crystals + 2 Sunstones |
| Mythic | 160 minutes | 2 Legendary crystals + 2 Echo Crystals |
| Eternal | 320 minutes | 2 Mythic crystals + 2 Worldglass |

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

After Treasure Recovery, unlock four Lasting Boost and four Potent Boost skills.
Each duration tier multiplies newly activated consumable and lootbox boost
duration by 1.25; each power tier multiplies the bonus portion by 1.2. Tiers
stack multiplicatively and do not change boosts already active.

Boxes and unused boosts do not occupy backpack slots. If an item reward cannot
fit, it stays saved in its box until you make room; reopening cannot reroll it.
Check your profile's Boosts tab for active effects and live time-remaining countdowns.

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
and check restock alerts for new stock. In Discord, `/shop` privately shows the
current selection and lets you buy 1, 5, or 10 of an item. The Mall is only on the
website.

Item sell values change with circulation. An item's supply compared with other
items of the same rarity has the strongest effect: scarce items are worth more,
and abundant items less. Supply in other rarities provides a smaller increase.
Zero and one copy have the same value when the rest of the market is unchanged;
sellable items are worth at least $1. Scavenging XP uses the current sell value.
Enable detailed overview in Settings to see an item's base price on its detail
page alongside the current price.
Each item page also charts bot sell value, item circulation, and baseline scavenging probability over the last hour, day, week,
30 days, 365 days, or all recorded history. Values are sampled once per minute
while the API is running, starting after deployment, and history is retained.
Longer ranges show the latest sample per interval; gaps mark missing samples,
and changes between samples may not appear. The chart uses separate scales for
each trend. Probability uses no player bonuses or tools. New samples include recent-drop scores;
older probabilities use available circulation and the current item catalog and formula, without
historical recent-drop scores, which were not recorded. Missing early item counts use their first
recorded count, or zero when no count exists. For older price history, the first recorded circulation
count is backfilled as an estimate; actual earlier counts are unknown. Select
the legend labels to toggle each line, and hover over the chart to inspect the
nearest sample. Backpacks have no circulation line, and non-scavengable items have no probability line.
These are not auction prices.
For example, with no items in other rarities, an item with one copy versus ten
other copies of its rarity is worth 10% above its base value; reversing those
counts makes it worth 10% below. The effect grows gradually with the supply
ratio, while other rarities add at most 5%. Prices are rounded to whole dollars.

The rotating shop keeps a randomized markup until restock, applied to each
item's current sell value, so its price can change between restocks. Purchases
require enough wallet money and backpack space. The rotating stock excludes
backpacks. If a displayed website sale or shop purchase price changes before
confirmation, refresh and check the new price.

Items sold to the bot through Discord or the website enter **The Mall** tab on
the Store page, where all players can buy them at their current sell value. They
remain until bought, including across restocks. Backpacks do not count toward
item circulation; other items in The Mall do.
Sales made before this section was introduced are not included.

The **Companions** section of The Mall sells the companions of deleted accounts
at their net worth value (rarity, variant, and Potential). A companion keeps its
variant, Potential, gender, and family, but loses its nickname.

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
vote awards a **Vote Crate**, a temporary XP bonus for chat, scavenging and XP
Tomes, and a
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

The native Rust SSH admin app's **Status** page shows bot uptime, Discord connection,
server count, and unique human members deduplicated across servers (not just
registered players). It lists every container in the connected Compose project,
including the bot, API, PostgreSQL, Redis, and stopped services.

The desktop console uses a fixed dark navy theme, cyan accents, sidebar
navigation, separate connection/workspace panels, and responsive status cards.
It stays dark even when Windows uses a light theme.

There is no desktop polling/update timer. Persistent SSH streams deliver Discord
status changes through Redis Pub/Sub, log writes through filesystem events, and
CPU, RAM usage/limit and cumulative disk read/write I/O through `docker stats`.
Docker samples resource usage at its own cadence (typically about once a second);
this is not zero-latency telemetry. Container lifecycle events refresh the service
inventory. Writable-layer and mounted-directory disk measurements run on resource
and lifecycle events, with overlapping scans coalesced. Uptime advances locally
between heartbeat samples; a missing heartbeat makes bot status unavailable.
Shared mounts are shown for each container using them and must not be summed.
Images and Docker's own logs are excluded. Mount measurements require `du` inside
running containers; unsupported or inaccessible metrics are explicitly unavailable.
GPU usage is unavailable because Docker stats has no per-container GPU metric
and the supplied Compose setup does not expose GPUs.

Rebuild and restart the API and bot to install `adminStream.js` and enable status
publication: `docker compose up -d --build api bot`. No public admin endpoint,
additional port, or Docker socket mount is needed. Use the same trusted SSH
key/agent and host key as the database and log views. Stream failures are shown
explicitly; use **Reconnect streams**, **Reconnect logs**, or the Status reconnect
button to retry. Streams continue across tabs and while the Windows app is hidden.

Build the desktop app with a current stable Rust toolchain:

```bash
cargo run --manifest-path desktop/admin/Cargo.toml
cargo test --manifest-path desktop/admin/Cargo.toml
cargo build --release --manifest-path desktop/admin/Cargo.toml
```

Build on Windows with Rust's MSVC toolchain and Visual Studio C++ Build Tools.
The standalone executable is `desktop/admin/target/release/prestigious-admin.exe`;
OpenSSH must be on PATH. Electron and Node.js are no longer needed on the desktop.
On Linux, install a C compiler, pkg-config, X11 and OpenGL development libraries;
run within a graphical desktop. Linux window close exits rather than hiding to
the Windows-only system tray. Windows closing hides to the tray; Open restores
the window and Exit quits, with confirmation for unsaved edits.

Database browsing, filtering, 50-row pagination, typed JSON tree editing and
SQL NULL controls remain available. JSON numbers retain their exact text and
duplicate JSONB keys are rejected. Saves require confirmation and reject
concurrently changed rows. Database reads are explicitly requested, not silently
refreshed while editing. Logs support local live filtering and paginated history;
the native viewer retains the latest 10,000 received lines in memory, while full
history remains on the server. Connection settings (not credentials) are saved
locally; select **Disconnect / edit connection** before changing hosts.

## Website deployment

The Compose API service mounts `public/`, `private/`, and `CHANGELOG.md`
read-only from the project directory. After applying this Compose change once,
updates to those files do not require rebuilding the image. Existing open tabs
automatically reload when their own page, or a script or stylesheet it links to,
changes in `public/` or `private/`. Hidden tabs pause update checks and check
immediately when visible again; refresh manually to see changelog-only edits.
A tab in the middle of a casino game or battle reloads after the game ends. A new
game registers itself by adding a function to `window.siteReloadGuards` that
returns `true` while it is being played.
Update checks reuse per-file hashes while file metadata is unchanged, and
recalculate changed files.

Website pages include versioned script and stylesheet URLs with long-lived browser
caching. Each file has its own version, so browsers only download the files that
changed. Unversioned assets are revalidated on each request; keep the version
injected by the API when changing page asset links.
The Cloudflare cache rule `Prestigious static assets respect origin cache` scopes
this policy to the Prestigious hostname and its static paths, with Browser TTL
set to Respect origin. Update the rule if additional static paths are added.

To compare leaderboard payloads and lobby persistence locally, run
`npm run build` followed by `node scripts/benchmark-performance.mjs` with
`POSTGRES_URL` and `REDIS_URL` configured. It reads player records and uses a
temporary PostgreSQL table for synthetic lobby writes. If PostgreSQL runs in
Compose without a host port, set `BENCHMARK_POSTGRES_HOST` to its container IP.
`node scripts/benchmark-read-endpoints.mjs` measures warm homepage and ownership
highlight requests against the local API (or an optional URL argument).
Player totals are cached for ten seconds and ownership highlights for five;
Discord membership statistics remain independently refreshed.
Companion catalog image bytes are fetched on startup and only reloaded when a
row's edit time changes. Profile item and companion requests load concurrently.
Trade polling refreshes inventory on startup, on demand, or after trade changes;
it polls an open trade every five seconds and the idle trade list every 15
seconds. Lobby lists poll every five seconds, while active games remain at one
second. These page polls pause while the browser tab is hidden and refresh when
it becomes visible again.
The homepage totals query disables PostgreSQL JIT only within its read-only
transaction. After `npm run build`, `node scripts/benchmark-home-cold.mjs` measures cold homepage
requests against the configured PostgreSQL and Redis; for Compose-only
connections, set `BENCHMARK_POSTGRES_HOST` and `BENCHMARK_REDIS_HOST` to their
container IPs.
The companion circulation list and profile collection groups use cached,
104-pixel WebP thumbnails for PNG and JPEG artwork. Individual profile copies
and team, battle, marketplace listing and family-tree portraits use 288-pixel
thumbnails with their selected appearance. Trade and Painiataro portraits use
104-pixel thumbnails. If a thumbnail fails to load, the original is used.
Animated variants, GIF, WebP and animated PNG sources retain their original
format. Full-size artwork remains available on companion detail pages. Docker
builds precompute thumbnails for bundled artwork; other artwork is generated
with FFmpeg on first request. Changed artwork invalidates the cached thumbnail.
Picture addresses carry a version based on the artwork's contents, so browsers
keep each picture for up to 30 days and download it again only when it changes.
Raise `artworkRenderVersion` in `src/resources/companionImages.ts` when
thumbnails or variants are drawn differently.
Unchanged catalog refreshes retain cached variant animations; changing artwork
invalidates cached images only for that species.
To precompute bundled thumbnails locally after building, run
`node scripts/generate-companion-thumbnails.mjs`. After building,
`node scripts/benchmark-companion-thumbnails.mjs`
measures local circulation image transfers using the configured database
(`BENCHMARK_POSTGRES_HOST` can override its host).
`node scripts/benchmark-profile-portraits.mjs original` and the `thumbnail`
mode compare representative profile and team image transfers.
`node scripts/benchmark-battle-portraits.mjs` measures active and switch-menu
portraits selected by the current battle view against the local API.
`node scripts/benchmark-screen-portraits.mjs original` and `thumbnail` compare
representative marketplace, trade, family-tree and Painiataro image transfers.
`node scripts/benchmark-companion-animation-cache.mjs` measures local AVIF
generation and cache lookups after simulated unchanged catalog refreshes.
`node scripts/benchmark-request-efficiency.mjs before` and `after` compare
catalog refresh cost, simulated profile request latency, and request rates
derived from the trade and lobby polling schedules.
`node scripts/benchmark-site-version.mjs` measures website version checks after
the five-second cache expires; build first.

To apply the mounts to an existing deployment, run
`docker compose up -d --no-deps --no-build api`. This recreates the API container
once and briefly interrupts the website. Deploy compatible API and bot code
first if the website changes depend on backend changes. TypeScript, bot code,
dependencies, and companion artwork still require a rebuild and restart.
All edits in the mounted directories become live, including uncommitted edits.

The public credits page uses `DEVELOPER_ID` and `ARTIST_ID` for its Discord
avatars and player profile links, and shuffles existing companion artwork
(item artwork is not currently available). Set `DEVELOPERS` to a comma-separated
list of Discord user IDs to grant additional developer-panel access;
`DEVELOPER_ID` retains access and is the person credited as developer.
Developer and artist badges and the top three current money and XP ranks appear
as symbol badges on player profiles and Discord profile cards.
Additional panel access does not grant the primary developer's casino-view
privileges. `DEVELOPER_ID` and `ARTIST_ID` are passed to both API and bot;
recreate the affected containers when changing these environment settings.

To enable Web Push, generate a persistent VAPID key pair with
`npx web-push generate-vapid-keys` and set `WEB_PUSH_PUBLIC_KEY`,
`WEB_PUSH_PRIVATE_KEY`, and `WEB_PUSH_SUBJECT` (a `mailto:` address or HTTPS
URL) in the deployment environment. Keep the private key secret and retain the
same key pair across restarts. Rebuild and restart the API service after adding
the variables. The API processes timer events and queued push deliveries in the
background; failed device deliveries are retried.

The changelog is a single-file mount. If an editor replaces it rather than
editing it in place, recreate the API container with the command above to see
the new file; no image rebuild is needed.

## Top.gg announcements

Run `npm run announcement` to generate a JSON draft and Markdown preview for
the latest released changelog entry. Review and edit the JSON in
`announcements/`; changes to the Markdown preview do not change the payload.
Then run `npm run announcement:publish` to publish that release's JSON draft.
The command displays the version, title, and draft path and asks for
confirmation; only `y` or `yes` publishes it.
The command reads `TOP_GG_TOKEN` from the environment or the root `.env` file;
use a Top.gg v1 project token and keep it secret. It will not publish an older
draft if the latest release has no draft.

Publishing creates a new public announcement. Top.gg allows one announcement
every four hours. If a network error occurs, check Top.gg before retrying,
because the request may have succeeded despite the error.

## Source layout

The `src/` root contains the bot, API, and administration entry points.
Gameplay modules are grouped under `game/` by domain: `base/`, `casino/`,
`companions/`, `economy/`, `guilds/`, `items/`, and `players/`. Other backend
modules are in `admin/`, `core/`, and `web/`. Discord commands, API routes,
shared resources, and scripts remain in their respective `bot/`, `api/`,
`resources/`, and `scripts/` directories.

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
| `/auction browse`, `/auction mine` | Browse auctions, or check your bids, listings, and claims. |
| `/base` | Privately check your base's timers and storage, harvest crops, and plant seeds. |
| `/shop` | Privately browse the Bot Shop's current stock and buy items. |
| `/rob` | Attempt to rob another player's wallet. |
| `/vote` | View your voting streak and reward links. |
| `/server-level profile`, `/server-level leaderboard` | View server-specific progression. |

Building and moving things in your base, breeding, egg acceleration, bidding and
selling at auction, The Mall, and casino games are available through the website.
