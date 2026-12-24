/* global FileReader, Option */
const compendiumDialog = document.querySelector('#companionCompendium');
const compendiumList = document.querySelector('#companionCompendiumList');
const compendiumSearch = document.querySelector('#companionCompendiumSearch');
const compendiumForm = document.querySelector('#companionCompendiumForm');
const compendiumStatus = document.querySelector('#companionCompendiumStatus');
const compendiumLastEdited = document.querySelector('#companionCompendiumLastEdited');
const pageStatus = document.querySelector('#adminCompendiumPageStatus');
const saveCompanionButton = document.querySelector('#saveCompanionDefinition');
const sortButtons = document.querySelectorAll('.admin-compendium-table .sort-button');
const bonusLabels = {
  experienceMultiplier: 'XP multiplier',
  balanceMultiplier: 'Money multiplier',
  casinoPayoutMultiplier: 'Casino cashback multiplier',
  experienceFlat: 'Flat XP',
  balanceFlat: 'Flat money',
  skillPointsFlat: 'Flat skill points per level',
  rareEncounterWeightMultiplier: 'Rare encounter multiplier',
};
let companionCatalog = [];
let selectedCompanion = null;
let companionSort = { key: 'name', direction: 'asc' };
const pendingImages = new Map();
const allowedImageTypes = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);

function adminElement(selector) {
  return compendiumDialog.querySelector(selector);
}

function readFile(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener('load', () => resolve(reader.result), { once: true });
    reader.addEventListener('error', () => reject(reader.error), { once: true });
    reader.readAsDataURL(file);
  });
}

function imagePreview(appearance) {
  const name = appearance[0].toUpperCase() + appearance.slice(1);
  return adminElement(`#adminCompanion${name}Preview`);
}

function clearPendingImage(appearance) {
  pendingImages.delete(appearance);
  adminElement(`[data-paste-image="${appearance}"]`).classList.remove('has-paste');
}

async function showImageSelection(appearance, file) {
  if (!file || !allowedImageTypes.has(file.type)) {
    compendiumStatus.textContent = 'Choose or paste a PNG, JPEG, WEBP, or GIF image.';
    return;
  }
  if (file.size > 5 * 1024 * 1024) {
    compendiumStatus.textContent = 'Image must be at most 5 MB.';
    return;
  }
  try {
    const preview = await readFile(file);
    pendingImages.set(appearance, file);
    imagePreview(appearance).src = preview;
    const removalId = `remove${appearance[0].toUpperCase()}${appearance.slice(1)}Image`;
    adminElement(`#${removalId}`).checked = false;
    adminElement(`[data-paste-image="${appearance}"]`).classList.add('has-paste');
    compendiumStatus.textContent = `${file.name || 'Pasted image'} is ready to save as ${appearance} artwork.`;
  } catch {
    compendiumStatus.textContent = 'Could not read that image.';
  }
}

function updateBonusInput() {
  const type = adminElement('#adminCompanionBonusType').value;
  const multiplier = type.endsWith('Multiplier');
  const input = adminElement('#adminCompanionBonusValue');
  adminElement('#adminCompanionBonusValueLabel').textContent = multiplier ? 'Multiplier (for example 1.05)' : 'Amount';
  input.min = multiplier ? '0.01' : '0';
  input.max = multiplier ? '100' : '1000000';
  input.step = type === 'skillPointsFlat' ? '1' : 'any';
}

