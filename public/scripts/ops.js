const summary = document.querySelector('#opsSummary');
const list = document.querySelector('#opsEvents');
const more = document.querySelector('#opsMore');
const errorText = document.querySelector('#opsError');
const pushStatus = document.querySelector('#opsPushStatus');
const pushEnable = document.querySelector('#opsPushEnable');
const pushDisable = document.querySelector('#opsPushDisable');
const testButton = document.querySelector('#opsTest');
const filterButtons = [...document.querySelectorAll('.ops-filter button')];
const goodKinds = new Set(['backup_ok', 'upload_ok', 'api_start', 'bot_start']);
const notableKinds = new Set(['vote', 'guild_join', 'test']);
let level = '';
let tab = 'feed';
const feedView = document.querySelector('#opsFeedView');
const uptimeView = document.querySelector('#opsUptimeView');
const uptimeContainer = document.querySelector('#opsUptime');
const tabButtons = [...document.querySelectorAll('.ops-tabs button')];
let oldest = null;
let loading = false;

async function request(path, options = {}) {
  const response = await fetch(`/api/ops${path}`, {
    ...options,
    credentials: 'same-origin',
    headers: options.body ? { 'Content-Type': 'application/json' } : undefined
  });
  if (response.status === 401) {
    location.href = '/auth/discord?next=/ops';
    throw new Error('Login required.');
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `Request failed (${response.status}).`);
  return data;
}

