const itemStatus = document.querySelector('#itemStatus');
const itemDetails = document.querySelector('#itemDetails');
const itemRetry = document.querySelector('#itemRetry');
const itemKey = new URLSearchParams(location.search).get('key');
const itemPinButton = document.querySelector('#itemPinRecipe');
let recipePinned = false;

function showRecipePinState(data) {
  recipePinned = data.recipes.some(recipe => recipe.key === itemKey);
  itemPinButton.textContent = recipePinned ? 'Unpin recipe' : 'Pin recipe';
  itemPinButton.classList.remove('hidden');
  document.querySelector('#itemPinStatus').textContent = `${data.recipes.length}/3 recipes pinned.`;
}

async function loadRecipePinState() {
  itemPinButton.classList.add('hidden');
  const status = document.querySelector('#itemPinStatus');
  try {
    const response = await fetch('/api/items/pins', { cache: 'no-store' });
    if (response.status === 401) {
      status.textContent = 'Sign in to pin recipes.';
      return;
    }
    if (!response.ok) throw new Error(`Request failed (${response.status})`);
    showRecipePinState(await response.json());
  } catch (error) {
    status.textContent = `Could not load pinned recipes. ${error.message}`;
  }
}

itemPinButton.addEventListener('click', async () => {
  itemPinButton.disabled = true;
  const status = document.querySelector('#itemPinStatus');
  try {
    const response = await fetch('/api/items/pins', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
      body: JSON.stringify({ action: recipePinned ? 'unpin' : 'pin', recipe: itemKey }),
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || `Request failed (${response.status})`);
    showRecipePinState(data);
  } catch (error) {
    status.textContent = `Could not update pinned recipes. ${error.message}`;
  } finally {
    itemPinButton.disabled = false;
  }
});

function itemLink(key, name) {
  const link = document.createElement('a');
  link.href = `/item?key=${encodeURIComponent(key)}`;
  link.textContent = name;
  return link;
}

function recipeCard(item, quantityLabel) {
  const row = document.createElement('li');
  row.className = 'item-recipe-card';
  const link = itemLink(item.key, item.name);
  link.className = 'item-recipe-name';
  const quantity = document.createElement('span');
  quantity.className = 'item-recipe-quantity';
  quantity.textContent = quantityLabel;
  row.appendChild(link);
  row.appendChild(quantity);
  return row;
}

function itemEffectDetails(details) {
  const number = window.formatDetailedNumber;
  const rows = [];
  if (details.toolBonus) {
    const bonus = details.toolBonus;
    if (bonus.type === 'categoryWeightMultiplier') {
      rows.push(['Tool affects', `${bonus.category} items`]);
    } else if (bonus.type === 'rarityWeightMultiplier') {
      rows.push(['Tool affects', `${bonus.minimumRarity} or higher`]);
    } else {
      throw new Error('Unknown tool bonus.');
    }
    rows.push(['Tool weight multiplier', `${number(bonus.multiplier)}×`]);
  }
  if (details.consumableBonus) {
    const bonus = details.consumableBonus;
    if (bonus.type === 'scavengeRarity') {
      rows.push(['Rare-or-higher weight multiplier', `${number(bonus.multiplier)}×`]);
    } else if (bonus.type === 'extraFindChance') {
      rows.push(['Extra item chance added', `${number(bonus.multiplier * 100)}%`]);
    } else {
      throw new Error('Unknown consumable bonus.');
    }
    rows.push(['Effect duration', `${number(bonus.durationMinutes)} minutes`]);
  }
  if (details.experienceConsumable) {
    const reward = details.experienceConsumable;
    if (reward.type === 'flat') rows.push(['Base XP granted', `${number(reward.amount)} XP`]);
    else if (reward.type === 'current') rows.push(['Current level XP granted', `${number(reward.amount)}% (minimum 1 base XP)`]);
    else if (reward.type === 'required') rows.push(['Required level XP granted', `${number(reward.amount)}% (minimum 1 base XP)`]);
    else throw new Error('Unknown XP consumable.');
  }
  return rows;
}

