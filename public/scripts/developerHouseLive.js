(() => {
  const overviewTab = document.querySelector('#developerTabOverview');
  const liveTab = document.querySelector('#developerTabHouseLive');
  const overview = document.querySelector('#developerOverview');
  const live = document.querySelector('#developerHouseLive');
  const deletionsTab = document.querySelector('#developerTabDeletions');
  const deletions = document.querySelector('#developerDeletions');
  const tabs = [[overviewTab, overview], [liveTab, live], [deletionsTab, deletions]];
  const form = document.querySelector('#houseLiveSearch');
  const query = document.querySelector('#houseLiveQuery');
  const status = document.querySelector('#houseLiveStatus');
  const players = document.querySelector('#houseLivePlayers');
  const more = document.querySelector('#houseLiveMore');
  const game = document.querySelector('#houseLiveGame');
  let active = false;
  let selected = null;
  let next = null;
  let search = '';
  let searchVersion = 0;
  let selectionVersion = 0;
  let loading = false;
  let lastKey = '';
  let movesNode = null;
  let runoutsNode = null;
  let boardNode = null;
  let boardPredictionNode = null;
  let playerCardsNode = null;
  let playerPredictionNode = null;
  let predictionCardsKey = '';
  let lastMatch = null;

  function element(tag, text = '', className = '') {
    const node = document.createElement(tag);
    node.textContent = text;
    node.className = className;
    return node;
  }

  function percent(value) {
    return `${(value * 100).toFixed(2)}%`;
  }

  function signed(value) {
    const rounded = Math.round(value);
    return `${rounded > 0 ? '+' : ''}${rounded.toLocaleString()}`;
  }

  async function get(url) {
    const response = await fetch(url, { cache: 'no-store' });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || `Request failed (${response.status})`);
    return data;
  }

  function showTab(chosen) {
    active = chosen === liveTab;
    for (const [tab, panel] of tabs) {
      panel.classList.toggle('hidden', tab !== chosen);
      tab.setAttribute('aria-selected', String(tab === chosen));
      tab.tabIndex = tab === chosen ? 0 : -1;
    }
    if (active) {
      if (!players.children.length) void searchPlayers();
      if (selected) void refresh();
    }
  }

  async function searchPlayers(append = false) {
    if (!append) {
      search = query.value.trim();
      next = null;
      players.replaceChildren();
    }
    const version = ++searchVersion;
    more.classList.add('hidden');
    status.textContent = 'Loading players…';
    const params = new URLSearchParams({ search });
    if (append && next) params.set('after', next);
    try {
      const data = await get(`/api/developer/house-learns/players?${params}`);
      if (version !== searchVersion) return;
      for (const player of data.players) {
        const button = element('button', `${player.name} (${player.id})`, 'btn secondary-btn');
        button.type = 'button';
        button.addEventListener('click', () => {
          selected = player;
          selectionVersion++;
          lastKey = '';
          lastMatch = null;
          game.replaceChildren();
          void refresh();
        });
        players.append(button);
      }
      next = data.next;
      more.classList.toggle('hidden', !next);
      status.textContent = players.children.length ? 'Select a player to view their game.' : 'No players found.';
    } catch (error) {
      if (version === searchVersion) status.textContent = `Could not search players: ${error.message}`;
    }
  }

  function cards(items, className = 'bj-cards') {
    const node = element('div', '', className);
    items.forEach(card => node.append(card ? window.pokerCards.face(card) : window.pokerCards.empty()));
    return node;
  }

  function cardOdds(item) {
    const node = element('div', '', 'house-live-card-odds');
    node.append(window.pokerCards.face(item.card), element('span', percent(item.probability)));
    return node;
  }

  const moves = ['Fold', 'Check', 'Call', 'Raise', 'All-in'];

  function voteList(votes) {
    const list = element('div', '', 'house-live-move-list');
    moves.map(move => votes.find(vote => vote.move === move) ?? { move, share: 0, available: false })
      .sort((a, b) => b.share - a.share || Number(b.available !== false) - Number(a.available !== false))
      .forEach((vote, index) => {
        const unavailable = vote.available === false || (vote.available === undefined && vote.share === 0);
        const chip = element('span', `${vote.move} ${percent(vote.share)}`, index === 0 && vote.share > 0 ? 'top' : unavailable || vote.restricted ? 'unavailable' : '');
        if (unavailable) chip.setAttribute('title', 'Not a legal move in this spot');
        else if (vote.restricted) chip.setAttribute('title', 'Held back: with deep stacks Prestigious only commits most of its stack when it expects to win at least 90% of the time when called (less as stacks get short; push-or-fold at 12 big blinds or fewer)');
        list.append(chip);
      });
    return list;
  }

  const sigma = value => typeof value === 'number' ? `${value.toFixed(1)}σ` : 'only move';

  function anticipations(pondering) {
    const box = element('div', '', 'house-live-anticipations');
    box.append(element('span', `Pondering during the player's turn: ${pondering.simulations.toLocaleString()} runouts simulated (${pondering.kept.toLocaleString()} kept) over ${(pondering.ms / 1000).toFixed(1)}s, still thinking…`, 'muted-note'));
    for (const item of pondering.anticipations ?? []) {
      box.append(element('strong', `${item.label}:`));
      if (item.closes) {
        box.append(element('span', 'The betting round would end; Prestigious decides after the next card is revealed.', 'muted-note'));
        continue;
      }
      if (!item.rounds) {
        box.append(element('span', 'Starting to anticipate…', 'muted-note'));
        continue;
      }
      box.append(voteList(item.votes), element('span', `Predicted reply: ${item.leaning ?? 'undecided'} · ${item.rounds} rounds · lead over runner-up ${sigma(item.certainty)}`, 'muted-note'));
    }
    return box;
  }

  function moveOdds(match) {
    const state = match.game;
    const live = match.thinking;
    const last = [...match.reasoning].reverse().find(entry => entry.hand === state.hand && entry.thinking);
    const source = live ?? (match.pondering ? null : last?.thinking);
    const box = element('div', '', 'house-live-moves');
    if (match.pondering) box.append(anticipations(match.pondering));
    if (!source || !source.votes.length) {
      if (live) box.append(element('span', 'Prestigious is starting to think…', 'muted-note'));
      else if (!match.pondering) box.append(element('span', 'No deliberation recorded this hand yet.', 'muted-note'));
      return box;
    }
    const seconds = (source.ms / 1000).toFixed(1);
    const reused = source.pondered ? ` · ${source.pondered.toLocaleString()} reused from pondering` : '';
    const carried = source.anticipated ? ` · continued ${source.anticipated} rounds anticipated during the player's turn` : '';
    const stops = { confident: 'clear best move', indifferent: 'top moves too close to matter', time: 'time limit reached' };
    box.append(voteList(source.votes), element('span', live
      ? `Thinking… ${seconds}s · ${source.rounds} rounds · ${source.simulations.toLocaleString()} runouts${reused}${carried}`
      : `Last decision (${last.street}): thought ${seconds}s over ${source.rounds} rounds · ${source.simulations.toLocaleString()} runouts${reused}${carried}`, 'muted-note'));
    if (live && source.leaning) box.append(element('span', `Currently favours: ${source.leaning}`, 'muted-note'));
    if (source.required !== undefined) {
      box.append(element('span', `Lead over runner-up: ${sigma(source.certainty)} (needs ${source.required.toFixed(1)}σ)${source.stopped ? ` — stopped: ${stops[source.stopped]}` : ''}`, 'muted-note'));
    }
    return box;
  }

  const outcome = result => result === 1 ? 'Prestigious wins' : result === 0 ? 'player wins' : 'split pot';

  function runoutsView(runouts, heading) {
    const box = element('div', '', 'house-live-runouts');
    if (!runouts?.total) return box;
    box.append(element('strong', `${heading}: ${runouts.total.toLocaleString()} runouts, each with a player hand drawn from the predicted range and random unseen community cards`));
    if (runouts.playerHands.length) {
      box.append(element('span', 'Player hands simulated most (share of runouts · Prestigious equity against it):', 'muted-note'));
      const hands = element('div', '', 'house-live-hands');
      for (const hand of runouts.playerHands) {
        const group = element('div', '', 'house-live-hand');
        group.append(cards(hand.cards), element('span', `${hand.label} · ${percent(hand.share)} · ${percent(hand.equity)}`));
        hands.append(group);
      }
      box.append(hands);
    }
    for (const [list, label] of [[runouts.bestNext, 'Next community cards that help Prestigious most'], [runouts.worstNext, 'Next community cards that hurt Prestigious most']]) {
      if (!list?.length) continue;
      box.append(element('span', `${label} (Prestigious equity when it comes · share of runouts):`, 'muted-note'));
      const odds = element('div', '', 'house-live-odds');
      for (const item of list) {
        const node = element('div', '', 'house-live-card-odds');
        node.append(window.pokerCards.face(item.card), element('span', `${percent(item.equity)} · ${percent(item.share)}`));
        odds.append(node);
      }
      box.append(odds);
    }
    if (runouts.examples.length) {
      box.append(element('span', 'Latest simulated runouts:', 'muted-note'));
      const list = element('div', '', 'house-live-examples');
      for (const example of runouts.examples) {
        const row = element('div', '', 'house-live-example');
        row.append(element('span', 'Player'), cards(example.player), element('span', 'Board'), cards(example.board), element('span', outcome(example.result)));
        list.append(row);
      }
      box.append(list);
    }
    return box;
  }

  function liveRunouts(match) {
    if (match.thinking?.runouts) return runoutsView(match.thinking.runouts, 'Simulating now');
    if (match.pondering?.runouts) return runoutsView(match.pondering.runouts, "Simulating during the player's turn");
    return element('div');
  }

  function updateMoveOdds(match) {
    if (movesNode) movesNode.replaceChildren(...moveOdds(match).children);
    if (runoutsNode) runoutsNode.replaceChildren(...liveRunouts(match).children);
    updatePrediction(match);
  }

  function updatePrediction(match) {
    if (!boardNode || !boardPredictionNode || !playerCardsNode || !playerPredictionNode) return;
    const state = match.game;
    const snapshot = match.preview ?? match.reasoning.at(-1);
    const current = snapshot?.hand === state.hand ? snapshot : null;
    const sameCard = (a, b) => a.rank === b.rank && a.suit === b.suit;
    const valid = prediction => prediction && typeof prediction.boardPattern === 'string' &&
      state.board.every(card => prediction.board.slice(0, state.board.length).some(shown => sameCard(card, shown)));
    const liveRunout = match.thinking?.runouts ?? match.pondering?.runouts;
    const candidates = liveRunout?.total ? [liveRunout.prediction] : [match.preview?.estimate.scenario];
    const prediction = candidates.find(valid);
    const guess = prediction ? { cards: prediction.player, label: prediction.label, probability: prediction.probability }
      : current?.estimate.opponentHands.find(hand =>
        !hand.cards.some(card => state.board.some(revealed => sameCard(card, revealed))));
    const remaining = prediction?.board.slice(state.board.length) ?? [];
    const cardsKey = JSON.stringify([state.board, remaining, guess?.cards, state.showdown]);
    if (cardsKey !== predictionCardsKey) {
      predictionCardsKey = cardsKey;
      const winning = window.pokerCards.winningCards(state.showdown);
      const face = card => window.pokerCards.highlight(window.pokerCards.face(card), winning, card);
      boardNode.replaceChildren(...state.board.map(face));
      for (let i = 0; i < 5 - state.board.length; i++) {
        if (remaining[i]) {
          const guessCard = element('div', '', 'house-live-card-odds');
          guessCard.append(window.pokerCards.face(remaining[i]), element('span', 'Guess'));
          boardNode.append(guessCard);
        } else boardNode.append(window.pokerCards.empty());
      }
      playerCardsNode.replaceChildren(...(guess ? guess.cards.map(card => window.pokerCards.face(card)) : [window.pokerCards.back(), window.pokerCards.back()]));
    }
    boardPredictionNode.textContent = prediction
      ? `Most likely final board pattern: ${prediction.boardPattern} · ${percent(prediction.boardProbability)} given the guessed player cards. Exact deals can be equally likely; the board percentage is not the chance of these exact cards.`
      : 'No compatible board guess available. Revealed community cards are actual.';
    playerPredictionNode.textContent = guess
      ? prediction
        ? `Most likely player cards${guess.label ? ` (${guess.label})` : ''}: ${percent(guess.probability)} for these exact cards`
        : `Most likely player hand class${guess.label ? ` (${guess.label})` : ''}: ${percent(guess.probability)} of the range${match.preview ? '' : ' at last decision'}`
      : 'No estimate available';
  }

  const MIX_REASONS = {
    trap: ' — slow-playing a strong hand (a trap)',
    bluff: ' — a bluff with a weak hand, so its bets are not always strong',
    mix: ' — a close alternative mixed in to stay unpredictable'
  };

  function actionTags(item) {
    const tags = [item.overbet ? 'overbet' : item.large ? 'large' : '', item.reraised ? 're-raised' : '',
      item.speed && item.speed !== 'normal' ? item.speed : ''].filter(Boolean);
    return tags.length ? ` (${tags.join(', ')})` : '';
  }

  function logEntry(entry, row = element('li')) {
    const adjusted = entry.plan?.callEquity ?? entry.estimate.strength + entry.foldAdjustment + entry.context.adjustment;
    row.append(
      element('strong', `Hand ${entry.hand} · ${entry.street} · ${entry.reason}${entry.target === null ? '' : ` to ${entry.target}`}`),
      element('p', `Equity ${percent(entry.estimate.strength)}; adjusted equity when calling ${percent(adjusted)}; call ${entry.call}; contestable pot ${entry.pot}; pot odds ${percent(entry.potOdds)}.`)
    );
    if (entry.thinking) {
      row.append(element('p', `Thought for ${(entry.thinking.ms / 1000).toFixed(1)}s over ${entry.thinking.rounds} rounds (${entry.thinking.simulations.toLocaleString()} runouts${entry.thinking.pondered ? `, ${entry.thinking.pondered.toLocaleString()} reused from pondering during the player's turn` : ''}). Move confidence: ${entry.thinking.votes.map(vote => `${vote.move} ${percent(vote.share)}`).join(', ')}.`));
    }
    if (entry.thinking?.runouts) row.append(runoutsView(entry.thinking.runouts, 'Runouts simulated for this decision'));
    if (entry.plan) {
      row.append(element('p', `Predicted best move: ${entry.plan.best.label} (estimated match-win chance ${percent(entry.plan.best.matchWin)}, ${signed(entry.plan.best.ev)} chips expected). Played: ${entry.plan.chosen.label}${entry.plan.mixed ? MIX_REASONS[entry.plan.mix ?? 'mix'] : ''}. Expected fold rate to a half-pot bet: ${percent(entry.plan.foldRate)}.`));
      if (entry.plan.notes?.length) {
        const notes = element('ul', '', 'house-live-notes');
        entry.plan.notes.forEach(note => notes.append(element('li', note)));
        row.append(element('p', 'Strategy:'), notes);
      }
      const table = element('table', '', 'house-live-plan');
      const head = element('tr');
      ['Option', 'Match-win chance', 'Chip EV', 'Player folds', 'Equity if continued', 'Later streets'].forEach(text => head.append(element('th', text)));
      table.append(head);
      for (const option of [...entry.plan.options].sort((a, b) => b.matchWin - a.matchWin)) {
        const line = element('tr', '', option.label === entry.plan.best.label ? 'best' : '');
        [option.restricted ? `${option.label} (held back)` : option.label, percent(option.matchWin), signed(option.ev), percent(option.foldChance), percent(option.equity), option.future ? signed(option.future) : '—']
          .forEach(text => line.append(element('td', text)));
        table.append(line);
      }
      row.append(table);
    }
    row.append(
      element('p', `Fold adjustment ${percent(entry.foldAdjustment)}; contextual adjustment ${percent(entry.context.adjustment)}; roll ${percent(entry.roll)}; raise legal: ${entry.canRaise ? 'yes' : 'no'}.`),
      element('p', `Context: fold tendency ${percent(entry.context.foldRate)}, weak-raise tendency ${percent(entry.context.weakRaiseRate)} from ${entry.context.revealedRaises.toFixed(1)} weighted raises, weak-check tendency ${percent(entry.context.weakCheckRate)} from ${entry.context.revealedChecks.toFixed(1)} weighted checks.`),
      element('p', `Bot cards: ${entry.hole.map(card => `${card.rank}${card.suit}`).join(', ')}; board: ${entry.board.map(card => `${card.rank}${card.suit}`).join(', ') || 'none'}. Shuffle ${entry.shuffle}; ${entry.remaining} undealt; ${entry.knownDiscards.length} known discarded cards. Observed actions: ${entry.observations.map(item => `${item.street} ${item.move}${actionTags(item)}`).join(', ') || 'none'}.`)
    );
    return row;
  }

  function render(match) {
    game.replaceChildren();
    movesNode = null;
    runoutsNode = null;
    boardNode = null;
    boardPredictionNode = null;
    playerCardsNode = null;
    playerPredictionNode = null;
    predictionCardsKey = '';
    if (!match) {
      game.append(element('p', 'No game found for this player.'));
      return;
    }
    const state = match.game;
    const snapshot = match.preview ?? match.reasoning.at(-1);
    const table = element('div', '', 'poker-table house-poker-table');
    const info = element('div', '', 'poker-info');
    info.append(
      element('strong', `${selected.name} · hand ${state.hand} · ${state.stage}`),
      element('span', `Pot ${state.pot.toLocaleString()} · ${match.status} · shuffle ${match.shuffle} · ${match.remaining} cards undealt`)
    );
    const showdown = state.showdown;
    const winning = window.pokerCards.winningCards(showdown);
    const face = card => window.pokerCards.highlight(window.pokerCards.face(card), winning, card);
    const madeHand = (made, won) => element('span', `${made.description}${won ? (showdown.winner === 'split' ? ' · split pot' : ' · wins') : ''}`, won ? 'poker-made-hand won' : 'poker-made-hand');
    if (showdown) table.classList.add('poker-showdown');
    const board = boardNode = element('div', '', 'bj-cards poker-community');
    table.append(info);
    if (state.pot > 0) table.append(window.pokerCards.chips(state.pot, 'Pot', 10, false));
    table.append(board, boardPredictionNode = element('p', '', 'muted-note'));
    const seats = element('div', '', 'lobby-seats house-poker-seats');
    const botSeat = element('div', '', 'lobby-seat');
    const botCards = element('div', '', 'bj-cards poker-hole');
    botCards.append(...state.bot.hole.map(face));
    botSeat.append(element('strong', 'Prestigious (actual)'), element('span', `Chips ${state.bot.chips.toLocaleString()} · bet ${state.bot.bet.toLocaleString()}`));
    if (state.bot.bet > 0) botSeat.append(window.pokerCards.chips(state.bot.bet, 'Bet', 6));
    botSeat.append(botCards);
    if (showdown) botSeat.append(madeHand(showdown.bot, showdown.winner !== 'player'));
    botSeat.append(movesNode = moveOdds(match));
    const playerSeat = element('div', '', 'lobby-seat');
    const playerCards = playerCardsNode = element('div', '', 'bj-cards poker-hole');
    playerSeat.append(element('strong', `${selected.name} (bot estimate)`), element('span', `Chips ${state.player.chips.toLocaleString()} · bet ${state.player.bet.toLocaleString()}`));
    if (state.player.bet > 0) playerSeat.append(window.pokerCards.chips(state.player.bet, 'Bet', 6));
    playerSeat.append(playerCards, playerPredictionNode = element('span', '', 'muted-note'));
    if (showdown) playerSeat.append(element('span', 'Revealed at showdown:', 'muted-note'), madeHand(showdown.player, showdown.winner !== 'house'));
    seats.append(botSeat, playerSeat);
    table.append(seats);
    const latest = element('section', '', 'house-live-latest');
    const last = match.reasoning.at(-1);
    latest.append(element('h3', 'Latest decision'));
    if (last) logEntry(last, latest);
    else latest.append(element('p', 'No bot decision has been recorded yet.'));
    runoutsNode = element('section', '', 'house-live-latest house-live-runouts');
    runoutsNode.append(...liveRunouts(match).children);
    game.append(table, latest, runoutsNode, element('p', state.message));
    updatePrediction(match);

    if (!snapshot) {
      game.append(element('p', 'No bot estimate or decision has been recorded yet.'));
      return;
    }
    const actions = snapshot.observations.filter(item => item.move !== 'fold')
      .map(item => `${item.street} ${item.move === 'raise' ? `${item.overbet ? 'overbet ' : item.large ? 'large ' : 'small '}raise` : item.facing ? 'call' : 'check'}${item.speed && item.speed !== 'normal' ? ` (${item.speed})` : ''}`);
    const rangeDescription = actions.length
      ? `Player actions this hand: ${actions.join(', ')}. Every possible holding is weighted by how likely it is to take each action, using learned hand strength and starting-hand tendencies from completed hands in the same situation (recent hands count extra; blended with shared data and defaults), how fast they acted, and the board at that street.`
      : 'No player action has been observed in this hand yet; every possible holding is weighted equally.';
    game.append(
      element('h3', `${match.preview ? 'Current position estimate' : 'Bot estimate at its last decision'} · hand ${snapshot.hand}, ${snapshot.street}`),
      element('p', `Estimated bot equity ${percent(snapshot.estimate.strength)} · estimated player equity ${percent(1 - snapshot.estimate.strength)} (ties split). Based on ${snapshot.estimate.samples} simulated runouts against the predicted range.`),
      element('p', match.preview
        ? 'This independent preview uses the same model but is not a recorded bot decision. Unseen discarded cards remain unknown; the bot does not inspect the actual deck.'
        : 'This is the last decision estimate and may precede the current board. Unseen discarded cards remain unknown; the bot does not inspect the actual deck.'),
      element('p', `Known discarded cards: ${snapshot.knownDiscards.map(card => `${card.rank}${card.suit}`).join(', ') || 'none'}.`),
      element('p', rangeDescription)
    );
    if (snapshot.estimate.opponentRange?.length) {
      game.append(element('h4', 'Predicted player holding'));
      const range = element('ul', '', 'house-live-range');
      snapshot.estimate.opponentRange.slice(0, 8).forEach(item => range.append(element('li', `${item.label}: ${percent(item.probability)}`)));
      game.append(range);
    }
    game.append(element('h4', 'Most likely player hands'));
    const hands = element('div', '', 'house-live-hands');
    for (const hand of snapshot.estimate.opponentHands) {
      const group = element('div', '', 'house-live-hand');
      group.append(cards(hand.cards), element('span', `${hand.label ? `${hand.label} · ` : ''}${percent(hand.probability)}`));
      hands.append(group);
    }
    game.append(hands);
    if (snapshot.estimate.nextCards.length) {
      game.append(
        element('h4', 'Possible next community cards'),
        element('p', 'Percentages estimate each card’s chance of being the next card in this position. Cards below are alternatives, not a predicted sequence.')
      );
      const odds = element('div', '', 'house-live-odds');
      snapshot.estimate.nextCards.forEach(item => odds.append(cardOdds(item)));
      game.append(odds);
    }
    game.append(element('h3', 'Live decision log'), element('p', 'Latest 30 decisions for this match, newest first.'));
    if (!match.reasoning.length) game.append(element('p', 'No bot decision has been recorded yet.'));
    const logs = element('ol', '', 'developer-log-list');
    for (const entry of [...match.reasoning].reverse()) {
      logs.append(logEntry(entry));
    }
    game.append(logs);
  }

  function updateStatus(player) {
    status.textContent = lastMatch?.thinking
      ? `Watching ${player.name} (${player.id}); Prestigious is thinking, updating live.`
      : lastMatch?.pondering
        ? `Watching ${player.name} (${player.id}); Prestigious is pondering during the player's turn, updating live.`
        : `Watching ${player.name} (${player.id}); updates every second.`;
  }

  let liveLoading = false;
  // Polls the bot's in-memory thinking several times a second; reloads the full game whenever it moves on.
  async function refreshLive() {
    if (!active || !selected || liveLoading || loading || lastMatch?.status !== 'active') return;
    liveLoading = true;
    const version = selectionVersion;
    const player = selected;
    const match = lastMatch;
    try {
      const { live } = await get(`/api/developer/house-learns/live-bot?match=${encodeURIComponent(match.id)}`);
      if (version !== selectionVersion || match !== lastMatch) return;
      if ((live && live.revision !== match.revision) || (!live && (match.thinking || match.pondering))) {
        void refresh();
        return;
      }
      match.thinking = live?.thinking ?? null;
      match.pondering = live?.pondering ?? null;
      updateMoveOdds(match);
      updateStatus(player);
    } catch {
      // The full refresh reports errors; a missed live tick is retried shortly.
    } finally {
      liveLoading = false;
    }
  }

  async function refresh() {
    if (!active || !selected || loading) return;
    loading = true;
    const version = selectionVersion;
    const player = selected;
    try {
      const params = new URLSearchParams();
      if (lastMatch) {
        params.set('match', lastMatch.id);
        params.set('revision', String(lastMatch.revision));
        params.set('status', lastMatch.status);
      }
      const suffix = params.toString() ? `?${params}` : '';
      const data = await get(`/api/developer/house-learns/players/${encodeURIComponent(player.id)}/live${suffix}`);
      if (version !== selectionVersion) return;
      if (data.unchanged) {
        updateStatus(player);
        return;
      }
      const match = data.match;
      lastMatch = match;
      const key = match ? `${match.id}:${match.revision}:${match.status}` : 'none';
      if (key !== lastKey) {
        render(match);
        lastKey = key;
      } else if (match) updateMoveOdds(match);
      updateStatus(player);
    } catch (error) {
      if (version === selectionVersion) status.textContent = `Could not load the live game: ${error.message}`;
    } finally {
      loading = false;
      if (version !== selectionVersion && active && selected) void refresh();
    }
  }

  for (const [index, [tab]] of tabs.entries()) {
    tab.addEventListener('click', () => showTab(tab));
    tab.addEventListener('keydown', event => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      const [target] = tabs[event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1
        : (index + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length];
      showTab(target);
      target.focus();
    });
  }
  form.addEventListener('submit', event => { event.preventDefault(); void searchPlayers(); });
  more.addEventListener('click', () => { if (next) void searchPlayers(true); });
  let lastPoll = 0;
  window.setInterval(() => {
    if (!active || !selected) return;
    if (Date.now() - lastPoll >= 1000) {
      lastPoll = Date.now();
      void refresh();
    } else void refreshLive();
  }, 200);
})();
