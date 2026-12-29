let teamRequest = 0;
let teamPending = false;

async function loadProfileTeam(id) {
  const request = ++teamRequest;
  const own = currentUser?.id === id;
  $('#profileTeamContent').textContent = 'Loading team…';
  try {
    const response = await fetch(`/api/teams/${encodeURIComponent(id)}`, { cache: 'no-store' });
    if (!response.ok) throw new Error(`Request failed (${response.status})`);
    const data = await response.json();
    let inventory = [];
    if (own) {
      const inventoryResponse = await fetch(`/api/companions/player/${encodeURIComponent(id)}`, { cache: 'no-store' });
      if (!inventoryResponse.ok) throw new Error(`Could not load your companions (${inventoryResponse.status})`);
      inventory = (await inventoryResponse.json()).companions.map(companion => ({
        ...companion, quantity: companion.quantity - (companion.baseQuantity ?? 0),
      }));
    }
    if (profileId !== id || request !== teamRequest) return;
    const counts = new Map();
    for (const member of data.members) counts.set(member.key, (counts.get(member.key) ?? 0) + 1);
    const available = inventory.filter(companion => companion.quantity > (counts.get(companion.key) ?? 0));
    const memberCards = new Map(data.members.map(member => {
      const name = esc(member.name ?? `${member.key} (retired)`);
      const rarity = String(member.rarity ?? '').toLowerCase();
      const label = member.name ? `<a class="profile-collection-name" href="/companion?key=${encodeURIComponent(member.key)}">${name}</a>` : `<span class="profile-collection-name">${name}</span>`;
      const stats = formatCompanionStats(member.stats);
      return [member.slot, `<div class="profile-collection-card rarity-${/^(common|uncommon|rare|epic|legendary|mythic|eternal)$/.test(rarity) ? rarity : 'retired'}">
        ${companionPortrait(member.imageUrl, member.thumbnailUrl)}
        ${label}<span class="profile-collection-kind">${esc(member.rarity ?? 'Retired')} · Slot ${member.slot}</span>
        <p class="profile-collection-effect">${stats}</p>
        ${own ? `<button type="button" class="btn secondary-btn" data-team-remove="${member.slot}" data-team-key="${esc(member.key)}">Remove from team</button>` : ''}
      </div>`];
    }));
    const add = own ? `<div class="profile-team-add">
      <label for="profileTeamChoice">Add a companion</label>
      <select id="profileTeamChoice" ${!available.length || data.members.length >= data.capacity ? 'disabled' : ''}>
        ${available.length ? available.map(companion => `<option value="${esc(companion.key)}">${esc(companion.name ?? `${companion.key} (retired)`)} (${fmt(companion.quantity - (counts.get(companion.key) ?? 0))} available)</option>`).join('') : '<option value="">No available companions</option>'}
      </select>
      <button type="button" class="btn" data-team-add ${!available.length || data.members.length >= data.capacity ? 'disabled' : ''}>Add to team</button>
      <p class="profile-settings-hint">Companions assigned to your team cannot be traded. Choose a specific copy from the Companions tab.</p>
    </div>` : '';
    const slots = Array.from({ length: data.capacity }, (_, index) => {
      const memberCard = memberCards.get(index + 1);
      return memberCard
        ? `<li class="profile-team-slot profile-team-slot-filled">${memberCard}</li>`
        : `<li class="profile-team-slot"><span class="profile-team-slot-number">Slot ${index + 1}</span><strong>Empty</strong><span>Add a companion from the collection.</span></li>`;
    }).join('');
    $('#profileTeamContent').innerHTML = `<div class="profile-team-summary">
        <div><span>Team size</span><strong>${data.members.length}/${data.capacity} companions</strong></div>
        <div><span>Open slots</span><strong>${data.capacity - data.members.length}</strong></div>
      </div>
      <ol class="profile-team-grid">${slots}</ol>${add}`;
  } catch (error) {
    if (profileId === id && request === teamRequest) $('#profileTeamContent').textContent = `Could not load the team. ${error.message}`;
  }
}

async function changeProfileTeam(event) {
  const button = event.target.closest('button[data-team-add], button[data-team-remove], button[data-team-companion]');
  const id = profileId;
  if (!button || teamPending || !currentUser || currentUser.id !== id) return;
  const version = equipmentProfileVersion;
  const fromCompanion = button.hasAttribute('data-team-companion');
  const status = fromCompanion ? $('#profileCompanionTeamStatus') : $('#profileTeamStatus');
  const body = fromCompanion
    ? { action: 'add', key: button.dataset.teamCompanion, ...(button.dataset.teamInstance ? { instanceId: button.dataset.teamInstance } : {}) }
    : button.hasAttribute('data-team-add')
    ? { action: 'add', key: $('#profileTeamChoice').value }
    : { action: 'remove', slot: Number(button.dataset.teamRemove), key: button.dataset.teamKey };
  if (!body.key) return;
  teamPending = true;
  teamRequest++;
  button.disabled = true;
  status.textContent = 'Updating team…';
  try {
    let message;
    try {
      const response = await fetch('/api/teams', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
        body: JSON.stringify(body),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || `Request failed (${response.status})`);
      message = body.action === 'add' ? 'Companion added to your team.' : 'Companion removed from your team.';
    } catch (error) {
      message = `Could not update team. ${error.message}`;
    }
    if (profileId !== id || equipmentProfileVersion !== version) return;
    if (profileTab === 'team') await loadProfileTeam(id);
    profileCompanionInstances = null;
    if (profileCompanionGroup) await loadProfileCompanionInstances(id, companionRequest);
    if (profileId === id && equipmentProfileVersion === version) status.textContent = message;
  } finally {
    teamPending = false;
    button.disabled = false;
  }
}
