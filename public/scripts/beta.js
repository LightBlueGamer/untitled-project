const STORAGE_KEY = 'prestigious-beta-profile-v1';
const defaults = Object.freeze({ balance: 2500, level: 12, experience: 480, skillPoints: 6 });
let betaProfile = loadBetaProfile();

function validInteger(value, min, max) {
  return Number.isSafeInteger(value) && value >= min && value <= max;
}

function loadBetaProfile() {
  try {
    const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY));
    if (parsed && validInteger(parsed.balance, 0, 999999999999)
      && validInteger(parsed.level, 1, 10000)
      && validInteger(parsed.experience, 0, 999999999999)
      && validInteger(parsed.skillPoints, 0, 1000000)) return parsed;
  } catch (error) {
    console.error('Could not restore beta sandbox:', error);
  }
  return { ...defaults };
}

function saveBetaProfile(message = 'Sandbox values saved locally.') {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(betaProfile));
  renderBetaProfile();
  document.querySelector('#betaStatus').textContent = message;
}

function renderBetaProfile() {
  document.querySelector('#betaBalanceDisplay').textContent = `$${betaProfile.balance.toLocaleString()}`;
  document.querySelector('#betaLevelDisplay').textContent = betaProfile.level.toLocaleString();
  document.querySelector('#betaExperienceDisplay').textContent = betaProfile.experience.toLocaleString();
  document.querySelector('#betaSkillPointsDisplay').textContent = betaProfile.skillPoints.toLocaleString();
  document.querySelector('#betaBalanceInput').value = betaProfile.balance;
  document.querySelector('#betaLevelInput').value = betaProfile.level;
  document.querySelector('#betaExperienceInput').value = betaProfile.experience;
  document.querySelector('#betaSkillPointsInput').value = betaProfile.skillPoints;
}

document.querySelector('#betaProfileForm').addEventListener('submit', event => {
  event.preventDefault();
  betaProfile = {
    balance: Number(document.querySelector('#betaBalanceInput').value),
    level: Number(document.querySelector('#betaLevelInput').value),
    experience: Number(document.querySelector('#betaExperienceInput').value),
    skillPoints: Number(document.querySelector('#betaSkillPointsInput').value),
  };
  saveBetaProfile();
});

document.querySelector('#betaReset').addEventListener('click', () => {
  if (!window.confirm('Reset all local beta sandbox values?')) return;
  betaProfile = { ...defaults };
  saveBetaProfile('Sandbox reset to its defaults.');
});

const betaTabs = {
  profile: ['Your beta profile', 'Fake profile values are editable on the beta home sandbox.'],
  compendium: ['Beta compendium', 'Companion beta features will use isolated test catalog data.'],
  store: ['Beta store', 'Purchases made in beta features use only the local fake balance.'],
  wiki: ['Beta wiki', 'Documentation for features being tested before release.'],
  changelog: ['Beta changelog', 'Preview upcoming feature notes.'],
  credits: ['Beta credits', 'Artist and contributor previews can be tested here.'],
  casino: ['Beta casino', 'Games use fake funds and never create real wagers.'],
  battle: ['Beta arena', 'Battles here will use local test teams and fake rewards.'],
  trade: ['Beta trade', 'Trade experiments use temporary browser-local assets.'],
  leaderboard: ['Beta leaderboard', 'This view is isolated from the real community leaderboard.'],
  admin: ['Beta server admin', 'Server experiments do not apply real settings.'],
  developer: ['Beta tools', 'Developer beta previews without production changes.'],
};
const selectedTab = new URLSearchParams(location.search).get('tab');
if (selectedTab && betaTabs[selectedTab]) {
  const [title, description] = betaTabs[selectedTab];
  document.querySelector('#betaTabTitle').textContent = title;
  document.querySelector('#betaTabDescription').textContent = description;
  document.querySelector('#betaTabPage').classList.remove('hidden');
  document.querySelector('#betaTabPage').scrollIntoView?.({ behavior: 'smooth' });
}

renderBetaProfile();
