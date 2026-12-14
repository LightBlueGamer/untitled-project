const marketStatus = document.querySelector('#marketStatus');
const escapeMarket = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const marketMoney = value => Number(value).toLocaleString();
let marketPage = 0;
let shopGeneration = null;
let shopLoadPromise = null;
let shopItems = [];
let shopResaleItems = [];
let shopUser = null;
let mallContributionsPromise = null;
async function marketRequest(path, body) {
  const response = await fetch(`/api/auctions${path}`, body === undefined ? { cache: 'no-store' } : {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' }, body: JSON.stringify(body)
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || `Request failed (${response.status})`);
  return data;
}
async function loadMarket() {
  marketStatus.textContent = 'Loading auctions…';
  document.querySelector('#marketPrevious').disabled = true;
  document.querySelector('#marketNext').disabled = true;
  try {
    const { auctions, hasMore } = await marketRequest(`?page=${marketPage}`);
    document.querySelector('#marketListings').innerHTML = auctions.length ? auctions.map(auction => {
      const promoted = auction.promotion_ends_at && new Date(auction.promotion_ends_at) > new Date();
      return `<article class="market-card${promoted ? ' promoted' : ''}">${promoted ? '<span class="market-promotion">✦ Promoted</span>' : ''}
        ${auction.asset.imageUrl ? `<img class="companion-card-image" src="${escapeMarket(auction.asset.thumbnailUrl || auction.asset.imageUrl)}"${auction.asset.thumbnailUrl ? ` data-companion-original="${escapeMarket(auction.asset.imageUrl)}"` : ''} alt="" loading="lazy">` : ''}
        <h3><a href="/auction?id=${encodeURIComponent(auction.id)}">${escapeMarket(auction.title)}</a></h3>
        <p>${escapeMarket(auction.asset.quantity)} × ${escapeMarket(auction.asset.name)} · ${escapeMarket(auction.asset.kind)}</p>
        <p>${auction.high_bid ? 'Current bid' : 'Starting bid'}: <strong>$${marketMoney(auction.high_bid || auction.starting_price)}</strong></p>
        <p>Seller: ${escapeMarket(auction.seller_name)} · Ends ${escapeMarket(new Date(auction.ends_at).toLocaleString())}</p></article>`;
    }).join('') : '<p>No auctions are currently listed.</p>';
    document.querySelector('#marketPrevious').disabled = marketPage === 0;
    document.querySelector('#marketNext').disabled = !hasMore;
    document.querySelector('#marketPage').textContent = `Page ${marketPage + 1}`;
    marketStatus.textContent = '';
  } catch (error) {
    document.querySelector('#marketPrevious').disabled = marketPage === 0;
    marketStatus.textContent = `Could not load auctions. ${error.message}`;
  }
}
document.querySelector('#marketListings').addEventListener('error', event => {
  const image = event.target;
  const original = image.dataset?.companionOriginal;
  if (!original) return;
  delete image.dataset.companionOriginal;
  console.error('Companion thumbnail failed to load; using the original image.');
  image.src = original;
}, true);
async function loadAccount() {
  try {
    const [account, inventory] = await Promise.all([marketRequest('/account'), marketRequest('/inventory')]);
    document.querySelector('#marketClaims').innerHTML = account.claims.length ? `<h3>Ready to claim</h3>${account.claims.map(claim =>
      `<p>${escapeMarket(claim.asset.quantity)} × ${escapeMarket(claim.asset.name)} · Auction #${escapeMarket(claim.auction_id)} <button class="btn claim-button" type="button" data-claim="${escapeMarket(claim.id)}">Claim</button></p>`).join('')}` : '<p>No assets waiting to be claimed.</p>';
    document.querySelector('#marketNotifications').innerHTML = account.notifications.length ? `<h3>Notifications</h3><ul>${account.notifications.map(note =>
      `<li>${escapeMarket(note.message)}${note.read_at ? '' : ' · New'}</li>`).join('')}</ul>` : '<p>No auction notifications.</p>';
    const select = document.querySelector('#listingAsset');
    select.innerHTML = inventory.assets.length ? inventory.assets.map((asset, index) =>
      `<option value="${index}">${escapeMarket(asset.name)} (${escapeMarket(asset.kind)} · ${asset.instanceId
        ? `#${escapeMarket(asset.instanceId)} · ${escapeMarket(asset.traits.gender)} · ${Object.entries(asset.traits.potential).map(([stat, value]) => `${escapeMarket(stat)} ${escapeMarket(value)}`).join(' / ')}`
        : `${escapeMarket(asset.quantity)} owned`})</option>`).join('') : '<option value="">No eligible assets</option>';
    select.assets = inventory.assets;
    updateListingQuantity();
  } catch (error) { marketStatus.textContent = `Could not load your auction account. ${error.message}`; }
}
function updateListingQuantity() {
  const select = document.querySelector('#listingAsset');
  const quantity = document.querySelector('#listingQuantity');
  const asset = select.value === '' ? null : select.assets?.[Number(select.value)];
  quantity.max = asset?.instanceId ? '1' : '1000000';
  if (asset?.instanceId) quantity.value = '1';
}
document.querySelector('#listingAsset').addEventListener('change', updateListingQuantity);
document.querySelector('#listingForm').addEventListener('submit', async event => {
  event.preventDefault();
  const select = document.querySelector('#listingAsset');
  const asset = select.assets?.[Number(select.value)];
  if (!asset || select.value === '') { marketStatus.textContent = 'Choose an eligible asset.'; return; }
  const button = event.submitter;
  button.disabled = true;
  try {
    const listing = await marketRequest('', { kind: asset.kind, key: asset.key, ...(asset.instanceId ? { instanceId: asset.instanceId } : {}),
      quantity: Number(document.querySelector('#listingQuantity').value), title: document.querySelector('#listingTitle').value,
      description: document.querySelector('#listingDescription').value, price: Number(document.querySelector('#listingPrice').value),
      hours: Number(document.querySelector('#listingHours').value) });
    location.href = `/auction?id=${encodeURIComponent(listing.id)}`;
  } catch (error) { marketStatus.textContent = `Could not create listing. ${error.message}`; }
  finally { button.disabled = false; }
});
document.querySelector('#marketClaims').addEventListener('click', async event => {
  const button = event.target.closest('.claim-button');
  if (!button) return;
  button.disabled = true;
  try { await marketRequest(`/claims/${encodeURIComponent(button.dataset.claim)}`, {}); await loadAccount(); }
  catch (error) { marketStatus.textContent = `Could not claim asset. ${error.message}`; button.disabled = false; }
});
document.querySelector('#markNotifications').addEventListener('click', async () => {
  try { await marketRequest('/notifications/read', {}); await loadAccount(); }
  catch (error) { marketStatus.textContent = `Could not mark notifications read. ${error.message}`; }
});
document.querySelector('#refreshMarket').addEventListener('click', async () => { await loadMarket(); if ((await authReady).user) await loadAccount(); });
document.querySelector('#marketPrevious').addEventListener('click', () => { if (marketPage > 0) { marketPage--; void loadMarket(); } });
document.querySelector('#marketNext').addEventListener('click', () => { marketPage++; void loadMarket(); });
const tabs = [document.querySelector('#auctionTab'), document.querySelector('#botShopTab'), document.querySelector('#mallTab')];
const panels = [document.querySelector('#auctionPanel'), document.querySelector('#botShopPanel'), document.querySelector('#mallPanel')];
function selectMarketTab(index, focus) {
  tabs.forEach((tab, i) => { tab.setAttribute('aria-selected', String(i === index)); tab.tabIndex = i === index ? 0 : -1; });
  panels.forEach((panel, i) => panel.classList.toggle('hidden', i !== index));
  if (index !== 0) void loadBotShop();
  if (focus) tabs[index].focus();
}
tabs.forEach((tab, index) => {
  tab.addEventListener('click', () => selectMarketTab(index, false));
  tab.addEventListener('keydown', event => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    selectMarketTab(event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 :
      (index + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length, true);
  });
});
function renderBotShop() {
  const renderListings = (items, resale, prefix) => {
    const search = document.querySelector(`#${prefix}Search`).value.trim().toLowerCase();
    const rarity = document.querySelector(`#${prefix}Rarity`).value;
    const type = document.querySelector(`#${prefix}Type`).value;
    const matches = item => item.name.toLowerCase().includes(search) &&
      (!rarity || item.rarity === rarity) && (!type || item.category === type);
    const matching = items.filter(matches);
    if (!matching.length) return resale && !items.length ? '' : '<p>No items match these filters.</p>';
    return matching.map(item => `<article class="market-card bot-shop-card${item.quantity ? '' : ' sold-out'}">
      <h3><a href="/item?key=${encodeURIComponent(item.key)}">${escapeMarket(item.name)}</a></h3>
      <p>${escapeMarket(item.rarity)} · ${escapeMarket(item.category)}</p>
      <p>${escapeMarket(item.description)}</p>
      <p>${resale ? 'Price' : `Current sell value: $${marketMoney(item.basePrice)} · Shop price`}: <strong>$${marketMoney(item.price)}</strong> each</p>
      <p>Stock: ${marketMoney(item.quantity)}</p>
      ${item.quantity && shopUser ? `<form class="bot-shop-buy market-form" data-key="${escapeMarket(item.key)}" data-source="${resale ? 'resale' : 'rotating'}" data-price="${escapeMarket(item.price)}">
        <label>Quantity <input class="search" name="quantity" type="number" min="1" max="${Math.min(item.quantity, 2147483647)}" value="1" required></label>
        <button class="btn" type="submit">Buy</button></form>` : ''}
      ${item.quantity && !shopUser ? '<p>Sign in to purchase.</p>' : ''}
      ${item.quantity ? '' : '<div class="bot-shop-sold-out" aria-label="Out of stock"><span>Out of stock</span></div>'}
    </article>`).join('');
  };
  document.querySelector('#botShopListings').innerHTML = renderListings(shopItems, false, 'shop');
  document.querySelector('#botShopResaleListings').innerHTML = renderListings(shopResaleItems, true, 'mall');
}
for (const selector of ['#shopSearch', '#shopRarity', '#shopType', '#mallSearch', '#mallRarity', '#mallType']) {
  document.querySelector(selector).addEventListener('input', renderBotShop);
}
function loadBotShop() {
  if (shopLoadPromise) return shopLoadPromise;
  shopLoadPromise = (async () => {
    const statuses = [document.querySelector('#botShopStatus'), document.querySelector('#mallStatus')];
    try {
      const response = await fetch('/api/bot-shop', { cache: 'no-store' });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || `Request failed (${response.status})`);
      shopGeneration = data.generation;
      document.querySelector('#botShopRestock').textContent = `Next restock: ${new Date(data.nextRefreshAt).toLocaleString()}`;
      shopUser = (await authReady).user;
      shopItems = data.items;
      shopResaleItems = data.resaleItems;
      renderBotShop();
      statuses.forEach(status => { status.textContent = ''; });
    } catch (error) { statuses.forEach(status => { status.textContent = `Could not load shop. ${error.message}`; }); }
  })().finally(() => { shopLoadPromise = null; });
  return shopLoadPromise;
}
document.querySelector('#refreshBotShop').addEventListener('click', async event => {
  if (!window.confirm('Replace the rotating Bot Shop stock and prices? Player-sold items will remain.')) return;
  const button = event.currentTarget;
  const status = document.querySelector('#botShopRestockStatus');
  button.disabled = true;
  status.textContent = '';
  try {
    if (shopLoadPromise) await shopLoadPromise;
    const response = await fetch('/api/developer/bot-shop/refresh', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' }, body: '{}'
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || `Request failed (${response.status})`);
    if (shopLoadPromise) await shopLoadPromise;
    await loadBotShop();
    status.textContent = 'Bot Shop restocked.';
  } catch (error) {
    status.textContent = `Could not restock Bot Shop. ${error.message}`;
  } finally { button.disabled = false; }
});
async function purchaseShopItem(event) {
  const form = event.target.closest('.bot-shop-buy');
  if (!form) return;
  event.preventDefault();
  const button = form.querySelector('button');
  const status = document.querySelector(form.dataset.source === 'resale' ? '#mallStatus' : '#botShopStatus');
  button.disabled = true;
  try {
    const resale = form.dataset.source === 'resale';
    const response = await fetch(`/api/bot-shop/${resale ? 'buy-resale' : 'buy'}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
      body: JSON.stringify({ key: form.dataset.key, quantity: Number(form.elements.quantity.value),
        price: Number(form.dataset.price), ...(resale ? {} : { generation: shopGeneration }) })
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || `Request failed (${response.status})`);
    if (shopLoadPromise) await shopLoadPromise;
    await loadBotShop();
    status.textContent = 'Purchase complete.';
  } catch (error) {
    await loadBotShop();
    status.textContent = `Could not purchase. ${error.message}`;
  } finally { button.disabled = false; }
}
for (const selector of ['#botShopListings', '#botShopResaleListings']) {
  document.querySelector(selector).addEventListener('submit', purchaseShopItem);
}
function contributionNumber(value) {
  return BigInt(value).toLocaleString();
}
function contributionPercent(value) {
  return `${Number(value).toLocaleString(undefined, { maximumFractionDigits: 2 })}%`;
}
function renderMallContributions(data) {
  const content = document.querySelector('#mallContributionsContent');
  if (!data.contributors.length) {
    content.innerHTML = '<p>No attributed contributions yet.</p>';
    return;
  }
  const categories = data.categories.map(category =>
    `<div class="mall-category-summary"><span>${escapeMarket(category.name)}</span><strong>${contributionNumber(category.quantity)}</strong><small>${contributionPercent(category.percentage)} of the Mall</small></div>`
  ).join('');
  content.innerHTML = `<div class="mall-contributions-total"><span>Tracked contributions</span><strong>${contributionNumber(data.totalQuantity)} items</strong></div>
    <section class="mall-category-summaries" aria-label="Contributions by category">${categories}</section>
    <section class="mall-contributor-tree" aria-label="Contributor tree">
      <h3>Contributor breakdown</h3>
      ${data.contributors.map((contributor, index) => `<details class="mall-contributor"${index === 0 ? ' open' : ''}>
        <summary><span class="mall-tree-rank">${index + 1}</span><span class="mall-tree-name">${escapeMarket(contributor.name)}</span><span class="mall-tree-count">${contributionNumber(contributor.quantity)} items</span><strong>${contributionPercent(contributor.percentage)}</strong></summary>
        <div class="mall-contributor-bar" aria-hidden="true"><span style="width:${Math.max(0, Math.min(100, Number(contributor.percentage)))}%"></span></div>
        <div class="mall-category-tree">${contributor.categories.map(category => `<details>
          <summary><span>${escapeMarket(category.name)}</span><span>${contributionNumber(category.quantity)} items</span><strong>${contributionPercent(category.percentage)} of category</strong></summary>
          <div class="mall-item-tree">${category.items.map(item => `<div><a href="/item?key=${encodeURIComponent(item.key)}">${escapeMarket(item.name)}</a><span>${contributionNumber(item.quantity)} items</span><strong>${contributionPercent(item.percentage)} of item</strong></div>`).join('')}</div>
        </details>`).join('')}</div>
      </details>`).join('')}
    </section>`;
}
async function loadMallContributions() {
  if (mallContributionsPromise) return mallContributionsPromise;
  const status = document.querySelector('#mallContributionsStatus');
  status.textContent = 'Loading contributions…';
  mallContributionsPromise = (async () => {
    try {
      const response = await fetch('/api/bot-shop/contributions', { cache: 'no-store' });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || `Request failed (${response.status})`);
      renderMallContributions(data);
      status.textContent = '';
    } catch (error) {
      status.textContent = `Could not load contributions. ${error.message}`;
    }
  })().finally(() => { mallContributionsPromise = null; });
  return mallContributionsPromise;
}
document.querySelector('#mallContributionsButton').addEventListener('click', () => {
  document.querySelector('#mallContributionsDialog').showModal();
  void loadMallContributions();
});
document.querySelector('#mallContributionsClose').addEventListener('click', () => {
  document.querySelector('#mallContributionsDialog').close();
});
window.setInterval(() => {
  if ((!panels[1].classList.contains('hidden') || !panels[2].classList.contains('hidden')) &&
      !document.querySelector('#botShopListings').contains(document.activeElement) &&
      !document.querySelector('#botShopResaleListings').contains(document.activeElement)) {
    void loadBotShop();
  }
}, 15000);
function openShopFromHash() {
  if (location.hash === '#bot-shop') selectMarketTab(1, false);
  else if (location.hash === '#mall') selectMarketTab(2, false);
}
window.addEventListener('hashchange', openShopFromHash);
openShopFromHash();
void loadMarket();
void authReady.then(auth => {
  document.querySelector('#refreshBotShop').classList.toggle('hidden', !auth.user || !auth.isDeveloper);
  if (auth.user) {
    document.querySelector('#marketAccount').classList.remove('hidden');
    document.querySelector('#marketCreate').classList.remove('hidden');
    document.querySelector('#marketLogin').classList.add('hidden');
    void loadAccount();
  }
});
