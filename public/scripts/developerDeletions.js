(() => {
  const list = document.querySelector('#deletionRequests');
  const status = document.querySelector('#deletionRequestsStatus');
  const reasons = { not_playing: 'No longer playing', privacy: 'Privacy', starting_over: 'Starting over', other: 'Other' };

  function element(tag, text = '', className = '') {
    const node = document.createElement(tag);
    node.textContent = text;
    node.className = className;
    return node;
  }

  const formatDate = value => new Date(value).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

  function openText({ trades, auctions, bets }) {
    const mark = count => count ? `${count} open` : 'none';
    return `Trades: ${mark(trades)} · Auctions: ${mark(auctions.selling + auctions.leading)} · Bets: ${mark(Object.values(bets).reduce((sum, count) => sum + count, 0))}`;
  }

  async function review(request, action, message, buttons) {
    buttons.forEach(button => { button.disabled = true; });
    try {
      const response = await fetch(`/api/developer/deletion-requests/${encodeURIComponent(request.id)}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
        body: JSON.stringify({ action, ...(message ? { message } : {}) }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || `Request failed (${response.status})`);
      await load();
    } catch (error) {
      status.textContent = `Could not save. ${error.message}`;
      buttons.forEach(button => { button.disabled = false; });
    }
  }

  function card(request) {
    const node = element('article', '', 'deletion-request');
    const pending = request.status === 'pending';
    node.append(
      element('h3', `${request.name} (${request.playerId})`),
      element('p', pending ? `Sent ${formatDate(request.createdAt)}` : `Deletes ${formatDate(request.deleteAfter)}`),
      element('p', `First seen: ${request.firstSeen ?? 'Unknown'} · Prestige ${request.prestige} · Level ${request.level} · $${request.balance.toLocaleString()}`),
      element('p', `Reason: ${reasons[request.reason] ?? 'Not given'}`),
    );
    if (request.note) node.append(element('p', `Note: “${request.note}”`));
    node.append(element('p', openText(request.blockers), request.blockers.clear ? '' : 'deletion-warning'));
    if (request.blocked) node.append(element('p', 'Waiting: something was still open on the deletion date.', 'deletion-warning'));
    const label = element('label', pending ? 'Message if declined (optional)' : 'Message to the player (optional)');
    const message = element('input', '', 'search');
    message.maxLength = 500;
    label.append(message);
    const actions = element('div', '', 'deletion-actions');
    const decline = element('button', pending ? 'Decline' : 'Stop deletion', 'btn secondary-btn');
    decline.type = 'button';
    const buttons = [decline];
    decline.addEventListener('click', () => void review(request, 'decline', message.value.trim(), buttons));
    actions.append(decline);
    if (pending) {
      const accept = element('button', 'Accept: delete in 7 days', 'btn');
      accept.type = 'button';
      accept.disabled = !request.blockers.clear;
      buttons.push(accept);
      accept.addEventListener('click', () => {
        if (window.confirm(`Delete all data of ${request.name} (${request.playerId}) in 7 days?`)) void review(request, 'approve', '', buttons);
      });
      actions.append(accept);
    }
    node.append(label, actions);
    return node;
  }

  async function load() {
    try {
      const response = await fetch('/api/developer/deletion-requests', { cache: 'no-store' });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || `Request failed (${response.status})`);
      list.replaceChildren(...data.requests.map(card));
      const waiting = data.requests.filter(request => request.status === 'pending').length;
      status.textContent = data.requests.length ? `${waiting} waiting · ${data.requests.length - waiting} scheduled` : 'No open requests.';
    } catch (error) {
      status.textContent = `Could not load deletion requests. ${error.message}`;
    }
  }

  document.querySelector('#refreshDebug').addEventListener('click', () => void load());
  document.querySelector('#developerTabDeletions').addEventListener('click', () => void load());
  void load();
})();
