let boostRequest = 0;
let boostExpiryTimer = null;
let voteExpiryTimer = null;

function statGroup(title, icon, stats) {
  return `<section class="overview-group">
    <h4><span class="overview-icon" aria-hidden="true">${esc(icon)}</span>${esc(title)}</h4>
    <dl>${stats.map(([label, value]) => `<div><dt>${esc(label)}</dt><dd>${fmt(value)}</dd></div>`).join('')}</dl>
  </section>`;
}

function renderProfileOverview(p) {
  const rewards = p.profileBonuses?.messageRewards;
  const voteKnown = p.votes && 'boost' in p.votes;
  const voteStreak = Number(p.votes?.streak) || 0;
  const summaryItems = [
    ['Balance', `$${Number(p.balance ?? 0).toLocaleString()}`],
    ['Skill points', Number(p.skillPoints ?? 0).toLocaleString()],
    ['Regular XP', rewards ? formatProfileRange(rewards.experience.reward) : 'Unavailable'],
    ['Vote streak', voteKnown ? `${voteStreak.toLocaleString()} day${voteStreak === 1 ? '' : 's'}` : 'Unavailable']
  ];
  $('#profileOverviewSummary').innerHTML = summaryItems.map(([label, value]) =>
    `<div><span>${esc(label)}</span><strong>${esc(value)}</strong></div>`
  ).join('');
  $('#statGrid').innerHTML = [
    statGroup('Resources', '◆', [
      ['Balance', `$${Number(p.balance ?? 0).toLocaleString()}`],
      ['Skill points', p.skillPoints ?? 0],
      ['Companion slots', p.companionSlots ?? 1],
      ['Tool slots', p.toolSlots ?? 1]
    ]),
    statGroup(voteKnown ? 'Message rewards' : 'Message rewards (vote status unavailable)', '✦', [
      ['Experience multiplier', rewards ? `${formatProfileMultiplier(rewards.experience.multiplier)}× base` : 'Unavailable'],
      ['Money multiplier', rewards ? `${formatProfileMultiplier(rewards.balance.multiplier)}× base` : 'Unavailable'],
      ['Regular XP / message', rewards ? formatProfileRange(rewards.experience.reward) : 'Unavailable'],
      ['Regular money / message', rewards ? formatProfileRange(rewards.balance.reward, '$') : 'Unavailable']
    ]),
    statGroup('Companion bonuses', '✧', [
      ['Prestige appearance multiplier', `${Number(p.prestigeCompanionSpawnMultiplier ?? 1).toLocaleString()}×`],
      ['Prestige rarity multiplier', `${Number(p.prestigeCompanionRarityMultiplier ?? 1).toLocaleString()}×`]
    ]),
    statGroup('Scavenging bonuses', '⌕', [
      ['Scavenge item bonus', `${Number(p.scavengeWeightMultiplier ?? 1).toLocaleString()}×`],
      ['Rare-find bonus', `${Number(p.scavengeRarityMultiplier ?? 1).toLocaleString()}×`],
      ['Extra item chance', `${Math.round(Number(p.scavengeExtraFindChance ?? 0) * 100)}%`]
    ])
  ].join('');
}

function scheduleVoteExpiry(id, player, version) {
  window.clearTimeout(voteExpiryTimer);
  const expires = Date.parse(player.votes?.boost?.expiresAt);
  if (!Number.isFinite(expires)) return;
  voteExpiryTimer = window.setTimeout(async () => {
    try {
      const response = await fetch(`${API_BASE}/${encodeURIComponent(id)}`, { cache: 'no-store' });
      if (!response.ok) throw new Error(`Request failed (${response.status})`);
      const updated = await response.json();
      if (profileId !== id || companionRequest !== version) return;
      renderProfileOverview(updated);
      scheduleVoteExpiry(id, updated, version);
    } catch (error) {
      if (profileId !== id || companionRequest !== version) return;
      console.error('Could not refresh expired vote boost:', error);
      renderProfileOverview({ ...player, profileBonuses: null, votes: null });
    }
  }, Math.max(1000, Math.min(2147483647, expires - Date.now())));
}

function formatVoteMinutes(minutes) {
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return hours ? `${hours}h${rest ? ` ${rest}m` : ''}` : `${rest}m`;
}

function describeStreakReward(reward) {
  return `+${reward.boostPercent}% XP and cash for ${formatVoteMinutes(reward.durationMinutes)} · Vote Crate rarity ×${Number(reward.crateRarityBonus).toFixed(2)}`;
}

