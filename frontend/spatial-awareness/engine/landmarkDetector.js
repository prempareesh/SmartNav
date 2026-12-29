/**
 * Offline Spatial Awareness — Landmark Detector
 * Runs the indexed search -> distance -> bearing -> relative sector -> threshold evaluation pipeline.
 */
(function (root) {
  'use strict';

  const SpatialConfig = (typeof root !== 'undefined' && root.ArgusSpatialConfig) ||
    (typeof require !== 'undefined' ? require('../config/spatialConfig.js') : null);
  const DistanceCalc = (typeof root !== 'undefined' && root.ArgusDistanceCalculator) ||
    (typeof require !== 'undefined' ? require('./distanceCalculator.js') : null);
  const BearingCalc = (typeof root !== 'undefined' && root.ArgusBearingCalculator) ||
    (typeof require !== 'undefined' ? require('./bearingCalculator.js') : null);

  function determineCrossedThreshold(distanceMeters, thresholds) {
    const sorted = Array.isArray(thresholds) && thresholds.length > 0
      ? [...thresholds].sort((a, b) => a - b) // ascending: e.g. [25, 50, 100, 200, 300, 500]
      : [25, 50, 100, 200, 300, 500];

    for (let i = 0; i < sorted.length; i++) {
      if (distanceMeters <= sorted[i]) {
        return sorted[i];
      }
    }
    return null;
  }

  class LandmarkDetector {
    constructor(options = {}) {
      this.searchEngine = options.searchEngine || null;
      this.config = options.config || SpatialConfig;
    }

    /**
     * Analyzes nearby landmarks for a validated location fix and heading reading.
     * @param {Object} locationFix - { lat, lon, accuracy, timestamp, isStationary }
     * @param {Object} headingState - { available, reliable, headingDeg, source }
     * @param {Object} settings - runtime config
     * @returns {Array<Object>} prioritized landmark detections
     */
    detect(locationFix, headingState = {}, settings = {}) {
      if (!this.searchEngine || !locationFix || !DistanceCalc || !BearingCalc) {
        return [];
      }

      const maxRadiusMeters = Number.isFinite(settings.maxRadiusMeters) ? settings.maxRadiusMeters : 300;
      const enabledCategories = Array.isArray(settings.enabledCategories)
        ? settings.enabledCategories
        : Object.keys((this.config && this.config.LANDMARK_CATEGORIES) || {});

      if (enabledCategories.length === 0) return [];
      const enabledCategorySet = new Set(enabledCategories);

      const candidates = this.searchEngine.queryNearby(
        locationFix.lat,
        locationFix.lon,
        maxRadiusMeters,
        { enabledCategorySet }
      );

      const headingReliable = Boolean(
        headingState &&
        headingState.reliable &&
        typeof headingState.headingDeg === 'number' &&
        Number.isFinite(headingState.headingDeg)
      );
      const userHeadingDeg = headingReliable ? headingState.headingDeg : null;
      const sectors = settings.directionSectors || (this.config && this.config.DIRECTION_SECTORS);
      const announceBehindMax = Number.isFinite(settings.announceBehindMaxMeters)
        ? settings.announceBehindMaxMeters
        : 0;

      const detections = [];
      for (let i = 0; i < candidates.length; i++) {
        const { landmark, distanceMeters } = candidates[i];
        const catMeta = this.config && this.config.LANDMARK_CATEGORIES
          ? this.config.LANDMARK_CATEGORIES[landmark.category]
          : null;

        const bearingDeg = BearingCalc.calculateInitialBearing(
          locationFix.lat,
          locationFix.lon,
          landmark.lat,
          landmark.lon
        );

        const relativeDeg = headingReliable
          ? BearingCalc.normalizeSignedAngleDelta(bearingDeg, userHeadingDeg)
          : null;

        const direction = BearingCalc.classifyRelativeDirection(relativeDeg, headingReliable, sectors);
        if (direction === 'behind' && distanceMeters > announceBehindMax) {
          continue;
        }

        const catThresholds = (catMeta && catMeta.defaultThresholds) ||
          settings.thresholdsMeters ||
          [500, 300, 200, 100, 50, 25];

        const crossedThreshold = determineCrossedThreshold(distanceMeters, catThresholds);
        if (crossedThreshold === null) {
          continue;
        }

        const roundedDistanceMeters = DistanceCalc.roundDistanceForSpeech(
          distanceMeters,
          locationFix.accuracy
        );

        detections.push({
          id: landmark.id,
          name: landmark.name || '',
          category: landmark.category,
          subcategory: landmark.subcategory || '',
          lat: landmark.lat,
          lon: landmark.lon,
          distanceMeters,
          roundedDistanceMeters,
          bearingDeg,
          relativeDeg,
          direction,
          headingReliable,
          headingSource: headingState.source || 'none',
          priority: catMeta ? catMeta.priority : 5,
          thresholdMeters: crossedThreshold,
          pointSource: landmark.point_source || landmark.pointSource || 'centroid'
        });
      }

      detections.sort((a, b) => {
        if (a.priority !== b.priority) return a.priority - b.priority;
        if (a.distanceMeters !== b.distanceMeters) return a.distanceMeters - b.distanceMeters;
        return 0;
      });

      return detections;
    }
  }

  const DetectorModule = {
    LandmarkDetector,
    determineCrossedThreshold
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = DetectorModule;
  }
  if (typeof root !== 'undefined') {
    root.ArgusLandmarkDetector = DetectorModule;
  }
})(typeof window !== 'undefined' ? window : globalThis);
