/* Tagwerk: hält die App auf dem Gerät vor, damit sie ohne Internet startet.
   Bei jeder neuen Fassung VERSION erhöhen, dann holen sich die Geräte die neuen Dateien. */
const VERSION = 'tagwerk-17';
const SHELL = [
  './', 'index.html', 'manifest.webmanifest',
  'fonts/michroma-400.woff2', 'fonts/jost-400.woff2', 'fonts/jost-500.woff2', 'fonts/jost-600.woff2',
  'fonts/shippori-mincho-500.woff2', 'fonts/shippori-mincho-700.woff2', 'fonts/shippori-mincho-800.woff2', 'fonts/ibm-plex-sans-400.woff2', 'fonts/ibm-plex-sans-500.woff2', 'fonts/ibm-plex-sans-600.woff2',
  'icons/icon-192.png', 'icons/icon-512.png', 'icons/icon-maskable-512.png', 'icons/icon-180.png', 'icons/status-96.png',
  'icons/n-cal.png', 'icons/n-task.png', 'icons/n-ball.png', 'icons/n-cake.png', 'icons/n-loop.png', 'icons/n-bell.png'
];

// Die Blätter (Bilder) ändern sich selten und sind groß. Sie wandern aus der vorigen Fassung herüber, statt bei jeder neuen Fassung neu geladen zu werden.
// Fehlt eines, startet die App trotzdem: Sie zeichnet dann ein eigenes Blatt und holt das Bild beim nächsten Aufruf nach.
const ART = ['hero-morning', 'hero-day', 'hero-evening', 'hero-night', 'area-uni', 'area-fb', 'area-ar', 'page-aufgaben', 'page-kalender', 'page-routinen', 'page-ziele'].map(n => 'img/' + n + '.jpg');
async function keepArt(cache) {
  for (const url of ART) {
    try { const old = await caches.match(url); if (old) await cache.put(url, old); else await cache.add(url); } catch (e) { /* kommt beim nächsten Aufruf */ }
  }
}

self.addEventListener('install', event => {
  event.waitUntil(caches.open(VERSION).then(cache => cache.addAll(SHELL.map(url => new Request(url, { cache: 'reload' }))).then(() => keepArt(cache))).then(() => self.skipWaiting()));
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys().then(keys => Promise.all(keys.filter(k => k !== VERSION).map(k => caches.delete(k)))).then(() => self.clients.claim())
  );
});

// Die Seite selbst: erst das Netz (kurz und am Zwischenspeicher des Browsers vorbei, damit neue Fassungen sofort ankommen),
// sonst die gespeicherte Fassung. Alles andere: gespeicherte Fassung zuerst.
function fromNetwork(request, ms, init) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout')), ms);
    fetch(request, init).then(response => {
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
    event.respondWith(fromNetwork(request, 3000, { cache: 'no-cache' }).catch(() => caches.match(request, { ignoreSearch: true }).then(hit => hit || caches.match('index.html'))));
    return;
  }
  event.respondWith(caches.match(request).then(hit => hit || fromNetwork(request, 15000)));
});

// Erinnerungen vom eigenen Push-Server: anzeigen, auch wenn die App geschlossen ist. Ein Tipp öffnet Tagwerk an der passenden Stelle.
self.addEventListener('push', event => {
  let d = {};
  try { d = event.data ? event.data.json() : {}; } catch (e) { d = { t: event.data ? event.data.text() : '' }; }
  // Das Bild rechts zeigt, worum es geht: Termin, Spiel, Geburtstag, Aufgabe oder Routine. Die Art steckt in der Kennung der Erinnerung.
  const kind = { e: 'cal', m: 'ball', b: 'cake', bv: 'cake', t: 'task', r: 'loop' }[String(d.g || '').split(':')[0]];
  // Alles ohne eigene Art (auch die Testnachricht) bekommt die Glocke. Das App-Symbol steht auf dem Handy schon links daneben, zweimal wäre doppelt.
  // In der eingeklappten Meldung ist neben Adresse und Uhrzeit nur Platz für rund ein Dutzend Zeichen, deshalb heißt die Testnachricht kurz.
  const title = d.g === 'test' ? 'Alles bereit' : (d.t || 'Tagwerk');
  event.waitUntil(self.registration.showNotification(title, { body: d.b || '', tag: d.g || undefined, icon: 'icons/n-' + (kind || 'bell') + '.png', badge: 'icons/status-96.png', vibrate: [90, 50, 90], data: { url: d.u || './' } }));
});
self.addEventListener('notificationclick', event => {
  event.notification.close();
  const url = new URL((event.notification.data && event.notification.data.url) || './', self.registration.scope).href;
  event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
    const open = list.find(c => c.url.indexOf(self.registration.scope) === 0);
    if (!open) return self.clients.openWindow(url);
    return (open.navigate ? open.navigate(url).catch(() => open) : Promise.resolve(open)).then(c => (c || open).focus());
  }));
});
