const baseStatus = document.querySelector('#baseStatus');
const baseBuildingsNode = document.querySelector('#baseBuildings');
const baseHatcheryNode = document.querySelector('#baseHatchery');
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
  if (!seconds) return kind === 'building' ? 'Finishing…' : kind === 'breeding' ? 'in progress…' : 'Hatching…';
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor(seconds % 86400 / 3600);
  const minutes = Math.floor(seconds % 3600 / 60);
  const remaining = `${hours}h ${minutes}m ${seconds % 60}s`;
  return kind === 'breeding' ? `in ${days ? `${days}d ` : ''}${remaining}` : `${days ? `${days}d ` : ''}${remaining} remaining`;
}

function updateBaseCountdowns() {
  [baseBuildingsNode, baseHatcheryNode].forEach(container => {
    container?.querySelectorAll('[data-base-countdown]').forEach(node => {
      node.textContent = baseCountdown(node.dataset.readyAt, node.dataset.baseCountdown);
    });
  });
}

function renderBaseBuildings() {
  if (!baseBuildingsNode || !baseState) return;
  const { buildings, buildingOptions, base } = baseState;
  const occupied = new Set(buildings.map(building => building.kind));
  baseBuildingsNode.innerHTML = [1, 2].map(slot => {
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

function renderBaseHatchery() {
  if (!baseHatcheryNode || !baseState?.breeding) return;
  const active = baseState.buildings.some(building => building.kind === 'hatchery' && building.complete);
  baseHatcheryNode.classList.toggle('hidden', !active);
  if (!active) return;
  const { pair, eggs } = baseState.breeding;
  const hatchItems = baseState.breeding.hatchItems ?? [];
  const companions = baseState.base.companions;
  const describe = copy => `${copy.name} · #${copy.id} · ${Object.entries(copy.potential).map(([name, value]) => `${name} ${value}`).join(', ')}`;
  const choice = gender => companions.filter(copy => copy.gender === gender).map(copy =>
    `<option value="${baseEscape(copy.id)}">${baseEscape(describe(copy))}</option>`).join('');
  const selected = id => companions.find(copy => copy.id === id);
  const male = pair && selected(pair.maleId);
  const female = pair && selected(pair.femaleId);
  const disabled = baseTransferPending ? 'disabled' : '';
  baseHatcheryNode.innerHTML = `<div class="base-card-heading"><span class="base-card-icon" aria-hidden="true">♧</span>
    <div><h4>Hatchery</h4><p>One pair of the same species can produce an egg. Parents remain in your base until unassigned.</p></div></div>
    ${pair ? `<div class="base-hatchery-pair"><strong>Breeding pair</strong>
      <p>${baseEscape(male ? describe(male) : `#${pair.maleId}`)} &amp; ${baseEscape(female ? describe(female) : `#${pair.femaleId}`)}</p>
      <p>${pair.paused ? 'Breeding is paused while both egg slots are full.' : `Breeding attempt <span data-base-countdown="breeding" data-ready-at="${baseEscape(pair.nextAttemptAt)}" aria-live="off">${baseEscape(baseCountdown(pair.nextAttemptAt, 'breeding'))}</span>`}</p>
      <button type="button" class="btn secondary-btn" data-breeding-action="unassign" ${disabled}>Unassign pair</button></div>`
      : `<div class="base-hatchery-pair"><strong>Choose a breeding pair</strong>
      <div class="base-hatchery-choices"><label>Male <select class="search" id="baseBreedingMale"><option value="">Select male</option>${choice('M')}</select></label>
      <label>Female <select class="search" id="baseBreedingFemale"><option value="">Select female</option>${choice('F')}</select></label></div>
      <button type="button" class="btn" data-breeding-action="assign" ${disabled}>Start breeding</button></div>`}
    <div class="base-hatchery-eggs"><strong>Eggs · ${eggs.length}/2</strong>
      ${eggs.length ? eggs.map((egg, index) => `<p>Egg ${index + 1} · ${new Date(egg.readyAt).getTime() <= Date.now() + baseClockOffset
        && companions.length >= baseState.limits.companions ? 'Ready — waiting for companion space'
        : `<span data-base-countdown="egg" data-ready-at="${baseEscape(egg.readyAt)}" aria-live="off">${baseEscape(baseCountdown(egg.readyAt, 'egg'))}</span>`}</p>
        ${Date.parse(egg.readyAt) > Date.now() + baseClockOffset && hatchItems.length
          ? `<label>Hatch Crystal <select class="search" id="baseEggItem-${baseEscape(egg.id)}" ${disabled}>${hatchItems.map(item =>
            `<option value="${baseEscape(item.key)}">${baseEscape(item.name)} · -${item.hours}h · ${item.quantity} owned</option>`).join('')}</select></label>
            <button type="button" class="btn secondary-btn" data-breeding-action="accelerate" data-egg-id="${baseEscape(egg.id)}" ${disabled}>Use on egg ${index + 1}</button>` : ''}`).join('') : '<p>No eggs yet.</p>'}
      <button type="button" class="btn secondary-btn" data-breeding-action="refresh" ${disabled}>Refresh hatchery</button></div>`;
}

function scheduleBaseCompletion() {
  window.clearTimeout(baseBuildingTimer);
  window.clearInterval(baseCountdownTimer);
  const times = baseState.buildings.filter(building => !building.complete).map(building => new Date(building.readyAt).getTime());
  if (baseState.breeding?.pair && !baseState.breeding.pair.paused) {
    times.push(Date.parse(baseState.breeding.pair.nextAttemptAt));
  }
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
  document.querySelector('#baseWalletBalance').textContent = `Wallet: $${player.money.toLocaleString()}`;
  document.querySelector('#baseStoredBalance').textContent = `In vault: $${base.money.toLocaleString()}`;
  baseForms.filter(entry => entry.kind !== 'money').forEach(({ form, direction, kind }) => {
    const inventory = direction === 'deposit' ? player : base;
    const assigned = baseState.breeding?.pair;
    const entries = kind === 'item' ? inventory.items : inventory.companions.filter(copy => !assigned || (copy.id !== assigned.maleId && copy.id !== assigned.femaleId));
    populateBaseSelect(form, entries, kind);
  });
  if (baseBuildingsNode) {
    renderBaseBuildings();
    renderBaseHatchery();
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

baseHatcheryNode?.addEventListener('click', async event => {
  const button = event.target.closest('button[data-breeding-action]');
  if (!button || baseTransferPending || !baseState) return;
  const action = button.dataset.breedingAction;
  if (action === 'refresh') {
    await window.loadProfileBase();
    return;
  }
  const maleId = action === 'assign' ? document.querySelector('#baseBreedingMale').value : undefined;
  const femaleId = action === 'assign' ? document.querySelector('#baseBreedingFemale').value : undefined;
  const eggId = action === 'accelerate' ? button.dataset.eggId : undefined;
  const itemKey = action === 'accelerate' ? document.querySelector(`#baseEggItem-${eggId}`).value : undefined;
  if (action === 'assign' && (!maleId || !femaleId)) {
    baseStatus.textContent = 'Choose one male and one female companion.';
    return;
  }
  baseTransferPending = true;
  updateBaseButtons();
  renderBaseBuildings();
  renderBaseHatchery();
  let changed = false;
  try {
    await baseRequest(action === 'accelerate' ? '/api/base/egg' : '/api/base/breeding', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
      body: JSON.stringify(action === 'accelerate' ? { eggId, itemKey } : { action, maleId, femaleId })
    });
    changed = true;
    await refreshBase();
    if (action === 'accelerate') await window.refreshProfileAfterBaseTransfer?.();
    baseStatus.textContent = action === 'accelerate' ? 'Hatch Crystal used.' : action === 'assign' ? 'Breeding pair assigned.' : 'Breeding pair unassigned. Eggs will continue to hatch.';
  } catch (error) {
    baseStatus.textContent = changed ? `${action === 'accelerate' ? 'Hatch Crystal used' : 'Breeding changed'}, but refresh failed: ${error.message}` : error.message;
    try { await refreshBase(); } catch (refreshError) {
      baseState = null;
      baseStatus.textContent += ` Could not refresh: ${refreshError.message}`;
    }
  } finally {
    baseTransferPending = false;
    updateBaseButtons();
    renderBaseBuildings();
    renderBaseHatchery();
  }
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
    }
  });
});
