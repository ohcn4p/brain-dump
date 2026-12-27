// Lets the web version open without internet. It always asks the network first, so nobody gets stuck on an old version.
const version = new URL(location.href).searchParams.get('v');
const name = 'brain-dump-' + version;

self.addEventListener('install', e => {
  self.skipWaiting();
  e.waitUntil(caches.open(name).then(c => c.addAll(['./', './share.js?v=' + version])));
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
