window.detailedOverviewEnabled = async function () {
  const response = await fetch('/api/players/me/settings', { cache: 'no-store' });
  if (response.status === 401) return false;
  if (!response.ok) throw new Error(`Request failed (${response.status})`);
  const settings = await response.json();
  if (typeof settings.detailedOverview !== 'boolean') throw new Error('Invalid detailed overview setting.');
  return settings.detailedOverview;
};

window.formatDetailedNumber = function (value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error('Invalid detail value.');
  return value.toLocaleString(undefined, { maximumSignificantDigits: 12 });
};

window.renderDetailedStats = function (container, entries) {
  container.replaceChildren(...entries.map(([name, value]) => {
    const item = document.createElement('div');
    const label = document.createElement('dt');
    const amount = document.createElement('dd');
    label.textContent = name;
    amount.textContent = value;
    item.append(label, amount);
    return item;
  }));
};
