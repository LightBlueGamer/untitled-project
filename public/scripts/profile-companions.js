let profileCompanions = null;
let companionRequest = 0;
let profileCompanionSort = { key: '', direction: 'desc' };
let profileCompanionFilter = 'all';
let profileCompanionPage = 0;
const profileCompanionPageSize = 12;
let profileCompanionGroup = null;
let profileCompanionInstances = null;
let profileCompanionInstancePage = 0;
const profileCompanionCompare = new Set();
const companionCompareLimit = 6;
const companionCompareStats = ['HP', 'DMG', 'DEF', 'SPD', 'CRIT'];
let companionRenamePending = false;
let companionBasePending = false;
let companionNotificationTimer = null;
let companionNotificationPending = false;
const viewedNewCompanions = new Map();

async function loadProfileCompanions(id, request) {
  try {
    const response = await pageRequest(`/api/companions/player/${encodeURIComponent(id)}`, { cache: 'no-store' });
    if (!response.ok) throw new Error(`Request failed (${response.status})`);
    const data = await response.json();
    if (profileId !== id || request !== companionRequest) return;
    profileCompanions = data.companions;
    profileCompanionInstances = null;
    updateCompanionNewBadge();
    if (profileCompanionGroup && profileCompanions.some(copy => copy.key === profileCompanionGroup)) {
      await loadProfileCompanionInstances(id, request);
    } else {
      profileCompanionGroup = null;
      renderProfileCompanions();
    }
    scheduleCompanionNotifications();
  } catch (error) {
    if (profileId === id && request === companionRequest) {
      profileCompanions = null;
      $('#profileCompanions').textContent = `Could not load companions. ${error.message}`;
    }
  }
}

function updateCompanionNewBadge() {
  const count = currentUser?.id === profileId
    ? (profileCompanions ?? []).reduce((total, group) => total + (group.newCount ?? 0), 0) : 0;
  $('#profileCompanionNewBadge').classList.toggle('hidden', !count);
  $('#profileTab-companions').classList.toggle('has-new-companions', count > 0);
  $('#profileTab-companions').setAttribute('aria-label', count ? `Companions, ${count} new` : 'Companions');
  $('#profileTab-companions').setAttribute('title', count ? `${count} new companion${count === 1 ? '' : 's'}` : 'Companions');
}

