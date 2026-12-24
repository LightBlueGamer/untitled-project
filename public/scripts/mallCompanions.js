(() => {
  const find = selector => document.querySelector(selector);
  const status = find('#mallCompanionStatus');
  const listings = find('#mallCompanionListings');
  const search = find('#mallCompanionSearch');
  const rarity = find('#mallCompanionRarity');
  const previous = find('#mallCompanionPrevious');
  const next = find('#mallCompanionNext');
  const views = [[find('#mallItemsButton'), find('#mallItems')], [find('#mallCompanionsButton'), find('#mallCompanions')]];
  let page = 0;
  let version = 0;
  let searchTimer;

  function card(companion, user) {
    const stats = Object.entries(companion.potential).map(([stat, value]) => `${escapeMarket(stat)} ${escapeMarket(value)}`).join(' · ');
    return `<article class="market-card">
      ${companion.imageUrl ? `<img class="companion-card-image" src="${escapeMarket(companion.thumbnailUrl || companion.imageUrl)}"${companion.thumbnailUrl ? ` data-companion-original="${escapeMarket(companion.imageUrl)}"` : ''} alt="" loading="lazy">` : ''}
      <h3><a href="/companion?key=${encodeURIComponent(companion.baseKey)}">${escapeMarket(companion.name)}</a></h3>
      <p>${escapeMarket(companion.rarity)} · ${companion.gender === 'M' ? 'Male' : 'Female'}</p>
      <p>Potential ${escapeMarket(companion.totalPotential)}/155</p><p>${stats}</p>
      <p>Price: <strong>$${marketMoney(companion.price)}</strong></p>
      <p><a href="/family?id=${encodeURIComponent(companion.id)}">Family tree</a></p>
      ${user ? `<button class="btn" type="button" data-id="${escapeMarket(companion.id)}" data-price="${escapeMarket(companion.price)}" data-name="${escapeMarket(companion.name)}">Buy</button>` : '<p>Sign in to purchase.</p>'}
    </article>`;
  }

  async function load() {
    const current = ++version;
    try {
      const query = new URLSearchParams({ page: String(page), search: search.value.trim(), rarity: rarity.value });
      const response = await fetch(`/api/bot-shop/companions?${query}`, { cache: 'no-store' });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || `Request failed (${response.status})`);
      const { user } = await authReady;
      if (current !== version) return;
      if (!data.companions.length && page > 0) { page--; await load(); return; }
      listings.innerHTML = data.companions.map(companion => card(companion, user)).join('')
        || `<p>${data.available ? 'No companions match these filters.' : 'No companions are for sale right now.'}</p>`;
      find('#mallCompanionPage').textContent = `Page ${page + 1}`;
      previous.disabled = page === 0;
      next.disabled = !data.hasMore;
    } catch (error) {
      if (current === version) status.textContent = `Could not load companions. ${error.message}`;
    }
  }

  function restart() {
    page = 0;
    status.textContent = '';
    void load();
  }

  for (const [button, panel] of views) {
    button.addEventListener('click', () => {
      for (const [otherButton, otherPanel] of views) {
        otherButton.setAttribute('aria-pressed', String(otherButton === button));
        otherPanel.classList.toggle('hidden', otherPanel !== panel);
      }
      if (panel.id === 'mallCompanions') restart();
    });
  }
  find('#mallCompanionFilters').addEventListener('submit', event => event.preventDefault());
  search.addEventListener('input', () => { window.clearTimeout(searchTimer); searchTimer = window.setTimeout(restart, 250); });
  rarity.addEventListener('change', restart);
  previous.addEventListener('click', () => { page--; void load(); });
  next.addEventListener('click', () => { page++; void load(); });
  listings.addEventListener('error', event => {
    const original = event.target.dataset?.companionOriginal;
    if (!original) return;
    delete event.target.dataset.companionOriginal;
    event.target.src = original;
  }, true);
  listings.addEventListener('click', async event => {
    const button = event.target.closest('button[data-id]');
    if (!button || !window.confirm(`Buy ${button.dataset.name} for $${marketMoney(button.dataset.price)}?`)) return;
    button.disabled = true;
    try {
      const response = await fetch('/api/bot-shop/buy-companion', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
        body: JSON.stringify({ id: button.dataset.id, price: Number(button.dataset.price) }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || `Request failed (${response.status})`);
      status.textContent = `${button.dataset.name} is now in your collection.`;
    } catch (error) {
      status.textContent = `Could not purchase. ${error.message}`;
    }
    await load();
  });
})();
