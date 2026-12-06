(() => {
  const key = new URLSearchParams(location.search).get('key');
  const ranges = document.querySelector('#priceHistoryRanges');
  const seriesControls = document.querySelector('#priceHistorySeries');
  const status = document.querySelector('#priceHistoryStatus');
  const content = document.querySelector('#priceHistoryContent');
  const chart = document.querySelector('#priceHistoryChart');
  const tooltip = document.querySelector('#priceHistoryTooltip');
  let selectedRange = '1d';
  let requestNumber = 0;
  let points = [];
  let selectedPoint = -1;
  let visibleSeries = 'both';
  let highlightedSeries = 'price';
  let showPrice = true;
  let showCirculation = true;
  let circulationAvailable = false;

  const money = value => `$${value.toLocaleString()}`;
  const count = value => BigInt(value).toLocaleString();
  const time = value => new Date(value).toLocaleString();
  const escape = value => String(value).replace(/[&<>"']/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[character]);

  function render(data) {
    if (!Array.isArray(data.samples) || (data.startedAt !== null
      && (typeof data.startedAt !== 'string' || !Number.isFinite(Date.parse(data.startedAt))))
      || (data.samples.length > 0 && data.startedAt === null)
      || data.samples.some(sample => !Number.isFinite(Date.parse(sample.at)) || !Number.isSafeInteger(sample.price)
        || sample.price < 0 || typeof sample.gapBefore !== 'boolean'
        || (sample.circulation != null && (typeof sample.circulation !== 'string'
          || !/^\d+$/.test(sample.circulation) || !Number.isFinite(Number(sample.circulation))
          || typeof sample.circulationEstimated !== 'boolean' || typeof sample.circulationGapBefore !== 'boolean')))) {
      throw new Error('Invalid price history data.');
    }
    const samples = data.samples;
    content.classList.toggle('hidden', samples.length === 0);
    if (!samples.length) {
      status.textContent = data.startedAt
        ? 'No samples in this period.'
        : 'No price history recorded yet. History begins when price sampling starts.';
      return;
    }
    if (samples.some((sample, index) => index > 0 && Date.parse(sample.at) <= Date.parse(samples[index - 1].at))) {
      throw new Error('Price history samples are out of order.');
    }
    status.textContent = '';
    const first = samples[0], last = samples[samples.length - 1];
    const min = Math.min(...samples.map(sample => sample.price));
    const max = Math.max(...samples.map(sample => sample.price));
    const delta = last.price - first.price;
    const change = samples.length < 2 ? 'Not enough samples to calculate a change.'
      : first.price === 0 ? `Change ${delta >= 0 ? '+' : '-'}${money(Math.abs(delta))} (percentage unavailable from $0).`
        : `Change ${delta >= 0 ? '+' : '-'}${money(Math.abs(delta))} (${delta >= 0 ? '+' : ''}${(delta / first.price * 100).toFixed(2)}%).`;
    document.querySelector('#priceHistorySummary').textContent =
      `Latest sampled ${money(last.price)} · Shown low ${money(min)} · Shown high ${money(max)} · ${change}`;
    document.querySelector('#priceHistoryStart').textContent = time(first.at);
    document.querySelector('#priceHistoryEnd').textContent = time(last.at);

    const start = Date.parse(first.at), span = Date.parse(last.at) - start;
    const counts = samples.filter(sample => sample.circulation != null).map(sample => sample.circulation);
    const minCount = counts.reduce((min, value) => min === null || BigInt(value) < BigInt(min) ? value : min, null);
    const maxCount = counts.reduce((max, value) => max === null || BigInt(value) > BigInt(max) ? value : max, null);
    const countRange = counts.length ? Number(BigInt(maxCount) - BigInt(minCount)) : 0;
    circulationAvailable = counts.length > 0;
    updateSeries();
    points = samples.map(sample => ({
      ...sample,
      x: span ? 100 + (Date.parse(sample.at) - start) / span * 560 : 380,
      y: max === min ? 120 : 220 - (sample.price - min) / (max - min) * 200,
      countY: sample.circulation == null ? null : countRange
        ? 220 - Number(BigInt(sample.circulation) - BigInt(minCount)) / countRange * 200 : 140,
    }));
    const path = linePath('price');
    const countPath = linePath('circulation');
    chart.setAttribute('aria-label', `Bot sell value: ${money(min)} to ${money(max)} over ${samples.length} points${counts.length ? ', with circulation' : ''}. Use left and right arrows to explore, and up or down to switch trends.`);
    const labels = max === min ? `<text class="price-label" x="90" y="124">${escape(money(min))}</text>`
      : `<text class="price-label" x="90" y="24">${escape(money(max))}</text>
         <text class="price-label" x="90" y="224">${escape(money(min))}</text>`;
    const countLabels = !counts.length ? '' : minCount === maxCount
      ? `<text class="circulation-label" x="670" y="144">${escape(count(minCount))}</text>`
      : `<text class="circulation-label" x="670" y="24">${escape(count(maxCount))}</text>
         <text class="circulation-label" x="670" y="224">${escape(count(minCount))}</text>`;
    chart.innerHTML = `<rect width="760" height="240" fill="transparent"></rect>
      <path class="price-grid" d="M 100 20 H 660 M 100 120 H 660 M 100 220 H 660"></path>${labels}${countLabels}
      <path class="circulation-line" d="${countPath}"></path>
      <path class="price-line" d="${path}"></path>
      <circle class="circulation-marker" r="8" visibility="hidden"></circle>
      <circle class="price-marker" r="6" visibility="hidden"></circle>`;
  }

  function linePath(series) {
    const segments = [];
    let segment = [];
    const flush = () => {
      if (segment.length === 1) {
        const [point] = segment;
        segments.push(`M ${(point.x - 3).toFixed(2)} ${point.y.toFixed(2)} L ${(point.x + 3).toFixed(2)} ${point.y.toFixed(2)}`);
      } else if (segment.length > 1) {
        segments.push(segment.map((point, index) =>
          `${index ? 'L' : 'M'} ${point.x.toFixed(2)} ${point.y.toFixed(2)}`).join(' '));
      }
      segment = [];
    };
    points.forEach(point => {
      const y = series === 'price' ? point.y : point.countY;
      if (point.gapBefore || (series === 'circulation' && point.circulationGapBefore) || y === null) flush();
      if (y !== null) segment.push({ x: point.x, y });
    });
    flush();
    return segments.join(' ');
  }

  function updateSeries() {
    const showCount = showCirculation && circulationAvailable;
    visibleSeries = showPrice ? (showCount ? 'both' : 'price') : (showCount ? 'circulation' : 'none');
    chart.setAttribute('data-visible', visibleSeries);
    seriesControls.querySelectorAll('[data-price-series]').forEach(button => {
      const isCount = button.dataset.priceSeries === 'circulation';
      button.disabled = isCount && !circulationAvailable;
      button.title = button.disabled ? 'No circulation data in this range' : '';
      button.setAttribute('aria-pressed', String(isCount ? showCount : showPrice));
    });
  }

  function showPoint(index, series) {
    selectedPoint = index;
    highlightedSeries = series;
    const point = points[index];
    const values = [];
    if (visibleSeries !== 'circulation') values.push(`Price ${money(point.price)}`);
    if (visibleSeries !== 'price') values.push(`Circulation ${point.circulation == null ? 'unavailable' : count(point.circulation)}`);
    const gap = point.gapBefore || (visibleSeries !== 'price' && point.circulationGapBefore);
    tooltip.textContent = `${values.join(' · ')} · ${time(point.at)}${gap ? ' · Gap before this sample' : ''}`;
    tooltip.classList.remove('hidden');
    chart.setAttribute('data-highlight', visibleSeries === 'both' ? 'both' : series);
    const priceMarker = chart.querySelector('.price-marker');
    const countMarker = chart.querySelector('.circulation-marker');
    priceMarker.setAttribute('cx', point.x);
    priceMarker.setAttribute('cy', point.y);
    priceMarker.setAttribute('visibility', visibleSeries !== 'circulation' ? 'visible' : 'hidden');
    if (point.countY !== null) {
      countMarker.setAttribute('cx', point.x);
      countMarker.setAttribute('cy', point.countY);
    }
    countMarker.setAttribute('visibility', visibleSeries !== 'price' && point.countY !== null ? 'visible' : 'hidden');
  }

  function hidePoint() {
    tooltip.classList.add('hidden');
    chart.removeAttribute('data-highlight');
    chart.querySelector('.price-marker')?.setAttribute('visibility', 'hidden');
    chart.querySelector('.circulation-marker')?.setAttribute('visibility', 'hidden');
  }

  async function load(range) {
    const request = ++requestNumber;
    selectedRange = range;
    points = [];
    selectedPoint = -1;
    hidePoint();
    ranges.querySelectorAll('[data-price-range]').forEach(button =>
      button.setAttribute('aria-pressed', String(button.dataset.priceRange === range)));
    status.textContent = 'Loading price history…';
    content.classList.add('hidden');
    try {
      if (!key) throw new Error('No item specified.');
      const response = await fetch(`/api/items/${encodeURIComponent(key)}/price-history?range=${encodeURIComponent(range)}`, { cache: 'no-store' });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || `Request failed (${response.status})`);
      if (request !== requestNumber || selectedRange !== range) return;
      if (data.range !== range) throw new Error('Invalid price history range.');
      render(data);
    } catch (error) {
      if (request === requestNumber) {
        content.classList.add('hidden');
        status.textContent = `Could not load price history. ${error.message}`;
      }
    }
  }

  ranges.addEventListener('click', event => {
    const button = event.target.closest('button[data-price-range]');
    if (button && ranges.contains(button)) void load(button.dataset.priceRange);
  });
  seriesControls.addEventListener('click', event => {
    const button = event.target.closest('button[data-price-series]');
    if (!button || !seriesControls.contains(button) || button.disabled) return;
    if (button.dataset.priceSeries === 'price') showPrice = !showPrice;
    else if (button.dataset.priceSeries === 'circulation') showCirculation = !showCirculation;
    else return;
    selectedPoint = -1;
    hidePoint();
    updateSeries();
  });
  chart.addEventListener('pointermove', event => {
    if (!points.length || visibleSeries === 'none') return;
    const bounds = chart.getBoundingClientRect();
    if (!bounds.width || !bounds.height) return;
    const x = (event.clientX - bounds.left) / bounds.width * 760;
    const y = (event.clientY - bounds.top) / bounds.height * 240;
    const index = points.reduce((nearest, point, candidate) =>
      Math.abs(point.x - x) < Math.abs(points[nearest].x - x) ? candidate : nearest, 0);
    const point = points[index];
    let series = visibleSeries === 'circulation' ? 'circulation' : 'price';
    if (visibleSeries === 'both' && point.countY !== null) {
      if (event.target.matches?.('.circulation-line')) series = 'circulation';
      else if (!event.target.matches?.('.price-line') && Math.abs(y - point.countY) < Math.abs(y - point.y)) series = 'circulation';
    }
    showPoint(index, series);
  });
  chart.addEventListener('pointerleave', hidePoint);
  chart.addEventListener('focus', () => {
    if (visibleSeries === 'none') return;
    const series = visibleSeries === 'circulation' ? 'circulation' : 'price';
    const index = points.findLastIndex(point => series === 'price' || point.countY !== null);
    if (index >= 0) showPoint(index, series);
  });
  chart.addEventListener('blur', hidePoint);
  chart.addEventListener('keydown', event => {
    if (!points.length || visibleSeries === 'none' || !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    let series = highlightedSeries;
    if ((event.key === 'ArrowUp' || event.key === 'ArrowDown') && visibleSeries === 'both') {
      series = series === 'price' ? 'circulation' : 'price';
    } else if (visibleSeries !== 'both') {
      series = visibleSeries;
    }
    const available = points.map((point, index) => ({ point, index }))
      .filter(({ point }) => series === 'price' || point.countY !== null).map(({ index }) => index);
    if (!available.length) return;
    let index = available.reduce((nearest, candidate) =>
      Math.abs(candidate - selectedPoint) < Math.abs(nearest - selectedPoint) ? candidate : nearest);
    if (event.key === 'Home') index = available[0];
    else if (event.key === 'End') index = available[available.length - 1];
    else if (event.key === 'ArrowLeft') index = available.filter(candidate => candidate < index).at(-1) ?? index;
    else if (event.key === 'ArrowRight') index = available.find(candidate => candidate > index) ?? index;
    showPoint(index, series);
  });
  void load(selectedRange);
})();
