self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));

self.addEventListener('push', event => {
  let payload;
  try {
    payload = JSON.parse(event.data.text());
  } catch {
    payload = {};
  }
  const title = typeof payload.title === 'string' && payload.title ? payload.title : 'Prestigious Ops';
  const body = typeof payload.body === 'string' ? payload.body : '';
  const tag = typeof payload.tag === 'string' && payload.tag ? payload.tag : 'prestigious-ops';
  event.waitUntil(self.registration.showNotification(title, {
    body,
    tag,
    icon: '/notification-icon-192.png',
    data: { url: '/ops' }
  }));
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  event.waitUntil(clients.matchAll({ type: 'window', includeUncontrolled: true }).then(async windows => {
    const existing = windows.find(client => new URL(client.url).pathname === '/ops');
    if (existing) {
      await existing.focus();
      existing.postMessage('ops-refresh');
    } else {
      await clients.openWindow('/ops');
    }
  }));
});
