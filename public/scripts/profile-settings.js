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

$('#notificationPreferenceFields').addEventListener('change', async event => {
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