function relativeTime(date) {
  const seconds = Math.round((Date.now() - date.getTime()) / 1000);
  if (seconds < 60) return 'just now';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours}h ago`;
  return `${Math.round(hours / 24)}d ago`;
}

function renderEvent(event) {
  const item = document.createElement('li');
  const tone = event.level === 'error' ? 'error' : goodKinds.has(event.kind) ? 'good' : notableKinds.has(event.kind) ? 'notable' : '';
  item.className = `ops-event ${tone}`.trim();
  const created = new Date(event.created_at);
  const meta = document.createElement('div');
  meta.className = 'ops-event-meta';
  const source = document.createElement('span');
  source.textContent = `${event.source} · ${event.kind}${event.push ? ' · alerted' : ''}`;
  const time = document.createElement('time');
  time.dateTime = created.toISOString();
  time.title = created.toLocaleString();
  time.textContent = relativeTime(created);
  meta.append(source, time);
  const title = document.createElement('p');
  title.className = 'ops-event-title';
  title.textContent = event.title;
  item.append(meta, title);
  if (event.body) {
    const body = document.createElement('p');
    body.className = 'ops-event-body';
    body.textContent = event.body;
    if (event.body.split('\n').length > 3) {
      body.classList.add('collapsed');
      body.addEventListener('click', () => body.classList.toggle('collapsed'));
    }
    item.append(body);
  }
  return item;
}

function renderSummary(data) {
  const parts = [`${data.errors24h} error${data.errors24h === 1 ? '' : 's'} in 24h`];
  if (data.lastBackup) {
    const ok = data.lastBackup.kind === 'backup_ok' || data.lastBackup.kind === 'upload_ok';
    parts.push(`last backup ${ok ? 'ok' : 'FAILED'} ${relativeTime(new Date(data.lastBackup.created_at))}`);
  } else {
    parts.push('no backups recorded yet');
  }
  summary.textContent = parts.join(' · ');
}

async function loadUptime() {
  try {
    window.renderUptime(uptimeContainer, await request('/status'));
  } catch (error) {
    uptimeContainer.replaceChildren(Object.assign(document.createElement('p'), { className: 'ops-error', textContent: `Could not load uptime. ${error.message}` }));
  }
}

function refresh() {
  if (tab === 'uptime') void loadUptime();
  else void load(true);
}

async function load(reset) {
  if (loading) return;
  loading = true;
  try {
    const params = new URLSearchParams();
    if (level) params.set('level', level);
    if (!reset && oldest) params.set('before', oldest);
    const data = await request(`/events?${params}`);
    if (reset) list.replaceChildren();
    list.append(...data.events.map(renderEvent));
    if (data.events.length) oldest = data.events[data.events.length - 1].id;
    else if (reset) list.innerHTML = '<li class="ops-event">Nothing here yet.</li>';
    more.classList.toggle('hidden', !data.hasMore);
    renderSummary(data);
    errorText.classList.add('hidden');
  } catch (error) {
    errorText.textContent = `Could not load events. ${error.message}`;
    errorText.classList.remove('hidden');
  } finally {
    loading = false;
  }
}

function pushSupported() {
  return window.isSecureContext && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
}

function decodeKey(key) {
  const bytes = atob(key.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(key.length / 4) * 4, '='));
  return Uint8Array.from(bytes, character => character.charCodeAt(0));
}

async function pushState() {
  const config = await request('/push');
  if (!config.publicKey) return { config };
  const registration = await navigator.serviceWorker.register('/ops-worker.js', { scope: '/ops' });
  const subscription = await registration.pushManager.getSubscription();
  return { config, registration, subscription, enabled: Boolean(subscription && config.endpoints.includes(subscription.endpoint)) };
}

async function updatePush() {
  pushEnable.classList.add('hidden');
  pushDisable.classList.add('hidden');
  if (!pushSupported()) {
    pushStatus.textContent = 'Push alerts need Chrome over HTTPS. Install this page with "Add to Home screen".';
    return;
  }
  try {
    const state = await pushState();
    if (!state.config.publicKey) { pushStatus.textContent = 'Push alerts are not configured on the server.'; return; }
    if (Notification.permission === 'denied') {
      pushStatus.textContent = 'Notifications are blocked. Allow them in Android settings for this app.';
      return;
    }
    pushStatus.textContent = state.enabled
      ? 'Alerts are on: errors, new servers and votes are pushed to this phone.'
      : 'Alerts are off on this device.';
    pushEnable.classList.toggle('hidden', state.enabled);
    pushDisable.classList.toggle('hidden', !state.enabled);
  } catch (error) {
    pushStatus.textContent = `Could not check alerts. ${error.message}`;
  }
}

async function enablePush() {
  pushEnable.disabled = true;
  try {
    if (await Notification.requestPermission() !== 'granted') throw new Error('Notification permission was not granted.');
    const state = await pushState();
    const key = decodeKey(state.config.publicKey);
    let subscription = state.subscription;
    const oldKey = subscription?.options.applicationServerKey;
    if (subscription && oldKey && !key.every((value, index) => value === new Uint8Array(oldKey)[index])) {
      await subscription.unsubscribe();
      subscription = null;
    }
    subscription ??= await state.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
    await request('/push/subscribe', { method: 'POST', body: JSON.stringify(subscription.toJSON()) });
  } catch (error) {
    pushStatus.textContent = `Could not enable alerts. ${error.message}`;
    return;
  } finally {
    pushEnable.disabled = false;
  }
  await updatePush();
}

async function disablePush() {
  pushDisable.disabled = true;
  try {
    const state = await pushState();
    if (state.subscription) {
      await request('/push/unsubscribe', { method: 'POST', body: JSON.stringify({ endpoint: state.subscription.endpoint }) });
      await state.subscription.unsubscribe();
    }
  } catch (error) {
    pushStatus.textContent = `Could not disable alerts. ${error.message}`;
    return;
  } finally {
    pushDisable.disabled = false;
  }
  await updatePush();
}

pushEnable.addEventListener('click', () => { void enablePush(); });
pushDisable.addEventListener('click', () => { void disablePush(); });
testButton.addEventListener('click', async () => {
  testButton.disabled = true;
  try {
    await request('/test', { method: 'POST', body: '{}' });
    await load(true);
  } catch (error) {
    errorText.textContent = `Could not send a test alert. ${error.message}`;
    errorText.classList.remove('hidden');
  } finally {
    testButton.disabled = false;
  }
});
more.addEventListener('click', () => { void load(false); });
document.querySelector('#opsRefresh').addEventListener('click', refresh);
for (const button of tabButtons) {
  button.addEventListener('click', () => {
    tab = button.dataset.tab;
    for (const other of tabButtons) other.classList.toggle('active', other === button);
    feedView.classList.toggle('hidden', tab !== 'feed');
    uptimeView.classList.toggle('hidden', tab !== 'uptime');
    refresh();
  });
}
for (const button of filterButtons) {
  button.addEventListener('click', () => {
    level = button.dataset.level;
    for (const other of filterButtons) other.classList.toggle('active', other === button);
    oldest = null;
    void load(true);
  });
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') refresh();
});
navigator.serviceWorker?.addEventListener('message', event => {
  if (event.data === 'ops-refresh') void load(true);
});
setInterval(() => {
  if (document.visibilityState === 'visible') refresh();
}, 30_000);

void load(true);
void updatePush();
