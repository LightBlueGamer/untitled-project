const siteHeader = document.querySelector('#siteHeader');

siteHeader.className = 'site-header';
siteHeader.innerHTML = `
  <a id="homeTab" class="site-brand" href="/"><img class="brand-emblem" src="/logo.svg?v=2" alt=""><span class="brand-copy"><strong>Prestigious</strong><small>AN ADVENTURER'S COMPANION</small></span></a>
  <div class="header-actions">
    <a id="loginLink" class="btn hidden" href="/auth/discord">Login with Discord</a>
    <button id="mobileMenuToggle" class="mobile-menu-toggle" type="button" aria-expanded="false" aria-controls="accountNav">
      <span aria-hidden="true">☰</span><span>Menu</span>
    </button>
    <div id="notificationCenter" class="notification-center hidden">
      <button id="notificationToggle" class="notification-toggle" type="button" aria-label="Notifications" aria-expanded="false" aria-controls="notificationMenu">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M12 22a2.3 2.3 0 0 0 2.2-2H9.8a2.3 2.3 0 0 0 2.2 2Zm7-5-1.6-1.6V10a5.4 5.4 0 0 0-4.1-5.3V4a1.3 1.3 0 1 0-2.6 0v.7A5.4 5.4 0 0 0 6.6 10v5.4L5 17v1h14v-1Z"/></svg>
        <span id="notificationBadge" class="notification-badge hidden"></span>
      </button>
      <div id="notificationMenu" class="notification-menu hidden">
        <div class="notification-menu-heading"><h2>Notifications</h2><button id="notificationReadAll" type="button" class="nav-link">Mark all read</button></div>
        <p id="notificationMenuStatus" class="status" role="status"></p>
        <div id="notificationPreview"></div>
        <a class="notification-view-all" href="/notifications">View all notifications</a>
      </div>
    </div>
    <div id="accountMenu" class="account-menu hidden">
      <button id="accountMenuToggle" class="account-menu-toggle" type="button" aria-expanded="false" aria-controls="accountMenuPanel">
        <span>Account</span><span aria-hidden="true">⌄</span>
      </button>
      <div id="accountMenuPanel" class="account-menu-panel hidden">
        <a id="accountName" class="account-name hidden" href="/profile" title="View your profile"></a>
        <a class="account-menu-link" href="/notifications">Notifications</a>
        <a id="skillsTab" class="account-menu-link" href="/skills">Skill tree</a>
        <a class="account-menu-link" href="/profile?tab=settings">Settings</a>
        <a id="adminTab" class="account-menu-link" href="/admin">Admin</a>
        <a id="developerTab" class="account-menu-link hidden" href="/developer">Developer</a>
        <a id="betaTab" class="account-menu-link hidden" href="/beta">Beta</a>
        <button id="themeToggle" class="account-menu-link theme-toggle" type="button" aria-label="Switch to light theme">☀ Light</button>
        <form id="logoutForm" class="hidden" action="/auth/logout" method="post">
          <button class="account-menu-link logout-link" type="submit">Log out</button>
        </form>
      </div>
    </div>
  </div>
  <nav id="accountNav" class="account-nav" aria-label="Main navigation">
    <details id="playMenu" class="nav-dropdown">
      <summary id="playMenuSummary" class="nav-link">Play</summary>
      <div class="nav-dropdown-panel">
        <a id="battleTab" class="nav-link" href="/battle">Arena</a>
        <a id="tradeTab" class="nav-link" href="/trade">Trade</a>
        <a id="casinoTab" class="nav-link" href="/casino">Casino</a>
      </div>
    </details>
    <details id="compendiumMenu" class="nav-dropdown">
      <summary id="compendiumMenuSummary" class="nav-link">Compendium</summary>
      <div class="nav-dropdown-panel">
        <a id="compendiumTab" class="nav-link" href="/compendium">Companions</a>
        <a id="itemsTab" class="nav-link" href="/items">Items</a>
      </div>
    </details>
    <details id="marketplaceMenu" class="nav-dropdown">
      <summary id="marketplaceMenuSummary" class="nav-link">Marketplace</summary>
      <div class="nav-dropdown-panel">
        <a id="storeTab" class="nav-link" href="/store">Store</a>
        <a id="auctionTab" class="nav-link" href="/auction">Auctions</a>
      </div>
    </details>
    <a id="leaderboardTab" class="nav-link" href="/leaderboard">Leaderboard</a>
    <details id="guideMenu" class="nav-dropdown">
      <summary id="guideMenuSummary" class="nav-link">Guide</summary>
      <div class="nav-dropdown-panel">
        <a id="wikiTab" class="nav-link" href="/wiki">Wiki</a>
        <a id="changelogTab" class="nav-link" href="/changelog">Changelog</a>
        <a id="creditsTab" class="nav-link" href="/credits">Credits</a>
        <a id="statusTab" class="nav-link" href="/status">Status</a>
        <a id="privacyTab" class="nav-link" href="/privacy">Privacy</a>
      </div>
    </details>
  </nav>
`;

