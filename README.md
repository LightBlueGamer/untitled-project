# Changelog

Updates are listed newest first. Each entry summarizes the features and changes
introduced in that release.

## Website updates

Open website tabs automatically refresh when deployed website files change,
usually within 15 seconds (background tabs refresh when they become visible).
This can interrupt an active game or discard unsaved form entries. The first
deployment of this feature requires users to reload already-open tabs once.
Rebuild and restart the API service to deploy website changes in Docker.
Website assets are revalidated on reload so browsers receive the new files.

## Starter base

Every player has a private starter base, accessible from the **Base** tab on
their profile after signing in. It holds up to 50 individual items, 50,000 money
and five individual companions, separately from the player's inventory and
wallet. Deposit and withdraw money and items in the Base tab. Send an individual
companion from its card in the Companions tab, and return it from the Base tab.
Stored assets cannot be used, sold or traded until withdrawn; items must fit in the backpack on
withdrawal. Sending a tool unequips it, and sending an equipped or team
companion removes that copy from equipment or its team. Companion identity
and traits are preserved. Finish or forfeit an active battle before storing
companions. Rebuild and restart both the API and bot services.

The level 1 lodge has two building plots; each building can be built once, and
costs are paid from the base vault. Bank ($20,000, 30 minutes) earns 1% of the
vault balance every 24 hours after construction, including while offline.
Earnings are rounded down daily, compound, and are limited by vault capacity;
they are applied when the base is next accessed or changed. Storage ($12,000,
10 minutes) adds 20 item slots, Vault ($15,000, 15 minutes) adds $10,000,
and Barn ($18,000, 20 minutes) adds two companion slots. Hatchery ($25,000,
30 minutes) enables breeding. Bonuses start when construction finishes.
Buildings and unfinished construction can be removed without a refund;
removal is blocked if stored assets exceed the remaining base capacity.

In a completed Hatchery, assign one male and one female of the same species
from base storage. Parents stay in the base and cannot be withdrawn until
unassigned. Every 30 minutes there is a 25% chance of an egg; breeding pauses
when both egg slots are full and resumes when an egg hatches. Eggs hatch
automatically into base storage after a random 24–168 hours, or wait until
there is companion space. Eggs keep hatching after the pair is unassigned;
remove the pair and hatch all eggs before demolishing the Hatchery.

An offspring inherits three distinct Potential stats, each randomly chosen
from either parent, and rolls the other two normally. Gender follows the usual
species odds. Only parental variants can appear: a single variant parent gives
half its normal wild chance, and two parents of the same variant double it.
Different variant parents each give half their variant's normal chance.
Breeding and hatching continue while offline; the API processes them in the
background and whenever the base is accessed.

## Robbery

Use `/rob user` to attempt to take money from another player's wallet; base
vault money is safe. The target's wallet must contain money, but the robber's
can be empty. An eligible attempt has a
75% chance to succeed and starts a one-hour cooldown for the robber, even on
failure. A successful robbery also protects the target for one hour.
The target's wallet is multiplied by `1% + 24% × (smaller wallet / larger
wallet)` to form a pool. A uniformly random 10%–50% of that pool is taken
(in 0.01% steps),
rounded down to whole dollars with a $1 minimum. Equal wallets give the largest
pool; a greater difference between wallets reduces it toward 1%.
Rebuild and restart both services, then run `npm run deploy:commands` to
register the updated Discord commands.

## Top.gg voting rewards

Each verified Top.gg vote gives a Vote Crate and a temporary boost to XP and
money earned from rewarded chat messages. Vote Crates appear in
`/lootbox list` and open with `/lootbox open`, alongside ordinary lootboxes.
`/vote` shows your current streak with links to Top.gg and your profile. The
profile Overview tab shows the streak as a 1–100 tick bar: every 5th and 10th
tick is highlighted, and hovering a tick shows that streak's reward. Lifetime
milestones are listed below the bar. Crates can contain items, companions
or lootbox boosts. A full backpack preserves an item reward until there is
space. Vote Crates cannot be auctioned.

After a vote is recorded, the bot DMs the voter with their crate count, chat
boost and duration, and a link to vote again tomorrow. The API uses
`DISCORD_TOKEN` to send the DM. If the voter has DMs closed, they still keep
their rewards. Repeat deliveries of the same vote do not send another DM.

Each vote event counts once, including weekend events with a higher Top.gg
vote weight. Every vote within 24 hours of the preceding vote increases the
streak; at 24 hours or later it resets to one. The chat boost starts at +1%
for one hour and gains one percentage point per streak vote. Its duration
increases by five minutes at each multiple of five, except multiples of ten
add 15 minutes instead. Each vote refreshes the boost using the new streak.
At 10, 25, 50 and 100 lifetime votes, that vote awards an extra crate and its
boost gains two percentage points and two hours. Crates retain the streak at
which they were earned. Each additional streak vote increases their rarity
weighting factor by 0.01, with no streak cap; ordinary lootbox reward and find
bonuses also apply when opening them.

Configure a **v1** Top.gg webhook for `vote.create` at
`https://<your-public-host>/api/topgg/vote`, and set the generated webhook
secret as `TOPGG_WEBHOOK_SECRET` in the deployment environment. The API also
requires `DISCORD_CLIENT_ID` to verify the project. Expose the endpoint over
HTTPS through the existing reverse proxy; do not commit the secret. Rebuild and
restart both API and bot services and run `npm run deploy:commands` to
register `/vote`. The endpoint verifies Top.gg's HMAC signature and accepts
`webhook.test` without awarding rewards. Failed vote processing returns an
error for Top.gg to retry; inspect API logs and Top.gg delivery status if
deliveries fail. Legacy v0 webhooks are not supported.

## Server admin page

