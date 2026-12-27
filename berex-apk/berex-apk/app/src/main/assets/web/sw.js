const CACHE = 'berex-v44';
const SHELL = ['./', 'index.html', 'styles.css', 'app.js', 'autoDjEngine.js', 'dj.js', 'fotos.js', 'estados.js', 'soundcloud.js', 'cohete.png', 'radio.js', 'djfx.js', 'mixer.js', 'scratch.js', 'fx.js', 'effects.css', 'effects.js', 'icon.svg', 'ui.js', 'banner.jpg', 'icon-192.png', 'icon-512.png', 'manifest.webmanifest'];
// Solo estos archivos pasan por el service worker: /api/* y /files/* nunca se interceptan.
const STATIC = new Set(SHELL.map(file => new URL(file, self.location).pathname));

self.addEventListener('install', e => e.waitUntil(
  caches.open(CACHE)
    .then(c => c.addAll(SHELL.map(file => new Request(file, { cache: 'reload' }))))
    .then(() => self.skipWaiting())
));
self.addEventListener('activate', e => e.waitUntil(
  caches.keys()
    .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim())
));
// Red primero; la caché solo sirve de respaldo sin conexión.
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || !STATIC.has(url.pathname)) return;
  e.respondWith(fetch(e.request).then(res => {
    if (res.ok) {
      const copy = res.clone();
      e.waitUntil(caches.open(CACHE).then(c => c.put(url.pathname, copy)));
    }
    return res;
  }).catch(() => caches.match(url.pathname)));
});
