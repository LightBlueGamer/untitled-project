const baseStatus = document.querySelector('#baseStatus');
const baseCapacity = document.querySelector('#baseCapacity');
const forms = { deposit: document.querySelector('#baseDeposit'), withdraw: document.querySelector('#baseWithdraw') };
let baseLoaded = false;

async function baseRequest(url, options) {
  const response = await fetch(url, { cache: 'no-store', ...options });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || `Request failed (${response.status})`);
  return result;
}

function populate(form, inventory) {
  const select = form.elements.asset;
  select.replaceChildren();
  const add = (kind, key, name, quantity) => {
    const option = document.createElement('option');
    option.value = JSON.stringify({ kind, key });
    option.textContent = `${name} (${quantity.toLocaleString()})`;
    option.dataset.quantity = String(quantity);
    select.append(option);
  };
  if (inventory.money > 0) add('money', '', 'Money', inventory.money);
  inventory.items.forEach(item => add('item', item.key, item.name, item.quantity));
  inventory.companions.forEach(companion => {
    const stats = Object.entries(companion.potential).map(([name, value]) => `${name} ${value}`).join(', ');
    add('companion', companion.id, `${companion.name} · #${companion.id} · ${companion.gender} · ${stats}`, 1);
  });
  if (!select.options.length) {
    const option = document.createElement('option');
    option.value = '';
    option.textContent = 'Nothing available';
    select.append(option);
  }
  form.querySelector('button').disabled = !select.value;
}

async function refreshBase() {
  const state = await baseRequest('/api/base');
  const used = state.base.items.reduce((sum, item) => sum + item.quantity, 0);
  baseCapacity.textContent = `Items: ${used}/${state.limits.items} · Money: ${state.base.money.toLocaleString()}/${state.limits.money.toLocaleString()} · Companions: ${state.base.companions.length}/${state.limits.companions}`;
  populate(forms.deposit, state.player);
  populate(forms.withdraw, state.base);
}

window.loadProfileBase = async () => {
  if (!baseStatus || !baseCapacity) return;
  baseStatus.textContent = baseLoaded ? 'Refreshing your base…' : 'Loading your base…';
  try {
    await refreshBase();
    baseLoaded = true;
    baseStatus.textContent = '';
  } catch (error) {
    baseStatus.textContent = error.message;
  }
};

Object.entries(forms).forEach(([direction, form]) => {
  if (!form) return;
  form.elements.asset.addEventListener('change', () => { form.elements.quantity.value = '1'; });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const select = form.elements.asset;
    if (!select.value) return;
    const quantity = Number(form.elements.quantity.value);
    const asset = JSON.parse(select.value);
    if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > Number(select.selectedOptions[0].dataset.quantity)) {
      baseStatus.textContent = 'Choose a valid available quantity.';
      return;
    }
    Object.values(forms).forEach(entry => { entry.querySelector('button').disabled = true; });
    let transferred = false;
    try {
      await baseRequest('/api/base/transfer', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
        body: JSON.stringify({ direction, ...asset, quantity })
      });
      transferred = true;
      await refreshBase();
      baseStatus.textContent = direction === 'deposit' ? 'Sent to your base.' : 'Withdrawn from your base.';
    } catch (error) {
      baseStatus.textContent = transferred ? `Transfer completed, but refresh failed: ${error.message}` : error.message;
      try { await refreshBase(); } catch (refreshError) { baseStatus.textContent += ` Could not refresh: ${refreshError.message}`; }
    }
  });
});
