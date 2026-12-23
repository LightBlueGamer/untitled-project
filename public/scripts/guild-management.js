let guildPlayerPage = 0;
let guildManageAccess = false;
let guildRewardRoles = [];
let guildManagementServerId;
let guildManagementEnabled = false;
let guildManagementVersion = 0;

async function guildManagementRequest(path, body) {
  const version = guildManagementVersion;
  const options = body === undefined ? { cache: 'no-store' } : {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
    body: JSON.stringify(body),
  };
  const response = await fetch(`/api/admin/guilds/${encodeURIComponent(guildManagementServerId)}${path}`, options);
  let data;
  try {
    data = await response.json();
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    console.error('Server management returned invalid JSON:', error);
    throw new Error(`Server management returned an invalid response (HTTP ${response.status}). Check that the API is up to date.`, { cause: error });
  }
  if (!response.ok) {
    if (data.reconnect && guildManagementEnabled && version === guildManagementVersion) document.querySelector('#adminReconnect').classList.remove('hidden');
    throw new Error(data.error || `Request failed (${response.status})`);
  }
  return data;
}

function guildElement(tag, text) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  return node;
}

async function loadGuildRewards() {
  const status = document.querySelector('#guildRewardStatus');
  const version = guildManagementVersion;
  try {
    const data = await guildManagementRequest('/management');
    if (!guildManagementEnabled || version !== guildManagementVersion) return false;
    guildManageAccess = data.canManage;
    guildRewardRoles = data.roles;
    const select = document.querySelector('#rewardRole');
    select.replaceChildren();
    for (const role of data.roles) {
      const option = guildElement('option', role.name);
      option.value = role.id;
      select.appendChild(option);
    }
    const form = document.querySelector('#guildRewardForm');
    form.classList.toggle('hidden', !data.canManage || !data.botCanManage);
    status.textContent = !data.canManage ? 'Manage Roles permission is required to change rewards or member progress.'
      : !data.botCanManage ? 'The bot needs Manage Roles permission to grant rewards.'
        : !data.roles.length ? 'No roles are manageable by both you and the bot.' : '';
    const list = document.querySelector('#guildRewardList');
    list.replaceChildren();
    for (const reward of data.rewards) {
      const item = guildElement('li');
      const conditions = [
        reward.prestige === null ? null : `Prestige ${reward.prestige}`,
        reward.level === null ? null : `Level ${reward.level}`,
      ].filter(Boolean).join(' + ');
      const role = data.roles.find(entry => entry.id === reward.roleId);
      item.appendChild(guildElement('span', `${conditions} → ${role?.name || `Role ${reward.roleId}`}`));
      if (reward.pending) item.appendChild(guildElement('span', `${reward.pending} pending${reward.lastError ? `: ${reward.lastError}` : ''}`));
      const remove = guildElement('button', 'Remove');
      remove.type = 'button';
      remove.className = 'btn secondary-btn';
      remove.disabled = !data.canManage;
      remove.addEventListener('click', async () => {
        if (!window.confirm('Remove this reward? Already granted roles will remain.')) return;
        try {
          await guildManagementRequest(`/rewards/${encodeURIComponent(reward.id)}/remove`, {});
          if (guildManagementEnabled && version === guildManagementVersion) await loadGuildRewards();
        } catch (error) {
          if (!guildManagementEnabled || version !== guildManagementVersion) return;
          console.error('Could not remove reward:', error);
          status.textContent = error.message || 'Could not remove reward.';
        }
      });
      item.appendChild(remove);
      list.appendChild(item);
    }
  } catch (error) {
    if (!guildManagementEnabled || version !== guildManagementVersion) return false;
    console.error('Could not load rewards:', error);
    status.textContent = error.message || 'Could not load rewards.';
    return false;
  }
  return true;
}

async function saveGuildPlayer(player, after) {
  const status = document.querySelector('#guildPlayerStatus');
  const version = guildManagementVersion;
  try {
    await guildManagementRequest(`/players/${encodeURIComponent(player.userId)}`, {
      before: { userId: player.userId, prestige: player.prestige, level: player.level, experience: player.experience },
      after,
    });
    if (!guildManagementEnabled || version !== guildManagementVersion) return;
    const [playersLoaded] = await Promise.all([loadGuildPlayers(), loadGuildRewards()]);
    if (playersLoaded) status.textContent = 'Member progression saved.';
  } catch (error) {
    if (!guildManagementEnabled || version !== guildManagementVersion) return;
    console.error('Could not save server progression:', error);
    status.textContent = error.message || 'Could not save progression.';
  }
}

