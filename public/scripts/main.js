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
let boostRequest = 0;
let boostExpiryTimer = null;
let detailSettingsRequest = 0;
let detailSettingsSaving = false;
let teamRequest = 0;
let teamPending = false;
let profileCompanions = null;
let companionRequest = 0;
let profileCompanionSort = { key: '', direction: 'desc' };
let profileCompanionPage = 0;
const profileCompanionPageSize = 12;
let profileCompanionGroup = null;
let profileCompanionInstances = null;
let profileCompanionInstancePage = 0;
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

let PLAYERS_PER_PAGE = 10;

let sortState = {
  key: 'prestige',
  direction: 'desc'
};

const SORT_STORAGE_KEY = 'ledger-sort-preference';
const SORT_KEYS = ['prestige', 'balance'];
const SORT_DIRECTIONS = ['asc', 'desc'];
const SORT_ORDERS = {
  prestige: ['prestige', 'level', 'experience', 'balance'],
  balance: ['balance', 'prestige', 'level', 'experience']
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

function renderPlayers(adjustPageSize = true) {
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

  if (adjustPageSize) {
    fitPageSizeToViewport(filteredPlayers.length);
  }
}

function fitPageSizeToViewport(totalPlayers) {
  const firstRow = $('#playersBody').querySelector('tr');
  if (!firstRow || totalPlayers === 0) {
    return;
  }

  const rowHeight = Math.max(
    ...Array.from($('#playersBody').querySelectorAll('tr'), row =>
      row.getBoundingClientRect().height
    )
  );
  const pagination = $('#pagination');
  const paginationHeight = pagination.classList.contains('hidden')
    ? 0
    : pagination.getBoundingClientRect().height;
  const wrap = document.querySelector('.wrap');
  const bottomPadding = Number.parseFloat(
    getComputedStyle(wrap).paddingBottom
  ) || 0;
  const availableBottom = window.innerHeight - paginationHeight - bottomPadding;
  const availableHeight = Math.max(
    rowHeight,
    availableBottom - firstRow.getBoundingClientRect().top
  );
  const fittedPageSize = Math.min(
    totalPlayers,
    Math.max(1, Math.floor(availableHeight / rowHeight))
  );

  if (fittedPageSize !== PLAYERS_PER_PAGE) {
    PLAYERS_PER_PAGE = fittedPageSize;
    currentPage = Math.min(
      currentPage,
      Math.max(1, Math.ceil(totalPlayers / PLAYERS_PER_PAGE))
    );
    renderPlayers(false);
  }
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

async function loadPlayers(fresh = false) {
  try {
    const r = fresh ? await fetch(API_BASE, { cache: 'no-store' }) : await fetch(API_BASE);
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
    <dl>${stats.map(([label, value, symbol]) => `<div><dt><span class="overview-stat-icon" aria-hidden="true">${esc(symbol)}</span>${esc(label)}</dt><dd>${fmt(value)}</dd></div>`).join('')}</dl>
  </section>`;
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
  $('#profileVoteNext').textContent = next
    ? `Next vote: ${describeStreakReward(next)}. Vote within 24 hours of your last vote to keep the streak.`
    : `Streak beyond ${last}: every vote keeps adding +1% and improving Vote Crate rarity.`;
  const total = Number(votes.totalVotes) || 0;
  const bonus = votes.milestoneReward;
  $('#profileVoteTotal').textContent = `Lifetime votes: ${total.toLocaleString()}`;
  $('#profileVoteMilestones').innerHTML = votes.milestones.map(milestone =>
    `<li class="vote-milestone${milestone.reached ? ' reached' : ''}" tabindex="0" data-tip="${esc(`${milestone.votes} lifetime votes: +${bonus.extraCrates} extra Vote Crate, +${bonus.boostPercent}% boost and +${formatVoteMinutes(bonus.boostMinutes)}`)}">${milestone.reached ? '✓ ' : ''}${esc(milestone.votes)}</li>`
  ).join('');
  section.classList.remove('hidden');
}

function selectProfileTab(tab, focus = false, remember = false) {
  if (!profileTabs.includes(tab) || (tab === 'settings' && currentUser?.id !== profileId)) return;
  const previous = profileTab;
  if (previous === 'companions' && tab !== 'companions') void acknowledgeViewedCompanions();
  profileTab = tab;
  if (remember && profileId) {
    try {
      window.sessionStorage.setItem(`profile-tab:${profileId}`, tab);
    } catch (error) {
      console.warn('Could not remember the profile tab:', error);
    }
  }
  for (const name of profileTabs) {
    const active = name === tab;
    const button = $(`#profileTab-${name}`);
    button.setAttribute('aria-selected', String(active));
    button.tabIndex = active ? 0 : -1;
    $(`#profilePanel-${name}`).classList.toggle('hidden', !active);
  }
  if (focus) $(`#profileTab-${tab}`).focus();
  if (tab === 'companions') renderProfileCompanions();
  if (tab === 'boosts' && profileId) void loadProfileBoosts(profileId);
  if (tab === 'team' && profileId) void loadProfileTeam(profileId);
  if (tab === 'base' && profileId && currentUser?.id === profileId) {
    void window.loadProfileBase?.();
  }
  if (tab === 'settings' && profileId) void loadDetailedOverviewSetting(profileId);
  if (tab === 'skills' && skillFrameProfile !== profileId) {
    const tree = currentUser?.id === profileId
      ? '/skills?embed=1'
      : `/skills?embed=1&player=${encodeURIComponent(profileId)}`;
    $('#profileSkillFrame').src = tree;
    skillFrameProfile = profileId;
  }
  if (previous === 'skills' && tab !== 'skills' && profileId) {
    void loadProfile(profileId, true);
  }
}

async function loadProfile(id, fresh = false) {
  const companionLoad = ++companionRequest;
  profileCompanions = null;
  profileCompanionInstances = null;
  if (profileId !== id) {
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
    profileCompanionPage = 0;
    profileCompanionGroup = null;
    profileCompanionInstancePage = 0;
    updateProfileCompanionSortIndicators();
    $('#profileToolEquipmentStatus').textContent = '';
    selectProfileTab('overview');
  }
  profileId = id;
  $('#profileTab-settings').classList.add('hidden');
  $('#openSkillTree').classList.add('hidden');
  $('#profileCompanions').textContent = 'Loading companions…';
  $('#profileItems').textContent = 'Loading inventory…';
  $('#profileBackpack').textContent = '';
  $('#profileLootboxes').textContent = '';
  $('#profileEquippedTools').textContent = '';
  $('#profileItemBonuses').textContent = '';
  $('#profileSaleStatus').textContent = '';
  $('#profileUseStatus').textContent = '';
  $('#profileBulkSale').classList.add('hidden');
  $('#profileNameForm').classList.add('hidden');
  $('#profileDetailSettings').classList.add('hidden');
  $('#profileRecipePins').classList.add('hidden');
  $('#protectRecipeItems').disabled = true;
  $('#profileNameStatus').textContent = '';
  $('#profileAuctionNotice').classList.add('hidden');
  $('#profileVotes').classList.add('hidden');
  try {
    const url = `${API_BASE}/${encodeURIComponent(id)}`;
    const r = fresh ? await fetch(url, { cache: 'no-store' }) : await fetch(url);
    if (!r.ok) throw new Error(r.status === 404 ? 'Player not found' : `Request failed (${r.status})`);
    const p = await r.json();
    if (profileId !== id || companionLoad !== companionRequest) return;
    $('#profilePageStatus').textContent = '';
    $('#profileContent').classList.remove('hidden');
    $('#profileName').textContent = p.name || 'Unknown adventurer';
    $('#avatar').textContent = (p.name || '?').charAt(0).toUpperCase();
    const avatar = $('#profileAvatar');
    const hasAvatar = Boolean(p.discord?.avatarUrl);
    avatar.classList.toggle('hidden', !hasAvatar);
    $('#avatar').classList.toggle('hidden', hasAvatar);
    if (hasAvatar) avatar.src = p.discord.avatarUrl;
    const username = p.discord?.username || (currentUser?.id === p.id ? currentUser.username : null);
    $('#profileUsername').textContent = username
      ? `@${username}`
      : 'Discord profile unavailable';
    const requiredXP = Number(p.requiredXP) || 0;
    const experience = Number(p.experience) || 0;
    const progress = requiredXP > 0 ? Math.min(100, Math.max(0, experience / requiredXP * 100)) : 0;
    $('#profileProgressLevel').textContent = `Prestige ${Number(p.prestige ?? 0).toLocaleString()} · Level ${Number(p.level ?? 1).toLocaleString()}`;
    $('#profileProgressText').textContent = `${experience.toLocaleString()} / ${requiredXP.toLocaleString()} XP`;
    $('#profileProgressFill').style.width = `${progress}%`;
    $('#profileProgress').setAttribute('aria-valuenow', String(Math.round(progress)));
    const globalRank = [...allPlayers]
      .sort(compareGlobalRank)
      .findIndex(player => String(player.id) === String(p.id)) + 1;

    $('#profileRank').textContent = !rankAvailable ? 'Leaderboard rank unavailable' : globalRank
      ? `Leaderboard rank #${globalRank}`
      : 'Unranked';
    if (profileId !== id) return;
    $('#statGrid').innerHTML = [
      statGroup('Resources', '◆', [
        ['Balance', `$${Number(p.balance ?? 0).toLocaleString()}`, '◈'],
        ['Skill points', p.skillPoints ?? 0, '✦'],
        ['Companion slots', p.companionSlots ?? 1, '♧'],
        ['Tool slots', p.toolSlots ?? 1, '⚒']
      ]),
      statGroup('Message rewards', '✦', [
        ['Experience multiplier', p.profileBonuses ? `${formatProfileMultiplier(p.profileBonuses.messageRewards.experience.multiplier)}× base` : 'Unavailable', '✦'],
        ['Money multiplier', p.profileBonuses ? `${formatProfileMultiplier(p.profileBonuses.messageRewards.balance.multiplier)}× base` : 'Unavailable', '◈'],
        ['Bonus XP', p.profileBonuses ? formatProfileRange(p.profileBonuses.messageRewards.experience.additiveBonus, '+') : 'Unavailable', '✧'],
        ['Bonus money', p.profileBonuses ? formatProfileRange(p.profileBonuses.messageRewards.balance.additiveBonus, '+$') : 'Unavailable', '♛']
      ]),
      statGroup('Companion bonuses', '✧', [
        ['Prestige appearance multiplier', `${Number(p.prestigeCompanionSpawnMultiplier ?? 1).toLocaleString()}×`, '♧'],
        ['Prestige rarity multiplier', `${Number(p.prestigeCompanionRarityMultiplier ?? 1).toLocaleString()}×`, '◇']
      ]),
      statGroup('Scavenging bonuses', '⌕', [
        ['Scavenge item bonus', `${Number(p.scavengeWeightMultiplier ?? 1).toLocaleString()}×`, '⌕'],
        ['Rare-find bonus', `${Number(p.scavengeRarityMultiplier ?? 1).toLocaleString()}×`, '◇'],
        ['Extra item chance', `${Math.round(Number(p.scavengeExtraFindChance ?? 0) * 100)}%`, '✚']
      ])
    ].join('');
    renderProfileVotes(p.votes);
    const ownProfile = currentUser?.id === p.id;
    $('#profileBaseControls').classList.toggle('hidden', !ownProfile);
    $('#profileBasePrivate').classList.toggle('hidden', ownProfile);
    if (ownProfile) {
      $('#profileTab-settings').classList.remove('hidden');
      $('#profileNameInput').value = p.name || '';
      $('#profileNameForm').classList.remove('hidden');
      $('#profileDetailSettings').classList.remove('hidden');
      void loadProfileAuctionNotifications(id);
    }
    $('#openSkillTree').href = ownProfile ? '/skills' : `/skills?player=${encodeURIComponent(p.id)}`;
    $('#openSkillTree').textContent = ownProfile ? 'Open skill tree' : 'View skill tree';
    $('#openSkillTree').classList.remove('hidden');
    await loadProfileCompanions(id, companionLoad);
    if (profileId !== id || companionLoad !== companionRequest) return;
    await loadProfileItems(id);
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

async function loadProfileItems(id) {
  try {
    const response = await fetch(`/api/items/player/${encodeURIComponent(id)}`, { cache: 'no-store' });
    if (!response.ok) throw new Error(`Request failed (${response.status})`);
    const data = await response.json();
    if (profileId !== id) return;
    const ownProfile = currentUser?.id === id;
    let pins = null;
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
        if (profileId !== id) return;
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
        if (profileId !== id) return;
        pins = null;
        $('#profileRecipePinsStatus').textContent = `Could not load pinned recipes. Selling is unavailable. ${error.message}`;
        $('#protectRecipeItemsStatus').textContent = `Could not load setting. ${error.message}`;
      }
    }
    const ingredients = new Set(pins?.recipes.flatMap(recipe => (recipe.ingredients ?? []).map(ingredient => ingredient.key)) ?? []);
    const saleSettingsKnown = pins && (!pins.protectItems || pins.recipes.every(recipe => Array.isArray(recipe.ingredients)));
    $('#profileBackpack').textContent = `${data.backpack.name}: ${data.backpack.used}/${data.backpack.capacity} slots used`;
    $('#profileLootboxes').textContent = `Lootboxes: ${data.lootboxes.boxes} · Unused lootbox boosts: ${data.lootboxes.boosts}`;
    $('#profileEquippedTools').textContent = `Equipped tools (${data.equippedTools.length}/${data.toolSlots}): ${data.equippedTools.map(tool => tool.name).join(', ') || 'None'}`;
    $('#profileItemBonuses').textContent = 'See the Boosts tab for active temporary effects.';
    $('#profileBulkSale').classList.add('hidden');
    $('#profileItems').innerHTML = data.items.length
      ? `<ul class="profile-collection-list">${data.items.map(item => {
        const name = esc(item.name);
        const rarity = String(item.rarity ?? '').toLowerCase();
        const equipped = data.equippedTools.some(tool => tool.key === item.key);
        const equipmentButton = currentUser?.id === id && item.category === 'Tool'
          ? equipmentControl('tool', item.key, item.name, equipped)
          : '';
        const ingredient = ingredients.has(item.key);
        const sellable = ownProfile && saleSettingsKnown && !(pins.protectItems && ingredient) && Number.isSafeInteger(item.price) && item.price > 0;
        const sellForm = sellable
          ? `<form class="profile-sell-form" data-item="${esc(item.key)}" data-price="${esc(item.price)}">
              <label>Quantity <input type="number" name="quantity" min="1" max="${esc(item.quantity)}" step="1" value="1" required></label>
              <button type="submit" class="btn">Sell for $${item.price.toLocaleString()} each</button>
            </form>`
          : '';
        const useButton = currentUser?.id === id && item.usable
          ? `<button type="button" class="btn secondary-btn profile-use-button" data-use-item="${esc(item.key)}">Use ${name}</button>`
          : '';
        return `<li class="profile-collection-card${sellable ? ' profile-sale-card' : ''} rarity-${/^(common|uncommon|rare|epic|legendary|mythic|eternal)$/.test(rarity) ? rarity : 'retired'}">
          ${sellable ? `<button type="button" class="profile-sale-select-button" aria-label="Select ${name} for sale" aria-pressed="false" aria-keyshortcuts="Control+A Meta+A"></button>` : ''}
          <a class="profile-collection-name" href="/item?key=${encodeURIComponent(item.key)}">${name}</a>
          ${ingredient ? '<span title="Needed for a pinned recipe" aria-label="Needed for a pinned recipe">⭐</span>' : ''}
          <span class="profile-collection-kind">${esc(item.category ?? 'Unknown')}</span>
          <span class="profile-collection-count">${fmt(item.quantity)} owned${equipped ? ' · Equipped' : ''}</span>
          ${item.effect ? `<p class="profile-collection-effect">${esc(item.effect)}</p>` : ''}
          ${equipmentButton}
          ${useButton}
          ${sellForm}
        </li>`;
      }).join('')}</ul>`
      : '<p>No items yet. Use <code>/scavenge</code> to find some.</p>';
  } catch (error) {
    if (profileId === id) $('#profileItems').textContent = `Could not load item inventory. ${error.message}`;
  }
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
    .map(button => button.closest('.profile-sale-card').querySelector('.profile-sell-form'));
}

function updateSaleSelection() {
  const forms = selectedSaleForms();
  const button = $('#sellSelectedItems');
  $('#profileBulkSale').classList.toggle('hidden', forms.length === 0);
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
      message = `Used ${data.item}: ${data.effect} for ${data.durationMinutes} minutes. See Boosts for active effects.`;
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
    maximum: Number(form.elements.quantity.max) }));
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
        body: JSON.stringify({ items: selections.map(({ item, quantity }) => ({ item, quantity })) }),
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
  const amount = Number(bonus.multiplier).toLocaleString(undefined, { maximumFractionDigits: 4 });
  switch (bonus.type) {
    case 'scavengeRarity': return ['Rare finds', '◇', `${amount}× weight for Rare-or-better scavenged items.`];
    case 'extraFindChance': return ['Extra find', '✚', `Adds ${Number(bonus.multiplier * 100).toLocaleString(undefined, { maximumFractionDigits: 2 })} percentage points to the extra-item chance (total capped at 75%).`];
    case 'lootboxDrop': return ['Lootbox hunter', '▣', `${amount}× message lootbox drop chance, capped at 100%.`];
    case 'lootboxRarity': return ['Lootbox fortune', '◇', `${amount}× higher-rarity weighting per tier for lootboxes, not a guaranteed rarity.`];
    case 'lootboxReward': return ['Reward rarity', '✦', `${amount}× higher-rarity weighting per tier for lootbox items and companions, not a guaranteed rarity.`];
    case 'lootboxFind': return ['Treasure recovery', '◆', `${amount}× item and companion reward weights relative to boosts when opening lootboxes.`];
    default: return ['Unknown boost', '?', `Effect details unavailable for ${bonus.type}; stored value ${amount}.`];
  }
}