The Admin tab lists servers where the signed-in user owns the server or has
Manage Server or Administrator permission, whether or not the bot has joined.
Select a server
icon to open its admin page; hover over an icon to see its name. Server access
is checked again when the page loads. If the bot is not in the server, the
page offers an invite for that server; refresh after adding it. The API needs
`DISCORD_TOKEN` to check bot membership and `DISCORD_CLIENT_ID` to create the
invite. Sign in again
to grant Discord's server-list access if you signed in before this feature or
if Discord access expires or is revoked. Discord access tokens are stored in the
server-side Redis login session and removed with it on logout or expiry.

### Server leveling

On a server's Admin page, enable server leveling and save the settings. It is
disabled by default and stores progress separately for each server and member;
disabling it preserves existing progress. Eligible chat messages award server
XP at most once per 30 seconds per member per server, independently of global
XP, skills, companions and rewards. The default level curve matches the global
curve. Server prestige happens automatically at level `10 * 2 ^ prestige`,
resetting the server level and XP; it does not grant global prestige buffs.
Use `/server-level profile` and `/server-level leaderboard` to view progress.
Rebuild and restart the API and bot and run `npm run deploy:commands` to
register the new command.

Admins can set separate formulas for XP needed for the next server level and
XP awarded per message. Both support `level`, `prestige`, decimal numbers,
`+`, `-`, `*`, `/`, `^` and parentheses. The message formula also supports
`baseXp`, an independent random integer from 15 to 40, and `random(X, Y)`,
which chooses an integer between the inclusive integer bounds X and Y.
Each random call is rolled when a message is awarded. Level requirements
cannot use random values. Custom results round to the nearest integer;
`default` for the level formula preserves the exact global curve. The reset
buttons restore each default in the form; save to apply them. Previously saved
formulas using `floor()` or `ceil()` remain usable unchanged, but new formulas
cannot use them. Level requirements must be between 1 and
`9007199254740991`, and message awards between 0 and 100000. Formulas are
checked before saving and again for each award; a formula that becomes invalid
at a later level prevents that award and is logged. Changing a formula keeps
existing progress and applies the new curve on the next eligible message. An
award that would advance more than 10,000 levels is rejected and logged.

An optional announcement channel applies to both global and server level-ups,
including global XP from scavenging, even if server leveling is disabled.
Messages sent there are not automatically deleted. Without a selected channel,
announcements go to the triggering channel and expire after 30 seconds. The
channel selector includes text and announcement channels visible to the admin;
the bot must also be able to send there. If sending to the configured channel
fails, the bot logs the error and posts a permanent notice in the triggering
channel instead.
If announcement settings cannot be loaded, the bot also keeps the fallback
message and reports the failure there.

Server admins with Manage Roles can add any number of role rewards for an exact
prestige, level, or both. The role must be below both the admin's and the bot's
highest roles (the server owner is exempt from the admin hierarchy limit).
Rewards and leaderboard controls are available after enabling and saving server
leveling; disabling leveling preserves their existing data.
Existing members currently matching a new reward are queued;
future progression and manual increases queue crossed milestones. Queued grants
are retried on failure and the page shows pending counts and errors. The bot
needs Manage Roles and must outrank recipients and reward roles. Removing a
reward, prestiging, or resetting progress does not remove roles already earned.
Existing bot installations may need the Manage Roles permission added.

The server leaderboard on the admin page allows users with Manage Roles to edit
or reset lower-ranked members' server prestige, level, and XP. Edits reject stale
values and cannot set XP at or above the next level requirement or a level at
or above the prestige threshold. Editing a member does not change global progress.

## Windows administration desktop

The optional administrator app connects to the Docker host over SSH to browse
PostgreSQL tables, edit row fields, and read the combined bot and API
console logs. Direct edits bypass application rules and do not invalidate
caches; running services can overwrite changes. Back up the database first and
coordinate changes with running services. The SSH account needs Docker Compose access;
Docker access is effectively root access, so use a trusted administrator account
and keep its SSH key secure. No management port or database port is exposed.

On the server, update the project and run `docker compose up -d --build api bot`.
This recreates those services and begins saving their stdout and stderr to
`combined.log` in the `application_logs` Docker volume, tagged with timestamp,
service and stream. Enabled debug messages are included. Previous `api.log`
and `bot.log` files remain in the volume but are not shown or imported. The volume is
persistent across container recreation, but is deleted by commands such as
`docker compose down -v`; back it up separately. Existing console output before
this change is not imported. The logs are not rotated or capped, so monitor
disk space and arrange backups. If writing the log fails, the affected service
stops instead of silently running without its persistent log. Logs may contain
sensitive data. The existing website debug view still retains its most recent
500 debug entries; the desktop reads the separate full console files.

The one-shot `log-permissions` service prepares the log volume before the API
and bot start. It fixes ownership of the directory and `combined.log` for the
non-root application user without truncating existing logs. Only this setup
service runs as root; the directory and file remain private (0700 and 0600).
If startup reports `EACCES` for `combined.log`, update and run
`docker compose up -d --build api bot` so the permission setup runs before
restarting the services. Do not delete the log volume to repair permissions.

On Windows, install Node.js 22.12 or newer and Windows OpenSSH. Configure
key-based SSH authentication (or an SSH agent), then connect once with the
Windows `ssh` command and verify the host fingerprint. The desktop app uses
strict host-key checking and cannot prompt for SSH passwords or unknown keys.
The SSH user must be able to run `docker compose` without an interactive sudo
prompt in the project directory.
Each request starts a short-lived Compose container from the API image, so
saved logs remain accessible even if the API or database is stopped, as long as
Docker, the image, and the log volume are available.

To run from source:

```powershell
cd desktop/admin
npm ci
npm start
```

