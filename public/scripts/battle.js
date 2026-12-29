(() => {
  const arena = document.querySelector('#battleArena');
  const setup = document.querySelector('#battleSetup');
  const teamLabel = document.querySelector('#battleTeam');
  const status = document.querySelector('#battleStatus');
  const profileStatus = document.querySelector('#battleProfileStatus');
  const start = document.querySelector('#battleStart');
  const refresh = document.querySelector('#battleRefresh');
  const soundToggle = document.querySelector('#battleSoundToggle');
  const soundStatus = document.querySelector('#battleSoundStatus');
  const music = document.querySelector('#battleMusic');
  const musicVolume = document.querySelector('#battleMusicVolume');
  const musicVolumeValue = document.querySelector('#battleMusicVolumeValue');
  const duelSetup = document.querySelector('#duelSetup');
  const duelQueue = document.querySelector('#duelQueue');
  const duelSearch = document.querySelector('#duelSearch');
  const duelWager = document.querySelector('#duelWager');
  const duelSearchResults = document.querySelector('#duelSearchResults');
  const duelChallenges = document.querySelector('#duelChallenges');
  const duelStatus = document.querySelector('#duelStatus');
  let match = null;
  let team = [];
  let busy = false;
  let user = null;
  let playback = null;
  let outcome = null;
  let outcomeMode = 'practice';
  let queued = false;
  let challenges = [];
  let owed = '0';
  let duelPolling = false;
  let nextIdlePollAt = 0;
  let duelTimer = null;
  let timerRemaining = 0;
  let timerSynced = 0;
  let searchTimer;
  let searchSequence = 0;
  const profiles = new Map();
  const results = { win: 'Victory!', loss: 'Defeat.', draw: 'Draw.', forfeit: 'Battle forfeited.' };

  const sound = (() => {
    const Audio = window.AudioContext || window.webkitAudioContext;
    let audio = null;
    let resumePending = null;
    let muted = true;
    let battleActive = false;
    let musicAttempt = 0;
    let musicPending = false;
    let introActive = false;
    let introGeneration = 0;
    let introNotes = [];
    let resultNotes = [];
    const autoplayMessage = 'Your browser blocked battle music. Choose a move, adjust Music volume, or toggle Sound to start it.';
    function report(error) {
      console.error('Could not play arena sounds:', error);
      soundStatus.textContent = 'Arena sound is unavailable.';
    }
    if (!Audio) {
      soundToggle.disabled = true;
      soundToggle.textContent = 'Sound unavailable';
      soundToggle.setAttribute('aria-pressed', 'false');
      musicVolume.disabled = true;
      return { prepare() {}, play() {}, setBattle() {} };
    }
    try {
      muted = localStorage.getItem('casinoMuted') === '1';
    } catch (error) {
      console.error('Could not load the sound setting:', error);
      soundStatus.textContent = 'Could not load the sound setting; sound is off.';
    }
    function sync() {
      soundToggle.textContent = muted ? 'Sound off' : 'Sound on';
      soundToggle.setAttribute('aria-pressed', String(!muted));
    }
    let volume = 14;
    try {
      const saved = localStorage.getItem('battleMusicVolume');
      if (saved !== null) {
        const parsed = Number(saved);
        if (saved.trim() && Number.isInteger(parsed) && parsed >= 0 && parsed <= 100) volume = parsed;
        else {
          console.error('Invalid saved music volume.');
          soundStatus.textContent = 'Saved music volume is invalid; using 14%.';
        }
      }
    } catch (error) {
      console.error('Could not load the music volume:', error);
      soundStatus.textContent = 'Could not load the music volume; using 14%.';
    }
    function setVolume(value) {
      music.volume = value / 100;
      musicVolume.value = String(value);
      musicVolumeValue.textContent = `${value}%`;
    }
    setVolume(volume);
    musicVolume.addEventListener('input', () => {
      const value = Number(musicVolume.value);
      if (!Number.isInteger(value) || value < 0 || value > 100) {
        console.error('Invalid music volume.');
        soundStatus.textContent = 'Could not change the music volume.';
        return;
      }
      setVolume(value);
      try {
        localStorage.setItem('battleMusicVolume', String(value));
        if ([
          'Could not save the music volume.',
          'Could not load the music volume; using 14%.',
          'Saved music volume is invalid; using 14%.',
          'Could not change the music volume.'
        ].includes(soundStatus.textContent)) soundStatus.textContent = '';
      } catch (error) {
        console.error('Could not save the music volume:', error);
        soundStatus.textContent = 'Could not save the music volume.';
      }
      if (battleActive) prepare();
    });
    function stopMusic() {
      musicAttempt++;
      musicPending = false;
      music.pause();
      music.currentTime = 0;
      if (soundStatus.textContent === autoplayMessage) soundStatus.textContent = '';
    }
    function musicError(error, attempt) {
      if (attempt !== musicAttempt) return;
      musicPending = false;
      console.error('Could not play battle music:', error);
      soundStatus.textContent = error?.name === 'NotAllowedError'
        ? autoplayMessage
        : 'Battle music is unavailable.';
    }
    function startMusic() {
      if (!battleActive || muted || introActive || musicPending || !music.paused) return;
      const attempt = ++musicAttempt;
      musicPending = true;
      try {
        Promise.resolve(music.play()).then(() => {
          if (attempt !== musicAttempt) return;
          musicPending = false;
          if (soundStatus.textContent === autoplayMessage) soundStatus.textContent = '';
        }, error => musicError(error, attempt));
      } catch (error) {
        musicError(error, attempt);
      }
    }
    music.addEventListener('error', () => {
      console.error('Could not load battle music:', music.error);
      soundStatus.textContent = 'Battle music is unavailable.';
    });
    function prepare() {
      if (muted) return;
      try {
        audio ||= new Audio();
        if (audio.state === 'suspended' && !resumePending) {
          resumePending = audio.resume().catch(report).finally(() => { resumePending = null; });
        }
      } catch (error) {
        report(error);
      }
      startMusic();
    }
    soundToggle.addEventListener('click', () => {
      muted = !muted;
      try {
        localStorage.setItem('casinoMuted', muted ? '1' : '0');
        soundStatus.textContent = '';
      } catch (error) {
        console.error('Could not save the sound setting:', error);
        soundStatus.textContent = 'Could not save the sound setting.';
      }
      sync();
      if (muted) {
        stopMusic();
        stopIntro();
        stopResult();
      }
      else prepare();
    });
    sync();
    const tones = {
      attack: [230, 90, 'triangle'], special: [440, 780, 'sine'],
      defend: [310, 220, 'square'], rest: [380, 550, 'sine'],
      switch: [470, 650, 'triangle'], replacement: [470, 650, 'triangle'],
      poison: [180, 110, 'sine'], failed: [170, 120, 'triangle']
    };
    const melodies = {
      intro: [
        [130.81, 0, 0.56, 'sine', 0.025], [196, 0.32, 0.48, 'sine', 0.025],
        [261.63, 0.64, 0.58, 'triangle', 0.018], [311.13, 0.64, 0.58, 'triangle', 0.014],
        [523.25, 0, 0.18, 'triangle', 0.04], [622.25, 0.16, 0.18, 'triangle', 0.04],
        [783.99, 0.32, 0.2, 'triangle', 0.04], [932.33, 0.5, 0.2, 'triangle', 0.04],
        [783.99, 0.68, 0.18, 'triangle', 0.04], [1046.5, 0.84, 0.48, 'triangle', 0.04]
      ],
      win: [
        [130.81, 0, 0.62, 'sine', 0.025], [196, 0.4, 0.64, 'sine', 0.025],
        [261.63, 0.64, 0.65, 'triangle', 0.018], [311.13, 0.64, 0.65, 'triangle', 0.014],
        [523.25, 0, 0.18, 'triangle', 0.04], [622.25, 0.16, 0.18, 'triangle', 0.04],
        [783.99, 0.32, 0.2, 'triangle', 0.04], [1046.5, 0.5, 0.3, 'triangle', 0.04],
        [932.33, 0.78, 0.18, 'triangle', 0.04], [1046.5, 0.94, 0.48, 'triangle', 0.04]
      ],
      loss: [
        [196, 0, 0.75, 'sine', 0.025], [130.81, 0.65, 0.92, 'sine', 0.025],
        [311.13, 0.65, 0.92, 'triangle', 0.014],
        [392, 0, 0.34, 'triangle', 0.035], [349.23, 0.3, 0.34, 'triangle', 0.035],
        [311.13, 0.6, 0.34, 'triangle', 0.035], [261.63, 0.9, 0.68, 'triangle', 0.035]
      ]
    };
    function stopIntro() {
      introGeneration++;
      introActive = false;
      const notes = introNotes;
      introNotes = [];
      notes.forEach(oscillator => oscillator.stop());
    }
    function stopResult() {
      const notes = resultNotes;
      resultNotes = [];
      notes.forEach(oscillator => oscillator.stop());
    }
    function playMelody(kind) {
      if (muted || !audio) return false;
      if (audio.state !== 'running') {
        soundStatus.textContent = 'Audio is paused by your browser.';
        return false;
      }
      if (soundStatus.textContent === 'Audio is paused by your browser.') soundStatus.textContent = '';
      try {
        const base = audio.currentTime;
        const generation = introGeneration;
        melodies[kind].forEach(([frequency, offset, duration, type, volume]) => {
          const start = base + offset;
          const oscillator = audio.createOscillator();
          const gain = audio.createGain();
          oscillator.type = type;
          oscillator.frequency.setValueAtTime(frequency, start);
          gain.gain.setValueAtTime(0.0001, start);
          gain.gain.exponentialRampToValueAtTime(volume, start + 0.02);
          gain.gain.exponentialRampToValueAtTime(0.0001, start + duration);
          oscillator.connect(gain).connect(audio.destination);
          oscillator.onended = () => {
            if (kind === 'intro') {
              if (generation !== introGeneration) return;
              introNotes = introNotes.filter(note => note !== oscillator);
              if (introActive && !introNotes.length) {
                introActive = false;
                startMusic();
              }
            } else {
              resultNotes = resultNotes.filter(note => note !== oscillator);
            }
          };
          oscillator.start(start);
          if (kind === 'intro') introNotes.push(oscillator);
          else resultNotes.push(oscillator);
          oscillator.stop(start + duration);
        });
        return true;
      } catch (error) {
        if (kind === 'intro') stopIntro();
        else stopResult();
        report(error);
        return false;
      }
    }
    function beginIntro(generation) {
      if (generation !== introGeneration || !introActive || !battleActive || muted) return;
      if (!playMelody('intro')) {
        introActive = false;
        startMusic();
      }
    }
    return {
      prepare,
      setBattle(active, intro = false) {
        if (battleActive === active) return;
        battleActive = active;
        if (active) {
          stopResult();
          if (intro && !muted) {
            introActive = true;
            const generation = ++introGeneration;
            if (resumePending) void resumePending.then(() => beginIntro(generation));
            else beginIntro(generation);
          } else startMusic();
        } else {
          stopIntro();
          stopMusic();
        }
      },
      play(kind) {
        if (kind === 'win' || kind === 'loss') {
          stopIntro();
          playMelody(kind);
          return;
        }
        if (muted || !audio || !tones[kind]) return;
        if (audio.state !== 'running') {
          soundStatus.textContent = 'Audio is paused by your browser.';
          return;
        }
        if (soundStatus.textContent === 'Audio is paused by your browser.') soundStatus.textContent = '';
        try {
          const [frequency, end, type] = tones[kind];
          const start = audio.currentTime;
          const oscillator = audio.createOscillator();
          const gain = audio.createGain();
          oscillator.type = type;
          oscillator.frequency.setValueAtTime(frequency, start);
          oscillator.frequency.exponentialRampToValueAtTime(end, start + 0.16);
          gain.gain.setValueAtTime(0.045, start);
          gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.18);
          oscillator.connect(gain).connect(audio.destination);
          oscillator.start(start);
          oscillator.stop(start + 0.2);
        } catch (error) {
          report(error);
        }
      }
    };
  })();

  function node(tag, className = '', text) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined) element.textContent = text;
    return element;
  }

  function button(label, callback, disabled = false, className = 'btn') {
    const element = node('button', className, label);
    element.type = 'button';
    element.disabled = busy || disabled;
    element.addEventListener('click', callback);
    return element;
  }

  async function request(path, body) {
    const response = await fetch(`/api${path}`, body === undefined ? { cache: 'no-store' } : {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
      body: JSON.stringify(body)
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || `Request failed (${response.status})`);
    return data;
  }

  async function loadProfiles() {
    const ids = [...new Set([user.id, match?.battle.opponent?.id].filter(Boolean))];
    const missing = ids.filter(id => !profiles.has(id));
    const loaded = await Promise.allSettled(missing.map(id => request(`/players/${encodeURIComponent(id)}`)));
    const errors = [];
    loaded.forEach((result, index) => {
      if (result.status === 'fulfilled') profiles.set(missing[index], result.value);
      else errors.push(result.reason.message);
    });
    profileStatus.textContent = errors.length ? `Could not load player profiles: ${errors.join('; ')}. Showing initials instead.` : '';
  }

  function specialDescription(special) {
    const [, power, effect, amount] = special;
    const effects = {
      heal: `heal ${amount}% of max HP`,
      shield: `reduce the next hit by ${amount}%`,
      sap: `remove ${amount} opponent stamina`,
      energize: `restore ${amount} stamina`,
      pierce: `ignore ${amount}% of defense`,
      recoil: `take ${amount}% of damage dealt as recoil`,
      poison: `poison for ${amount}% max HP per round for two rounds`,
      weaken: `weaken the opponent's next attack by ${amount}%`,
      haste: `gain ${amount}% speed next round`
    };
    return `${power}% attack power; ${effects[effect]}.`;
  }

  function meter(label, value, max) {
    const wrapper = node('div', `battle-meter battle-meter-${label.toLowerCase()}`);
    const text = node('span', '', `${label}: ${value} / ${max}`);
    const progress = node('progress');
    progress.max = max;
    progress.value = value;
    progress.setAttribute('aria-label', text.textContent);
    wrapper.append(text, progress);
    return wrapper;
  }

  function identity(name, id, label) {
    const header = node('div', 'battle-identity');
    const avatar = node('span', 'battle-avatar', name.charAt(0).toUpperCase());
    const url = profiles.get(id)?.discord?.avatarUrl;
    if (url) {
      const image = node('img');
      image.src = url;
      image.alt = '';
      image.addEventListener('error', () => avatar.replaceChildren(node('span', '', name.charAt(0).toUpperCase())));
      avatar.replaceChildren(image);
    }
    const text = node('div');
    text.append(node('span', 'eyebrow', label), node('h3', '', name));
    header.append(avatar, text);
    return header;
  }

  function effects(member) {
    const values = [];
    if (member.shield) values.push(`Shield ${member.shield}%`);
    if (member.weaken) values.push(`Weakened ${member.weaken}%`);
    if (member.haste) values.push(`Haste ${member.haste}%`);
    if (member.poison) values.push(`Poison ${member.poison.amount}% (${member.poison.turns} rounds)`);
    return values.join(' · ');
  }

  function renderOpponentRoster(roster, team, active) {
    roster.replaceChildren();
    team.forEach((member, slot) => {
      const activeSlot = slot === active;
      const item = node('li', `battle-roster-slot${activeSlot ? ' active' : ''}${member?.hp === 0 ? ' defeated' : ''}`);
      const description = member
        ? `Slot ${slot + 1}: ${member.name}, HP ${member.hp} / ${member.maxHp}${activeSlot ? ', active' : ''}${member.hp === 0 ? ', knocked out' : ''}`
        : `Slot ${slot + 1}: unknown companion, HP hidden`;
      item.setAttribute('aria-label', description);
      item.append(
        node('span', 'battle-roster-name', activeSlot ? 'Active' : member ? member.name : '???'),
        node('span', 'battle-roster-hp', member ? `HP ${member.hp}/${member.maxHp}` : 'HP hidden')
      );
      roster.append(item);
    });
  }

  function updateMeter(element, label, value, max) {
    const text = `${label}: ${Math.ceil(value)} / ${max}`;
    element.children[0].textContent = text;
    element.children[1].max = max;
    element.children[1].value = value;
    element.children[1].setAttribute('aria-label', text);
  }

  function updatePlaybackPanel(panel, member, rules, reduced, side) {
    const progress = panel.hp.children[1];
    const initialHp = progress.value;
    const animate = !reduced && panel.slot === member.slot && progress.max === member.maxHp && member.hp < initialHp;
    panel.name.textContent = member.name;
    const current = match?.battle[side].team[member.slot];
    panel.image.replaceChildren(...(current?.imageUrl ? [companionImage(current)] : []));
    panel.slot = member.slot;
    updateMeter(panel.stamina, 'Stamina', member.stamina, rules.maxStamina);
    if (!animate) {
      updateMeter(panel.hp, 'HP', member.hp, member.maxHp);
      return Promise.resolve();
    }
    return new Promise(resolve => {
      let start;
      function frame(now) {
        start ??= now;
        const elapsed = Math.min(1, (now - start) / 400);
        const fraction = 1 - (1 - elapsed) ** 2;
        updateMeter(panel.hp, 'HP', initialHp + (member.hp - initialHp) * fraction, member.maxHp);
        if (elapsed < 1) window.requestAnimationFrame(frame);
        else resolve();
      }
      window.requestAnimationFrame(frame);
    });
  }

  async function playRound(events, rules) {
    if (!playback || !events?.length) return;
    playback.log.replaceChildren();
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    const animations = {
      attack: 'battle-action-attack', special: 'battle-action-special',
      defend: 'battle-action-defend', rest: 'battle-action-rest',
      switch: 'battle-action-switch', replacement: 'battle-action-switch',
      poison: 'battle-action-hit', failed: 'battle-action-failed'
    };
    for (const event of events) {
      playback.message.textContent = event.messages.join(' ');
      event.messages.forEach(message => playback.log.append(node('li', '', message)));
      const actor = event.side && playback[event.side].element;
      const target = event.side && (event.kind === 'attack' || event.kind === 'special')
        ? playback[event.side === 'player' ? 'bot' : 'player'].element : null;
      const animation = animations[event.kind];
      if (actor && animation) actor.classList.add(animation);
      if (target) target.classList.add('battle-action-hit');
      sound.play(event.kind);
      await new Promise(resolve => window.setTimeout(resolve, reduced ? 60 : 480));
      if (actor && animation) actor.classList.remove(animation);
      if (target) target.classList.remove('battle-action-hit');
      await Promise.all([
        updatePlaybackPanel(playback.player, event.player, rules, reduced, 'player'),
        updatePlaybackPanel(playback.bot, event.bot, rules, reduced, 'bot')
      ]);
      playback.rosterTeam[event.bot.slot] = event.bot;
      renderOpponentRoster(playback.roster, playback.rosterTeam, event.bot.slot);
    }
  }

  function switchDialog(battle, rules) {
    const dialog = node('dialog', 'battle-switch-dialog');
    dialog.setAttribute('aria-labelledby', 'battleSwitchTitle');
    const title = node('h2', '', 'Choose a companion');
    title.id = 'battleSwitchTitle';
    dialog.append(title, node('p', 'muted-note', 'Switching uses your move this round.'));
    const list = node('div', 'battle-switch-list');
    battle.player.team.forEach((member, slot) => {
      if (slot === battle.player.active) return;
      const card = node('article', 'battle-switch-card');
      if (member.imageUrl) card.append(companionImage(member));
      card.append(node('h3', '', `${member.name}${member.hp === 0 ? ' · Knocked out' : ''}`));
      card.append(meter('HP', member.hp, member.maxHp), meter('Stamina', member.stamina, rules.maxStamina));
      card.append(node('p', 'muted-note', `HP ${member.stats.HP} · DMG ${member.stats.DMG} · DEF ${member.stats.DEF} · SPD ${member.stats.SPD} · CRIT ${member.stats.CRIT}%`));
      card.append(node('p', 'muted-note', `${member.special[0]}: ${specialDescription(member.special)}`));
      if (effects(member)) card.append(node('p', 'muted-note', effects(member)));
      card.append(button(`Switch to ${member.name}`, () => {
        dialog.close();
        void act('switch', slot);
      }, member.hp === 0, 'btn secondary-btn'));
      list.append(card);
    });
    if (!list.children.length) list.append(node('p', 'muted-note', 'No other companions on your team.'));
    dialog.append(list, button('Close', () => dialog.close(), false, 'btn secondary-btn'));
    return dialog;
  }

  function companionImage(member) {
    const image = node('img', 'companion-card-image');
    if (member.thumbnailUrl) {
      image.addEventListener('error', () => {
        console.error('Companion thumbnail failed to load; using the original image.');
        image.src = member.imageUrl;
      }, { once: true });
    }
    image.src = member.thumbnailUrl || member.imageUrl;
    image.alt = '';
    return image;
  }

  function render(intro = false) {
    const active = Boolean(match && !match.battle.result);
    sound.setBattle(active, intro);
    const waitingChallenge = challenges.some(challenge => !challenge.incoming);
    start.disabled = busy || active || Boolean(outcome) || queued || waitingChallenge || !team.length || team.some(member => !member.name);
    refresh.disabled = busy;
    setup.hidden = active || Boolean(outcome);
    duelSetup.hidden = active || Boolean(outcome);
    duelQueue.disabled = busy || !team.length || team.some(member => !member.name);
    duelSearch.disabled = busy;
    duelQueue.textContent = queued ? 'Leave queue' : 'Find a free match';
    teamLabel.textContent = team.length
      ? team.map((member, index) => `${index + 1}. ${member.name || `${member.key} (unavailable)`}`).join(' · ')
      : 'Your team is empty. Add companions from your profile first.';
    arena.replaceChildren();
    playback = null;
    duelTimer = null;
    if (outcome) {
      const screen = node('section', `battle-result battle-result-${outcome}`);
      screen.setAttribute('aria-labelledby', 'battleResultTitle');
      const emblem = node('div', 'battle-result-emblem', outcome === 'win' ? '✦' : '◇');
      emblem.setAttribute('aria-hidden', 'true');
      const title = node('h2', '', results[outcome]);
      title.id = 'battleResultTitle';
      title.setAttribute('tabindex', '-1');
      screen.append(
        emblem, node('p', 'eyebrow', outcomeMode === 'pvp' ? 'Player battle complete' : 'Practice battle complete'), title,
        node('p', '', outcome === 'win' ? 'Your team won the battle.' : 'Your team was defeated.'),
        node('p', 'muted-note', 'Your companions have no lasting injuries.'),
        button('Back to arena', () => {
          outcome = null;
          status.textContent = '';
          render();
          start.focus();
        })
      );
      arena.append(screen);
      title.focus();
      return;
    }
    if (!active) return;
    const { battle, rules } = match;
    const player = battle.player.team[battle.player.active];
    const opponent = battle.bot.team[battle.bot.active];
    const opponentIdentity = battle.opponent ?? { id: null, name: 'Arena Challenger' };
    const playerName = profiles.get(user.id)?.name || user.displayName || 'You';

    arena.append(node('h2', 'battle-round', `Round ${battle.round}`));
    if (match.mode === 'pvp') {
      duelTimer = node('p', 'duel-timer');
      arena.append(duelTimer);
      updateDuelTimer();
      arena.append(node('p', 'muted-note', match.submitted ? 'Move locked in. Waiting for your opponent.' : 'Choose your move. Your opponent cannot see it yet.'));
      if (match.wager) arena.append(node('p', 'muted-note', `Bet: $${match.wager.toLocaleString()} per player.`));
    }
    const playbackMessage = node('p', 'battle-playback', '');
    playbackMessage.setAttribute('role', 'status');
    playbackMessage.setAttribute('aria-live', 'polite');
    arena.append(playbackMessage);
    const board = node('div', 'battle-board');
    const enemyPanel = node('section', 'battle-opponent-panel');
    enemyPanel.append(identity(opponentIdentity.name, opponentIdentity.id, match.mode === 'pvp' ? 'Player opponent' : 'Computer opponent'));
    const opponentName = node('h4', '', opponent.name);
    const opponentImage = node('div');
    if (opponent.imageUrl) opponentImage.append(companionImage(opponent));
    const opponentHp = meter('HP', opponent.hp, opponent.maxHp);
    const opponentStamina = meter('Stamina', opponent.stamina, rules.maxStamina);
    enemyPanel.append(opponentImage, opponentName, opponentHp, opponentStamina);
    if (effects(opponent)) enemyPanel.append(node('p', 'muted-note', effects(opponent)));
    const roster = node('ul', 'battle-opponent-roster');
    roster.setAttribute('aria-label', 'Opponent team');
    renderOpponentRoster(roster, battle.bot.team, battle.bot.active);
    enemyPanel.append(node('h4', '', 'Opponent team'), roster);
    board.append(enemyPanel);

    const playerPanel = node('section', 'battle-player-panel');
    playerPanel.append(identity(playerName, user.id, 'You'));
    const playerNameHeading = node('h4', '', player.name);
    const playerImage = node('div');
    if (player.imageUrl) playerImage.append(companionImage(player));
    const playerHp = meter('HP', player.hp, player.maxHp);
    const playerStamina = meter('Stamina', player.stamina, rules.maxStamina);
    playerPanel.append(playerImage, playerNameHeading, playerHp, playerStamina);
    if (effects(player)) playerPanel.append(node('p', 'muted-note', effects(player)));
    board.append(playerPanel);

    const commands = node('section', 'battle-commands');
    commands.setAttribute('aria-label', 'Choose a move');
    const prompt = node('div', 'battle-command-prompt');
    prompt.append(node('h3', '', `What will\n${player.name} do?`));
    const moves = node('div', 'battle-buttons');
    const locked = match.mode === 'pvp' && match.submitted;
    const special = button(`${player.special[0]} · ${rules.specialCost} stamina`, () => act('special'), locked || player.stamina < rules.specialCost);
    special.title = `${specialDescription(player.special)} Resolves at ${rules.specialSpeedPercent}% speed.`;
    const dialog = switchDialog(battle, rules);
    moves.append(
      button(`Attack · ${rules.attackCost} stamina`, () => act('attack'), locked || player.stamina < rules.attackCost),
      special,
      button('Defend', () => act('defend'), locked),
      button(`Rest · +${rules.restGain} stamina`, () => act('rest'), locked),
      button('Switch companion', () => dialog.showModal(), locked, 'btn secondary-btn'),
      button('Forfeit battle', () => {
        if (window.confirm(match.mode === 'pvp' ? 'Forfeit this battle and lose your bet?' : 'Forfeit this practice battle?')) void act('forfeit');
      }, false, 'btn secondary-btn')
    );
    commands.append(prompt, moves, dialog);
    board.append(commands);
    arena.append(board);

    const log = node('section', 'battle-log');
    log.append(node('h3', '', 'Battle log'));
    const events = node('ul');
    battle.log.forEach(message => events.append(node('li', '', message)));
    log.append(events, button('Refresh battle', () => match.mode === 'pvp' ? pollDuel() : load(), false, 'nav-link'));
    arena.append(log);
    playback = {
      player: { element: playerPanel, image: playerImage, name: playerNameHeading, hp: playerHp, stamina: playerStamina, slot: battle.player.active },
      bot: { element: enemyPanel, image: opponentImage, name: opponentName, hp: opponentHp, stamina: opponentStamina, slot: battle.bot.active },
      roster, rosterTeam: battle.bot.team.map(member => member && { name: member.name, hp: member.hp, maxHp: member.maxHp }),
      message: playbackMessage, log: events
    };
  }

  async function load() {
    if (!user || busy) return;
    if (match?.mode === 'pvp') return pollDuel();
    busy = true;
    render();
    try {
      const [battle, currentTeam] = await Promise.all([
        request('/battles'), request(`/teams/${encodeURIComponent(user.id)}`)
      ]);
      match = battle.match && !battle.match.battle.result ? battle.match : null;
      outcome = null;
      team = currentTeam.members;
      status.textContent = '';
      if (match) await loadProfiles();
      else profileStatus.textContent = '';
    } catch (error) {
      status.textContent = `Could not load the arena: ${error.message}`;
    } finally {
      busy = false;
      render();
    }
  }

  function syncDuelTimer(current) {
    const deadline = Date.parse(current.deadline);
    const serverNow = Date.parse(current.serverNow);
    timerRemaining = Number.isFinite(deadline) && Number.isFinite(serverNow) ? Math.max(0, deadline - serverNow) : NaN;
    timerSynced = Date.now();
    updateDuelTimer();
  }

  function updateDuelTimer() {
    if (!duelTimer) return;
    const remaining = Math.max(0, timerRemaining - (Date.now() - timerSynced));
    duelTimer.textContent = Number.isFinite(remaining)
      ? `Round time: ${Math.ceil(remaining / 1000)}s`
      : 'Round timer unavailable. Refresh the battle.';
  }

  async function adoptDuel(next, intro = false) {
    const previous = match;
    if (previous && (previous.mode !== 'pvp' || previous.id !== next.id)) return;
    syncDuelTimer(next);
    if (previous && previous.revision === next.revision && previous.submitted === next.submitted &&
      previous.battle.result === next.battle.result) {
      match = next;
      return;
    }
    busy = true;
    let playbackError = '';
    try {
      if (previous && next.revision > previous.revision && next.battle.events?.length) {
        render();
        status.textContent = 'Resolving moves…';
        match = next;
        try {
          await playRound(next.battle.events, next.rules);
        } catch (error) {
          console.error('Could not play the battle animation:', error);
          playbackError = 'Could not play the battle animation.';
        }
      } else match = next;
      if (!previous) await loadProfiles();
      if (next.battle.result) {
        const result = next.battle.result;
        outcome = result === 'win' || result === 'loss' ? result : null;
        outcomeMode = 'pvp';
        if (outcome) sound.play(outcome);
        status.textContent = [next.reason && next.reason !== 'Battle complete.' ? next.reason : outcome ? '' : results[result], playbackError].filter(Boolean).join(' ');
        profileStatus.textContent = '';
        match = null;
      } else status.textContent = playbackError;
    } finally {
      busy = false;
      render(intro && !previous);
    }
  }

  function renderDuelLobby() {
    duelChallenges.replaceChildren();
    if (queued) duelChallenges.append(node('p', 'muted-note', 'Searching for a free match. Keep this page open.'));
    if (owed !== '0') duelChallenges.append(node('p', 'muted-note', `Unclaimed winnings: $${Number(owed).toLocaleString()}. Return here after spending balance to claim the remainder.`));
    challenges.forEach(challenge => {
      const line = node('div', 'duel-entry');
      const bet = challenge.wager ? `$${challenge.wager.toLocaleString()} per player` : 'free';
      line.append(node('span', '', `${challenge.incoming ? 'Challenge from' : 'Challenge to'} ${challenge.opponent} · ${bet}`));
      if (challenge.incoming) line.append(button('Accept', () => {
        if (window.confirm(`Accept ${challenge.opponent}'s challenge? ${bet}. You have 60 seconds per round.`)) {
          sound.prepare();
          void duelCommand(`/duels/challenges/${encodeURIComponent(challenge.id)}/accept`);
        }
      }, false, 'btn secondary-btn'));
      line.append(button(challenge.incoming ? 'Decline' : 'Cancel', () =>
        duelCommand(`/duels/challenges/${encodeURIComponent(challenge.id)}/cancel`), false, 'nav-link'));
      duelChallenges.append(line);
    });
  }

  async function duelCommand(path, body = {}) {
    if (busy) return;
    busy = true;
    render();
    duelStatus.textContent = '';
    try {
      const data = await request(path, body);
      if (data.match) {
        busy = false;
        queued = false;
        challenges = [];
        await adoptDuel(data.match, true);
      } else if (typeof data.queued === 'boolean') queued = data.queued;
    } catch (error) {
      duelStatus.textContent = error.message;
    } finally {
      busy = false;
      render();
      renderDuelLobby();
      void pollDuel();
    }
  }

  async function pollDuel() {
    if (!user || busy || duelPolling || outcome) return;
    duelPolling = true;
    nextIdlePollAt = Date.now() + 10_000;
    const previous = match;
    const wasWaiting = queued || challenges.length > 0;
    try {
      const data = await request('/duels/status');
      if (busy || match !== previous) return;
      queued = data.queued;
      challenges = data.challenges;
      owed = data.owed;
      renderDuelLobby();
      if (previous?.mode === 'pvp') {
        const current = (await request(`/duels/${encodeURIComponent(previous.id)}`)).match;
        if (!busy && match === previous) await adoptDuel(current);
      } else if (!previous && data.match) {
        await adoptDuel(data.match, wasWaiting);
      } else {
        start.disabled = busy || Boolean(match) || queued || challenges.some(challenge => !challenge.incoming) ||
          !team.length || team.some(member => !member.name);
        duelQueue.textContent = queued ? 'Leave queue' : 'Find a free match';
      }
    } catch (error) {
      duelStatus.textContent = `Could not refresh player battles: ${error.message}`;
    } finally {
      duelPolling = false;
    }
  }

  duelQueue.addEventListener('click', () => {
    if (!queued) sound.prepare();
    void duelCommand(queued ? '/duels/queue/leave' : '/duels/queue/join');
  });
  duelSearch.addEventListener('input', () => {
    const search = String(duelSearch.value).trim();
    const sequence = ++searchSequence;
    window.clearTimeout(searchTimer);
    duelSearchResults.replaceChildren();
    if (!search || !user) return;
    searchTimer = window.setTimeout(async () => {
      try {
        const data = await request(`/duels/players?search=${encodeURIComponent(search)}`);
        if (sequence !== searchSequence) return;
        if (!data.players.length) duelSearchResults.append(node('p', 'muted-note', 'No players found.'));
        data.players.forEach(player => {
          const suggestion = node('button', 'duel-suggestion');
          suggestion.type = 'button';
          suggestion.append(node('span', '', player.name), node('span', 'duel-suggestion-id', player.id));
          suggestion.addEventListener('click', () => {
            if (busy || match || outcome) return;
            const value = Number(duelWager.value);
            if (!String(duelWager.value).trim() || !Number.isSafeInteger(value) || value < 0 || value > 4503599627370495) {
              duelStatus.textContent = 'Enter a valid whole-number bet.';
              return;
            }
            if (window.confirm(`Challenge ${player.name} for $${value.toLocaleString()} per player? Both players have 60 seconds per round.`)) {
              searchSequence++;
              duelSearch.value = '';
              duelSearchResults.replaceChildren();
              sound.prepare();
              void duelCommand('/duels/challenges', { opponent: player.id, wager: value });
            }
          });
          duelSearchResults.append(suggestion);
        });
      } catch (error) {
        if (sequence === searchSequence) duelSearchResults.append(node('p', 'muted-note', `Could not search players: ${error.message}`));
      }
    }, 250);
  });

  async function act(move, slot) {
    if (busy || !match || match.battle.result) return;
    if (match.mode === 'pvp' && match.submitted && move !== 'forfeit') return;
    if (move !== 'forfeit') sound.prepare();
    busy = true;
    render();
    status.textContent = 'Resolving moves…';
    try {
      const previous = match;
      const data = await request(`/${match.mode === 'pvp' ? 'duels' : 'battles'}/${encodeURIComponent(match.id)}/action`, {
        move, revision: match.revision, ...(slot === undefined ? {} : { slot })
      });
      match = data.match;
      let playbackError = '';
      if (move !== 'forfeit' && (match.mode !== 'pvp' || match.revision > previous.revision)) {
        try {
          await playRound(match.battle.events, match.rules);
        } catch (error) {
          console.error('Could not play the battle animation:', error);
          playbackError = 'Could not play the battle animation.';
        }
      }
      if (match.battle.result) {
        const result = match.battle.result;
        outcome = result === 'win' || result === 'loss' ? result : null;
        outcomeMode = match.mode === 'pvp' ? 'pvp' : 'practice';
        if (outcome) sound.play(outcome);
        status.textContent = [match.reason && match.reason !== 'Battle complete.' ? match.reason : outcome ? '' : results[result], playbackError].filter(Boolean).join(' ');
        profileStatus.textContent = '';
        match = null;
      } else {
        status.textContent = playbackError;
        if (match.mode === 'pvp') syncDuelTimer(match);
      }
    } catch (error) {
      status.textContent = `${error.message} Refresh to check the current battle.`;
    } finally {
      busy = false;
      render();
    }
  }

  start.addEventListener('click', async () => {
    if (busy || outcome) return;
    sound.prepare();
    busy = true;
    let started = false;
    render();
    try {
      match = (await request('/battles/start', {})).match;
      started = Boolean(match && !match.battle.result);
      status.textContent = '';
      await loadProfiles();
    } catch (error) {
      status.textContent = `${error.message} Refresh to check your team or battle.`;
    } finally {
      busy = false;
      render(started);
    }
  });
  refresh.addEventListener('click', load);
  (window.siteReloadGuards ??= []).push(() => busy || Boolean(match));
  if (window.setInterval) {
    window.setInterval(() => {
      const idle = !queued && challenges.length === 0 && match?.mode !== 'pvp';
      if (!idle || Date.now() >= nextIdlePollAt) void pollDuel();
    }, 2000);
    window.setInterval(updateDuelTimer, 500);
  }
  document.addEventListener?.('visibilitychange', () => {
    if (document.visibilityState === 'visible') void pollDuel();
  });
  void authReady.then(auth => {
    if (!auth.user) {
      status.textContent = 'Sign in to use the arena.';
      return;
    }
    user = auth.user;
    return load().then(() => {
      if (window.setInterval) return pollDuel();
    });
  });
})();
