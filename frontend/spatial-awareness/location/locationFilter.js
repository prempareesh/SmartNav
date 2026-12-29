/**
 * Offline Spatial Awareness — GPS Drift, Accuracy & Jump Filter
 * Validates live coordinates, rejects stale/inaccurate readings, filters GPS jitter,
 * tracks stationary state, and derives reliable movement headings from consecutive fixes.
 */
(function (root) {
  'use strict';

  const DistanceCalc = (typeof root !== 'undefined' && root.ArgusDistanceCalculator) ||
    (typeof require !== 'undefined' ? require('../engine/distanceCalculator.js') : null);
  const BearingCalc = (typeof root !== 'undefined' && root.ArgusBearingCalculator) ||
    (typeof require !== 'undefined' ? require('../engine/bearingCalculator.js') : null);

  class LocationFilter {
    constructor(options = {}) {
      this.maxAccuracyMeters = Number.isFinite(options.maxAccuracyMeters) ? options.maxAccuracyMeters : 120;
      this.maxStaleAgeMs = Number.isFinite(options.maxStaleAgeMs) ? options.maxStaleAgeMs : 15000;
      this.minMovementDisplacementMeters = Number.isFinite(options.minMovementDisplacementMeters)
        ? options.minMovementDisplacementMeters : 4;
      this.minReliableSpeedMps = Number.isFinite(options.minReliableSpeedMps) ? options.minReliableSpeedMps : 0.55;
      this.maxJumpSpeedMps = Number.isFinite(options.maxJumpSpeedMps) ? options.maxJumpSpeedMps : 45;
      this.smoothingAlpha = Number.isFinite(options.smoothingAlpha) ? options.smoothingAlpha : 0.45;
      this.allowNullIsland = Boolean(options.allowNullIsland);

      this.reset();
    }

    reset() {
      this._smoothedLat = null;
      this._smoothedLon = null;
      this._lastAcceptedAt = null;
      this._anchorLat = null;
      this._anchorLon = null;
      this._anchorAt = null;
      this._pendingJumpFix = null;
      this._lastMovementHeadingDeg = null;
      this._lastSpeedMps = 0;
      this._isStationary = true;
    }

    process(rawFix, nowMs = Date.now()) {
      if (!rawFix || typeof rawFix !== 'object') {
        return { accepted: false, reason: 'missing_fix' };
      }

      const lat = Number(rawFix.lat !== undefined ? rawFix.lat : rawFix.latitude);
      const lon = Number(rawFix.lon !== undefined ? rawFix.lon : rawFix.longitude);
      const accuracy = Number.isFinite(Number(rawFix.accuracy)) ? Number(rawFix.accuracy) : null;
      const timestamp = Number.isFinite(Number(rawFix.timestamp)) ? Number(rawFix.timestamp) : nowMs;
      const reportedHeading = Number.isFinite(Number(rawFix.heading)) && Number(rawFix.heading) >= 0
        ? Number(rawFix.heading)
        : null;
      const reportedSpeed = Number.isFinite(Number(rawFix.speed)) && Number(rawFix.speed) >= 0
        ? Number(rawFix.speed)
        : null;

      if (!DistanceCalc || !DistanceCalc.isValidCoordinate(lat, lon)) {
        return { accepted: false, reason: 'invalid_coordinates' };
      }

      if (!this.allowNullIsland && Math.abs(lat) < 0.0001 && Math.abs(lon) < 0.0001) {
        return { accepted: false, reason: 'null_island_rejected' };
      }

      if (nowMs - timestamp > this.maxStaleAgeMs) {
        return { accepted: false, reason: 'stale_fix', ageMs: nowMs - timestamp };
      }

      if (accuracy !== null && accuracy > this.maxAccuracyMeters) {
        return { accepted: false, reason: 'low_accuracy', accuracy };
      }

      // First valid fix establishes anchor
      if (this._smoothedLat === null || this._smoothedLon === null) {
        this._smoothedLat = lat;
        this._smoothedLon = lon;
        this._lastAcceptedAt = timestamp;
        this._anchorLat = lat;
        this._anchorLon = lon;
        this._anchorAt = timestamp;
        this._pendingJumpFix = null;
        this._isStationary = !(reportedSpeed !== null && reportedSpeed >= this.minReliableSpeedMps);
        this._lastSpeedMps = reportedSpeed || 0;
        if (reportedHeading !== null && !this._isStationary) {
          this._lastMovementHeadingDeg = reportedHeading;
        }
        return {
          accepted: true,
          fix: {
            lat,
            lon,
            rawLat: lat,
            rawLon: lon,
            accuracy: accuracy !== null ? accuracy : 20,
            timestamp,
            speedMps: this._lastSpeedMps,
            movementHeadingDeg: this._lastMovementHeadingDeg,
            isStationary: this._isStationary,
            isSimulated: Boolean(rawFix.isSimulated),
            isManual: Boolean(rawFix.isManual),
            source: rawFix.source || 'gps'
          }
        };
      }

      const dtSec = Math.max(0.1, (timestamp - this._lastAcceptedAt) / 1000);
      const jumpDist = DistanceCalc.haversineMeters(this._smoothedLat, this._smoothedLon, lat, lon);
      const impliedSpeed = jumpDist / dtSec;

      // Reject single sudden GPS spike unless next fix confirms relocation (e.g. simulator/re-center)
      if (!rawFix.isManual && !rawFix.isSimulated && jumpDist > 60 && impliedSpeed > this.maxJumpSpeedMps) {
        if (this._pendingJumpFix) {
          const confirmDist = DistanceCalc.haversineMeters(
            this._pendingJumpFix.lat,
            this._pendingJumpFix.lon,
            lat,
            lon
          );
          if (confirmDist <= Math.max(50, (accuracy || 20) * 2)) {
            // Re-anchor cleanly to new confirmed position
            this._smoothedLat = lat;
            this._smoothedLon = lon;
            this._anchorLat = lat;
            this._anchorLon = lon;
            this._anchorAt = timestamp;
            this._lastAcceptedAt = timestamp;
            this._pendingJumpFix = null;
            this._lastMovementHeadingDeg = null;
            return {
              accepted: true,
              reanchored: true,
              fix: {
                lat,
                lon,
                rawLat: lat,
                rawLon: lon,
                accuracy: accuracy !== null ? accuracy : 20,
                timestamp,
                speedMps: 0,
                movementHeadingDeg: null,
                isStationary: true,
                isSimulated: false,
                isManual: false,
                source: rawFix.source || 'gps'
              }
            };
          }
        }
        this._pendingJumpFix = { lat, lon, timestamp };
        return { accepted: false, reason: 'location_jump_filtered', impliedSpeed, jumpDist };
      }

      this._pendingJumpFix = null;

      // Manual / simulated jumps snap immediately without lag
      if (rawFix.isManual || rawFix.isSimulated) {
        const deltaManual = DistanceCalc.haversineMeters(this._anchorLat, this._anchorLon, lat, lon);
        if (deltaManual >= this.minMovementDisplacementMeters && BearingCalc) {
          this._lastMovementHeadingDeg = BearingCalc.calculateInitialBearing(this._anchorLat, this._anchorLon, lat, lon);
        }
        this._smoothedLat = lat;
        this._smoothedLon = lon;
        this._anchorLat = lat;
        this._anchorLon = lon;
        this._anchorAt = timestamp;
        this._lastAcceptedAt = timestamp;
        this._lastSpeedMps = reportedSpeed !== null ? reportedSpeed : 0;
        this._isStationary = !(reportedSpeed !== null && reportedSpeed >= this.minReliableSpeedMps) && deltaManual < this.minMovementDisplacementMeters;
        if (reportedHeading !== null) {
          this._lastMovementHeadingDeg = reportedHeading;
        }
        return {
          accepted: true,
          fix: {
            lat,
            lon,
            rawLat: lat,
            rawLon: lon,
            accuracy: accuracy !== null ? accuracy : 15,
            timestamp,
            speedMps: this._lastSpeedMps,
            movementHeadingDeg: this._lastMovementHeadingDeg,
            isStationary: this._isStationary,
            isSimulated: Boolean(rawFix.isSimulated),
            isManual: Boolean(rawFix.isManual),
            source: rawFix.source || (rawFix.isManual ? 'manual' : 'simulated')
          }
        };
      }

      // Check GPS drift vs genuine movement relative to noise-adaptive floor
      const effectiveFloor = Math.max(
        this.minMovementDisplacementMeters,
        accuracy !== null ? accuracy * 0.45 : 4
      );
      const anchorDist = DistanceCalc.haversineMeters(this._anchorLat, this._anchorLon, lat, lon);
      const anchorDt = Math.max(0.25, (timestamp - this._anchorAt) / 1000);

      if (anchorDist < effectiveFloor && (reportedSpeed === null || reportedSpeed < this.minReliableSpeedMps)) {
        // Stationary drift suppression: retain previous smoothed anchor instead of jittering
        this._lastAcceptedAt = timestamp;
        this._isStationary = true;
        this._lastSpeedMps = 0;
        return {
          accepted: true,
          driftSuppressed: true,
          fix: {
            lat: this._smoothedLat,
            lon: this._smoothedLon,
            rawLat: lat,
            rawLon: lon,
            accuracy: accuracy !== null ? accuracy : 20,
            timestamp,
            speedMps: 0,
            movementHeadingDeg: this._lastMovementHeadingDeg,
            isStationary: true,
            isSimulated: false,
            isManual: false,
            source: rawFix.source || 'gps'
          }
        };
      }

      // User has genuinely moved beyond drift floor: update smoothed position & derive heading
      const derivedSpeed = reportedSpeed !== null ? reportedSpeed : (anchorDist / anchorDt);
      if (BearingCalc && anchorDist >= this.minMovementDisplacementMeters) {
        this._lastMovementHeadingDeg = BearingCalc.calculateInitialBearing(
          this._anchorLat,
          this._anchorLon,
          lat,
          lon
        );
      } else if (reportedHeading !== null && derivedSpeed >= this.minReliableSpeedMps) {
        this._lastMovementHeadingDeg = reportedHeading;
      }

      const alpha = this.smoothingAlpha;
      this._smoothedLat = this._smoothedLat + alpha * (lat - this._smoothedLat);
      this._smoothedLon = this._smoothedLon + alpha * (lon - this._smoothedLon);
      this._anchorLat = this._smoothedLat;
      this._anchorLon = this._smoothedLon;
      this._anchorAt = timestamp;
      this._lastAcceptedAt = timestamp;
      this._lastSpeedMps = derivedSpeed;
      this._isStationary = derivedSpeed < this.minReliableSpeedMps;

      return {
        accepted: true,
        driftSuppressed: false,
        fix: {
          lat: this._smoothedLat,
          lon: this._smoothedLon,
          rawLat: lat,
          rawLon: lon,
          accuracy: accuracy !== null ? accuracy : 20,
          timestamp,
          speedMps: derivedSpeed,
          movementHeadingDeg: this._lastMovementHeadingDeg,
          isStationary: this._isStationary,
          isSimulated: false,
          isManual: false,
          source: rawFix.source || 'gps'
        }
      };
    }
  }

  const FilterModule = {
    LocationFilter
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = FilterModule;
  }
  if (typeof root !== 'undefined') {
    root.ArgusLocationFilter = FilterModule;
  }
})(typeof window !== 'undefined' ? window : globalThis);
