const baseStatus = document.querySelector('#baseStatus');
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
  const { base, player, limits } = baseState;
  document.querySelector('#baseMoneyCapacity').textContent = `$${base.money.toLocaleString()} / $${limits.money.toLocaleString()}`;
  document.querySelector('#baseItemCapacity').textContent = `${base.items.reduce((sum, item) => sum + item.quantity, 0).toLocaleString()} / ${limits.items.toLocaleString()}`;
  document.querySelector('#baseCompanionCapacity').textContent = `${base.companions.length} / ${limits.companions}`;
  document.querySelector('#baseWalletBalance').textContent = `Wallet: $${player.money.toLocaleString()}`;
  document.querySelector('#baseStoredBalance').textContent = `In vault: $${base.money.toLocaleString()}`;
  baseForms.filter(entry => entry.kind !== 'money').forEach(({ form, direction, kind }) => {
    const inventory = direction === 'deposit' ? player : base;
    populateBaseSelect(form, kind === 'item' ? inventory.items : inventory.companions, kind);
  });
  updateBaseButtons();
}

window.loadProfileBase = async () => {
  if (!baseStatus) return;
  baseStatus.textContent = baseLoaded ? 'Refreshing your base…' : 'Loading your base…';
  try {
    await refreshBase();
    baseLoaded = true;
    baseStatus.textContent = '';
  } catch (error) {
    baseState = null;
    updateBaseButtons();
    baseStatus.textContent = error.message;
  }
};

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
    }
  });
});
