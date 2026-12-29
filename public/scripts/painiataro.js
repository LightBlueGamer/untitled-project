// Paniataro: Balatro-inspired poker scoring. Relies on globals from casino.js.
/* global $, api, balance, format, setBalance, selectGame, sound */
(() => {
  if (!location.pathname.startsWith('/beta/')) return;

  const handElement = $('#painiataroHand');
  const resultElement = $('#painiataroResult');
  const startControls = $('#painiataroStartControls');
  const actions = $('#painiataroActions');
  const checkpoint = $('#painiataroCheckpoint');
  const roundCleared = $('#painiataroRoundCleared');
  const lostOverlay = $('#painiataroLost');
  const bossChoice = $('#painiataroBossChoice');
  const playArea = $('#painiataroPlayArea');
  const betInput = $('#painiataroBet');
  const scoreButton = $('#painiataroScore');
  const discardButton = $('#painiataroDiscard');
  const startButton = $('#painiataroStart');
  const cashOutButton = $('#painiataroCashOut');
  const continueButton = $('#painiataroContinue');
  const nextRoundButton = $('#painiataroNextRound');
  const quitButtons = [$('#painiataroQuit'), $('#painiataroQuitCheckpoint')];
  const skinTriggers = [
    $('#painiataroSkinPlay'), $('#painiataroSkinCheckpoint'),
    $('#painiataroSkinCleared'), $('#painiataroSkinBoss'),
  ];
  const selected = new Set();
  const flippedPowers = new Set();
  let game = null;
  let busy = false;
  let renderedCardIds = new Set();
  let sortMode = 'value';
  let shopError = '';
  let deckOpen = false;
  let scoringCardIds = new Set();
  let renderedPowersSignature = null;
  let skinOpen = false;
  let skinSelection = null;

  (window.siteReloadGuards ??= []).push(() => busy
    || (Boolean(game?.active) && !$('#game-painiataro').classList.contains('hidden')));

  function setMessage(text, kind = '') {
    resultElement.textContent = text;
    resultElement.className = `plinko-result ${kind}`;
  }

  function setBusy(value) {
    busy = value;
    [scoreButton, discardButton, startButton, cashOutButton, continueButton, nextRoundButton, ...quitButtons]
      .forEach(button => { button.disabled = value; });
  }

  function syncActionState() {
    const status = game?.status;
    startButton.disabled = busy || Boolean(game?.active);
    scoreButton.disabled = busy || status !== 'playing';
    discardButton.disabled = busy || status !== 'playing' || Number(game?.discardsRemaining ?? 0) === 0;
    cashOutButton.disabled = busy || status !== 'checkpoint';
    continueButton.disabled = busy || status !== 'checkpoint' || !game?.shopResolved;
    nextRoundButton.disabled = busy || status !== 'round-cleared';
    quitButtons.forEach(button => {
      button.disabled = busy || !['playing', 'round-cleared', 'checkpoint'].includes(status);
    });
    [...handElement.children].forEach(card => {
      card.disabled = busy || status !== 'playing';
    });
    [...$('#painiataroBossOptions').children].forEach(button => {
      button.disabled = busy || status !== 'boss-select';
    });
    [...$('#painiataroOffers').children].forEach(offer => {
      offer.children[2].disabled = busy || status !== 'checkpoint' || Boolean(game?.shopResolved);
    });
    [...$('#painiataroReplaceCards').children].forEach(button => {
      button.disabled = busy || status !== 'checkpoint' || (game?.powers?.length ?? 0) < 5;
    });
    [...$('#painiataroSkinOptions').children].forEach(button => {
      button.disabled = busy || !game?.skinAvailable;
    });
    skinTriggers.forEach(button => { button.disabled = busy || !game?.skinAvailable; });
    $('#painiataroSkinConfirm').disabled = busy || !game?.skinAvailable || !skinSelection || game.skinCost <= 0;
    $('#painiataroSkinCancel').disabled = busy;
    [...$('#painiataroPowers').children].forEach((wrapper, slot) => {
      const power = game?.powers?.[slot];
      [...wrapper.children].forEach(button => {
        if (button.dataset.powerActivate) {
          button.disabled = busy || status !== 'playing' || !power?.available;
        }
      });
    });
    [...$('#painiataroPelts').children].forEach(button => {
      if (button.dataset.peltActivate) button.disabled = busy || status !== 'playing' || !button.dataset.available;
    });
    $('#painiataroSkipShop').disabled = busy || status !== 'checkpoint'
      || Boolean(game?.shopResolved) || (game?.powers?.length ?? 0) < 5;
  }

  function powerCard(power, slot) {
    const wrapper = document.createElement('div');
    wrapper.className = 'painiataro-power-card';
    const face = document.createElement('button');
    face.type = 'button';
    face.className = 'painiataro-card painiataro-power-face';
    if (flippedPowers.has(slot)) face.classList.add('flipped');
    const onCooldown = power.active && !power.available && (power.cooldownRounds ?? 0) > 0;
    if (onCooldown) face.classList.add('cooldown');
    if (onCooldown) face.dataset.cooldown = power.cooldownRounds === 1 ? '1 round' : `${power.cooldownRounds} rounds`;
    face.setAttribute('aria-label', `${power.name}, ${power.rarity}. ${power.ability}. ${flippedPowers.has(slot) ? 'Show front' : 'Show ability'}`);
    const content = document.createElement('span');
    if (flippedPowers.has(slot)) {
      content.className = 'painiataro-power-description';
      content.textContent = `${power.name} — ${power.ability}`;
    } else {
      content.className = 'painiataro-power-art';
      if (power.imageUrl) {
        const image = document.createElement('img');
        let fallback = power.thumbnailUrl ? power.imageUrl : null;
        image.addEventListener('error', () => {
          if (fallback) {
            console.error('Companion thumbnail failed to load; using the original image.');
            image.src = fallback;
            fallback = null;
          } else content.replaceChildren(document.createTextNode(power.name));
        });
        image.src = power.thumbnailUrl || power.imageUrl;
        image.alt = power.name;
        content.append(image);
      } else {
        content.textContent = power.name;
      }
    }
    face.append(content);
    face.addEventListener('click', () => {
      if (flippedPowers.has(slot)) flippedPowers.delete(slot);
      else flippedPowers.add(slot);
      renderPowers(true);
    });
    wrapper.append(face);
    const tooltip = document.createElement('span');
    tooltip.className = 'painiataro-power-tooltip';
    tooltip.setAttribute('role', 'tooltip');
    tooltip.textContent = `${power.name} · ${power.ability}`;
    if (typeof slot === 'number' && power.active && power.available) {
      const activate = document.createElement('button');
      activate.type = 'button';
      activate.className = 'nav-link painiataro-power-activate';
      activate.dataset.powerActivate = 'true';
      activate.textContent = 'Activate';
      activate.disabled = busy || !power.available;
      activate.addEventListener('click', async () => {
        if (power.key === 'sootsqueak' && selected.size !== 1) {
          setMessage('Select exactly one card to use Sootsqueak.', 'loss');
          return;
        }
        const next = await send('/power', { key: power.key, cardIds: [...selected] });
        if (next) setMessage(`${power.name} activated.`, 'win');
      });
      wrapper.append(activate);
    }
    wrapper.append(tooltip);
    return wrapper;
  }

  function renderPowers(force = false) {
    const powers = game?.powers ?? [];
    $('#painiataroPowerArea').classList.toggle('hidden', !game?.active);
    const signature = powers.map(power =>
      `${power.key}:${power.available}:${power.cooldownRounds}:${power.usedRound ?? ''}:${power.rippleRound ?? ''}`).join('|')
      + `:${(game?.pelts ?? []).map(power => `${power.key}:${power.available}`).join('|')}`;
    if (!force && signature === renderedPowersSignature) return;
    renderedPowersSignature = signature;
    const slots = [];
    for (let slot = 0; slot < 5; slot++) {
      if (powers[slot]) {
        slots.push(powerCard(powers[slot], slot));
      } else {
        const empty = document.createElement('div');
        empty.className = 'painiataro-power-empty';
        empty.textContent = 'Empty';
        slots.push(empty);
      }
    }
    $('#painiataroPowers').replaceChildren(...slots);
    const pelts = game?.pelts ?? [];
    const peltArea = $('#painiataroPelts');
    peltArea.classList.toggle('hidden', pelts.length === 0);
    const content = [];
    if (pelts.length) {
      const label = document.createElement('span');
      label.textContent = `Pelts: ${pelts.map(power => `${power.name} — ${power.ability}`).join(' · ')}`;
      content.push(label);
      for (const power of pelts) {
        if (!power.available) continue;
        const activate = document.createElement('button');
        activate.type = 'button';
        activate.className = 'nav-link painiataro-pelt-activate';
        activate.dataset.peltActivate = 'true';
        activate.dataset.available = 'true';
        activate.textContent = `Activate ${power.name} pelt`;
        activate.disabled = busy;
        activate.addEventListener('click', async () => {
          if (power.key === 'sootsqueak' && selected.size !== 1) {
            setMessage('Select exactly one card to use Sootsqueak.', 'loss');
            return;
          }
          const next = await send('/power', { key: power.key, cardIds: [...selected] });
          if (next) setMessage(`${power.name} pelt activated.`, 'win');
        });
        content.push(activate);
      }
    }
    peltArea.replaceChildren(...content);
  }

  function renderShop() {
    const resolved = Boolean(game?.shopResolved);
    $('#painiataroShop').classList.toggle('hidden', resolved);
    $('#painiataroShopMessage').textContent = shopError || (resolved ? 'Choice complete. Continue when ready.' : '');
    continueButton.disabled = busy || !resolved;
    const powers = game?.powers ?? [];
    const full = powers.length >= 5;
    $('#painiataroReplaceLabel').classList.toggle('hidden', powers.length === 0);
    $('#painiataroReplaceDescription').textContent = full
      ? 'Choose one of your cards to replace. The replaced card is not refunded.'
      : 'Your current companions:';
    $('#painiataroSkipShop').classList.toggle('hidden', !full);
    const replace = $('#painiataroReplaceSlot');
    let replaceSlot = Math.min(powers.length - 1, Math.max(0, Number(replace.value) || 0));
    replace.value = String(replaceSlot);
    const renderReplacementCards = () => {
      $('#painiataroReplaceCards').replaceChildren(...powers.map((power, index) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'painiataro-replace-card';
        button.classList.toggle('selected', full && index === replaceSlot);
        button.setAttribute('aria-pressed', String(full && index === replaceSlot));
        button.disabled = busy || !full;
        const title = document.createElement('strong');
        title.textContent = power.name;
        const rarity = document.createElement('small');
        rarity.textContent = `${power.rarity} · Slot ${index + 1}`;
        const ability = document.createElement('span');
        ability.textContent = power.ability;
        button.append(title, rarity, ability);
        button.addEventListener('click', () => {
          replaceSlot = index;
          replace.value = String(index);
          renderReplacementCards();
        });
        return button;
      }));
    };
    renderReplacementCards();
    $('#painiataroOffers').replaceChildren(...(game?.powerOffers ?? []).map(power => {
      const offer = document.createElement('div');
      offer.className = 'painiataro-offer';
      const card = powerCard(power, `offer-${power.key}`);
      const details = document.createElement('div');
      details.textContent = `${power.name} · ${power.rarity} · ${power.ability}`;
      const buy = document.createElement('button');
      buy.type = 'button';
      buy.className = 'btn';
      buy.textContent = `Buy ${format(power.cost)}`;
      buy.disabled = busy;
      buy.addEventListener('click', async () => {
        const body = { action: 'buy', key: power.key };
        if (full) body.replaceSlot = Number(replace.value);
        const next = await send('/shop', body);
        if (next) {
          flippedPowers.clear();
          setMessage(`Bought ${power.name} for ${format(power.cost)}.`, 'win');
        }
      });
      offer.append(card, details, buy);
      return offer;
    }));
  }

  function renderSkin() {
    const available = Boolean(game?.skinAvailable);
    if (!available) {
      skinOpen = false;
      skinSelection = null;
    }
    skinTriggers.forEach(button => {
      button.classList.toggle('hidden', !available);
      button.disabled = busy || !available;
      if (available) button.textContent = `Skin a companion · ${format(game.skinCost)}`;
    });
    $('#painiataroSkinArea').classList.toggle('hidden', !skinOpen);
    if (!skinOpen) return;
    $('#painiataroSkinCost').textContent = game.skinCost > 0
      ? `Cost: ${format(game.skinCost)} — 50% of your current cash-out pot, rounded up.`
      : 'Skinning requires a nonzero cash-out pot.';
    $('#painiataroSkinOptions').replaceChildren(...(game.powers ?? []).map(power => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'painiataro-skin-option';
      button.textContent = `${power.name} — ${power.ability}`;
      button.setAttribute('aria-pressed', String(skinSelection === power.key));
      button.disabled = busy;
      button.addEventListener('click', () => {
        skinSelection = power.key;
        renderSkin();
        syncActionState();
      });
      return button;
    }));
    $('#painiataroSkinConfirm').textContent = `Skin for ${format(game.skinCost)}`;
    syncActionState();
  }

  function selectedHandPreview(cards) {
    if (cards.length === 0) return null;
    const counts = new Map();
    cards.forEach(card => counts.set(card.rank, (counts.get(card.rank) ?? 0) + 1));
    const groups = [...counts.values()].sort((a, b) => b - a);
    const rankValues = { A: 14, J: 11, Q: 12, K: 13 };
    const highValues = cards.map(card => rankValues[card.rank] ?? Number(card.rank))
      .sort((a, b) => a - b);
    const lowAceValues = cards.map(card => card.rank === 'A' ? 1 : rankValues[card.rank] ?? Number(card.rank))
      .sort((a, b) => a - b);
    const consecutive = values => cards.length === 5
      && new Set(values).size === 5
      && values.every((value, index) => index === 0 || value === values[index - 1] + 1);
    const highStraight = consecutive(highValues);
    const straight = highStraight || consecutive(lowAceValues);
    const flush = cards.length === 5 && new Set(cards.map(card => card.suit)).size === 1;
    const royal = highStraight && flush && highValues.join(',') === '10,11,12,13,14';
    let name;
    if (royal) name = 'Royal Flush';
    else if (straight && flush) name = 'Straight Flush';
    else if (groups[0] === 4) name = 'Four of a Kind';
    else if (groups[0] === 3 && groups[1] === 2) name = 'Full House';
    else if (flush) name = 'Flush';
    else if (straight) name = 'Straight';
    else if (groups[0] === 3) name = 'Three of a Kind';
    else if (groups[0] === 2 && groups[1] === 2) name = 'Two Pair';
    else if (groups[0] === 2) name = 'Pair';
    else name = 'High Card';

    let scoringCards = cards;
    if (name === 'High Card') {
      scoringCards = [[...cards].sort((left, right) =>
        cardValue(right) - cardValue(left))[0]];
    } else if (name === 'Pair') {
      const rank = [...counts].find(([, count]) => count === 2)?.[0];
      scoringCards = cards.filter(card => card.rank === rank);
    } else if (name === 'Two Pair') {
      const ranks = new Set([...counts].filter(([, count]) => count === 2).map(([rank]) => rank));
      scoringCards = cards.filter(card => ranks.has(card.rank));
    } else if (name === 'Three of a Kind') {
      const rank = [...counts].find(([, count]) => count === 3)?.[0];
      scoringCards = cards.filter(card => card.rank === rank);
    } else if (name === 'Four of a Kind') {
      const rank = [...counts].find(([, count]) => count === 4)?.[0];
      scoringCards = cards.filter(card => card.rank === rank);
    }
    const lowAce = straight && !highStraight;
    const cardTotal = scoringCards.reduce((total, card) => total + cardValueWithPowers(card, lowAce), 0);
    const extraMult = scoringCards.reduce((total, card) => total + powerMultBonus(card), 0);
    return { name, scoringCards, cardTotal, extraMult,
      blocked: (name === 'High Card' && game?.boss?.kind === 'no-high-card')
        || (['Pair', 'Two Pair'].includes(name) && game?.boss?.kind === 'no-pairs') };
  }

  function cardValue(card) {
    return ({ A: 11, J: 10, Q: 11, K: 12 })[card.rank] ?? Number(card.rank);
  }

  function handFormula(name, cardTotal, scoringCardCount, extraMult, blocked = false) {
    const formulas = {
      'High Card': [5, 1],
      Pair: [10, 2],
      'Two Pair': [20, 3],
      'Three of a Kind': [30, 4],
      Straight: [40, 5],
      Flush: [50, 6],
      'Full House': [60, 7],
      'Four of a Kind': [70, 8],
      'Straight Flush': [80, 9],
      'Royal Flush': [100, 9],
    };
    const [base, baseMultiplier] = formulas[name];
    const multiplier = baseMultiplier + extraMult;
    const powers = effectPowers();
    const flatBonus = powers.filter(power => power.key === 'burrowbuck').length * scoringCardCount * 14;
    let score = blocked ? 0 : (base + cardTotal) * multiplier + flatBonus;
    const burrowbuck = flatBonus ? ` + ${scoringCardCount} × 14` : '';
    let formula = blocked ? `0 (${name} blocked)` : `(${base} + ${cardTotal}) × ${multiplier}${burrowbuck}`;
    const coinlingCount = powers.filter(power => power.key === 'coinling').length;
    for (let index = 0; index < coinlingCount; index++) {
      formula = `⌊${formula} × 1.2⌋`;
      score = Math.floor(score * 1.2);
    }
    if (game?.boss?.kind === 'half-score' && !blocked) {
      formula = `⌊${formula} ÷ 2⌋`;
      score = Math.floor(score / 2);
    }
    return `${formula} = ${score}`;
  }

  function effectPowers() {
    return [...(game?.powers ?? []), ...(game?.pelts ?? [])];
  }

  function cardValueWithPowers(card, lowAce) {
    let value = lowAce && card.rank === 'A' ? 1 : cardValue(card);
    if (game?.boss?.kind === 'face-tax' && ['J', 'Q', 'K'].includes(card.rank)) value = Math.floor(value / 2);
    if (game?.boss?.kind === 'ace-tax' && card.rank === 'A') value = Math.floor(value / 2);
    if (game?.boss?.kind === 'red-penalty' && ['♥', '♦'].includes(card.suit)) value = Math.floor(value * .75);
    const doubles = effectPowers().some(power =>
      (power.key === 'crestbeak' && card.suit === '♠')
      || (power.key === 'marbleback' && card.suit === '♣')
      || (power.key === 'lanternmidge' && card.suit === '♦')
      || (power.key === 'nectaroo' && card.suit === '♥')
      || (power.key === 'whisperwing' && ['J', 'Q', 'K'].includes(card.rank))
      || (power.key === 'tidepincer' && card.rank === 'A'));
    return (value + powerChipBonus(card)) * (doubles ? 2 : 1);
  }

  function powerChipBonus(card) {
    return effectPowers().reduce((bonus, power) => {
      const matches = (power.key === 'shellbit' && card.suit === '♠')
        || (power.key === 'acornip' && card.suit === '♣')
        || (power.key === 'drizzletoad' && card.suit === '♦')
        || (power.key === 'snugglemole' && card.suit === '♥')
        || (power.key === 'lichenling' && ['J', 'Q', 'K'].includes(card.rank))
        || (power.key === 'daisydot' && card.rank === 'A');
      return bonus + (matches ? 30 : 0);
    }, 0);
  }

  function powerCardDoubledBonus(card) {
    const doubles = effectPowers().some(power =>
      (power.key === 'crestbeak' && card.suit === '♠')
      || (power.key === 'marbleback' && card.suit === '♣')
      || (power.key === 'lanternmidge' && card.suit === '♦')
      || (power.key === 'nectaroo' && card.suit === '♥')
      || (power.key === 'whisperwing' && ['J', 'Q', 'K'].includes(card.rank))
      || (power.key === 'tidepincer' && card.rank === 'A'));
    return doubles ? cardValue(card) + powerChipBonus(card) : 0;
  }

  function powerMultBonus(card) {
    return effectPowers().reduce((bonus, power) => bonus + (
      (power.key === 'saffronnewt' && card.suit === '♠')
      || (power.key === 'willowisp' && card.suit === '♣')
      || (power.key === 'glintscale' && card.suit === '♦')
      || (power.key === 'petaldrift' && card.suit === '♥')
      || (power.key === 'cindermink' && ['J', 'Q', 'K'].includes(card.rank))
      || (power.key === 'runnelotter' && card.rank === 'A') ? 5 : 0
    ), 0);
  }

  function sortedHand() {
    const ranks = { "2": 2, "3": 3, "4": 4, "5": 5, "6": 6, "7": 7, "8": 8, "9": 9, "10": 10, J: 11, Q: 12, K: 13, A: 14 };
    const suits = { '♠': 0, '♥': 1, '♦': 2, '♣': 3 };
    return [...game.hand].sort((left, right) => {
      if (sortMode === 'suit') {
        return suits[left.suit] - suits[right.suit]
          || ranks[left.rank] - ranks[right.rank];
      }
      return ranks[right.rank] - ranks[left.rank]
        || suits[left.suit] - suits[right.suit];
    });
  }

  function cardElement(card, index, deal = false, viewOnly = false) {
    const button = document.createElement('button');
    const suitClass = {
      '♠': 'spades',
      '♥': 'hearts',
      '♦': 'diamonds',
      '♣': 'clubs',
    }[card.suit];
    button.type = 'button';
    button.className = `painiataro-card ${suitClass}${deal ? ' dealt' : ''}`;
    if (deal) button.style.animationDelay = `${index * 70}ms`;
    button.disabled = viewOnly || busy || game?.status !== 'playing';
    button.setAttribute('aria-label', `${card.rank} ${card.suit}`);
    button.setAttribute('aria-pressed', String(selected.has(card.id)));
    button.classList.toggle('selected', !viewOnly && selected.has(card.id));
    if (!viewOnly && selected.has(card.id) && scoringCardIds.has(card.id)) {
      const chipBonus = powerChipBonus(card) + powerCardDoubledBonus(card);
      if (chipBonus) {
        button.dataset.chipBonus = `+${chipBonus} chips`;
        button.setAttribute('aria-label', `${card.rank} ${card.suit}, ${button.dataset.chipBonus}`);
      }
    }
    button.innerHTML = '<span class="painiataro-corner top"></span><span class="painiataro-pip"></span><span class="painiataro-corner bottom"></span>';
    button.querySelectorAll('.painiataro-corner').forEach(corner => {
      corner.textContent = `${card.rank}\n${card.suit}`;
    });
    button.querySelector('.painiataro-pip').textContent = card.suit;
    if (!viewOnly) button.addEventListener('click', () => {
      if (busy || game?.status !== 'playing') return;
      if (selected.has(card.id)) {
        selected.delete(card.id);
      } else             if (selected.size < (game?.maxSelectedCards ?? 5)) {
        selected.add(card.id);
      } else {
        setMessage(`You can select at most ${game?.maxSelectedCards ?? 5} cards.`, 'loss');
        return;
      }
      render();
      sound.card();
    });
    return button;
  }

  function positionDealOrigin(card, index) {
    const deck = $('#painiataroDeckButton');
    if (typeof card.getBoundingClientRect !== 'function'
      || typeof deck.getBoundingClientRect !== 'function') return;
    const cardRect = card.getBoundingClientRect();
    const deckRect = deck.getBoundingClientRect();
    if (!cardRect?.width || !deckRect?.width) return;
    card.style.setProperty('--painiataro-deal-x',
      `${deckRect.left + deckRect.width / 2 - cardRect.left - cardRect.width / 2}px`);
    card.style.setProperty('--painiataro-deal-y',
      `${deckRect.top + deckRect.height / 2 - cardRect.top - cardRect.height / 2}px`);
    card.style.animationDelay = `${index * 80}ms`;
  }

  function sortedDeckCards() {
    const ranks = { "2": 2, "3": 3, "4": 4, "5": 5, "6": 6, "7": 7, "8": 8, "9": 9, "10": 10, J: 11, Q: 12, K: 13, A: 14 };
    const suits = { '♠': 0, '♥': 1, '♦': 2, '♣': 3 };
    return [...(game?.deckCards ?? [])].sort((left, right) =>
      suits[left.suit] - suits[right.suit] || ranks[right.rank] - ranks[left.rank]
    );
  }

  function renderDeck() {
    $('#painiataroDeckViewer').classList.toggle('hidden', !deckOpen);
    if (!deckOpen) return;
    $('#painiataroDeckCards').replaceChildren(...sortedDeckCards().map(card =>
      cardElement(card, 0, false, true)));
  }

  function render() {
    const active = Boolean(game?.active);
    const atCheckpoint = game?.status === 'checkpoint';
    const atRoundCleared = game?.status === 'round-cleared';
    const lost = game?.status === 'lost';
    const choosingBoss = game?.status === 'boss-select';
    startControls.classList.toggle('hidden', active);
    actions.classList.toggle('hidden', !active || atCheckpoint || atRoundCleared || choosingBoss);
    checkpoint.classList.toggle('hidden', !atCheckpoint);
    roundCleared.classList.toggle('hidden', !atRoundCleared);
    bossChoice.classList.toggle('hidden', !choosingBoss);
    lostOverlay.classList.toggle('hidden', !lost);
    playArea.classList.toggle('hidden', !game || lost || choosingBoss);
    $('#painiataroBoss').classList.toggle('hidden', !game?.boss);
    if (game?.boss) {
      $('#painiataroBossName').textContent = game.boss.name;
      $('#painiataroBossReward').textContent = `Boss round · ${game.boss.difficulty} · +${Number(game.boss.reward).toFixed(2)}× reward`;
      $('#painiataroBossDescription').textContent = `${game.boss.description} Quota increased by 20%.`;
    }
    $('#painiataroDeckButton').disabled = !game;
    renderDeck();
    renderPowers();
    renderSkin();

    if (!game) {
      $('#painiataroRound').textContent = '—';
      $('#painiataroQuota').textContent = '—';
      $('#painiataroRoundScore').textContent = '—';
      $('#painiataroHands').textContent = '—';
      $('#painiataroDiscards').textContent = '—';
      $('#painiataroMultiplier').textContent = '—';
      $('#painiataroProgress').style.width = '0%';
      handElement.replaceChildren();
      renderedCardIds = new Set();
      return;
    }

    $('#painiataroRound').textContent = game.round;
    $('#painiataroQuota').textContent = Number(game.quota).toLocaleString();
    $('#painiataroRoundScore').textContent = Number(game.roundScore).toLocaleString();
    $('#painiataroHands').textContent = game.handsRemaining;
    $('#painiataroDiscards').textContent = game.discardsRemaining;
    $('#painiataroMultiplier').textContent = `${Number(game.prizeMultiplier).toFixed(2)}× · ${format(game.payout)}`;
    $('#painiataroProgress').style.width = `${Math.min(100, Number(game.roundScore) / Number(game.quota) * 100)}%`;
    $('#painiataroDeck').textContent = `${game.deckRemaining} in deck · ${game.discarded} discarded`;
    const selectedCards = game.hand.filter(card => selected.has(card.id));
    const preview = selectedHandPreview(selectedCards);
    scoringCardIds = new Set(preview?.scoringCards.map(card => card.id) ?? []);
    $('#painiataroSelection').textContent = preview
      ? `${preview.name} · ${handFormula(preview.name, preview.cardTotal, preview.scoringCards.length, preview.extraMult, preview.blocked)}`
      : `Select ${game.minSelectedCards ?? 1}–${game.maxSelectedCards ?? 5} cards`;
    const displayedHand = sortedHand();
    const showOverlay = atCheckpoint || atRoundCleared || lost;
    const newCardIds = displayedHand
      .map(card => card.id)
      .filter(id => !renderedCardIds.has(id));
    handElement.replaceChildren(...displayedHand.map(card =>
      cardElement(card, newCardIds.indexOf(card.id),
        newCardIds.includes(card.id) && !showOverlay)));
    displayedHand.forEach((card, index) => {
      const drawIndex = newCardIds.indexOf(card.id);
      if (drawIndex >= 0) positionDealOrigin(handElement.children[index], drawIndex);
    });
    const nextRenderedIds = new Set(displayedHand.map(card => card.id));
    if (!showOverlay) {
      newCardIds.forEach((_id, index) => {
        setTimeout(() => sound.card(), 70 * index);
      });
    }
    renderedCardIds = nextRenderedIds;
    syncActionState();

    $('#painiataroCashoutValue').textContent =
      `Cash out ${format(game.payout)} (${game.prizeMultiplier.toFixed(2)}× your ${format(game.bet)} bet, less power card and skinning costs), or risk it for a larger return.`;
    $('#painiataroCheckpointQuota').textContent = `Next quota: ${Number(game.nextQuota).toLocaleString()}`;
    if (atCheckpoint) renderShop();
    if (choosingBoss) {
      $('#painiataroBossOptions').replaceChildren(...(game.bossOffers ?? []).map(boss => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'painiataro-boss-option';
        const name = document.createElement('strong');
        name.textContent = boss.name;
        const description = document.createElement('span');
        description.textContent = boss.description;
        const reward = document.createElement('span');
        reward.className = 'painiataro-boss-reward';
        reward.textContent = `${boss.difficulty} · +${Number(boss.reward).toFixed(2)}× reward`;
        button.append(name, reward, description);
        button.disabled = busy;
        button.addEventListener('click', async () => {
          const next = await send('/boss', { kind: boss.kind });
          if (next) setMessage(`${boss.name} approaches.`, 'loss');
        });
        return button;
      }));
    }
    $('#painiataroNextQuota').textContent =
      `You beat the quota by ${Math.max(0, Number(game.roundScore) - Number(game.quota)).toLocaleString()} points. New quota: ${Number(game.nextQuota).toLocaleString()}`;

    $('#painiataroLast').textContent = '';
  }

  async function send(path, body) {
    if (busy) return null;
    setBusy(true);
    shopError = '';
    $('#painiataroBossError').textContent = '';
    render();
    try {
      const next = await api(`/painiataro${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: body ? JSON.stringify(body) : undefined,
      });
      game = next;
      if (path === '/continue') renderedCardIds = new Set();
      selected.clear();
      setBalance(next.balance);
      try {
        if (Number.isSafeInteger(next.balance)) {
          const profile = (() => {
            return JSON.parse(localStorage.getItem('prestigious-beta-profile-v1')) ?? {};
          })();
          localStorage.setItem('prestigious-beta-profile-v1', JSON.stringify({
            ...profile,
            balance: next.balance,
          }));
        }
      } catch (error) {
        console.warn('Could not persist the Paniataro beta balance:', error);
      }
      render();
      return next;
    } catch (error) {
      setMessage(error.message, 'loss');
      if (game?.status === 'checkpoint') {
        shopError = error.message;
        $('#painiataroShopMessage').textContent = shopError;
      }
      if (game?.status === 'boss-select') $('#painiataroBossError').textContent = error.message;
      if (skinOpen) $('#painiataroSkinError').textContent = error.message;
      return null;
    } finally {
      setBusy(false);
      syncActionState();
    }
  }

  skinTriggers.forEach(button => button.addEventListener('click', () => {
    skinOpen = true;
    skinSelection = null;
    $('#painiataroSkinError').textContent = '';
    renderSkin();
  }));
  $('#painiataroSkinCancel').addEventListener('click', () => {
    skinOpen = false;
    skinSelection = null;
    renderSkin();
  });
  $('#painiataroSkinConfirm').addEventListener('click', async () => {
    if (!skinSelection) return;
    const power = game.powers.find(entry => entry.key === skinSelection);
    const cost = game.skinCost;
    const next = await send('/shop', { action: 'skin', key: skinSelection });
    if (next) setMessage(`Skinned ${power.name} for ${format(cost)}. Its card was removed from your power set.`, 'win');
  });

  startButton.addEventListener('click', async () => {
    const bet = Number(betInput.value);
    if (!Number.isSafeInteger(bet) || bet < 20) {
      setMessage('Enter a whole number bet of at least $20.', 'loss');
      return;
    }
    setMessage('');
    deckOpen = false;
    const next = await send('/start', { bet, balance });
    if (next) {
      sound.chips();
      setMessage(`Round ${next.round}: score ${next.quota.toLocaleString()} with ${next.handsRemaining} hands.`);
    }
  });

  scoreButton.addEventListener('click', async () => {
    if (busy) return;
    if (selected.size === 0) {
      setMessage('Select 1–5 cards before scoring a hand.', 'loss');
      return;
    }
    const selectedIds = [...selected];
    setMessage('Scoring hand…');
    const next = await send('/action', { action: 'score', cardIds: selectedIds });
    if (!next) return;
    if (next.status === 'lost') {
      sound.lose();
      setMessage(`Run over in round ${next.round}. You lost ${format(next.bet)}.`, 'loss');
    } else if (next.status === 'checkpoint') {
      sound.win();
      setMessage(`Round ${next.round} cleared. Choose cash out or continue.`, 'win');
    } else if (next.status === 'round-cleared') {
      sound.win();
      const over = Math.max(0, Number(next.roundScore) - Number(next.quota)).toLocaleString();
      setMessage(`You beat the quota by ${over} points. New quota: ${Number(next.nextQuota).toLocaleString()}.`, 'win');
    } else if (next.lastScore) {
      sound.win(next.lastScore.name.includes('Flush'));
      const cards = (next.lastScore.scoringCards ?? next.lastCards ?? [])
        .map(card => `${card.rank}${card.suit}`).join(' ');
      setMessage(`${next.lastScore.name} scored ${next.lastScore.score}${cards ? ` with ${cards}` : ''}.`, 'win');
    }
  });

  discardButton.addEventListener('click', async () => {
    if (selected.size === 0) {
      setMessage('Select 1–5 cards to discard.', 'loss');
      return;
    }
    if (game.discardsRemaining === 0) {
      setMessage('No discards remain in this round.', 'loss');
      return;
    }
    const count = selected.size;
    const next = await send('/action', { action: 'discard', cardIds: [...selected] });
    if (next) {
      sound.fold();
      setMessage(`Discarded ${count} card${count === 1 ? '' : 's'}.`);
    }
  });

  continueButton.addEventListener('click', async () => {
    const next = await send('/continue');
    if (next) {
      sound.chip();
      setMessage(`Round ${next.round}: quota ${next.quota.toLocaleString()} at ${next.quotaMultiplier.toFixed(1)}× scaling.`);
    }
  });

  $('#painiataroSkipShop').addEventListener('click', async () => {
    const next = await send('/shop', { action: 'skip' });
    if (next) setMessage('Skipped the power card purchase.');
  });

  nextRoundButton.addEventListener('click', async () => {
    const next = await send('/continue');
    if (next) {
      sound.chip();
      setMessage(`Round ${next.round}: new quota ${next.quota.toLocaleString()}.`);
    }
  });

  cashOutButton.addEventListener('click', async () => {
    const next = await send('/cash-out');
    if (next) {
      sound.win(true);
      setMessage(`Cashed out ${format(next.payout)}. You profited ${format(next.payout - next.bet)}.`, 'win');
    }
  });

  $('#painiataroLostAgain').addEventListener('click', () => {
    game = null;
    deckOpen = false;
    selected.clear();
    setMessage('');
    render();
    betInput.focus();
  });

  quitButtons.forEach(button => {
    button.addEventListener('click', async () => {
      if (!window.confirm(`Quit this Paniataro run and forfeit ${format(game.bet)}?`)) {
        return;
      }
      const bet = game.bet;
      const next = await send('/quit');
      if (next) {
        game = null;
        deckOpen = false;
        render();
        sound.lose();
        setMessage(`Run ended. You forfeited ${format(bet)}.`, 'loss');
      }
    });
  });

  document.querySelectorAll('[data-painiatarobet]').forEach(button => {
    button.addEventListener('click', () => {
      const current = Number(betInput.value) || 20;
      const next = {
        half: Math.floor(current / 2),
        double: current * 2,
        max: Number($('#casinoBalance').textContent.replace(/[^\d]/g, '')) || 20,
      }[button.dataset.painiatarobet];
      betInput.value = Math.max(20, next);
    });
  });

  document.querySelectorAll('[data-painiataro-sort]').forEach(button => {
    button.addEventListener('click', () => {
      sortMode = button.dataset.painiataroSort;
      document.querySelectorAll('[data-painiataro-sort]').forEach(other => {
        other.setAttribute('aria-pressed', String(other === button));
      });
      render();
    });
  });

  $('#painiataroDeckButton').addEventListener('click', () => {
    deckOpen = true;
    renderDeck();
  });

  $('#painiataroDeckClose').addEventListener('click', () => {
    deckOpen = false;
    renderDeck();
  });

  window.resumePainiataro = async (focus = true) => {
    try {
      const next = await api('/painiataro');
      if (next.active || next.status === 'lost') {
        game = next;
        selected.clear();
        setBalance(next.balance);
        render();
        if (focus) {
          selectGame('painiataro', document.querySelector('[data-game="painiataro"]'));
        }
      }
    } catch (error) {
      setMessage(error.message, 'loss');
    }
  };
})();
