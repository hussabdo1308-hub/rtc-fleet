// Phone notifications for RTC Fleet. This file only shows notifications; it never stores pages (no offline copies).
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('push', (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch (_) { d = { title: 'RTC Fleet', body: e.data ? e.data.text() : '' }; }
  e.waitUntil(self.registration.showNotification(d.title || 'RTC Fleet', {
    body: d.body || '', icon: '/icon-192.png?v=3', badge: '/favicon-32.png?v=3', lang: 'ar', dir: 'rtl',
    tag: d.tag, data: { url: d.url || '/' }, vibrate: [120, 60, 120],
  }));
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = new URL((e.notification.data && e.notification.data.url) || '/', self.location.origin).href;
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
    for (const c of list) { if ('navigate' in c) { c.focus(); return c.navigate(url); } }
    return self.clients.openWindow(url);
  }));
});
