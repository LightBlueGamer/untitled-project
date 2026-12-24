const API_BASE = '/api/players';
const $ = s => document.querySelector(s);
const isProfilePage = Boolean($('#profileView'));
let allPlayers = [];
let rankAvailable = true;
let currentPage = 1;
let currentUser = null;
let profileId = null;
let salePending = false;
let equipmentPending = false;
let equipmentProfileVersion = 0;
let profileTab = 'overview';
let skillFrameProfile = null;
const profileTabs = ['overview', 'companions', 'team', 'skills', 'items', 'boosts', 'base', 'settings'];
const profilePrimaryTabs = ['overview', 'companions', 'progression', 'inventory', 'base', 'settings'];
const profileTabNames = [...new Set([...profileTabs, ...profilePrimaryTabs])];
const profileTabAliases = {
  team: ['companions', 'team'],
  skills: ['progression', 'skills'],
  items: ['inventory', 'items'],
  boosts: ['progression', 'boosts'],
};
const profileTabDefaults = {
  overview: 'overview',
  companions: 'companions',
  progression: 'skills',
  inventory: 'items',
  base: 'base',
  settings: 'settings',
};
let boostRequest = 0;
let boostExpiryTimer = null;
let voteExpiryTimer = null;
let detailSettingsRequest = 0;
let detailSettingsSaving = false;
let autoSellRequest = 0;
let autoSellSaving = false;
let saleProtectionRequest = 0;
let saleProtectionSaving = false;
let saleProtectionData = null;
let notificationSettingsRequest = 0;
let settingsCategory = 'profile';
const notificationSettingLabels = [
  ['shop_restock', 'Shop restocked', 'Marketplace'],
  ['auction_bid', 'A bid on your auction', 'Marketplace'],
  ['auction_host_end', 'Your auction ends', 'Marketplace'],
  ['auction_participant_end', 'An auction you bid on ends', 'Marketplace'],
  ['auction_outbid', 'You are outbid', 'Marketplace'],
  ['auction_reminder_60', 'Auction: 60-minute reminder', 'Marketplace'],
  ['auction_reminder_15', 'Auction: 15-minute reminder', 'Marketplace'],
  ['auction_reminder_5', 'Auction: 5-minute reminder', 'Marketplace'],
  ['scavenge_ready', 'Scavenging cooldown ends', 'Gameplay'],
  ['building_complete', 'Base building completed', 'Base'],
  ['farm_ready', 'Crop ready to harvest', 'Base'],
  ['bank_income', 'Bank income generated', 'Base'],
  ['egg_hatched', 'Hatchery egg hatches', 'Base'],
  ['recipe_ready', 'Pinned recipe ingredients collected', 'Inventory'],
  ['weekly_recap', 'Weekly recap', 'Gameplay'],
];
let profileItemsRequest = 0;
let profileItemsData = null;
let profileItemFilters = { query: '', category: '', rarity: '' };
let scavengeRequest = 0;
let scavengePending = false;
let scavengeNextAt = null;
let scavengeStateKnown = false;
let scavengeCountdownTimer = null;
let scavengeSyncTimer = null;
let scavengeRefreshAfterPending = false;
let teamRequest = 0;
let teamPending = false;
let profileCompanions = null;
let companionRequest = 0;
let profileCompanionSort = { key: '', direction: 'desc' };
let profileCompanionFilter = 'all';
let profileCompanionPage = 0;
const profileCompanionPageSize = 12;
let profileCompanionGroup = null;
let profileCompanionInstances = null;
let profileCompanionInstancePage = 0;
const profileCompanionCompare = new Set();
const companionCompareLimit = 6;
const companionCompareStats = ['HP', 'DMG', 'DEF', 'SPD', 'CRIT'];
let companionRenamePending = false;
let companionBasePending = false;
let companionNotificationTimer = null;
let companionNotificationPending = false;
const viewedNewCompanions = new Map();

if (isProfilePage) {
  window.addEventListener('message', event => {
    const frame = $('#profileSkillFrame');
    if (event.origin !== location.origin || event.source !== frame.contentWindow
      || event.data?.type !== 'skill-tree-height'
      || !Number.isFinite(event.data.height) || event.data.height <= 0) return;
    frame.style.height = `${Math.ceil(event.data.height)}px`;
  });

  $('#profileSkillFrame').addEventListener('load', () => {
    $('#profileSkillFrame').contentWindow?.postMessage(
      { type: 'ledger-theme', theme: document.documentElement.dataset.theme }, location.origin
    );
  });
}

const PLAYERS_PER_PAGE = 10;

let sortState = {
  key: 'prestige',
  direction: 'desc'
};

const SORT_STORAGE_KEY = 'ledger-sort-preference';
const SORT_KEYS = ['prestige', 'balance', 'netWorth'];
const SORT_DIRECTIONS = ['asc', 'desc'];
const SORT_ORDERS = {
  prestige: ['prestige', 'level', 'experience', 'balance'],
  balance: ['balance', 'prestige', 'level', 'experience'],
  netWorth: ['netWorth', 'prestige', 'level', 'experience']
};

function restoreSortState() {
  try {
    const savedPreference = localStorage.getItem(SORT_STORAGE_KEY);

    if (!savedPreference) {
      return;
    }

    const preference = JSON.parse(savedPreference);
    if (
      !preference ||
      !SORT_KEYS.includes(preference.key) ||
      !SORT_DIRECTIONS.includes(preference.direction)
    ) {
      console.warn('Ignoring invalid saved ledger sorting preference.');
      return;
    }

    sortState = {
      key: preference.key,
      direction: preference.direction
    };
  } catch (error) {
    console.error('Could not restore the saved ledger sorting preference:', error);
  }
}

function saveSortState() {
  try {
    localStorage.setItem(SORT_STORAGE_KEY, JSON.stringify(sortState));
  } catch (error) {
    console.error('Could not save the ledger sorting preference:', error);
  }
}

restoreSortState();

const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;'
}[c]));
const fmt = value => typeof value === 'number' ? value.toLocaleString() : esc(value);

function showError(message) {
  $('#error').textContent = message;
  $('#error').classList.remove('hidden');
}

function renderPlayers() {
  const query = $('#search').value.trim().toLowerCase();

  const sortedPlayers = [...allPlayers].sort(comparePlayers);
  const ranksByPlayerId = new Map(
    sortedPlayers.map((player, index) => [
      String(player.id),
      sortState.direction === 'asc'
        ? sortedPlayers.length - index
        : index + 1
    ])
  );
  const filteredPlayers = sortedPlayers
    .filter(player => {
      const name = String(player.name ?? '').toLowerCase();
      const id = String(player.id ?? '');

      return name.includes(query) || id.includes(query);
    });

  const currentUserIndex = currentUser
    ? filteredPlayers.findIndex(
      player => String(player.id) === String(currentUser.id)
    )
    : -1;
  if (currentUserIndex > 0) {
    filteredPlayers.unshift(filteredPlayers.splice(currentUserIndex, 1)[0]);
  }

  const totalPages = Math.max(
    1,
    Math.ceil(filteredPlayers.length / PLAYERS_PER_PAGE)
  );

  if (currentPage > totalPages) {
    currentPage = totalPages;
  }

  const startIndex = (currentPage - 1) * PLAYERS_PER_PAGE;

  const visiblePlayers = filteredPlayers.slice(
    startIndex,
    startIndex + PLAYERS_PER_PAGE
  );

  $('#playersBody').innerHTML = visiblePlayers
    .map(player => {
      const isCurrentUser = currentUser?.id === player.id;
      return `
      <tr${isCurrentUser ? ' id="current-player-row" class="current-player"' : ''}>
        <td class="rank">#${ranksByPlayerId.get(String(player.id))}</td>
        <td class="name">
          ${esc(player.name || 'Unknown')}
          ${isCurrentUser ? '<span class="you-badge">You</span>' : ''}
        </td>

        <td class="num">
          ${fmt(player.prestige ?? 0)}
        </td>

        <td class="num">
          ${fmt(player.level ?? 0)}
        </td>

        <td class="num">
          ${fmt(player.experience ?? 0)}
        </td>

        <td class="num">
          $${Number(player.balance ?? 0).toLocaleString()}
        </td>

        <td class="num">
          ${player.netWorth == null ? '—' : `$${Number(player.netWorth).toLocaleString()}`}
        </td>

        <td>
          <a
            class="btn"
            href="/profile?id=${encodeURIComponent(player.id)}"
          >
            View profile
          </a>
        </td>
      </tr>
    `;
    })
    .join('');

  $('#empty').classList.toggle(
    'hidden',
    filteredPlayers.length !== 0
  );

  $('#status').textContent =
    `${filteredPlayers.length} adventurer${
      filteredPlayers.length === 1 ? '' : 's'
    } recorded`;

  renderPagination(totalPages, filteredPlayers.length);
  updateSortIndicators();
}

function comparePlayers(a, b) {
  const sortOrder = SORT_ORDERS[sortState.key];

  for (const key of sortOrder) {
    const aValue = Number(a[key] ?? 0);
    const bValue = Number(b[key] ?? 0);
    const difference = sortState.direction === 'asc'
      ? aValue - bValue
      : bValue - aValue;

    if (difference !== 0) {
      return difference;
    }
  }

  return 0;
}

const earlyRequests = new Map();

function requestEarly(...urls) {
  for (const url of urls) {
    const request = fetch(url, { cache: 'no-store' });
    request.catch(() => {});
    earlyRequests.set(url, request);
  }
}

function pageRequest(url, options) {
  const request = earlyRequests.get(url);
  earlyRequests.delete(url);
  return request ?? (options ? fetch(url, options) : fetch(url));
}

window.pageRequest = pageRequest;

function requestProfileEarly(id) {
  const player = encodeURIComponent(id);
  requestEarly(`${API_BASE}/${player}`, `${API_BASE}/${player}/net-worth`,
    `/api/companions/player/${player}`, `/api/items/player/${player}`);
}

async function loadPlayers(fresh = false) {
  try {
    const url = `${API_BASE}?view=leaderboard`;
    const r = fresh ? await fetch(url, { cache: 'no-store' }) : await pageRequest(url);
    if (!r.ok) throw new Error(`Request failed (${r.status})`);
    const data = await r.json();
    allPlayers = Array.isArray(data) ? data : (data.players ?? []);
    rankAvailable = true;
    if (!isProfilePage) renderPlayers();
  } catch (e) {
    rankAvailable = false;
    if (isProfilePage) {
      $('#profileRank').textContent = `Leaderboard rank unavailable: ${e.message}`;
    } else {
      showError(`Could not load the ledger. ${e.message}`);
      $('#status').textContent = 'The records could not be summoned.';
    }
  }
}

function statGroup(title, icon, stats) {
  return `<section class="overview-group">
    <h4><span class="overview-icon" aria-hidden="true">${esc(icon)}</span>${esc(title)}</h4>
    <dl>${stats.map(([label, value]) => `<div><dt>${esc(label)}</dt><dd>${fmt(value)}</dd></div>`).join('')}</dl>
  </section>`;
}

function renderProfileOverview(p) {
  const rewards = p.profileBonuses?.messageRewards;
  const voteKnown = p.votes && 'boost' in p.votes;
  const voteStreak = Number(p.votes?.streak) || 0;
  const summaryItems = [
    ['Balance', `$${Number(p.balance ?? 0).toLocaleString()}`],
    ['Skill points', Number(p.skillPoints ?? 0).toLocaleString()],
    ['Regular XP', rewards ? formatProfileRange(rewards.experience.reward) : 'Unavailable'],
    ['Vote streak', voteKnown ? `${voteStreak.toLocaleString()} day${voteStreak === 1 ? '' : 's'}` : 'Unavailable']
  ];
  $('#profileOverviewSummary').innerHTML = summaryItems.map(([label, value]) =>
    `<div><span>${esc(label)}</span><strong>${esc(value)}</strong></div>`
  ).join('');
  $('#statGrid').innerHTML = [
    statGroup('Resources', '◆', [
      ['Balance', `$${Number(p.balance ?? 0).toLocaleString()}`],
      ['Skill points', p.skillPoints ?? 0],
      ['Companion slots', p.companionSlots ?? 1],
      ['Tool slots', p.toolSlots ?? 1]
    ]),
    statGroup(voteKnown ? 'Message rewards' : 'Message rewards (vote status unavailable)', '✦', [
      ['Experience multiplier', rewards ? `${formatProfileMultiplier(rewards.experience.multiplier)}× base` : 'Unavailable'],
      ['Money multiplier', rewards ? `${formatProfileMultiplier(rewards.balance.multiplier)}× base` : 'Unavailable'],
      ['Regular XP / message', rewards ? formatProfileRange(rewards.experience.reward) : 'Unavailable'],
      ['Regular money / message', rewards ? formatProfileRange(rewards.balance.reward, '$') : 'Unavailable']
    ]),
    statGroup('Companion bonuses', '✧', [
      ['Prestige appearance multiplier', `${Number(p.prestigeCompanionSpawnMultiplier ?? 1).toLocaleString()}×`],
      ['Prestige rarity multiplier', `${Number(p.prestigeCompanionRarityMultiplier ?? 1).toLocaleString()}×`]
    ]),
    statGroup('Scavenging bonuses', '⌕', [
      ['Scavenge item bonus', `${Number(p.scavengeWeightMultiplier ?? 1).toLocaleString()}×`],
      ['Rare-find bonus', `${Number(p.scavengeRarityMultiplier ?? 1).toLocaleString()}×`],
      ['Extra item chance', `${Math.round(Number(p.scavengeExtraFindChance ?? 0) * 100)}%`]
    ])
  ].join('');
}

function scheduleVoteExpiry(id, player, version) {
  window.clearTimeout(voteExpiryTimer);
  const expires = Date.parse(player.votes?.boost?.expiresAt);
  if (!Number.isFinite(expires)) return;
  voteExpiryTimer = window.setTimeout(async () => {
    try {
      const response = await fetch(`${API_BASE}/${encodeURIComponent(id)}`, { cache: 'no-store' });
      if (!response.ok) throw new Error(`Request failed (${response.status})`);
      const updated = await response.json();
      if (profileId !== id || companionRequest !== version) return;
      renderProfileOverview(updated);
      scheduleVoteExpiry(id, updated, version);
    } catch (error) {
      if (profileId !== id || companionRequest !== version) return;
      console.error('Could not refresh expired vote boost:', error);
      renderProfileOverview({ ...player, profileBonuses: null, votes: null });
    }
  }, Math.max(1000, Math.min(2147483647, expires - Date.now())));
}

function formatVoteMinutes(minutes) {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return hours ? `${hours}h${rest ? ` ${rest}m` : ''}` : `${rest}m`;
}

function describeStreakReward(reward) {
  return `+${reward.boostPercent}% XP and cash for ${formatVoteMinutes(reward.durationMinutes)} · Vote Crate rarity ×${Number(reward.crateRarityBonus).toFixed(2)}`;
}