async function acknowledgeViewedCompanions(keepalive = false) {
  const id = profileId;
  if (currentUser?.id !== id || !viewedNewCompanions.size) return;
  const viewed = new Map(viewedNewCompanions);
  const ids = [...viewed.keys()];
  try {
    for (let offset = 0; offset < ids.length; offset += 500) {
      const response = await fetch('/api/companions/seen', {
        method: 'POST', keepalive,
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
        body: JSON.stringify({ ids: ids.slice(offset, offset + 500) }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || `Request failed (${response.status})`);
      if (!Array.isArray(result.seenIds)) throw new Error('Invalid seen-companion response.');
      if (profileId !== id) continue;
      for (const seenId of result.seenIds) {
        const group = profileCompanions?.find(entry => entry.key === viewed.get(seenId));
        if (group) group.newCount = Math.max(0, (group.newCount ?? 0) - 1);
        const copy = profileCompanionInstances?.find(entry => entry.id === seenId);
        if (copy) copy.isNew = false;
      }
      for (const seenId of ids.slice(offset, offset + 500)) viewedNewCompanions.delete(seenId);
      updateCompanionNewBadge();
      renderProfileCompanions();
      $('#profileCompanionNewStatus').textContent = '';
    }
  } catch (error) {
    console.error('Could not mark viewed companions as seen:', error);
    if (profileId === id) $('#profileCompanionNewStatus').textContent = `Could not clear new-companion markers. ${error.message} They will remain marked until you leave the page again.`;
  }
}

function scheduleCompanionNotifications() {
  if (companionNotificationTimer !== null || !profileId ||
      currentUser?.id !== profileId || document.hidden) return;
  companionNotificationTimer = window.setTimeout(() => {
    companionNotificationTimer = null;
    void refreshCompanionNotifications();
  }, 15_000);
}

async function refreshCompanionNotifications() {
  if (companionNotificationPending || !profileCompanions || currentUser?.id !== profileId || document.hidden) {
    scheduleCompanionNotifications();
    return;
  }
  const id = profileId;
  const version = companionRequest;
  companionNotificationPending = true;
  try {
    const response = await fetch('/api/companions/notifications', { cache: 'no-store' });
    if (!response.ok) throw new Error(`Request failed (${response.status})`);
    const data = await response.json();
    if (!Array.isArray(data.groups)) throw new Error('Invalid companion notifications.');
    if (profileId !== id || companionRequest !== version) return;
    const snapshot = groups => JSON.stringify(groups.map(group => [
      group.key, group.quantity, group.baseQuantity ?? 0, group.newCount ?? 0,
    ]));
    if (snapshot(data.groups) !== snapshot(profileCompanions)) {
      await loadProfileCompanions(id, ++companionRequest);
    }
    $('#profileCompanionNewStatus').textContent = '';
  } catch (error) {
    if (profileId === id) $('#profileCompanionNewStatus').textContent = `Could not check for new companions. ${error.message}`;
  } finally {
    companionNotificationPending = false;
    scheduleCompanionNotifications();
  }
}

window.refreshProfileCompanionNotifications = refreshCompanionNotifications;

function renderCompanionComparison() {
  if (!profileCompanionCompare.size) return '';
  const copies = (profileCompanionInstances ?? []).filter(copy => profileCompanionCompare.has(String(copy.id)));
  for (const id of profileCompanionCompare) {
    if (!copies.some(copy => String(copy.id) === id)) profileCompanionCompare.delete(id);
  }
  if (!copies.length) return '';
  const label = copy => `${copy.name ?? `${copy.key} (retired)`} #${copy.id}`;
  const best = {};
  const wins = new Map(copies.map(copy => [copy.id, 0]));
  for (const stat of companionCompareStats) {
    const values = copies.map(copy => copy.stats?.[stat]).filter(Number.isFinite);
    best[stat] = values.length ? Math.max(...values) : null;
    if (copies.length > 1 && values.length && new Set(values).size > 1) {
      for (const copy of copies) if (copy.stats?.[stat] === best[stat]) wins.set(copy.id, wins.get(copy.id) + 1);
    }
  }
  const topWins = Math.max(...wins.values());
  const header = copies.map(copy => `<th scope="col">${esc(label(copy))}
    <button type="button" class="companion-compare-remove" data-compare-remove="${esc(copy.id)}" aria-label="Remove ${esc(label(copy))} from comparison">×</button></th>`).join('');
  const rows = companionCompareStats.map(stat => `<tr><th scope="row">${stat}</th>${copies.map(copy => {
    const value = copy.stats?.[stat];
    const isBest = copies.length > 1 && Number.isFinite(value) && value === best[stat] &&
      copies.some(other => Number.isFinite(other.stats?.[stat]) && other.stats[stat] !== best[stat]);
    const tied = Number.isFinite(value) && value === best[stat] && !isBest;
    const pct = Number.isFinite(value) && best[stat] > 0 ? Math.round(value / best[stat] * 100) : 0;
    return `<td class="${isBest ? 'companion-compare-best' : ''}"><span class="companion-compare-value">${Number.isFinite(value) ? esc(value) : '—'}${isBest ? ' <span aria-label="best">★</span>' : tied ? ' <span class="companion-compare-tie">=</span>' : ''}</span>
      <span class="companion-compare-bar" aria-hidden="true"><span style="width:${pct}%"></span></span></td>`;
  }).join('')}</tr>`).join('');
  const summary = `<tr class="companion-compare-summary"><th scope="row">Best stats</th>${copies.map(copy =>
    `<td class="${copies.length > 1 && wins.get(copy.id) === topWins && topWins > 0 ? 'companion-compare-best' : ''}">${wins.get(copy.id)} / ${companionCompareStats.length}</td>`).join('')}</tr>`;
  return `<section class="companion-compare" aria-label="Companion comparison">
    <div class="companion-compare-heading"><h4>Comparing ${copies.length} companion${copies.length === 1 ? '' : 's'}</h4>
      <button type="button" class="btn secondary-btn" data-compare-clear>Clear</button></div>
    ${copies.length < 2 ? '<p class="profile-settings-hint">Select at least one more companion to compare.</p>' : ''}
    <div class="companion-compare-scroll"><table><thead><tr><th scope="col">Stat</th>${header}</tr></thead>
    <tbody>${rows}${summary}</tbody></table></div>
    <p class="profile-settings-hint">★ marks the highest value in each row; higher is better for every stat.</p></section>`;
}

function renderProfileCompanions() {
  if (!profileCompanionGroup && profileCompanionSort.key === 'POTENTIAL') {
    profileCompanionSort = { key: '', direction: 'desc' };
  }
  updateProfileCompanionSortIndicators();
  if (!profileCompanions) return;
  const totalCopies = profileCompanions.reduce((total, companion) => total + (companion.quantity ?? 0), 0);
  const equipped = profileCompanions.reduce((total, companion) => total + (companion.equipped ? 1 : 0), 0);
  const inBase = profileCompanions.reduce((total, companion) => total + (companion.baseQuantity ?? 0), 0);
  const newCopies = profileCompanions.reduce((total, companion) => total + (companion.newCount ?? 0), 0);
  $('#profileCompanionSummary').innerHTML = [
    ['Species', profileCompanions.length],
    ['Copies', totalCopies],
    ['Equipped', equipped],
    ['In base', inBase],
    ['New', newCopies],
  ].map(([label, value]) => `<div><span>${esc(label)}</span><strong>${fmt(value)}</strong></div>`).join('');
  if (profileCompanionGroup) {
    renderProfileCompanionInstances();
    return;
  }
  const query = $('#profileCompanionSearch').value.trim().toLowerCase();
  const stat = profileCompanionSort.key;
  const direction = profileCompanionSort.direction === 'asc' ? 1 : -1;
  const companions = profileCompanions.filter(companion => {
    const matchesQuery = (companion.name ?? `${companion.key} (retired)`).toLowerCase().includes(query);
    const matchesFilter = profileCompanionFilter === 'all'
      || (profileCompanionFilter === 'new' && (companion.newCount ?? 0) > 0)
      || (profileCompanionFilter === 'equipped' && companion.equipped)
      || (profileCompanionFilter === 'base' && (companion.baseQuantity ?? 0) > 0);
    return matchesQuery && matchesFilter;
  });
  if (stat) {
    companions.sort((a, b) => {
      const left = a.stats?.[stat];
      const right = b.stats?.[stat];
      const leftAvailable = Number.isFinite(left);
      const rightAvailable = Number.isFinite(right);
      if (!leftAvailable || !rightAvailable) return Number(rightAvailable) - Number(leftAvailable);
      return (left - right) * direction;
    });
  }
  companions.sort((a, b) => Number((b.newCount ?? 0) > 0) - Number((a.newCount ?? 0) > 0));
  const pages = Math.ceil(companions.length / profileCompanionPageSize);
  profileCompanionPage = Math.max(0, Math.min(profileCompanionPage, pages - 1));
  const page = companions.slice(profileCompanionPage * profileCompanionPageSize, (profileCompanionPage + 1) * profileCompanionPageSize);
  $('#profileCompanions').innerHTML = renderCompanionComparison() + (companions.length
      ? `<ul class="profile-collection-list profile-companion-list">${page.map(companion => {
        const name = esc(companion.name ?? `${companion.key} (retired)`);
        const label = `<button type="button" class="profile-collection-name profile-companion-open"
          data-companion-group="${esc(companion.key)}" aria-label="View ${name} companions" title="${name}">${name}</button>`;
        const rarity = String(companion.rarity ?? '').toLowerCase();
        const isNew = currentUser?.id === profileId && companion.newCount > 0;
        return `<li class="profile-collection-card profile-companion-summary${companion.imageUrl ? ' has-image' : ''} rarity-${/^(common|uncommon|rare|epic|legendary|mythic|eternal)$/.test(rarity) ? rarity : 'retired'}${isNew ? ' companion-new' : ''}">
          ${companionPortrait(companion.imageUrl, companion.thumbnailUrl)}
          ${label}
          ${isNew ? `<span class="companion-new-badge">${fmt(companion.newCount)} new</span>` : ''}
          <span class="profile-collection-kind" title="${esc(companion.rarity ?? 'Retired')}">${esc(companion.rarity ?? 'Retired')}</span>
          <span class="profile-collection-count" title="${fmt(companion.quantity)} owned${companion.equipped ? ' · Equipped' : ''}">${fmt(companion.quantity)} owned${companion.equipped ? ' · Equipped' : ''}${companion.baseQuantity ? ` · ${fmt(companion.baseQuantity)} in base` : ''}</span>
        </li>`;
      }).join('')}</ul>
        ${pages > 1 ? `<nav class="profile-companion-pagination" aria-label="Companion pages">
          <button type="button" class="btn secondary-btn" data-companion-page="previous" ${profileCompanionPage === 0 ? 'disabled' : ''}>Previous</button>
          <span>Page ${profileCompanionPage + 1} of ${pages}</span>
          <button type="button" class="btn secondary-btn" data-companion-page="next" ${profileCompanionPage === pages - 1 ? 'disabled' : ''}>Next</button>
        </nav>` : ''}`
      : profileCompanions.length ? '<p class="profile-empty-state">No companions match your search. Try a different name or filter.</p>' : '<p class="profile-empty-state">No companions yet.</p>');
}

function companionPotentialTotal(copy) {
  const values = companionCompareStats.map(stat => copy.potential?.[stat]);
  return values.every(Number.isFinite) ? values.reduce((total, value) => total + value, 0) : null;
}

async function loadProfileCompanionInstances(id, request) {
  $('#profileCompanions').textContent = 'Loading individual companions…';
  try {
    const response = await fetch(`/api/companions/player/${encodeURIComponent(id)}/instances`, { cache: 'no-store' });
    if (!response.ok) throw new Error(`Request failed (${response.status})`);
    const data = await response.json();
    if (profileId !== id || request !== companionRequest) return;
    profileCompanionInstances = data.companions;
    renderProfileCompanions();
    return true;
  } catch (error) {
    if (profileId === id && request === companionRequest && profileCompanionGroup) {
      $('#profileCompanions').innerHTML = `<button type="button" class="btn secondary-btn" data-companion-back>Back to collection</button>
        <p>Could not load individual companions. ${esc(error.message)}</p>`;
    }
    return false;
  }
}

function renderProfileCompanionInstances() {
  if (!profileCompanionInstances) return;
  const group = profileCompanions.find(companion => companion.key === profileCompanionGroup);
  const copies = profileCompanionInstances.filter(copy => copy.key === profileCompanionGroup);
  copies.sort((a, b) => {
    const priority = Number(Boolean(b.equipped)) - Number(Boolean(a.equipped)) ||
      Number(Boolean(b.teamSlot)) - Number(Boolean(a.teamSlot));
    if (priority || !profileCompanionSort.key) return priority;
    const stat = profileCompanionSort.key;
    const direction = profileCompanionSort.direction === 'asc' ? 1 : -1;
    const left = stat === 'POTENTIAL' ? companionPotentialTotal(a) : a.stats?.[stat];
    const right = stat === 'POTENTIAL' ? companionPotentialTotal(b) : b.stats?.[stat];
    if (!Number.isFinite(left) || !Number.isFinite(right)) return Number(Number.isFinite(right)) - Number(Number.isFinite(left));
    return (left - right) * direction;
  });
  if (currentUser?.id === profileId) copies.sort((a, b) => Number(Boolean(b.isNew)) - Number(Boolean(a.isNew)));
  const pages = Math.max(1, Math.ceil(copies.length / profileCompanionPageSize));
  profileCompanionInstancePage = Math.max(0, Math.min(profileCompanionInstancePage, pages - 1));
  const page = copies.slice(profileCompanionInstancePage * profileCompanionPageSize, (profileCompanionInstancePage + 1) * profileCompanionPageSize);
  if (currentUser?.id === profileId && profileTab === 'companions') {
    for (const copy of page) {
      if (copy.isNew) viewedNewCompanions.set(copy.id, copy.key);
    }
  }
  $('#profileCompanions').innerHTML = `${renderCompanionComparison()}<div class="profile-companion-detail-heading">
    <button type="button" class="btn secondary-btn" data-companion-back>Back to collection</button>
    <h4>${esc(group?.name ?? `${profileCompanionGroup} (retired)`)} · ${fmt(copies.length)} owned</h4></div>
    <ul class="profile-collection-list profile-companion-list">${page.map(copy => {
      const rarity = String(copy.rarity ?? '').toLowerCase();
      const name = copy.name ?? `${copy.key} (retired)`;
      const isNew = currentUser?.id === profileId && copy.isNew;
      const potential = companionPotentialTotal(copy);
      return `<li class="profile-collection-card rarity-${/^(common|uncommon|rare|epic|legendary|mythic|eternal)$/.test(rarity) ? rarity : 'retired'}${copy.equipped ? ' companion-equipped' : ''}${copy.teamSlot ? ' companion-on-team' : ''}${isNew ? ' companion-new' : ''}">
        ${companionPortrait(copy.imageUrl, copy.thumbnailUrl)}
        <div class="profile-companion-card-heading">
        <span class="profile-collection-name">${esc(name)} #${esc(copy.id)}</span>
        ${copy.equipped || copy.teamSlot || isNew || copy.inBase || copy.pregnant ? `<div class="profile-companion-badges">
          ${copy.pregnant ? '<span class="companion-pregnant-badge">Pregnant</span>' : ''}
          ${isNew ? '<span class="companion-new-badge">New</span>' : ''}
          ${copy.inBase ? '<span class="companion-base-badge">In base</span>' : ''}
          ${copy.equipped ? '<span class="companion-equipped-badge">Equipped</span>' : ''}
          ${copy.teamSlot ? `<span class="companion-team-badge">Team slot ${esc(copy.teamSlot)}</span>` : ''}
        </div>` : ''}
        </div>
        <span class="profile-collection-kind">${esc(copy.gender === 'M' ? 'Male' : 'Female')}${copy.nickname && copy.speciesName ? ` · ${esc(copy.speciesName)}` : ''}</span>
        <p class="profile-collection-effect"><strong>Stats:</strong> ${formatCompanionStats(copy.stats)}</p>
        <p class="profile-collection-effect"><strong>Total Potential:</strong> ${potential === null ? '—' : `${esc(potential)} / 155`}</p>
        <div class="companion-card-tools">
          <a class="btn secondary-btn" href="/family?id=${encodeURIComponent(copy.id)}">Family</a>
          <label class="companion-compare-toggle"><input type="checkbox" data-compare-companion="${esc(copy.id)}" ${profileCompanionCompare.has(String(copy.id)) ? 'checked' : ''}> Compare</label>
        </div>
        <details><summary>Potential and equipped bonus</summary>
          <p class="profile-collection-effect"><strong>Potential:</strong> ${formatCompanionStats(copy.potential)}</p>
          ${copy.effect ? `<p class="profile-collection-effect"><strong>When equipped:</strong> ${esc(copy.effect)}</p>` : ''}
          ${copy.speciesName ? `<a href="/companion?key=${encodeURIComponent(copy.key)}">Species guide</a>` : ''}
        </details>
        ${currentUser?.id === profileId && copy.inBase ? '<button type="button" class="btn secondary-btn" data-companion-open-base>Open base to withdraw</button>' : ''}
        ${currentUser?.id === profileId && !copy.inBase ? `<div class="profile-companion-actions">
          ${copy.speciesName ? equipmentControl('companion', copy.key, name, copy.equipped, copy.id) : ''}
          <button type="button" class="btn secondary-btn profile-team-button" data-team-companion="${esc(copy.key)}" data-team-instance="${esc(copy.id)}" ${copy.teamSlot ? 'disabled' : ''}>${copy.teamSlot ? 'On team' : 'Add to team'}</button>
          <button type="button" class="btn secondary-btn" data-base-companion="${esc(copy.id)}" data-base-assigned="${Boolean(copy.equipped || copy.teamSlot)}">Send to base</button>
        </div>
        <details class="profile-companion-rename"><summary>Rename</summary>
          <form data-companion-rename="${esc(copy.id)}">
            <label>Name <input class="search" name="nickname" maxlength="32" value="${esc(copy.nickname ?? '')}" placeholder="${esc(copy.speciesName ?? copy.name ?? 'Companion name')}" aria-label="Name for companion #${esc(copy.id)}"></label>
            <button type="submit" class="btn secondary-btn">Save name</button>
            <p class="profile-settings-hint">Leave blank to restore the species name.</p>
          </form>
        </details>` : ''}
      </li>`;
    }).join('')}</ul>${copies.length ? '' : '<p>No copies of this companion remain.</p>'}
    ${pages > 1 ? `<nav class="profile-companion-pagination" aria-label="Individual companion pages">
      <button type="button" class="btn secondary-btn" data-companion-page="previous" ${profileCompanionInstancePage === 0 ? 'disabled' : ''}>Previous</button>
      <span>Page ${profileCompanionInstancePage + 1} of ${pages}</span>
      <button type="button" class="btn secondary-btn" data-companion-page="next" ${profileCompanionInstancePage === pages - 1 ? 'disabled' : ''}>Next</button></nav>` : ''}`;
}

async function sendProfileCompanionToBase(event) {
  const button = event.target.closest('button[data-base-companion]');
  const id = profileId;
  if (!button || companionBasePending || currentUser?.id !== id) return;
  if (button.dataset.baseAssigned === 'true' && !window.confirm('Sending this companion to your base will remove it from any equipment or team assignments. Continue?')) return;
  const version = equipmentProfileVersion;
  const status = $('#profileCompanionBaseStatus');
  companionBasePending = true;
  button.disabled = true;
  status.textContent = 'Sending companion to your base…';
  let transferred = false;
  try {
    const response = await fetch('/api/base/transfer', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
      body: JSON.stringify({ direction: 'deposit', kind: 'companion', key: button.dataset.baseCompanion, quantity: 1 }),
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || `Request failed (${response.status})`);
    transferred = true;
    if (profileId !== id || equipmentProfileVersion !== version) return;
    teamRequest++;
    await loadProfile(id, true);
    if (profileId === id && equipmentProfileVersion === version) {
      status.textContent = $('#profilePageStatus').textContent
        ? 'Companion sent, but your profile could not refresh. Reload your profile.'
        : 'Companion sent to your base. Return it from the Base tab.';
    }
  } catch (error) {
    if (profileId === id && equipmentProfileVersion === version) status.textContent = transferred
      ? `Companion sent, but refresh failed: ${error.message}`
      : `Could not confirm the companion transfer. ${error.message} Check your collection before retrying.`;
  } finally {
    companionBasePending = false;
    button.disabled = false;
  }
}

async function renameProfileCompanion(event) {
  const form = event.target.closest('form[data-companion-rename]');
  if (!form) return;
  event.preventDefault();
  const id = profileId;
  if (companionRenamePending || currentUser?.id !== id) return;
  const version = equipmentProfileVersion;
  const button = form.querySelector('button');
  const status = $('#profileCompanionRenameStatus');
  companionRenamePending = true;
  button.disabled = true;
  status.textContent = 'Renaming companion…';
  try {
    const response = await fetch(`/api/companions/instances/${encodeURIComponent(form.dataset.companionRename)}/name`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
      body: JSON.stringify({ name: form.elements.nickname.value }),
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || `Request failed (${response.status})`);
    if (profileId !== id || equipmentProfileVersion !== version) return;
    const refreshed = await loadProfileCompanionInstances(id, companionRequest);
    if (profileId === id && equipmentProfileVersion === version) status.textContent = refreshed
      ? 'Companion name saved.' : 'Name saved, but the collection could not refresh. Reload your profile.';
  } catch (error) {
    if (profileId === id && equipmentProfileVersion === version) status.textContent = `Could not confirm the name change. ${error.message} Refresh your collection before retrying.`;
  } finally {
    companionRenamePending = false;
    button.disabled = false;
  }
}

function updateProfileCompanionSortIndicators() {
  $('#profileCompanionSort').querySelectorAll('.sort-button').forEach(button => {
    const active = button.dataset.sort === profileCompanionSort.key;
    button.classList.toggle('active', active);
    button.classList.toggle('hidden', button.dataset.sort === 'POTENTIAL' && !profileCompanionGroup);
    button.setAttribute('aria-pressed', String(active));
    const direction = profileCompanionSort.direction === 'desc' ? 'descending' : 'ascending';
    button.setAttribute('aria-label', `Sort by ${button.dataset.sort === 'DMG' ? 'Damage'
      : button.dataset.sort === 'DEF' ? 'Defense' : button.dataset.sort === 'SPD' ? 'Speed'
        : button.dataset.sort === 'CRIT' ? 'Crit' : button.dataset.sort === 'POTENTIAL' ? 'total Potential' : 'HP'}${active ? `, ${direction}` : ''}`);
    button.querySelector('.sort-arrow').textContent = active
      ? profileCompanionSort.direction === 'desc' ? '▼' : '▲' : '↕';
  });
}

function formatCompanionStats(stats) {
  return stats ? Object.entries(stats).map(([name, value]) => `${esc(name)} ${esc(value)}`).join(' · ') : 'Unavailable';
}

function companionPortrait(url, thumbnailUrl) {
  return url ? `<img class="companion-card-image" src="${esc(thumbnailUrl || url)}"${thumbnailUrl ? ` data-companion-original="${esc(url)}"` : ''} alt="" loading="lazy">` : '';
}

function fallbackCompanionPortrait(event) {
  const image = event.target;
  if (!image.matches('img[data-companion-original]')) return;
  const original = image.dataset.companionOriginal;
  delete image.dataset.companionOriginal;
  console.error('Companion thumbnail failed to load; using the original image.');
  image.src = original;
}