function renderProfileVotes(votes) {
  const section = $('#profileVotes');
  if (!votes) {
    section.classList.add('hidden');
    return;
  }
  const streak = Number(votes.streak) || 0;
  const rewards = votes.streakRewards;
  const last = rewards.length;
  $('#profileVoteStreak').textContent = `${streak.toLocaleString()} day${streak === 1 ? '' : 's'}`;
  const ticks = $('#profileVoteTicks');
  ticks.setAttribute('aria-label', `Vote streak ${streak} of ${last}. Every 5th and 10th streak vote lengthens the boost.`);
  ticks.innerHTML = rewards.map(reward => {
    const classes = ['vote-tick'];
    if (reward.streak <= streak) classes.push('reached');
    if (reward.streak === streak) classes.push('current');
    if (reward.streak % 10 === 0) classes.push('major');
    else if (reward.streak % 5 === 0) classes.push('milestone');
    if (reward.streak <= 12) classes.push('tip-start');
    else if (reward.streak > last - 12) classes.push('tip-end');
    return `<span class="${classes.join(' ')}" data-tip="${esc(`Streak ${reward.streak}: ${describeStreakReward(reward)}`)}"></span>`;
  }).join('');
  const next = rewards.find(reward => reward.streak === streak + 1);
  $('#profileVoteSummary').textContent = next
    ? `Next milestone: day ${next.streak} · ${describeStreakReward(next)}`
    : `Beyond day ${last}: every vote adds +1% XP and cash and improves Vote Crate rarity.`;
  $('#profileVoteNext').textContent = next
    ? 'Vote within 24 hours of your last vote to keep the streak.'
    : 'Keep voting within 24 hours to continue growing your rewards.';
  const total = Number(votes.totalVotes) || 0;
  const bonus = votes.milestoneReward;
  $('#profileVoteTotal').textContent = `Lifetime votes: ${total.toLocaleString()}`;
  $('#profileVoteMilestones').innerHTML = votes.milestones.map(milestone =>
    `<li class="vote-milestone${milestone.reached ? ' reached' : ''}" tabindex="0" data-tip="${esc(`${milestone.votes} lifetime votes: +${bonus.extraCrates} extra Vote Crate, +${bonus.boostPercent}% boost and +${formatVoteMinutes(bonus.boostMinutes)}`)}">${milestone.reached ? '✓ ' : ''}${esc(milestone.votes)}</li>`
  ).join('');
  section.classList.remove('hidden');
}

function describeProfileBoost(bonus) {
  const amount = Number(bonus.multiplier).toLocaleString(undefined, { maximumFractionDigits: 6 });
  switch (bonus.type) {
    case 'scavengeRarity': return ['Rare finds', '◇', `${amount}× weight for Rare-or-better scavenged items.`];
    case 'extraFindChance': return ['Extra find', '✚', `Adds ${Number(bonus.multiplier * 100).toLocaleString(undefined, { maximumFractionDigits: 6 })}% to the extra-item chance.`];
    case 'lootboxDrop': return ['Lootbox hunter', '▣', `${amount}× message lootbox drop chance, capped at 100%.`];
    case 'lootboxRarity': return ['Lootbox fortune', '◇', `${amount}× higher-rarity weighting per tier for lootboxes, not a guaranteed rarity.`];
    case 'lootboxReward': return ['Reward rarity', '✦', `${amount}× higher-rarity weighting per tier for lootbox items and companions, not a guaranteed rarity.`];
    case 'lootboxFind': return ['Treasure recovery', '◆', `${amount}× item and companion reward weights relative to boosts when opening lootboxes.`];
    case 'vote': return ['Vote boost', '✦', `${amount}× XP and money rewards.`];
    default: return ['Unknown boost', '?', `Effect details unavailable for ${bonus.type}; stored value ${amount}.`];
  }
}

