/**
 * Offline Spatial Awareness — Region & Manifest Manager
 * Validates regional manifests, supports automatic region detection from coordinates,
 * detects outside-coverage scenarios, and manages multi-region update checks.
 */
(function (root) {
  'use strict';

  const SpatialConfig = (typeof root !== 'undefined' && root.ArgusSpatialConfig) ||
    (typeof require !== 'undefined' ? require('../config/spatialConfig.js') : null);

  /**
   * Built-in catalog describing available regional bounds cleanly without fabricating
   * nonexistent CDN download URLs (`downloadUrl: null` until user configures a feed or imports local package).
   */
  const BUILTIN_REGION_CATALOG = [
    {
      regionId: 'nellore-ap-in',
      regionName: 'Nellore District, Andhra Pradesh, India',
      bounds: { minLat: 13.70, maxLat: 15.10, minLon: 79.35, maxLon: 80.25 },
      version: null,
      compressedSize: null,
      uncompressedSize: null,
      downloadUrl: null,
      sha256: null,
      updatedAt: null,
      attribution: SpatialConfig ? SpatialConfig.OSM_ATTRIBUTION : 'Data © OpenStreetMap contributors (ODbL)'
    },
    {
      regionId: 'andhra-pradesh-in',
      regionName: 'Andhra Pradesh, India',
      bounds: { minLat: 12.60, maxLat: 19.20, minLon: 76.75, maxLon: 84.85 },
      version: null,
      compressedSize: null,
      uncompressedSize: null,
      downloadUrl: null,
      sha256: null,
      updatedAt: null,
      attribution: SpatialConfig ? SpatialConfig.OSM_ATTRIBUTION : 'Data © OpenStreetMap contributors (ODbL)'
    },
    {
      regionId: 'tamil-nadu-in',
      regionName: 'Tamil Nadu, India',
      bounds: { minLat: 8.05, maxLat: 13.60, minLon: 76.20, maxLon: 80.38 },
      version: null,
      compressedSize: null,
      uncompressedSize: null,
      downloadUrl: null,
      sha256: null,
      updatedAt: null,
      attribution: SpatialConfig ? SpatialConfig.OSM_ATTRIBUTION : 'Data © OpenStreetMap contributors (ODbL)'
    },
    {
      regionId: 'telangana-in',
      regionName: 'Telangana, India',
      bounds: { minLat: 15.80, maxLat: 19.95, minLon: 77.20, maxLon: 81.35 },
      version: null,
      compressedSize: null,
      uncompressedSize: null,
      downloadUrl: null,
      sha256: null,
      updatedAt: null,
      attribution: SpatialConfig ? SpatialConfig.OSM_ATTRIBUTION : 'Data © OpenStreetMap contributors (ODbL)'
    },
    {
      regionId: 'karnataka-in',
      regionName: 'Karnataka, India',
      bounds: { minLat: 11.55, maxLat: 18.48, minLon: 74.05, maxLon: 78.60 },
      version: null,
      compressedSize: null,
      uncompressedSize: null,
      downloadUrl: null,
      sha256: null,
      updatedAt: null,
      attribution: SpatialConfig ? SpatialConfig.OSM_ATTRIBUTION : 'Data © OpenStreetMap contributors (ODbL)'
    },
    {
      regionId: 'kerala-in',
      regionName: 'Kerala, India',
      bounds: { minLat: 8.28, maxLat: 12.80, minLon: 74.85, maxLon: 77.42 },
      version: null,
      compressedSize: null,
      uncompressedSize: null,
      downloadUrl: null,
      sha256: null,
      updatedAt: null,
      attribution: SpatialConfig ? SpatialConfig.OSM_ATTRIBUTION : 'Data © OpenStreetMap contributors (ODbL)'
    }
  ];

  function isValidBounds(bounds) {
    if (!bounds || typeof bounds !== 'object') return false;
    const { minLat, maxLat, minLon, maxLon } = bounds;
    if (
      typeof minLat !== 'number' || typeof maxLat !== 'number' ||
      typeof minLon !== 'number' || typeof maxLon !== 'number' ||
      !Number.isFinite(minLat) || !Number.isFinite(maxLat) ||
      !Number.isFinite(minLon) || !Number.isFinite(maxLon)
    ) {
      return false;
    }
    return minLat >= -90 && maxLat <= 90 && minLat <= maxLat &&
      minLon >= -180 && maxLon <= 180 && minLon <= maxLon;
  }

  function validateManifest(manifest) {
    if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
      return { ok: false, error: 'Manifest must be an object.' };
    }
    if (!manifest.regionId || typeof manifest.regionId !== 'string' || !manifest.regionId.trim()) {
      return { ok: false, error: 'Manifest missing regionId.' };
    }
    if (!manifest.regionName || typeof manifest.regionName !== 'string' || !manifest.regionName.trim()) {
      return { ok: false, error: 'Manifest missing regionName.' };
    }
    if (!isValidBounds(manifest.bounds)) {
      return { ok: false, error: 'Manifest has invalid geographic bounds.' };
    }
    if (!manifest.version || (typeof manifest.version !== 'string' && typeof manifest.version !== 'number')) {
      return { ok: false, error: 'Manifest missing dataset version.' };
    }
    if (manifest.downloadUrl !== null && manifest.downloadUrl !== undefined) {
      if (typeof manifest.downloadUrl !== 'string' || !/^(?:https?:\/\/|\.\.?\/|\/(?!\/))/i.test(manifest.downloadUrl)) {
        return { ok: false, error: 'Manifest downloadUrl must use http(s) or a relative path.' };
      }
    }
    if (manifest.sha256 && !/^[a-f0-9]{64}$/i.test(String(manifest.sha256))) {
      return { ok: false, error: 'Manifest sha256 checksum is invalid.' };
    }
    return {
      ok: true,
      manifest: {
        regionId: manifest.regionId.trim(),
        regionName: manifest.regionName.trim(),
        bounds: {
          minLat: Number(manifest.bounds.minLat),
          maxLat: Number(manifest.bounds.maxLat),
          minLon: Number(manifest.bounds.minLon),
          maxLon: Number(manifest.bounds.maxLon)
        },
        version: String(manifest.version).trim(),
        compressedSize: Number.isFinite(Number(manifest.compressedSize)) ? Number(manifest.compressedSize) : null,
        uncompressedSize: Number.isFinite(Number(manifest.uncompressedSize)) ? Number(manifest.uncompressedSize) : null,
        downloadUrl: manifest.downloadUrl || null,
        sha256: manifest.sha256 ? String(manifest.sha256).toLowerCase() : null,
        updatedAt: manifest.updatedAt || new Date().toISOString(),
        attribution: manifest.attribution || (SpatialConfig ? SpatialConfig.OSM_ATTRIBUTION : 'Data © OpenStreetMap contributors (ODbL)')
      }
    };
  }

  function pointInBounds(lat, lon, bounds) {
    if (!isValidBounds(bounds)) return false;
    return lat >= bounds.minLat && lat <= bounds.maxLat &&
      lon >= bounds.minLon && lon <= bounds.maxLon;
  }

  function compareSemverOrStrings(a, b) {
    const partsA = String(a || '').split('.').map((n) => parseInt(n, 10));
    const partsB = String(b || '').split('.').map((n) => parseInt(n, 10));
    if (partsA.some(Number.isNaN) || partsB.some(Number.isNaN)) {
      return String(a).localeCompare(String(b));
    }
    const maxLen = Math.max(partsA.length, partsB.length);
    for (let i = 0; i < maxLen; i++) {
      const va = partsA[i] || 0;
      const vb = partsB[i] || 0;
      if (va !== vb) return va > vb ? 1 : -1;
    }
    return 0;
  }

  class RegionManager {
    constructor(options = {}) {
      this.catalog = new Map();
      const baseCatalog = Array.isArray(options.catalog) ? options.catalog : BUILTIN_REGION_CATALOG;
      for (const entry of baseCatalog) {
        if (entry && entry.regionId) {
          this.catalog.set(entry.regionId, { ...entry });
        }
      }
    }

    registerCatalogEntries(entries = []) {
      if (!Array.isArray(entries)) return 0;
      let added = 0;
      for (const raw of entries) {
        const res = validateManifest(raw);
        if (res.ok) {
          this.catalog.set(res.manifest.regionId, res.manifest);
          added++;
        }
      }
      return added;
    }

    listCatalogRegions() {
      return Array.from(this.catalog.values());
    }

    detectMatchingCatalogRegions(lat, lon) {
      if (typeof lat !== 'number' || typeof lon !== 'number' || !Number.isFinite(lat) || !Number.isFinite(lon)) {
        return [];
      }
      const matches = [];
      for (const reg of this.catalog.values()) {
        if (pointInBounds(lat, lon, reg.bounds)) {
          const area = (reg.bounds.maxLat - reg.bounds.minLat) * (reg.bounds.maxLon - reg.bounds.minLon);
          matches.push({ region: reg, area });
        }
      }
      // Prefer tighter district/city pack first (e.g. Nellore before full Andhra Pradesh)
      matches.sort((a, b) => a.area - b.area);
      return matches.map((m) => m.region);
    }

    detectCoveringInstalledRegions(lat, lon, installedManifests = []) {
      return (installedManifests || []).filter((m) => pointInBounds(lat, lon, m.bounds));
    }

    checkForUpdates(installedManifests = []) {
      const updates = [];
      for (const inst of installedManifests) {
        const remote = this.catalog.get(inst.regionId);
        if (remote && remote.version && compareSemverOrStrings(remote.version, inst.version) > 0) {
          updates.push({
            regionId: inst.regionId,
            installedVersion: inst.version,
            availableVersion: remote.version,
            remoteManifest: remote
          });
        }
      }
      return updates;
    }
  }

  const RegionModule = {
    BUILTIN_REGION_CATALOG,
    isValidBounds,
    validateManifest,
    pointInBounds,
    compareSemverOrStrings,
    RegionManager
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = RegionModule;
  }
  if (typeof root !== 'undefined') {
    root.ArgusSpatialRegionManager = RegionModule;
  }
})(typeof window !== 'undefined' ? window : globalThis);
