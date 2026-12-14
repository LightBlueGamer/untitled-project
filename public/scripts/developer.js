const debugStatus = document.querySelector('#debugStatus');
const debugSettings = document.querySelector('#debugSettings');
const debugLogs = document.querySelector('#debugLogs');
const emptyDebugLogs = document.querySelector('#emptyDebugLogs');
const casinoViewToggle = document.querySelector('#casinoViewToggle');
const casinoViewStatus = document.querySelector('#casinoViewStatus');
const topicLabels = { chance: 'Companion appearance chance', rewards: 'Message rewards', gambling: 'Casino outcomes', lootboxes: 'Lootbox chances and rewards', reward_dm: 'Developer message reward DMs' };
let debugBusy = false;

async function refreshDiagnostics() {
  if (debugBusy) return;
  debugBusy = true;
  try {
    const response = await fetch('/api/developer', { cache: 'no-store' });
    if (!response.ok) throw new Error(`Request failed (${response.status})`);
    const data = await response.json();
    casinoViewToggle.textContent = data.casinoView ? 'Enabled' : 'Disabled';
    casinoViewToggle.setAttribute('aria-pressed', String(data.casinoView));
    casinoViewToggle.disabled = false;
    debugSettings.replaceChildren();
    for (const [topic, enabled] of Object.entries(data.settings)) {
      const row = document.createElement('div');
      row.className = 'developer-setting';
      const label = document.createElement('span');
      label.textContent = topicLabels[topic] || topic;
      const button = document.createElement('button');
      button.className = 'btn secondary-btn';
      button.type = 'button';
      button.textContent = enabled ? 'Enabled' : 'Disabled';
      button.setAttribute('aria-pressed', String(enabled));
      button.addEventListener('click', () => updateDebugSetting(topic, !enabled));
      row.append(label, button);
      debugSettings.append(row);
    }
    debugLogs.replaceChildren();
    for (const entry of data.logs) {
      const item = document.createElement('li');
      const heading = document.createElement('strong');
      heading.textContent = `${new Date(entry.timestamp).toLocaleString()} · ${topicLabels[entry.topic] || entry.topic}`;
      const context = document.createElement('div');
      context.className = 'developer-log-context';
      context.textContent = [
        entry.username ? `User: ${entry.username}${entry.userId ? ` (${entry.userId})` : ''}` : entry.userId ? `User ID: ${entry.userId}` : null,
        entry.guild ? `Server: ${entry.guild}` : null,
        entry.channel ? `Channel: #${entry.channel}` : null,
      ].filter(Boolean).join(' · ');
      const message = document.createElement('div');
      message.textContent = entry.message;
      item.append(heading, context, message);
      debugLogs.append(item);
    }
    emptyDebugLogs.classList.toggle('hidden', data.logs.length > 0);
    debugStatus.textContent = 'Diagnostics are up to date.';
  } catch (error) {
    console.error('Could not load diagnostics:', error);
    debugStatus.textContent = 'Could not load diagnostics. Please try again.';
  } finally {
    debugBusy = false;
  }
}

async function updateDebugSetting(topic, enabled) {
  if (debugBusy) return;
  debugBusy = true;
  try {
    const response = await fetch(`/api/developer/settings/${encodeURIComponent(topic)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
      body: JSON.stringify({ enabled }),
    });
    if (!response.ok) throw new Error(`Request failed (${response.status})`);
  } catch (error) {
    console.error('Could not update diagnostics:', error);
    debugStatus.textContent = 'Could not update the setting. Please try again.';
    debugBusy = false;
    return;
  }
  debugBusy = false;
  await refreshDiagnostics();
}

document.querySelector('#refreshDebug').addEventListener('click', refreshDiagnostics);
casinoViewToggle.addEventListener('click', async () => {
  if (debugBusy) return;
  const enabled = casinoViewToggle.getAttribute('aria-pressed') !== 'true';
  debugBusy = true;
  casinoViewToggle.disabled = true;
  try {
    const response = await fetch('/api/developer/casino-view', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
      body: JSON.stringify({ enabled }),
    });
    if (!response.ok) throw new Error(`Request failed (${response.status})`);
    casinoViewStatus.textContent = `Casino view ${enabled ? 'enabled' : 'disabled'}.`;
  } catch (error) {
    console.error('Could not update casino view:', error);
    casinoViewStatus.textContent = 'Could not update casino view. Please try again.';
  } finally {
    debugBusy = false;
  }
  await refreshDiagnostics();
});
document.querySelector('#refreshBotShop').addEventListener('click', async event => {
  if (!window.confirm('Replace all current Bot Shop stock and prices?')) return;
  const button = event.currentTarget;
  const status = document.querySelector('#botShopDeveloperStatus');
  button.disabled = true;
  try {
    const response = await fetch('/api/developer/bot-shop/refresh', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' }, body: '{}'
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || `Request failed (${response.status})`);
    status.textContent = 'Bot Shop restocked.';
  } catch (error) {
    status.textContent = `Could not restock Bot Shop. ${error.message}`;
  } finally { button.disabled = false; }
});

const betaTesterForm = document.querySelector('#betaTesterForm');
const betaTesterList = document.querySelector('#betaTesterList');
const betaTesterStatus = document.querySelector('#betaTesterStatus');

async function loadBetaTesters() {
  betaTesterStatus.textContent = 'Loading beta testers…';
  try {
    const response = await fetch('/api/developer/beta-testers', { cache: 'no-store' });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || `Request failed (${response.status})`);
    betaTesterList.replaceChildren(...data.testers.map(tester => {
      const row = document.createElement('div');
      row.className = 'developer-setting';
      const text = document.createElement('span');
      text.textContent = `${tester.userId}${tester.note ? ` · ${tester.note}` : ''}`;
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'btn secondary-btn';
      remove.textContent = 'Remove';
      remove.addEventListener('click', async () => {
        remove.disabled = true;
        try {
          const result = await fetch(`/api/developer/beta-testers/${encodeURIComponent(tester.userId)}`, {
            method: 'DELETE', headers: { 'X-Requested-With': 'XMLHttpRequest' },
          });
          if (!result.ok) {
            const error = await result.json();
            throw new Error(error.error || `Request failed (${result.status})`);
          }
          await loadBetaTesters();
        } catch (error) {
          betaTesterStatus.textContent = `Could not remove tester. ${error.message}`;
          remove.disabled = false;
        }
      });
      row.append(text, remove);
      return row;
    }));
    betaTesterStatus.textContent = `${data.testers.length} beta tester${data.testers.length === 1 ? '' : 's'}.`;
  } catch (error) {
    betaTesterStatus.textContent = `Could not load beta testers. ${error.message}`;
  }
}

betaTesterForm.addEventListener('submit', async event => {
  event.preventDefault();
  const button = betaTesterForm.querySelector('button');
  button.disabled = true;
  try {
    const response = await fetch('/api/developer/beta-testers', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
      body: JSON.stringify({
        userId: document.querySelector('#betaTesterId').value,
        note: document.querySelector('#betaTesterNote').value,
      }),
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || `Request failed (${response.status})`);
    betaTesterForm.reset();
    await loadBetaTesters();
  } catch (error) {
    betaTesterStatus.textContent = `Could not add tester. ${error.message}`;
  } finally {
    button.disabled = false;
  }
});

refreshDiagnostics();
void loadBetaTesters();
window.setInterval(refreshDiagnostics, 5000);