function renderCompanionList() {
  const query = compendiumSearch.value.trim().toLowerCase();
  const rows = companionCatalog.filter(companion =>
    !query || [companion.name, companion.key, companion.rarity]
      .some(value => value.toLowerCase().includes(query)))
    .sort((a, b) => {
      let comparison;
      if (companionSort.key === 'updated') {
        const aTime = a.lastEditedAt ? Date.parse(a.lastEditedAt) : 0;
        const bTime = b.lastEditedAt ? Date.parse(b.lastEditedAt) : 0;
        comparison = aTime - bTime;
      } else {
        comparison = a.name.localeCompare(b.name);
      }
      return comparison * (companionSort.direction === 'asc' ? 1 : -1)
        || a.name.localeCompare(b.name);
    })
    .map(companion => {
    const row = document.createElement('tr');
    const nameCell = document.createElement('td');
    const nameButton = document.createElement('button');
    nameButton.type = 'button';
    nameButton.className = 'admin-companion-name';
    const image = document.createElement('img');
    image.className = 'companion-thumbnail';
    image.src = companion.images.default || '';
    image.alt = '';
    const name = document.createElement('span');
    name.textContent = companion.name;
    const key = document.createElement('small');
    key.textContent = companion.key;
    const labels = document.createElement('span');
    labels.append(name, key);
    nameButton.append(image, labels);
    nameButton.addEventListener('click', () => openEditor(companion));
    nameCell.append(nameButton);
    const rarityCell = document.createElement('td');
    rarityCell.textContent = companion.rarity;
    const updatedCell = document.createElement('td');
    updatedCell.textContent = companion.lastEditedAt
      ? new Date(companion.lastEditedAt).toLocaleString()
      : 'Original catalog data';
    const actionCell = document.createElement('td');
    const edit = document.createElement('button');
    edit.type = 'button';
    edit.className = 'btn secondary-btn';
    edit.textContent = 'Edit';
    edit.addEventListener('click', () => openEditor(companion));
    actionCell.append(edit);
    row.append(nameCell, rarityCell, updatedCell, actionCell);
    return row;
  });
  compendiumList.replaceChildren(...rows);
  sortButtons.forEach(button => {
    const active = button.dataset.sort === companionSort.key;
    button.classList.toggle('active', active);
    button.querySelector('.sort-arrow').textContent = active
      ? (companionSort.direction === 'asc' ? '↑' : '↓') : '↕';
    const header = button.closest('th');
    if (active) header.setAttribute('aria-sort', companionSort.direction === 'asc' ? 'ascending' : 'descending');
    else header.removeAttribute('aria-sort');
  });
  pageStatus.textContent = query
    ? `${rows.length} of ${companionCatalog.length} companions`
    : `${companionCatalog.length} companions`;
}

function selectCompanion(companion) {
  selectedCompanion = companion;
  document.querySelector('#adminCompendiumEditorTitle').textContent = `Edit ${companion.name}`;
  adminElement('#adminCompanionKey').value = companion.key;
  adminElement('#adminCompanionName').value = companion.name;
  adminElement('#adminCompanionRarity').value = companion.rarity;
  adminElement('#adminCompanionWeight').value = companion.chanceWeight;
  adminElement('#adminCompanionFoodChainType').value = companion.foodChainType || '';
  const elements = new Set(companion.elements || []);
  for (const input of compendiumDialog.querySelectorAll('[data-element]')) {
    input.checked = elements.has(input.dataset.element);
  }
  adminElement('#adminCompanionLore').value = companion.lore;
  adminElement('#adminCompanionAbilityDescription').value = companion.abilityDescription;
  adminElement('#adminCompanionBonusType').value = companion.bonus.type;
  adminElement('#adminCompanionBonusValue').value = 'multiplier' in companion.bonus
    ? companion.bonus.multiplier : companion.bonus.amount;
  for (const input of compendiumDialog.querySelectorAll('[data-stat]')) {
    input.value = companion.stats[input.dataset.stat];
  }
  for (const appearance of ['default', 'male', 'pregnant']) {
    const input = compendiumDialog.querySelector(`[data-image="${appearance}"]`);
    input.value = '';
    clearPendingImage(appearance);
    const preview = adminElement(`#adminCompanion${appearance[0].toUpperCase()}${appearance.slice(1)}Preview`);
    preview.src = companion.images[appearance] || '';
  }
  adminElement('#removeDefaultImage').checked = false;
  adminElement('#removeMaleImage').checked = false;
  adminElement('#removePregnantImage').checked = false;
  updateBonusInput();
  compendiumStatus.textContent = `Editing ${companion.name} (${companion.key}).`;
  compendiumLastEdited.textContent = companion.lastEditedAt
    ? `Last edited ${new Date(companion.lastEditedAt).toLocaleString()}`
    : 'Last edited: this companion uses its original catalog data.';
  saveCompanionButton.disabled = false;
}

function openEditor(companion) {
  selectCompanion(companion);
  compendiumDialog.showModal();
}

async function loadCompanionCatalog() {
  pageStatus.textContent = 'Loading companion records…';
  saveCompanionButton.disabled = true;
  try {
    const response = await fetch('/api/developer/companions', { cache: 'no-store' });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || `Request failed (${response.status})`);
    companionCatalog = data.companions;
    const rarity = adminElement('#adminCompanionRarity');
    rarity.replaceChildren(...data.rarities.map(value => new Option(value, value)));
    const bonusType = adminElement('#adminCompanionBonusType');
    bonusType.replaceChildren(...data.bonusTypes.map(value => new Option(bonusLabels[value] || value, value)));
    const elementChoices = adminElement('#adminCompanionElements');
    elementChoices.replaceChildren(...data.elements.map(element => {
      const label = document.createElement('label');
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.dataset.element = element;
      label.append(input, element[0].toUpperCase() + element.slice(1));
      return label;
    }));
    renderCompanionList();
  } catch (error) {
    pageStatus.textContent = `Could not load companions. ${error.message}`;
  }
}

