const siteHeader = document.querySelector('#siteHeader');

siteHeader.className = 'site-header';
siteHeader.innerHTML = `
  <a id="homeTab" class="site-brand" href="/"><img class="brand-emblem" src="/logo.svg?v=2" alt=""><span class="brand-copy"><strong>Prestigious</strong><small>AN ADVENTURER'S COMPANION</small></span></a>
  <div class="header-actions">
    <a id="loginLink" class="btn hidden" href="/auth/discord">Login with Discord</a>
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
    <a id="betaTab" class="nav-link hidden" href="/beta">Beta</a>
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
  developer: siteHeader.querySelector('#developerTab'),
  beta: siteHeader.querySelector('#betaTab')
};

if (location.pathname.startsWith('/beta')) {
  siteHeader.querySelector('.brand-copy strong').textContent = 'Prestigious Beta';
  siteHeader.querySelector('#homeTab').href = '/beta';
  siteHeader.querySelector('#casinoTab').href = '/beta/casino';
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
      .querySelector('#loggedInNav')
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
notificationToggle.addEventListener('click', () => {
  const opening = notificationToggle.getAttribute('aria-expanded') !== 'true';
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
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && notificationToggle.getAttribute('aria-expanded') === 'true') {
    closeNotificationMenu();
    notificationToggle.focus();
  }
});
void authReady.then(auth => {
  if (auth.user) {
    void refreshNotificationCenter();
    window.setInterval(refreshNotificationCenter, 60_000);
  }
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
  if (location.pathname.startsWith('/beta')) {
    siteHeader.querySelector('#shopAlertStatus').textContent = 'Alerts are read-only in beta mode.';
    return;
  }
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
