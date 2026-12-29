/* global $, api, format, refreshBalance, sound */
(() => {
  const room = $('#houseRoom');
  const status = $('#houseStatus');
  const start = $('#houseStart');
  const wagerInput = $('#houseWager');
  const estimate = $('#houseEstimate');
  let match = null;
  let pool = null;
  let busy = false;
  let deadlineTimer;
  let thinkingTimer;
  let heard = null;
  const dealer = window.pokerCards.dealer(() => sound.card(), () => !$('#game-house-learns').classList.contains('hidden'));
  const money = value => `$${BigInt(value).toLocaleString()}`;
  const stages = { preflop: 'Pre-flop', flop: 'Flop', turn: 'Turn', river: 'River', between: 'Hand complete', finished: 'Tournament complete' };

  function updateEstimate() {
    if (pool === null) {
      estimate.textContent = '';
      return;
    }
    const wager = match?.status === 'active' ? String(match.game.wager) : wagerInput.value;
    if (!/^\d+$/.test(wager) || BigInt(wager) < 100n || BigInt(wager) > 4503599627370495n) {
      estimate.textContent = 'Enter a valid wager to see an estimated prize.';
      return;
    }
    const stake = BigInt(wager);
    const proportional = stake * 4n / 3n;
    const minimum = pool / 1000n;
    const share = proportional > minimum ? proportional : minimum;
    const prize = share < pool ? share : pool;
    estimate.textContent = `At the last displayed pool, a win pays ${money(prize)} from the pool plus your ${money(stake)} wager (${money(prize + stake)} total). The pool may change before settlement.`;
  }

  function element(tag, text, className = '') {
    const node = document.createElement(tag);
    node.textContent = text;
    node.className = className;
    return node;
  }

  function button(label, action, className = 'btn') {
    const node = element('button', label, className);
    node.type = 'button';
    node.addEventListener('click', action);
    return node;
  }

  function playAction(entry) {
    if (entry.move === 'fold') sound.fold();
    else if (entry.move === 'check') sound.knock();
    else sound.chips(entry.allIn ? 9 : entry.move === 'raise' ? 6 : 3);
  }

  // Plays sounds for Prestigious's moves that arrived since the last render, never replaying old ones.
  function playNewActions(game) {
    const key = `${match.id}:${game.hand}`;
    const actions = game.actions || [];
    if (heard && heard.key === key) {
      actions.slice(heard.count).filter(entry => entry.seat === 'house').forEach((entry, i) => {
        window.setTimeout(() => playAction(entry), i * 450);
      });
    } else if (heard && heard.id === match.id) {
      // A new hand started; blinds aren't logged, so only the house's opening move can be new.
      actions.filter(entry => entry.seat === 'house').forEach((entry, i) => window.setTimeout(() => playAction(entry), 600 + i * 450));
    }
    heard = { key, id: match.id, count: actions.length };
  }

  function render(data, fresh = false) {
    const previousId = match?.id;
    match = data.match;
    pool = BigInt(data.stats.pool);
    updateEstimate();
    if (previousId && previousId !== match?.id) dealer.reset();
    window.clearTimeout(deadlineTimer);
    window.clearTimeout(thinkingTimer);
    if (match?.status === 'active' && match.game?.botThinking) {
      thinkingTimer = setTimeout(() => window.refreshHouseLearns(true), 1000);
    }
    if (match?.status === 'active') {
      const delay = Math.max(1000, new Date(match.deadline).getTime() - Date.now() + 1000);
      deadlineTimer = setTimeout(() => window.refreshHouseLearns(), delay);
    }
    $('#housePool').textContent = money(data.stats.pool);
    $('#houseGames').textContent = BigInt(data.stats.games).toLocaleString();
    $('#houseWins').textContent = BigInt(data.stats.houseWins).toLocaleString();
    const active = match?.status === 'active';
    start.classList.toggle('hidden', active);
    room.replaceChildren();
    if (data.pending && BigInt(data.pending) > 0n) {
      room.append(element('p', `${money(data.pending)} is owed to you. It will be credited when your balance has room; refresh this game to claim it.`));
    }
    if (!match) {
      dealer.reset();
      return;
    }
    const game = match.game;
    if (!game) {
      dealer.reset();
      room.append(element('p', match.reason || 'Match unavailable.'));
      return;
    }
    playNewActions(game);
    dealer.update(game.hand, game.board.length, ['bot', 'player'], fresh);
    const table = element('div', '', 'poker-table house-poker-table');
    const info = element('div', '', 'poker-info');
    info.append(
      element('span', `Hand #${game.hand} · ${stages[game.stage]}`, 'eyebrow'),
      element('strong', `Pot ${format(game.pot)}`),
      element('span', `Blinds ${format(Math.ceil(game.blind / 2))} / ${format(game.blind)}`, 'muted-note')
    );
    const showdown = game.showdown;
    const winning = window.pokerCards.winningCards(showdown);
    const face = card => window.pokerCards.highlight(window.pokerCards.face(card), winning, card);
    const community = element('div', '', 'bj-cards poker-community');
    community.setAttribute('aria-label', 'Community cards');
    for (let i = 0; i < 5; i++) {
      community.append(game.board[i] ? dealer.decorate(face(game.board[i]), `board:${i}`) : window.pokerCards.empty());
    }
    table.append(info);
    if (game.pot > 0) table.append(window.pokerCards.chips(game.pot, 'Pot', 10, false));
    table.append(community);
    room.append(table);
    if (showdown) table.classList.add('poker-showdown');

    const seats = element('div', '', `lobby-seats house-poker-seats${showdown ? ' poker-showdown' : ''}`);
    for (const [name, seat, isPlayer] of [['Prestigious 🤖', game.bot, false], ['You', game.player, true]]) {
      const winner = !active && game.winner === (isPlayer ? 'player' : 'house');
      const currentTurn = active && game.stage !== 'between' && (isPlayer ? !game.botThinking : game.botThinking);
      const node = element('div', '', `lobby-seat${winner ? ' winner' : ''}${currentTurn ? ' turn' : ''}`);
      node.append(element('strong', name), window.pokerCards.chips(seat.chips, 'Stack'));
      if (seat.bet > 0) node.append(window.pokerCards.chips(seat.bet, 'Bet', 6));
      const cards = element('div', '', 'bj-cards poker-hole');
      cards.setAttribute('aria-label', `${name} cards`);
      const id = isPlayer ? 'player' : 'bot';
      const hole = seat.hole.length ? seat.hole.map(face) : [window.pokerCards.back(), window.pokerCards.back()];
      cards.append(...hole.map((card, i) => dealer.decorate(card, `hole:${id}:${i}`)));
      node.append(cards);
      const made = showdown?.[isPlayer ? 'player' : 'bot'];
      if (made) {
        const won = showdown.winner === 'split' || showdown.winner === (isPlayer ? 'player' : 'house');
        node.append(element('span', `${made.description}${won ? (showdown.winner === 'split' ? ' · split pot' : ' · wins') : ''}`, won ? 'poker-made-hand won' : 'poker-made-hand'));
      }
      if (!isPlayer && active && game.botThinking) node.append(element('span', 'Thinking…', 'muted-note house-thinking'));
      if (isPlayer && game.player.currentHand && !made) node.append(element('span', `Current hand: ${game.player.currentHand}`, 'muted-note'));
      seats.append(node);
    }
    room.append(seats);
    const result = element('div', '', 'poker-status');
    result.append(element('strong', game.message));
    room.append(result);
    if (!active) {
      room.append(element('p', `${match.reason || 'Match finished.'} ${match.status === 'player' ? `Prize: ${money(match.payout)}.` : ''}${BigInt(match.unclaimed) > 0n ? ` ${money(match.unclaimed)} remains to be credited.` : ''}`));
      return;
    }
    const actions = element('div', '', 'lobby-actions');
    if (game.botThinking) {
      result.append(element('span', 'Prestigious is thinking about its move…', 'muted-note house-thinking'));
    } else if (game.stage === 'between') {
      result.append(element('span', `Turn expires: ${new Date(match.deadline).toLocaleTimeString()}`, 'muted-note'));
      actions.append(button('Next hand', () => act('next')));
    } else {
      result.append(element('span', `Turn expires: ${new Date(match.deadline).toLocaleTimeString()}`, 'muted-note'));
      actions.append(button('Fold', () => act('fold'), 'btn danger'));
      actions.append(button(game.toCall ? `Call ${format(game.toCall)}${game.toCall >= game.player.chips ? ' (all-in)' : ''}` : 'Check', () => act('call')));
      if (game.maxRaiseTo > Math.max(game.player.bet, game.bot.bet)) {
        actions.append(raiseControls(game));
      }
    }
    actions.append(button('Forfeit match', () => {
      if (window.confirm('Forfeit the tournament and add your wager to the prize pool?')) act('forfeit');
    }, 'nav-link'));
    room.append(actions);
  }

  // Raise sizing as a share of the chips the player has behind, kept within the legal raise range.
  function raiseControls(game) {
    const { bet, chips } = game.player;
    const min = Math.min(game.minRaiseTo, game.maxRaiseTo);
    const max = game.maxRaiseTo;
    const clampTarget = value => Math.min(max, Math.max(min, Math.round(value)));
    const targetFor = percent => clampTarget(bet + Math.ceil(chips * percent / 100));
    const percentFor = target => Math.min(100, Math.max(1, Math.round((target - bet) / chips * 100)));
    const panel = element('div', '', 'house-raise');
    const slider = document.createElement('input');
    slider.type = 'range';
    slider.className = 'house-raise-slider';
    slider.min = '1';
    slider.max = '100';
    slider.step = '1';
    slider.setAttribute('aria-label', 'Raise size, percent of your chips');
    const input = document.createElement('input');
    input.type = 'number';
    input.className = 'search';
    input.min = String(min);
    input.max = String(max);
    input.step = '1';
    input.inputMode = 'numeric';
    input.setAttribute('aria-label', 'Raise to');
    const share = element('span', '', 'muted-note house-raise-share');
    const raise = button('Raise to', () => act('raise', clampTarget(Number(input.value) || min)));
    const describe = target => {
      share.textContent = `${percentFor(target)}% of your chips`;
      raise.textContent = `${target >= max ? 'All-in' : 'Raise to'} ${format(target)}`;
    };
    const show = target => {
      input.value = String(target);
      describe(target);
    };
    const setPercent = percent => {
      slider.value = String(percent);
      show(targetFor(percent));
    };
    slider.addEventListener('input', () => setPercent(Number(slider.value)));
    input.addEventListener('input', () => {
      const target = Number(input.value);
      if (!Number.isFinite(target) || target <= 0) return;
      // Leave what the player typed alone; only the slider and labels follow it.
      slider.value = String(percentFor(clampTarget(target)));
      describe(clampTarget(target));
    });
    const quick = element('div', '', 'house-raise-quick');
    for (const percent of [10, 25, 50]) quick.append(button(`${percent}%`, () => setPercent(percent), 'nav-link'));
    slider.value = String(percentFor(min));
    show(min);
    panel.append(slider, share, quick, input, raise, button(`All-in ${format(max)}`, () => act('raise', max), 'nav-link'));
    return panel;
  }

  window.refreshHouseLearns = async (preserveStatus = false) => {
    if (busy) return;
    busy = true;
    try {
      const data = await api('/house-learns');
      render(data);
      if (data.claimed) await refreshBalance();
      if (!preserveStatus) status.textContent = '';
    } catch (error) {
      status.textContent = `Could not load The House Learns: ${error.message}`;
    } finally { busy = false; }
  };

  async function act(action, amount) {
    if (busy || !match) return;
    busy = true;
    const game = match.game;
    if (action === 'fold') sound.fold();
    else if (action === 'call') {
      if (game.toCall) sound.chips(game.toCall >= game.player.chips ? 9 : 3);
      else sound.knock();
    } else if (action === 'raise') sound.chips(amount >= game.maxRaiseTo ? 9 : 6);
    try {
      const data = await api(`/house-learns/${encodeURIComponent(match.id)}/action`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
        body: JSON.stringify({ action, amount, revision: match.revision }),
      });
      if (data.expired) {
        status.textContent = 'Your turn expired. Refreshing match status.';
      } else {
        render(data);
        status.textContent = '';
      }
      await refreshBalance();
    } catch (error) {
      status.textContent = `${error.message} Refresh the game to check its current state.`;
    } finally {
      busy = false;
    }
    await window.refreshHouseLearns(true);
  }

  $('#housePlay').addEventListener('click', async () => {
    if (busy) return;
    busy = true;
    try {
      const data = await api('/house-learns/start', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
        body: JSON.stringify({ wager: Number(wagerInput.value) }),
      });
      render(data, true);
      status.textContent = '';
      await refreshBalance();
    } catch (error) {
      status.textContent = `${error.message} Refresh the game to check its current state.`;
    } finally { busy = false; }
  });
  $('#houseRefresh').addEventListener('click', () => window.refreshHouseLearns());
  wagerInput.addEventListener('input', updateEstimate);
  (window.siteReloadGuards ??= []).push(() => match?.status === 'active');
})();
