/**
 * Offline Spatial Awareness — Dataset Download, Integrity Verification & Atomic Installer
 * Handles:
 * - Gzipped & raw JSON regional package import (files/blobs/URLs)
 * - Decompression size limits (guards against zip-bombs / truncated archives)
 * - SHA-256 verification before committing
 * - Interrupted download resumption/cleanup without corrupting existing offline DB
 * - Multiple installed regions + unused region removal
 */
(function (root) {
  'use strict';

  const SpatialConfig = (typeof root !== 'undefined' && root.ArgusSpatialConfig) ||
    (typeof require !== 'undefined' ? require('../config/spatialConfig.js') : null);
  const RegionMod = (typeof root !== 'undefined' && root.ArgusSpatialRegionManager) ||
    (typeof require !== 'undefined' ? require('./regionManager.js') : null);
  const RepoMod = (typeof root !== 'undefined' && root.ArgusSpatialRepository) ||
    (typeof require !== 'undefined' ? require('./spatialRepository.js') : null);
  const DistanceCalc = (typeof root !== 'undefined' && root.ArgusDistanceCalculator) ||
    (typeof require !== 'undefined' ? require('../engine/distanceCalculator.js') : null);

  async function computeSha256Hex(uint8Bytes) {
    if (typeof process !== 'undefined' && process.versions && process.versions.node) {
      const crypto = require('crypto');
      return crypto.createHash('sha256').update(uint8Bytes).digest('hex').toLowerCase();
    }
    const subtle = typeof crypto !== 'undefined' && crypto.subtle ? crypto.subtle : null;
    if (!subtle) {
      throw new Error('Web Crypto API is unavailable for SHA-256 verification.');
    }
    const digestBuf = await subtle.digest('SHA-256', uint8Bytes);
    return Array.from(new Uint8Array(digestBuf))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('')
      .toLowerCase();
  }

  function isGzipBytes(uint8Bytes) {
    return uint8Bytes && uint8Bytes.length >= 2 && uint8Bytes[0] === 0x1f && uint8Bytes[1] === 0x8b;
  }

  async function decompressWithLimit(uint8Bytes, maxOutputBytes) {
    const cap = Number.isFinite(maxOutputBytes) ? maxOutputBytes : (300 * 1024 * 1024);

    if (!isGzipBytes(uint8Bytes)) {
      if (uint8Bytes.byteLength > cap) {
        throw new Error('Dataset exceeds safe uncompressed size limit.');
      }
      return uint8Bytes;
    }

    if (typeof process !== 'undefined' && process.versions && process.versions.node) {
      const zlib = require('zlib');
      const out = zlib.gunzipSync(uint8Bytes, { maxOutputLength: cap });
      return new Uint8Array(out.buffer, out.byteOffset, out.byteLength);
    }

    if (typeof DecompressionStream !== 'function') {
      throw new Error('Browser DecompressionStream("gzip") is unavailable for compressed packages. Import an uncompressed .json package instead.');
    }

    const ds = new DecompressionStream('gzip');
    const stream = new Blob([uint8Bytes]).stream().pipeThrough(ds);
    const reader = stream.getReader();
    const chunks = [];
    let total = 0;

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > cap) {
        try { await reader.cancel(); } catch (e) {}
        throw new Error('Compressed dataset exceeds maximum allowed decompressed size limit.');
      }
      chunks.push(value);
    }

    const merged = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return merged;
  }

  function decodeUtf8(uint8Bytes) {
    if (typeof TextDecoder === 'function') {
      return new TextDecoder('utf-8', { fatal: true }).decode(uint8Bytes);
    }
    return Buffer.from(uint8Bytes).toString('utf8');
  }

  function validateDatasetPayload(rawObj) {
    if (!rawObj || typeof rawObj !== 'object' || Array.isArray(rawObj)) {
      return { ok: false, error: 'Corrupted or invalid regional dataset object.' };
    }

    const schemaVersion = rawObj.schemaVersion !== undefined ? Number(rawObj.schemaVersion) : 1;
    const expectedSchema = SpatialConfig ? SpatialConfig.DATASET_SCHEMA_VERSION : 1;
    if (!Number.isFinite(schemaVersion) || schemaVersion > expectedSchema || schemaVersion < 1) {
      return { ok: false, error: `Unsupported dataset schema version: ${rawObj.schemaVersion}` };
    }

    const manifestValidation = RegionMod
      ? RegionMod.validateManifest(rawObj.manifest)
      : { ok: true, manifest: rawObj.manifest };
    if (!manifestValidation.ok) {
      return { ok: false, error: manifestValidation.error };
    }

    if (!Array.isArray(rawObj.landmarks)) {
      return { ok: false, error: 'Dataset missing "landmarks" array.' };
    }

    const maxCount = SpatialConfig ? SpatialConfig.STORAGE_LIMITS.maxLandmarksPerRegion : 1500000;
    if (rawObj.landmarks.length > maxCount) {
      return { ok: false, error: 'Dataset landmark count exceeds configured safety limit.' };
    }

    const allowedCats = SpatialConfig ? SpatialConfig.LANDMARK_CATEGORIES : null;
    const validLandmarks = [];
    for (let i = 0; i < rawObj.landmarks.length; i++) {
      const lm = rawObj.landmarks[i];
      if (!lm || typeof lm !== 'object') continue;
      const lat = Number(lm.lat);
      const lon = Number(lm.lon);
      if (DistanceCalc ? !DistanceCalc.isValidCoordinate(lat, lon) : (!Number.isFinite(lat) || !Number.isFinite(lon))) {
        continue;
      }
      const category = String(lm.category || '').trim();
      if (!category || (allowedCats && !Object.prototype.hasOwnProperty.call(allowedCats, category))) {
        continue;
      }
      validLandmarks.push({
        id: String(lm.id || `${manifestValidation.manifest.regionId}:${i}`),
        name: String(lm.name || '').trim(),
        category,
        subcategory: String(lm.subcategory || '').trim(),
        lat,
        lon,
        region_id: manifestValidation.manifest.regionId,
        dataset_version: manifestValidation.manifest.version,
        updated_at: String(lm.updated_at || manifestValidation.manifest.updatedAt || ''),
        point_source: String(lm.point_source || 'representative_point')
      });
    }

    return {
      ok: true,
      manifest: manifestValidation.manifest,
      landmarks: validLandmarks
    };
  }

  class DatasetManager {
    constructor(options = {}) {
      this.repository = options.repository || (RepoMod ? RepoMod.createDefaultRepository(options.repoOptions) : null);
      this.regionManager = options.regionManager || (RegionMod ? new RegionMod.RegionManager(options.regionOptions) : null);
      this.fetchImpl = options.fetchImpl || (typeof fetch === 'function' ? fetch.bind(globalThis) : null);
      this.maxCompressedBytes = (SpatialConfig && SpatialConfig.STORAGE_LIMITS.maxCompressedPackageBytes) || (120 * 1024 * 1024);
      this.maxUncompressedBytes = (SpatialConfig && SpatialConfig.STORAGE_LIMITS.maxUncompressedDatasetBytes) || (300 * 1024 * 1024);
      this._activeDownloads = new Map();
    }

    async fetchManifestCatalog(manifestIndexUrl) {
      if (!manifestIndexUrl || !this.fetchImpl) {
        throw new Error('Cannot fetch catalog: missing URL or Fetch API.');
      }
      const res = await this.fetchImpl(manifestIndexUrl);
      if (!res || !res.ok) {
        throw new Error(`Manifest catalog request failed with status ${res ? res.status : 'unknown'}.`);
      }
      const json = await res.json();
      const list = Array.isArray(json) ? json : (Array.isArray(json && json.regions) ? json.regions : []);
      if (this.regionManager) {
        this.regionManager.registerCatalogEntries(list);
      }
      return list;
    }

    async installFromBytes(uint8Bytes, expectedManifest = null) {
      if (!this.repository) throw new Error('Storage repository unavailable.');
      if (!(uint8Bytes instanceof Uint8Array)) {
        uint8Bytes = new Uint8Array(uint8Bytes);
      }
      if (uint8Bytes.byteLength === 0) {
        throw new Error('Dataset package is empty.');
      }
      if (uint8Bytes.byteLength > this.maxCompressedBytes) {
        throw new Error('Dataset package exceeds maximum compressed size limit.');
      }

      if (expectedManifest && expectedManifest.sha256) {
        const actualSha = await computeSha256Hex(uint8Bytes);
        if (actualSha !== String(expectedManifest.sha256).toLowerCase()) {
          throw new Error(`SHA-256 checksum mismatch for ${expectedManifest.regionId || 'package'}. Existing offline dataset preserved.`);
        }
      }

      const plainBytes = await decompressWithLimit(uint8Bytes, this.maxUncompressedBytes);
      const text = decodeUtf8(plainBytes);
      let parsed;
      try {
        parsed = JSON.parse(text);
      } catch (e) {
        throw new Error('Dataset package contains corrupted JSON.');
      }

      const validated = validateDatasetPayload(parsed);
      if (!validated.ok) {
        throw new Error(validated.error);
      }

      const regionId = validated.manifest.regionId;
      try {
        await this.repository.stageRegion(regionId, {
          manifest: {
            ...validated.manifest,
            compressedSize: validated.manifest.compressedSize || uint8Bytes.byteLength,
            uncompressedSize: plainBytes.byteLength
          },
          landmarks: validated.landmarks,
          storedBytes: plainBytes.byteLength
        });
        await this.repository.commitStagedRegion(regionId);
      } catch (err) {
        try { await this.repository.discardStaging(regionId); } catch (e) {}
        throw err;
      }

      if (this.regionManager) {
        this.regionManager.registerCatalogEntries([validated.manifest]);
      }
      return {
        regionId,
        landmarkCount: validated.landmarks.length,
        manifest: await this.repository.getManifest(regionId)
      };
    }

    async importLocalFile(fileOrBlob) {
      if (!fileOrBlob || typeof fileOrBlob.arrayBuffer !== 'function') {
        throw new Error('Invalid local dataset file.');
      }
      const buf = await fileOrBlob.arrayBuffer();
      return this.installFromBytes(new Uint8Array(buf));
    }

    async downloadAndInstallRegion(manifestInput, options = {}) {
      const mRes = RegionMod ? RegionMod.validateManifest(manifestInput) : { ok: true, manifest: manifestInput };
      if (!mRes.ok) throw new Error(mRes.error);
      const manifest = mRes.manifest;

      if (!manifest.downloadUrl) {
        throw new Error(`No hosted download URL is configured for "${manifest.regionName}". Use local file import or generate packages with tools/osm-dataset-generator.`);
      }
      if (!this.fetchImpl) {
        throw new Error('Network fetch API unavailable.');
      }

      const controller = typeof AbortController === 'function' ? new AbortController() : null;
      this._activeDownloads.set(manifest.regionId, controller);
      const onProgress = typeof options.onProgress === 'function' ? options.onProgress : null;

      try {
        // Check if partial chunks were staged previously for interrupted download recovery check
        const headers = {};
        let existingBytes = null;
        if (options.partialBytes instanceof Uint8Array && options.partialBytes.byteLength > 0) {
          existingBytes = options.partialBytes;
          headers.Range = `bytes=${existingBytes.byteLength}-`;
        }

        const resp = await this.fetchImpl(manifest.downloadUrl, {
          headers,
          signal: controller ? controller.signal : undefined
        });

        if (!resp || (!resp.ok && resp.status !== 206)) {
          throw new Error(`Download failed with HTTP status ${resp ? resp.status : 'unknown'}.`);
        }

        let payloadBytes;
        if (resp.body && typeof resp.body.getReader === 'function') {
          const reader = resp.body.getReader();
          const chunks = (resp.status === 206 && existingBytes) ? [existingBytes] : [];
          let received = (resp.status === 206 && existingBytes) ? existingBytes.byteLength : 0;
          while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            received += value.byteLength;
            if (received > this.maxCompressedBytes) {
              try { await reader.cancel(); } catch (e) {}
              throw new Error('Downloaded archive exceeds size limit.');
            }
            chunks.push(value);
            if (onProgress) {
              onProgress({ receivedBytes: received, totalBytes: manifest.compressedSize || null });
            }
          }
          payloadBytes = new Uint8Array(received);
          let off = 0;
          for (const ch of chunks) {
            payloadBytes.set(ch, off);
            off += ch.byteLength;
          }
        } else {
          const ab = await resp.arrayBuffer();
          const incoming = new Uint8Array(ab);
          if (resp.status === 206 && existingBytes) {
            payloadBytes = new Uint8Array(existingBytes.byteLength + incoming.byteLength);
            payloadBytes.set(existingBytes, 0);
            payloadBytes.set(incoming, existingBytes.byteLength);
          } else {
            payloadBytes = incoming;
          }
        }

        return await this.installFromBytes(payloadBytes, manifest);
      } finally {
        this._activeDownloads.delete(manifest.regionId);
      }
    }

    cancelDownload(regionId) {
      const controller = this._activeDownloads.get(regionId);
      if (controller && typeof controller.abort === 'function') {
        try { controller.abort(); } catch (e) {}
      }
      this._activeDownloads.delete(regionId);
      if (this.repository && typeof this.repository.discardStaging === 'function') {
        this.repository.discardStaging(regionId).catch(() => {});
      }
    }

    async listInstalledRegions() {
      return this.repository ? this.repository.listManifests() : [];
    }

    async removeRegion(regionId) {
      return this.repository ? this.repository.deleteRegion(regionId) : false;
    }

    async getStorageReport() {
      return this.repository ? this.repository.getStorageReport() : null;
    }

    async loadAllInstalledLandmarks() {
      if (!this.repository) return { manifests: [], landmarks: [] };
      const manifests = await this.repository.listManifests();
      const allLandmarks = [];
      for (const m of manifests) {
        const ds = await this.repository.getDataset(m.regionId);
        if (ds && Array.isArray(ds.landmarks)) {
          for (let i = 0; i < ds.landmarks.length; i++) {
            allLandmarks.push(ds.landmarks[i]);
          }
        }
      }
      return { manifests, landmarks: allLandmarks };
    }
  }

  const DatasetModule = {
    computeSha256Hex,
    isGzipBytes,
    decompressWithLimit,
    validateDatasetPayload,
    DatasetManager
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = DatasetModule;
  }
  if (typeof root !== 'undefined') {
    root.ArgusSpatialDatasetManager = DatasetModule;
  }
})(typeof window !== 'undefined' ? window : globalThis);