siteHeader.querySelector('#themeToggle').addEventListener('click', event => {
  event.stopPropagation();
  window.ledgerTheme?.toggle();
});
window.ledgerTheme?.refresh();

const accountMenu = siteHeader.querySelector('#accountMenu');
const accountMenuToggle = siteHeader.querySelector('#accountMenuToggle');
const accountMenuPanel = siteHeader.querySelector('#accountMenuPanel');
const mobileMenuToggle = siteHeader.querySelector('#mobileMenuToggle');
const navDropdowns = [...siteHeader.querySelectorAll('.nav-dropdown')];

function closeAccountMenu() {
  accountMenuPanel.classList.add('hidden');
  accountMenuToggle.setAttribute('aria-expanded', 'false');
}
function closeNavDropdowns(except = null) {
  for (const dropdown of navDropdowns) {
    if (dropdown !== except) dropdown.open = false;
  }
}
accountMenuToggle.addEventListener('click', event => {
  event.stopPropagation();
  const opening = accountMenuToggle.getAttribute('aria-expanded') !== 'true';
  closeNavDropdowns();
  accountMenuPanel.classList.toggle('hidden', !opening);
  accountMenuToggle.setAttribute('aria-expanded', String(opening));
});
mobileMenuToggle.addEventListener('click', event => {
  event.stopPropagation();
  const opening = mobileMenuToggle.getAttribute('aria-expanded') !== 'true';
  closeAccountMenu();
  closeNavDropdowns();
  siteHeader.classList.toggle('mobile-nav-open', opening);
  mobileMenuToggle.setAttribute('aria-expanded', String(opening));
});
for (const dropdown of navDropdowns) {
  dropdown.addEventListener('toggle', () => {
    if (!dropdown.open) return;
    closeNavDropdowns(dropdown);
    closeAccountMenu();
  });
}

const navLinks = {
  home: siteHeader.querySelector('#homeTab'),
  leaderboard: siteHeader.querySelector('#leaderboardTab'),
  profile: siteHeader.querySelector('#accountName'),
  compendium: siteHeader.querySelector('#compendiumTab'),
  items: siteHeader.querySelector('#itemsTab'),
  skills: siteHeader.querySelector('#skillsTab'),
  store: siteHeader.querySelector('#storeTab'),
  auction: siteHeader.querySelector('#auctionTab'),
  casino: siteHeader.querySelector('#casinoTab'),
  battle: siteHeader.querySelector('#battleTab'),
  trade: siteHeader.querySelector('#tradeTab'),
  wiki: siteHeader.querySelector('#wikiTab'),
  changelog: siteHeader.querySelector('#changelogTab'),
  credits: siteHeader.querySelector('#creditsTab'),
  status: siteHeader.querySelector('#statusTab'),
  privacy: siteHeader.querySelector('#privacyTab'),
  admin: siteHeader.querySelector('#adminTab'),
  developer: siteHeader.querySelector('#developerTab'),
  beta: siteHeader.querySelector('#betaTab')
};

const primaryMenus = {
  play: [siteHeader.querySelector('#playMenu'), siteHeader.querySelector('#playMenuSummary')],
  compendium: [siteHeader.querySelector('#compendiumMenu'), siteHeader.querySelector('#compendiumMenuSummary')],
  marketplace: [siteHeader.querySelector('#marketplaceMenu'), siteHeader.querySelector('#marketplaceMenuSummary')],
  guide: [siteHeader.querySelector('#guideMenu'), siteHeader.querySelector('#guideMenuSummary')],
};