For a standalone Windows folder, run `npm run package:windows` and copy the
whole `build/Prestigious Ledger Admin-win32-x64` folder to Windows. Start
`Prestigious Ledger Admin.exe` from that folder; the executable needs its
accompanying files. Enter the SSH host, user, port, and absolute server project
directory, then connect. Those non-secret connection details are saved locally.
Select a table, optionally find a row by text, and select the row to edit its
fields. Browse using Previous and Next. JSON and JSONB fields use an expandable
tree to edit, add, remove, and change the type of keys and values; other fields
are edited as text. Values are sent as text, JSON numbers must be valid, and SQL
NULL is distinct from JSON null and an empty string. Primary keys
and generated columns cannot be edited; tables without a primary key are
read-only. Saving checks whether the row has changed since it was loaded.
The app does not offer arbitrary SQL, row insertion, or deletion.

The combined log opens at the latest 200 lines and checks for newly completed
lines every 5 seconds while the log view is visible. The text filter applies to
the current live view. Use Browse from start to read the full history in pages;
enabling live updates returns to the latest entries. Each refresh uses a
short-lived SSH/Compose request. Debug messages are displayed with their context
instead of raw JSON; filtering and the stored logs still use the original text. Logs are saved
continuously on the server even when the app is closed. Closing the window hides
it in the Windows system tray; click the tray icon to reopen it, or use its
right-click menu to exit.

## Windows Discord presence

The optional Windows tray app shows your Prestigious Ledger level, prestige, XP
and balance as Discord Rich Presence. Run `Prestigious-Ledger-Presence.exe`
with the Discord desktop app open and activity sharing enabled. The app detects
the signed-in Discord user locally and reads their public player profile from
`https://prestigious.mot-dnd.org`; it does not store a Discord token. Your
activity is visible to others according to your Discord privacy settings.

Right-click the tray icon to view connection errors, refresh, open your profile,
toggle Windows startup, or quit. It retries when Discord or the website is
unavailable. The first run enables startup for the current Windows user; turn
it off in the tray before deleting or moving the executable. Moving it requires
running it again to update the startup path. The app refreshes every minute.
Discord may prioritize another running game's activity. To update the app, quit
it from the tray before replacing the executable, then start the new version.
If it cannot connect, the tray status shows the current step or error.

To build it on 64-bit Windows with Go 1.24 or newer:

```powershell
cd desktop/presence
New-Item -ItemType Directory -Force build
go build -trimpath -ldflags="-s -w -H=windowsgui" -o build/Prestigious-Ledger-Presence.exe .
```

The app must be able to access the website and its Discord application ID.
If Discord rejects the Rich Presence request, the tray status reports the error.

## Compendium

The Compendium brings the companion circulation and item catalog together under
one navigation entry. Switch between their separate lists from either page;
existing companion and item links continue to work.

## Chance list

Run `npm run chances` to print all companion species and items with their
rarities and baseline `1 in X` chances. To save only the list, use
`npm run --silent chances > chances.txt`.
Companion odds are per wild encounter and include all variants; item odds are
per scavenge item roll. Non-scavengable items are marked accordingly. The
offline baseline assumes zero circulation and no tools, skills, auras, prestige
or consumable bonuses; actual odds vary and lootbox odds are different.
Wild encounters and scavenging first select a rarity with weights Common 65.47,
Uncommon 22, Rare 7, Epic 3, Legendary 1.5, Mythic 0.8 and Eternal 0.23,
then select within that rarity using equal base weights adjusted by circulation.
Companion weights are divided by `1 + circulation / 25`; item weights by
`sqrt(1 + circulation / 10)`, with a 10% minimum for items reached at 990
copies. These are relative
weights: every roll still produces a reward, and high-circulation entries can
still appear. Nine copies reduce weight by about 26% for companions and 27%
for items compared with zero copies; actual odds also depend on other entries.
Rarity bonuses adjust the rarity roll; tools also affect individual item weights
and can exclude items. Rarities with no eligible items are omitted.
Companion lootbox rewards retain their own individual weights and rarity
distributions. Variant chances are rolled separately.

## Companion teams

### Player trades

Use the Trade page or `/trade invite` to invite another player. Both players
can use either the website or Discord for the same trade. Accept the invitation,
then add money, items, individual companion copies, lootboxes, Vote Crates or unused
lootbox boosts. Use `/trade add` and choose money or an owned asset from
autocomplete; `/trade remove` and `/trade claim` also offer autocomplete.
`/trade view` shows the active offer and its buttons. `/trade list` shows
pending invitations, active trades and claims, with website and Discord links
where available.
Assets are reserved immediately, and changing either offer resets both ready
and confirmation states. After both players press Ready, both must press
Confirm trade for the exchange to complete. Refresh stale views before
confirming. Either player may cancel; unfinished trades expire after one hour
without a change.
Each player can have one active trade at a time; invitations remain pending
until accepted. Existing overlapping active trades must be resolved on the
website before using active-trade commands. Players receive a Discord DM when
a trade becomes active if their DM settings allow it. Server trade views update
automatically, including changes made on the website; use `/trade view` to
refresh a trade in DMs. If DMs are unavailable, use `/trade list` or the website.
Set `WEBSITE_URL` to the public website origin so links in Discord work for
both players; otherwise links use the Discord redirect origin or localhost.

Team companions, backpacks and lootboxes or Vote Crates with pending rewards
cannot be traded. Offering the final equipped copy unequips it. Companion
copies retain their traits and nickname; Vote Crates retain their original
rarity bonus. If incoming or returned items do not
fit in a backpack, or money would exceed the balance limit, they remain in
trade claims until space is available. Claims are accessible on the Trade page
or with `/trade claim`.

Rebuild and restart the API and bot and run `npm run deploy:commands` to
register `/trade`.

