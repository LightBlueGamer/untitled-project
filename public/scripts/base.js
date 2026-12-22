const baseStatus = document.querySelector('#baseStatus');
const baseBuildingsNode = document.querySelector('#baseBuildings');
const baseHatcheryNode = document.querySelector('#baseHatchery');
const baseFarmNode = document.querySelector('#baseFarm');
const baseForms = [
  { form: document.querySelector('#baseDepositMoney'), direction: 'deposit', kind: 'money' },
  { form: document.querySelector('#baseWithdrawMoney'), direction: 'withdraw', kind: 'money' },
  { form: document.querySelector('#baseDeposit'), direction: 'deposit', kind: 'item' },
  { form: document.querySelector('#baseWithdraw'), direction: 'withdraw', kind: 'item' },
  { form: document.querySelector('#baseWithdrawCompanion'), direction: 'withdraw', kind: 'companion' },
];
let baseLoaded = false;
let baseState = null;
let baseTransferPending = false;
let baseBuildingTimer;
let baseCountdownTimer;
let baseClockOffset = 0;

function baseEscape(value) {
  return String(value).replace(/[&<>"']/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[character]);
}

function baseCountdown(readyAt, kind) {
  const deadline = Date.parse(readyAt);
  if (!Number.isFinite(deadline)) return kind === 'breeding' ? 'time unavailable' : 'Timer unavailable';
  const seconds = Math.max(0, Math.ceil((deadline - (Date.now() + baseClockOffset)) / 1000));
  if (!seconds) return kind === 'building' ? 'Finishing…' : kind === 'breeding' ? 'in progress…' : kind === 'farm' ? 'Ready to harvest' : kind === 'rest' ? 'Ready' : 'Hatching…';
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor(seconds % 86400 / 3600);
  const minutes = Math.floor(seconds % 3600 / 60);
  const remaining = `${hours}h ${minutes}m ${seconds % 60}s`;
  return kind === 'breeding' ? `in ${days ? `${days}d ` : ''}${remaining}` : `${days ? `${days}d ` : ''}${remaining} remaining`;
}

function updateBaseCountdowns() {
  [baseBuildingsNode, baseHatcheryNode, baseFarmNode].forEach(container => {
    container?.querySelectorAll('[data-base-countdown]').forEach(node => {
      node.textContent = baseCountdown(node.dataset.readyAt, node.dataset.baseCountdown);
    });
  });
}

function renderBaseBuildings() {
  if (!baseBuildingsNode || !baseState) return;
  const { buildings, buildingOptions, base } = baseState;
  const occupied = new Set(buildings.map(building => building.kind));
  baseBuildingsNode.innerHTML = [1, 2, 3].map(slot => {
    const building = buildings.find(entry => entry.slot === slot);
    if (building) {
      const option = buildingOptions[building.kind];
      const status = building.complete ? 'Ready' : `Under construction · <span data-base-countdown="building" data-ready-at="${baseEscape(building.readyAt)}" aria-live="off">${baseEscape(baseCountdown(building.readyAt, 'building'))}</span>`;
      return `<article class="base-building-slot"><span class="eyebrow">Plot ${slot}</span><h5>${baseEscape(option.name)}</h5>
        <p>${baseEscape(option.description)}</p><p class="base-building-status">${status}</p>
        <button type="button" class="btn secondary-btn" data-base-building-action="demolish" data-slot="${slot}" data-kind="${baseEscape(building.kind)}" ${baseTransferPending ? 'disabled' : ''}>${building.complete ? 'Demolish' : 'Cancel construction'}</button></article>`;
    }
    const options = Object.entries(buildingOptions).filter(([kind]) => !occupied.has(kind));
    return `<article class="base-building-slot"><span class="eyebrow">Plot ${slot}</span><h5>Empty plot</h5>
      <label>Choose a building <select id="baseBuildingChoice-${slot}" class="search" aria-label="Building for plot ${slot}">
      ${options.map(([kind, option]) => `<option value="${baseEscape(kind)}">${baseEscape(option.name)} · $${option.cost.toLocaleString()} · ${option.minutes} min — ${baseEscape(option.description)}</option>`).join('')}</select></label>
      <p>Costs are paid from your base vault. No refund on demolition.</p>
      <button type="button" class="btn" data-base-building-action="build" data-slot="${slot}" ${baseTransferPending || !options.length ? 'disabled' : ''}>Start construction</button>
      <span class="base-building-balance">Available: $${base.money.toLocaleString()}</span></article>`;
  }).join('');
}

function baseGrowthTime(minutes) {
  return minutes >= 60 ? `${minutes / 60}h` : `${minutes}m`;
}

function renderBaseFarm() {
  if (!baseFarmNode || !baseState?.farm) return;
  const active = baseState.buildings.some(building => building.kind === 'farm' && building.complete);
  baseFarmNode.classList.toggle('hidden', !active);
  if (!active) return;
  const { farm } = baseState;
  const chosen = document.querySelector('#baseFarmSeed')?.value;
  const disabled = baseTransferPending ? 'disabled' : '';
  const now = Date.now() + baseClockOffset;
  const ready = farm.fields.some(field => Date.parse(field.readyAt) <= now);
  const free = farm.fields.length < farm.fieldCount;
  baseFarmNode.innerHTML = `<div class="base-card-heading"><span class="base-card-icon" aria-hidden="true">❦</span>
    <div><h4>Farm</h4><p>Buy seeds from your base vault and grow Companion Feed. Each breeding attempt uses ${baseEscape(farm.feedPerAttempt)} feed. Rarer seeds cost more and take longer, but yield much more.</p></div></div>
    <div class="base-hatchery-pair"><strong>Companion Feed: ${farm.feed.toLocaleString()}</strong>
      <label>Seed <select class="search" id="baseFarmSeed">${Object.entries(farm.seeds).map(([key, seed]) =>
        `<option value="${baseEscape(key)}" ${key === chosen ? 'selected' : ''}>${baseEscape(seed.name)} · $${seed.cost.toLocaleString()} · ${baseGrowthTime(seed.minutes)} · ${seed.minFeed}–${seed.maxFeed} feed</option>`).join('')}</select></label>
      <button type="button" class="btn" data-farm-action="plant" ${disabled || !free ? 'disabled' : ''}>Plant seed</button>
      <button type="button" class="btn secondary-btn" data-farm-action="harvest" ${disabled || !ready ? 'disabled' : ''}>Harvest ready crops</button></div>
    <div class="base-hatchery-eggs"><strong>Fields · ${farm.fields.length}/${farm.fieldCount}</strong>
      ${farm.fields.length ? farm.fields.map(field => `<p>Field ${field.field} · ${baseEscape(field.name)} · <span data-base-countdown="farm" data-ready-at="${baseEscape(field.readyAt)}" aria-live="off">${baseEscape(Date.parse(field.readyAt) <= now ? 'Ready to harvest' : baseCountdown(field.readyAt, 'egg'))}</span></p>`).join('') : '<p>Nothing planted yet.</p>'}</div>`;
}

function describeBaseCompanion(copy) {
  return `${copy.name} · #${copy.id} · ${Object.entries(copy.potential).map(([name, value]) => `${name} ${value}`).join(', ')}`;
}

function restingMinutes(copy) {
  const remaining = Date.parse(copy.breedReadyAt) - (Date.now() + baseClockOffset);
  return Number.isFinite(remaining) && remaining > 0 ? Math.ceil(remaining / 60000) : 0;
}

function renderBaseHatchery() {
  if (!baseHatcheryNode || !baseState?.breeding) return;
  const active = baseState.buildings.some(building => building.kind === 'hatchery' && building.complete);
  baseHatcheryNode.classList.toggle('hidden', !active);
  if (!active) return;
  const { eggs, feedPerAttempt, cooldownMinutes } = baseState.breeding;
  const hatchItems = baseState.breeding.hatchItems ?? [];
  const companions = baseState.base.companions;
  const feed = baseState.farm?.feed ?? 0;
  const chosenMale = document.querySelector('#baseBreedingMale')?.value;
  const chosenFemale = document.querySelector('#baseBreedingFemale')?.value;
  const totalPotential = copy => Object.values(copy.potential).reduce((total, value) => total + value, 0);
  const choice = (gender, selected) => companions.filter(copy => copy.gender === gender)
    .sort((a, b) => totalPotential(b) - totalPotential(a)).map(copy => {
    const rest = restingMinutes(copy);
    const note = copy.pregnant ? ' — pregnant' : rest ? ` — resting ${rest}m` : '';
    return `<option value="${baseEscape(copy.id)}" ${copy.id === selected ? 'selected' : ''} ${copy.pregnant || rest ? 'disabled' : ''}>${baseEscape(describeBaseCompanion(copy) + note)}</option>`;
  }).join('');
  const disabled = baseTransferPending ? 'disabled' : '';
  const parentName = parent => parent ? (parent.name ? `${parent.name} #${parent.id}` : `#${parent.id}`) : 'Unknown';
  baseHatcheryNode.innerHTML = `<div class="base-card-heading"><span class="base-card-icon" aria-hidden="true">♧</span>
    <div><h4>Hatchery</h4><p>Choose a male and female of the same species and attempt to breed them. Parents are listed by total potential, highest first. Each attempt costs ${baseEscape(feedPerAttempt)} Companion Feed, and both companions rest for ${baseEscape(cooldownMinutes)} minutes afterwards. A successful attempt makes the female pregnant until her egg hatches.</p></div></div>
    <div class="base-hatchery-pair"><strong>Companion Feed: ${feed.toLocaleString()}</strong>
      <div class="base-hatchery-choices"><label>Male <select class="search" id="baseBreedingMale"><option value="">Select male</option>${choice('M', chosenMale)}</select></label>
      <label>Female <select class="search" id="baseBreedingFemale"><option value="">Select female</option>${choice('F', chosenFemale)}</select></label></div>
      <button type="button" class="btn" data-breeding-action="breed" ${disabled || eggs.length >= 2 || feed < feedPerAttempt ? 'disabled' : ''}>Attempt breeding</button>
      ${eggs.length >= 2 ? '<p>Your hatchery already holds two eggs.</p>' : feed < feedPerAttempt ? '<p>You need more Companion Feed. Grow some on a farm.</p>' : ''}</div>
    <div class="base-hatchery-eggs"><strong>Eggs · ${eggs.length}/2</strong>
      ${eggs.length ? eggs.map(egg => `<p>${baseEscape(egg.name)} · Parents: ${baseEscape(parentName(egg.father))} &amp; ${baseEscape(parentName(egg.mother))} · ${new Date(egg.readyAt).getTime() <= Date.now() + baseClockOffset
        && companions.length >= baseState.limits.companions ? 'Ready — waiting for companion space'
        : `<span data-base-countdown="egg" data-ready-at="${baseEscape(egg.readyAt)}" aria-live="off">${baseEscape(baseCountdown(egg.readyAt, 'egg'))}</span>`}</p>
        ${Date.parse(egg.readyAt) > Date.now() + baseClockOffset && hatchItems.length
          ? `<label>Hatch Crystal <select class="search" id="baseEggItem-${baseEscape(egg.id)}" ${disabled}>${hatchItems.map(item =>
            `<option value="${baseEscape(item.key)}">${baseEscape(item.name)} · -${item.minutes}m · ${item.quantity} owned</option>`).join('')}</select></label>
            <button type="button" class="btn secondary-btn" data-breeding-action="accelerate" data-egg-id="${baseEscape(egg.id)}" ${disabled}>Use on ${baseEscape(egg.name)}</button>` : ''}`).join('') : '<p>No eggs yet.</p>'}
      <button type="button" class="btn secondary-btn" data-breeding-action="refresh" ${disabled}>Refresh hatchery</button></div>
    <div class="base-hatchery-eggs"><strong>Companions in your base</strong>
      ${companions.length ? `<ul class="base-family-list">${companions.map(copy => `<li><button type="button" class="btn secondary-btn" data-family-companion="${baseEscape(copy.id)}">${baseEscape(copy.name)} #${baseEscape(copy.id)} · ${copy.gender === 'M' ? 'Male' : 'Female'}${copy.pregnant ? ' · Pregnant' : ''}</button></li>`).join('')}</ul>
      <div id="baseFamily" class="companion-family" aria-live="polite"></div>` : '<p>No companions are stored in your base.</p>'}</div>`;
}

function familyLink(member, label) {
  if (!member) return `<span>${baseEscape(label)}: unknown</span>`;
  return `<button type="button" class="btn secondary-btn" data-family-companion="${baseEscape(member.id)}">${baseEscape(label)}: ${baseEscape(member.name)} #${baseEscape(member.id)}</button>`;
}

window.showCompanionFamily = async (id, container) => {
  container.textContent = 'Loading family…';
  try {
    const response = await fetch(`/api/companions/instances/${encodeURIComponent(id)}/family`, { cache: 'no-store' });
    const family = await response.json();
    if (!response.ok) throw new Error(family.error || `Request failed (${response.status})`);
    const { companion } = family;
    const parent = (member, knownId, label) => member ? familyLink(member, label)
      : `<span>${baseEscape(label)}: ${knownId ? `#${baseEscape(knownId)} (no longer available)` : 'unknown'}</span>`;
    container.innerHTML = `<div class="companion-family-card"><strong>${baseEscape(companion.name)} #${baseEscape(companion.id)}${companion.pregnant ? ' · Pregnant' : ''}</strong>
      <div class="companion-family-links">${parent(family.father, family.fatherId, 'Father')}${parent(family.mother, family.motherId, 'Mother')}</div>
      <strong>Children · ${family.children.length}</strong>
      ${family.children.length ? `<div class="companion-family-links">${family.children.map(child => familyLink(child, child.gender === 'M' ? 'Son' : 'Daughter')).join('')}</div>` : '<p>No children yet.</p>'}</div>`;
  } catch (error) {
    container.textContent = `Could not load family. ${error.message}`;
  }
};

window.handleCompanionFamilyClick = (event, scope) => {
  const button = event.target.closest('button[data-family-companion]');
  if (!button) return;
  const target = button.closest('.companion-family') ?? button.closest(scope)?.querySelector('.companion-family');
  if (target) void window.showCompanionFamily(button.dataset.familyCompanion, target);
};

baseHatcheryNode?.addEventListener('click', event => window.handleCompanionFamilyClick(event, '.base-hatchery'));

function scheduleBaseCompletion() {
  window.clearTimeout(baseBuildingTimer);
  window.clearInterval(baseCountdownTimer);
  const times = baseState.buildings.filter(building => !building.complete).map(building => new Date(building.readyAt).getTime());
  times.push(...baseState.base.companions.map(copy => Date.parse(copy.breedReadyAt)).filter(time => time > Date.now() + baseClockOffset));
  if (baseState.farm) times.push(...baseState.farm.fields.map(field => Date.parse(field.readyAt)).filter(time => time > Date.now() + baseClockOffset));
  if (baseState.breeding) times.push(...baseState.breeding.eggs.map(egg => new Date(egg.readyAt).getTime())
    .filter(time => time > Date.now() + baseClockOffset || baseState.base.companions.length < baseState.limits.companions));
  const validTimes = times.filter(Number.isFinite);
  if (!validTimes.length) return;
  baseCountdownTimer = window.setInterval(updateBaseCountdowns, 1000);
  const wait = Math.max(1000, Math.min(...validTimes) - (Date.now() + baseClockOffset) + 1000);
  const refresh = () => {
    if (baseTransferPending) {
      baseBuildingTimer = window.setTimeout(refresh, 1000);
      return;
    }
    if (document.querySelector('#profilePanel-base').classList.contains('hidden')) {
      window.clearInterval(baseCountdownTimer);
      return;
    }
    void window.loadProfileBase();
  };
  baseBuildingTimer = window.setTimeout(refresh, Math.min(wait, 2147483647));
}

async function baseRequest(url, options) {
  const response = await fetch(url, { cache: 'no-store', ...options });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || `Request failed (${response.status})`);
  return result;
}

function populateBaseSelect(form, entries, kind) {
  const select = form.elements.asset;
  select.replaceChildren();
  entries.forEach(entry => {
    const option = document.createElement('option');
    option.value = String(kind === 'item' ? entry.key : entry.id);
    const description = kind === 'item'
      ? `${entry.name} (${entry.quantity.toLocaleString()})`
      : `${entry.name} · #${entry.id} · ${entry.gender} · ${Object.entries(entry.potential).map(([name, value]) => `${name} ${value}`).join(', ')}`;
    option.textContent = description;
    option.dataset.quantity = String(kind === 'item' ? entry.quantity : 1);
    select.append(option);
  });
  if (!entries.length) {
    const option = document.createElement('option');
    option.value = '';
    option.textContent = 'Nothing available';
    select.append(option);
  }
}

function updateBaseButtons() {
  baseForms.forEach(({ form, direction, kind }) => {
    if (!form) return;
    const inventory = direction === 'deposit' ? baseState?.player : baseState?.base;
    const available = kind === 'money' ? inventory?.money > 0 : Boolean(form.elements.asset.value);
    form.querySelector('button').disabled = baseTransferPending || !inventory || !available;
  });
}

async function refreshBase() {
  baseState = await baseRequest('/api/base');
  const serverNow = Date.parse(baseState.serverNow);
  if (!Number.isFinite(serverNow)) throw new Error('Base timer could not be synchronized.');
  baseClockOffset = serverNow - Date.now();
  const { base, player, limits } = baseState;
  document.querySelector('#baseMoneyCapacity').textContent = `$${base.money.toLocaleString()} / $${limits.money.toLocaleString()}`;
  document.querySelector('#baseItemCapacity').textContent = `${base.items.reduce((sum, item) => sum + item.quantity, 0).toLocaleString()} / ${limits.items.toLocaleString()}`;
  document.querySelector('#baseCompanionCapacity').textContent = `${base.companions.length} / ${limits.companions}`;
  const capacityPercent = (used, limit) => limit > 0 ? Math.min(100, Math.round(used / limit * 100)) : 0;
  document.querySelector('#baseMoneyCapacityBar').value = capacityPercent(base.money, limits.money);
  document.querySelector('#baseItemCapacityBar').value = capacityPercent(
    base.items.reduce((sum, item) => sum + item.quantity, 0),
    limits.items,
  );
  document.querySelector('#baseCompanionCapacityBar').value = capacityPercent(base.companions.length, limits.companions);
  document.querySelector('#baseWalletBalance').textContent = `Wallet: $${player.money.toLocaleString()}`;
  document.querySelector('#baseStoredBalance').textContent = `In vault: $${base.money.toLocaleString()}`;
  baseForms.filter(entry => entry.kind !== 'money').forEach(({ form, direction, kind }) => {
    const inventory = direction === 'deposit' ? player : base;
    populateBaseSelect(form, kind === 'item' ? inventory.items : inventory.companions, kind);
  });
  if (baseBuildingsNode) {
    renderBaseBuildings();
    renderBaseHatchery();
    renderBaseFarm();
    scheduleBaseCompletion();
  }
  updateBaseButtons();
  await window.refreshProfileCompanionNotifications?.();
}

window.loadProfileBase = async () => {
  if (!baseStatus || baseTransferPending) return;
  baseStatus.textContent = baseLoaded ? 'Refreshing your base…' : 'Loading your base…';
  try {
    await refreshBase();
    baseLoaded = true;
    baseStatus.textContent = '';
  } catch (error) {
    baseState = null;
    window.clearTimeout(baseBuildingTimer);
    window.clearInterval(baseCountdownTimer);
    if (baseBuildingsNode) baseBuildingsNode.textContent = 'Buildings unavailable. Reopen the Base tab to retry.';
    updateBaseButtons();
    baseStatus.textContent = error.message;
  }
};

async function runBaseAction(url, body, messages) {
  baseTransferPending = true;
  updateBaseButtons();
  renderBaseBuildings();
  renderBaseHatchery();
  renderBaseFarm();
  let changed = false;
  try {
    const result = await baseRequest(url, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
      body: JSON.stringify(body)
    });
    changed = true;
    await refreshBase();
    if (messages.profileRefresh) await window.refreshProfileAfterBaseTransfer?.();
    baseStatus.textContent = messages.success(result);
  } catch (error) {
    baseStatus.textContent = changed ? `${messages.changed}, but refresh failed: ${error.message}` : error.message;
    try { await refreshBase(); } catch (refreshError) {
      baseState = null;
      baseStatus.textContent += ` Could not refresh: ${refreshError.message}`;
    }
  } finally {
    baseTransferPending = false;
    updateBaseButtons();
    renderBaseBuildings();
    renderBaseHatchery();
    renderBaseFarm();
  }
}

