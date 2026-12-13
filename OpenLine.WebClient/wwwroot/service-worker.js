// In development, always fetch from the network and do not enable offline support.
// This is because caching would make development more difficult (changes would not
// be reflected on the first load after each change).
self.addEventListener('fetch', () => { });

// Push display stays in the service worker. Subscription is performed from wwwroot/js/push.js.
self.addEventListener('push', event => {
  event.waitUntil(showPushNotification(event));
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  event.waitUntil(openApp(event.notification.data));
});

async function showPushNotification(event) {
  let title = 'OpenLine';
  let options = { body: '', icon: 'icon-192.png', data: { url: '/' } };

  if (event.data) {
    try {
      const payload = event.data.json();
      title = payload.title || title;
      options = {
        body: payload.body || payload.message || '',
        icon: payload.icon || 'icon-192.png',
        data: { url: payload.url || '/' }
      };
    } catch {
      options.body = event.data.text();
    }
  }

  await self.registration.showNotification(title, options);
}

async function openApp(data) {
  const url = (data && data.url) || '/';
  const allClients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  for (const client of allClients) {
    if ('focus' in client) {
      client.focus();
      if ('navigate' in client && url !== '/')
        client.navigate(url);
      return;
    }
  }
  await self.clients.openWindow(url);
}
