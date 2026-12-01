const wikiStatus = document.querySelector('#wikiStatus');
const wikiDetails = document.querySelector('#wikiDetails');
const wikiRetry = document.querySelector('#wikiRetry');
const wikiKey = new URLSearchParams(location.search).get('key');

function formatOdds(value) {
  return value === 0 ? '0' : value.toLocaleString(undefined, { maximumSignificantDigits: 8 });
}

function formatOneIn(percentage) {
  if (!Number.isFinite(percentage) || percentage < 0 || percentage > 100) {
    throw new Error('Invalid encounter probability.');
  }
  if (percentage === 0) return 'Cannot appear';
  return `1 in ${Math.round(100 / percentage).toLocaleString()}`;
}

function companionBonusDetail(bonus) {
  const number = window.formatDetailedNumber;
  switch (bonus.type) {
    case 'experienceMultiplier': return ['XP multiplier', `${number(bonus.multiplier)}×`];
    case 'balanceMultiplier': return ['Money multiplier', `${number(bonus.multiplier)}×`];
    case 'casinoPayoutMultiplier': return ['Casino payout multiplier', `${number(bonus.multiplier)}×`];
    case 'rareEncounterWeightMultiplier': return ['Rare-or-higher encounter weight multiplier', `${number(bonus.multiplier)}×`];
    case 'experienceFlat': return ['XP added to rewards', `+${number(bonus.amount)} XP`];
    case 'balanceFlat': return ['Money added to message rewards', `+$${number(bonus.amount)}`];
    case 'skillPointsFlat': return ['Skill points added per level', `+${number(bonus.amount)}`];
    default: throw new Error('Unknown companion bonus.');
  }
}

async function loadCompanionWiki() {
  wikiStatus.textContent = 'Loading companion…';
  wikiDetails.classList.add('hidden');
  wikiRetry.classList.add('hidden');
  try {
    if (!wikiKey) throw new Error('No companion specified.');
    document.querySelector('#wikiSettingStatus').textContent = '';
    document.querySelector('#wikiRawSection').classList.add('hidden');
    let detailed = false;
    try {
      detailed = await window.detailedOverviewEnabled();
    } catch (error) {
      console.error('Could not load detailed overview setting:', error);
      document.querySelector('#wikiSettingStatus').textContent = 'Could not load your detailed overview setting.';
    }
    const response = await fetch(`/api/companions/wiki/${encodeURIComponent(wikiKey)}${detailed ? '?details=1' : ''}`, { cache: 'no-store' });
    if (response.status === 404) throw new Error('Companion not found.');
    if (!response.ok) throw new Error(`Request failed (${response.status})`);
    const companion = await response.json();
    const rarities = ['Common', 'Uncommon', 'Rare', 'Epic', 'Legendary', 'Mythic', 'Eternal'];
    wikiDetails.className = `rarity-${rarities.includes(companion.rarity) ? companion.rarity.toLowerCase() : 'retired'}`;
    document.querySelector('#wikiName').textContent = companion.name;
    const imageContainer = document.querySelector('#wikiImage');
    imageContainer.replaceChildren();
    if (companion.imageUrl) {
      const image = document.createElement('img');
      image.className = 'companion-portrait';
      image.src = companion.imageUrl;
      image.alt = companion.name;
      imageContainer.append(image);
    }
    document.querySelector('#wikiRarity').textContent = companion.rarity;
    document.querySelector('#wikiDescription').textContent = companion.description;
    document.querySelector('#wikiCount').textContent = BigInt(companion.quantity).toLocaleString();
    document.querySelector('#wikiWeight').textContent = formatOdds(companion.weight);
    document.querySelector('#wikiChance').textContent = formatOneIn(companion.percentage);
    if (detailed) {
      if (!companion.rawDetails) throw new Error('Detailed companion information is unavailable.');
      const details = companion.rawDetails;
      const number = window.formatDetailedNumber;
      window.renderDetailedStats(document.querySelector('#wikiRawDetails'), [
        ['Companion ID', details.key],
        ['Base weight', number(details.baseWeight)],
        ['Rarity selection weight', number(details.rarityWeight)],
        ['Circulation divisor', number(details.circulationDivisor)],
        ['Adjusted individual total for rarity', number(details.rarityIndividualTotal)],
        ['Adjusted weight', number(details.adjustedWeight)],
        ['Total selection weight', number(details.totalWeight)],
        ['Chance when a companion appears', `${number(details.probabilityPercent)}%`],
      ]);
      window.renderDetailedStats(document.querySelector('#wikiBonusDetails'), [companionBonusDetail(details.bonus)]);
      document.querySelector('#wikiRawSection').classList.remove('hidden');
    }
    const stats = Object.entries(companion.stats).map(([name, value]) => {
      const item = document.createElement('div');
      const label = document.createElement('dt');
      const amount = document.createElement('dd');
      label.textContent = name;
      amount.textContent = value;
      item.append(label, amount);
      return item;
    });
    document.querySelector('#wikiStats').replaceChildren(...stats);
    const variants = companion.variants.map(variant => {
      const row = document.createElement('li');
      row.className = 'item-recipe-card';
      const link = document.createElement('a');
      link.className = 'item-recipe-name';
      link.href = `/companion?key=${encodeURIComponent(variant.key)}`;
      link.textContent = variant.name;
      const odds = document.createElement('span');
      odds.className = 'item-recipe-quantity';
      odds.textContent = variant.denominator ? `${variant.multiplier}× · 1 in ${variant.denominator.toLocaleString()}` : 'Base';
      row.append(link, odds);
      return row;
    });
    document.querySelector('#wikiVariants').replaceChildren(...variants);
    wikiStatus.textContent = '';
  } catch (error) {
    wikiStatus.textContent = `Could not load companion. ${error.message}`;
    wikiRetry.classList.remove('hidden');
  }
}

wikiRetry.addEventListener('click', loadCompanionWiki);
void loadCompanionWiki();
