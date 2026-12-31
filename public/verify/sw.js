const CACHE = 'bharatlog-verify-v1.0.4'
const PRECACHE = [
  'index.html',
  'style.css',
  'app.js',
  'scanner.js',
  'pdf.mjs',
  'ocr.mjs',
  'glyphs.mjs',
  'verify.mjs',
  'softcrypto.mjs',
  'sync.mjs',
  'schemas.mjs',
  'strings.mjs',
  'store.mjs',
  'manifest.webmanifest',
  'vendor/jsQR.js',
  'vendor/fflate.js',
  'vendor/noble-mldsa.js',
  'icons/favicon.svg',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/icon-maskable-512.png',
].map((file) => '/verify/' + file)
self.addEventListener('install', (event) =>
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(PRECACHE))),
)
self.addEventListener('message', (event) => {
  if (event.data === 'SKIP_WAITING') self.skipWaiting()
})
self.addEventListener('activate', (event) =>
  event.waitUntil(
    (async () => {
      for (const name of await caches.keys())
        if (name.startsWith('bharatlog-verify-') && name !== CACHE) await caches.delete(name)
      await self.clients.claim()
    })(),
  ),
)
self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url)
  if (
    event.request.method !== 'GET' ||
    url.origin !== location.origin ||
    !url.pathname.startsWith('/verify/')
  )
    return
  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE)
      const cached = await cache.match(event.request)
      if (cached) return cached
      try {
        return await fetch(event.request)
      } catch (error) {
        if (event.request.mode === 'navigate') return cache.match('/verify/index.html')
        throw error
      }
    })(),
  )
})