document.querySelector('#closeCompanionCompendium').addEventListener('click', () => compendiumDialog.close());
compendiumDialog.addEventListener('click', event => {
  if (event.target === compendiumDialog) compendiumDialog.close();
});
compendiumSearch.addEventListener('input', renderCompanionList);
adminElement('#adminCompanionBonusType').addEventListener('change', updateBonusInput);
for (const appearance of ['default', 'male', 'pregnant']) {
  const input = compendiumDialog.querySelector(`[data-image="${appearance}"]`);
  input.addEventListener('change', () => {
    if (input.files[0]) void showImageSelection(appearance, input.files[0]);
    else clearPendingImage(appearance);
  });
  const target = adminElement(`[data-paste-image="${appearance}"]`);
  target.addEventListener('paste', event => {
    const items = [...(event.clipboardData?.items || [])];
    const item = items.find(entry =>
      entry.kind === 'file' && allowedImageTypes.has(entry.type));
    const file = item?.getAsFile();
    if (!file) {
      if (items.some(entry => entry.kind === 'file' && entry.type.startsWith('image/'))) {
        event.preventDefault();
        compendiumStatus.textContent = 'Paste a PNG, JPEG, WEBP, or GIF image.';
      }
      return;
    }
    event.preventDefault();
    void showImageSelection(appearance, file);
  });
  target.addEventListener('keydown', event => {
    if (event.key === 'Delete' || event.key === 'Backspace') {
      event.preventDefault();
      clearPendingImage(appearance);
      input.value = '';
      imagePreview(appearance).src = selectedCompanion?.images[appearance] || '';
      compendiumStatus.textContent = `Discarded pending ${appearance} image.`;
    }
  });
}
sortButtons.forEach(button => button.addEventListener('click', () => {
  const key = button.dataset.sort;
  if (companionSort.key === key) companionSort.direction = companionSort.direction === 'asc' ? 'desc' : 'asc';
  else companionSort = { key, direction: key === 'name' ? 'asc' : 'desc' };
  renderCompanionList();
}));

compendiumForm.addEventListener('submit', async event => {
  event.preventDefault();
  if (!selectedCompanion) return;
  saveCompanionButton.disabled = true;
  compendiumStatus.textContent = 'Saving…';
  try {
    const type = adminElement('#adminCompanionBonusType').value;
    const value = Number(adminElement('#adminCompanionBonusValue').value);
    const bonus = type.endsWith('Multiplier') ? { type, multiplier: value } : { type, amount: value };
    const images = {};
    for (const appearance of ['default', 'male', 'pregnant']) {
      const input = compendiumDialog.querySelector(`[data-image="${appearance}"]`);
      const removalId = `remove${appearance[0].toUpperCase()}${appearance.slice(1)}Image`;
      if (adminElement(`#${removalId}`).checked) images[appearance] = null;
      else if (pendingImages.has(appearance)) images[appearance] = await readFile(pendingImages.get(appearance));
      else if (input.files[0]) images[appearance] = await readFile(input.files[0]);
    }
    const stats = Object.fromEntries([...compendiumDialog.querySelectorAll('[data-stat]')]
      .map(input => [input.dataset.stat, Number(input.value)]));
    const response = await fetch(`/api/developer/companions/${encodeURIComponent(selectedCompanion.key)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
      body: JSON.stringify({
        name: adminElement('#adminCompanionName').value,
        rarity: adminElement('#adminCompanionRarity').value,
        chanceWeight: Number(adminElement('#adminCompanionWeight').value),
        foodChainType: adminElement('#adminCompanionFoodChainType').value || null,
        elements: [...compendiumDialog.querySelectorAll('[data-element]:checked')]
          .map(input => input.dataset.element),
        lore: adminElement('#adminCompanionLore').value,
        abilityDescription: adminElement('#adminCompanionAbilityDescription').value,
        stats,
        bonus,
        images,
      }),
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || `Request failed (${response.status})`);
    companionCatalog = companionCatalog.map(companion => companion.key === data.key ? data : companion);
    selectCompanion(data);
    renderCompanionList();
    compendiumStatus.textContent = `${data.name} saved.`;
  } catch (error) {
    compendiumStatus.textContent = `Could not save companion. ${error.message}`;
  } finally {
    saveCompanionButton.disabled = false;
  }
});

void loadCompanionCatalog();
