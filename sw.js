/* Tagwerk: hält die App auf dem Gerät vor, damit sie ohne Internet startet.
   Bei jeder neuen Fassung VERSION erhöhen, dann holen sich die Geräte die neuen Dateien. */
const VERSION = 'tagwerk-1';
const SHELL = [
  './', 'index.html', 'manifest.webmanifest',
  'fonts/michroma-400.woff2', 'fonts/jost-400.woff2', 'fonts/jost-500.woff2', 'fonts/jost-600.woff2',
  'icons/icon-192.png', 'icons/icon-512.png', 'icons/icon-maskable-512.png', 'icons/icon-180.png'
];

self.addEventListener('install', event => {
  event.waitUntil(caches.open(VERSION).then(cache => cache.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys().then(keys => Promise.all(keys.filter(k => k !== VERSION).map(k => caches.delete(k)))).then(() => self.clients.claim())
  );
});

// Die Seite selbst: erst das Netz (kurz), sonst die gespeicherte Fassung. Alles andere: gespeicherte Fassung zuerst.
function fromNetwork(request, ms) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout')), ms);
    fetch(request).then(response => {
      clearTimeout(timer);
      if (response && response.ok) { const copy = response.clone(); caches.open(VERSION).then(cache => cache.put(request, copy)); }
      resolve(response);
    }, error => { clearTimeout(timer); reject(error); });
  });
}

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET' || new URL(request.url).origin !== self.location.origin) return;
  if (request.mode === 'navigate') {
    event.respondWith(fromNetwork(request, 3000).catch(() => caches.match(request, { ignoreSearch: true }).then(hit => hit || caches.match('index.html'))));
    return;
  }
  event.respondWith(caches.match(request).then(hit => hit || fromNetwork(request, 15000)));
});
