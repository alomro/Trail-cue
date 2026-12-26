// Keeps the app working with a weak signal on the trail: saved files first, refreshed in the background.
const CACHE = 'trail-cue-v7';
const TILES = 'trail-cue-tiles';
const TILE_HOST = 'basemap.nationalmap.gov';
const FILES = ['./', 'index.html', 'app.css', 'app.js', 'core.js', 'conditions.js', 'manifest.webmanifest', 'icons/icon.svg', 'icons/apple-touch-icon.png', 'icons/icon-512.png', 'samples/memorial-park-easy-loop.gpx', 'samples/brazos-river-park.gpx'];
self.addEventListener('install', e => e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'reload' })))).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE && k !== TILES).map(k => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET') return;
  const url = new URL(e.request.url);
  if (url.hostname === TILE_HOST) {
    // satellite pieces: from the phone if saved, otherwise from the network (and keep a copy)
    e.respondWith(caches.open(TILES).then(async c => {
      const hit = await c.match(e.request.url);
      if (hit) return hit;
      const r = await fetch(e.request);
      if (r.ok || r.type === 'opaque') c.put(e.request.url, r.clone()).catch(() => {});
      return r;
    }));
    return;
  }
  if (url.origin !== location.origin) return;
  e.respondWith(caches.open(CACHE).then(async c => {
    const hit = await c.match(e.request, { ignoreSearch: true });
    const net = fetch(e.request).then(r => { if (r.ok) c.put(e.request, r.clone()); return r; }).catch(() => hit);
    return hit || net;
  }));
});
