/**
 * Offline Spatial Awareness — Dedicated Web Worker Spatial Engine
 * Keeps R-Tree building and bounding-box spatial queries completely off the main UI thread
 * so camera FPS and accessibility UI remain smooth.
 */
/* eslint-disable no-restricted-globals */
(function () {
  'use strict';

  if (typeof importScripts === 'function' && typeof self !== 'undefined') {
    try {
      importScripts('../config/spatialConfig.js');
      importScripts('./distanceCalculator.js');
      importScripts('./bearingCalculator.js');
      importScripts('./spatialSearch.js');
      importScripts('./landmarkDetector.js');
    } catch (err) {
      self.postMessage({ type: 'WORKER_ERROR', error: String(err && err.message ? err.message : err) });
      return;
    }

    const searchEngine = new self.ArgusSpatialSearch.SpatialSearchEngine();
    const detector = new self.ArgusLandmarkDetector.LandmarkDetector({
      searchEngine,
      config: self.ArgusSpatialConfig
    });

    self.onmessage = function (event) {
      const msg = event && event.data ? event.data : {};
      try {
        if (msg.type === 'BUILD_INDEX') {
          const t0 = performance.now();
          const idx = new self.ArgusSpatialSearch.FlatRTreeIndex(Array.isArray(msg.landmarks) ? msg.landmarks : []);
          searchEngine.setIndex(idx);
          self.postMessage({
            type: 'INDEX_READY',
            requestId: msg.requestId,
            landmarkCount: idx.numItems,
            buildMs: performance.now() - t0
          });
        } else if (msg.type === 'DETECT') {
          const t0 = performance.now();
          const detections = detector.detect(msg.locationFix, msg.headingState, msg.settings);
          self.postMessage({
            type: 'DETECTIONS',
            requestId: msg.requestId,
            detections,
            latencyMs: performance.now() - t0
          });
        } else if (msg.type === 'CLEAR') {
          searchEngine.setIndex(null);
          self.postMessage({ type: 'CLEARED', requestId: msg.requestId });
        }
      } catch (e) {
        self.postMessage({
          type: 'WORKER_ERROR',
          requestId: msg.requestId,
          error: e && e.message ? e.message : 'Spatial worker failure'
        });
      }
    };
  }
})();
