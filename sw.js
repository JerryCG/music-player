/* App-shell service worker — does not cache large MP3s */
const CACHE = 'mp-shell-v214';
const SHELL = [
  './',
  './index.html',
  './css/styles.css',
  './fonts/cormorant-latin.woff2',
  './fonts/outfit-latin.woff2',
  './fonts/guozili-noto-serif-sc-600.woff2',
  './js/utils.js',
  './js/playback-log.js',
  './js/theme.js',
  './js/sleep-timer.js',
  './js/library.js',
  './js/search.js',
  './js/player.js',
  './js/lyrics.js',
  './js/lock-art.js',
  './js/lock-lyrics.js',
  './js/media-session.js',
  './js/audio-enhance.js',
  './js/disc-art.js',
  './js/app.js',
  './js/data/musics.js',
  './js/data/han-pairs.js',
  './js/data/lyrics-map.js',
  './icons/logo.svg',
  './icons/logo-small.svg',
  './icons/favicon-48.png',
  './icons/app-touch-180.png',
  './icons/app-192.png',
  './icons/app-512.png',
  './icons/app-maskable-192.png',
  './icons/app-maskable-512.png',
  './manifest.webmanifest',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    // 'no-cache': ask the site. GitHub Pages lets the browser reuse files for 10 minutes, so a
    // new version could be filled with the files of the old one.
    caches
      .open(CACHE)
      .then((cache) => cache.addAll(SHELL.map((path) => new Request(path, { cache: 'no-cache' }))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    // The storage belongs to all of jerrycg.github.io: remove only this player's old versions
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k.startsWith('mp-shell-') && k !== CACHE).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

// Lock-screen lyrics (js/lock-lyrics.js): a tap opens the player, a swipe silences it
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((pages) =>
      pages.length ? pages[0].focus() : self.clients.openWindow('./')
    )
  );
});

// The player page is closing: remove the line it leaves behind
self.addEventListener('message', (event) => {
  if (!event.data || event.data.type !== 'lock-lyrics-clear') return;
  event.waitUntil(
    new Promise((resolve) => setTimeout(resolve, 1000))
      .then(() => self.registration.getNotifications({ tag: 'mp-lyrics' }))
      .then((list) => list.forEach((n) => n.close()))
  );
});

self.addEventListener('notificationclose', (event) => {
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((pages) =>
      pages.forEach((page) => page.postMessage({ type: 'lock-lyrics-dismissed' }))
    )
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  // Only the player's own files: never audio, lyrics APIs or cover lookups
  if (
    url.origin !== self.location.origin ||
    url.pathname.endsWith('.mp3') ||
    url.pathname.endsWith('.lrc')
  ) {
    return;
  }
  // The player's page is one file, whatever ?id= or ?log its address carries
  const home = new URL('./', self.location).pathname;
  const isPlayer =
    req.mode === 'navigate' && (url.pathname === home || url.pathname === home + 'index.html');

  // One version is one set of files: they change together, with the next CACHE name
  event.respondWith(
    caches.open(CACHE).then((cache) =>
      cache.match(isPlayer ? './index.html' : req).then(
        (stored) =>
          stored ||
          fetch(req).then((res) => {
            if (res.ok && req.mode !== 'navigate') cache.put(req, res.clone()).catch(() => {});
            return res;
          })
      )
    )
  );
});
