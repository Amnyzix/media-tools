const CACHE_NAME = 'media-local-suite-__ASSET_HASH__';
const VERSIONED_PREFIX = '/assets/__ASSET_HASH__/';
const CORE_ASSETS = [
  '/',
  '/manifest.webmanifest',
  '/icons/icon.svg',
  '/assets/__ASSET_HASH__/styles.css',
  '/assets/__ASSET_HASH__/theme-init.js',
  '/assets/__ASSET_HASH__/app.js',
  '/assets/__ASSET_HASH__/dom.js',
  '/assets/__ASSET_HASH__/palette.js',
  '/assets/__ASSET_HASH__/uploader.js',
  '/assets/__ASSET_HASH__/lucide-icons.js',
  '/assets/__ASSET_HASH__/fonts/bricolage-grotesque-latin-wght-normal.woff2',
  '/assets/__ASSET_HASH__/fonts/plus-jakarta-sans-latin-wght-normal.woff2',
  '/assets/__ASSET_HASH__/fonts/jetbrains-mono-latin-wght-normal.woff2',
  '/assets/__ASSET_HASH__/tools/registry.js',
  '/assets/__ASSET_HASH__/tools/imageTool.js',
  '/assets/__ASSET_HASH__/tools/audioTool.js',
  '/assets/__ASSET_HASH__/tools/audioTrimEditor.js',
  '/assets/__ASSET_HASH__/tools/videoTool.js',
  '/assets/__ASSET_HASH__/tools/videoTrimEditor.js',
  '/assets/__ASSET_HASH__/tools/cropEditor.js',
];

self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(CORE_ASSETS)).catch(() => {})
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key.startsWith('media-local-suite-') && key !== CACHE_NAME)
            .map((key) => caches.delete(key))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/')) return;

  if (url.pathname.startsWith(VERSIONED_PREFIX)) {
    event.respondWith(
      caches.match(req).then((cached) => {
        if (cached) return cached;
        return fetch(req).then((res) => {
          if (res && res.status === 200 && res.type === 'basic') {
            const clone = res.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(req, clone)).catch(() => {});
          }
          return res;
        });
      })
    );
    return;
  }

  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req).catch(() => caches.match('/'))
    );
    return;
  }

  event.respondWith(
    fetch(req)
      .then((res) => {
        if (res && res.status === 200 && res.type === 'basic') {
          const clone = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, clone)).catch(() => {});
        }
        return res;
      })
      .catch(() => caches.match(req))
  );
});
