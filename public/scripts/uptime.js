(() => {
  const statusLabels = { operational: 'Operational', down: 'Down', unknown: 'Unknown' };

  function formatDate(date) {
    return new Date(`${date}T00:00:00Z`).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
  }

  function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function axis(days, uptime) {
    const row = element('div', 'uptime-axis');
    const start = element('span', 'uptime-axis-start');
    start.append(element('span', 'uptime-wide', `${days} days ago`), element('span', 'uptime-narrow', '30 days ago'));
    row.append(start, element('span', 'uptime-line'),
      element('span', 'uptime-percent', uptime === null ? 'No data yet' : `${uptime} % uptime`),
      element('span', 'uptime-line'), element('span', '', 'Today'));
    return row;
  }

  function renderComponent(component) {
    const section = element('section', 'uptime-component');
    const head = element('div', 'uptime-head');
    const name = element('span', 'uptime-name', component.name);
    if (component.description) {
      const help = element('button', 'uptime-help', '?');
      help.type = 'button';
      help.title = component.description;
      help.setAttribute('aria-label', component.description);
      name.append(help);
    }
    head.append(name, element('span', `uptime-status ${component.status}`, statusLabels[component.status] ?? component.status));
    const bars = element('div', 'uptime-bars');
    const detail = element('p', 'uptime-detail', '');
    bars.setAttribute('role', 'list');
    for (const day of component.days) {
      const bar = element('button', `uptime-bar ${day.state}`);
      bar.type = 'button';
      bar.setAttribute('role', 'listitem');
      const label = `${formatDate(day.date)}: ${day.detail}`;
      bar.title = label;
      bar.setAttribute('aria-label', label);
      const show = () => {
        detail.textContent = label;
        for (const other of bars.children) other.classList.toggle('selected', other === bar);
      };
      bar.addEventListener('mouseenter', show);
      bar.addEventListener('focus', show);
      bar.addEventListener('click', show);
      bars.append(bar);
    }
    const helpButton = name.querySelector('.uptime-help');
    helpButton?.addEventListener('click', () => { detail.textContent = component.description; });
    section.append(head, bars, axis(component.days.length, component.uptime), detail);
    return section;
  }

  window.renderUptime = (container, report) => {
    const down = report.components.filter(component => component.status === 'down');
    const banner = element('div', `uptime-banner ${down.length ? 'down' : 'operational'}`,
      down.length ? `${down.map(component => component.name).join(', ')} ${down.length === 1 ? 'is' : 'are'} down` : 'All systems operational');
    const list = element('div', 'uptime-list');
    list.append(...report.components.map(renderComponent));
    const updated = element('p', 'uptime-updated', `Updated ${new Date(report.generatedAt).toLocaleTimeString()}. Days are in UTC.`);
    container.replaceChildren(banner, list, updated);
  };
})();
