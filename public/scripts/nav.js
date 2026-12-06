const siteHeader = document.querySelector('#siteHeader');

siteHeader.className = 'site-header';
siteHeader.innerHTML = `
  <a id="homeTab" class="site-brand" href="/"><img class="brand-emblem" src="/logo.svg?v=2" alt=""><span class="brand-copy"><strong>Prestigious</strong><small>AN ADVENTURER'S COMPANION</small></span></a>
  <div class="header-actions">
    <a id="loginLink" class="btn hidden" href="/auth/discord">Login with Discord</a>
    <a id="accountName" class="account-name hidden" href="/profile" title="View your profile"></a>
    <form id="logoutForm" class="hidden" action="/auth/logout" method="post">
      <button class="nav-link logout-link" type="submit">Log out</button>
    </form>
    <button id="themeToggle" class="nav-link theme-toggle" type="button" aria-label="Switch to light theme">☀ Light</button>
  </div>
  <nav id="accountNav" class="account-nav" aria-label="Main navigation">
    <a id="compendiumTab" class="nav-link" href="/compendium">Compendium</a>
    <a id="storeTab" class="nav-link" href="/store">Store</a>
    <a id="wikiTab" class="nav-link" href="/wiki">Wiki</a>
    <a id="changelogTab" class="nav-link" href="/changelog">Changelog</a>
    <a id="creditsTab" class="nav-link" href="/credits">Credits</a>
    <div id="loggedInNav" class="logged-in-nav hidden">
      <a id="battleTab" class="nav-link" href="/battle">Arena</a>
      <a id="tradeTab" class="nav-link" href="/trade">Trade</a>
      <a id="casinoTab" class="nav-link" href="/casino">Casino</a>
      <a id="leaderboardTab" class="nav-link" href="/leaderboard">Leaderboard</a>
      <a id="adminTab" class="nav-link" href="/admin">Admin</a>
      <a id="developerTab" class="nav-link hidden" href="/developer">Developer</a>
    </div>
  </nav>
  <div id="shopRestockAlert" class="shop-restock-alert hidden" role="status" aria-live="polite">
    <a id="shopAlertLink" href="/store#bot-shop">The Bot Shop has a new selection. View shop</a>
    <button id="dismissShopAlert" class="btn secondary-btn" type="button">Mark read</button>
    <span id="shopAlertStatus"></span>
  </div>
`;

siteHeader.querySelector('#themeToggle').addEventListener('click', () => window.ledgerTheme.toggle());
window.ledgerTheme.refresh();

const navLinks = {
  home: siteHeader.querySelector('#homeTab'),
  leaderboard: siteHeader.querySelector('#leaderboardTab'),
  profile: siteHeader.querySelector('#accountName'),
  compendium: siteHeader.querySelector('#compendiumTab'),
  store: siteHeader.querySelector('#storeTab'),
  casino: siteHeader.querySelector('#casinoTab'),
  battle: siteHeader.querySelector('#battleTab'),
  trade: siteHeader.querySelector('#tradeTab'),
  wiki: siteHeader.querySelector('#wikiTab'),
  changelog: siteHeader.querySelector('#changelogTab'),
  credits: siteHeader.querySelector('#creditsTab'),
  admin: siteHeader.querySelector('#adminTab'),
  developer: siteHeader.querySelector('#developerTab')
};

function setNavCurrent(name) {
  Object.entries(navLinks).forEach(([key, link]) => {
    if (key === name) {
      link.setAttribute('aria-current', 'page');
    } else {
      link.removeAttribute('aria-current');
    }
  });
}

