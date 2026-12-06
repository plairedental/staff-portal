// 항상 최신 화면을 먼저 받아오고(브라우저 임시저장도 건너뜀), 인터넷이 끊겼을 때만 저장본을 보여줌
const CACHE = 'portal-v3';
self.addEventListener('install', (e) => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  e.respondWith(
    fetch(e.request, { cache: 'no-cache' }).then((res) => {
      const copy = res.clone();
      caches.open(CACHE).then((c) => c.put(e.request, copy));
      return res;
    }).catch(() => caches.match(e.request))
  );
});

// 휴대폰 알림: 서버가 보낸 내용을 알림으로 띄우고, 누르면 포털을 열어요
self.addEventListener('push', (e) => {
  let p = {}; try { p = e.data ? e.data.json() : {}; } catch (err) { p = {}; }
  const d = p.data || {}, n = p.notification || {};
  const title = d.title || n.title || '플레르치과';
  e.waitUntil(self.registration.showNotification(title, {
    body: d.body || n.body || '', icon: 'icon-192.png', badge: 'icon-192.png',
    tag: d.tag || undefined, data: { link: d.link || './' }
  }));
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const link = (e.notification.data && e.notification.data.link) || './';
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((cs) => {
    const c = cs.find((x) => x.url.includes('/staff-portal/'));
    if (c) { c.focus(); return c.navigate ? c.navigate(link).catch(() => null) : null; }
    return self.clients.openWindow(link);
  }));
});
