// Fierce Baller offline support. Bump VERSION when app files change.
const VERSION = 'fb-v4';
const SHELL = ['/app/', '/app/app.css?v=3', '/app/app.js?v=3', '/app/game.js?v=3', '/app/manifest.webmanifest', '/assets/fierce-theme.css?v=1', '/assets/fierce-sports-bg.webp',
  '/app/icons/icon-192.png', '/app/icons/icon-512.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return; // payments and the API always go to the network
  if (url.pathname === '/nfl/data.json') { // picks: newest when online, last copy when offline
    e.respondWith(fetch(e.request).then((r) => { const copy = r.clone(); caches.open(VERSION).then((c) => c.put(e.request, copy)); return r; })
      .catch(() => caches.match(e.request)));
    return;
  }
  if (!url.pathname.startsWith('/app/') && !url.pathname.startsWith('/assets/')) return;
  const key = e.request.mode === 'navigate' ? '/app/' : e.request;
  e.respondWith(caches.match(key).then((hit) => {
    const fresh = fetch(e.request).then((r) => { if (r.ok) { const copy = r.clone(); caches.open(VERSION).then((c) => c.put(key, copy)); } return r; });
    return hit || fresh;
  }).catch(() => caches.match('/app/')));
});
