/**
 * Offline Spatial Awareness — Heading Provider
 * Prioritizes verified GPS walking movement heading over phone compass orientation.
 * Smooths compass across 0°/360° using circular (sin/cos) filtering and marks unreliable
 * or missing compass readings honestly so landmarks are announced neutrally ("nearby").
 */
(function (root) {
  'use strict';

  const BearingCalc = (typeof root !== 'undefined' && root.ArgusBearingCalculator) ||
    (typeof require !== 'undefined' ? require('../engine/bearingCalculator.js') : null);

  const DEG_TO_RAD = Math.PI / 180;
  const RAD_TO_DEG = 180 / Math.PI;

  class HeadingProvider {
    constructor(options = {}) {
      this.smoothingAlpha = Number.isFinite(options.smoothingAlpha) ? options.smoothingAlpha : 0.35;
      this.maxCompassStaleMs = Number.isFinite(options.maxCompassStaleMs) ? options.maxCompassStaleMs : 8000;
      this.maxCompassAccuracyDeg = Number.isFinite(options.maxCompassAccuracyDeg) ? options.maxCompassAccuracyDeg : 45;

      this._compassSin = null;
      this._compassCos = null;
      this._compassUpdatedAt = null;
      this._compassReliable = false;
      this._lastCompassHeadingDeg = null;
      this._compassAvailable = false;
      this._listenerBound = false;
      this._boundOrientationHandler = null;
    }

    startCompass(win = (typeof window !== 'undefined' ? window : null)) {
      if (!win || typeof win.addEventListener !== 'function' || this._listenerBound) {
        return false;
      }
      const supportsOrientation = ('ondeviceorientationabsolute' in win) || ('ondeviceorientation' in win);
      if (!supportsOrientation) {
        this._compassAvailable = false;
        return false;
      }

      this._boundOrientationHandler = (ev) => this.ingestDeviceOrientation(ev);
      if ('ondeviceorientationabsolute' in win) {
        win.addEventListener('deviceorientationabsolute', this._boundOrientationHandler, true);
      } else {
        win.addEventListener('deviceorientation', this._boundOrientationHandler, true);
      }
      this._listenerBound = true;
      this._compassAvailable = true;
      return true;
    }

    stopCompass(win = (typeof window !== 'undefined' ? window : null)) {
      if (win && typeof win.removeEventListener === 'function' && this._boundOrientationHandler) {
        try { win.removeEventListener('deviceorientationabsolute', this._boundOrientationHandler, true); } catch (e) {}
        try { win.removeEventListener('deviceorientation', this._boundOrientationHandler, true); } catch (e) {}
      }
      this._listenerBound = false;
      this._boundOrientationHandler = null;
    }

    ingestDeviceOrientation(event, nowMs = Date.now()) {
      if (!event || typeof event !== 'object') return null;

      // Reject coarse/uncalibrated compass (e.g. magnetic interference)
      if (typeof event.webkitCompassAccuracy === 'number' &&
        (event.webkitCompassAccuracy < 0 || event.webkitCompassAccuracy > this.maxCompassAccuracyDeg)) {
        this._compassReliable = false;
        return null;
      }

      let rawDeg = null;
      if (typeof event.webkitCompassHeading === 'number' && Number.isFinite(event.webkitCompassHeading)) {
        rawDeg = event.webkitCompassHeading;
      } else if (event.absolute === true && typeof event.alpha === 'number' && Number.isFinite(event.alpha)) {
        rawDeg = (360 - event.alpha) % 360;
      } else {
        // Non-absolute alpha is arbitrary device frame — cannot claim true North
        this._compassReliable = false;
        return null;
      }

      const normDeg = BearingCalc ? BearingCalc.normalizeAngle360(rawDeg) : ((rawDeg % 360 + 360) % 360);
      if (normDeg === null) return null;

      this._compassAvailable = true;
      this._compassReliable = true;
      this._compassUpdatedAt = nowMs;

      const rad = normDeg * DEG_TO_RAD;
      const s = Math.sin(rad);
      const c = Math.cos(rad);

      if (this._compassSin === null || this._compassCos === null) {
        this._compassSin = s;
        this._compassCos = c;
      } else {
        // Guard sudden large magnetic interference jump cleanly via circular blend
        this._compassSin = this._compassSin + this.smoothingAlpha * (s - this._compassSin);
        this._compassCos = this._compassCos + this.smoothingAlpha * (c - this._compassCos);
      }

      const smoothedRad = Math.atan2(this._compassSin, this._compassCos);
      this._lastCompassHeadingDeg = BearingCalc
        ? BearingCalc.normalizeAngle360(smoothedRad * RAD_TO_DEG)
        : (((smoothedRad * RAD_TO_DEG) % 360 + 360) % 360);

      return this._lastCompassHeadingDeg;
    }

    /**
     * Resolves the most trustworthy heading for directional announcements.
     * While moving, GPS movement heading is strongly preferred over phone orientation.
     * When stationary without a calibrated compass, marks heading unreliable -> neutral cues.
     */
    getCurrentHeading(locationFix = null, nowMs = Date.now()) {
      const hasMovingGpsHeading = Boolean(
        locationFix &&
        !locationFix.isStationary &&
        typeof locationFix.movementHeadingDeg === 'number' &&
        Number.isFinite(locationFix.movementHeadingDeg)
      );

      if (hasMovingGpsHeading) {
        return {
          available: true,
          reliable: true,
          headingDeg: BearingCalc
            ? BearingCalc.normalizeAngle360(locationFix.movementHeadingDeg)
            : locationFix.movementHeadingDeg,
          source: 'gps_movement',
          compassAvailable: this._compassAvailable
        };
      }

      const hasFreshCompass = Boolean(
        this._compassReliable &&
        this._lastCompassHeadingDeg !== null &&
        this._compassUpdatedAt !== null &&
        (nowMs - this._compassUpdatedAt) <= this.maxCompassStaleMs
      );

      if (hasFreshCompass) {
        return {
          available: true,
          reliable: true,
          headingDeg: this._lastCompassHeadingDeg,
          source: 'compass',
          compassAvailable: true
        };
      }

      // Stationary user with recently established movement heading from simulated/manual move
      if (
        locationFix &&
        (locationFix.isSimulated || locationFix.isManual) &&
        typeof locationFix.movementHeadingDeg === 'number' &&
        Number.isFinite(locationFix.movementHeadingDeg)
      ) {
        return {
          available: true,
          reliable: true,
          headingDeg: locationFix.movementHeadingDeg,
          source: locationFix.isSimulated ? 'simulated_heading' : 'manual_heading',
          compassAvailable: this._compassAvailable
        };
      }

      return {
        available: this._compassAvailable,
        reliable: false,
        headingDeg: null,
        source: 'none',
        compassAvailable: this._compassAvailable
      };
    }

    reset() {
      this._compassSin = null;
      this._compassCos = null;
      this._compassUpdatedAt = null;
      this._compassReliable = false;
      this._lastCompassHeadingDeg = null;
    }
  }

  const HeadingModule = {
    HeadingProvider
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = HeadingModule;
  }
  if (typeof root !== 'undefined') {
    root.ArgusHeadingProvider = HeadingModule;
  }
})(typeof window !== 'undefined' ? window : globalThis);