Companion artwork can be added to `src/resources/companion-images` using the
companion's exact displayed name as the filename (for example,
`Sootsqueak.png`). PNG, JPEG, WebP and GIF are supported. Variants use their
own named image if present, otherwise the base companion's image, with an
automatic animated silver, gold, shimmering or rainbow overlay, including in
Discord commands: silver has a sheen, gold has large glints, shimmering has
twinkling stars, and rainbow cycles through colors. The website prefers looping
AVIF, with WebP, APNG and GIF fallbacks based on the browser's accepted formats.
AVIF, WebP and APNG preserve partial transparency; GIF cannot. Discord variant
attachments use AVIF. Discord client and embed support for animated AVIF has not
been verified, and Discord cannot automatically select a fallback per viewer.
If the source is animated, its first frame is used beneath the overlay.
For an individual male companion, add an image named with the `_Male` suffix
(for example, `Dewkip_Male.png`). Male variant artwork is preferred, followed
by the base male image; if neither exists, the normal artwork is used. Species
and mixed-gender displays use the normal artwork.
The companion wiki offers variant and gender selectors. For female artwork,
add an optional `_Pregnant` image (for example, `Dewkip_Pregnant.png`); the
wiki displays it alongside the normal image and applies the selected variant's
overlay. Missing pregnant artwork is shown as unavailable.

The Docker image includes FFmpeg for the animated formats. When running outside
Docker, install FFmpeg with the `libaom-av1`, `libwebp_anim` and APNG encoders.
After adding artwork or changing the renderer, rebuild both services with
`docker compose up -d --build bot api`.

Use `/compendium name:<search>` to look up any item or companion, including
variants. Select an autocomplete result to see its details and website guide.
Rebuild the bot and run `npm run deploy:commands` to register the command.

- Each player can build one team of up to five owned companions on the profile
  Companions and Team tabs or with `/team add` and `/team remove`; `/team view`
  can also show another player's team. Duplicate species and variants can be added up to
  the number owned. Teams are separate from equipment and grant no bonuses.
- Companions assigned to a team cannot be traded; remove the specific team
  member first. Other copies of the same species remain tradeable. Rebuild and run
  `npm run deploy:commands` to register the new Discord command.
- Use `/battle challenge` in a Discord server channel to challenge another player,
  optionally with equal bets, and `/battle view` to see challenges or resume a
  battle. Discord and website players share battles; Discord challenges remain
  valid for ten minutes without a presence heartbeat. Shared messages update
  automatically with a public canvas image and buttons. Only the two players can
  use them; moves remain private until resolved, and Switch opens private team
  choices. Unrevealed bench details stay private. Rebuild and
  restart the bot and API, then run `npm run deploy:commands` to register it.
 - Use `/battle practice` to battle a computer in Discord with a public updating
  image and player-only buttons; `/battle view` resumes the same practice battle on
  Discord or the website. The bot needs permission to send messages and attach files. Practice has no
  bets, rewards, or round timer. Rebuild and redeploy commands to add the subcommand.
- In the Companion Arena, a computer opponent borrows a random other player's
  identity but uses its own randomly selected, approximately matched team with
  normal variant odds. Unseen opponents stay hidden until they enter battle.
  If no other named player is available, the bot is called Arena Challenger.

Companion encounter rarity bonuses also form a channel aura: equipped bonuses
from players who messaged in the last five minutes multiply together, up to 5×
Rare-or-higher encounter weights. The triggering player's skill and prestige
bonuses still apply separately.

## Companion variants

- Individual companions have persistent IDs, gender and Potential. Most species have
  an equal chance of male or female. Male chances are 10% for Bramblebee, 25%
  for Runesphinx, 75% for Prismoth, 90% for Coinling, 1% for Dawnphoenix and
  99% for Originwyrm; variants use the same chances. Each stat's Potential is
  rolled independently from 1–31. Each value has 75% of the weight of the
  previous value, so a stat has about a 5.62% chance of rolling above 10.
- Before deploying this migration, back up PostgreSQL and stop all bot and API
  instances, including older versions. Restart them only after deploying the new
  version. The migration assigns traits to existing inventory and auction
  escrow, and assigns specific owned copies to existing team slots. Restoring
  the backup is required to roll back to the old storage format and would lose
  any changes made after that backup.
- New catches and lootbox companions receive traits on acquisition. Team slots
  and auction escrow retain the identity of each copy; auction listings can
  show and select individual copies. The profile companion tab groups copies
  with an individual-copy view. Potential modifies each combat stat:
  `round(variant-scaled stat × (1 + (Potential - 1) / 100))`. Potential 1 gives
  no bonus; 31 gives +30%. Profile and team stats and new PvE/PvP battles use
  these values; battles already in progress retain their original snapshots.
  Potential does not change equipped economy bonuses.
- Owners can rename individual copies from their profile. Names are trimmed,
  limited to 32 characters and cannot contain control characters. A blank name
  restores the species name. Nicknames persist through auction transfers, but
  copies in auction escrow cannot be renamed. Database initialization adds the
  nickname column to existing installations without rerolling any traits.
- Wild and lootbox companions can be Silver (1 in 1,000; 1.10×), Gold
  (1 in 5,000; 1.25×), Shimmering (1 in 25,000; 1.50×), or Rainbow
  (1 in 50,000; 2×). These are separate, non-overlapping outcomes rolled
  after selecting the species.
- Variants scale combat stats, rounded to the nearest whole number, and the
  additional effect of equipped bonuses.
  Fractional variant skill-point bonuses accumulate across level-ups until
  they award whole points. Variants remain distinct when equipped or traded;
  circulation and species selection count all variants together.
- Visit a companion's wiki page to compare its variants and their odds.

## Equipment management

