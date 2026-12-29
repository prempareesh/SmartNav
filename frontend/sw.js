/**
 * SmartNav (Argus.AI) — Scoped Offline App Shell Service Worker
 * Opt-in offline cache registered only when Offline Spatial Awareness is enabled.
 * Never caches /api/* endpoints or third-party webhooks.
 */
const CACHE_NAME = 'argus-spatial-shell-v2';
const APP_SHELL_URLS = [
  '/',
  '/index.html',
  '/assets/css/companion-ui.css',
  '/assets/css/intro-stage.css',
  '/assets/css/profile-setup.css',
  '/assets/css/sos-modal.css',
  '/assets/js/argus-shared.js',
  '/assets/js/sos-controller.js',
  '/assets/js/voice-profile-core.js',
  '/assets/js/profile-setup-ui.js',
  '/assets/js/companion-controller.js',
  '/spatial-awareness/config/spatialConfig.js',
  '/spatial-awareness/engine/distanceCalculator.js',
  '/spatial-awareness/engine/bearingCalculator.js',
  '/spatial-awareness/engine/spatialSearch.js',
  '/spatial-awareness/engine/landmarkDetector.js',
  '/spatial-awareness/engine/spatialWorker.js',
  '/spatial-awareness/location/locationFilter.js',
  '/spatial-awareness/location/headingProvider.js',
  '/spatial-awareness/location/locationProvider.js',
  '/spatial-awareness/audio/priorityManager.js',
  '/spatial-awareness/audio/announcementQueue.js',
  '/spatial-awareness/audio/announcementManager.js',
  '/spatial-awareness/data/spatialRepository.js',
  '/spatial-awareness/data/regionManager.js',
  '/spatial-awareness/data/datasetManager.js',
  '/spatial-awareness/services/spatialAwarenessService.js',
  '/spatial-awareness/ui/regionDownloader.js',
  '/spatial-awareness/ui/spatialSettings.css',
  '/spatial-awareness/ui/spatialSettings.js',
  '/spatial-awareness/ui/spatialBootstrap.js'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(APP_SHELL_URLS).catch(() => {})).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (!req || req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/')) return;

  // Network-first with clean offline cache fallback so fresh updates apply whenever online
  event.respondWith(
    fetch(req)
      .then((res) => {
        if (res && res.status === 200) {
          const copy = res.clone();
          caches.open(CACHE_NAME).then((c) => c.put(req, copy)).catch(() => {});
        }
        return res;
      })
      .catch(() => caches.match(req))
  );
});
