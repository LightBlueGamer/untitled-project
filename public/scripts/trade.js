(() => {
  const $ = selector => document.querySelector(selector);
  const status = $('#tradeStatus');
  const selected = new URL(location.href).searchParams.get('id');
  let tradeId = selected;
  let trade = null;
  let userId = null;
  let assets = [];
  let busy = false;
  let refreshPromise = null;
  let refreshAgain = false;
  let refreshInventoryAgain = false;
  let lastRefreshAt = 0;

  function node(tag, text) {
    const element = document.createElement(tag);
    if (text !== undefined) element.textContent = text;
    return element;
  }
  function button(label, action, disabled = false) {
    const element = node('button', label);
    element.type = 'button';
    element.className = 'btn secondary-btn';
    element.disabled = disabled;
    element.addEventListener('click', action);
    return element;
  }
  async function request(path, body) {
    const response = await fetch(`/api/trades${path}`, body === undefined ? { cache: 'no-store' } : {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
      body: JSON.stringify(body),
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || `Request failed (${response.status}).`);
    return data;
  }
  async function perform(action) {
    if (busy) return;
    busy = true;
    status.textContent = '';
    try { await action(); await refresh(); }
    catch (error) {
      status.textContent = error.message;
      try { await refresh(); } catch (refreshError) { console.error('Could not refresh trades:', refreshError); }
    } finally { busy = false; render(); }
  }
  function assetDescription(asset, label = 'offer') {
    if (asset.kind === 'money') return `$${asset.quantity.toLocaleString()} (${label} #${asset.id})`;
    if (asset.kind === 'companion') {
      const copy = asset.details.companion;
      return `${asset.details.name}${copy.nickname ? ` (${copy.nickname})` : ''} #${copy.id} (${copy.gender}, ${Object.entries(copy.potential).map(([key, value]) => `${key} ${value}`).join(', ')}) (${label} #${asset.id})`;
    }
    if (asset.kind === 'lootbox') return asset.details.kind === 'vote'
      ? `Vote Crate · rarity ×${asset.details.rarityMultiplier} (${label} #${asset.id})`
      : `${asset.details.rarity} lootbox (${label} #${asset.id})`;
    if (asset.kind === 'boost') return `${asset.details.bonus_type} ×${asset.details.multiplier} for ${asset.details.duration_minutes} min (${label} #${asset.id})`;
    return `${asset.details.name} ×${asset.quantity} (${label} #${asset.id})`;
  }
  function assetValue(asset) {
    return `${asset.kind}:${asset.instanceId || asset.key}`;
  }
  function assetImage(asset) {
    const image = node('img');
    if (asset.thumbnailUrl) {
      image.addEventListener('error', () => {
        console.error('Companion thumbnail failed to load; using the original image.');
        image.src = asset.imageUrl;
      }, { once: true });
    }
    image.src = asset.thumbnailUrl || asset.imageUrl;
    image.alt = '';
    image.loading = 'lazy';
    return image;
  }
  function showPreview() {
    const preview = $('#tradeAssetPreview');
    preview.replaceChildren();
    const asset = assets.find(entry => assetValue(entry) === $('#tradeAsset').value);
    if (!asset) {
      preview.append(node('span', 'Select an asset to preview'));
      return;
    }
    if (asset.imageUrl) {
      preview.append(assetImage(asset));
    }
    preview.append(node('span', asset.name));
  }
  function assetCard(asset, owner) {
    const card = node('div');
    card.className = 'trade-asset';
    if (asset.imageUrl) {
      card.append(assetImage(asset));
    }
    card.append(node('span', assetDescription(asset)));
    if (owner === userId && trade.status === 'active')
      card.append(button('Remove', () => perform(() => request(`/${tradeId}/remove`, { revision: trade.revision, assetId: asset.id }))));
    return card;
  }
  function render() {
    const panel = $('#tradePanel');
    panel.classList.toggle('hidden', !trade || trade.status === 'invited');
    if (!trade || trade.status === 'invited') return;
    const mine = trade.inviter === userId ? 'a' : 'b';
    const expires = trade.status === 'active' || trade.status === 'invited'
      ? ` · Expires ${new Date(trade.expires_at).toLocaleString()}` : '';
    $('#tradeSummary').textContent = `Trade ${trade.id} · ${trade.status}${expires} · ` +
      `Ready: ${trade.ready_a ? 'yes' : 'no'} / ${trade.ready_b ? 'yes' : 'no'} · Confirmed: ${trade.confirm_a ? 'yes' : 'no'} / ${trade.confirm_b ? 'yes' : 'no'}`;
    const offers = $('#tradeOffers');
    offers.replaceChildren();
    for (const [label, owner] of [['Your offer', userId], ['Their offer', trade.inviter === userId ? trade.invitee : trade.inviter]]) {
      const section = node('div');
      section.className = 'trade-side';
      section.append(node('h3', label));
      const list = trade.assets.filter(asset => asset.owner_id === owner);
      const money = list.filter(asset => asset.kind === 'money');
      const moneySummary = node('p', `Money offered: $${money.reduce((sum, asset) => sum + asset.quantity, 0).toLocaleString()}`);
      moneySummary.className = 'trade-money-summary';
      section.append(moneySummary);
      for (const asset of money) section.append(assetCard(asset, owner));
      const other = list.filter(asset => asset.kind !== 'money');
      if (!other.length) section.append(node('p', 'No items offered yet.'));
      for (const asset of other) section.append(assetCard(asset, owner));
      offers.append(section);
    }
    const actions = $('#tradeActions');
    actions.replaceChildren();
    if (trade.status === 'active') {
      actions.append(button('Ready', () => perform(() => request(`/${tradeId}/ready`, { revision: trade.revision })), trade[`ready_${mine}`]));
      if (trade.ready_a && trade.ready_b)
        actions.append(button('Confirm trade', () => perform(() => request(`/${tradeId}/confirm`, { revision: trade.revision })), trade[`confirm_${mine}`]));
    }
    if (trade.status === 'active' || trade.status === 'invited')
      actions.append(button('Cancel trade', () => perform(() => request(`/${tradeId}/cancel`, {}))));
    actions.append(button('Refresh', () => perform(async () => {})));
    $('#tradeAddControls').classList.toggle('hidden', trade.status !== 'active');
    const select = $('#tradeAsset');
    const previous = select.value;
    select.replaceChildren();
    const placeholder = node('option', 'Choose an asset');
    placeholder.value = '';
    select.append(placeholder);
    assets.forEach(asset => {
      const option = node('option', `${asset.kind}: ${asset.name} ×${asset.quantity}${asset.instanceId ? ` #${asset.instanceId}` : ''}`);
      option.value = assetValue(asset);
      select.append(option);
    });
    select.value = [...select.options].some(option => option.value === previous) ? previous : '';
    showPreview();
  }
  function refresh(refreshInventory = true) {
    if (refreshPromise) {
      refreshAgain = true;
      refreshInventoryAgain ||= refreshInventory;
      return refreshPromise.then(async () => {
          if (!refreshAgain) return;
          const includeInventory = refreshInventoryAgain;
          refreshAgain = false;
          refreshInventoryAgain = false;
          await refresh(includeInventory);
        }, error => {
          refreshAgain = false;
          refreshInventoryAgain = false;
          throw error;
        });
    }
    const operation = (async () => {
      try {
        const [account, current, inventory] = await Promise.all([
          request(''),
          tradeId ? request(`/${tradeId}`) : Promise.resolve(null),
          tradeId && refreshInventory ? request('/inventory') : Promise.resolve(null),
        ]);
        const list = $('#tradeList');
        list.replaceChildren();
        if (!account.trades.length) list.append(node('p', 'No trades.'));
        for (const entry of account.trades) {
          const row = node('div');
          row.className = 'trade-list-entry';
          const text = node('div');
          const incoming = entry.invitee === userId;
          const other = incoming ? entry.inviter_name || entry.inviter : entry.invitee_name || entry.invitee;
          text.append(node('strong', entry.status === 'invited' ? incoming ? `Invitation from ${other}` : `Invitation sent to ${other}` : `Trade with ${other}`));
          text.append(node('p', entry.status === 'invited' ? incoming ? 'Waiting for your response' : 'Waiting for acceptance' : entry.status));
          row.append(text);
          const controls = node('div');
          controls.className = 'trade-list-actions';
          if (entry.status === 'invited') {
            if (incoming) controls.append(button('Accept invitation', () => perform(async () => {
              await request(`/${entry.id}/accept`, {});
              tradeId = entry.id;
              history.replaceState(null, '', `/trade?id=${encodeURIComponent(tradeId)}`);
            })));
            controls.append(button(incoming ? 'Decline' : 'Cancel invitation', () => perform(async () => {
              await request(`/${entry.id}/cancel`, {});
              if (tradeId === entry.id) {
                tradeId = null;
                history.replaceState(null, '', '/trade');
              }
            })));
          } else {
            controls.append(button('Open', () => perform(async () => {
              tradeId = entry.id;
              history.replaceState(null, '', `/trade?id=${encodeURIComponent(tradeId)}`);
            })));
          }
          row.append(controls);
          list.append(row);
        }
        const claims = $('#tradeClaims');
        claims.replaceChildren();
        if (!account.claims.length) claims.append(node('p', 'No claims.'));
        for (const asset of account.claims) {
          const row = node('p', `${assetDescription(asset, 'claim')} `);
          row.append(button('Claim', () => perform(() => request(`/claims/${asset.id}`, {}))));
          claims.append(row);
        }
        trade = current?.trade ?? null;
        if (inventory) assets = inventory.assets;
        render();
      } finally { lastRefreshAt = Date.now(); }
    })();
    refreshPromise = operation.finally(() => { refreshPromise = null; });
    return refreshPromise;
  }
  $('#tradeSearch').addEventListener('submit', event => {
    event.preventDefault();
    void perform(async () => {
      const result = await request(`/players?search=${encodeURIComponent($('#tradeSearchInput').value)}`);
      const players = $('#tradePlayers');
      players.replaceChildren();
      if (!result.players.length) players.append(node('p', 'No players found.'));
      for (const player of result.players) {
        const row = node('p', `${player.name} (${player.id}) `);
        row.append(button('Invite', () => perform(async () => {
          await request('', { opponent: player.id });
          status.textContent = `Invitation sent to ${player.name}.`;
        })));
        players.append(row);
      }
    });
  });
  $('#tradeAdd').addEventListener('submit', event => {
    event.preventDefault();
    void perform(async () => {
      const value = $('#tradeAsset').value;
      const asset = assets.find(entry => assetValue(entry) === value);
      if (!asset) throw new Error('Choose an asset.');
      await request(`/${tradeId}/add`, { revision: trade.revision, kind: asset.kind,
        key: asset.instanceId || asset.key, quantity: Number($('#tradeQuantity').value) });
    });
  });
  $('#tradeAsset').addEventListener('change', showPreview);
  $('#tradeMoney').addEventListener('submit', event => {
    event.preventDefault();
    void perform(() => request(`/${tradeId}/add`, { revision: trade.revision, kind: 'money', key: 'money',
      quantity: Number($('#tradeMoneyAmount').value) }));
  });
  void (async () => {
    try {
      const response = await fetch('/api/auth/me', { cache: 'no-store' });
      if (!response.ok) throw new Error('Could not verify login.');
      const auth = await response.json();
      if (!auth.user) throw new Error('Log in to trade.');
      userId = auth.user.id;
      await refresh();
      setInterval(() => {
        const delay = tradeId ? 5000 : 15000;
        if (document.hidden || busy || refreshPromise || Date.now() - lastRefreshAt < delay) return;
        void refresh(false).catch(error => { status.textContent = error.message; });
      }, 1000);
      document.addEventListener?.('visibilitychange', () => {
        if (!document.hidden && !busy) void refresh().catch(error => { status.textContent = error.message; });
      });
    } catch (error) { status.textContent = error.message; }
  })();
})();
