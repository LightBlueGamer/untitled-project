window.pokerCards = {
  face(card) {
    const node = document.createElement('div');
    node.className = `bj-card${card.suit === '♥' || card.suit === '♦' ? ' red' : ''}`;
    node.setAttribute('aria-label', `${card.rank} ${card.suit}`);
    for (const className of ['corner top', 'pip', 'corner bottom']) {
      const part = document.createElement('span');
      part.className = className;
      part.textContent = className === 'pip' ? card.suit : `${card.rank}\n${card.suit}`;
      part.setAttribute('aria-hidden', 'true');
      node.append(part);
    }
    return node;
  },
  back() {
    const node = document.createElement('div');
    node.className = 'bj-card back';
    node.setAttribute('aria-label', 'Hidden card');
    return node;
  },
  empty() {
    const node = document.createElement('div');
    node.className = 'bj-card empty';
    node.setAttribute('aria-label', 'Community card not yet dealt');
    return node;
  },
};

window.pokerCards.chipValues = [1000, 500, 100, 25, 5, 1];

/** Renders an amount as stacks of casino chip tokens, largest denomination first, with a few chips shown per stack. */
window.pokerCards.chips = (amount, label, maxShown = 10, caption = true) => {
  const node = document.createElement('div');
  node.className = 'poker-chips';
  node.setAttribute('role', 'img');
  node.setAttribute('aria-label', `${label}: ${amount.toLocaleString()} chips`);
  let left = amount;
  for (const value of window.pokerCards.chipValues) {
    const count = Math.floor(left / value);
    left -= count * value;
    if (!count) continue;
    const stack = document.createElement('div');
    stack.className = 'poker-chip-stack';
    stack.title = `${count} × ${value.toLocaleString()}`;
    // Each chip is drawn as a thin edge so the pile stays short but countable; the top chip's face shows the value.
    for (let i = 0; i < Math.min(count, maxShown); i++) {
      const edge = document.createElement('span');
      edge.className = `poker-chip-edge chip-${value}`;
      edge.setAttribute('aria-hidden', 'true');
      stack.append(edge);
    }
    const face = document.createElement('span');
    face.className = `poker-chip chip-${value}`;
    face.setAttribute('aria-hidden', 'true');
    face.textContent = value >= 1000 ? `${value / 1000}K` : String(value);
    stack.append(face);
    if (count > maxShown) {
      const more = document.createElement('span');
      more.className = 'poker-chip-count';
      more.textContent = `×${count}`;
      more.setAttribute('aria-hidden', 'true');
      stack.append(more);
    }
    node.append(stack);
  }
  if (caption) {
    const total = document.createElement('span');
    total.className = 'poker-chip-total';
    total.textContent = `${label} ${amount.toLocaleString()}`;
    node.append(total);
  }
  return node;
};

/** The cards that made the winning hand at a showdown (both hands on a split), keyed by rank and suit. */
window.pokerCards.winningCards = showdown => {
  if (!showdown) return new Set();
  const hands = showdown.winner === 'split' ? [showdown.player, showdown.bot] : [showdown.winner === 'player' ? showdown.player : showdown.bot];
  return new Set(hands.flatMap(hand => hand.cards.map(card => `${card.rank}${card.suit}`)));
};

window.pokerCards.highlight = (node, winning, card) => {
  if (winning.has(`${card.rank}${card.suit}`)) node.classList.add('winning-card');
  return node;
};

window.pokerCards.dealer = (playCard, isVisible) => {
  const interval = 130;
  const duration = 360;
  let hand = null;
  let boardCount = 0;
  let times = new Map();
  let timers = [];
  let sequenceEnd = 0;

  function reset() {
    timers.forEach(timer => window.clearTimeout(timer));
    timers = [];
    times = new Map();
    sequenceEnd = 0;
    hand = null;
    boardCount = 0;
  }

  function update(handNumber, boardLength, seatIds, fresh = false) {
    const now = Date.now();
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const first = hand === null;
    const newHand = !first && hand !== handNumber;
    if (newHand) {
      reset();
    }
    const deal = handNumber > 0 && (newHand || (first && fresh));
    const existingBoard = first && !fresh ? boardLength : boardCount;
    hand = handNumber;
    const keys = [];
    if (deal) {
      for (let card = 0; card < 2; card++) {
        for (const id of seatIds) keys.push(`hole:${id}:${card}`);
      }
    }
    for (let i = existingBoard; i < boardLength; i++) keys.push(`board:${i}`);
    boardCount = boardLength;
    if (!keys.length) return;
    if (reduced) {
      if (isVisible()) playCard();
      return;
    }
    const start = Math.max(now, sequenceEnd);
    let time = start;
    keys.forEach((key, index) => {
      if (index && (key === 'board:3' || key === 'board:4')) time += 220;
      times.set(key, time);
      timers.push(window.setTimeout(() => {
        if (isVisible()) playCard();
      }, Math.max(0, time - now)));
      time += interval;
    });
    sequenceEnd = time;
  }

  function decorate(node, key) {
    const time = times.get(key);
    if (time === undefined) return node;
    const delay = time - Date.now();
    if (delay <= -duration) return node;
    node.classList.add('poker-dealt');
    node.style.animationDelay = `${delay}ms`;
    return node;
  }

  return { update, decorate, reset };
};