baseHatcheryNode?.addEventListener('click', async event => {
  const button = event.target.closest('button[data-breeding-action]');
  if (!button || baseTransferPending || !baseState) return;
  const action = button.dataset.breedingAction;
  if (action === 'refresh') {
    await window.loadProfileBase();
    return;
  }
  if (action === 'accelerate') {
    const eggId = button.dataset.eggId;
    await runBaseAction('/api/base/egg', { eggId, itemKey: document.querySelector(`#baseEggItem-${eggId}`).value },
      { changed: 'Hatch Crystal used', profileRefresh: true, success: () => 'Hatch Crystal used.' });
    return;
  }
  const maleId = document.querySelector('#baseBreedingMale').value;
  const femaleId = document.querySelector('#baseBreedingFemale').value;
  if (!maleId || !femaleId) {
    baseStatus.textContent = 'Choose one male and one female companion.';
    return;
  }
  const female = baseState.base.companions.find(copy => copy.id === femaleId);
  await runBaseAction('/api/base/breeding', { maleId, femaleId }, {
    changed: 'Breeding attempted',
    success: result => result.success
      ? `Success! ${female?.name ?? 'The female'} is pregnant and an egg is on its way.`
      : `No egg this time. Both companions will rest for ${baseState.breeding.cooldownMinutes} minutes.`,
  });
});