function renderProfileVotes(votes) {
  const section = $('#profileVotes');
  if (!votes) {
    section.classList.add('hidden');
    return;
  }
  const streak = Number(votes.streak) || 0;
  const rewards = votes.streakRewards;
  const last = rewards.length;
  $('#profileVoteStreak').textContent = `${streak.toLocaleString()} day${streak === 1 ? '' : 's'}`;
  const ticks = $('#profileVoteTicks');
  ticks.setAttribute('aria-label', `Vote streak ${streak} of ${last}. Every 5th and 10th streak vote lengthens the boost.`);
  ticks.innerHTML = rewards.map(reward => {
    const classes = ['vote-tick'];
    if (reward.streak <= streak) classes.push('reached');
    if (reward.streak === streak) classes.push('current');
    if (reward.streak % 10 === 0) classes.push('major');
    else if (reward.streak % 5 === 0) classes.push('milestone');
    if (reward.streak <= 12) classes.push('tip-start');
    else if (reward.streak > last - 12) classes.push('tip-end');
    return `<span class="${classes.join(' ')}" data-tip="${esc(`Streak ${reward.streak}: ${describeStreakReward(reward)}`)}"></span>`;
  }).join('');
  const next = rewards.find(reward => reward.streak === streak + 1);
  $('#profileVoteSummary').textContent = next
    ? `Next milestone: day ${next.streak} · ${describeStreakReward(next)}`
    : `Beyond day ${last}: every vote adds +1% XP and cash and improves Vote Crate rarity.`;
  $('#profileVoteNext').textContent = next
    ? 'Vote within 24 hours of your last vote to keep the streak.'
    : 'Keep voting within 24 hours to continue growing your rewards.';
  const total = Number(votes.totalVotes) || 0;
  const bonus = votes.milestoneReward;
  $('#profileVoteTotal').textContent = `Lifetime votes: ${total.toLocaleString()}`;
  $('#profileVoteMilestones').innerHTML = votes.milestones.map(milestone =>
    `<li class="vote-milestone${milestone.reached ? ' reached' : ''}" tabindex="0" data-tip="${esc(`${milestone.votes} lifetime votes: +${bonus.extraCrates} extra Vote Crate, +${bonus.boostPercent}% boost and +${formatVoteMinutes(bonus.boostMinutes)}`)}">${milestone.reached ? '✓ ' : ''}${esc(milestone.votes)}</li>`
  ).join('');
  section.classList.remove('hidden');
}

