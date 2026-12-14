const inboxList = document.querySelector('#inboxList');
const inboxStatus = document.querySelector('#inboxStatus');
const inboxMore = document.querySelector('#inboxMore');
const inboxReadAll = document.querySelector('#inboxReadAll');
let inboxCursor = null;
let inboxLoading = false;

async function loadInbox(append = false) {
  if (inboxLoading) return;
  inboxLoading = true;
  inboxMore.disabled = true;
  try {
    const data = await window.notificationCenter.request(append && inboxCursor ? `?before=${encodeURIComponent(inboxCursor)}` : '');
    if (!Array.isArray(data.notifications) || typeof data.hasMore !== 'boolean') throw new Error('Invalid notification response.');
    const cards = window.notificationCenter.cards(data.notifications);
    if (append) inboxList.insertAdjacentHTML('beforeend', cards);
    else inboxList.innerHTML = cards || '<p class="notification-empty">No notifications yet.</p>';
    inboxCursor = data.notifications.at(-1)?.id ?? null;
    inboxMore.classList.toggle('hidden', !data.hasMore);
    inboxReadAll.disabled = data.unread === 0;
    inboxStatus.textContent = '';
  } catch (error) {
    inboxStatus.textContent = `Could not load notifications. ${error.message}`;
  } finally {
    inboxLoading = false;
    inboxMore.disabled = false;
  }
}

inboxMore.addEventListener('click', () => void loadInbox(true));
inboxList.addEventListener('click', async event => {
  const button = event.target.closest('[data-notification-read]');
  if (!button) return;
  button.disabled = true;
  try {
    await window.notificationCenter.request(`/${encodeURIComponent(button.dataset.notificationRead)}/read`, {});
    await loadInbox();
    await window.notificationCenter.refresh();
  } catch (error) {
    inboxStatus.textContent = `Could not mark notification read. ${error.message}`;
    button.disabled = false;
  }
});
inboxReadAll.addEventListener('click', async () => {
  inboxReadAll.disabled = true;
  try {
    await window.notificationCenter.request('/read-all', {});
    await loadInbox();
    await window.notificationCenter.refresh();
  } catch (error) {
    inboxStatus.textContent = `Could not mark notifications read. ${error.message}`;
    inboxReadAll.disabled = false;
  }
});

void authReady.then(auth => {
  if (auth.user) void loadInbox();
  else inboxStatus.textContent = 'Sign in to view notifications.';
});