- Pin up to three crafting recipes from their item pages. Their direct
  ingredients are starred in your inventory and when found by `/scavenge`.
  Your profile Settings can protect those item types from all website and
  Discord sales; unpin a recipe or disable protection to sell them.
- Profile collection cards describe companion bonuses and applicable item
  effects, including tool bonuses and consumable duration.
- The profile companion collection shows compact grouped cards, up to 12 per
  page. Select a group to view its individual copies, gender and adjusted stats,
  also paginated by 12. Equip and team actions appear only on individual cards.
  Potential appears in expandable details. Equipped copies have gold badges
  beside their names and gold borders; team members have blue badges
  and borders, with tinted backgrounds for both. Equipped copies appear first,
  followed by team members, before other copies regardless of stat sorting.
  Existing equipment selects the oldest owned copy until a specific copy is
  equipped. Equipment bonuses and slot limits remain unchanged. Stat sorting
  inside a group orders individual copies by their adjusted stats.
- Equip or unequip owned companions and tools from your profile's Companions
  and Items tabs. Other players' profiles remain read-only.
- Use consumables from the Items tab, or select several items and quantities
  to sell together in one atomic sale. Selling the last equipped tool unequips it.
  Click an item card or use Tab and Enter to select it; Ctrl+A (Cmd+A on Mac)
  selects all sellable items while the Items tab is open.
  Active extra-find consumables add their chances; rarity bonuses multiply.
- If all slots are occupied, the website and Discord equip commands ask which
  equipped companion or tool to replace; cancel leaves equipment unchanged.
  Confirmations are rechecked against current slots, equipment and ownership.

## Discord profile and leaderboard

- Website profiles have their own page at `/profile` (your profile when signed
  in) or `/profile?id=<player-id>`. Old leaderboard profile links redirect there.
  The selected profile tab is remembered per player for the current browser tab,
  including after a refresh.
  The Base tab is a construction-themed placeholder for a future feature.
- `/profile` privately displays a profile image with prestige, level, XP
  progress, skill points and balance, with a link to that player's website
  profile. Optionally select another player.
- `/leaderboard` privately displays ten players per page in the website's
  prestige-first ranking, with Previous, Next and My page buttons. The list
  refreshes when a button is pressed, and links to the website leaderboard;
  use `/profile` to create your own entry.
- Rebuild the bot and run `npm run deploy:commands` to register the commands.

## The House Learns

- Challenge Prestigious in heads-up Texas Hold'em on the casino page. Entry is
  $100–$4,503,599,627,370,495; both players begin with 5,000 virtual chips regardless of the entry. Blinds
  start at 10/20; the small blind rises 10% every hand, rounded up, and the big blind is always double it. Tied hands split the pot.
  The tournament ends when one player has all the chips. One deck is used across
  hands; when fewer than nine cards remain, all cards are reshuffled before the
  next hand and the bot's card count resets. Existing matches start counting
  from their current hand after the upgrade.
- Each entry is held until settlement. A loss, forfeit or five-minute timeout
  adds it to the shared pool; a win returns the entry and pays a share of the
  pool at settlement. The share is the greater of 0.1% of the pool or the
  entry divided by 75% of the pool, capped at 100%. Pool prizes are rounded
  down to whole dollars; the remainder stays in the pool. Simultaneous matches
  settle in order, and the new rule also applies to matches already in progress.
  The page's estimate uses the last displayed pool, which may change.
  Disconnecting does not forfeit:
  return before the deadline to resume. After a server restart, active games
  get a fresh five minutes, and unrecoverable games have their entry returned.
  Amounts exceeding the supported balance remain owed and are credited when
  there is room on a subsequent visit to the game.
