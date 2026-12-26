/* Lightweight Service Worker for iPay Wallet PWA
 * Strict bypass for all Firebase Realtime Database, Firestore, Auth,
 * Google APIs, and cross-origin traffic so live sync is never affected.
 */
const CACHE_NAME = 'ipay-wallet-shell-v1';
const APP_SHELL_ASSETS = [
  '/',
  '/manifest.json',
  '/icon-192x192.png',
  '/icon-512x512.png',
  '/apple-touch-icon.png',
];

const BYPASS_HOST_PATTERNS = [
  'firebasedatabase.app',
  'firebaseio.com',
  'firebaseapp.com',
  'firestore.googleapis.com',
  'identitytoolkit.googleapis.com',
  'securetoken.googleapis.com',
  'firebaseinstallations.googleapis.com',
  'googleapis.com',
  'gstatic.com',
];

function shouldBypass(request) {
  if (request.method !== 'GET') return true;
  if (!request.url.startsWith('http')) return true;

  let url;
  try {
    url = new URL(request.url);
  } catch {
    return true;
  }

  // Always bypass Firebase, Google APIs, and any cross-origin request.
  if (url.origin !== self.location.origin) return true;
  if (BYPASS_HOST_PATTERNS.some((host) => url.hostname.includes(host))) return true;
  if (url.pathname.startsWith('/api/')) return true;
  if (url.pathname === '/service-worker.js') return true;

  return false;
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(APP_SHELL_ASSETS).catch(() => {}))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key !== CACHE_NAME)
            .map((key) => caches.delete(key))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (shouldBypass(request)) return;

  // Navigation requests: network-first with cached shell fallback.
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request).catch(async () => {
        const cached = await caches.match('/');
        return cached || Response.error();
      })
    );
    return;
  }

  // Same-origin static assets: network-first with cache fallback for freshness.
  event.respondWith(
    fetch(request)
      .then((response) => {
        if (response && response.ok && response.type === 'basic') {
          const clone = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(request, clone)).catch(() => {});
        }
        return response;
      })
      .catch(() => caches.match(request).then((cached) => cached || Response.error()))
  );
});