async function loadGuildPlayers() {
  const status = document.querySelector('#guildPlayerStatus');
  const version = guildManagementVersion;
  try {
    const data = await guildManagementRequest(`/players?page=${guildPlayerPage}`);
    if (!guildManagementEnabled || version !== guildManagementVersion) return false;
    const body = document.querySelector('#guildPlayers');
    body.replaceChildren();
    status.textContent = data.players.length ? '' : 'No server progression on this page.';
    for (const player of data.players) {
      const row = guildElement('tr');
      row.appendChild(guildElement('td', `${player.name} (${player.userId})`));
      const inputs = {};
      for (const [field, min, max] of [['prestige', 0, 27], ['level', 1, 2147483647], ['experience', 0, Number.MAX_SAFE_INTEGER]]) {
        const cell = guildElement('td');
        const input = guildElement('input');
        input.type = 'number';
        input.min = String(min);
        input.max = String(max);
        input.step = '1';
        input.value = String(player[field]);
        input.setAttribute('aria-label', `${field} for ${player.name}`);
        input.disabled = !guildManageAccess;
        inputs[field] = input;
        cell.appendChild(input);
        row.appendChild(cell);
      }
      const actions = guildElement('td');
      actions.className = 'guild-player-actions';
      const save = guildElement('button', 'Save');
      save.type = 'button';
      save.className = 'btn';
      save.disabled = !guildManageAccess;
      save.addEventListener('click', () => {
        if (Object.values(inputs).some(input => input.value === '' || !input.validity.valid)) {
          status.textContent = 'Enter valid prestige, level, and XP values.';
          return;
        }
        void saveGuildPlayer(player, { userId: player.userId, prestige: Number(inputs.prestige.value), level: Number(inputs.level.value), experience: Number(inputs.experience.value) });
      });
      const reset = guildElement('button', 'Reset');
      reset.type = 'button';
      reset.className = 'btn secondary-btn';
      reset.disabled = !guildManageAccess;
      reset.addEventListener('click', () => {
        if (window.confirm(`Reset ${player.name} to prestige 0, level 1, and 0 XP?`)) {
          void saveGuildPlayer(player, { userId: player.userId, prestige: 0, level: 1, experience: 0 });
        }
      });
      actions.appendChild(save);
      actions.appendChild(reset);
      row.appendChild(actions);
      body.appendChild(row);
    }
    document.querySelector('#guildPlayersPrevious').disabled = guildPlayerPage === 0;
    document.querySelector('#guildPlayersNext').disabled = !data.hasMore;
    document.querySelector('#guildPlayersPage').textContent = `Page ${guildPlayerPage + 1}`;
  } catch (error) {
    if (!guildManagementEnabled || version !== guildManagementVersion) return false;
    console.error('Could not load server leaderboard:', error);
    status.textContent = error.message || 'Could not load server leaderboard.';
    return false;
  }
  return true;
}

window.setGuildManagementEnabled = function (serverId, enabled) {
  const changed = guildManagementServerId !== serverId || guildManagementEnabled !== enabled;
  guildManagementServerId = serverId;
  document.querySelector('#guildManagement').classList.remove('hidden');
  document.querySelector('#guildManagementControls').disabled = !enabled;
  document.querySelector('#guildManagementDisabled').classList.toggle('hidden', enabled);
  if (!changed) return;
  guildManagementEnabled = enabled;
  guildManagementVersion++;
  if (!enabled) {
    guildManageAccess = false;
    guildRewardRoles = [];
    guildPlayerPage = 0;
    document.querySelector('#guildRewardStatus').textContent = '';
    document.querySelector('#guildPlayerStatus').textContent = '';
    document.querySelector('#guildRewardList').replaceChildren();
    document.querySelector('#guildPlayers').replaceChildren();
    document.querySelector('#rewardRole').replaceChildren();
    document.querySelector('#guildPlayersPage').textContent = '';
    return;
  }
  const version = guildManagementVersion;
  void (async () => {
    await loadGuildRewards();
    if (guildManagementEnabled && guildManagementVersion === version) await loadGuildPlayers();
  })();
};

document.querySelector('#guildRewardForm').addEventListener('submit', async event => {
  event.preventDefault();
  if (!guildManagementEnabled) return;
  const version = guildManagementVersion;
  const status = document.querySelector('#guildRewardStatus');
  const prestige = document.querySelector('#rewardPrestige').value;
  const level = document.querySelector('#rewardLevel').value;
  const roleId = document.querySelector('#rewardRole').value;
  if (!prestige && !level) {
    status.textContent = 'Choose a prestige and/or level.';
    return;
  }
  if (!guildRewardRoles.some(role => role.id === roleId)) {
    status.textContent = 'Choose a manageable role.';
    return;
  }
  try {
    await guildManagementRequest('/rewards', { prestige: prestige === '' ? null : Number(prestige), level: level === '' ? null : Number(level), roleId });
    if (guildManagementEnabled && version === guildManagementVersion && await loadGuildRewards()) status.textContent = 'Reward added; matching members are queued.';
  } catch (error) {
    if (!guildManagementEnabled || version !== guildManagementVersion) return;
    console.error('Could not add reward:', error);
    status.textContent = error.message || 'Could not add reward.';
  }
});

document.querySelector('#guildPlayersPrevious').addEventListener('click', () => {
  if (guildManagementEnabled && guildPlayerPage > 0) { guildPlayerPage--; void loadGuildPlayers(); }
});
document.querySelector('#guildPlayersNext').addEventListener('click', () => {
  if (guildManagementEnabled) { guildPlayerPage++; void loadGuildPlayers(); }
});
