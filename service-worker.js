// Connection Coin service worker — caches the real app shell (relative paths,
// so it works on GitHub Pages project subpaths) for offline use.
const CACHE_NAME = 'connection-coin-v3-4-encrypted';
const ASSETS = [
  './',
  './index.html',
  './style.css',
  './manifest.json',
  './src/app.js',
  './src/blockchain.js',
  './src/crypto.js',
  './src/network.js',
  './src/relay.js',
  './src/flow.js',
  './src/qr.js',
  './src/vendor/noble-post-quantum/ml-kem.js',
  './src/vendor/noble-post-quantum/ml-dsa.js',
  './src/vendor/noble-post-quantum/utils.js',
  './src/vendor/noble-hashes/sha3.js',
  './src/vendor/noble-hashes/sha2.js',
  './src/vendor/noble-hashes/hmac.js',
  './src/vendor/noble-hashes/utils.js',
  './src/vendor/noble-hashes/_md.js',
  './src/vendor/noble-hashes/_u64.js',
  './src/vendor/noble-curves/secp256k1.js',
  './src/vendor/noble-curves/utils.js',
  './src/vendor/noble-curves/abstract/curve.js',
  './src/vendor/noble-curves/abstract/der.js',
  './src/vendor/noble-curves/abstract/fft.js',
  './src/vendor/noble-curves/abstract/frost.js',
  './src/vendor/noble-curves/abstract/hash-to-curve.js',
  './src/vendor/noble-curves/abstract/modular.js',
  './src/vendor/noble-curves/abstract/weierstrass.js',
  './src/vendor/qrcode-generator/qrcode.js',
  './src/vendor/qrcode-generator/qrcode_UTF8.js',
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
// Relay traffic is WebSocket (wss://) and never passes through here.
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
