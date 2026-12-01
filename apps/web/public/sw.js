/* MahiSys ERP service worker: keeps the operator screen opening during short network drops.
 * Pages and static assets: network first, cached copy when offline. API calls are never
 * cached here; failed production entries are queued in IndexedDB by the page itself. */
const CACHE = 'mahisys-shell-v1';
const SHELL = ['/operator', '/manifest.webmanifest', '/icon.svg'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== self.location.origin) return;
  const isAsset = url.pathname.startsWith('/_next/static/') || SHELL.includes(url.pathname);
  if (req.mode !== 'navigate' && !isAsset) return;
  e.respondWith(
    fetch(req)
      .then((res) => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(req, copy));
        }
        return res;
      })
      .catch(() => caches.match(req).then((hit) => hit || (req.mode === 'navigate' ? caches.match('/operator') : Response.error()))),
  );
});
