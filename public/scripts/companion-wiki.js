const wikiStatus = document.querySelector('#wikiStatus');
const wikiDetails = document.querySelector('#wikiDetails');
const wikiRetry = document.querySelector('#wikiRetry');
let wikiKey = new URLSearchParams(location.search).get('key');
let wikiGender = new URLSearchParams(location.search).get('gender') === 'M' ? 'M' : 'F';
let wikiCompanion = null;
let wikiRequest = 0;

function updateWikiUrl() {
  const params = new URLSearchParams(location.search);
  params.set('key', wikiKey);
  params.set('gender', wikiGender);
  history.pushState(null, '', `?${params.toString()}`);
}

function renderCompanionArtwork() {
  if (!wikiCompanion) return;
  const container = document.querySelector('#wikiImage');
  container.replaceChildren();
  const entries = wikiGender === 'M'
    ? [['Male', wikiCompanion.maleImageUrl]]
    : [['Female', wikiCompanion.imageUrl], ['Pregnant female', wikiCompanion.pregnantImageUrl]];
  for (const [label, url] of entries) {
    const figure = document.createElement('figure');
    const caption = document.createElement('figcaption');
    caption.textContent = label;
    figure.append(caption);
    if (url) {
      const image = document.createElement('img');
      image.className = 'companion-portrait';
      image.src = url;
      image.alt = `${wikiCompanion.name} · ${label}`;
      figure.append(image);
    } else {
      const placeholder = document.createElement('p');
      placeholder.textContent = 'Artwork not available.';
      figure.append(placeholder);
    }
    container.append(figure);
  }
}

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
  const request = ++wikiRequest;
  const key = wikiKey;
  wikiStatus.textContent = 'Loading companion…';
  wikiDetails.classList.add('hidden');
  wikiRetry.classList.add('hidden');
  try {
    if (!key) throw new Error('No companion specified.');
    document.querySelector('#wikiSettingStatus').textContent = '';
    document.querySelector('#wikiRawSection').classList.add('hidden');
    let detailed = false;
    try {
      detailed = await window.detailedOverviewEnabled();
    } catch (error) {
      console.error('Could not load detailed overview setting:', error);
      document.querySelector('#wikiSettingStatus').textContent = 'Could not load your detailed overview setting.';
    }
    if (request !== wikiRequest) return;
    const response = await fetch(`/api/companions/wiki/${encodeURIComponent(key)}${detailed ? '?details=1' : ''}`, { cache: 'no-store' });
    if (response.status === 404) throw new Error('Companion not found.');
    if (!response.ok) throw new Error(`Request failed (${response.status})`);
    const companion = await response.json();
    if (request !== wikiRequest) return;
    wikiCompanion = companion;
    window.loadAssetHighlights?.(document.querySelector('#wikiHighlights'), 'companion', key);
    const rarities = ['Common', 'Uncommon', 'Rare', 'Epic', 'Legendary', 'Mythic', 'Eternal'];
    wikiDetails.className = `rarity-${rarities.includes(companion.rarity) ? companion.rarity.toLowerCase() : 'retired'}`;
    document.querySelector('#wikiName').textContent = companion.name;
    document.querySelector('#wikiGender').value = wikiGender;
    renderCompanionArtwork();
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
      const option = document.createElement('option');
      option.value = variant.key;
      option.textContent = variant.denominator
        ? `${variant.name} · ${variant.multiplier}×`
        : variant.name;
      return option;
    });
    const selector = document.querySelector('#wikiVariant');
    selector.replaceChildren(...variants);
    selector.value = key;
    wikiStatus.textContent = '';
  } catch (error) {
    if (request !== wikiRequest) return;
    wikiStatus.textContent = `Could not load companion. ${error.message}`;
    wikiRetry.classList.remove('hidden');
  }
}

document.querySelector('#wikiVariant').addEventListener('change', event => {
  wikiKey = event.target.value;
  updateWikiUrl();
  void loadCompanionWiki();
});
document.querySelector('#wikiGender').addEventListener('change', event => {
  wikiGender = event.target.value;
  updateWikiUrl();
  renderCompanionArtwork();
});
window.addEventListener('popstate', () => {
  const params = new URLSearchParams(location.search);
  wikiKey = params.get('key');
  wikiGender = params.get('gender') === 'M' ? 'M' : 'F';
  void loadCompanionWiki();
});
wikiRetry.addEventListener('click', loadCompanionWiki);
void loadCompanionWiki();