if (location.pathname.startsWith('/beta')) {
  siteHeader.querySelector('.brand-copy strong').textContent = 'Prestigious Beta';
  siteHeader.querySelector('#homeTab').href = '/beta';
  siteHeader.querySelector('#casinoTab').href = '/beta/casino';
  siteHeader.querySelector('#itemsTab').href = '/beta?tab=items';
  siteHeader.querySelector('#skillsTab').href = '/beta?tab=skills';
  siteHeader.querySelector('#auctionTab').href = '/beta?tab=auction';
  for (const [name, link] of Object.entries(navLinks)) {
    if (!['home', 'beta', 'casino'].includes(name)) link.href = `/beta?tab=${encodeURIComponent(name)}`;
  }
  const banner = document.createElement('div');
  banner.className = 'beta-mode-banner';
  banner.textContent = 'Prestigious Beta · Live data is read-only; actions cannot change your real account.';
  siteHeader.insertAdjacentElement('afterend', banner);
}

function setNavCurrent(name) {
  Object.entries(navLinks).forEach(([key, link]) => {
    if (key === name) {
      link.setAttribute('aria-current', 'page');
    } else {
      link.removeAttribute('aria-current');
    }
  });
  const menu = name === 'casino' || name === 'battle' || name === 'trade' ? 'play'
    : name === 'compendium' || name === 'items' ? 'compendium'
      : name === 'store' || name === 'auction' ? 'marketplace'
        : name === 'wiki' || name === 'changelog' || name === 'credits' || name === 'status' || name === 'privacy' ? 'guide' : null;
  Object.entries(primaryMenus).forEach(([key, [details, summary]]) => {
    details.classList.toggle('current', key === menu);
    if (key === menu) summary.setAttribute('aria-current', 'page');
    else summary.removeAttribute('aria-current');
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
  setNavCurrent('skills');
} else if (location.pathname === '/compendium' || location.pathname.startsWith('/companion')
    || location.pathname.startsWith('/item')) {
  setNavCurrent('compendium');
} else if (location.pathname.startsWith('/store') || location.pathname.startsWith('/auction')) {
  setNavCurrent(location.pathname.startsWith('/auction') ? 'auction' : 'store');
} else if (location.pathname.startsWith('/wiki')) {
  setNavCurrent('wiki');
} else if (location.pathname.startsWith('/changelog')) {
  setNavCurrent('changelog');
} else if (location.pathname === '/credits' || location.pathname === '/credits.html') {
  setNavCurrent('credits');
} else if (location.pathname === '/status') {
  setNavCurrent('status');
} else if (location.pathname === '/privacy') {
  setNavCurrent('privacy');
} else if (location.pathname.startsWith('/developer')) {
  setNavCurrent('developer');
} else if (location.pathname === '/beta/casino') {
  setNavCurrent('casino');
} else if (location.pathname.startsWith('/beta')) {
  setNavCurrent('beta');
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
      .querySelector('#accountMenu')
      .classList.toggle('hidden', !auth.user);
    siteHeader
      .querySelector('#logoutForm')
      .classList.toggle('hidden', !auth.user);
    siteHeader.querySelector('#notificationCenter').classList.toggle('hidden', !auth.user);
    siteHeader.querySelector('#developerTab').classList.toggle('hidden', !auth.isDeveloper);
    siteHeader.querySelector('#betaTab').classList.toggle('hidden', !auth.isBetaTester);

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

const notificationEscape = value => String(value ?? '').replace(/[&<>"']/g, character => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
}[character]));

async function notificationRequest(path = '', body) {
  if (body !== undefined && location.pathname.startsWith('/beta')) {
    throw new Error('Notifications are read-only in beta mode.');
  }
  const response = await fetch(`/api/notifications${path}`, body === undefined ? { cache: 'no-store' } : {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
    body: JSON.stringify(body)
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || `Request failed (${response.status})`);
  return result;
}

function notificationCards(notifications) {
  return notifications.map(note => {
    if (typeof note.link !== 'string' || !note.link.startsWith('/') || note.link.startsWith('//') || /[\u0000-\u001f\u007f\\]/.test(note.link)) { // eslint-disable-line no-control-regex -- reject control characters in links
      throw new Error('Invalid notification link.');
    }
    return `<article class="notification-card${note.read_at ? '' : ' unread'}">
      <a href="${notificationEscape(note.link)}"><strong>${notificationEscape(note.title)}</strong><span>${notificationEscape(note.message)}</span></a>
      <div class="notification-card-meta"><time datetime="${notificationEscape(note.created_at)}">${notificationEscape(new Date(note.created_at).toLocaleString())}</time>
      ${note.read_at ? '' : `<button type="button" class="nav-link" data-notification-read="${notificationEscape(note.id)}">Mark read</button>`}</div>
    </article>`;
  }).join('');
}

let notificationRequestVersion = 0;
async function refreshNotificationCenter() {
  const version = ++notificationRequestVersion;
  try {
    const data = await notificationRequest();
    if (version !== notificationRequestVersion) return;
    if (!Array.isArray(data.notifications) || !Number.isSafeInteger(data.unread) || data.unread < 0) throw new Error('Invalid notification response.');
    const badge = siteHeader.querySelector('#notificationBadge');
    badge.textContent = data.unread > 99 ? '99+' : String(data.unread);
    badge.classList.toggle('hidden', data.unread === 0);
    siteHeader.querySelector('#notificationToggle').setAttribute('aria-label', data.unread ? `Notifications, ${data.unread} unread` : 'Notifications');
    siteHeader.querySelector('#notificationPreview').innerHTML = data.notifications.length
      ? notificationCards(data.notifications.slice(0, 5)) : '<p class="notification-empty">No notifications yet.</p>';
    siteHeader.querySelector('#notificationReadAll').disabled = data.unread === 0;
    siteHeader.querySelector('#notificationMenuStatus').textContent = '';
  } catch (error) {
    if (version !== notificationRequestVersion) return;
    console.error('Could not load notifications:', error);
    siteHeader.querySelector('#notificationMenuStatus').textContent = `Could not load notifications. ${error.message}`;
  }
}

window.notificationCenter = { request: notificationRequest, cards: notificationCards, refresh: refreshNotificationCenter };
const notificationToggle = siteHeader.querySelector('#notificationToggle');
const notificationMenu = siteHeader.querySelector('#notificationMenu');
function closeNotificationMenu() {
  notificationMenu.classList.add('hidden');
  notificationToggle.setAttribute('aria-expanded', 'false');
}
notificationToggle.addEventListener('click', event => {
  event.stopPropagation();
  const opening = notificationToggle.getAttribute('aria-expanded') !== 'true';
  closeAccountMenu();
  closeNavDropdowns();
  notificationMenu.classList.toggle('hidden', !opening);
  notificationToggle.setAttribute('aria-expanded', String(opening));
  if (opening) void refreshNotificationCenter();
});
siteHeader.querySelector('#notificationPreview').addEventListener('click', async event => {
  const button = event.target.closest('[data-notification-read]');
  if (!button) return;
  button.disabled = true;
  try { await notificationRequest(`/${encodeURIComponent(button.dataset.notificationRead)}/read`, {}); await refreshNotificationCenter(); }
  catch (error) { siteHeader.querySelector('#notificationMenuStatus').textContent = `Could not mark notification read. ${error.message}`; button.disabled = false; }
});
siteHeader.querySelector('#notificationReadAll').addEventListener('click', async event => {
  event.currentTarget.disabled = true;
  try { await notificationRequest('/read-all', {}); await refreshNotificationCenter(); }
  catch (error) { siteHeader.querySelector('#notificationMenuStatus').textContent = `Could not mark notifications read. ${error.message}`; event.currentTarget.disabled = false; }
});
document.addEventListener('click', event => {
  if (!siteHeader.querySelector('#notificationCenter').contains(event.target)) closeNotificationMenu();
  if (!accountMenu.contains(event.target)) closeAccountMenu();
  if (!event.target.closest('.nav-dropdown')) closeNavDropdowns();
  if (!event.target.closest('#accountNav') && !event.target.closest('#mobileMenuToggle')) {
    siteHeader.classList.remove('mobile-nav-open');
    mobileMenuToggle.setAttribute('aria-expanded', 'false');
  }
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && notificationToggle.getAttribute('aria-expanded') === 'true') {
    closeNotificationMenu();
    notificationToggle.focus();
  }
  if (event.key === 'Escape' && accountMenuToggle.getAttribute('aria-expanded') === 'true') {
    closeAccountMenu();
    accountMenuToggle.focus();
  }
  if (event.key === 'Escape') closeNavDropdowns();
  if (event.key === 'Escape') {
    siteHeader.classList.remove('mobile-nav-open');
    mobileMenuToggle.setAttribute('aria-expanded', 'false');
  }
});
void authReady.then(auth => {
  if (auth.user) {
    void refreshNotificationCenter();
    window.setInterval(refreshNotificationCenter, 60_000);
  }
});
