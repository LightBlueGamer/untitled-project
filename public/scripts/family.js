(() => {
  const status = document.querySelector('#familyStatus');
  const container = document.querySelector('#familyTree');
  const id = new URLSearchParams(location.search).get('id') ?? '';
  document.querySelector('#familyBack').addEventListener('click', () => {
    if (history.length > 1) history.back();
    else location.href = '/';
  });

  const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);

  container.addEventListener('error', event => {
    const image = event.target;
    const original = image.dataset?.companionOriginal;
    if (!original) return;
    delete image.dataset.companionOriginal;
    console.error('Companion thumbnail failed to load; using the original image.');
    image.src = original;
  }, true);

  function person(member, parents) {
    const image = member.imageUrl ? `<img src="${esc(member.thumbnailUrl || member.imageUrl)}"${member.thumbnailUrl ? ` data-companion-original="${esc(member.imageUrl)}"` : ''} alt="" loading="lazy">` : '';
    const cls = `family-person ${member.gender === 'F' ? 'family-female' : 'family-male'}${member.id === id ? ' family-root' : ''}`;
    const description = `${member.name} number ${member.id}${parents ? `; parents: ${parents}` : ''}`;
    return `<a class="${cls}" href="/family?id=${encodeURIComponent(member.id)}" aria-label="${esc(description)}">
      <span class="family-person-name">${esc(member.name)} #${esc(member.id)}</span><span class="family-avatar">${image}</span></a>`;
  }

  function intersects(a, b, c, d) {
    const within = (value, x, y) => value >= Math.min(x, y) && value <= Math.max(x, y);
    if (a.x === b.x && c.x === d.x) {
      return a.x === c.x && Math.max(Math.min(a.y, b.y), Math.min(c.y, d.y)) <= Math.min(Math.max(a.y, b.y), Math.max(c.y, d.y));
    }
    if (a.y === b.y && c.y === d.y) {
      return a.y === c.y && Math.max(Math.min(a.x, b.x), Math.min(c.x, d.x)) <= Math.min(Math.max(a.x, b.x), Math.max(c.x, d.x));
    }
    const [verticalA, verticalB, horizontalA, horizontalB] = a.x === b.x ? [a, b, c, d] : [c, d, a, b];
    return within(verticalA.x, horizontalA.x, horizontalB.x) && within(horizontalA.y, verticalA.y, verticalB.y);
  }

  function compareRouteCost(a, b) {
    return a.turns - b.turns || a.distance - b.distance || a.crossings - b.crossings;
  }

  async function routeConnections(connections, positions, width, height, rowHeight, nameHeight) {
    const avatarTop = nameHeight + 6, avatarBottom = avatarTop + 72, avatarMiddle = avatarTop + 36;
    const cards = [...positions.values()].map(pos => ({
      left: pos.x - 52, right: pos.x + 52, top: pos.y, bottom: pos.y + avatarBottom,
    }));
    const xs = new Set([8, 16, 24, 32, 40, 48, 56, width - 8, width - 16, width - 24, width - 32, width - 40, width - 48, width - 56]);
    const ys = new Set([4, height - 4]);
    for (const pos of positions.values()) {
      [pos.x - 68, pos.x - 64, pos.x - 60, pos.x, pos.x + 60, pos.x + 64, pos.x + 68].forEach(x => xs.add(x));
      ys.add(pos.y - 8);
      ys.add(pos.y + avatarMiddle);
      for (let y = pos.y + avatarBottom + 8; y <= pos.y + rowHeight - 8; y += 6) ys.add(y);
    }
    const columns = [...xs].filter(x => x >= 0 && x <= width).sort((a, b) => a - b);
    const lines = [...ys].filter(y => y >= 0 && y <= height).sort((a, b) => a - b);
    const routes = [];
    const xIndex = new Map(columns.map((value, index) => [value, index]));
    const yIndex = new Map(lines.map((value, index) => [value, index]));
    const size = columns.length * lines.length;
    const cardCache = new Int8Array(size * 2), portCache = new Int32Array(size * 2);
    const stubCaches = new Map(), routeCaches = new Map();
    let baseCount = 0;
    const stubs = [...positions.entries()].map(([key, pos]) => ({
      key, a: { x: pos.x, y: pos.y + avatarBottom }, b: { x: pos.x, y: pos.y + avatarBottom + 8 },
    }));
    const ports = [...positions.entries()].flatMap(([key, pos]) => [-1, 1].map(side => ({
      key, side, a: { x: pos.x + side * 36, y: pos.y + avatarMiddle }, b: { x: pos.x + side * 60, y: pos.y + avatarMiddle },
    })));
    const portsByY = new Map();
    ports.forEach((port, index) => {
      if (!portsByY.has(port.a.y)) portsByY.set(port.a.y, []);
      portsByY.get(port.a.y).push(index);
    });

    function findRoute(connection, sides) {
      const from = positions.get(connection.key), to = positions.get(connection.node.key);
      const start = { x: from.x, y: from.y + avatarBottom + 8 };
      const goals = sides.map(side => ({ x: to.x + side * 60, y: to.y + avatarMiddle, side }));
      const turns = new Uint32Array(size * 2).fill(0xffffffff);
      const distances = new Float64Array(size * 2).fill(Infinity);
      const crossingCounts = new Uint32Array(size * 2);
      const previous = new Int32Array(size * 2).fill(-1);
      if (!stubCaches.has(connection.key) && stubCaches.size >= 8) stubCaches.delete(stubCaches.keys().next().value);
      if (!routeCaches.has(connection.key) && routeCaches.size >= 8) routeCaches.delete(routeCaches.keys().next().value);
      if (!stubCaches.has(connection.key)) stubCaches.set(connection.key, new Int8Array(size * 2));
      if (!routeCaches.has(connection.key)) routeCaches.set(connection.key, {
        counts: new Int32Array(size * 2), versions: new Uint32Array(size * 2),
      });
      const stubCache = stubCaches.get(connection.key), routeCache = routeCaches.get(connection.key);
      const heap = [];
      // Include the final horizontal segment into the child's avatar.
      const heuristic = (x, y, vertical) => goals.map(goal => ({
        turns: vertical ? 1 : goal.y === y ? 0 : 2,
        distance: Math.abs(goal.x - x) + Math.abs(goal.y - y),
        crossings: 0,
      })).sort(compareRouteCost)[0];
      const earlier = (a, b) => compareRouteCost(a.priority, b.priority) < 0
        || (compareRouteCost(a.priority, b.priority) === 0 && a.remaining.distance < b.remaining.distance);
      const push = item => {
        heap.push(item);
        let index = heap.length - 1;
        while (index > 0) {
          const parent = Math.floor((index - 1) / 2);
          if (!earlier(item, heap[parent])) break;
          heap[index] = heap[parent];
          index = parent;
        }
        heap[index] = item;
      };
      const pop = () => {
        const first = heap[0], last = heap.pop();
        if (heap.length) {
          let index = 0;
          while (index * 2 + 1 < heap.length) {
            let child = index * 2 + 1;
            if (child + 1 < heap.length && earlier(heap[child + 1], heap[child])) child++;
            if (!earlier(heap[child], last)) break;
            heap[index] = heap[child];
            index = child;
          }
          heap[index] = last;
        }
        return first;
      };
      const startIndex = (yIndex.get(start.y) * columns.length + xIndex.get(start.x)) * 2 + 1;
      turns[startIndex] = 0;
      distances[startIndex] = 0;
      const initial = heuristic(start.x, start.y, true);
      push({ index: startIndex, cost: { turns: 0, distance: 0, crossings: 0 }, priority: initial, remaining: initial });
      while (heap.length) {
        const current = pop();
        if (current.cost.turns !== turns[current.index] || current.cost.distance !== distances[current.index]
          || current.cost.crossings !== crossingCounts[current.index]) continue;
        const gridIndex = Math.floor(current.index / 2), vertical = current.index % 2 === 1;
        const cx = gridIndex % columns.length, cy = Math.floor(gridIndex / columns.length);
        const point = { x: columns[cx], y: lines[cy] };
        const goal = goals.find(candidate => candidate.x === point.x && candidate.y === point.y);
        if (goal) {
          const points = [];
          for (let index = current.index; index !== -1; index = previous[index]) {
            const grid = Math.floor(index / 2);
            points.push({ x: columns[grid % columns.length], y: lines[Math.floor(grid / columns.length)] });
          }
          points.reverse();
          return { points, side: goal.side, cost: { ...current.cost, turns: current.cost.turns + (vertical ? 1 : 0) } };
        }
        for (const [nx, ny] of [[cx - 1, cy], [cx + 1, cy], [cx, cy - 1], [cx, cy + 1]]) {
          if (nx < 0 || nx >= columns.length || ny < 0 || ny >= lines.length) continue;
          const next = { x: columns[nx], y: lines[ny] };
          const nextGrid = ny * columns.length + nx, nextVertical = cx === nx;
          const index = nextGrid * 2 + (nextVertical ? 1 : 0);
          const edge = Math.min(gridIndex, nextGrid) * 2 + (nextVertical ? 1 : 0);
          if (!cardCache[edge]) {
            cardCache[edge] = cards.some(card => point.x === next.x
              ? point.x >= card.left && point.x <= card.right && Math.max(point.y, next.y) >= card.top && Math.min(point.y, next.y) <= card.bottom
              : point.y >= card.top && point.y <= card.bottom && Math.max(point.x, next.x) >= card.left && Math.min(point.x, next.x) <= card.right) ? 2 : 1;
          }
          if (cardCache[edge] === 2) continue;
          if (!stubCache[edge]) {
            stubCache[edge] = stubs.some(stub => stub.key !== connection.key && intersects(point, next, stub.a, stub.b)) ? 2 : 1;
          }
          if (stubCache[edge] === 2) continue;
          if (!portCache[edge]) {
            const candidates = [...(portsByY.get(point.y) ?? []), ...(point.y === next.y ? [] : portsByY.get(next.y) ?? [])];
            const matches = candidates.filter(i => intersects(point, next, ports[i].a, ports[i].b)).map(i => i + 1);
            portCache[edge] = matches.length > 1 ? -2 : matches[0] ?? -1;
          }
          if (portCache[edge] === -2 || (portCache[edge] > 0 && (
            ports[portCache[edge] - 1].key !== connection.node.key || !sides.includes(ports[portCache[edge] - 1].side)
          ))) continue;
          const countCrossings = (start, end) => {
            let count = 0;
            for (let r = start; r < end; r++) {
              const route = routes[r];
              if (route.id === connection.id) continue;
              for (let i = 1; i < route.points.length; i++) {
                const a = route.points[i - 1], b = route.points[i];
                if (!intersects(point, next, a, b)) continue;
                if ((point.x === next.x) === (a.x === b.x)) return -2;
                count++;
              }
            }
            return count;
          };
          if (routeCache.counts[edge] !== -2 && routeCache.versions[edge] < baseCount) {
            const added = countCrossings(routeCache.versions[edge], baseCount);
            routeCache.counts[edge] = added === -2 ? -2 : routeCache.counts[edge] + added;
            routeCache.versions[edge] = baseCount;
          }
          if (routeCache.counts[edge] === -2) continue;
          const extra = countCrossings(baseCount, routes.length);
          if (extra === -2) continue;
          const crossings = routeCache.counts[edge] + extra;
          const cost = {
            turns: current.cost.turns + (vertical !== nextVertical ? 1 : 0),
            distance: current.cost.distance + Math.abs(next.x - point.x) + Math.abs(next.y - point.y),
            crossings: current.cost.crossings + crossings,
          };
          if (compareRouteCost(cost, { turns: turns[index], distance: distances[index], crossings: crossingCounts[index] }) >= 0) continue;
          turns[index] = cost.turns;
          distances[index] = cost.distance;
          crossingCounts[index] = cost.crossings;
          previous[index] = current.index;
          const remaining = heuristic(next.x, next.y, nextVertical);
          const priority = { turns: cost.turns + remaining.turns, distance: cost.distance + remaining.distance, crossings: cost.crossings };
          push({ index, cost, priority, remaining });
        }
      }
      return null;
    }

    function addRoute(connection, sides) {
      const route = findRoute(connection, sides);
      if (!route) return null;
      const from = positions.get(connection.key), to = positions.get(connection.node.key);
      const points = [{ x: from.x, y: from.y + avatarBottom }, ...route.points, { x: to.x + route.side * 36, y: to.y + avatarMiddle }];
      const simplified = [];
      for (const point of points) {
        const a = simplified[simplified.length - 2], b = simplified[simplified.length - 1];
        if (a && b && ((a.x === b.x && b.x === point.x) || (a.y === b.y && b.y === point.y))) simplified[simplified.length - 1] = point;
        else simplified.push(point);
      }
      const result = { ...connection, points: simplified, cost: route.cost };
      routes.push(result);
      return result;
    }

    const groups = new Map();
    for (const connection of connections) {
      if (!groups.has(connection.node.key)) groups.set(connection.node.key, []);
      groups.get(connection.node.key).push(connection);
    }
    let groupIndex = 0;
    for (const group of groups.values()) {
      if (groupIndex++ % 4 === 0) await new Promise(resolve => setTimeout(resolve, 0));
      baseCount = routes.length;
      if (group.length === 1) {
        if (!addRoute(group[0], [-1, 1])) return null;
        continue;
      }
      let best = null;
      for (const order of [group, [...group].reverse()]) {
        for (const side of [-1, 1]) {
          const first = addRoute(order[0], [side]);
          const second = first && addRoute(order[1], [-side]);
          const cost = first && second && {
            turns: first.cost.turns + second.cost.turns,
            distance: first.cost.distance + second.cost.distance,
            crossings: first.cost.crossings + second.cost.crossings,
          };
          if (cost && (!best || compareRouteCost(cost, best.cost) < 0)) {
            best = { routes: [first, second], cost };
          }
          if (second) routes.pop();
          if (first) routes.pop();
        }
      }
      if (!best) return null;
      routes.push(...best.routes);
    }
    return routes;
  }

  async function build(members, eggs) {
    const byId = new Map(members.map(member => [member.id, member]));
    const nodes = [
      ...[...byId.values()].map(member => ({ key: `member:${member.id}`, data: member, egg: false })),
      ...[...new Map(eggs.map(egg => [egg.id, egg])).values()].map(egg => ({ key: `egg:${egg.id}`, data: egg, egg: true })),
    ];
    const parentConnections = node => [
      { role: 'Father', id: node.data.fatherId },
      { role: 'Mother', id: node.data.motherId },
    ].filter(parent => parent.id && byId.has(parent.id))
      .map(parent => ({ ...parent, key: `member:${parent.id}` }));
    const parentKeys = node => [...new Set(parentConnections(node).map(parent => parent.key))];
    const levels = new Map();
    const pending = new Set(nodes.map(node => node.key));
    while (pending.size) {
      let progress = false;
      for (const node of nodes) {
        if (!pending.has(node.key)) continue;
        const parents = parentKeys(node);
        if (parents.some(parent => pending.has(parent))) continue;
        levels.set(node.key, parents.reduce((level, parent) => Math.max(level, levels.get(parent) + 1), 0));
        pending.delete(node.key);
        progress = true;
      }
      if (!progress) {
        // Keep malformed cyclic family records visible without looping forever.
        const key = pending.values().next().value;
        levels.set(key, 0);
        pending.delete(key);
      }
    }

    const rows = [];
    for (const node of nodes) (rows[levels.get(node.key)] ??= []).push(node);
    const margin = 72, cardWidth = 104;
    const connections = nodes.flatMap(node => parentConnections(node).map(parent => ({ node, ...parent })));
    const longestRow = Math.max(...rows.map(row => row?.length ?? 0));
    const nameHeight = Math.max(28, ...nodes.map(node => Math.ceil((node.data.name.length + (node.egg ? 0 : node.data.id.length + 2)) / 7) * 14));
    let width, height, positions, routes;
    for (const extra of [0, 24, 64]) {
      const cellWidth = 136 + extra, rowHeight = nameHeight + 142 + extra;
      width = longestRow * cellWidth + margin * 2;
      height = rows.length * rowHeight + 12;
      positions = new Map();
      for (const [level, row] of rows.entries()) {
        if (!row) continue;
        row.sort((a, b) => {
          const center = node => {
            const parents = parentKeys(node).map(key => positions.get(key)).filter(Boolean);
            return parents.length ? parents.reduce((sum, parent) => sum + parent.x, 0) / parents.length : -1;
          };
          return center(a) - center(b);
        });
        const start = (width - row.length * cellWidth) / 2;
        row.forEach((node, index) => positions.set(node.key, { x: start + index * cellWidth + cellWidth / 2, y: 12 + level * rowHeight }));
      }
      const distanceToParents = node => {
        const parents = parentKeys(node).map(key => positions.get(key).x);
        return Math.abs(positions.get(node.key).x - parents.reduce((sum, x) => sum + x, 0) / parents.length);
      };
      connections.sort((a, b) => levels.get(a.node.key) - levels.get(b.node.key) || distanceToParents(a.node) - distanceToParents(b.node));
      routes = await routeConnections(connections, positions, width, height, rowHeight, nameHeight);
      if (routes) break;
    }
    if (!routes) throw new Error('Unable to draw family connections.');
    const gaps = new Map();
    for (const route of routes) {
      for (let i = 1; i < route.points.length; i++) {
        const from = route.points[i - 1], to = route.points[i];
        if (from.y !== to.y || from.x === to.x) continue;
        for (const other of routes) {
          if (other.id === route.id) continue;
          for (let j = 1; j < other.points.length; j++) {
            const a = other.points[j - 1], b = other.points[j];
            if (a.x !== b.x || a.y === b.y || !intersects(from, to, a, b)) continue;
            if (!gaps.has(route.id)) gaps.set(route.id, []);
            gaps.get(route.id).push({ x: a.x, y: from.y });
          }
        }
      }
    }
    const edges = routes.map(route => {
      let path = `M ${route.points[0].x} ${route.points[0].y}`;
      for (let i = 1; i < route.points.length; i++) {
        const from = route.points[i - 1], to = route.points[i];
        const horizontal = from.y === to.y;
        const start = horizontal ? from.x : from.y, end = horizontal ? to.x : to.y;
        const direction = Math.sign(end - start);
        if (!direction) continue;
        const min = Math.min(start, end), max = Math.max(start, end);
        // Cut the entire corner when a crossing lands near a bend.
        const intervals = (gaps.get(route.id) ?? []).flatMap(gap => {
          if (Math.abs((horizontal ? gap.y : gap.x) - (horizontal ? from.y : from.x)) > 4) return [];
          const center = horizontal ? gap.x : gap.y;
          const low = Math.max(min, center - 4), high = Math.min(max, center + 4);
          return low < high ? [{ low, high }] : [];
        }).sort((a, b) => direction > 0 ? a.low - b.low : b.high - a.high);
        let current = start;
        for (const interval of intervals) {
          const before = direction > 0 ? interval.low : interval.high;
          const after = direction > 0 ? interval.high : interval.low;
          if (direction * (before - current) > 0) path += horizontal ? ` H ${before}` : ` V ${before}`;
          if (direction * (after - current) > 0) {
            path += horizontal ? ` M ${after} ${from.y}` : ` M ${from.x} ${after}`;
            current = after;
          }
        }
        if (direction * (end - current) > 0) path += horizontal ? ` H ${end}` : ` V ${end}`;
      }
      return `<path d="${path}" data-parent="${esc(route.id)}" data-child="${esc(route.node.key)}" data-role="${route.role.toLowerCase()}"></path>`;
    }).join('');
    const cards = nodes.map(node => {
      const pos = positions.get(node.key);
      const parents = parentConnections(node).map(parent => `${parent.role}: ${byId.get(parent.id).name} #${parent.id}`).join('; ');
      const content = node.egg
        ? `<div class="family-person family-egg" role="img" aria-label="${esc(`${node.data.name}${parents ? `; parents: ${parents}` : ''}`)}"><span class="family-person-name">${esc(node.data.name)}</span><span class="family-avatar" aria-hidden="true">🥚</span></div>`
        : person(node.data, parents);
      return `<div class="family-node" style="left:${pos.x - cardWidth / 2}px;top:${pos.y}px">${content}</div>`;
    }).join('');
    return `<div class="family-graph" style="width:${width}px;height:${height}px;--family-name-height:${nameHeight}px"><svg class="family-edges" width="${width}" height="${height}" aria-hidden="true">${edges}</svg>${cards}</div>`;
  }

  async function load() {
    if (!/^[1-9]\d*$/.test(id)) {
      status.textContent = 'Choose a companion to view its family.';
      return;
    }
    try {
      const response = await fetch(`/api/companions/instances/${encodeURIComponent(id)}/tree`, { cache: 'no-store' });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Family unavailable.');
      const root = result.members.find(member => member.id === result.root);
      document.querySelector('#familyTitle').textContent = `${root.name} #${root.id}`;
      document.title = `${root.name} #${root.id} | Prestigious`;
      container.innerHTML = `<div class="family-tree" role="group" aria-label="Family of ${esc(root.name)} number ${esc(root.id)}">${await build(result.members, result.eggs ?? [])}</div>`;
      status.classList.add('hidden');
    } catch (error) {
      status.textContent = error.message;
    }
  }
  void load();
})();
