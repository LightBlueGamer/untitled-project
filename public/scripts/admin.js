const adminStatus = document.querySelector('#adminStatus');
const adminServerList = document.querySelector('#adminServerList');
const serverId = /^\/admin\/([^/]+)\/?$/.exec(location.pathname)?.[1];
const guildSettings = document.querySelector('#guildSettings');
const guildSettingsStatus = document.querySelector('#guildSettingsStatus');
let defaultFormulas;
let savedLevelingEnabled = false;

async function loadGuildSettings() {
  const response = await fetch(`/api/admin/guilds/${encodeURIComponent(serverId)}/settings`, { cache: 'no-store' });
  const data = await response.json();
  if (!response.ok) {
    if (data.reconnect) document.querySelector('#adminReconnect').classList.remove('hidden');
    throw new Error(data.error || `Request failed (${response.status})`);
  }
  document.querySelector('#guildLevelEnabled').checked = data.settings.enabled;
  document.querySelector('#guildLevelFormula').value = data.settings.levelFormula;
  document.querySelector('#guildMessageFormula').value = data.settings.messageFormula;
  defaultFormulas = data.defaultFormulas;
  const select = document.querySelector('#guildLevelChannel');
  const none = document.createElement('option');
  none.value = '';
  none.textContent = 'Original channel (temporary)';
  select.appendChild(none);
  for (const channel of data.channels) {
    const option = document.createElement('option');
    option.value = channel.id;
    option.textContent = `#${channel.name}`;
    select.appendChild(option);
  }
  if (data.settings.channelId && !data.channels.some(channel => channel.id === data.settings.channelId)) {
    const missing = document.createElement('option');
    missing.value = data.settings.channelId;
    missing.textContent = 'Previously selected channel is unavailable; choose another';
    select.appendChild(missing);
  }
  select.value = data.settings.channelId || '';
  guildSettings.classList.remove('hidden');
  savedLevelingEnabled = data.settings.enabled;
  window.setGuildManagementEnabled(serverId, savedLevelingEnabled);
}

document.querySelector('#guildLevelEnabled').addEventListener('change', event => {
  window.setGuildManagementEnabled(serverId, savedLevelingEnabled && event.target.checked);
});

document.querySelector('#resetLevelFormula').addEventListener('click', () => {
  document.querySelector('#guildLevelFormula').value = defaultFormulas.levelFormula;
  guildSettingsStatus.textContent = 'Default restored. Save settings to apply.';
});
document.querySelector('#resetMessageFormula').addEventListener('click', () => {
  document.querySelector('#guildMessageFormula').value = defaultFormulas.messageFormula;
  guildSettingsStatus.textContent = 'Default restored. Save settings to apply.';
});

guildSettings.addEventListener('submit', async event => {
  event.preventDefault();
  const button = document.querySelector('#guildSettingsSave');
  const enabled = document.querySelector('#guildLevelEnabled').checked;
  button.disabled = true;
  guildSettingsStatus.textContent = 'Saving...';
  try {
    const response = await fetch(`/api/admin/guilds/${encodeURIComponent(serverId)}/settings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
      body: JSON.stringify({
        enabled,
        channelId: document.querySelector('#guildLevelChannel').value || null,
        levelFormula: document.querySelector('#guildLevelFormula').value,
        messageFormula: document.querySelector('#guildMessageFormula').value,
      }),
    });
    const data = await response.json();
    if (!response.ok) {
      if (data.reconnect) document.querySelector('#adminReconnect').classList.remove('hidden');
      throw new Error(data.error || `Request failed (${response.status})`);
    }
    guildSettingsStatus.textContent = 'Settings saved.';
    savedLevelingEnabled = enabled;
    window.setGuildManagementEnabled(serverId, enabled && document.querySelector('#guildLevelEnabled').checked);
  } catch (error) {
    console.error('Could not save server settings:', error);
    guildSettingsStatus.textContent = error.message || 'Could not save settings.';
  } finally {
    button.disabled = false;
  }
});

async function loadAdminServers() {
  try {
    if (serverId) {
      document.querySelector('#adminBack').classList.remove('hidden');
      document.querySelector('#adminDescription').textContent = 'Server administration';
    }
    const response = await fetch(serverId ? `/api/admin/guilds/${encodeURIComponent(serverId)}` : '/api/admin/guilds', { cache: 'no-store' });
    const data = await response.json();
    if (!response.ok) {
      if (data.reconnect) document.querySelector('#adminReconnect').classList.remove('hidden');
      throw new Error(data.error || `Request failed (${response.status})`);
    }
    if (serverId) {
      document.querySelector('#adminTitle').textContent = data.server.name;
      if (data.botInstalled) {
        adminStatus.textContent = '';
        await loadGuildSettings();
      } else {
        adminStatus.textContent = 'The bot is not in this server. Add it, then refresh this page.';
        const invite = document.querySelector('#adminInvite');
        invite.href = data.inviteUrl;
        invite.classList.remove('hidden');
      }
      return;
    }
    adminStatus.textContent = data.servers.length ? '' : 'No servers with Manage Server permission found.';
    for (const server of data.servers) {
      const item = document.createElement('li');
      const link = document.createElement('a');
      link.className = 'admin-server-icon';
      link.href = `/admin/${server.id}`;
      link.title = server.name;
      link.setAttribute('aria-label', server.name);
      const fallback = server.name.trim().charAt(0).toUpperCase() || '?';
      if (server.iconUrl) {
        const image = document.createElement('img');
        image.src = server.iconUrl;
        image.alt = '';
        image.addEventListener('error', () => {
          image.remove();
          link.textContent = fallback;
        });
        link.appendChild(image);
      } else {
        link.textContent = fallback;
      }
      item.appendChild(link);
      adminServerList.appendChild(item);
    }
  } catch (error) {
    console.error('Could not load admin servers:', error);
    adminStatus.textContent = error.message || 'Could not load servers.';
  }
}

void loadAdminServers();