if (location.pathname === '/') {
  setNavCurrent('home');
} else if (location.pathname.startsWith('/leaderboard')) {
  setNavCurrent('leaderboard');
} else if (location.pathname === '/profile' || location.pathname === '/profile.html') {
  setNavCurrent('profile');
} else if (location.pathname.startsWith('/casino')) {
  setNavCurrent('casino');
} else if (location.pathname.startsWith('/battle')) {
  setNavCurrent('battle');
} else if (location.pathname.startsWith('/trade')) {
  setNavCurrent('trade');
} else if (location.pathname.startsWith('/skills')) {
  setNavCurrent('profile');
} else if (location.pathname === '/compendium' || location.pathname.startsWith('/companion')
    || location.pathname.startsWith('/item')) {
  setNavCurrent('compendium');
} else if (location.pathname.startsWith('/store') || location.pathname.startsWith('/auction')) {
  setNavCurrent('store');
} else if (location.pathname.startsWith('/wiki')) {
  setNavCurrent('wiki');
} else if (location.pathname.startsWith('/changelog')) {
  setNavCurrent('changelog');
} else if (location.pathname === '/credits' || location.pathname === '/credits.html') {
  setNavCurrent('credits');
} else if (location.pathname.startsWith('/developer')) {
  setNavCurrent('developer');
} else if (location.pathname === '/admin' || location.pathname === '/admin.html' || location.pathname.startsWith('/admin/')) {
  setNavCurrent('admin');
}

function showLoginUnavailable() {
  const loginLink = siteHeader.querySelector('#loginLink');
  loginLink.classList.remove('hidden');
  loginLink.textContent = 'Discord login unavailable';
  loginLink.setAttribute('aria-disabled', 'true');
  loginLink.removeAttribute('href');
}

const authReady = fetch('/api/auth/me', { cache: 'no-store' })
  .then(response => {
    if (!response.ok) {
      throw new Error(`Request failed (${response.status})`);
    }
    return response.json();
  })
  .then(auth => {
    siteHeader
      .querySelector('#loginLink')
      .classList.toggle('hidden', Boolean(auth.user) || !auth.enabled);
    siteHeader
      .querySelector('#loggedInNav')
      .classList.toggle('hidden', !auth.user);
    siteHeader
      .querySelector('#logoutForm')
      .classList.toggle('hidden', !auth.user);
    siteHeader.querySelector('#developerTab').classList.toggle('hidden', !auth.isDeveloper);

    if (auth.user) {
      siteHeader.querySelector('#accountName').classList.remove('hidden');
      siteHeader.querySelector('#accountName').textContent =
        auth.user.displayName;
    } else if (!auth.enabled) {
      showLoginUnavailable();
    }

    return auth;
  })
  .catch(error => {
    console.error('Could not check Discord login status:', error);
    showLoginUnavailable();
    return { enabled: false, user: null };
  });

let shopAlertGeneration = null;
async function checkShopAlert() {
  try {
    const response = await fetch('/api/bot-shop/alert', { cache: 'no-store' });
    if (!response.ok) throw new Error(`Request failed (${response.status})`);
    const alert = await response.json();
    shopAlertGeneration = alert.generation;
    siteHeader.querySelector('#shopRestockAlert').classList.toggle('hidden', !alert.unread);
    siteHeader.querySelector('#shopAlertLink').classList.remove('hidden');
    siteHeader.querySelector('#dismissShopAlert').classList.remove('hidden');
    siteHeader.querySelector('#shopAlertStatus').textContent = '';
  } catch (error) {
    console.error('Could not load Bot Shop restock alert:', error);
    siteHeader.querySelector('#shopRestockAlert').classList.remove('hidden');
    siteHeader.querySelector('#shopAlertLink').classList.add('hidden');
    siteHeader.querySelector('#dismissShopAlert').classList.add('hidden');
    siteHeader.querySelector('#shopAlertStatus').textContent = 'Could not load restock alerts.';
  }
}
siteHeader.querySelector('#dismissShopAlert').addEventListener('click', async event => {
  if (!shopAlertGeneration) return;
  const button = event.currentTarget;
  button.disabled = true;
  try {
    const response = await fetch('/api/bot-shop/alert/read', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
      body: JSON.stringify({ generation: shopAlertGeneration })
    });
    if (!response.ok) throw new Error(`Request failed (${response.status})`);
    await checkShopAlert();
  } catch (error) {
    siteHeader.querySelector('#shopAlertStatus').textContent = `Could not mark alert read. ${error.message}`;
  } finally { button.disabled = false; }
});
void authReady.then(auth => {
  if (auth.user) {
    void checkShopAlert();
    window.setInterval(checkShopAlert, 60000);
  }
});
