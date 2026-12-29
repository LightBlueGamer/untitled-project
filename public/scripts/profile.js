let profileId = null;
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

function requestProfileEarly(id) {
  const player = encodeURIComponent(id);
  requestEarly(`${API_BASE}/${player}`, `${API_BASE}/${player}/net-worth`,
    `/api/companions/player/${player}`, `/api/items/player/${player}`);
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

function compareGlobalRank(a, b) {
  return Number(b.prestige ?? 0) - Number(a.prestige ?? 0) ||
    Number(b.level ?? 0) - Number(a.level ?? 0) ||
    Number(b.experience ?? 0) - Number(a.experience ?? 0) ||
    Number(b.balance ?? 0) - Number(a.balance ?? 0) ||
    String(a.id).localeCompare(String(b.id));
}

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

async function loadPlayers(fresh = false) {
  try {
    await fetchPlayers(fresh);
    rankAvailable = true;
  } catch (e) {
    rankAvailable = false;
    $('#profileRank').textContent = `Leaderboard rank unavailable: ${e.message}`;
  }
}
