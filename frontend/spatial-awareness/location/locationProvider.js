/**
 * Offline Spatial Awareness — Adaptive Location & Sensor Provider
 * Wraps browser Geolocation API, handles permission denial gracefully, supports adaptive intervals,
 * supports external GNSS injection, and offers cleanly isolated manual/developer-simulation modes.
 */
(function (root) {
  'use strict';

  const LocationFilterMod = (typeof root !== 'undefined' && root.ArgusLocationFilter) ||
    (typeof require !== 'undefined' ? require('./locationFilter.js') : null);

  class LocationProvider {
    constructor(options = {}) {
      this.navigatorObj = options.navigatorObj || (typeof navigator !== 'undefined' ? navigator : null);
      this.filter = options.filter || (LocationFilterMod ? new LocationFilterMod.LocationFilter(options.filterOptions) : null);
      this.movingIntervalMs = Number.isFinite(options.movingIntervalMs) ? options.movingIntervalMs : 1500;
      this.stationaryIntervalMs = Number.isFinite(options.stationaryIntervalMs) ? options.stationaryIntervalMs : 6000;

      this._watchId = null;
      this._isWatching = false;
      this._lastDeliveredAt = 0;
      this._lastDeliveredStationary = false;
      this._mode = 'auto'; // 'auto' | 'manual' | 'simulated'
      this._manualCoords = null;
      this._status = {
        gpsSupported: Boolean(this.navigatorObj && this.navigatorObj.geolocation && typeof this.navigatorObj.geolocation.watchPosition === 'function'),
        permissionState: 'prompt', // 'prompt' | 'granted' | 'denied' | 'unavailable'
        mode: 'auto',
        lastError: null,
        lastFixAt: null
      };

      this._onFixCallbacks = new Set();
      this._onErrorCallbacks = new Set();
    }

    getSensorStatus() {
      return { ...this._status };
    }

    onFix(cb) {
      if (typeof cb === 'function') this._onFixCallbacks.add(cb);
      return () => this._onFixCallbacks.delete(cb);
    }

    onError(cb) {
      if (typeof cb === 'function') this._onErrorCallbacks.add(cb);
      return () => this._onErrorCallbacks.delete(cb);
    }

    start() {
      if (this._mode === 'manual' && this._manualCoords) {
        this._emitManual(this._manualCoords.lat, this._manualCoords.lon);
        return true;
      }

      if (this._mode === 'simulated') {
        return true;
      }

      const geo = this.navigatorObj && this.navigatorObj.geolocation;
      if (!geo || typeof geo.watchPosition !== 'function') {
        this._status.gpsSupported = false;
        this._status.permissionState = 'unavailable';
        this._status.lastError = 'GPS hardware or Geolocation API is unavailable on this device.';
        this._emitError({ code: 'GPS_UNAVAILABLE', message: this._status.lastError });
        return false;
      }

      if (this._isWatching && this._watchId !== null) {
        return true;
      }

      try {
        this._watchId = geo.watchPosition(
          (position) => {
            this._status.permissionState = 'granted';
            this._status.lastError = null;
            const coords = position && position.coords ? position.coords : null;
            if (!coords) return;
            this.ingestRawFix({
              lat: coords.latitude,
              lon: coords.longitude,
              accuracy: coords.accuracy,
              heading: coords.heading,
              speed: coords.speed,
              timestamp: position.timestamp || Date.now(),
              source: 'gps',
              isManual: false,
              isSimulated: false
            });
          },
          (err) => {
            const denied = err && (err.code === 1 || String(err.message || '').toLowerCase().includes('denied'));
            const unavailable = err && err.code === 2;
            if (denied) {
              this._status.permissionState = 'denied';
              this._status.lastError = 'Location permission denied. Offline landmark tracking paused; enable permission or set a manual location.';
              this.stop();
              this._emitError({ code: 'PERMISSION_DENIED', message: this._status.lastError });
            } else if (unavailable) {
              this._status.permissionState = 'unavailable';
              this._status.lastError = 'Location currently unavailable from GPS hardware.';
              this._emitError({ code: 'POSITION_UNAVAILABLE', message: this._status.lastError });
            } else {
              this._status.lastError = 'Location fix timed out.';
              this._emitError({ code: 'TIMEOUT', message: this._status.lastError });
            }
          },
          {
            enableHighAccuracy: true,
            maximumAge: 3000,
            timeout: 12000
          }
        );
        this._isWatching = true;
        return true;
      } catch (e) {
        this._status.permissionState = 'unavailable';
        this._status.lastError = e && e.message ? e.message : 'Unable to start GPS watcher.';
        this._emitError({ code: 'GPS_ERROR', message: this._status.lastError });
        return false;
      }
    }

    stop() {
      const geo = this.navigatorObj && this.navigatorObj.geolocation;
      if (this._watchId !== null && geo && typeof geo.clearWatch === 'function') {
        try {
          geo.clearWatch(this._watchId);
        } catch (e) {}
      }
      this._watchId = null;
      this._isWatching = false;
    }

    dispose() {
      this.stop();
      this._onFixCallbacks.clear();
      this._onErrorCallbacks.clear();
      if (this.filter) this.filter.reset();
    }

    setMode(mode) {
      if (mode !== 'auto' && mode !== 'manual' && mode !== 'simulated') return;
      if (mode !== 'auto') {
        this.stop();
      }
      this._mode = mode;
      this._status.mode = mode;
      if (this.filter) this.filter.reset();
    }

    setManualLocation(lat, lon, headingDeg = null) {
      this.setMode('manual');
      this._manualCoords = { lat: Number(lat), lon: Number(lon) };
      return this._emitManual(lat, lon, headingDeg);
    }

    _emitManual(lat, lon, headingDeg = null) {
      return this.ingestRawFix({
        lat: Number(lat),
        lon: Number(lon),
        accuracy: 15,
        heading: headingDeg,
        speed: 0,
        timestamp: Date.now(),
        source: 'manual',
        isManual: true,
        isSimulated: false
      }, { bypassThrottle: true });
    }

    /**
     * Developer simulation helper — explicitly labeled `isSimulated: true` so simulated
     * coordinates are never misrepresented as real GPS fixes.
     */
    injectSimulatedFix({ lat, lon, accuracy = 10, heading = null, speed = 1.2, timestamp = Date.now() }) {
      this.setMode('simulated');
      return this.ingestRawFix({
        lat: Number(lat),
        lon: Number(lon),
        accuracy,
        heading,
        speed,
        timestamp,
        source: 'simulated',
        isManual: false,
        isSimulated: true
      }, { bypassThrottle: true });
    }

    /**
     * External GNSS / WebSerial receiver fix injection hook.
     */
    injectExternalFix(rawFix) {
      return this.ingestRawFix({
        ...rawFix,
        source: rawFix?.source || 'external_gnss',
        isManual: false,
        isSimulated: false
      }, { bypassThrottle: true });
    }

    ingestRawFix(rawFix, options = {}) {
      const nowMs = Number.isFinite(Number(options.nowMs)) ? Number(options.nowMs) : Date.now();
      const result = this.filter
        ? this.filter.process(rawFix, nowMs)
        : { accepted: true, fix: rawFix };

      if (!result || !result.accepted) {
        return result;
      }

      const fix = result.fix;
      const minInterval = fix.isStationary ? this.stationaryIntervalMs : this.movingIntervalMs;

      if (
        !options.bypassThrottle &&
        this._lastDeliveredAt > 0 &&
        (nowMs - this._lastDeliveredAt) < minInterval &&
        fix.isStationary === this._lastDeliveredStationary
      ) {
        return { accepted: true, throttled: true, fix };
      }

      this._lastDeliveredAt = nowMs;
      this._lastDeliveredStationary = Boolean(fix.isStationary);
      this._status.lastFixAt = nowMs;

      this._onFixCallbacks.forEach((cb) => {
        try { cb(fix, result); } catch (e) {}
      });

      return result;
    }

    _emitError(errObj) {
      this._onErrorCallbacks.forEach((cb) => {
        try { cb(errObj); } catch (e) {}
      });
    }
  }

  const LocationModule = {
    LocationProvider
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = LocationModule;
  }
  if (typeof root !== 'undefined') {
    root.ArgusLocationProvider = LocationModule;
  }
})(typeof window !== 'undefined' ? window : globalThis);
