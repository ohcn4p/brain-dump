// Lets the web version open without internet. It always asks the network first, so nobody gets stuck on an old version.
const version = new URL(location.href).searchParams.get('v');
const name = 'brain-dump-' + version;

self.addEventListener('install', e => {
  self.skipWaiting();
  e.waitUntil(caches.open(name).then(c => c.addAll(['./', './share.js?v=' + version, './manifest.webmanifest', './icons/icon-192.png'])));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(all => Promise.all(all.filter(k => k.startsWith('brain-dump-') && k !== name).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  e.respondWith(fetch(e.request).then(r => {
    if (r.ok) { const copy = r.clone(); caches.open(name).then(c => c.put(e.request, copy)); }
    return r;
  }).catch(async () => (await caches.match(e.request, { ignoreSearch: e.request.mode === 'navigate' })) || Response.error()));
});

// A reminder arrived. Phones insist that every one is shown.
self.addEventListener('push', e => {
  let m = {};
  try { m = e.data.json(); } catch { /* still show something */ }
  e.waitUntil(self.registration.showNotification(m.title || 'Brain dump', { body: m.body || '', icon: 'icons/icon-192.png', badge: 'icons/badge.png', tag: m.id, data: { board: m.board, tile: m.tile } }));
});
// Tapping it opens the tile. The note is there because an app that is just starting can't be told directly.
self.addEventListener('notificationclick', e => {
  e.notification.close();
  const { board, tile } = e.notification.data || {};
  e.waitUntil((async () => {
    const note = await caches.open('opening');
    await note.put('./opening', new Response(JSON.stringify({ board, tile, at: Date.now() })));
    const [open] = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    if (!open) return self.clients.openWindow('./');
    await open.focus().catch(() => {});
    open.postMessage('open');
  })());
});
