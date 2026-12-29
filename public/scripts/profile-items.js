let salePending = false;
let equipmentPending = false;
let equipmentProfileVersion = 0;
let profileItemsRequest = 0;
let profileItemsData = null;
let profileItemFilters = { query: '', category: '', rarity: '' };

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

$('#protectRecipeItems').addEventListener('change', () => {
  void updateRecipePins({ action: 'protection', protectItems: $('#protectRecipeItems').checked });
});
$('#profileRecipePinsList').addEventListener('click', event => {
  const button = event.target.closest('button[data-unpin-recipe]');
  if (!button || button.disabled) return;
  button.disabled = true;
  void updateRecipePins({ action: 'unpin', recipe: button.dataset.unpinRecipe });
});
