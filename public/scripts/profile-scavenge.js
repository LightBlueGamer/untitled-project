let scavengeRequest = 0;
let scavengePending = false;
let scavengeNextAt = null;
let scavengeStateKnown = false;
let scavengeCountdownTimer = null;
let scavengeSyncTimer = null;
let scavengeRefreshAfterPending = false;

function stopScavengeTimers() {
  scavengeRequest++;
  window.clearTimeout(scavengeCountdownTimer);
  window.clearTimeout(scavengeSyncTimer);
  scavengeSyncTimer = null;
}

function updateScavengeDeadline(data) {
  const next = data.nextScavengeAt === null ? 0 : Date.parse(data.nextScavengeAt);
  if (!Number.isFinite(next) || !Number.isFinite(data.serverTime)) throw new Error('Invalid cooldown data.');
  scavengeNextAt = next ? Date.now() + Math.max(0, next - data.serverTime) : 0;
  scavengeStateKnown = true;
}

function renderScavengeCooldown() {
  window.clearTimeout(scavengeCountdownTimer);
  const button = $('#profileScavengeButton');
  if (!scavengeStateKnown) {
    button.disabled = true;
    return;
  }
  const remaining = Math.max(0, Math.ceil((scavengeNextAt - Date.now()) / 1000));
  button.disabled = scavengePending || remaining > 0;
  $('#profileScavengeCooldown').textContent = remaining
    ? `Ready in ${Math.floor(remaining / 60)}m ${String(remaining % 60).padStart(2, '0')}s · Shared with /scavenge`
    : 'Ready to scavenge · Shared with /scavenge';
  if (!scavengePending && scavengeSyncTimer === null && profileTab === 'items' && currentUser?.id === profileId) {
    scavengeSyncTimer = window.setTimeout(() => {
      scavengeSyncTimer = null;
      void refreshScavengeCooldown();
    }, 30_000);
  }
  if (remaining && profileTab === 'items' && currentUser?.id === profileId) {
    scavengeCountdownTimer = window.setTimeout(() => {
      if (scavengeNextAt > Date.now()) renderScavengeCooldown();
      else {
        scavengeStateKnown = false;
        renderScavengeCooldown();
        $('#profileScavengeCooldown').textContent = 'Checking shared scavenging cooldown…';
        void refreshScavengeCooldown();
      }
    }, 1000);
  }
}

async function refreshScavengeCooldown() {
  const id = profileId;
  if (!id || currentUser?.id !== id || profileTab !== 'items') return;
  if (scavengePending) {
    scavengeRefreshAfterPending = true;
    return;
  }
  const request = ++scavengeRequest;
  try {
    const response = await fetch('/api/items/scavenge', { cache: 'no-store' });
    if (!response.ok) throw new Error(`Request failed (${response.status})`);
    const data = await response.json();
    if (profileId !== id || profileTab !== 'items' || request !== scavengeRequest) return;
    updateScavengeDeadline(data);
    renderScavengeCooldown();
  } catch (error) {
    if (profileId !== id || profileTab !== 'items' || request !== scavengeRequest) return;
    scavengeStateKnown = false;
    renderScavengeCooldown();
    $('#profileScavengeCooldown').textContent = `Could not load scavenging cooldown. Return to the Items tab or refresh the page to retry. ${error.message}`;
  }
}

async function scavengeFromProfile() {
  const id = profileId;
  if (!id || currentUser?.id !== id || profileTab !== 'items' || scavengePending
      || !scavengeStateKnown || scavengeNextAt > Date.now()) return;
  scavengePending = true;
  stopScavengeTimers();
  renderScavengeCooldown();
  $('#profileScavengeResult').textContent = 'Searching…';
  try {
    const response = await fetch('/api/items/scavenge', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
      body: '{}',
    });
    const result = await response.json();
    if (profileId !== id || currentUser?.id !== id) return;
    if (result.status === 'cooldown') {
      updateScavengeDeadline(result);
      $('#profileScavengeResult').textContent = 'You are still recovering from your last search.';
    } else if (result.status === 'full') {
      $('#profileScavengeResult').textContent = `Your backpack is full (${result.used}/${result.capacity} slots). Sell or use items to make space.`;
      await loadProfileItems(id);
    } else if (response.ok && result.status === 'found') {
      updateScavengeDeadline(result);
      const finds = result.finds.map(find => {
        const sale = find.autoSale?.status === 'sold'
          ? ` Auto-sold for $${Number(find.autoSale.proceeds).toLocaleString()}.`
          : find.autoSale?.status === 'protected' ? ' Auto-sell skipped: item protected.'
          : find.autoSale?.status === 'protection-unavailable' ? ' Auto-sell skipped: a pinned recipe is unavailable.' : '';
        const value = find.autoSale?.status === 'sold' ? find.autoSale.proceeds / find.quantity : find.price;
        return `${find.item.name} ×${find.quantity} (${find.item.rarity} ${find.item.category}). Value: $${Number(value).toLocaleString()} each · Chance: 1 in ${Math.round(find.odds).toLocaleString()} per roll.${find.pinnedIngredient ? ' Needed for a pinned recipe.' : ''}${sale}`;
      });
      const level = result.levelsGained ? ` Gained ${result.levelsGained} level${result.levelsGained === 1 ? '' : 's'} and ${result.skillPointsGained} skill point${result.skillPointsGained === 1 ? '' : 's'}.` : '';
      $('#profileScavengeResult').textContent = `Found: ${finds.join(' ')} Earned ${Number(result.experienceAwarded).toLocaleString()} XP.${level}`;
      await loadProfile(id, true);
    } else {
      throw new Error(result.error || `Request failed (${response.status})`);
    }
  } catch (error) {
    if (profileId === id && currentUser?.id === id) {
      scavengeStateKnown = false;
      $('#profileScavengeCooldown').textContent = 'Return to the Items tab or refresh the page to check your cooldown.';
      $('#profileScavengeResult').textContent = `Scavenging could not be confirmed. Check your inventory before trying again. ${error.message}`;
      await loadProfileItems(id);
    }
  } finally {
    scavengePending = false;
    const refreshAfterPending = scavengeRefreshAfterPending;
    scavengeRefreshAfterPending = false;
    if (profileId === id && currentUser?.id === id && profileTab === 'items') {
      renderScavengeCooldown();
      if (refreshAfterPending) void refreshScavengeCooldown();
    }
  }
}
