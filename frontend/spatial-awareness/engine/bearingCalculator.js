/**
 * Offline Spatial Awareness — Bearing, Angular Wraparound & Direction Sector Engine
 * Computes initial great-circle bearing and normalized [-180, 180] directional offsets.
 * Uses neutral descriptions when heading is unavailable or unreliable.
 */
(function (root) {
  'use strict';

  const DEG_TO_RAD = Math.PI / 180;
  const RAD_TO_DEG = 180 / Math.PI;

  const DEFAULT_SECTORS = {
    aheadMaxDeg: 30,
    frontSideMaxDeg: 75,
    sideMaxDeg: 120
  };

  function normalizeAngle360(deg) {
    if (typeof deg !== 'number' || !Number.isFinite(deg)) return null;
    const mod = deg % 360;
    return mod < 0 ? mod + 360 : mod;
  }

  /**
   * Computes normalized signed delta angle from userHeadingDeg to targetBearingDeg in (-180, 180].
   * Positive (+) means clockwise (to the right); negative (-) means counter-clockwise (to the left).
   * Handles 0/360 wraparound accurately (e.g. target 5°, heading 355° -> +10°).
   */
  function normalizeSignedAngleDelta(targetBearingDeg, referenceHeadingDeg) {
    const target = normalizeAngle360(targetBearingDeg);
    const ref = normalizeAngle360(referenceHeadingDeg);
    if (target === null || ref === null) return null;
    let delta = ((target - ref + 540) % 360) - 180;
    if (delta === -180) delta = 180;
    return delta;
  }

  /**
   * Computes shortest unsigned angular difference [0, 180] between two bearings.
   */
  function angularDifferenceDeg(aDeg, bDeg) {
    const delta = normalizeSignedAngleDelta(aDeg, bDeg);
    return delta === null ? null : Math.abs(delta);
  }

  /**
   * Computes initial great-circle forward bearing [0, 360) from point 1 to point 2.
   */
  function calculateInitialBearing(lat1, lon1, lat2, lon2) {
    if (
      typeof lat1 !== 'number' || typeof lon1 !== 'number' ||
      typeof lat2 !== 'number' || typeof lon2 !== 'number' ||
      !Number.isFinite(lat1) || !Number.isFinite(lon1) ||
      !Number.isFinite(lat2) || !Number.isFinite(lon2)
    ) {
      return null;
    }
    if (lat1 === lat2 && lon1 === lon2) return 0;

    const phi1 = lat1 * DEG_TO_RAD;
    const phi2 = lat2 * DEG_TO_RAD;
    const dLambda = (lon2 - lon1) * DEG_TO_RAD;

    const y = Math.sin(dLambda) * Math.cos(phi2);
    const x = Math.cos(phi1) * Math.sin(phi2) -
      Math.sin(phi1) * Math.cos(phi2) * Math.cos(dLambda);
    const theta = Math.atan2(y, x);
    return normalizeAngle360(theta * RAD_TO_DEG);
  }

  /**
   * Maps signed relative angle (-180, 180] to a clear accessibility sector.
   * Returns 'nearby' when heading is missing or unreliable so landmarks are never falsely declared "ahead".
   */
  function classifyRelativeDirection(relativeDeltaDeg, headingReliable = true, sectors = DEFAULT_SECTORS) {
    if (!headingReliable || typeof relativeDeltaDeg !== 'number' || !Number.isFinite(relativeDeltaDeg)) {
      return 'nearby';
    }
    const cfg = sectors || DEFAULT_SECTORS;
    const aheadMax = Number.isFinite(cfg.aheadMaxDeg) ? cfg.aheadMaxDeg : 30;
    const frontSideMax = Number.isFinite(cfg.frontSideMaxDeg) ? cfg.frontSideMaxDeg : 75;
    const sideMax = Number.isFinite(cfg.sideMaxDeg) ? cfg.sideMaxDeg : 120;
    const absDeg = Math.abs(relativeDeltaDeg);

    if (absDeg <= aheadMax) return 'ahead';
    if (absDeg <= frontSideMax) return relativeDeltaDeg >= 0 ? 'front_right' : 'front_left';
    if (absDeg <= sideMax) return relativeDeltaDeg >= 0 ? 'right' : 'left';
    return 'behind';
  }

  const BearingCalculator = {
    DEFAULT_SECTORS,
    normalizeAngle360,
    normalizeSignedAngleDelta,
    angularDifferenceDeg,
    calculateInitialBearing,
    classifyRelativeDirection
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = BearingCalculator;
  }
  if (typeof root !== 'undefined') {
    root.ArgusBearingCalculator = BearingCalculator;
  }
})(typeof window !== 'undefined' ? window : globalThis);