baseFarmNode?.addEventListener('click', async event => {
  const button = event.target.closest('button[data-farm-action]');
  if (!button || baseTransferPending || !baseState) return;
  const action = button.dataset.farmAction;
  const seed = action === 'plant' ? document.querySelector('#baseFarmSeed').value : undefined;
  const option = seed ? baseState.farm.seeds[seed] : null;
  if (option && !window.confirm(`Plant a ${option.name} for $${option.cost.toLocaleString()} from your base vault?`)) return;
  await runBaseAction('/api/base/farm', { action, seed }, {
    changed: 'Farm changed',
    success: result => action === 'plant' ? 'Seed planted.' : `Harvested ${result.feed} Companion Feed.`,
  });
});

baseBuildingsNode?.addEventListener('click', async event => {
  const button = event.target.closest('button[data-base-building-action]');
  if (!button || baseTransferPending || !baseState) return;
  const action = button.dataset.baseBuildingAction;
  const slot = Number(button.dataset.slot);
  const kind = action === 'build' ? document.querySelector(`#baseBuildingChoice-${slot}`).value : button.dataset.kind;
  if (!kind) return;
  const option = baseState.buildingOptions[kind];
  if (!option) return;
  const message = action === 'build'
    ? `Build ${option.name} for $${option.cost.toLocaleString()} from your base vault? Construction takes ${option.minutes} minutes.`
    : `Remove ${option.name}? There is no refund.`;
  if (!window.confirm(message)) return;
  baseTransferPending = true;
  updateBaseButtons();
  renderBaseBuildings();
  renderBaseHatchery();
  renderBaseFarm();
  let changed = false;
  try {
    await baseRequest('/api/base/building', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
      body: JSON.stringify({ action, slot, kind })
    });
    changed = true;
    await refreshBase();
    baseStatus.textContent = action === 'build' ? `${option.name} construction started.` : `${option.name} removed.`;
  } catch (error) {
    baseStatus.textContent = changed ? `Building changed, but refresh failed: ${error.message}` : error.message;
    try { await refreshBase(); } catch (refreshError) {
      baseState = null;
      baseStatus.textContent += ` Could not refresh: ${refreshError.message}`;
    }
  } finally {
    baseTransferPending = false;
    updateBaseButtons();
    renderBaseBuildings();
    renderBaseHatchery();
    renderBaseFarm();
  }
});

