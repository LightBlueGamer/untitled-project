(() => {
  const requests = new WeakMap();
  function bubble(title, player, detail) {
    const card = document.createElement('div');
    card.className = 'asset-highlight';
    const heading = document.createElement('h3');
    heading.textContent = title;
    card.append(heading);
    if (!player) {
      const empty = document.createElement('p');
      empty.className = 'status';
      empty.textContent = title === 'Recently acquired' ? 'No acquisitions recorded yet.' : 'No owners yet.';
      card.append(empty);
      return card;
    }
    const link = document.createElement('a');
    link.className = 'asset-highlight-player';
    link.href = `/profile?id=${encodeURIComponent(player.id)}`;
    const avatar = document.createElement('span');
    avatar.className = 'asset-highlight-avatar';
    avatar.setAttribute('aria-hidden', 'true');
    avatar.textContent = Array.from(player.name.trim())[0]?.toUpperCase() ?? '?';
    const name = document.createElement('span');
    name.textContent = player.name;
    link.append(avatar, name);
    const description = document.createElement('p');
    description.className = 'status';
    description.textContent = detail;
    card.append(link, description);
    return card;
  }

  window.loadAssetHighlights = async (container, kind, key) => {
    const request = (requests.get(container) ?? 0) + 1;
    requests.set(container, request);
    container.textContent = 'Loading ownership highlights…';
    const url = kind === 'item' ? `/api/items/${encodeURIComponent(key)}/highlights`
      : `/api/companions/wiki/${encodeURIComponent(key)}/highlights`;
    try {
      const response = await fetch(url, { cache: 'no-store' });
      if (!response.ok) throw new Error(`Request failed (${response.status})`);
      const result = await response.json();
      if (requests.get(container) !== request) return;
      const acquired = result.recent ? `Acquired ${new Date(result.recent.acquiredAt).toLocaleString()}` : '';
      const quantity = result.top ? `${BigInt(result.top.quantity).toLocaleString()} owned` : '';
      container.replaceChildren(bubble('Recently acquired', result.recent, acquired), bubble('Most owned', result.top, quantity));
    } catch (error) {
      if (requests.get(container) !== request) return;
      console.error('Could not load ownership highlights:', error);
      container.textContent = 'Could not load ownership highlights.';
    }
  };
})();
