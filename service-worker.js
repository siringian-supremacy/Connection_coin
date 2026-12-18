// Connection Coin service worker — caches the real app shell (relative paths,
// so it works on GitHub Pages project subpaths) for offline use.
const CACHE_NAME = 'connection-coin-v3-2-friendly-ui';
const ASSETS = [
  './',
  './index.html',
  './style.css',
  './manifest.json',
  './src/app.js',
  './src/blockchain.js',
  './src/crypto.js',
  './src/network.js',
  './src/vendor/noble-post-quantum/ml-kem.js',
  './src/vendor/noble-post-quantum/ml-dsa.js',
  './src/vendor/noble-post-quantum/utils.js',
  './src/vendor/noble-hashes/sha3.js',
  './src/vendor/noble-hashes/utils.js',
  './src/vendor/noble-hashes/_md.js',
  './src/vendor/noble-hashes/_u64.js',
  './icons/icon-192.png',
  './icons/icon-512.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(ASSETS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((names) => Promise.all(names.filter((n) => n !== CACHE_NAME).map((n) => caches.delete(n))))
      .then(() => self.clients.claim())
  );
});

// Network-first for pages (so updates arrive), cache fallback when offline.
self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  event.respondWith(
    fetch(event.request)
      .then((response) => {
        const copy = response.clone();
        caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy));
        return response;
      })
      .catch(() => caches.match(event.request, { ignoreSearch: true })
        .then((cached) => cached || caches.match('./index.html')))
  );
});