function formatProfileMultiplier(value) {
  return Number(value).toLocaleString(undefined, { maximumFractionDigits: 6 });
}

function formatProfileRange(range, prefix = '') {
  const display = value => `${prefix}${Number(value).toLocaleString()}`;
  return range.min === range.max ? display(range.min) : `${display(range.min)}–${display(range.max)}`;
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
      const expiry = new Date(bonus.expiresAt);
      const expiresAt = Number.isFinite(expiry.getTime()) ? expiry.toLocaleString() : 'Expiry unavailable';
      return `<li class="boost-card"><span class="boost-icon" aria-hidden="true">${icon}</span>
        <div><h4>${esc(name)}</h4><p>${esc(description)}</p><span class="boost-expiry">${esc(expiresAt === 'Expiry unavailable' ? expiresAt : `Expires ${expiresAt}`)}</span></div></li>`;
    }).join('')}</ul>`
    : '<p class="boost-empty">No temporary boosts are active. Use a consumable or activate a lootbox boost to get started.</p>';
  const section = (title, entries, icon, empty) => `<section class="boost-section"><h4>${esc(title)}</h4>${
    entries.length ? `<ul class="boost-list">${entries.map(entry => `<li class="boost-card"><span class="boost-icon" aria-hidden="true">${icon}</span>
      <div><h4>${esc(entry.name)}</h4><p>${esc(entry.description)}</p></div></li>`).join('')}</ul>` : `<p class="boost-empty">${esc(empty)}</p>`}</section>`;
  $('#profileBoosts').innerHTML = `<section class="boost-section"><h4>Temporary boosts</h4>${temporary}</section>
    ${section('Prestige bonuses', permanent.prestige, '♛', 'No prestige bonuses yet.')}
    ${section('Unlocked skills', permanent.skills, '✦', 'No skills unlocked.')}
    ${section('Equipped companions', permanent.companions, '♧', 'No companions equipped.')}
    ${section('Equipped tools', permanent.tools, '⚒', 'No tools equipped.')}`;
  window.clearTimeout(boostExpiryTimer);
  const expiries = active.map(bonus => Date.parse(bonus.expiresAt)).filter(Number.isFinite);
  if (expiries.length) {
    const delay = Math.min(2147483647, Math.max(1, Math.min(...expiries) - now + 1));
    boostExpiryTimer = window.setTimeout(() => renderProfileBoosts(bonuses, permanent), delay);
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
    if (profileId === id && request === boostRequest) renderProfileBoosts(data.bonuses, { ...permanent, tools: data.equippedTools });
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
  salePending = true;
  form.querySelector('button').disabled = true;
  $('#profileSaleStatus').textContent = 'Selling item…';
  try {
    let message;
    try {
      const response = await fetch('/api/items/sell', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ item: form.dataset.item, quantity }),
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
    const response = await fetch(`/api/companions/player/${encodeURIComponent(id)}`, { cache: 'no-store' });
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

function renderProfileCompanions() {
  if (!profileCompanions) return;
  if (profileCompanionGroup) {
    renderProfileCompanionInstances();
    return;
  }
  const query = $('#profileCompanionSearch').value.trim().toLowerCase();
  const stat = profileCompanionSort.key;
  const direction = profileCompanionSort.direction === 'asc' ? 1 : -1;
  const companions = profileCompanions.filter(companion =>
    (companion.name ?? `${companion.key} (retired)`).toLowerCase().includes(query));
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
  $('#profileCompanions').innerHTML = companions.length
      ? `<ul class="profile-collection-list profile-companion-list">${page.map(companion => {
        const name = esc(companion.name ?? `${companion.key} (retired)`);
        const label = `<button type="button" class="profile-collection-name profile-companion-open"
          data-companion-group="${esc(companion.key)}" aria-label="View ${name} companions" title="${name}">${name}</button>`;
        const rarity = String(companion.rarity ?? '').toLowerCase();
        const isNew = currentUser?.id === profileId && companion.newCount > 0;
        return `<li class="profile-collection-card profile-companion-summary${companion.imageUrl ? ' has-image' : ''} rarity-${/^(common|uncommon|rare|epic|legendary|mythic|eternal)$/.test(rarity) ? rarity : 'retired'}${isNew ? ' companion-new' : ''}">
          ${companionPortrait(companion.imageUrl)}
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
      : profileCompanions.length ? '<p>No companions match your search.</p>' : '<p>No companions yet.</p>';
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
    const left = a.stats?.[stat];
    const right = b.stats?.[stat];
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
  $('#profileCompanions').innerHTML = `<div class="profile-companion-detail-heading">
    <button type="button" class="btn secondary-btn" data-companion-back>Back to collection</button>
    <h4>${esc(group?.name ?? `${profileCompanionGroup} (retired)`)} · ${fmt(copies.length)} owned</h4></div>
    <ul class="profile-collection-list profile-companion-list">${page.map(copy => {
      const rarity = String(copy.rarity ?? '').toLowerCase();
      const name = copy.name ?? `${copy.key} (retired)`;
      const isNew = currentUser?.id === profileId && copy.isNew;
      return `<li class="profile-collection-card rarity-${/^(common|uncommon|rare|epic|legendary|mythic|eternal)$/.test(rarity) ? rarity : 'retired'}${copy.equipped ? ' companion-equipped' : ''}${copy.teamSlot ? ' companion-on-team' : ''}${isNew ? ' companion-new' : ''}">
        ${companionPortrait(copy.imageUrl)}
        <div class="profile-companion-card-heading">
        <span class="profile-collection-name">${esc(name)} #${esc(copy.id)}</span>
        ${copy.equipped || copy.teamSlot || isNew || copy.inBase ? `<div class="profile-companion-badges">
          ${isNew ? '<span class="companion-new-badge">New</span>' : ''}
          ${copy.inBase ? '<span class="companion-base-badge">In base</span>' : ''}
          ${copy.equipped ? '<span class="companion-equipped-badge">Equipped</span>' : ''}
          ${copy.teamSlot ? `<span class="companion-team-badge">Team slot ${esc(copy.teamSlot)}</span>` : ''}
        </div>` : ''}
        </div>
        <span class="profile-collection-kind">${esc(copy.gender === 'M' ? 'Male' : 'Female')}${copy.nickname && copy.speciesName ? ` · ${esc(copy.speciesName)}` : ''}</span>
        <p class="profile-collection-effect"><strong>Stats:</strong> ${formatCompanionStats(copy.stats)}</p>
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
    button.setAttribute('aria-pressed', String(active));
    const direction = profileCompanionSort.direction === 'desc' ? 'descending' : 'ascending';
    button.setAttribute('aria-label', `Sort by ${button.dataset.sort === 'DMG' ? 'Damage'
      : button.dataset.sort === 'DEF' ? 'Defense' : button.dataset.sort === 'SPD' ? 'Speed'
        : button.dataset.sort === 'CRIT' ? 'Crit' : 'HP'}${active ? `, ${direction}` : ''}`);
    button.querySelector('.sort-arrow').textContent = active
      ? profileCompanionSort.direction === 'desc' ? '▼' : '▲' : '↕';
  });
}

function formatCompanionStats(stats) {
  return stats ? Object.entries(stats).map(([name, value]) => `${esc(name)} ${esc(value)}`).join(' · ') : 'Unavailable';
}

function companionPortrait(url) {
  return url ? `<img class="companion-card-image" src="${esc(url)}" alt="" loading="lazy">` : '';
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
    const members = data.members.map(member => {
      const name = esc(member.name ?? `${member.key} (retired)`);
      const rarity = String(member.rarity ?? '').toLowerCase();
      const label = member.name ? `<a class="profile-collection-name" href="/companion?key=${encodeURIComponent(member.key)}">${name}</a>` : `<span class="profile-collection-name">${name}</span>`;
      const stats = formatCompanionStats(member.stats);
      return `<li class="profile-collection-card rarity-${/^(common|uncommon|rare|epic|legendary|mythic|eternal)$/.test(rarity) ? rarity : 'retired'}">
        ${companionPortrait(member.imageUrl)}
        ${label}<span class="profile-collection-kind">${esc(member.rarity ?? 'Retired')} · Slot ${member.slot}</span>
        <p class="profile-collection-effect">${stats}</p>
        ${own ? `<button type="button" class="btn secondary-btn" data-team-remove="${member.slot}" data-team-key="${esc(member.key)}">Remove from team</button>` : ''}
      </li>`;
    }).join('');
    const add = own ? `<div class="profile-team-add">
      <label for="profileTeamChoice">Add a companion</label>
      <select id="profileTeamChoice" ${!available.length || data.members.length >= data.capacity ? 'disabled' : ''}>
        ${available.length ? available.map(companion => `<option value="${esc(companion.key)}">${esc(companion.name ?? `${companion.key} (retired)`)} (${fmt(companion.quantity - (counts.get(companion.key) ?? 0))} available)</option>`).join('') : '<option value="">No available companions</option>'}
      </select>
      <button type="button" class="btn" data-team-add ${!available.length || data.members.length >= data.capacity ? 'disabled' : ''}>Add to team</button>
      <p class="profile-settings-hint">Companions assigned to your team cannot be traded. Choose a specific copy from the Companions tab.</p>
    </div>` : '';
    $('#profileTeamContent').innerHTML = `<p>${data.members.length}/${data.capacity} companions</p>
      ${members ? `<ol class="profile-collection-list">${members}</ol>` : '<p>No companions on this team yet.</p>'}${add}`;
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

  $('#profileItems').addEventListener('submit', sellProfileItem);
  $('#profileItems').addEventListener('click', toggleSaleSelection);
  $('#profileItems').addEventListener('input', event => {
    if (event.target.matches('.profile-sell-form input[name="quantity"]')) updateSaleSelection();
  });
  $('#profileItems').addEventListener('click', changeProfileEquipment);
  $('#profileItems').addEventListener('click', useProfileItem);
  $('#sellSelectedItems').addEventListener('click', sellSelectedProfileItems);
  document.addEventListener('keydown', selectAllSaleItems);
  $('#profileCompanions').addEventListener('click', changeProfileEquipment);
  $('#profileCompanions').addEventListener('click', changeProfileTeam);
  $('#profileCompanions').addEventListener('click', sendProfileCompanionToBase);
  $('#profileCompanions').addEventListener('submit', renameProfileCompanion);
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
  $('#refreshProfileTeam').addEventListener('click', () => {
    if (profileId) void loadProfileTeam(profileId);
  });
  $('#profileCompanionEquipmentConfirm').addEventListener('click', changeProfileEquipment);
  $('#profileToolEquipmentConfirm').addEventListener('click', changeProfileEquipment);
  $('#refreshProfileBoosts').addEventListener('click', () => {
    if (profileId) void loadProfileBoosts(profileId);
  });
  $('#profileNameForm').addEventListener('submit', saveProfileName);
  $('#detailedOverview').addEventListener('change', saveDetailedOverviewSetting);
  for (const [index, tab] of profileTabs.entries()) {
    $(`#profileTab-${tab}`).addEventListener('click', () => selectProfileTab(tab, false, true));
    $(`#profileTab-${tab}`).addEventListener('keydown', event => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      const available = profileTabs.filter(name => name !== 'settings' || currentUser?.id === profileId);
      const currentIndex = available.indexOf(profileTabs[index]);
      const nextIndex = event.key === 'Home' ? 0 : event.key === 'End' ? available.length - 1
        : (currentIndex + (event.key === 'ArrowRight' ? 1 : -1) + available.length) % available.length;
      selectProfileTab(available[nextIndex], true, true);
    });
  }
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
  await initializeAuth();

  const params = new URLSearchParams(location.search);
  if (isProfilePage) {
    const requestedPlayerId = params.get('view') === 'profile' && currentUser
      ? currentUser.id : params.get('id') || currentUser?.id;
    if (!requestedPlayerId) {
      $('#profilePageStatus').textContent = 'Sign in with Discord to view your profile, or visit the leaderboard to choose a player.';
      return;
    }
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