- Prestigious uses persistent player-specific and shared action frequencies,
  street, whether a player faced a bet, raise size (including pot-size
  overbets), how the player answers being re-raised and how quickly they act
  to adjust its heuristic strategy. A fading "recent" memory (shrinking 15%
  each hand) counts double on top of the all-time record, so a change of style
  is noticed within a few hands. It weights every possible opponent holding by
  how likely it is to take each observed action (raise, call or check),
  blending default assumptions with hands that player revealed after the same
  action, including aggregate starting-hand classes (such as AK suited or
  pocket queens) within each strength band, and any timing tell (what they held
  when they acted quickly or slowly). Class tendencies are smoothed toward
  the available combinations until there is enough evidence; older profiles
  retain their band data but learn classes only from newly completed hands.
  It counts its previously held cards and publicly revealed cards
  since the last shuffle. It simulates 400 runouts against that range, then
  scores folding, calling or checking, a minimum raise, raises of a third,
  half, three-quarters, one and one-and-a-half pots, and all-in by estimated
  match-win chance: raises assume the player folds their weakest holdings,
  more often against larger bets and players who fold to bets, and clear leaks
  are exploited harder as evidence builds (bluffing more against players who
  fold too much, less against players who never fold). Before the river it also
  looks ahead to later betting rounds: draws that come in tend to win extra
  bets, while a hand that is ahead now but gets outdrawn tends to lose extra.
  Match equity is risk-averse, so the bot avoids all-in flips with only a
  modest edge. To avoid being predictable it sometimes slow-plays a very strong
  hand before the river (more often against aggressive players), sometimes
  bluffs a weak hand at roughly the rate a balanced bet of that size would
  (more against players who fold a lot, never against ones who don't), and
  otherwise now and then plays a close alternative.
  After each hand ends, including folds,
  forfeits and timeouts, actions are grouped into rough weak/medium/strong hand
  bands based on the player's cards and board at the time. Weak raises influence
  calls against raises; weak
  checks influence bluffs after checks. The bot cannot use the player's hidden
  cards or the undealt deck while a hand is active. Weak raises are not
  necessarily bluffs.
  Existing counts are preserved, but previously unclassified folded hands
  cannot be reconstructed. This does not guarantee continual improvement.
  Casino payout boosts and the casino developer preview do not apply.
- The private developer dashboard can search players and inspect their stored
  raise, call/check, and fold counts, shared counts, completed-hand bands by
  street and raise size, and resulting strategy adjustments. It does not expose
  hidden cards or individual hand histories in that profile view. Its separate
  live debugger shows the bot's actual cards, its estimated player hand, range
  breakdown and community cards, a current preview, and decision snapshots with
  probabilities, each option's match-win chance and chip EV, the predicted best
  move and the move actually played (marked as a trap, bluff or mixed-in
  alternative when it differs), the strategy notes behind it (stack depth,
  exploited leaks, timing reads, look-ahead) and each option's expected chips
  from later betting rounds. Under the bot's cards it lists all five
  moves (fold, check, call, raise, all-in) with the bot's confidence that each
  is best, highest first, dimming moves that are not legal right now or are
  held back, and updating live while the bot is thinking or pondering. It also
  shows how far the leading move is ahead of the runner-up, in standard errors,
  against the lead currently required. The bot's thinking refreshes about five
  times a second from the server's memory, without a database query, and the
  full view refreshes every second. The newest decision's full log sits right
  beneath the table, followed by a live view of the simulations: the player
  hands simulated most with the bot's equity against each, the next community
  cards that help and hurt the bot most, and the latest simulated runouts
  (player hand, full board and result). Each logged decision keeps the same
  summary of its runouts, and the complete history follows below.
  The table shows a most likely exact player holding and a compatible board
  guess from the most likely final board category given those cards.
  The estimated board category and hand update live during thinking and
  pondering. Exact deals may be tied in probability; next-card percentages
  elsewhere are alternatives, not the odds of the displayed sequence. The
  board-category percentage is conditioned on the displayed hand.
- Prestigious thinks for at least five seconds per move and then until it is
  sure of its best move. Each quarter-second round simulates 400 more runouts
  under a slightly different read of how often you fold and scores every move
  by match-win chance; the final move is planned from every simulation
  combined. Each batch is also scored on its own, and the bot stops once the
  leading move is ahead of the runner-up by 2.5 standard errors (up to 4 when
  the pot and call are as large as its stack), or once the top moves are too
  close to matter. Most decisions take about five seconds and close ones aim to
  finish within 30 seconds. After 30 seconds the required lead is lowered
  gradually, and four minutes is an absolute limit.
- With stacks of 40 big blinds or more, Prestigious only goes all-in, or makes
  any raise committing at least half its stack, when it expects to win at least
  90% of the time if called. With shorter stacks the requirement falls steadily
  to 50% at 12 big blinds; at 12 big blinds or fewer it plays push-or-fold
  preflop (its only raise is all-in, judged on chips alone, assuming a sound
  player calls a share of hands that grows as stacks shrink until this player
  shows otherwise). All-ins risking under a quarter of its stack, such as
  putting a short opponent all-in, are treated as ordinary raises.
- While it is your turn, Prestigious keeps simulating runouts against its read
  of your range ("pondering") until you act, keeping a random sample of the
  latest 60,000. It also plans its reply if you check or call and if you make a
  pot-size raise, and the debugger shows those predicted replies changing live.
  It cannot plan a reply when your action would end the betting round, because
  that depends on the next card. When it is its turn, it reuses the pondered
  runouts that still fit the revealed board, reweighted for what your action
  said about your hand, and discards the rest. If you did what it anticipated,
  it continues that deliberation instead of starting again.
- Thinking runs on the server after your move is saved, so you can still forfeit
  but cannot act until it has moved, and its thinking time never counts against
  your turn timer. This assumes a single server process.
  These estimates are not predictions of the actual deck order.
- The House Learns table shows the pot, each stack and each bet as stacks of
  chip tokens (1 white, 5 red, 25 green, 100 black, 500 purple, 1,000 orange),
  drawn as short side-on piles you can count with the value on the top chip,
  and a count above stacks too tall to draw in full.
- At a House Learns showdown, the result names both hands (for example "pair
  of Kings" or "flush, Ace high"), and the cards that made the winning hand
  (both hands on a split pot) are highlighted while the other cards are dimmed.
  The developer debugger shows the same, highlighting only board cards for the
  player because its table shows the bot's estimate of the player's hand.
- Poker games visually deal hole and community cards in sequence with card
  sounds. In The House Learns, raises and calls play chip sounds (more chips for
  bigger bets and all-ins), checks knock on the table and folds slide the
  cards away, for both your moves and Prestigious's. The casino sound toggle applies, and reduced-motion preferences skip
  the animation. Rejoining an existing hand does not replay its earlier deals.
- In The House Learns, a raise slider sizes your raise from 1% to 100% of the
  chips you have left, with quick 10%, 25% and 50% buttons. It always stays
  within the legal raise range (at least the minimum raise), and typing an
  amount moves the slider to match.
- To run the PostgreSQL tests, set `HOUSE_TEST_DATABASE_URL` to an empty,
  disposable database and run `npx vitest run tests/houseLearnsGame.test.ts
  tests/houseLearnsIntegration.test.ts`. Never use a production database.

## 2026-11-13 — Developer diagnostics

- Added `/store` with an Auction House and a placeholder Bot Shop. Players can
  list items, companions, unopened lootboxes and unused boosts, bid with funds
  held in escrow, and claim winnings (items require backpack space). Auctions
  last 1–168 hours; ending early awards the current highest bidder. A listing
  costs 1% of its starting price per 24 hours, minimum $10, charged on creation.
  If a later fee cannot be paid, the auction ends and the seller is notified
  on their profile. Three optional 24-hour promoted spots start at the greater
  of $100 or 1% of starting price; a full slot requires a higher payment than
  the cheapest spot, with unused time refunded when replaced or ended. Auction
  settlement runs in the API service and catches up after downtime.
- To run the auction PostgreSQL integration tests, provide
  `AUCTION_TEST_DATABASE_URL` pointing to an empty, disposable PostgreSQL
  database and run `npx vitest run tests/auctionIntegration.test.ts`. Never use
  a production database for these tests.
- The Bot Shop in `/store` shares stock globally and regenerates after 24 hours
  with maintenance running about once per minute, or on the next shop request.
  The developer can restock it early from the Store or developer dashboard.
  Selection is weighted by rarity and item circulation; price is rounded from
  2.5–100 times base price, with higher prices favored and scarcity shifting
  prices upward. Backpacks are excluded. Sold-out listings remain visible
  until restock and purchases require sufficient inventory space and balance.
  To run its integration tests, point `BOT_SHOP_TEST_DATABASE_URL` at an
  empty, disposable PostgreSQL database and run
  `npx vitest run tests/botShopIntegration.test.ts`.
- The Bot Shop supports name, rarity and type filters. Signed-in players see a
  restock alert until they mark it read. Public purchase history is retained for
  30 days; purchases made before purchase recording was added are unavailable.
  At least one eligible item is selected per restock, with each additional item
  less likely than the last; rarity and circulation weight the choices.
- Player saves now detect concurrent balance changes and preserve newer
  balances when the save does not modify money, preventing stale saves from
  overwriting casino transactions or other balance updates.
- The website defaults to the Modern palette, with a light/dark switch in the
  header. Profile Settings can restore the Legacy palette; both choices
  are saved in the current browser and apply across the website.
  The character overview groups stats into compact, illustrated sections. A
  profile Boosts tab shows active temporary consumable and lootbox effects,
  their descriptions and expiration times; refresh it to see newly activated
  effects. Permanent and equipment bonuses are separate. Skill-tree
  instructions appear below the tree, with a balance chart showing the
  share of unlocked skills per category; drag, zoom, and keyboard navigation
  remain available without visible tree scrollbars.
- Refreshed the website's RPG-inspired visual design across the homepage,
  navigation, profiles, catalogs, guide, skill tree, casino, and developer page.
- Redesigned profiles with a single prestige, level, and XP progress display,
  plus tabs for overview, companions, items, skill tree, and personal settings.
  The skill tree remains editable on your own profile and read-only for others.
  Discord's `/skills` command lists prerequisite-ready skills and asks for
  confirmation before spending points, even when a skill is not yet affordable.
- Profiles now show Discord avatars and usernames, level progress, and a
  player-chosen display name. Signed-in players can change their own name
  (1–32 characters); the name appears on the leaderboard, in game displays,
  and alongside Discord mentions in bot announcements. The website service
  needs `DISCORD_TOKEN` to look up Discord profiles; lookups are cached for
  one hour and profiles show a fallback if Discord is unavailable.
- Profile settings include an account-wide, opt-in detailed overview. Companion
  and item pages show detailed baseline weights, probabilities, and bonus values
  when enabled; the calculations exclude player equipment and bonuses.
- Added a global lootbox debug topic for eligible message drop chances and
  outcomes, prestige awards, and opened or saved item, companion, and boost
  rewards. Message drop rolls only happen on cooldown-eligible messages.
- Added a private `/developer` dashboard for the Discord account configured by
  `DEVELOPER_ID`. Set this environment variable on the website service and log
  in with Discord; access is denied if it is missing. Docker Compose passes it
  from `.env`. The bot application owner can still use `/debug` in Discord.
- Debug topics are now global across all servers and channels. Enabled legacy
  channel settings become global at startup. The dashboard shares the latest
  500 enabled events through Redis and displays usernames and server/channel
  names for message events without recording message contents. Redis
  persistence determines whether the feed survives a Redis restart.
- Companion chance diagnostics also report when a message is skipped because
  the same person sent the previous eligible message, showing the unchanged
  base chance rather than implying a roll occurred.
- Rebuild and restart both bot and API services, and run
  `npm run deploy:commands` to update the Discord command descriptions.

## 2026-11-12 — Level progression

- Increased XP requirements by a multiplier based on the current level: 1× at
  levels 1–10, 2× at 11–20, 3× at 21–30, and so on. Existing levels, XP,
  and historical lifetime-XP estimates are preserved.

## 2026-11-10 — Homepage, skill tree, companions, and game guide

- Added item sales on the signed-in player's profile, using the same prices,
  inventory checks and equipped-tool handling as `/sell`.
- Enabled public slash commands for both server and user installations,
  including DMs and group DMs, and added an account-install link to the
  homepage. The developer-only debug command remains server-scoped.
  To activate this, enable **User Install** and **Guild Install** in the
  Discord Developer Portal's Installation settings, configure the user
  install with the `applications.commands` scope, save the settings, and run
  `npm run deploy:commands`. Each player must add the app to their account.
- Fixed `/companion list` failing for collections that fit on a single page.
- Added a public homepage with bot features, live server and unique human-member
  counts, total player balance and lifetime XP, the top three players, and a
  server invite link. The existing leaderboard is available at `/leaderboard`.
- Added lifetime XP tracking, including experience earned across level-ups and
  prestiges. Existing players are credited for XP required by their prior
  prestige and level progress; future XP rewards are tracked cumulatively.
  Enable Discord's privileged Server Members Intent to provide the unique
  human-member count.
- Added house-game payout boosts from new companions, skills, and permanent
  prestige buffs. They increase winning payouts in Plinko, Blackjack, Pass the
  Bills, and solo poker without changing win odds; active boosts and adjusted
  Plinko multipliers appear in the casino.
- Added the interactive `/skills` tree, including skill prerequisites,
  cross-branch paths, zoom and keyboard navigation, and a list fallback for
  layouts that cannot be drawn. The complete tree now fits its canvas and can
  be explored by scrolling; skill nodes have a clearer visual hierarchy.
- Added skill-point progression and expanded skills for XP, money, message
  rewards, and companion encounters. Prestige now offers persistent buffs and
  profile details for those bonuses.
- Added collectible companions with rarity, stats, weighted selection, and
  equipped bonuses. `/companion list`, `/companion equip`, and
  `/companion unequip` manage collections and equipment slots.
- Added companion encounters to eligible server messages. The base appearance
  chance is 1 in 1,000 per eligible roll; unsuccessful rolls increase the
  channel chance by 1–10 in 1,000. Channel chance and last sender persist in
  PostgreSQL across bot restarts, and a successful appearance resets the
  chance. There is no inactivity reset timer.
- Added companion circulation and detail pages, plus player profile
  collections. Companion circulation can be searched by name, key, or rarity.
  The companion list also shows and sorts by current species encounter odds.
  Catching companions and updating circulation are atomic.
- Added a categorized scavenging and crafting catalog with 20 materials,
  components, consumables, and treasures; rarity-scale encounter weights;
  tool-specific exclusions and bonuses; and craftable tools that improve
  item-category or higher-rarity odds.
- Expanded scavenging with ten additional items per rarity and tuned base
  weights into smoothly descending rarity bands from Common through Eternal.
- Added more craftable supplies and equipment, including three new scavenging
  tools with category-specific and rarity-based bonuses.
- Added `/scavenge` with a persistent five-minute base cooldown and item weights
  adjusted by rarity and current circulation. The Scavenging Efficiency skill
  reduces the cooldown by 15% and branches from Field Notes. Player profiles
  show inventory, equipped tools, and active consumable effects; `/tool`
  manages equipment, `/craft` creates recipes, and `/use` activates timed
  consumable bonuses.
- Every player starts with a 10-slot Small Pouch; each carried item uses one
  slot. Craft successive backpack upgrades to increase capacity, and use
  `/sell` to free space at listed prices. Existing over-capacity inventories
  are preserved but cannot be scavenged into until there is room.
- Added lootboxes from rewarded messages and prestige, with rarity-biased item
  and companion rewards, consumable timed boosts, skills, and prestige buffs.
  `/lootbox` manages boxes and boosts separately from backpack capacity.
- Expanded scavenging skills with improved find odds, extra-find chances, and
  additional equipped-tool slots.
- Assigned a timed scavenging effect to every consumable, with rarity boosts or
  an extra-item chance; each effect is shown in item descriptions.
- Item pages show approximate 1-in-X chances rather than raw item weights.
  Public scavenging embeds show the actual chance, item link, and XP earned;
  XP depends on item rarity, price, and quantity and can be improved by skills.
  Level-up announcements last 30 seconds and link to the skill tree when
  skill points are earned.
- Restyled companion and item collections on player profiles as rarity-accented
  cards. Item catalog and detail pages now show current total circulation.
- Added searchable, sortable `/items` and `/item` catalog pages with item
  details, recipes, and scavenging tool rules. Expanded the wiki with guidance
  for item categories, relative weights, and tool modifiers.
- Added `/wiki` for game information and `/help` to link to the guide.
  Companion, skill, casino, and wiki pages use clean URLs.
- Added `/debug` controls for companion appearance, message rewards, and casino
  logging.
- Added regression coverage for skill-tree behavior, API endpoints,
  progression, companions, scavenging and crafting, and Discord interactions.

## 2026-10-14 — Core skills

- Applied skills to player progression and message rewards, including XP,
  money, and skill-point effects.

## 2026-10-13 — Skill catalog

- Added the initial skill resource and definitions for player abilities.

## 2026-10-12 — Multiplayer casino

- Added multiplayer lobbies, additional casino games, and a casino leaderboard.
- Solo poker bots use other players' display names when available, with a bot
  marker and generated-name fallback; they do not represent real players.
- The configured `DEVELOPER_ID` can toggle Casino view on the developer
  dashboard. Enabled by default, it privately reveals both dealer cards and
  the next card in solo blackjack during an active hand. The next card is
  dealt to the player on Hit or Double, or to the dealer first on Stand if
  the dealer needs to draw. Blackjack action advice compares expected net
  winnings for Stand, Hit once then Stand, and Double when affordable. It
  uses that known card and exact probabilities for subsequent random draws;
  it does not predict further player decisions or guarantee the outcome.
  It also reveals opponents' hole cards and upcoming
  community cards in solo and multiplayer poker to the developer only. All
  poker players see their own current hand. Developer view includes each
  player's hand, estimated equity from 300 random boards (ties split), and
  actual-board showdown winners, assuming no further folds. Equity and
  predictions do not account for side pots or future betting.
  Changes apply on the next action or refresh.

## 2026-10-11 — Casino games

- Added browser-based Plinko and Blackjack with server-backed game actions.

## 2026-10-10 — Discord sign-in and prestige buffs

- Added Discord OAuth for the web ledger and improved the prestige system with
  selectable buffs.

## 2026-10-09 — Ledger improvements and prestige

- Added prestige progression and formalized reset and progression behavior.
- Refined the ledger interface and separated its client-side logic.

## 2026-10-07 — Web ledger and persistent bot

- Added the player ledger website and API.
- Added persistent player storage, Discord bot commands and events, a web API,
  and Docker deployment.

## 2026-10-06 — Player progression

- Added player balances, experience, leveling, and randomized XP and money
  multipliers.

## 2026-10-05 — Project setup

- Created the initial project and player model.