function formatProfileMultiplier(value) {
  return Number(value).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function formatProfileRange(range, prefix = '') {
  const display = value => `${prefix}${Number(value).toLocaleString()}`;
  return range.min === range.max ? display(range.min) : `${display(range.min)}–${display(range.max)}`;
}

function formatBoostRemaining(expires, now) {
  let seconds = Math.max(0, Math.ceil((expires - now) / 1000));
  const days = Math.floor(seconds / 86400);
  seconds %= 86400;
  const hours = Math.floor(seconds / 3600);
  seconds %= 3600;
  const minutes = Math.floor(seconds / 60);
  seconds %= 60;
  return `Expires in ${days ? `${days}d ` : ''}${days || hours ? `${hours}h ` : ''}${days || hours || minutes ? `${minutes}m ` : ''}${seconds}s`;
}

function updateBoostCountdowns(bonuses, permanent) {
  const now = Date.now();
  const expiries = bonuses.map(bonus => Date.parse(bonus.expiresAt)).filter(Number.isFinite);
  if (expiries.some(expiry => expiry <= now)) {
    renderProfileBoosts(bonuses, permanent);
    return;
  }
  $('#profileBoosts').querySelectorAll('[data-boost-expires]').forEach(node => {
    node.textContent = formatBoostRemaining(Number(node.dataset.boostExpires), now);
  });
  if (expiries.length) {
    boostExpiryTimer = window.setTimeout(
      () => updateBoostCountdowns(bonuses, permanent),
      Math.max(1, Math.min(1000, Math.min(...expiries) - now)),
    );
  }
}

function renderProfileBoosts(bonuses, permanent = { prestige: [], skills: [], companions: [], tools: [] }) {
  const now = Date.now();
  const active = bonuses.filter(bonus => {
    const expires = Date.parse(bonus.expiresAt);
    return !Number.isFinite(expires) || expires > now;
  });
  const temporary = active.length
    ? `<ul class="boost-list">${active.map(bonus => {
      const [name, icon, description] = describeProfileBoost(bonus);
      const expiry = Date.parse(bonus.expiresAt);
      const countdown = Number.isFinite(expiry)
        ? `<span class="boost-expiry" data-boost-expires="${expiry}" aria-live="off">${esc(formatBoostRemaining(expiry, now))}</span>`
        : '<span class="boost-expiry">Expiry unavailable</span>';
      return `<li class="boost-card"><span class="boost-icon" aria-hidden="true">${icon}</span>
        <div><h4>${esc(name)}</h4><p>${esc(description)}</p>${countdown}</div></li>`;
    }).join('')}</ul>`
    : '<p class="boost-empty">No temporary boosts are active. Use a consumable or activate a lootbox boost to get started.</p>';
  const section = (title, entries, icon, empty) => `<section class="boost-section"><h4>${esc(title)}</h4>${
    entries.length ? `<ul class="boost-list">${entries.map(entry => `<li class="boost-card"><span class="boost-icon" aria-hidden="true">${icon}</span>
      <div><h4>${esc(entry.name)}</h4><p>${esc(entry.description)}</p></div></li>`).join('')}</ul>` : `<p class="boost-empty">${esc(empty)}</p>`}</section>`;
  const permanentCount = ['prestige', 'skills', 'companions', 'tools']
    .reduce((total, key) => total + (permanent[key]?.length ?? 0), 0);
  $('#profileBoosts').innerHTML = `<div class="profile-section-summary boost-summary">
      <div><span>Active now</span><strong>${active.length}</strong></div>
      <div><span>Permanent effects</span><strong>${permanentCount}</strong></div>
    </div>
    <section class="boost-section"><h4>Temporary boosts</h4>${temporary}${
    permanent.voteStatusKnown === false ? '<p class="boost-empty">Vote boost status unavailable.</p>' : ''}</section>
    ${section('Prestige bonuses', permanent.prestige, '♛', 'No prestige bonuses yet.')}
    ${section('Unlocked skills', permanent.skills, '✦', 'No skills unlocked.')}
    ${section('Equipped companions', permanent.companions, '♧', 'No companions equipped.')}
    ${section('Equipped tools', permanent.tools, '⚒', 'No tools equipped.')}`;
  window.clearTimeout(boostExpiryTimer);
  const expiries = active.map(bonus => Date.parse(bonus.expiresAt)).filter(Number.isFinite);
  if (expiries.length) {
    const delay = Math.max(1, Math.min(1000, Math.min(...expiries) - now));
    boostExpiryTimer = window.setTimeout(() => updateBoostCountdowns(active, permanent), delay);
  }
}

async function loadProfileBoosts(id) {
  const request = ++boostRequest;
  window.clearTimeout(boostExpiryTimer);
  $('#profileBoosts').textContent = 'Loading active boosts…';
  try {
    const [itemResponse, playerResponse] = await Promise.all([
      fetch(`/api/items/player/${encodeURIComponent(id)}`, { cache: 'no-store' }),
      fetch(`/api/players/${encodeURIComponent(id)}`, { cache: 'no-store' })
    ]);
    if (!itemResponse.ok) throw new Error(`Request failed (${itemResponse.status})`);
    if (!playerResponse.ok) throw new Error(`Request failed (${playerResponse.status})`);
    const [data, player] = await Promise.all([itemResponse.json(), playerResponse.json()]);
    const permanent = player.profileBonuses;
    if (!Array.isArray(data.bonuses) || !Array.isArray(data.equippedTools) ||
        !permanent || !Array.isArray(permanent.prestige) || !Array.isArray(permanent.skills) || !Array.isArray(permanent.companions)) {
      throw new Error('Boost data is unavailable.');
    }
    const voteBoost = player.votes?.boost;
    const bonuses = voteBoost ? [...data.bonuses, { type: 'vote', ...voteBoost }] : data.bonuses;
    if (profileId === id && request === boostRequest) {
      renderProfileBoosts(bonuses, { ...permanent, tools: data.equippedTools, voteStatusKnown: voteBoost !== undefined });
    }
  } catch (error) {
    if (profileId === id && request === boostRequest) $('#profileBoosts').textContent = `Could not load active boosts. ${error.message}`;
  }
}
