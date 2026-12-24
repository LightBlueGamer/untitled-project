const uptime = document.querySelector('#uptime');

async function loadStatus() {
  try {
    const response = await fetch('/api/status');
    if (!response.ok) throw new Error(`Request failed (${response.status}).`);
    window.renderUptime(uptime, await response.json());
  } catch (error) {
    uptime.replaceChildren(Object.assign(document.createElement('p'), { className: 'status', textContent: `Could not load status. ${error.message}` }));
  }
}

void loadStatus();
setInterval(() => {
  if (document.visibilityState === 'visible') void loadStatus();
}, 60_000);
