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

async function initializePage() {
  const params = new URLSearchParams(location.search);
  const linkedPlayerId = params.get('view') !== 'profile' ? params.get('id') : null;
  requestEarly(`${API_BASE}?view=leaderboard`);
  if (linkedPlayerId) requestProfileEarly(linkedPlayerId);
  await initializeAuth();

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
}

void initializePage();
