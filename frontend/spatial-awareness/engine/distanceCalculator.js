/**
 * Offline Spatial Awareness — Geodesic Distance & Rounding Engine
 * Uses WGS-84 mean Earth radius Haversine formulas locally with zero network dependency.
 * Distinguishes straight-line geographical distance from actual walking/road distance.
 */
(function (root) {
  'use strict';

  const EARTH_RADIUS_METERS = 6371008.8;
  const DEG_TO_RAD = Math.PI / 180;
  const RAD_TO_DEG = 180 / Math.PI;
  const METERS_PER_DEGREE_LAT = 111319.9;

  function isValidCoordinate(lat, lon) {
    if (typeof lat !== 'number' || typeof lon !== 'number') return false;
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return false;
    return lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180;
  }

  /**
   * Computes exact straight-line great-circle distance in metres between two WGS-84 coordinates.
   */
  function haversineMeters(lat1, lon1, lat2, lon2) {
    if (!isValidCoordinate(lat1, lon1) || !isValidCoordinate(lat2, lon2)) {
      return Infinity;
    }
    if (lat1 === lat2 && lon1 === lon2) return 0;

    const phi1 = lat1 * DEG_TO_RAD;
    const phi2 = lat2 * DEG_TO_RAD;
    const dPhi = (lat2 - lat1) * DEG_TO_RAD;
    const dLambda = (lon2 - lon1) * DEG_TO_RAD;

    const sinHalfPhi = Math.sin(dPhi * 0.5);
    const sinHalfLambda = Math.sin(dLambda * 0.5);
    const a = sinHalfPhi * sinHalfPhi +
      Math.cos(phi1) * Math.cos(phi2) * sinHalfLambda * sinHalfLambda;
    const clampedA = a > 1 ? 1 : (a < 0 ? 0 : a);
    return 2 * EARTH_RADIUS_METERS * Math.atan2(Math.sqrt(clampedA), Math.sqrt(1 - clampedA));
  }

  /**
   * Computes an axis-aligned WGS-84 bounding box around (lat, lon) expanded by radiusMeters.
   * Includes antimeridian normalization flags cleanly.
   */
  function computeBoundingBox(lat, lon, radiusMeters) {
    if (!isValidCoordinate(lat, lon) || !Number.isFinite(radiusMeters) || radiusMeters < 0) {
      return null;
    }
    const clampedRadius = Math.max(0, radiusMeters);
    const dLat = (clampedRadius / EARTH_RADIUS_METERS) * RAD_TO_DEG;
    const minLat = Math.max(-90, lat - dLat);
    const maxLat = Math.min(90, lat + dLat);

    const cosLat = Math.cos(lat * DEG_TO_RAD);
    let minLon = -180;
    let maxLon = 180;
    if (cosLat > 0.0001) {
      const dLon = (clampedRadius / (EARTH_RADIUS_METERS * cosLat)) * RAD_TO_DEG;
      minLon = lon - dLon;
      maxLon = lon + dLon;
    }

    return {
      minLat,
      maxLat,
      minLon: Math.max(-180, minLon),
      maxLon: Math.min(180, maxLon),
      wrapsAntimeridian: minLon < -180 || maxLon > 180,
      radiusMeters: clampedRadius
    };
  }

  /**
   * Rounds straight-line distance cleanly according to distance scale and GPS accuracy.
   * Prevents misleading false precision like "289 metres" followed by "288 metres".
   */
  function roundDistanceForSpeech(distanceMeters, accuracyMeters = 15) {
    if (!Number.isFinite(distanceMeters) || distanceMeters < 0) return null;
    const acc = Number.isFinite(accuracyMeters) && accuracyMeters > 0 ? accuracyMeters : 15;

    let step = 5;
    if (distanceMeters >= 350 || acc >= 50) {
      step = 50;
    } else if (distanceMeters >= 150 || acc >= 25) {
      step = 20;
    } else if (distanceMeters >= 50 || acc >= 15) {
      step = 10;
    }

    const rounded = Math.max(step, Math.round(distanceMeters / step) * step);
    return rounded;
  }

  const DistanceCalculator = {
    EARTH_RADIUS_METERS,
    METERS_PER_DEGREE_LAT,
    isValidCoordinate,
    haversineMeters,
    computeBoundingBox,
    roundDistanceForSpeech
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = DistanceCalculator;
  }
  if (typeof root !== 'undefined') {
    root.ArgusDistanceCalculator = DistanceCalculator;
  }
})(typeof window !== 'undefined' ? window : globalThis);
