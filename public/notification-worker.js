self.addEventListener('push', event => {
  let payload = {};
  try {
    payload = JSON.parse(event.data.text());
  } catch {
    payload = {};
  }
  const title = typeof payload.title === 'string' && payload.title ? payload.title : 'Prestigious';
  const body = typeof payload.body === 'string' && payload.body ? payload.body : 'You have a new notification.';
  event.waitUntil(self.registration.showNotification(title, {
    body,
    icon: '/notification-icon-192.png',
    tag: 'prestigious-notification'
  }));
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  event.waitUntil(clients.matchAll({ type: 'window', includeUncontrolled: true }).then(async windows => {
    const existing = windows.find(client => {
      const url = new URL(client.url);
      return url.origin === self.location.origin && url.pathname === '/notifications';
    });
    if (existing) await existing.focus();
    else await clients.openWindow('/notifications');
  }));
});
