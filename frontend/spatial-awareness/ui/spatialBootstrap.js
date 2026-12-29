/**
 * Offline Spatial Awareness — Non-invasive Runtime Bootstrap
 * Initializes the isolated spatial awareness subsystem only when enabled by feature flag,
 * mounts settings controls inside the existing Settings modal, and supports clean opt-in offline caching.
 */
(function (root) {
  'use strict';

  function bootSpatialAwareness() {
    if (typeof window === 'undefined' || typeof document === 'undefined') return null;
    const Config = root.ArgusSpatialConfig;
    const ServiceMod = root.ArgusSpatialAwarenessService;
    const UIMod = root.ArgusSpatialSettingsUI;
    if (!Config || !Config.FEATURE_FLAG_DEFAULT || !ServiceMod) {
      return null;
    }

    const service = new ServiceMod.SpatialAwarenessService({
      workerUrl: './spatial-awareness/engine/spatialWorker.js'
    });
    const settingsUI = UIMod ? new UIMod.SpatialSettingsUI({ service }) : null;

    root.argusSpatialService = service;
    root.argusSpatialSettingsUI = settingsUI;

    service.init().then(async (active) => {
      if (!active) return;
      if (settingsUI) {
        settingsUI.mount();
      }
      // Automatically provision AP, Tamil Nadu, and Telangana offline packs when served locally (AP already covers Nellore)
      try {
        await service.autoProvisionFromCatalog('./spatial-datasets/manifest.json', [
          'andhra-pradesh-in',
          'tamil-nadu-in',
          'telangana-in'
        ]);
        if (settingsUI && typeof settingsUI.refreshRegions === 'function') {
          settingsUI.refreshRegions();
        }
      } catch (e) {}

      // Register optional offline shell service worker cleanly when spatial awareness is enabled by user
      if (
        service.settings &&
        service.settings.enabled &&
        typeof navigator !== 'undefined' &&
        navigator.serviceWorker &&
        typeof navigator.serviceWorker.register === 'function' &&
        window.isSecureContext
      ) {
        navigator.serviceWorker.register('./sw.js').catch(() => {});
      }
    }).catch((err) => {
      console.warn('[ArgusSpatial] Non-fatal init notice:', err && err.message ? err.message : err);
    });

    return service;
  }

  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', bootSpatialAwareness);
    } else {
      bootSpatialAwareness();
    }
  }
})(typeof window !== 'undefined' ? window : globalThis);
