(() => {
  const section = document.querySelector('#profileNetWorth');
  const total = document.querySelector('#netWorthTotal');
  const status = document.querySelector('#netWorthStatus');
  const breakdown = document.querySelector('#netWorthBreakdown');
  const figure = document.querySelector('#netWorthFigure');
  const chart = document.querySelector('#netWorthChart');
  const tooltip = document.querySelector('#netWorthTooltip');
  const table = document.querySelector('#netWorthTable');
  const left = 84, right = 700, top = 16, bottom = 164;
  let points = [];
  let selected = -1;
  let request = 0;

  const money = value => `$${Math.round(value).toLocaleString()}`;
  const compact = value => `$${Math.round(value).toLocaleString(undefined, { notation: 'compact', maximumFractionDigits: 1 })}`;
  const date = day => new Date(`${day}T00:00:00Z`).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' });

  function row(label, value) {
    const entry = document.createElement('div');
    const term = document.createElement('dt');
    const detail = document.createElement('dd');
    term.textContent = label;
    detail.textContent = value;
    entry.append(term, detail);
    return entry;
  }

  function drawChart(history) {
    figure.classList.toggle('hidden', history.length < 2);
    points = [];
    selected = -1;
    tooltip.textContent = '';
    if (history.length < 2) return;
    const values = history.map(entry => entry.total);
    const low = Math.min(...values), high = Math.max(...values);
    const start = Date.parse(history[0].day), span = Date.parse(history.at(-1).day) - start;
    points = history.map(entry => ({
      ...entry,
      x: left + (Date.parse(entry.day) - start) / span * (right - left),
      y: high === low ? (top + bottom) / 2 : bottom - (entry.total - low) / (high - low) * (bottom - top),
    }));
    const path = points.map((point, index) => `${index ? 'L' : 'M'} ${point.x.toFixed(1)} ${point.y.toFixed(1)}`).join(' ');
    const labels = high === low ? `<text x="${left - 10}" y="${(top + bottom) / 2 + 4}" text-anchor="end">${compact(low)}</text>`
      : `<text x="${left - 10}" y="${top + 4}" text-anchor="end">${compact(high)}</text>
         <text x="${left - 10}" y="${bottom + 4}" text-anchor="end">${compact(low)}</text>`;
    chart.innerHTML = `<path class="net-worth-grid" d="M ${left} ${top} H ${right} M ${left} ${bottom} H ${right}"></path>${labels}
      <text x="${left}" y="192">${date(history[0].day)}</text>
      <text x="${right}" y="192" text-anchor="end">${date(history.at(-1).day)}</text>
      <path class="net-worth-line" d="${path}"></path>
      <line class="net-worth-crosshair" y1="${top}" y2="${bottom}" visibility="hidden"></line>
      <circle class="net-worth-marker" r="5" visibility="hidden"></circle>`;
    chart.setAttribute('aria-label', `Net worth from ${date(history[0].day)} to ${date(history.at(-1).day)}, between ${money(low)} and ${money(high)}. Use left and right arrows to explore days.`);
    table.replaceChildren(...[...history].reverse().map(entry => {
      const line = document.createElement('tr');
      for (const text of [date(entry.day), money(entry.total)]) {
        const cell = document.createElement('td');
        cell.textContent = text;
        line.append(cell);
      }
      return line;
    }));
  }

  function select(index) {
    const point = points[index];
    if (!point) return;
    selected = index;
    const marker = chart.querySelector('.net-worth-marker');
    const crosshair = chart.querySelector('.net-worth-crosshair');
    marker.setAttribute('cx', point.x);
    marker.setAttribute('cy', point.y);
    crosshair.setAttribute('x1', point.x);
    crosshair.setAttribute('x2', point.x);
    marker.setAttribute('visibility', 'visible');
    crosshair.setAttribute('visibility', 'visible');
    tooltip.textContent = `${date(point.day)}: ${money(point.total)}`;
  }

  function clear() {
    chart.querySelector('.net-worth-marker')?.setAttribute('visibility', 'hidden');
    chart.querySelector('.net-worth-crosshair')?.setAttribute('visibility', 'hidden');
    tooltip.textContent = '';
  }

  chart.addEventListener('pointermove', event => {
    const bounds = chart.getBoundingClientRect();
    if (!points.length || !bounds.width) return;
    const x = (event.clientX - bounds.left) / bounds.width * 720;
    select(points.reduce((nearest, point, index) => Math.abs(point.x - x) < Math.abs(points[nearest].x - x) ? index : nearest, 0));
  });
  chart.addEventListener('pointerleave', clear);
  chart.addEventListener('focus', () => select(points.length - 1));
  chart.addEventListener('blur', clear);
  chart.addEventListener('keydown', event => {
    const next = { ArrowLeft: selected - 1, ArrowRight: selected + 1, Home: 0, End: points.length - 1 }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    select(Math.max(0, Math.min(points.length - 1, next)));
  });

  window.loadProfileNetWorth = async id => {
    const current = ++request;
    section.classList.remove('hidden');
    figure.classList.add('hidden');
    breakdown.replaceChildren();
    total.textContent = '';
    status.textContent = 'Loading net worth…';
    try {
      const response = await (window.pageRequest ?? fetch)(`/api/players/${encodeURIComponent(id)}/net-worth`, { cache: 'no-store' });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || `Request failed (${response.status})`);
      if (current !== request) return;
      total.textContent = money(data.total);
      breakdown.append(row('Wallet', money(data.wallet)), row('Items', money(data.items)), row('Companions', money(data.companions)));
      if (data.base !== null) breakdown.append(row('In your base (only you see this, not in the total)', money(data.base)));
      status.textContent = data.history.length < 2 ? 'The chart appears once two days have been recorded.' : '';
      drawChart(data.history);
    } catch (error) {
      if (current === request) status.textContent = `Could not load net worth. ${error.message}`;
    }
  };
})();
