(() => {
  const find = id => document.querySelector(`#${id}`);
  const [status, current, currentTitle, currentText, currentAction, checks, checklist, recheck, form] = [
    'deletionStatus', 'deletionCurrent', 'deletionCurrentTitle', 'deletionCurrentText', 'deletionCurrentAction',
    'deletionChecks', 'deletionChecklist', 'deletionRecheck', 'deletionForm',
  ].map(find);
  const [reason, note, noteCount, understood, confirmation, submit] = [
    'deletionReason', 'deletionNote', 'deletionNoteCount', 'deletionUnderstood', 'deletionConfirmation', 'deletionSubmit',
  ].map(find);
  let clear = false;
  let busy = false;
  let declinedDismissed = false;
  let action = null;

  async function send(method, body) {
    const response = await fetch('/api/account-deletion', method === 'GET' ? { cache: 'no-store' } : {
      method, headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' }, body: JSON.stringify(body ?? {}),
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || `Request failed (${response.status})`);
    return data;
  }

  const formatDate = value => new Date(value).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

  function timeLeft(value) {
    const hours = Math.floor((new Date(value).getTime() - Date.now()) / 3_600_000);
    if (hours < 1) return 'Less than an hour left.';
    const days = Math.floor(hours / 24);
    const parts = [[days, 'day'], [hours % 24, 'hour']].filter(([count]) => count).map(([count, unit]) => `${count} ${unit}${count === 1 ? '' : 's'}`);
    return `${parts.join(' ')} left.`;
  }

  function updateSubmit() {
    submit.disabled = busy || !clear || !understood.checked || confirmation.value.trim() !== 'DELETE';
    noteCount.textContent = `${note.value.length}/500`;
  }

  function checkRow(label, problems, href) {
    const row = document.createElement('li');
    row.className = problems.length ? 'open' : 'done';
    const mark = document.createElement('span');
    mark.className = 'deletion-mark';
    mark.textContent = problems.length ? '!' : '✓';
    mark.setAttribute('aria-hidden', 'true');
    const name = document.createElement('strong');
    name.textContent = label;
    const text = document.createElement('span');
    text.textContent = problems.length ? problems.join(', ') : 'none open';
    row.append(mark, name, text);
    if (problems.length) {
      const link = document.createElement('a');
      link.className = 'btn secondary-btn';
      link.href = href;
      link.textContent = 'Open';
      link.setAttribute('aria-label', `Open ${label.toLowerCase()}`);
      row.append(link);
    }
    return row;
  }

  const counted = (count, one, many = `${one}s`) => count ? [`${count} ${count === 1 ? one : many}`] : [];

  function showChecks({ trades, auctions, bets, clear: isClear }) {
    clear = isClear;
    const games = [
      ...counted(bets.duels, 'battle or challenge', 'battles or challenges'), ...counted(bets.tables, 'casino table'),
      ...counted(bets.houseLearns, 'House Learns match', 'House Learns matches'), ...counted(bets.blackjack, 'Blackjack hand'),
    ];
    checklist.replaceChildren(
      checkRow('Trades', counted(trades, 'open trade'), '/trade'),
      checkRow('Auctions', [...counted(auctions.selling, 'active listing'), ...counted(auctions.leading, 'leading bid')], '/store'),
      checkRow('Bets', games, bets.duels && games.length === 1 ? '/battle' : '/casino'),
    );
  }

  function showCurrent(title, text, label, handler) {
    currentTitle.textContent = title;
    currentText.textContent = text;
    currentAction.textContent = label;
    action = handler;
    current.classList.remove('hidden');
  }

  async function cancel() {
    await send('DELETE');
    await load();
    status.textContent = 'Your request was cancelled. Your account stays as it is.';
  }

  async function load() {
    const { request, blockers } = await send('GET');
    showChecks(blockers);
    const declined = request?.status === 'declined' && !declinedDismissed;
    const showForm = !declined && (!request || request.status === 'declined');
    current.classList.add('hidden');
    if (request?.status === 'pending') {
      showCurrent('Waiting for review', `Sent ${formatDate(request.createdAt)}. A developer will look at it. You can keep playing as normal.`, 'Cancel request', cancel);
    } else if (request?.status === 'approved') {
      showCurrent(`Approved: deletion on ${formatDate(request.deleteAfter)}`,
        `${timeLeft(request.deleteAfter)} You can still play, but new trades, auctions, bids and bets are off.`, 'Keep my account', cancel);
    } else if (declined) {
      showCurrent('Request declined', request.message ? `Message from the developer: “${request.message}”` : 'A developer declined your request.',
        'Send a new one', async () => { declinedDismissed = true; await load(); });
    }
    checks.classList.toggle('hidden', !showForm);
    form.classList.toggle('hidden', !showForm);
    updateSubmit();
    status.textContent = '';
  }

  async function run(task, failure) {
    if (busy) return;
    busy = true;
    recheck.disabled = currentAction.disabled = true;
    updateSubmit();
    try { await task(); }
    catch (error) { status.textContent = `${failure} ${error.message}`; }
    finally {
      busy = false;
      recheck.disabled = currentAction.disabled = false;
      updateSubmit();
    }
  }

  for (const input of [note, understood, confirmation]) input.addEventListener('input', updateSubmit);
  recheck.addEventListener('click', () => void run(load, 'Could not check your account.'));
  currentAction.addEventListener('click', () => { if (action) void run(action, 'Could not update your request.'); });
  form.addEventListener('submit', event => {
    event.preventDefault();
    if (submit.disabled) return;
    void run(async () => {
      await send('POST', {
        reason: reason.value || null, note: note.value, understood: understood.checked, confirmation: confirmation.value.trim(),
      });
      form.reset();
      await load();
      current.scrollIntoView({ block: 'center' });
    }, 'Could not send your request.');
  });
  void authReady.then(auth => {
    if (auth.user) find('deletionAccount').textContent = `Signed in as ${auth.user.displayName || auth.user.username}`;
  });
  void run(load, 'Could not load your account.');
})();