function selectProfileTab(tab, focus = false, remember = false) {
  if (!profileTabNames.includes(tab) || (tab === 'settings' && currentUser?.id !== profileId)) return;
  const [primary, subtab] = profileTabAliases[tab] ?? [tab, profileTabDefaults[tab] ?? tab];
  if (!profilePrimaryTabs.includes(primary)) return;
  const previous = profileTab;
  if (previous === 'items' && subtab !== 'items') stopScavengeTimers();
  if (previous === 'companions' && subtab !== 'companions') void acknowledgeViewedCompanions();
  if (previous === 'boosts' && subtab !== 'boosts') {
    boostRequest++;
    window.clearTimeout(boostExpiryTimer);
  }
  profileTab = subtab;
  if (remember && profileId) {
    try {
      window.sessionStorage.setItem(`profile-tab:${profileId}`, subtab);
      if (window.location?.href && window.history?.replaceState) {
        const url = new URL(window.location.href);
        url.searchParams.set('tab', subtab);
        window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`);
      }
    } catch (error) {
      console.warn('Could not remember the profile tab:', error);
    }
  }
  for (const name of profilePrimaryTabs) {
    const active = name === primary;
    const button = $(`#profileTab-${name}`);
    button.setAttribute('aria-selected', String(active));
    button.tabIndex = active ? 0 : -1;
  }
  const panelGroups = {
    overview: ['overview'],
    companions: ['companions', 'team'],
    progression: ['skills', 'boosts'],
    inventory: ['items'],
    base: ['base'],
    settings: ['settings'],
  };
  for (const name of profileTabs) {
    const aliasActive = name === subtab;
    const aliasButton = $(`#profileTab-${name}`);
    aliasButton.setAttribute('aria-selected', String(aliasActive));
    aliasButton.tabIndex = aliasActive ? 0 : -1;
    if (profileTabs.includes(name)) $(`#profilePanel-${name}`).classList.toggle('hidden', !panelGroups[primary].includes(name) || name !== subtab);
  }
  for (const name of ['companions', 'team']) {
    const ids = name === 'companions'
      ? ['profileSubtab-companions', 'profileSubtab-team-collection']
      : ['profileSubtab-team', 'profileSubtab-team-team'];
    for (const id of ids) {
      $(`#${id}`).setAttribute('aria-selected', String(primary === 'companions' && subtab === name));
      $(`#${id}`).tabIndex = primary === 'companions' && subtab === name ? 0 : -1;
    }
  }
  for (const name of ['skills', 'boosts']) {
    const ids = name === 'skills'
      ? ['profileSubtab-skills', 'profileSubtab-boosts-skills']
      : ['profileSubtab-boosts', 'profileSubtab-skills-boosts'];
    for (const id of ids) {
      $(`#${id}`).setAttribute('aria-selected', String(primary === 'progression' && subtab === name));
      $(`#${id}`).tabIndex = primary === 'progression' && subtab === name ? 0 : -1;
    }
  }
  for (const name of ['items']) {
    $(`#profileSubtab-${name}`).setAttribute('aria-selected', String(primary === 'inventory' && subtab === name));
    $(`#profileSubtab-${name}`).tabIndex = primary === 'inventory' && subtab === name ? 0 : -1;
  }
  if (focus) $(`#profileTab-${primary}`).focus();
  if (subtab === 'companions') renderProfileCompanions();
  if (subtab === 'boosts' && profileId) void loadProfileBoosts(profileId);
  if (subtab === 'team' && profileId) void loadProfileTeam(profileId);
  if (subtab === 'items') {
    const ownProfile = currentUser?.id === profileId && Boolean(profileId);
    $('#profileScavenge').classList.toggle('hidden', !ownProfile);
    if (ownProfile) {
      if (previous !== 'items') {
        scavengeStateKnown = false;
        renderScavengeCooldown();
        $('#profileScavengeCooldown').textContent = 'Checking shared scavenging cooldown…';
      }
      void refreshScavengeCooldown();
    }
  }
  if (subtab === 'base' && profileId && currentUser?.id === profileId) {
    void window.loadProfileBase?.();
  }
  if (subtab === 'settings' && profileId) {
    renderSettingsCategory(settingsCategory);
    void window.loadProfileCardArt?.();
    void loadDetailedOverviewSetting(profileId);
    void loadAutoSellSetting(profileId);
    void loadSaleProtectionSettings(profileId);
    void loadNotificationSettings(profileId);
  }

  if (previous === 'settings' && subtab === 'items' && profileId) void loadProfileItems(profileId);
  if (subtab === 'skills' && skillFrameProfile !== profileId) {
    const tree = currentUser?.id === profileId
      ? '/skills?embed=1'
      : `/skills?embed=1&player=${encodeURIComponent(profileId)}`;
    $('#profileSkillFrame').src = tree;
    skillFrameProfile = profileId;
  }

  if (previous === 'skills' && subtab !== 'skills' && profileId) {
    void loadProfile(profileId, true);
  }
}

function renderSettingsCategory(category) {
  settingsCategory = category;
  document.querySelectorAll('[data-settings-category]').forEach(button => {
    const active = button.dataset.settingsCategory === category;
    button.setAttribute('aria-selected', String(active));
    button.tabIndex = active ? 0 : -1;
  });
  document.querySelectorAll('[data-settings-panel]').forEach(panel => {
    panel.classList.toggle('hidden', panel.dataset.settingsPanel !== category);
  });
}

async function loadNotificationSettings(id) {
  const request = ++notificationSettingsRequest;
  const section = $('#notificationPreferences');
  try {
    const response = await fetch('/api/notifications/preferences', { cache: 'no-store' });
    if (response.status === 404) return;
    if (!response.ok) throw new Error(`Request failed (${response.status}).`);
    const data = await response.json();
    if (profileId !== id || request !== notificationSettingsRequest) return;
    if (!data.preferences || notificationSettingLabels.some(([type]) => !['off', 'inbox', 'push'].includes(data.preferences[type]))) {
      throw new Error('Invalid notification settings.');
    }
    const groups = [...new Set(notificationSettingLabels.map(([, , group]) => group))];
    $('#notificationPreferenceFields').innerHTML = groups.map(group => `
      <section class="notification-preference-group">
        <h5>${esc(group)}</h5>
        ${notificationSettingLabels.filter(([, , itemGroup]) => itemGroup === group).map(([type, label]) => `
          <label class="notification-preference-row">${label}
            <select class="profile-theme-select" data-notification-type="${type}" aria-label="${label}">
              <option value="off">Off</option><option value="inbox">Inbox only</option><option value="push">Inbox and device</option>
            </select>
          </label>`).join('')}
      </section>`).join('');
    for (const select of section.querySelectorAll('[data-notification-type]')) {
      select.value = data.preferences[select.dataset.notificationType];
      select.dataset.saved = select.value;
    }
    $('#notificationPreferenceStatus').textContent = '';
    section.classList.remove('hidden');
    renderSettingsCategory(settingsCategory);
  } catch (error) {
    if (profileId === id && request === notificationSettingsRequest) {
      section.classList.remove('hidden');
      $('#notificationPreferenceStatus').textContent = `Could not load notification settings. ${error.message}`;
      renderSettingsCategory(settingsCategory);
    }
  }
}

if (isProfilePage) $('#notificationPreferenceFields').addEventListener('change', async event => {
  const select = event.target.closest('[data-notification-type]');
  if (!select) return;
  const previous = select.dataset.saved;
  select.disabled = true;
  let deviceError = null;
  if (select.value === 'push') {
    try { await window.deviceNotifications.enable(); }
    catch (error) { deviceError = error; }
  }
  try {
    await window.notificationCenter.request('/preferences', { type: select.dataset.notificationType, mode: select.value });
    select.dataset.saved = select.value;
    $('#notificationPreferenceStatus').textContent = deviceError
      ? 'Notification setting saved, but this browser is not enabled. See the device notification status above.'
      : 'Notification setting saved.';
  } catch (error) {
    select.value = previous;
    $('#notificationPreferenceStatus').textContent = `Could not save notification setting. ${error.message}`;
  } finally { select.disabled = false; }
});

async function loadProfile(id, fresh = false) {
  if (fresh) earlyRequests.clear();
  const companionLoad = ++companionRequest;
  window.clearTimeout(voteExpiryTimer);
  profileCompanions = null;
  profileCompanionInstances = null;
  if (profileId !== id) {
    stopScavengeTimers();
    scavengeStateKnown = false;
    $('#profileScavenge').classList.add('hidden');
    $('#profileScavengeResult').textContent = '';
    void acknowledgeViewedCompanions();
    viewedNewCompanions.clear();
    window.clearTimeout(companionNotificationTimer);
    companionNotificationTimer = null;
    $('#profileCompanionNewStatus').textContent = '';
    $('#profileCompanionNewBadge').classList.add('hidden');
    $('#profileTab-companions').classList.remove('has-new-companions');
    equipmentProfileVersion++;
    boostRequest++;
    teamRequest++;
    window.clearTimeout(boostExpiryTimer);
    $('#profileBoosts').textContent = 'Open this tab to load active boosts.';
    $('#profileTeamContent').textContent = 'Open this tab to load the team.';
    $('#profileTeamStatus').textContent = '';
    skillFrameProfile = null;
    $('#profileSkillFrame').src = 'about:blank';
    profileTab = 'overview';
    $('#profileCompanionEquipmentConfirm').replaceChildren();
    $('#profileToolEquipmentConfirm').replaceChildren();
    $('#profileCompanionEquipmentStatus').textContent = '';
    $('#profileCompanionTeamStatus').textContent = '';
    $('#profileCompanionRenameStatus').textContent = '';
    $('#profileCompanionBaseStatus').textContent = '';
    $('#profileCompanionSearch').value = '';
    profileCompanionSort = { key: '', direction: 'desc' };
    profileCompanionFilter = 'all';
    document.querySelectorAll('[data-companion-filter]').forEach(button => {
      const active = button.dataset.companionFilter === 'all';
      button.classList.toggle('active', active);
      button.setAttribute('aria-pressed', String(active));
    });
    profileCompanionPage = 0;
    profileCompanionGroup = null;
    profileCompanionInstancePage = 0;
    profileCompanionCompare.clear();
    updateProfileCompanionSortIndicators();
    $('#profileToolEquipmentStatus').textContent = '';
    selectProfileTab('overview');
  }
  profileId = id;
  void window.loadProfileNetWorth?.(id);
  $('#profileTab-settings').classList.add('hidden');
  $('#openSkillTree').classList.add('hidden');
  $('#profileCompanions').textContent = 'Loading companions…';
  $('#profileItems').textContent = 'Loading inventory…';
  profileItemsData = null;
  profileItemFilters = { query: '', category: '', rarity: '' };
  $('#profileItemSearch').value = '';
  $('#profileItemCategory').innerHTML = '<option value="">All categories</option>';
  $('#profileItemRarity').innerHTML = '<option value="">All rarities</option>';
  $('#profileBackpack').textContent = '';
  $('#profileLootboxes').textContent = '';
  $('#profileEquippedTools').textContent = '';
  $('#profileItemBonuses').textContent = '';
  $('#profileSaleStatus').textContent = '';
  $('#profileUseStatus').textContent = '';
  $('#profileBulkSale').classList.add('hidden');
  $('#profileNameForm').classList.add('hidden');
  $('#profileAnonymousCard').classList.add('hidden');
  settingsCategory = 'profile';
  renderSettingsCategory(settingsCategory);
  $('#profileDetailSettings').classList.add('hidden');
  $('#profileRecipePins').classList.add('hidden');
  $('#protectRecipeItems').disabled = true;
  $('#profileNameStatus').textContent = '';
  $('#profileAuctionNotice').classList.add('hidden');
  $('#profileVotes').classList.add('hidden');
  try {
    const url = `${API_BASE}/${encodeURIComponent(id)}`;
    const r = fresh ? await fetch(url, { cache: 'no-store' }) : await pageRequest(url);
    if (!r.ok) throw new Error(r.status === 404 ? 'Player not found' : `Request failed (${r.status})`);
    const p = await r.json();
    if (profileId !== id || companionLoad !== companionRequest) return;
    $('#profilePageStatus').textContent = '';
    $('#profileContent').classList.remove('hidden');
    $('#profileName').textContent = p.name || 'Unknown adventurer';
    const badges = p.badges;
    const profileBadge = (image, label, style) =>
      `<span class="profile-badge ${style}" role="img" aria-label="${label}" title="${label}"><img src="${image}" alt=""></span>`;
    $('#profileBadges').innerHTML = [
      ...(badges?.developer ? [profileBadge('/api/credits/developer-badge', 'Developer', 'profile-badge-developer')] : []),
      ...(badges?.artist ? [profileBadge('/api/credits/artist-badge', 'Artist', 'profile-badge-artist')] : []),
      ...[['moneyRank', 'money', 'Money'], ['xpRank', 'xp', 'XP']].flatMap(([key, category, label]) => {
        const rank = badges?.[key];
        return Number.isInteger(rank) && rank >= 1 && rank <= 3
          ? [profileBadge(`/api/credits/${category}-rank-${rank}-badge`, `${label} rank #${rank}`, `profile-badge-place-${rank}`)] : [];
      }),
    ].join('');
    $('#avatar').textContent = (p.name || '?').charAt(0).toUpperCase();
    const avatar = $('#profileAvatar');
    const hasAvatar = Boolean(p.discord?.avatarUrl);
    avatar.classList.toggle('hidden', !hasAvatar);
    $('#avatar').classList.toggle('hidden', hasAvatar);
    if (hasAvatar) avatar.src = p.discord.avatarUrl;
    const username = p.discord?.username || (currentUser?.id === p.id ? currentUser.username : null);
    $('#profileUsername').textContent = p.anonymous ? 'Discord username hidden'
      : username ? `@${username}` : 'Discord profile unavailable';
    const requiredXP = Number(p.requiredXP) || 0;
    const experience = Number(p.experience) || 0;
    const progress = requiredXP > 0 ? Math.min(100, Math.max(0, experience / requiredXP * 100)) : 0;
    $('#profileProgressLevel').textContent = `Prestige ${Number(p.prestige ?? 0).toLocaleString()} · Level ${Number(p.level ?? 1).toLocaleString()}`;
    $('#profileProgressText').textContent = `${experience.toLocaleString()} / ${requiredXP.toLocaleString()} XP · ${progress.toFixed(1)}%`;
    $('#profileProgressFill').style.width = `${progress}%`;
    $('#profileProgress').setAttribute('aria-valuenow', progress.toFixed(1));
    $('#profileSkillSummary').innerHTML = `<div><span>Available points</span><strong>${Number(p.skillPoints ?? 0).toLocaleString()}</strong></div>
      <div><span>Current level</span><strong>${Number(p.level ?? 1).toLocaleString()}</strong></div>
      <div><span>Prestige</span><strong>${Number(p.prestige ?? 0).toLocaleString()}</strong></div>`;
    const globalRank = [...allPlayers]
      .sort(compareGlobalRank)
      .findIndex(player => String(player.id) === String(p.id)) + 1;

    $('#profileRank').textContent = !rankAvailable ? 'Leaderboard rank unavailable' : globalRank
      ? `Leaderboard rank #${globalRank}`
      : 'Unranked';
    const ownProfile = currentUser?.id === p.id;
    const headerAction = $('#profileHeaderPrimary');
    headerAction.dataset = headerAction.dataset ?? {};
    headerAction.textContent = ownProfile ? 'Edit profile' : 'View team';
    headerAction.dataset.profileAction = ownProfile ? 'settings' : 'team';
    if (profileId !== id) return;
    renderProfileOverview(p);
    scheduleVoteExpiry(id, p, companionLoad);
    renderProfileVotes(p.votes);
    $('#profileBaseControls').classList.toggle('hidden', !ownProfile);
    $('#profileBasePrivate').classList.toggle('hidden', ownProfile);
    if (ownProfile) {
      $('#profileTab-settings').classList.remove('hidden');
      $('#profileNameInput').value = p.name || '';
      $('#profileNameForm').classList.remove('hidden');
      $('#anonymousMode').checked = p.anonymous === true;
      $('#anonymousModeStatus').textContent = p.anonymous ? `Other players see you as “${p.name}”.` : '';
      $('#profileAnonymousCard').classList.remove('hidden');
      $('#profileDetailSettings').classList.remove('hidden');
      void loadProfileAuctionNotifications(id);
    }
    $('#openSkillTree').href = ownProfile ? '/skills' : `/skills?player=${encodeURIComponent(p.id)}`;
    $('#openSkillTree').textContent = ownProfile ? 'Open skill tree' : 'View skill tree';
    $('#openSkillTree').classList.remove('hidden');
    await Promise.all([loadProfileCompanions(id, companionLoad), loadProfileItems(id)]);
    if (profileId !== id || companionLoad !== companionRequest) return;
  } catch (e) {
    if (profileId === id && companionLoad === companionRequest) {
      $('#profilePageStatus').textContent = `Could not load profile. ${e.message}`;
      $('#statGrid').innerHTML = `<div class="error wide">${esc(e.message)}</div>`;
      $('#profileCompanions').textContent = 'Could not load companions because the profile could not be loaded.';
      $('#profileItems').textContent = 'Could not load inventory because the profile could not be loaded.';
      $('#profileBoosts').textContent = 'Could not load boosts because the profile could not be loaded.';
    }
  }
}

window.refreshProfileAfterBaseTransfer = async () => {
  if (currentUser?.id === profileId) await loadProfile(profileId, true);
};

async function loadDetailedOverviewSetting(id) {
  if (detailSettingsSaving) return;
  const request = ++detailSettingsRequest;
  const input = $('#detailedOverview');
  input.disabled = true;
  $('#detailedOverviewStatus').textContent = 'Loading setting…';
  try {
    const response = await fetch(`${API_BASE}/me/settings`, { cache: 'no-store' });
    if (!response.ok) throw new Error(`Request failed (${response.status})`);
    const data = await response.json();
    if (profileId !== id || request !== detailSettingsRequest) return;
    input.checked = data.detailedOverview;
    input.disabled = false;
    $('#detailedOverviewStatus').textContent = '';
  } catch (error) {
    if (profileId === id && request === detailSettingsRequest) $('#detailedOverviewStatus').textContent = `Could not load setting. ${error.message}`;
  }
}

async function saveDetailedOverviewSetting() {
  if (!currentUser || profileId !== currentUser.id) return;
  const id = profileId;
  const input = $('#detailedOverview');
  const enabled = input.checked;
  detailSettingsRequest++;
  detailSettingsSaving = true;
  input.disabled = true;
  $('#detailedOverviewStatus').textContent = 'Saving…';
  try {
    const response = await fetch(`${API_BASE}/me/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
      body: JSON.stringify({ detailedOverview: enabled }),
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || `Request failed (${response.status})`);
    if (profileId === id) $('#detailedOverviewStatus').textContent = 'Setting saved.';
  } catch (error) {
    if (profileId === id) {
      input.checked = !enabled;
      $('#detailedOverviewStatus').textContent = `Could not save setting. ${error.message}`;
    }
  } finally {
    detailSettingsSaving = false;
    if (profileId === id) input.disabled = false;
  }
}

function showAutoSellSetting(data) {
  if (typeof data.unlocked !== 'boolean' || typeof data.enabled !== 'boolean') throw new Error('Invalid setting data.');
  const input = $('#autoSell');
  input.checked = data.enabled;
  input.disabled = !data.unlocked;
  $('#autoSellHint').textContent = data.unlocked
    ? 'Automatically sell newly scavenged items. Protected items are kept; a full backpack still blocks scavenging.'
    : 'Unlock Auto-Sell in the skill tree to enable this. Protected items are kept.';
}

async function loadAutoSellSetting(id) {
  if (autoSellSaving) return;
  const request = ++autoSellRequest;
  const input = $('#autoSell');
  input.disabled = true;
  $('#autoSellStatus').textContent = 'Loading setting…';
  try {
    const response = await fetch('/api/items/auto-sell', { cache: 'no-store' });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || `Request failed (${response.status})`);
    if (profileId !== id || currentUser?.id !== id || request !== autoSellRequest) return;
    showAutoSellSetting(data);
    $('#autoSellStatus').textContent = '';
  } catch (error) {
    if (profileId === id && currentUser?.id === id && request === autoSellRequest) {
      $('#autoSellStatus').textContent = `Could not load auto-sell. ${error.message}`;
    }
  }
}

async function saveAutoSellSetting() {
  if (!currentUser || profileId !== currentUser.id || autoSellSaving) return;
  const id = profileId;
  const request = ++autoSellRequest;
  const input = $('#autoSell');
  const enabled = input.checked;
  autoSellSaving = true;
  input.disabled = true;
  $('#autoSellStatus').textContent = 'Saving…';
  try {
    const response = await fetch('/api/items/auto-sell', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
      body: JSON.stringify({ enabled }),
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || `Request failed (${response.status})`);
    if (profileId !== id || currentUser?.id !== id || request !== autoSellRequest) return;
    showAutoSellSetting(data);
    $('#autoSellStatus').textContent = 'Setting saved.';
  } catch (error) {
    if (profileId === id && currentUser?.id === id && request === autoSellRequest) {
      $('#autoSellStatus').textContent = `Could not confirm auto-sell. Reopen Settings to refresh. ${error.message}`;
    }
  } finally {
    autoSellSaving = false;
  }
}

async function fetchSaleProtections() {
  const response = await fetch('/api/items/sale-protections', { cache: 'no-store' });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || `Request failed (${response.status})`);
  if (!['items', 'categories', 'rarities', 'availableCategories', 'availableRarities'].every(key =>
    Array.isArray(data[key]) && data[key].every(value => typeof value === 'string'))
    || !Array.isArray(data.catalog) || data.catalog.some(item =>
      !item || typeof item.key !== 'string' || typeof item.name !== 'string'
        || typeof item.category !== 'string' || typeof item.rarity !== 'string')) throw new Error('Invalid sale protection data.');
  return data;
}

function renderSaleProtectionSettings() {
  const data = saleProtectionData;
  for (const [kind, field, target] of [
    ['category', 'categories', '#saleProtectionCategories'],
    ['rarity', 'rarities', '#saleProtectionRarities'],
  ]) {
    const choices = [...new Set([...(kind === 'category' ? data.availableCategories : data.availableRarities), ...data[field]])];
    $(target).innerHTML = choices.map(value => `<label><input type="checkbox" data-sale-protection="${kind}" value="${esc(value)}"${data[field].includes(value) ? ' checked' : ''}> ${esc(value)}</label>`).join('');
  }
  const search = $('#saleProtectionSearch').value.trim().toLowerCase();
  const available = data.catalog.filter(item => !data.items.includes(item.key) && item.name.toLowerCase().includes(search))
    .sort((a, b) => a.name.localeCompare(b.name));
  $('#saleProtectionItem').innerHTML = '<option value="">Choose an item</option>' + available.map(item =>
    `<option value="${esc(item.key)}">${esc(item.name)} (${esc(item.rarity)}, ${esc(item.category)})</option>`).join('');
  $('#saleProtectionItems').innerHTML = data.items.length
    ? `<div class="sale-protection-items">${data.items.map(key => {
      const name = data.catalog.find(item => item.key === key)?.name ?? key;
      return `<button type="button" class="btn secondary-btn" data-unprotect-item="${esc(key)}" aria-label="Remove sale protection for ${esc(name)}">${esc(name)} ×</button>`;
    }).join('')}</div>`
    : '<p class="profile-settings-hint">No individual items protected.</p>';
}

async function loadSaleProtectionSettings(id) {
  if (saleProtectionSaving) return;
  const request = ++saleProtectionRequest;
  $('#saleProtectionFields').disabled = true;
  $('#saleProtectionStatus').textContent = 'Loading sale protections…';
  try {
    const data = await fetchSaleProtections();
    if (profileId !== id || currentUser?.id !== id || request !== saleProtectionRequest) return;
    saleProtectionData = data;
    renderSaleProtectionSettings();
    $('#saleProtectionFields').disabled = false;
    $('#saleProtectionStatus').textContent = '';
  } catch (error) {
    if (profileId === id && currentUser?.id === id && request === saleProtectionRequest) {
      $('#saleProtectionStatus').textContent = `Could not load sale protections. ${error.message}`;
    }
  }
}

async function updateSaleProtection(kind, value, enabled) {
  if (!currentUser || currentUser.id !== profileId || saleProtectionSaving || !saleProtectionData) return;
  const id = profileId;
  const request = ++saleProtectionRequest;
  saleProtectionSaving = true;
  $('#saleProtectionFields').disabled = true;
  $('#saleProtectionStatus').textContent = 'Saving…';
  try {
    const response = await fetch('/api/items/sale-protections', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
      body: JSON.stringify({ kind, value, enabled }),
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || `Request failed (${response.status})`);
    if (!['items', 'categories', 'rarities'].every(key =>
      Array.isArray(data[key]) && data[key].every(entry => typeof entry === 'string'))) throw new Error('Invalid sale protection data.');
    if (profileId !== id || currentUser?.id !== id || request !== saleProtectionRequest) return;
    Object.assign(saleProtectionData, data);
    renderSaleProtectionSettings();
    $('#saleProtectionFields').disabled = false;
    if (kind === 'category' || kind === 'rarity') {
      const container = kind === 'category' ? '#saleProtectionCategories' : '#saleProtectionRarities';
      [...$(container).querySelectorAll('input')].find(input => input.value === value)?.focus();
    } else {
      $('#saleProtectionSearch').focus();
    }
    $('#saleProtectionStatus').textContent = 'Sale protection saved.';
    if (profileTab === 'items') void loadProfileItems(id);
  } catch (error) {
    if (profileId === id && currentUser?.id === id && request === saleProtectionRequest) {
      $('#saleProtectionStatus').textContent = `Could not confirm sale protection. Reopen Settings to refresh. ${error.message}`;
    }
  } finally {
    saleProtectionSaving = false;
  }
}

async function loadProfileAuctionNotifications(id) {
  try {
    const response = await fetch('/api/auctions/account', { cache: 'no-store' });
    if (!response.ok) throw new Error(`Request failed (${response.status})`);
    const data = await response.json();
    if (profileId !== id) return;
    const unread = data.notifications.filter(note => !note.read_at);
    if (!unread.length && !data.claims.length) return;
    $('#profileAuctionMessages').innerHTML = `${data.claims.length ? `<p>${data.claims.length} asset${data.claims.length === 1 ? '' : 's'} awaiting claim.</p>` : ''}
      ${unread.map(note => `<p>${esc(note.message)}</p>`).join('')}`;
    $('#profileAuctionNotice').classList.remove('hidden');
  } catch (error) {
    if (profileId === id) {
      $('#profileAuctionMessages').textContent = `Could not load auction notifications. ${error.message}`;
      $('#profileAuctionNotice').classList.remove('hidden');
    }
  }
}

async function saveProfileName(event) {
  event.preventDefault();
  if (!currentUser || profileId !== currentUser.id) return;
  const id = profileId;
  const button = $('#saveProfileName');
  button.disabled = true;
  $('#profileNameStatus').textContent = 'Saving…';
  try {
    const response = await fetch(`${API_BASE}/me/name`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
      body: JSON.stringify({ name: $('#profileNameInput').value }),
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || `Request failed (${response.status})`);
    const player = allPlayers.find(item => String(item.id) === String(id));
    if (player) player.name = data.name;
    if (profileId === id) {
      $('#profileName').textContent = data.name;
      $('#avatar').textContent = data.name.charAt(0).toUpperCase();
      $('#profileNameInput').value = data.name;
      $('#profileNameStatus').textContent = 'Name saved.';
    }
  } catch (error) {
    if (profileId === id) $('#profileNameStatus').textContent = error.message;
  } finally {
    button.disabled = false;
  }
}

async function saveAnonymousMode() {
  if (!currentUser || profileId !== currentUser.id) return;
  const id = profileId;
  const input = $('#anonymousMode');
  const anonymous = input.checked;
  input.disabled = true;
  $('#anonymousModeStatus').textContent = 'Saving…';
  try {
    const response = await fetch(`${API_BASE}/me/anonymous`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
      body: JSON.stringify({ anonymous }),
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || `Request failed (${response.status})`);
    const player = allPlayers.find(item => String(item.id) === String(id));
    if (player) player.name = data.name;
    if (profileId !== id) return;
    await loadProfile(id, true);
    if (profileId === id) $('#anonymousModeStatus').textContent = data.anonymous
      ? `Anonymous mode is on. Other players see you as “${data.name}”.`
      : 'Anonymous mode is off. Your Discord username is visible again.';
  } catch (error) {
    if (profileId === id) {
      input.checked = !anonymous;
      $('#anonymousModeStatus').textContent = `Could not save setting. ${error.message}`;
    }
  } finally {
    input.disabled = false;
  }
}

function stopScavengeTimers() {
  scavengeRequest++;
  window.clearTimeout(scavengeCountdownTimer);
  window.clearTimeout(scavengeSyncTimer);
  scavengeSyncTimer = null;
}

function updateScavengeDeadline(data) {
  const next = data.nextScavengeAt === null ? 0 : Date.parse(data.nextScavengeAt);
  if (!Number.isFinite(next) || !Number.isFinite(data.serverTime)) throw new Error('Invalid cooldown data.');
  scavengeNextAt = next ? Date.now() + Math.max(0, next - data.serverTime) : 0;
  scavengeStateKnown = true;
}

function renderScavengeCooldown() {
  window.clearTimeout(scavengeCountdownTimer);
  const button = $('#profileScavengeButton');
  if (!scavengeStateKnown) {
    button.disabled = true;
    return;
  }
  const remaining = Math.max(0, Math.ceil((scavengeNextAt - Date.now()) / 1000));
  button.disabled = scavengePending || remaining > 0;
  $('#profileScavengeCooldown').textContent = remaining
    ? `Ready in ${Math.floor(remaining / 60)}m ${String(remaining % 60).padStart(2, '0')}s · Shared with /scavenge`
    : 'Ready to scavenge · Shared with /scavenge';
  if (!scavengePending && scavengeSyncTimer === null && profileTab === 'items' && currentUser?.id === profileId) {
    scavengeSyncTimer = window.setTimeout(() => {
      scavengeSyncTimer = null;
      void refreshScavengeCooldown();
    }, 30_000);
  }
  if (remaining && profileTab === 'items' && currentUser?.id === profileId) {
    scavengeCountdownTimer = window.setTimeout(() => {
      if (scavengeNextAt > Date.now()) renderScavengeCooldown();
      else {
        scavengeStateKnown = false;
        renderScavengeCooldown();
        $('#profileScavengeCooldown').textContent = 'Checking shared scavenging cooldown…';
        void refreshScavengeCooldown();
      }
    }, 1000);
  }
}

async function refreshScavengeCooldown() {
  const id = profileId;
  if (!id || currentUser?.id !== id || profileTab !== 'items') return;
  if (scavengePending) {
    scavengeRefreshAfterPending = true;
    return;
  }
  const request = ++scavengeRequest;
  try {
    const response = await fetch('/api/items/scavenge', { cache: 'no-store' });
    if (!response.ok) throw new Error(`Request failed (${response.status})`);
    const data = await response.json();
    if (profileId !== id || profileTab !== 'items' || request !== scavengeRequest) return;
    updateScavengeDeadline(data);
    renderScavengeCooldown();
  } catch (error) {
    if (profileId !== id || profileTab !== 'items' || request !== scavengeRequest) return;
    scavengeStateKnown = false;
    renderScavengeCooldown();
    $('#profileScavengeCooldown').textContent = `Could not load scavenging cooldown. Return to the Items tab or refresh the page to retry. ${error.message}`;
  }
}

async function scavengeFromProfile() {
  const id = profileId;
  if (!id || currentUser?.id !== id || profileTab !== 'items' || scavengePending
      || !scavengeStateKnown || scavengeNextAt > Date.now()) return;
  scavengePending = true;
  stopScavengeTimers();
  renderScavengeCooldown();
  $('#profileScavengeResult').textContent = 'Searching…';
  try {
    const response = await fetch('/api/items/scavenge', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
      body: '{}',
    });
    const result = await response.json();
    if (profileId !== id || currentUser?.id !== id) return;
    if (result.status === 'cooldown') {
      updateScavengeDeadline(result);
      $('#profileScavengeResult').textContent = 'You are still recovering from your last search.';
    } else if (result.status === 'full') {
      $('#profileScavengeResult').textContent = `Your backpack is full (${result.used}/${result.capacity} slots). Sell or use items to make space.`;
      await loadProfileItems(id);
    } else if (response.ok && result.status === 'found') {
      updateScavengeDeadline(result);
      const finds = result.finds.map(find => {
        const sale = find.autoSale?.status === 'sold'
          ? ` Auto-sold for $${Number(find.autoSale.proceeds).toLocaleString()}.`
          : find.autoSale?.status === 'protected' ? ' Auto-sell skipped: item protected.'
          : find.autoSale?.status === 'protection-unavailable' ? ' Auto-sell skipped: a pinned recipe is unavailable.' : '';
        const value = find.autoSale?.status === 'sold' ? find.autoSale.proceeds / find.quantity : find.price;
        return `${find.item.name} ×${find.quantity} (${find.item.rarity} ${find.item.category}). Value: $${Number(value).toLocaleString()} each · Chance: 1 in ${Math.round(find.odds).toLocaleString()} per roll.${find.pinnedIngredient ? ' Needed for a pinned recipe.' : ''}${sale}`;
      });
      const level = result.levelsGained ? ` Gained ${result.levelsGained} level${result.levelsGained === 1 ? '' : 's'} and ${result.skillPointsGained} skill point${result.skillPointsGained === 1 ? '' : 's'}.` : '';
      $('#profileScavengeResult').textContent = `Found: ${finds.join(' ')} Earned ${Number(result.experienceAwarded).toLocaleString()} XP.${level}`;
      await loadProfile(id, true);
    } else {
      throw new Error(result.error || `Request failed (${response.status})`);
    }
  } catch (error) {
    if (profileId === id && currentUser?.id === id) {
      scavengeStateKnown = false;
      $('#profileScavengeCooldown').textContent = 'Return to the Items tab or refresh the page to check your cooldown.';
      $('#profileScavengeResult').textContent = `Scavenging could not be confirmed. Check your inventory before trying again. ${error.message}`;
      await loadProfileItems(id);
    }
  } finally {
    scavengePending = false;
    const refreshAfterPending = scavengeRefreshAfterPending;
    scavengeRefreshAfterPending = false;
    if (profileId === id && currentUser?.id === id && profileTab === 'items') {
      renderScavengeCooldown();
      if (refreshAfterPending) void refreshScavengeCooldown();
    }
  }
}

async function loadProfileItems(id) {
  const request = ++profileItemsRequest;
  try {
    const response = await pageRequest(`/api/items/player/${encodeURIComponent(id)}`, { cache: 'no-store' });
    if (!response.ok) throw new Error(`Request failed (${response.status})`);
    const data = await response.json();
    if (profileId !== id || request !== profileItemsRequest) return;
    const ownProfile = currentUser?.id === id;
    let pins = null;
    let protections = null;
    if (ownProfile) {
      $('#profileRecipePins').classList.remove('hidden');
      $('#profileRecipePinsList').innerHTML = '';
      $('#profileRecipePinsStatus').textContent = 'Loading pinned recipes…';
      $('#protectRecipeItems').disabled = true;
      try {
        const pinResponse = await fetch('/api/items/pins', { cache: 'no-store' });
        if (!pinResponse.ok) throw new Error(`Request failed (${pinResponse.status})`);
        pins = await pinResponse.json();
        if (!Array.isArray(pins.recipes) || typeof pins.protectItems !== 'boolean') throw new Error('Invalid recipe pin data.');
        if (profileId !== id || request !== profileItemsRequest) return;
        $('#protectRecipeItems').checked = pins.protectItems;
        $('#protectRecipeItems').disabled = false;
        $('#protectRecipeItemsStatus').textContent = '';
        const missingRecipes = pins.recipes.some(recipe => !Array.isArray(recipe.ingredients));
        $('#profileRecipePinsStatus').textContent = `${pins.recipes.length}/3 recipes pinned.${missingRecipes ? ` A recipe is no longer available.${pins.protectItems ? ' Unpin it or disable protection to enable sales.' : ''}` : ''}`;
        $('#profileRecipePinsList').innerHTML = pins.recipes.length ? `<ul class="item-recipe-list">${pins.recipes.map(recipe =>
          `<li class="item-recipe-card rarity-retired"><div><a class="item-recipe-name" href="/item?key=${encodeURIComponent(recipe.key)}">${esc(recipe.name)}</a>
          <p>${recipe.ingredients ? recipe.ingredients.map(ingredient => `${esc(ingredient.name)} × ${fmt(ingredient.quantity)}`).join(', ') : 'Recipe no longer available.'}</p></div>
          <button type="button" class="btn secondary-btn" data-unpin-recipe="${esc(recipe.key)}">Unpin</button></li>`).join('')}</ul>`
          : '<p>Pin recipes from an item’s crafting recipe page.</p>';
      } catch (error) {
        if (profileId !== id || request !== profileItemsRequest) return;
        pins = null;
        $('#profileRecipePinsStatus').textContent = `Could not load pinned recipes. Selling is unavailable. ${error.message}`;
        $('#protectRecipeItemsStatus').textContent = `Could not load setting. ${error.message}`;
      }
      try {
        protections = await fetchSaleProtections();
        if (profileId !== id || request !== profileItemsRequest) return;
      } catch (error) {
        if (profileId !== id || request !== profileItemsRequest) return;
        $('#profileSaleStatus').textContent = `Could not load sale protections. Selling is unavailable. ${error.message}`;
      }
    }
    const ingredients = new Set(pins?.recipes.flatMap(recipe => (recipe.ingredients ?? []).map(ingredient => ingredient.key)) ?? []);
    const saleSettingsKnown = pins && protections && (!pins.protectItems || pins.recipes.every(recipe => Array.isArray(recipe.ingredients)));
    $('#profileBackpack').textContent = `${data.backpack.name}: ${data.backpack.used}/${data.backpack.capacity} slots used`;
    $('#profileLootboxes').textContent = `Lootboxes: ${data.lootboxes.boxes} · Unused lootbox boosts: ${data.lootboxes.boosts}`;
    $('#profileEquippedTools').textContent = `Equipped tools (${data.equippedTools.length}/${data.toolSlots}): ${data.equippedTools.map(tool => tool.name).join(', ') || 'None'}`;
    $('#profileItemBonuses').textContent = 'See the Boosts tab for active temporary effects.';
    profileItemsData = { data, ownProfile, ingredients, protections, saleSettingsKnown, id, pins };
    renderProfileItems();
  } catch (error) {
    if (profileId === id && request === profileItemsRequest) $('#profileItems').textContent = `Could not load item inventory. ${error.message}`;
  }
}

function renderProfileItems() {
  if (!profileItemsData) return;
  const { data, ownProfile, ingredients, protections, saleSettingsKnown, id, pins } = profileItemsData;
  const categories = [...new Set(data.items.map(item => item.category).filter(Boolean))].sort();
  const rarities = [...new Set(data.items.map(item => item.rarity).filter(Boolean))].sort();
  const categorySelect = $('#profileItemCategory');
  const raritySelect = $('#profileItemRarity');
  const categoryValue = categorySelect.value;
  const rarityValue = raritySelect.value;
  categorySelect.innerHTML = '<option value="">All categories</option>' + categories
    .map(category => `<option value="${esc(category)}">${esc(category)}</option>`).join('');
  raritySelect.innerHTML = '<option value="">All rarities</option>' + rarities
    .map(rarity => `<option value="${esc(rarity)}">${esc(rarity)}</option>`).join('');
  categorySelect.value = categories.includes(categoryValue) ? categoryValue : '';
  raritySelect.value = rarities.includes(rarityValue) ? rarityValue : '';
  const query = profileItemFilters.query.toLowerCase();
  const items = data.items.filter(item =>
    (!query || item.name.toLowerCase().includes(query))
    && (!profileItemFilters.category || item.category === profileItemFilters.category)
    && (!profileItemFilters.rarity || item.rarity === profileItemFilters.rarity));
  $('#profileItems').innerHTML = items.length
      ? `<ul class="profile-collection-list">${items.map(item => {
        const name = esc(item.name);
        const rarity = String(item.rarity ?? '').toLowerCase();
        const equipped = data.equippedTools.some(tool => tool.key === item.key);
        const equipmentButton = currentUser?.id === id && item.category === 'Tool'
          ? equipmentControl('tool', item.key, item.name, equipped)
          : '';
        const ingredient = ingredients.has(item.key);
        const protectedFromSale = ownProfile && ((pins?.protectItems && ingredient)
          || (protections && (protections.items.includes(item.key) || protections.categories.includes(item.category)
            || protections.rarities.includes(item.rarity))));
        const sellable = ownProfile && saleSettingsKnown && !protectedFromSale && !equipped
          && Number.isSafeInteger(item.price) && item.price > 0;
        const bulkSellable = sellable && item.category !== 'Tool';
        const sellForm = sellable
          ? `<form class="profile-sell-form" data-item="${esc(item.key)}" data-name="${name}" data-price="${esc(item.price)}"
              data-tool="${item.category === 'Tool'}">
              <label>Quantity <input type="number" name="quantity" min="1" max="${esc(item.quantity)}" step="1" value="1" required></label>
              <button type="submit" class="btn">Sell for $${item.price.toLocaleString()} each</button>
            </form>`
          : '';
        const useButton = currentUser?.id === id && item.usable
          ? `<button type="button" class="btn secondary-btn profile-use-button" data-use-item="${esc(item.key)}">Use ${name}</button>`
          : '';
        return `<li class="profile-collection-card${bulkSellable ? ' profile-sale-card' : ''} rarity-${/^(common|uncommon|rare|epic|legendary|mythic|eternal)$/.test(rarity) ? rarity : 'retired'}">
          ${bulkSellable ? `<button type="button" class="profile-sale-select-button" aria-label="Select ${name} for sale" aria-pressed="false" aria-keyshortcuts="Control+A Meta+A"></button>` : ''}
          <a class="profile-collection-name" href="/item?key=${encodeURIComponent(item.key)}">${name}</a>
          ${ingredient ? '<span title="Needed for a pinned recipe" aria-label="Needed for a pinned recipe">⭐</span>' : ''}
          ${protectedFromSale ? '<span class="profile-collection-kind">Protected from sale</span>' : ''}
          <span class="profile-collection-kind">${esc(item.category ?? 'Unknown')}</span>
          <span class="profile-collection-count">${fmt(item.quantity)} owned${equipped ? ' · Equipped' : ''}</span>
          ${item.effect ? `<p class="profile-collection-effect">${esc(item.effect)}</p>` : ''}
          ${equipmentButton}
          ${useButton}
          ${sellForm}
        </li>`;
      }).join('')}</ul>`
      : `<p class="profile-empty-state">${data.items.length ? 'No items match the current filters.' : 'No items yet. Scavenge here or use <code>/scavenge</code> to find some.'}</p>`;
  $('#profileBulkSale').classList.add('hidden');
  updateSaleSelection();
}

async function updateRecipePins(body) {
  const id = profileId;
  if (!currentUser || currentUser.id !== id) return;
  $('#protectRecipeItems').disabled = true;
  try {
    const response = await fetch('/api/items/pins', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
      body: JSON.stringify(body),
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || `Request failed (${response.status})`);
    if (profileId === id) await loadProfileItems(id);
  } catch (error) {
    if (profileId === id) {
      await loadProfileItems(id);
      $('#profileRecipePinsStatus').textContent = `Could not update pinned recipes. ${error.message}`;
      $('#protectRecipeItemsStatus').textContent = `Could not update setting. ${error.message}`;
    }
  }
}

if (isProfilePage) {
  $('#protectRecipeItems').addEventListener('change', () => {
    void updateRecipePins({ action: 'protection', protectItems: $('#protectRecipeItems').checked });
  });
  $('#profileRecipePinsList').addEventListener('click', event => {
    const button = event.target.closest('button[data-unpin-recipe]');
    if (!button || button.disabled) return;
    button.disabled = true;
    void updateRecipePins({ action: 'unpin', recipe: button.dataset.unpinRecipe });
  });
}

function selectedSaleForms() {
  return [...$('#profileItems').querySelectorAll('.profile-sale-select-button[aria-pressed="true"]')]
    .map(button => button.closest('.profile-sale-card').querySelector('.profile-sell-form'))
    .filter(form => form.dataset.tool !== 'true');
}

function updateSaleSelection() {
  const forms = selectedSaleForms();
  const button = $('#sellSelectedItems');
  $('#profileBulkSale').classList.toggle('hidden', forms.length === 0);
  $('#profileBulkSaleCount').textContent = `${forms.length} selected`;
  let total = 0;
  let valid = true;
  for (const form of forms) {
    const quantity = Number(form.elements.quantity.value);
    const maximum = Number(form.elements.quantity.max);
    const price = Number(form.dataset.price);
    const value = quantity * price;
    if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > maximum ||
        !Number.isSafeInteger(value) || !Number.isSafeInteger(total + value)) {
      valid = false;
      break;
    }
    total += value;
  }
  button.disabled = salePending || !valid;
  button.textContent = valid ? `Sell selected items · $${total.toLocaleString()}` : 'Sell selected items · Check quantities';
}

function setSaleSelection(button, selected) {
  button.setAttribute('aria-pressed', String(selected));
  button.closest('.profile-sale-card').classList.toggle('is-selected', selected);
}

function toggleSaleSelection(event) {
  const button = event.target.closest('.profile-sale-select-button');
  if (!button || salePending || currentUser?.id !== profileId) return;
  setSaleSelection(button, button.getAttribute('aria-pressed') !== 'true');
  updateSaleSelection();
}

function selectAllSaleItems(event) {
  if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || event.key.toLowerCase() !== 'a' ||
      profileTab !== 'items' || $('#profileView').classList.contains('hidden') ||
      !currentUser || currentUser.id !== profileId || salePending ||
      event.target?.closest?.('input, textarea, select, [contenteditable]:not([contenteditable="false"])')) return;
  const buttons = $('#profileItems').querySelectorAll('.profile-sale-select-button');
  if (!buttons.length) return;
  event.preventDefault();
  buttons.forEach(button => setSaleSelection(button, true));
  updateSaleSelection();
}

async function useProfileItem(event) {
  const button = event.target.closest('button[data-use-item]');
  const id = profileId;
  if (!button || salePending || !currentUser || currentUser.id !== id) return;
  const version = equipmentProfileVersion;
  salePending = true;
  button.disabled = true;
  $('#profileUseStatus').textContent = 'Using item…';
  try {
    let message;
    try {
      const response = await fetch('/api/items/use', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
        body: JSON.stringify({ item: button.dataset.useItem }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || `Request failed (${response.status})`);
      if (typeof data.experienceAwarded === 'number') {
        const level = data.levelsGained > 0 ? ` Reached level ${data.level.toLocaleString()} and gained ${data.skillPointsGained.toLocaleString()} skill point${data.skillPointsGained === 1 ? '' : 's'}.` : '';
        message = `Used ${data.item}: gained ${data.experienceAwarded.toLocaleString()} XP.${level}`;
      } else {
        message = `Used ${data.item}: ${data.effect} for ${Number(data.durationMinutes).toLocaleString(undefined, { maximumFractionDigits: 2 })} minutes. See Boosts for active effects.`;
      }
    } catch (error) {
      message = `Use could not be confirmed: ${error.message}. Check your inventory before trying again.`;
    }
    if (profileId !== id || equipmentProfileVersion !== version) return;
    await loadProfile(id, true);
    if (profileId === id && equipmentProfileVersion === version) $('#profileUseStatus').textContent = message;
  } finally {
    salePending = false;
    button.disabled = false;
  }
}

async function sellSelectedProfileItems() {
  const id = profileId;
  if (salePending || !currentUser || currentUser.id !== id) return;
  const version = equipmentProfileVersion;
  const forms = selectedSaleForms();
  if (!forms.length) {
    $('#profileSaleStatus').textContent = 'Select at least one item to sell.';
    return;
  }
  const selections = forms.map(form => ({ item: form.dataset.item, quantity: Number(form.elements.quantity.value),
    expectedPrice: Number(form.dataset.price), maximum: Number(form.elements.quantity.max) }));
  if (selections.some(entry => !Number.isSafeInteger(entry.quantity) || entry.quantity < 1 || entry.quantity > entry.maximum)) {
    $('#profileSaleStatus').textContent = 'Choose a whole number between 1 and the number you own for each selected item.';
    return;
  }
  const button = $('#sellSelectedItems');
  salePending = true;
  button.disabled = true;
  $('#profileSaleStatus').textContent = 'Selling selected items…';
  try {
    let message;
    try {
      const response = await fetch('/api/items/sell-batch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
        body: JSON.stringify({ items: selections.map(({ item, quantity, expectedPrice }) => ({ item, quantity, expectedPrice })) }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || `Request failed (${response.status})`);
      const unequipped = data.items.filter(item => item.unequipped).map(item => item.item);
      const sold = data.items.map(item => `${item.quantity} × ${item.item}`).join(', ');
      message = `Sold ${sold} for $${Number(data.proceeds).toLocaleString()}.${unequipped.length ? ` Unequipped: ${unequipped.join(', ')}.` : ''}`;
    } catch (error) {
      message = `Sale could not be confirmed: ${error.message}. Check your inventory before trying again.`;
    }
    if (profileId !== id || equipmentProfileVersion !== version) return;
    await loadPlayers(true);
    if (profileId !== id || equipmentProfileVersion !== version) return;
    await loadProfile(id, true);
    if (profileId === id && equipmentProfileVersion === version) $('#profileSaleStatus').textContent = message;
  } finally {
    salePending = false;
    button.disabled = false;
  }
}

function equipmentControl(kind, key, name, equipped, instanceId) {
  return `<button type="button" class="btn secondary-btn profile-equipment-button"
    data-equipment-kind="${kind}" data-equipment-key="${esc(key)}" data-equipment-name="${esc(name)}"
    ${instanceId ? `data-equipment-instance="${esc(instanceId)}"` : ''}
    data-equipment-action="${equipped ? 'unequip' : 'equip'}">${equipped ? 'Unequip' : 'Equip'}</button>`;
}

function showEquipmentConfirmation(kind, key, name, equipped, instanceId) {
  const panel = kind === 'companion' ? $('#profileCompanionEquipmentConfirm') : $('#profileToolEquipmentConfirm');
  if (!Array.isArray(equipped) || !equipped.length) {
    throw new Error('Equipment changed. Refresh your profile and try again.');
  }
  panel.innerHTML = `<div class="profile-equipment-confirm">
    <p>All ${kind} slots are full. Confirm which equipped ${kind} to replace with <strong>${esc(name)}</strong>:</p>
    ${equipped.map(old => `<button type="button" class="btn secondary-btn"
      data-equipment-kind="${kind}" data-equipment-key="${esc(key)}" data-equipment-name="${esc(name)}"
      ${instanceId ? `data-equipment-instance="${esc(instanceId)}"` : ''}
      data-equipment-action="replace" data-equipment-replace="${esc(old.key)}">Replace ${esc(old.name)}</button>`).join(' ')}
    <button type="button" class="btn secondary-btn" data-equipment-kind="${kind}"
      data-equipment-action="cancel">Cancel</button></div>`;
  panel.querySelector('button')?.focus();
}

async function changeProfileEquipment(event) {
  const button = event.target.closest('button[data-equipment-action]');
  if (!button) return;
  const { equipmentKind: kind, equipmentAction: action, equipmentKey: key, equipmentName: name, equipmentReplace: replace, equipmentInstance: instanceId } = button.dataset;
  const id = profileId;
  if (!currentUser || currentUser.id !== id || !['companion', 'tool'].includes(kind)) return;
  const version = equipmentProfileVersion;
  const panel = kind === 'companion' ? $('#profileCompanionEquipmentConfirm') : $('#profileToolEquipmentConfirm');
  const status = kind === 'companion' ? $('#profileCompanionEquipmentStatus') : $('#profileToolEquipmentStatus');
  if (action === 'cancel') {
    if (!equipmentPending) panel.replaceChildren();
    return;
  }
  if (equipmentPending || !['equip', 'unequip', 'replace'].includes(action)) return;
  if (action !== 'replace') panel.replaceChildren();
  equipmentPending = true;
  button.disabled = true;
  status.textContent = 'Updating equipment…';
  try {
    let message;
    try {
      const response = await fetch('/api/equipment', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
        body: JSON.stringify({ kind, action: action === 'replace' ? 'equip' : action, key,
          ...(instanceId ? { instanceId } : {}),
          ...(action === 'replace' ? { replace } : {}) }),
      });
      const data = await response.json();
      if (profileId !== id || equipmentProfileVersion !== version) return;
      if (response.status === 409 && data.status === 'full' && action === 'equip') {
        showEquipmentConfirmation(kind, key, name, data.equipped, instanceId);
        status.textContent = '';
        return;
      }
      if (!response.ok) throw new Error(data.error || `Request failed (${response.status})`);
      panel.replaceChildren();
      message = `${action === 'unequip' ? 'Unequipped' : 'Equipped'} ${name}.`;
    } catch (error) {
      if (profileId !== id || equipmentProfileVersion !== version) return;
      panel.replaceChildren();
      message = `Could not confirm equipment change: ${error.message}. Check your equipment before trying again.`;
    }
    if (profileId !== id || equipmentProfileVersion !== version) return;
    await loadProfile(id, true);
    if (profileId === id && equipmentProfileVersion === version) status.textContent = message;
  } finally {
    equipmentPending = false;
    button.disabled = false;
  }
}

function describeProfileBoost(bonus) {
  const amount = Number(bonus.multiplier).toLocaleString(undefined, { maximumFractionDigits: 6 });
  switch (bonus.type) {
    case 'scavengeRarity': return ['Rare finds', '◇', `${amount}× weight for Rare-or-better scavenged items.`];
    case 'extraFindChance': return ['Extra find', '✚', `Adds ${Number(bonus.multiplier * 100).toLocaleString(undefined, { maximumFractionDigits: 6 })}% to the extra-item chance.`];
    case 'lootboxDrop': return ['Lootbox hunter', '▣', `${amount}× message lootbox drop chance, capped at 100%.`];
    case 'lootboxRarity': return ['Lootbox fortune', '◇', `${amount}× higher-rarity weighting per tier for lootboxes, not a guaranteed rarity.`];
    case 'lootboxReward': return ['Reward rarity', '✦', `${amount}× higher-rarity weighting per tier for lootbox items and companions, not a guaranteed rarity.`];
    case 'lootboxFind': return ['Treasure recovery', '◆', `${amount}× item and companion reward weights relative to boosts when opening lootboxes.`];
    case 'vote': return ['Vote boost', '✦', `${amount}× XP and money rewards.`];
    default: return ['Unknown boost', '?', `Effect details unavailable for ${bonus.type}; stored value ${amount}.`];
  }
}

function formatProfileMultiplier(value) {
  return Number(value).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function formatProfileRange(range, prefix = '') {
  const display = value => `${prefix}${Number(value).toLocaleString()}`;
  return range.min === range.max ? display(range.min) : `${display(range.min)}–${display(range.max)}`;
}

function formatBoostRemaining(expires, now) {
  let seconds = Math.max(0, Math.ceil((expires - now) / 1000));
  const days = Math.floor(seconds / 86400);
  seconds %= 86400;
  const hours = Math.floor(seconds / 3600);
  seconds %= 3600;
  const minutes = Math.floor(seconds / 60);
  seconds %= 60;
  return `Expires in ${days ? `${days}d ` : ''}${days || hours ? `${hours}h ` : ''}${days || hours || minutes ? `${minutes}m ` : ''}${seconds}s`;
}

function updateBoostCountdowns(bonuses, permanent) {
  const now = Date.now();
  const expiries = bonuses.map(bonus => Date.parse(bonus.expiresAt)).filter(Number.isFinite);
  if (expiries.some(expiry => expiry <= now)) {
    renderProfileBoosts(bonuses, permanent);
    return;
  }
  $('#profileBoosts').querySelectorAll('[data-boost-expires]').forEach(node => {
    node.textContent = formatBoostRemaining(Number(node.dataset.boostExpires), now);
  });
  if (expiries.length) {
    boostExpiryTimer = window.setTimeout(
      () => updateBoostCountdowns(bonuses, permanent),
      Math.max(1, Math.min(1000, Math.min(...expiries) - now)),
    );
  }
}

function renderProfileBoosts(bonuses, permanent = { prestige: [], skills: [], companions: [], tools: [] }) {
  const now = Date.now();
  const active = bonuses.filter(bonus => {
    const expires = Date.parse(bonus.expiresAt);
    return !Number.isFinite(expires) || expires > now;
  });
  const temporary = active.length
    ? `<ul class="boost-list">${active.map(bonus => {
      const [name, icon, description] = describeProfileBoost(bonus);
      const expiry = Date.parse(bonus.expiresAt);
      const countdown = Number.isFinite(expiry)
        ? `<span class="boost-expiry" data-boost-expires="${expiry}" aria-live="off">${esc(formatBoostRemaining(expiry, now))}</span>`
        : '<span class="boost-expiry">Expiry unavailable</span>';
      return `<li class="boost-card"><span class="boost-icon" aria-hidden="true">${icon}</span>
        <div><h4>${esc(name)}</h4><p>${esc(description)}</p>${countdown}</div></li>`;
    }).join('')}</ul>`
    : '<p class="boost-empty">No temporary boosts are active. Use a consumable or activate a lootbox boost to get started.</p>';
  const section = (title, entries, icon, empty) => `<section class="boost-section"><h4>${esc(title)}</h4>${
    entries.length ? `<ul class="boost-list">${entries.map(entry => `<li class="boost-card"><span class="boost-icon" aria-hidden="true">${icon}</span>
      <div><h4>${esc(entry.name)}</h4><p>${esc(entry.description)}</p></div></li>`).join('')}</ul>` : `<p class="boost-empty">${esc(empty)}</p>`}</section>`;
  const permanentCount = ['prestige', 'skills', 'companions', 'tools']
    .reduce((total, key) => total + (permanent[key]?.length ?? 0), 0);
  $('#profileBoosts').innerHTML = `<div class="profile-section-summary boost-summary">
      <div><span>Active now</span><strong>${active.length}</strong></div>
      <div><span>Permanent effects</span><strong>${permanentCount}</strong></div>
    </div>
    <section class="boost-section"><h4>Temporary boosts</h4>${temporary}${
    permanent.voteStatusKnown === false ? '<p class="boost-empty">Vote boost status unavailable.</p>' : ''}</section>
    ${section('Prestige bonuses', permanent.prestige, '♛', 'No prestige bonuses yet.')}
    ${section('Unlocked skills', permanent.skills, '✦', 'No skills unlocked.')}
    ${section('Equipped companions', permanent.companions, '♧', 'No companions equipped.')}
    ${section('Equipped tools', permanent.tools, '⚒', 'No tools equipped.')}`;
  window.clearTimeout(boostExpiryTimer);
  const expiries = active.map(bonus => Date.parse(bonus.expiresAt)).filter(Number.isFinite);
  if (expiries.length) {
    const delay = Math.max(1, Math.min(1000, Math.min(...expiries) - now));
    boostExpiryTimer = window.setTimeout(() => updateBoostCountdowns(active, permanent), delay);
  }
}

async function loadProfileBoosts(id) {
  const request = ++boostRequest;
  window.clearTimeout(boostExpiryTimer);
  $('#profileBoosts').textContent = 'Loading active boosts…';
  try {
    const [itemResponse, playerResponse] = await Promise.all([
      fetch(`/api/items/player/${encodeURIComponent(id)}`, { cache: 'no-store' }),
      fetch(`/api/players/${encodeURIComponent(id)}`, { cache: 'no-store' })
    ]);
    if (!itemResponse.ok) throw new Error(`Request failed (${itemResponse.status})`);
    if (!playerResponse.ok) throw new Error(`Request failed (${playerResponse.status})`);
    const [data, player] = await Promise.all([itemResponse.json(), playerResponse.json()]);
    const permanent = player.profileBonuses;
    if (!Array.isArray(data.bonuses) || !Array.isArray(data.equippedTools) ||
        !permanent || !Array.isArray(permanent.prestige) || !Array.isArray(permanent.skills) || !Array.isArray(permanent.companions)) {
      throw new Error('Boost data is unavailable.');
    }
    const voteBoost = player.votes?.boost;
    const bonuses = voteBoost ? [...data.bonuses, { type: 'vote', ...voteBoost }] : data.bonuses;
    if (profileId === id && request === boostRequest) {
      renderProfileBoosts(bonuses, { ...permanent, tools: data.equippedTools, voteStatusKnown: voteBoost !== undefined });
    }
  } catch (error) {
    if (profileId === id && request === boostRequest) $('#profileBoosts').textContent = `Could not load active boosts. ${error.message}`;
  }
}

async function sellProfileItem(event) {
  const form = event.target;
  if (!form.matches('.profile-sell-form')) return;
  event.preventDefault();
  const id = profileId;
  if (salePending || !currentUser || currentUser.id !== id) return;
  const quantity = Number(form.elements.quantity.value);
  const maximum = Number(form.elements.quantity.max);
  if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > maximum) {
    $('#profileSaleStatus').textContent = 'Choose a whole number between 1 and the number you own.';
    return;
  }
  const isTool = form.dataset.tool === 'true';
  if (isTool && !window.confirm(`Confirm selling ${quantity} × ${form.dataset.name} at $${Number(form.dataset.price).toLocaleString()} each? Equipped tools cannot be sold.`)) return;
  salePending = true;
  form.querySelector('button').disabled = true;
  $('#profileSaleStatus').textContent = 'Selling item…';
  try {
    let message;
    try {
      const response = await fetch('/api/items/sell', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ item: form.dataset.item, quantity, expectedPrice: Number(form.dataset.price),
          ...(isTool ? { confirmed: true } : {}) }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || `Request failed (${response.status})`);
      message = `Sold ${data.quantity} × ${data.item} for $${Number(data.proceeds).toLocaleString()}.${data.unequipped ? ' Your tool was unequipped.' : ''}`;
    } catch (error) {
      message = `Sale could not be confirmed: ${error.message}. Check your inventory before trying again.`;
    }
    if (profileId !== id) return;
    await loadPlayers(true);
    if (profileId !== id) return;
    await loadProfile(id, true);
    if (profileId === id) $('#profileSaleStatus').textContent = message;
  } finally {
    salePending = false;
    $('#profileItems').querySelectorAll('.profile-sell-form button').forEach(button => { button.disabled = false; });
  }
}

async function loadProfileCompanions(id, request) {
  try {
    const response = await pageRequest(`/api/companions/player/${encodeURIComponent(id)}`, { cache: 'no-store' });
    if (!response.ok) throw new Error(`Request failed (${response.status})`);
    const data = await response.json();
    if (profileId !== id || request !== companionRequest) return;
    profileCompanions = data.companions;
    profileCompanionInstances = null;
    updateCompanionNewBadge();
    if (profileCompanionGroup && profileCompanions.some(copy => copy.key === profileCompanionGroup)) {
      await loadProfileCompanionInstances(id, request);
    } else {
      profileCompanionGroup = null;
      renderProfileCompanions();
    }
    scheduleCompanionNotifications();
  } catch (error) {
    if (profileId === id && request === companionRequest) {
      profileCompanions = null;
      $('#profileCompanions').textContent = `Could not load companions. ${error.message}`;
    }
  }
}

function updateCompanionNewBadge() {
  const count = currentUser?.id === profileId
    ? (profileCompanions ?? []).reduce((total, group) => total + (group.newCount ?? 0), 0) : 0;
  $('#profileCompanionNewBadge').classList.toggle('hidden', !count);
  $('#profileTab-companions').classList.toggle('has-new-companions', count > 0);
  $('#profileTab-companions').setAttribute('aria-label', count ? `Companions, ${count} new` : 'Companions');
  $('#profileTab-companions').setAttribute('title', count ? `${count} new companion${count === 1 ? '' : 's'}` : 'Companions');
}

async function acknowledgeViewedCompanions(keepalive = false) {
  const id = profileId;
  if (currentUser?.id !== id || !viewedNewCompanions.size) return;
  const viewed = new Map(viewedNewCompanions);
  const ids = [...viewed.keys()];
  try {
    for (let offset = 0; offset < ids.length; offset += 500) {
      const response = await fetch('/api/companions/seen', {
        method: 'POST', keepalive,
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
        body: JSON.stringify({ ids: ids.slice(offset, offset + 500) }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || `Request failed (${response.status})`);
      if (!Array.isArray(result.seenIds)) throw new Error('Invalid seen-companion response.');
      if (profileId !== id) continue;
      for (const seenId of result.seenIds) {
        const group = profileCompanions?.find(entry => entry.key === viewed.get(seenId));
        if (group) group.newCount = Math.max(0, (group.newCount ?? 0) - 1);
        const copy = profileCompanionInstances?.find(entry => entry.id === seenId);
        if (copy) copy.isNew = false;
      }
      for (const seenId of ids.slice(offset, offset + 500)) viewedNewCompanions.delete(seenId);
      updateCompanionNewBadge();
      renderProfileCompanions();
      $('#profileCompanionNewStatus').textContent = '';
    }
  } catch (error) {
    console.error('Could not mark viewed companions as seen:', error);
    if (profileId === id) $('#profileCompanionNewStatus').textContent = `Could not clear new-companion markers. ${error.message} They will remain marked until you leave the page again.`;
  }
}

function scheduleCompanionNotifications() {
  if (!isProfilePage || companionNotificationTimer !== null || !profileId ||
      currentUser?.id !== profileId || document.hidden) return;
  companionNotificationTimer = window.setTimeout(() => {
    companionNotificationTimer = null;
    void refreshCompanionNotifications();
  }, 15_000);
}

async function refreshCompanionNotifications() {
  if (companionNotificationPending || !profileCompanions || currentUser?.id !== profileId || document.hidden) {
    scheduleCompanionNotifications();
    return;
  }
  const id = profileId;
  const version = companionRequest;
  companionNotificationPending = true;
  try {
    const response = await fetch('/api/companions/notifications', { cache: 'no-store' });
    if (!response.ok) throw new Error(`Request failed (${response.status})`);
    const data = await response.json();
    if (!Array.isArray(data.groups)) throw new Error('Invalid companion notifications.');
    if (profileId !== id || companionRequest !== version) return;
    const snapshot = groups => JSON.stringify(groups.map(group => [
      group.key, group.quantity, group.baseQuantity ?? 0, group.newCount ?? 0,
    ]));
    if (snapshot(data.groups) !== snapshot(profileCompanions)) {
      await loadProfileCompanions(id, ++companionRequest);
    }
    $('#profileCompanionNewStatus').textContent = '';
  } catch (error) {
    if (profileId === id) $('#profileCompanionNewStatus').textContent = `Could not check for new companions. ${error.message}`;
  } finally {
    companionNotificationPending = false;
    scheduleCompanionNotifications();
  }
}

window.refreshProfileCompanionNotifications = refreshCompanionNotifications;

function renderCompanionComparison() {
  if (!profileCompanionCompare.size) return '';
  const copies = (profileCompanionInstances ?? []).filter(copy => profileCompanionCompare.has(String(copy.id)));
  for (const id of profileCompanionCompare) {
    if (!copies.some(copy => String(copy.id) === id)) profileCompanionCompare.delete(id);
  }
  if (!copies.length) return '';
  const label = copy => `${copy.name ?? `${copy.key} (retired)`} #${copy.id}`;
  const best = {};
  const wins = new Map(copies.map(copy => [copy.id, 0]));
  for (const stat of companionCompareStats) {
    const values = copies.map(copy => copy.stats?.[stat]).filter(Number.isFinite);
    best[stat] = values.length ? Math.max(...values) : null;
    if (copies.length > 1 && values.length && new Set(values).size > 1) {
      for (const copy of copies) if (copy.stats?.[stat] === best[stat]) wins.set(copy.id, wins.get(copy.id) + 1);
    }
  }
  const topWins = Math.max(...wins.values());
  const header = copies.map(copy => `<th scope="col">${esc(label(copy))}
    <button type="button" class="companion-compare-remove" data-compare-remove="${esc(copy.id)}" aria-label="Remove ${esc(label(copy))} from comparison">×</button></th>`).join('');
  const rows = companionCompareStats.map(stat => `<tr><th scope="row">${stat}</th>${copies.map(copy => {
    const value = copy.stats?.[stat];
    const isBest = copies.length > 1 && Number.isFinite(value) && value === best[stat] &&
      copies.some(other => Number.isFinite(other.stats?.[stat]) && other.stats[stat] !== best[stat]);
    const tied = Number.isFinite(value) && value === best[stat] && !isBest;
    const pct = Number.isFinite(value) && best[stat] > 0 ? Math.round(value / best[stat] * 100) : 0;
    return `<td class="${isBest ? 'companion-compare-best' : ''}"><span class="companion-compare-value">${Number.isFinite(value) ? esc(value) : '—'}${isBest ? ' <span aria-label="best">★</span>' : tied ? ' <span class="companion-compare-tie">=</span>' : ''}</span>
      <span class="companion-compare-bar" aria-hidden="true"><span style="width:${pct}%"></span></span></td>`;
  }).join('')}</tr>`).join('');
  const summary = `<tr class="companion-compare-summary"><th scope="row">Best stats</th>${copies.map(copy =>
    `<td class="${copies.length > 1 && wins.get(copy.id) === topWins && topWins > 0 ? 'companion-compare-best' : ''}">${wins.get(copy.id)} / ${companionCompareStats.length}</td>`).join('')}</tr>`;
  return `<section class="companion-compare" aria-label="Companion comparison">
    <div class="companion-compare-heading"><h4>Comparing ${copies.length} companion${copies.length === 1 ? '' : 's'}</h4>
      <button type="button" class="btn secondary-btn" data-compare-clear>Clear</button></div>
    ${copies.length < 2 ? '<p class="profile-settings-hint">Select at least one more companion to compare.</p>' : ''}
    <div class="companion-compare-scroll"><table><thead><tr><th scope="col">Stat</th>${header}</tr></thead>
    <tbody>${rows}${summary}</tbody></table></div>
    <p class="profile-settings-hint">★ marks the highest value in each row; higher is better for every stat.</p></section>`;
}

function renderProfileCompanions() {
  if (!profileCompanionGroup && profileCompanionSort.key === 'POTENTIAL') {
    profileCompanionSort = { key: '', direction: 'desc' };
  }
  updateProfileCompanionSortIndicators();
  if (!profileCompanions) return;
  const totalCopies = profileCompanions.reduce((total, companion) => total + (companion.quantity ?? 0), 0);
  const equipped = profileCompanions.reduce((total, companion) => total + (companion.equipped ? 1 : 0), 0);
  const inBase = profileCompanions.reduce((total, companion) => total + (companion.baseQuantity ?? 0), 0);
  const newCopies = profileCompanions.reduce((total, companion) => total + (companion.newCount ?? 0), 0);
  $('#profileCompanionSummary').innerHTML = [
    ['Species', profileCompanions.length],
    ['Copies', totalCopies],
    ['Equipped', equipped],
    ['In base', inBase],
    ['New', newCopies],
  ].map(([label, value]) => `<div><span>${esc(label)}</span><strong>${fmt(value)}</strong></div>`).join('');
  if (profileCompanionGroup) {
    renderProfileCompanionInstances();
    return;
  }
  const query = $('#profileCompanionSearch').value.trim().toLowerCase();
  const stat = profileCompanionSort.key;
  const direction = profileCompanionSort.direction === 'asc' ? 1 : -1;
  const companions = profileCompanions.filter(companion => {
    const matchesQuery = (companion.name ?? `${companion.key} (retired)`).toLowerCase().includes(query);
    const matchesFilter = profileCompanionFilter === 'all'
      || (profileCompanionFilter === 'new' && (companion.newCount ?? 0) > 0)
      || (profileCompanionFilter === 'equipped' && companion.equipped)
      || (profileCompanionFilter === 'base' && (companion.baseQuantity ?? 0) > 0);
    return matchesQuery && matchesFilter;
  });
  if (stat) {
    companions.sort((a, b) => {
      const left = a.stats?.[stat];
      const right = b.stats?.[stat];
      const leftAvailable = Number.isFinite(left);
      const rightAvailable = Number.isFinite(right);
      if (!leftAvailable || !rightAvailable) return Number(rightAvailable) - Number(leftAvailable);
      return (left - right) * direction;
    });
  }
  companions.sort((a, b) => Number((b.newCount ?? 0) > 0) - Number((a.newCount ?? 0) > 0));
  const pages = Math.ceil(companions.length / profileCompanionPageSize);
  profileCompanionPage = Math.max(0, Math.min(profileCompanionPage, pages - 1));
  const page = companions.slice(profileCompanionPage * profileCompanionPageSize, (profileCompanionPage + 1) * profileCompanionPageSize);
  $('#profileCompanions').innerHTML = renderCompanionComparison() + (companions.length
      ? `<ul class="profile-collection-list profile-companion-list">${page.map(companion => {
        const name = esc(companion.name ?? `${companion.key} (retired)`);
        const label = `<button type="button" class="profile-collection-name profile-companion-open"
          data-companion-group="${esc(companion.key)}" aria-label="View ${name} companions" title="${name}">${name}</button>`;
        const rarity = String(companion.rarity ?? '').toLowerCase();
        const isNew = currentUser?.id === profileId && companion.newCount > 0;
        return `<li class="profile-collection-card profile-companion-summary${companion.imageUrl ? ' has-image' : ''} rarity-${/^(common|uncommon|rare|epic|legendary|mythic|eternal)$/.test(rarity) ? rarity : 'retired'}${isNew ? ' companion-new' : ''}">
          ${companionPortrait(companion.imageUrl, companion.thumbnailUrl)}
          ${label}
          ${isNew ? `<span class="companion-new-badge">${fmt(companion.newCount)} new</span>` : ''}
          <span class="profile-collection-kind" title="${esc(companion.rarity ?? 'Retired')}">${esc(companion.rarity ?? 'Retired')}</span>
          <span class="profile-collection-count" title="${fmt(companion.quantity)} owned${companion.equipped ? ' · Equipped' : ''}">${fmt(companion.quantity)} owned${companion.equipped ? ' · Equipped' : ''}${companion.baseQuantity ? ` · ${fmt(companion.baseQuantity)} in base` : ''}</span>
        </li>`;
      }).join('')}</ul>
        ${pages > 1 ? `<nav class="profile-companion-pagination" aria-label="Companion pages">
          <button type="button" class="btn secondary-btn" data-companion-page="previous" ${profileCompanionPage === 0 ? 'disabled' : ''}>Previous</button>
          <span>Page ${profileCompanionPage + 1} of ${pages}</span>
          <button type="button" class="btn secondary-btn" data-companion-page="next" ${profileCompanionPage === pages - 1 ? 'disabled' : ''}>Next</button>
        </nav>` : ''}`
      : profileCompanions.length ? '<p class="profile-empty-state">No companions match your search. Try a different name or filter.</p>' : '<p class="profile-empty-state">No companions yet.</p>');
}

function companionPotentialTotal(copy) {
  const values = companionCompareStats.map(stat => copy.potential?.[stat]);
  return values.every(Number.isFinite) ? values.reduce((total, value) => total + value, 0) : null;
}

async function loadProfileCompanionInstances(id, request) {
  $('#profileCompanions').textContent = 'Loading individual companions…';
  try {
    const response = await fetch(`/api/companions/player/${encodeURIComponent(id)}/instances`, { cache: 'no-store' });
    if (!response.ok) throw new Error(`Request failed (${response.status})`);
    const data = await response.json();
    if (profileId !== id || request !== companionRequest) return;
    profileCompanionInstances = data.companions;
    renderProfileCompanions();
    return true;
  } catch (error) {
    if (profileId === id && request === companionRequest && profileCompanionGroup) {
      $('#profileCompanions').innerHTML = `<button type="button" class="btn secondary-btn" data-companion-back>Back to collection</button>
        <p>Could not load individual companions. ${esc(error.message)}</p>`;
    }
    return false;
  }
}

function renderProfileCompanionInstances() {
  if (!profileCompanionInstances) return;
  const group = profileCompanions.find(companion => companion.key === profileCompanionGroup);
  const copies = profileCompanionInstances.filter(copy => copy.key === profileCompanionGroup);
  copies.sort((a, b) => {
    const priority = Number(Boolean(b.equipped)) - Number(Boolean(a.equipped)) ||
      Number(Boolean(b.teamSlot)) - Number(Boolean(a.teamSlot));
    if (priority || !profileCompanionSort.key) return priority;
    const stat = profileCompanionSort.key;
    const direction = profileCompanionSort.direction === 'asc' ? 1 : -1;
    const left = stat === 'POTENTIAL' ? companionPotentialTotal(a) : a.stats?.[stat];
    const right = stat === 'POTENTIAL' ? companionPotentialTotal(b) : b.stats?.[stat];
    if (!Number.isFinite(left) || !Number.isFinite(right)) return Number(Number.isFinite(right)) - Number(Number.isFinite(left));
    return (left - right) * direction;
  });
  if (currentUser?.id === profileId) copies.sort((a, b) => Number(Boolean(b.isNew)) - Number(Boolean(a.isNew)));
  const pages = Math.max(1, Math.ceil(copies.length / profileCompanionPageSize));
  profileCompanionInstancePage = Math.max(0, Math.min(profileCompanionInstancePage, pages - 1));
  const page = copies.slice(profileCompanionInstancePage * profileCompanionPageSize, (profileCompanionInstancePage + 1) * profileCompanionPageSize);
  if (currentUser?.id === profileId && profileTab === 'companions') {
    for (const copy of page) {
      if (copy.isNew) viewedNewCompanions.set(copy.id, copy.key);
    }
  }
  $('#profileCompanions').innerHTML = `${renderCompanionComparison()}<div class="profile-companion-detail-heading">
    <button type="button" class="btn secondary-btn" data-companion-back>Back to collection</button>
    <h4>${esc(group?.name ?? `${profileCompanionGroup} (retired)`)} · ${fmt(copies.length)} owned</h4></div>
    <ul class="profile-collection-list profile-companion-list">${page.map(copy => {
      const rarity = String(copy.rarity ?? '').toLowerCase();
      const name = copy.name ?? `${copy.key} (retired)`;
      const isNew = currentUser?.id === profileId && copy.isNew;
      const potential = companionPotentialTotal(copy);
      return `<li class="profile-collection-card rarity-${/^(common|uncommon|rare|epic|legendary|mythic|eternal)$/.test(rarity) ? rarity : 'retired'}${copy.equipped ? ' companion-equipped' : ''}${copy.teamSlot ? ' companion-on-team' : ''}${isNew ? ' companion-new' : ''}">
        ${companionPortrait(copy.imageUrl, copy.thumbnailUrl)}
        <div class="profile-companion-card-heading">
        <span class="profile-collection-name">${esc(name)} #${esc(copy.id)}</span>
        ${copy.equipped || copy.teamSlot || isNew || copy.inBase || copy.pregnant ? `<div class="profile-companion-badges">
          ${copy.pregnant ? '<span class="companion-pregnant-badge">Pregnant</span>' : ''}
          ${isNew ? '<span class="companion-new-badge">New</span>' : ''}
          ${copy.inBase ? '<span class="companion-base-badge">In base</span>' : ''}
          ${copy.equipped ? '<span class="companion-equipped-badge">Equipped</span>' : ''}
          ${copy.teamSlot ? `<span class="companion-team-badge">Team slot ${esc(copy.teamSlot)}</span>` : ''}
        </div>` : ''}
        </div>
        <span class="profile-collection-kind">${esc(copy.gender === 'M' ? 'Male' : 'Female')}${copy.nickname && copy.speciesName ? ` · ${esc(copy.speciesName)}` : ''}</span>
        <p class="profile-collection-effect"><strong>Stats:</strong> ${formatCompanionStats(copy.stats)}</p>
        <p class="profile-collection-effect"><strong>Total Potential:</strong> ${potential === null ? '—' : `${esc(potential)} / 155`}</p>
        <div class="companion-card-tools">
          <a class="btn secondary-btn" href="/family?id=${encodeURIComponent(copy.id)}">Family</a>
          <label class="companion-compare-toggle"><input type="checkbox" data-compare-companion="${esc(copy.id)}" ${profileCompanionCompare.has(String(copy.id)) ? 'checked' : ''}> Compare</label>
        </div>
        <details><summary>Potential and equipped bonus</summary>
          <p class="profile-collection-effect"><strong>Potential:</strong> ${formatCompanionStats(copy.potential)}</p>
          ${copy.effect ? `<p class="profile-collection-effect"><strong>When equipped:</strong> ${esc(copy.effect)}</p>` : ''}
          ${copy.speciesName ? `<a href="/companion?key=${encodeURIComponent(copy.key)}">Species guide</a>` : ''}
        </details>
        ${currentUser?.id === profileId && copy.inBase ? '<button type="button" class="btn secondary-btn" data-companion-open-base>Open base to withdraw</button>' : ''}
        ${currentUser?.id === profileId && !copy.inBase ? `<div class="profile-companion-actions">
          ${copy.speciesName ? equipmentControl('companion', copy.key, name, copy.equipped, copy.id) : ''}
          <button type="button" class="btn secondary-btn profile-team-button" data-team-companion="${esc(copy.key)}" data-team-instance="${esc(copy.id)}" ${copy.teamSlot ? 'disabled' : ''}>${copy.teamSlot ? 'On team' : 'Add to team'}</button>
          <button type="button" class="btn secondary-btn" data-base-companion="${esc(copy.id)}" data-base-assigned="${Boolean(copy.equipped || copy.teamSlot)}">Send to base</button>
        </div>
        <details class="profile-companion-rename"><summary>Rename</summary>
          <form data-companion-rename="${esc(copy.id)}">
            <label>Name <input class="search" name="nickname" maxlength="32" value="${esc(copy.nickname ?? '')}" placeholder="${esc(copy.speciesName ?? copy.name ?? 'Companion name')}" aria-label="Name for companion #${esc(copy.id)}"></label>
            <button type="submit" class="btn secondary-btn">Save name</button>
            <p class="profile-settings-hint">Leave blank to restore the species name.</p>
          </form>
        </details>` : ''}
      </li>`;
    }).join('')}</ul>${copies.length ? '' : '<p>No copies of this companion remain.</p>'}
    ${pages > 1 ? `<nav class="profile-companion-pagination" aria-label="Individual companion pages">
      <button type="button" class="btn secondary-btn" data-companion-page="previous" ${profileCompanionInstancePage === 0 ? 'disabled' : ''}>Previous</button>
      <span>Page ${profileCompanionInstancePage + 1} of ${pages}</span>
      <button type="button" class="btn secondary-btn" data-companion-page="next" ${profileCompanionInstancePage === pages - 1 ? 'disabled' : ''}>Next</button></nav>` : ''}`;
}

async function sendProfileCompanionToBase(event) {
  const button = event.target.closest('button[data-base-companion]');
  const id = profileId;
  if (!button || companionBasePending || currentUser?.id !== id) return;
  if (button.dataset.baseAssigned === 'true' && !window.confirm('Sending this companion to your base will remove it from any equipment or team assignments. Continue?')) return;
  const version = equipmentProfileVersion;
  const status = $('#profileCompanionBaseStatus');
  companionBasePending = true;
  button.disabled = true;
  status.textContent = 'Sending companion to your base…';
  let transferred = false;
  try {
    const response = await fetch('/api/base/transfer', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
      body: JSON.stringify({ direction: 'deposit', kind: 'companion', key: button.dataset.baseCompanion, quantity: 1 }),
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || `Request failed (${response.status})`);
    transferred = true;
    if (profileId !== id || equipmentProfileVersion !== version) return;
    teamRequest++;
    await loadProfile(id, true);
    if (profileId === id && equipmentProfileVersion === version) {
      status.textContent = $('#profilePageStatus').textContent
        ? 'Companion sent, but your profile could not refresh. Reload your profile.'
        : 'Companion sent to your base. Return it from the Base tab.';
    }
  } catch (error) {
    if (profileId === id && equipmentProfileVersion === version) status.textContent = transferred
      ? `Companion sent, but refresh failed: ${error.message}`
      : `Could not confirm the companion transfer. ${error.message} Check your collection before retrying.`;
  } finally {
    companionBasePending = false;
    button.disabled = false;
  }
}

async function renameProfileCompanion(event) {
  const form = event.target.closest('form[data-companion-rename]');
  if (!form) return;
  event.preventDefault();
  const id = profileId;
  if (companionRenamePending || currentUser?.id !== id) return;
  const version = equipmentProfileVersion;
  const button = form.querySelector('button');
  const status = $('#profileCompanionRenameStatus');
  companionRenamePending = true;
  button.disabled = true;
  status.textContent = 'Renaming companion…';
  try {
    const response = await fetch(`/api/companions/instances/${encodeURIComponent(form.dataset.companionRename)}/name`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
      body: JSON.stringify({ name: form.elements.nickname.value }),
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || `Request failed (${response.status})`);
    if (profileId !== id || equipmentProfileVersion !== version) return;
    const refreshed = await loadProfileCompanionInstances(id, companionRequest);
    if (profileId === id && equipmentProfileVersion === version) status.textContent = refreshed
      ? 'Companion name saved.' : 'Name saved, but the collection could not refresh. Reload your profile.';
  } catch (error) {
    if (profileId === id && equipmentProfileVersion === version) status.textContent = `Could not confirm the name change. ${error.message} Refresh your collection before retrying.`;
  } finally {
    companionRenamePending = false;
    button.disabled = false;
  }
}

function updateProfileCompanionSortIndicators() {
  $('#profileCompanionSort').querySelectorAll('.sort-button').forEach(button => {
    const active = button.dataset.sort === profileCompanionSort.key;
    button.classList.toggle('active', active);
    button.classList.toggle('hidden', button.dataset.sort === 'POTENTIAL' && !profileCompanionGroup);
    button.setAttribute('aria-pressed', String(active));
    const direction = profileCompanionSort.direction === 'desc' ? 'descending' : 'ascending';
    button.setAttribute('aria-label', `Sort by ${button.dataset.sort === 'DMG' ? 'Damage'
      : button.dataset.sort === 'DEF' ? 'Defense' : button.dataset.sort === 'SPD' ? 'Speed'
        : button.dataset.sort === 'CRIT' ? 'Crit' : button.dataset.sort === 'POTENTIAL' ? 'total Potential' : 'HP'}${active ? `, ${direction}` : ''}`);
    button.querySelector('.sort-arrow').textContent = active
      ? profileCompanionSort.direction === 'desc' ? '▼' : '▲' : '↕';
  });
}

function formatCompanionStats(stats) {
  return stats ? Object.entries(stats).map(([name, value]) => `${esc(name)} ${esc(value)}`).join(' · ') : 'Unavailable';
}

function companionPortrait(url, thumbnailUrl) {
  return url ? `<img class="companion-card-image" src="${esc(thumbnailUrl || url)}"${thumbnailUrl ? ` data-companion-original="${esc(url)}"` : ''} alt="" loading="lazy">` : '';
}

function fallbackCompanionPortrait(event) {
  const image = event.target;
  if (!image.matches('img[data-companion-original]')) return;
  const original = image.dataset.companionOriginal;
  delete image.dataset.companionOriginal;
  console.error('Companion thumbnail failed to load; using the original image.');
  image.src = original;
}

async function loadProfileTeam(id) {
  const request = ++teamRequest;
  const own = currentUser?.id === id;
  $('#profileTeamContent').textContent = 'Loading team…';
  try {
    const response = await fetch(`/api/teams/${encodeURIComponent(id)}`, { cache: 'no-store' });
    if (!response.ok) throw new Error(`Request failed (${response.status})`);
    const data = await response.json();
    let inventory = [];
    if (own) {
      const inventoryResponse = await fetch(`/api/companions/player/${encodeURIComponent(id)}`, { cache: 'no-store' });
      if (!inventoryResponse.ok) throw new Error(`Could not load your companions (${inventoryResponse.status})`);
      inventory = (await inventoryResponse.json()).companions.map(companion => ({
        ...companion, quantity: companion.quantity - (companion.baseQuantity ?? 0),
      }));
    }
    if (profileId !== id || request !== teamRequest) return;
    const counts = new Map();
    for (const member of data.members) counts.set(member.key, (counts.get(member.key) ?? 0) + 1);
    const available = inventory.filter(companion => companion.quantity > (counts.get(companion.key) ?? 0));
    const memberCards = new Map(data.members.map(member => {
      const name = esc(member.name ?? `${member.key} (retired)`);
      const rarity = String(member.rarity ?? '').toLowerCase();
      const label = member.name ? `<a class="profile-collection-name" href="/companion?key=${encodeURIComponent(member.key)}">${name}</a>` : `<span class="profile-collection-name">${name}</span>`;
      const stats = formatCompanionStats(member.stats);
      return [member.slot, `<div class="profile-collection-card rarity-${/^(common|uncommon|rare|epic|legendary|mythic|eternal)$/.test(rarity) ? rarity : 'retired'}">
        ${companionPortrait(member.imageUrl, member.thumbnailUrl)}
        ${label}<span class="profile-collection-kind">${esc(member.rarity ?? 'Retired')} · Slot ${member.slot}</span>
        <p class="profile-collection-effect">${stats}</p>
        ${own ? `<button type="button" class="btn secondary-btn" data-team-remove="${member.slot}" data-team-key="${esc(member.key)}">Remove from team</button>` : ''}
      </div>`];
    }));
    const add = own ? `<div class="profile-team-add">
      <label for="profileTeamChoice">Add a companion</label>
      <select id="profileTeamChoice" ${!available.length || data.members.length >= data.capacity ? 'disabled' : ''}>
        ${available.length ? available.map(companion => `<option value="${esc(companion.key)}">${esc(companion.name ?? `${companion.key} (retired)`)} (${fmt(companion.quantity - (counts.get(companion.key) ?? 0))} available)</option>`).join('') : '<option value="">No available companions</option>'}
      </select>
      <button type="button" class="btn" data-team-add ${!available.length || data.members.length >= data.capacity ? 'disabled' : ''}>Add to team</button>
      <p class="profile-settings-hint">Companions assigned to your team cannot be traded. Choose a specific copy from the Companions tab.</p>
    </div>` : '';
    const slots = Array.from({ length: data.capacity }, (_, index) => {
      const memberCard = memberCards.get(index + 1);
      return memberCard
        ? `<li class="profile-team-slot profile-team-slot-filled">${memberCard}</li>`
        : `<li class="profile-team-slot"><span class="profile-team-slot-number">Slot ${index + 1}</span><strong>Empty</strong><span>Add a companion from the collection.</span></li>`;
    }).join('');
    $('#profileTeamContent').innerHTML = `<div class="profile-team-summary">
        <div><span>Team size</span><strong>${data.members.length}/${data.capacity} companions</strong></div>
        <div><span>Open slots</span><strong>${data.capacity - data.members.length}</strong></div>
      </div>
      <ol class="profile-team-grid">${slots}</ol>${add}`;
  } catch (error) {
    if (profileId === id && request === teamRequest) $('#profileTeamContent').textContent = `Could not load the team. ${error.message}`;
  }
}

async function changeProfileTeam(event) {
  const button = event.target.closest('button[data-team-add], button[data-team-remove], button[data-team-companion]');
  const id = profileId;
  if (!button || teamPending || !currentUser || currentUser.id !== id) return;
  const version = equipmentProfileVersion;
  const fromCompanion = button.hasAttribute('data-team-companion');
  const status = fromCompanion ? $('#profileCompanionTeamStatus') : $('#profileTeamStatus');
  const body = fromCompanion
    ? { action: 'add', key: button.dataset.teamCompanion, ...(button.dataset.teamInstance ? { instanceId: button.dataset.teamInstance } : {}) }
    : button.hasAttribute('data-team-add')
    ? { action: 'add', key: $('#profileTeamChoice').value }
    : { action: 'remove', slot: Number(button.dataset.teamRemove), key: button.dataset.teamKey };
  if (!body.key) return;
  teamPending = true;
  teamRequest++;
  button.disabled = true;
  status.textContent = 'Updating team…';
  try {
    let message;
    try {
      const response = await fetch('/api/teams', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
        body: JSON.stringify(body),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || `Request failed (${response.status})`);
      message = body.action === 'add' ? 'Companion added to your team.' : 'Companion removed from your team.';
    } catch (error) {
      message = `Could not update team. ${error.message}`;
    }
    if (profileId !== id || equipmentProfileVersion !== version) return;
    if (profileTab === 'team') await loadProfileTeam(id);
    profileCompanionInstances = null;
    if (profileCompanionGroup) await loadProfileCompanionInstances(id, companionRequest);
    if (profileId === id && equipmentProfileVersion === version) status.textContent = message;
  } finally {
    teamPending = false;
    button.disabled = false;
  }
}

function compareGlobalRank(a, b) {
  return Number(b.prestige ?? 0) - Number(a.prestige ?? 0) ||
    Number(b.level ?? 0) - Number(a.level ?? 0) ||
    Number(b.experience ?? 0) - Number(a.experience ?? 0) ||
    Number(b.balance ?? 0) - Number(a.balance ?? 0) ||
    String(a.id).localeCompare(String(b.id));
}

function jumpToCurrentPlayer() {
  if (!currentUser) {
    return;
  }

  $('#search').value = '';
  const playerIndex = allPlayers.findIndex(
    player => String(player.id) === String(currentUser.id)
  );

  if (playerIndex === -1) {
    showError('Your Discord account does not have a player record on the leaderboard yet.');
    return;
  }

  currentPage = 1;
  renderPlayers();
  document
    .querySelector('#current-player-row')
    ?.scrollIntoView({ behavior: 'smooth', block: 'center' });
}

async function initializeAuth() {
  const auth = await authReady;
  currentUser = auth.user;
}

function updateSortIndicators() {
  document
    .querySelectorAll('th .sort-button')
    .forEach(button => {
      const key = button.dataset.sort;
      const header = button.closest('th');
      const arrow = button.querySelector('.sort-arrow');

      button.classList.remove('active', 'desc');
      header.removeAttribute('aria-sort');

      if (key === sortState.key) {
        button.classList.add('active');

        if (sortState.direction === 'desc') {
          button.classList.add('desc');
          arrow.textContent = '▼';
          header.setAttribute('aria-sort', 'descending');
        } else {
          arrow.textContent = '▲';
          header.setAttribute('aria-sort', 'ascending');
        }
      } else {
        arrow.textContent = '↕';
      }
    });
}

if (!isProfilePage) {
  $('#search').addEventListener('input', () => {
    currentPage = 1;
    renderPlayers();
  });
} else {

  $('#profileScavengeButton').addEventListener('click', scavengeFromProfile);
  window.addEventListener('focus', () => { void refreshScavengeCooldown(); });
  $('#profileItems').addEventListener('submit', sellProfileItem);
  $('#profileItems').addEventListener('click', toggleSaleSelection);
  $('#profileItems').addEventListener('input', event => {
    if (event.target.matches('.profile-sell-form input[name="quantity"]')) updateSaleSelection();
  });
  $('#profileItemSearch').addEventListener('input', event => {
    profileItemFilters.query = event.target.value.trim();
    renderProfileItems();
  });
  $('#profileItemCategory').addEventListener('change', event => {
    profileItemFilters.category = event.target.value;
    renderProfileItems();
  });
  $('#profileItemRarity').addEventListener('change', event => {
    profileItemFilters.rarity = event.target.value;
    renderProfileItems();
  });
  $('#profileItems').addEventListener('click', changeProfileEquipment);
  $('#profileItems').addEventListener('click', useProfileItem);
  $('#sellSelectedItems').addEventListener('click', sellSelectedProfileItems);
  document.addEventListener('keydown', selectAllSaleItems);
  $('#profileCompanions').addEventListener('click', changeProfileEquipment);
  document.querySelectorAll('[data-companion-filter]').forEach(button => {
    button.addEventListener('click', () => {
      profileCompanionFilter = button.dataset.companionFilter;
      document.querySelectorAll('[data-companion-filter]').forEach(other => {
        const active = other === button;
        other.classList.toggle('active', active);
        other.setAttribute('aria-pressed', String(active));
      });
      profileCompanionPage = 0;
      renderProfileCompanions();
    });
  });
  $('#profileCompanions').addEventListener('error', fallbackCompanionPortrait, true);
  $('#profileCompanions').addEventListener('click', changeProfileTeam);
  $('#profileCompanions').addEventListener('click', sendProfileCompanionToBase);
  $('#profileCompanions').addEventListener('submit', renameProfileCompanion);
  $('#profileCompanions').addEventListener('change', event => {
    const box = event.target.closest('input[data-compare-companion]');
    if (!box) return;
    if (box.checked && profileCompanionCompare.size >= companionCompareLimit) {
      box.checked = false;
      $('#profileCompanionNewStatus').textContent = `You can compare up to ${companionCompareLimit} companions at once.`;
      return;
    }
    $('#profileCompanionNewStatus').textContent = '';
    profileCompanionCompare[box.checked ? 'add' : 'delete'](box.dataset.compareCompanion);
    renderProfileCompanions();
  });
  $('#profileCompanions').addEventListener('click', event => {
    const remove = event.target.closest('button[data-compare-remove]');
    if (remove) profileCompanionCompare.delete(remove.dataset.compareRemove);
    else if (event.target.closest('button[data-compare-clear]')) profileCompanionCompare.clear();
    else return;
    renderProfileCompanions();
  });
  $('#profileCompanions').addEventListener('click', event => {
    const group = event.target.closest('button[data-companion-group]');
    const back = event.target.closest('button[data-companion-back]');
    if (back) {
      void acknowledgeViewedCompanions();
      $('#profileCompanionEquipmentConfirm').replaceChildren();
      profileCompanionGroup = null;
      renderProfileCompanions();
      return;
    }
    if (group) {
      if (profileCompanionGroup && profileCompanionGroup !== group.dataset.companionGroup) void acknowledgeViewedCompanions();
      $('#profileCompanionEquipmentConfirm').replaceChildren();
      profileCompanionGroup = group.dataset.companionGroup;
      profileCompanionInstancePage = 0;
      updateProfileCompanionSortIndicators();
      if (profileCompanionInstances) renderProfileCompanions();
      else void loadProfileCompanionInstances(profileId, companionRequest);
      return;
    }
    if (event.target.closest('button[data-companion-open-base]')) {
      selectProfileTab('base', false, true);
      return;
    }
    const button = event.target.closest('button[data-companion-page]');
    if (!button || button.disabled) return;
    if (profileCompanionGroup) profileCompanionInstancePage += button.dataset.companionPage === 'next' ? 1 : -1;
    else profileCompanionPage += button.dataset.companionPage === 'next' ? 1 : -1;
    renderProfileCompanions();
  });
  $('#profileCompanionSearch').addEventListener('input', () => {
    void acknowledgeViewedCompanions();
    profileCompanionGroup = null;
    profileCompanionPage = 0;
    profileCompanionInstancePage = 0;
    renderProfileCompanions();
  });
  $('#refreshProfileCompanions').addEventListener('click', () => {
    if (profileId) void loadProfileCompanions(profileId, ++companionRequest);
  });
  document.addEventListener('visibilitychange', () => {
    window.clearTimeout(companionNotificationTimer);
    companionNotificationTimer = null;
    if (!document.hidden) void refreshCompanionNotifications();
  });
  window.addEventListener('pagehide', () => void acknowledgeViewedCompanions(true));
  $('#profileCompanionSort').querySelectorAll('.sort-button').forEach(button => {
    button.addEventListener('click', () => {
      const key = button.dataset.sort;
      profileCompanionSort = {
        key, direction: profileCompanionSort.key === key && profileCompanionSort.direction === 'desc' ? 'asc' : 'desc',
      };
      profileCompanionPage = 0;
      profileCompanionInstancePage = 0;
      updateProfileCompanionSortIndicators();
      renderProfileCompanions();
    });
  });
  $('#profileTeamContent').addEventListener('click', changeProfileTeam);
  $('#profileTeamContent').addEventListener('error', fallbackCompanionPortrait, true);
  $('#refreshProfileTeam').addEventListener('click', () => {
    if (profileId) void loadProfileTeam(profileId);
  });
  $('#profileCompanionEquipmentConfirm').addEventListener('click', changeProfileEquipment);
  $('#profileToolEquipmentConfirm').addEventListener('click', changeProfileEquipment);
  $('#refreshProfileBoosts').addEventListener('click', () => {
    if (profileId) void loadProfileBoosts(profileId);
  });
  $('#profileNameForm').addEventListener('submit', saveProfileName);
  document.querySelectorAll('[data-settings-category]').forEach((button, index, buttons) => {
    button.addEventListener('click', () => renderSettingsCategory(button.dataset.settingsCategory));
    button.addEventListener('keydown', event => {
      if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      const nextIndex = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1
        : (index + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length;
      const next = buttons[nextIndex];
      renderSettingsCategory(next.dataset.settingsCategory);
      next.focus();
    });
  });
  $('#profileHeaderPrimary').addEventListener('click', () => {
    const tab = $('#profileHeaderPrimary').dataset.profileAction;
    if (tab) selectProfileTab(tab, false, true);
  });
  $('#detailedOverview').addEventListener('change', saveDetailedOverviewSetting);
  $('#anonymousMode').addEventListener('change', saveAnonymousMode);
  $('#autoSell').addEventListener('change', saveAutoSellSetting);
  for (const selector of ['#saleProtectionCategories', '#saleProtectionRarities']) {
    $(selector).addEventListener('change', event => {
      const input = event.target.closest('input[data-sale-protection]');
      if (input) void updateSaleProtection(input.dataset.saleProtection, input.value, input.checked);
    });
  }
  $('#saleProtectionSearch').addEventListener('input', () => {
    if (saleProtectionData) renderSaleProtectionSettings();
  });
  $('#saleProtectionAdd').addEventListener('click', () => {
    const value = $('#saleProtectionItem').value;
    if (value) void updateSaleProtection('item', value, true);
    else $('#saleProtectionStatus').textContent = 'Choose an item to protect.';
  });
  $('#saleProtectionItems').addEventListener('click', event => {
    const button = event.target.closest('button[data-unprotect-item]');
    if (button) void updateSaleProtection('item', button.dataset.unprotectItem, false);
  });
  for (const [index, tab] of profilePrimaryTabs.entries()) {
    $(`#profileTab-${tab}`).addEventListener('click', () => selectProfileTab(tab, false, true));
    $(`#profileTab-${tab}`).addEventListener('keydown', event => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      const available = profilePrimaryTabs.filter(name => name !== 'settings' || currentUser?.id === profileId);
      const currentIndex = available.indexOf(profilePrimaryTabs[index]);
      const nextIndex = event.key === 'Home' ? 0 : event.key === 'End' ? available.length - 1
        : (currentIndex + (event.key === 'ArrowRight' ? 1 : -1) + available.length) % available.length;
      selectProfileTab(available[nextIndex], true, true);
    });
  }
  for (const tab of profileTabs) {
    if (profilePrimaryTabs.includes(tab)) continue;
    $(`#profileTab-${tab}`).addEventListener('click', () => selectProfileTab(tab, false, true));
    $(`#profileTab-${tab}`).addEventListener('keydown', event => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      const available = profileTabs.filter(name => name !== 'settings' || currentUser?.id === profileId);
      const currentIndex = available.indexOf(tab);
      const nextIndex = event.key === 'Home' ? 0 : event.key === 'End' ? available.length - 1
        : (currentIndex + (event.key === 'ArrowRight' ? 1 : -1) + available.length) % available.length;
      selectProfileTab(available[nextIndex], true, true);
    });
  }
  const subtabActions = {
    'profileSubtab-companions': 'companions',
    'profileSubtab-team': 'team',
    'profileSubtab-team-collection': 'companions',
    'profileSubtab-team-team': 'team',
    'profileSubtab-skills': 'skills',
    'profileSubtab-skills-boosts': 'boosts',
    'profileSubtab-boosts-skills': 'skills',
    'profileSubtab-boosts': 'boosts',
    'profileSubtab-items': 'items',
  };
  for (const [id, tab] of Object.entries(subtabActions)) {
    $(`#${id}`).addEventListener('click', () => selectProfileTab(tab, false, true));
  }
  $('#profileSubtab-items-recipes').addEventListener('click', () => {
    selectProfileTab('items', false, true);
    $('#profileRecipePins').scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
  $('#profileAvatar').addEventListener('error', () => {
    $('#profileAvatar').classList.add('hidden');
    $('#avatar').classList.remove('hidden');
  });
}

if (!isProfilePage) {
  document
    .querySelectorAll('th .sort-button')
    .forEach(button => {
      button.addEventListener('click', () => {
        const key = button.dataset.sort;

        if (!key) {
          return;
        }

        if (sortState.key === key) {
          sortState.direction =
            sortState.direction === 'desc'
              ? 'asc'
              : 'desc';
        } else {
          sortState.key = key;
          sortState.direction = 'desc';
        }

        saveSortState();
        currentPage = 1;
        renderPlayers();
      });
    });
}

async function initializePage() {
  const params = new URLSearchParams(location.search);
  const linkedPlayerId = isProfilePage && params.get('view') !== 'profile' ? params.get('id') : null;
  requestEarly(`${API_BASE}?view=leaderboard`);
  if (linkedPlayerId) requestProfileEarly(linkedPlayerId);
  await initializeAuth();

  if (isProfilePage) {
    const requestedPlayerId = params.get('view') === 'profile' && currentUser
      ? currentUser.id : params.get('id') || currentUser?.id;
    if (!requestedPlayerId) {
      $('#profilePageStatus').textContent = 'Sign in with Discord to view your profile, or visit the leaderboard to choose a player.';
      return;
    }
    if (requestedPlayerId !== linkedPlayerId) requestProfileEarly(requestedPlayerId);
    await loadPlayers();
    $('#jumpToPlayer').classList.toggle(
      'hidden',
      !currentUser || currentUser.id !== requestedPlayerId
    );
    await loadProfile(requestedPlayerId);
    if (profileId === requestedPlayerId && !$('#profilePageStatus').textContent) {
      const requestedTab = params.get('tab');
      if (requestedTab) {
        selectProfileTab(requestedTab);
      } else {
        try {
          const savedTab = window.sessionStorage.getItem(`profile-tab:${requestedPlayerId}`);
          if (savedTab) selectProfileTab(savedTab);
        } catch (error) {
          console.warn('Could not restore the profile tab:', error);
        }
      }
    }
  } else {
    const authError = params.get('authError');
    if (authError === 'not-configured') {
      showError('Discord login is not configured on this server yet.');
    } else if (authError === 'discord') {
      showError('Discord login failed. Please try again.');
    }
    await loadPlayers();
    if (params.get('find') === 'me' && rankAvailable) jumpToCurrentPlayer();
  }
}

window.addEventListener('resize', () => {
  if (!isProfilePage) {
    renderPlayers();
  }
});

void initializePage();

function renderPagination(totalPages, totalPlayers) {
  const pagination = $('#pagination');

  if (totalPages <= 1) {
    pagination.innerHTML = '';
    pagination.classList.add('hidden');
    return;
  }

  pagination.classList.remove('hidden');

  const firstPlayer = (currentPage - 1) * PLAYERS_PER_PAGE + 1;
  const lastPlayer = Math.min(currentPage * PLAYERS_PER_PAGE, totalPlayers);
  const middleStart = Math.max(2, Math.min(currentPage - 1, totalPages - 3));
  const middleEnd = Math.min(totalPages - 1, middleStart + 2);
  const pages = [1];
  for (let page = middleStart; page <= middleEnd; page++) pages.push(page);
  if (totalPages > 1) pages.push(totalPages);
  const pageButtons = pages.map((page, index) => `
    ${index > 0 && page - pages[index - 1] > 1 ? '<span class="pagination-ellipsis" aria-hidden="true">…</span>' : ''}
    <button type="button" class="page-button page-index" data-page="${page}"
      aria-label="Page ${page}" ${page === currentPage ? 'aria-current="page"' : ''}>${page}</button>
  `).join('');

  pagination.innerHTML = `
    <div class="pagination-controls">
      <button type="button" class="page-button page-arrow" id="previousPage"
        aria-label="Previous page" ${currentPage === 1 ? 'disabled' : ''}>‹</button>
      ${pageButtons}
      <button type="button" class="page-button page-arrow" id="nextPage"
        aria-label="Next page" ${currentPage === totalPages ? 'disabled' : ''}>›</button>
    </div>
    <form class="page-jump" id="pageJumpForm">
      <label for="pageJumpInput">Page</label>
      <input id="pageJumpInput" type="number" min="1" max="${totalPages}" step="1"
        value="${currentPage}" required>
      <button type="submit" class="page-go">Go</button>
    </form>
    <span class="pagination-summary">Showing ${firstPlayer}–${lastPlayer} of ${totalPlayers}</span>
  `;

  const goToPage = page => {
    currentPage = page;
    renderPlayers();
    pagination.querySelector('[aria-current="page"]')?.focus();
  };

  pagination.querySelectorAll('[data-page]').forEach(button => {
    button.addEventListener('click', () => goToPage(Number(button.dataset.page)));
  });

  $('#previousPage').addEventListener('click', () => {
    if (currentPage > 1) {
      goToPage(currentPage - 1);
    }
  });

  $('#nextPage').addEventListener('click', () => {
    if (currentPage < totalPages) {
      goToPage(currentPage + 1);
    }
  });

  $('#pageJumpForm').addEventListener('submit', event => {
    event.preventDefault();
    const input = $('#pageJumpInput');
    if (!input.reportValidity()) return;
    goToPage(Number(input.value));
  });
}