async function loadItem() {
  itemStatus.textContent = 'Loading item…';
  itemDetails.classList.add('hidden');
  itemRetry.classList.add('hidden');
  try {
    if (!itemKey) throw new Error('No item specified.');
    document.querySelector('#itemSettingStatus').textContent = '';
    document.querySelector('#itemRawSection').classList.add('hidden');
    let detailed = false;
    try {
      detailed = await window.detailedOverviewEnabled();
    } catch (error) {
      console.error('Could not load detailed overview setting:', error);
      document.querySelector('#itemSettingStatus').textContent = 'Could not load your detailed overview setting.';
    }
    const response = await fetch(`/api/items/${encodeURIComponent(itemKey)}${detailed ? '?details=1' : ''}`, { cache: 'no-store' });
    if (response.status === 404) throw new Error('Item not found.');
    if (!response.ok) throw new Error(`Request failed (${response.status})`);
    const item = await response.json();
    window.loadAssetHighlights?.(document.querySelector('#itemHighlights'), 'item', itemKey);
    const rarities = ['Common', 'Uncommon', 'Rare', 'Epic', 'Legendary', 'Mythic', 'Eternal'];
    itemDetails.className = `rarity-${rarities.includes(item.rarity) ? item.rarity.toLowerCase() : 'retired'}`;
    document.querySelector('#itemName').textContent = item.name;
    document.querySelector('#itemType').textContent = `${item.category} · ${item.rarity}`;
    document.querySelector('#itemDescription').textContent = item.description;
    document.querySelector('#itemPrice').textContent = `$${Number(item.price).toLocaleString()}`;
    document.querySelector('#itemOdds').textContent = item.odds != null
      ? `1 in ${Math.round(item.odds).toLocaleString()}`
      : 'Not scavengable';
    document.querySelector('#itemCirculation').textContent = item.category === 'Backpack'
      ? 'Not tracked' : BigInt(item.circulation ?? 0).toLocaleString();
    document.querySelector('#itemScavenge').textContent = item.canScavenge ? 'Yes' : 'No';
    if (detailed) {
      if (!item.rawDetails) throw new Error('Detailed item information is unavailable.');
      const details = item.rawDetails;
      const number = window.formatDetailedNumber;
      window.renderDetailedStats(document.querySelector('#itemRawDetails'), [
        ['Item ID', details.key],
        ['Base price', `$${number(details.basePrice)}`],
        ['Base weight', number(details.baseWeight)],
        ['Recent-drop score', details.recentDropScore === null ? 'Not scavengable' : number(details.recentDropScore)],
        ['Adjusted weight', number(details.adjustedWeight)],
        ['Total selection weight', number(details.totalWeight)],
        ['Chance per selection', `${number(details.probabilityPercent)}%`],
        ['Base XP per item', details.baseScavengeExperience === null ? 'Not scavengable' : `${number(details.baseScavengeExperience)} XP`],
      ]);
      const effects = itemEffectDetails(details);
      window.renderDetailedStats(document.querySelector('#itemEffectDetails'), effects);
      document.querySelector('#itemEffectDetailsSection').classList.toggle('hidden', effects.length === 0);
      document.querySelector('#itemRawSection').classList.remove('hidden');
    }

    const recipeSection = document.querySelector('#itemRecipeSection');
    const recipe = document.querySelector('#itemRecipe');
    recipe.replaceChildren(...item.recipe.map(ingredient =>
      recipeCard(ingredient, `× ${ingredient.quantity}`)));
    recipeSection.classList.toggle('hidden', item.recipe.length === 0);
    if (item.recipe.length) void loadRecipePinState();

    const usedInSection = document.querySelector('#itemUsedInSection');
    const usedIn = document.querySelector('#itemUsedIn');
    usedIn.replaceChildren(...item.usedIn.map(craft =>
      recipeCard(craft, `${craft.quantity} required`)));
    usedInSection.classList.toggle('hidden', item.usedIn.length === 0);

    const bonusSection = document.querySelector('#itemToolBonusSection');
    const displayedBonus = item.capacity != null ? `${item.capacity} storage slots` : item.toolBonus ?? item.consumableEffect;
    bonusSection.classList.toggle('hidden', !displayedBonus);
    document.querySelector('#itemToolBonusHeading').textContent = item.capacity != null ? 'Backpack capacity' : item.consumableBonus ? 'Consumable effect' : 'Tool bonus';
    document.querySelector('#itemToolBonus').textContent = displayedBonus ?? '';

    const rulesSection = document.querySelector('#itemToolRulesSection');
    const rules = [];
    if (item.toolsWithBonus.length) rules.push(`Improved by: ${item.toolsWithBonus.join(', ')}.`);
    if (item.blacklistTools.length) rules.push(`Cannot be found with: ${item.blacklistTools.join(', ')}.`);
    rulesSection.classList.toggle('hidden', rules.length === 0);
    document.querySelector('#itemToolRules').textContent = rules.join(' ');
    itemStatus.textContent = '';
  } catch (error) {
    itemStatus.textContent = `Could not load item. ${error.message}`;
    itemRetry.classList.remove('hidden');
  }
}

itemRetry.addEventListener('click', loadItem);
void loadItem();
