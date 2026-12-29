const API_BASE = '/api/players';
const $ = s => document.querySelector(s);
let allPlayers = [];
let rankAvailable = true;
let currentUser = null;
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;'
}[c]));
const fmt = value => typeof value === 'number' ? value.toLocaleString() : esc(value);
const earlyRequests = new Map();

function requestEarly(...urls) {
  for (const url of urls) {
    const request = fetch(url, { cache: 'no-store' });
    request.catch(() => {});
    earlyRequests.set(url, request);
  }
}

function pageRequest(url, options) {
  const request = earlyRequests.get(url);
  earlyRequests.delete(url);
  return request ?? (options ? fetch(url, options) : fetch(url));
}

window.pageRequest = pageRequest;

async function initializeAuth() {
  const auth = await authReady;
  currentUser = auth.user;
}

async function fetchPlayers(fresh = false) {
  const url = `${API_BASE}?view=leaderboard`;
  const r = fresh ? await fetch(url, { cache: 'no-store' }) : await pageRequest(url);
  if (!r.ok) throw new Error(`Request failed (${r.status})`);
  const data = await r.json();
  allPlayers = Array.isArray(data) ? data : (data.players ?? []);
}