baseForms.forEach(({ form, direction, kind }) => {
  if (!form) return;
  form.elements.asset?.addEventListener('change', () => {
    if (form.elements.quantity) form.elements.quantity.value = '1';
  });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (baseTransferPending || !baseState) return;
    const inventory = direction === 'deposit' ? baseState.player : baseState.base;
    const select = form.elements.asset;
    const quantity = kind === 'companion' ? 1 : Number(form.elements.quantity.value);
    const available = kind === 'money' ? inventory.money : Number(select.selectedOptions[0]?.dataset.quantity);
    if ((select && !select.value) || !Number.isSafeInteger(quantity) || quantity < 1 || quantity > available) {
      baseStatus.textContent = 'Choose a valid available quantity.';
      return;
    }
    baseTransferPending = true;
    updateBaseButtons();
    renderBaseBuildings();
    renderBaseHatchery();
    renderBaseFarm();
    let transferred = false;
    try {
      await baseRequest('/api/base/transfer', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
        body: JSON.stringify({ direction, kind, key: select?.value ?? '', quantity })
      });
      transferred = true;
      await refreshBase();
      await window.refreshProfileAfterBaseTransfer?.();
      baseStatus.textContent = direction === 'deposit' ? 'Sent to your base.' : 'Withdrawn from your base.';
    } catch (error) {
      baseStatus.textContent = transferred ? `Transfer completed, but refresh failed: ${error.message}` : error.message;
      try { await refreshBase(); } catch (refreshError) {
        baseState = null;
        baseStatus.textContent += ` Could not refresh: ${refreshError.message}`;
      }
    } finally {
      baseTransferPending = false;
      updateBaseButtons();
      renderBaseBuildings();
      renderBaseHatchery();
      renderBaseFarm();
    }
  });
});
