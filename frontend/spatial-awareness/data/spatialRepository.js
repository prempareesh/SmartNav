/**
 * Offline Spatial Awareness — Platform-Adaptive Persistent Storage Repository
 * Uses IndexedDB (with OPFS probe) on Web and OS application data directory on Desktop/Node.
 * Never uses localStorage for large geographical datasets.
 * Guarantees atomic stage -> validate -> swap writes so failed/interrupted updates never corrupt data.
 */
(function (root) {
  'use strict';

  const DB_NAME = 'argus_spatial_offline_v1';
  const DB_VERSION = 1;
  const STORES = {
    MANIFESTS: 'manifests',
    DATASETS: 'datasets',
    STAGING: 'staging'
  };

  function getDesktopAppDataDir() {
    if (typeof process === 'undefined' || !process.versions || !process.versions.node) {
      return null;
    }
    const os = require('os');
    const path = require('path');
    const home = os.homedir();
    if (process.platform === 'darwin') {
      return path.join(home, 'Library', 'Application Support', 'SmartNav', 'spatial-datasets');
    }
    if (process.platform === 'win32') {
      return path.join(process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), 'SmartNav', 'spatial-datasets');
    }
    return path.join(process.env.XDG_DATA_HOME || path.join(home, '.local', 'share'), 'SmartNav', 'spatial-datasets');
  }

  /**
   * Browser IndexedDB + optional OPFS persistence driver.
   */
  class BrowserSpatialRepository {
    constructor(options = {}) {
      this.idbFactory = options.indexedDB || (typeof indexedDB !== 'undefined' ? indexedDB : null);
      this.navigatorObj = options.navigatorObj || (typeof navigator !== 'undefined' ? navigator : null);
      this._dbPromise = null;
    }

    isSupported() {
      return Boolean(this.idbFactory && typeof this.idbFactory.open === 'function');
    }

    hasOPFS() {
      return Boolean(this.navigatorObj && this.navigatorObj.storage && typeof this.navigatorObj.storage.getDirectory === 'function');
    }

    async _openDb() {
      if (!this.isSupported()) {
        throw new Error('IndexedDB is unavailable in this browser environment.');
      }
      if (this._dbPromise) return this._dbPromise;

      this._dbPromise = new Promise((resolve, reject) => {
        const req = this.idbFactory.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(STORES.MANIFESTS)) {
            db.createObjectStore(STORES.MANIFESTS, { keyPath: 'regionId' });
          }
          if (!db.objectStoreNames.contains(STORES.DATASETS)) {
            db.createObjectStore(STORES.DATASETS, { keyPath: 'regionId' });
          }
          if (!db.objectStoreNames.contains(STORES.STAGING)) {
            db.createObjectStore(STORES.STAGING, { keyPath: 'regionId' });
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => {
          this._dbPromise = null;
          reject(req.error || new Error('Failed to open offline spatial database.'));
        };
      });
      return this._dbPromise;
    }

    async _tx(storeName, mode, runner) {
      const db = await this._openDb();
      return new Promise((resolve, reject) => {
        const tx = db.transaction(storeName, mode);
        const store = tx.objectStore(storeName);
        let idbReq;
        try {
          idbReq = runner(store);
        } catch (e) {
          reject(e);
          return;
        }
        tx.oncomplete = () => resolve(idbReq && ('result' in idbReq) ? idbReq.result : idbReq);
        tx.onerror = () => reject(tx.error || new Error('IndexedDB transaction error.'));
        tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted.'));
      });
    }

    async stageRegion(regionId, payload) {
      return this._tx(STORES.STAGING, 'readwrite', (s) => s.put({ regionId, ...payload, stagedAt: Date.now() }));
    }

    async getStagedRegion(regionId) {
      return this._tx(STORES.STAGING, 'readonly', (s) => s.get(regionId));
    }

    async commitStagedRegion(regionId) {
      const staged = await this.getStagedRegion(regionId);
      if (!staged || !staged.manifest || !Array.isArray(staged.landmarks)) {
        throw new Error(`No valid staged dataset found for region ${regionId}.`);
      }

      const db = await this._openDb();
      await new Promise((resolve, reject) => {
        const tx = db.transaction([STORES.MANIFESTS, STORES.DATASETS, STORES.STAGING], 'readwrite');
        tx.objectStore(STORES.MANIFESTS).put({
          ...staged.manifest,
          regionId,
          storedBytes: staged.storedBytes || 0,
          landmarkCount: staged.landmarks.length,
          installedAt: new Date().toISOString()
        });
        tx.objectStore(STORES.DATASETS).put({
          regionId,
          landmarks: staged.landmarks
        });
        tx.objectStore(STORES.STAGING).delete(regionId);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error || new Error('Atomic region commit failed.'));
        tx.onabort = () => reject(tx.error || new Error('Atomic region commit aborted.'));
      });

      return true;
    }

    async discardStaging(regionId) {
      return this._tx(STORES.STAGING, 'readwrite', (s) => s.delete(regionId));
    }

    async getManifest(regionId) {
      return this._tx(STORES.MANIFESTS, 'readonly', (s) => s.get(regionId));
    }

    async listManifests() {
      const all = await this._tx(STORES.MANIFESTS, 'readonly', (s) => s.getAll());
      return Array.isArray(all) ? all : [];
    }

    async getDataset(regionId) {
      return this._tx(STORES.DATASETS, 'readonly', (s) => s.get(regionId));
    }

    async deleteRegion(regionId) {
      const db = await this._openDb();
      return new Promise((resolve, reject) => {
        const tx = db.transaction([STORES.MANIFESTS, STORES.DATASETS, STORES.STAGING], 'readwrite');
        tx.objectStore(STORES.MANIFESTS).delete(regionId);
        tx.objectStore(STORES.DATASETS).delete(regionId);
        tx.objectStore(STORES.STAGING).delete(regionId);
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => reject(tx.error || new Error('Failed to delete region.'));
      });
    }

    async getStorageReport() {
      const manifests = await this.listManifests();
      const datasetBytes = manifests.reduce((sum, m) => sum + (Number(m.storedBytes) || Number(m.uncompressedSize) || 0), 0);
      let quotaBytes = null;
      let usageBytes = null;
      let persisted = null;

      if (this.navigatorObj && this.navigatorObj.storage) {
        if (typeof this.navigatorObj.storage.estimate === 'function') {
          try {
            const est = await this.navigatorObj.storage.estimate();
            quotaBytes = est && typeof est.quota === 'number' ? est.quota : null;
            usageBytes = est && typeof est.usage === 'number' ? est.usage : null;
          } catch (e) {}
        }
        if (typeof this.navigatorObj.storage.persisted === 'function') {
          try {
            persisted = await this.navigatorObj.storage.persisted();
          } catch (e) {}
        }
      }

      return {
        backend: 'indexeddb',
        opfsSupported: this.hasOPFS(),
        regionCount: manifests.length,
        datasetBytes,
        usageBytes,
        quotaBytes,
        persisted
      };
    }

    async close() {
      if (this._dbPromise) {
        try {
          const db = await this._dbPromise;
          if (db && typeof db.close === 'function') db.close();
        } catch (e) {}
        this._dbPromise = null;
      }
    }
  }

  /**
   * Desktop / Node FileSystem Repository saving datasets cleanly under the OS app-data folder
   * (never inside Git source unless explicitly configured via custom baseDir for tests).
   */
  class NodeSpatialRepository {
    constructor(options = {}) {
      this.fs = require('fs');
      this.path = require('path');
      this.baseDir = options.baseDir || getDesktopAppDataDir();
      this.stagingDir = this.path.join(this.baseDir, '.staging');
    }

    _ensureDirs() {
      this.fs.mkdirSync(this.baseDir, { recursive: true });
      this.fs.mkdirSync(this.stagingDir, { recursive: true });
    }

    _safeId(regionId) {
      return String(regionId || '').replace(/[^a-zA-Z0-9._-]/g, '_');
    }

    async stageRegion(regionId, payload) {
      this._ensureDirs();
      const safe = this._safeId(regionId);
      const tmpPath = this.path.join(this.stagingDir, `${safe}.json.tmp`);
      const stagePath = this.path.join(this.stagingDir, `${safe}.json`);
      const data = JSON.stringify({ regionId, ...payload, stagedAt: Date.now() });
      this.fs.writeFileSync(tmpPath, data, 'utf8');
      this.fs.renameSync(tmpPath, stagePath);
      return true;
    }

    async getStagedRegion(regionId) {
      const safe = this._safeId(regionId);
      const stagePath = this.path.join(this.stagingDir, `${safe}.json`);
      if (!this.fs.existsSync(stagePath)) return null;
      try {
        return JSON.parse(this.fs.readFileSync(stagePath, 'utf8'));
      } catch (e) {
        return null;
      }
    }

    async commitStagedRegion(regionId) {
      this._ensureDirs();
      const safe = this._safeId(regionId);
      const staged = await this.getStagedRegion(regionId);
      if (!staged || !staged.manifest || !Array.isArray(staged.landmarks)) {
        throw new Error(`No valid staged dataset found for region ${regionId}.`);
      }

      const targetData = this.path.join(this.baseDir, `${safe}.landmarks.json`);
      const tmpData = this.path.join(this.baseDir, `${safe}.landmarks.json.tmp`);
      const targetMeta = this.path.join(this.baseDir, `${safe}.manifest.json`);
      const tmpMeta = this.path.join(this.baseDir, `${safe}.manifest.json.tmp`);

      const dataStr = JSON.stringify({ regionId, landmarks: staged.landmarks });
      const storedBytes = Buffer.byteLength(dataStr, 'utf8');
      const metaObj = {
        ...staged.manifest,
        regionId,
        storedBytes,
        landmarkCount: staged.landmarks.length,
        installedAt: new Date().toISOString()
      };

      this.fs.writeFileSync(tmpData, dataStr, 'utf8');
      this.fs.renameSync(tmpData, targetData);
      this.fs.writeFileSync(tmpMeta, JSON.stringify(metaObj, null, 2), 'utf8');
      this.fs.renameSync(tmpMeta, targetMeta);

      await this.discardStaging(regionId);
      return true;
    }

    async discardStaging(regionId) {
      const safe = this._safeId(regionId);
      for (const p of [
        this.path.join(this.stagingDir, `${safe}.json`),
        this.path.join(this.stagingDir, `${safe}.json.tmp`)
      ]) {
        if (this.fs.existsSync(p)) {
          try { this.fs.unlinkSync(p); } catch (e) {}
        }
      }
    }

    async getManifest(regionId) {
      const safe = this._safeId(regionId);
      const p = this.path.join(this.baseDir, `${safe}.manifest.json`);
      if (!this.fs.existsSync(p)) return null;
      try {
        return JSON.parse(this.fs.readFileSync(p, 'utf8'));
      } catch (e) {
        return null;
      }
    }

    async listManifests() {
      if (!this.fs.existsSync(this.baseDir)) return [];
      const files = this.fs.readdirSync(this.baseDir).filter((f) => f.endsWith('.manifest.json'));
      const out = [];
      for (const f of files) {
        try {
          out.push(JSON.parse(this.fs.readFileSync(this.path.join(this.baseDir, f), 'utf8')));
        } catch (e) {}
      }
      return out;
    }

    async getDataset(regionId) {
      const safe = this._safeId(regionId);
      const p = this.path.join(this.baseDir, `${safe}.landmarks.json`);
      if (!this.fs.existsSync(p)) return null;
      try {
        return JSON.parse(this.fs.readFileSync(p, 'utf8'));
      } catch (e) {
        return null;
      }
    }

    async deleteRegion(regionId) {
      const safe = this._safeId(regionId);
      for (const p of [
        this.path.join(this.baseDir, `${safe}.manifest.json`),
        this.path.join(this.baseDir, `${safe}.landmarks.json`),
        this.path.join(this.baseDir, `${safe}.sqlite`)
      ]) {
        if (this.fs.existsSync(p)) {
          try { this.fs.unlinkSync(p); } catch (e) {}
        }
      }
      await this.discardStaging(regionId);
      return true;
    }

    async getStorageReport() {
      const manifests = await this.listManifests();
      const datasetBytes = manifests.reduce((s, m) => s + (Number(m.storedBytes) || 0), 0);
      return {
        backend: 'desktop_fs',
        baseDir: this.baseDir,
        opfsSupported: false,
        regionCount: manifests.length,
        datasetBytes,
        usageBytes: datasetBytes,
        quotaBytes: null,
        persisted: true
      };
    }

    async close() {}
  }

  /**
   * In-memory repository for unit tests or restricted private browsing without IndexedDB.
   */
  class MemorySpatialRepository {
    constructor() {
      this._manifests = new Map();
      this._datasets = new Map();
      this._staging = new Map();
    }

    async stageRegion(regionId, payload) {
      this._staging.set(regionId, { regionId, ...payload, stagedAt: Date.now() });
      return true;
    }

    async getStagedRegion(regionId) {
      return this._staging.get(regionId) || null;
    }

    async commitStagedRegion(regionId) {
      const staged = this._staging.get(regionId);
      if (!staged || !staged.manifest || !Array.isArray(staged.landmarks)) {
        throw new Error(`No valid staged dataset found for region ${regionId}.`);
      }
      this._manifests.set(regionId, {
        ...staged.manifest,
        regionId,
        storedBytes: staged.storedBytes || 0,
        landmarkCount: staged.landmarks.length,
        installedAt: new Date().toISOString()
      });
      this._datasets.set(regionId, { regionId, landmarks: staged.landmarks });
      this._staging.delete(regionId);
      return true;
    }

    async discardStaging(regionId) {
      this._staging.delete(regionId);
    }

    async getManifest(regionId) {
      return this._manifests.get(regionId) || null;
    }

    async listManifests() {
      return Array.from(this._manifests.values());
    }

    async getDataset(regionId) {
      return this._datasets.get(regionId) || null;
    }

    async deleteRegion(regionId) {
      this._manifests.delete(regionId);
      this._datasets.delete(regionId);
      this._staging.delete(regionId);
      return true;
    }

    async getStorageReport() {
      const manifests = await this.listManifests();
      const datasetBytes = manifests.reduce((s, m) => s + (Number(m.storedBytes) || 0), 0);
      return {
        backend: 'memory',
        opfsSupported: false,
        regionCount: manifests.length,
        datasetBytes,
        usageBytes: datasetBytes,
        quotaBytes: null,
        persisted: false
      };
    }

    async close() {}
  }

  function createDefaultRepository(options = {}) {
    if (options.customRepo) return options.customRepo;
    const browserRepo = new BrowserSpatialRepository(options);
    if (browserRepo.isSupported()) {
      return browserRepo;
    }
    if (typeof process !== 'undefined' && process.versions && process.versions.node && !options.memoryOnly) {
      return new NodeSpatialRepository(options);
    }
    return new MemorySpatialRepository();
  }

  const RepoModule = {
    DB_NAME,
    DB_VERSION,
    STORES,
    getDesktopAppDataDir,
    BrowserSpatialRepository,
    NodeSpatialRepository,
    MemorySpatialRepository,
    createDefaultRepository
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = RepoModule;
  }
  if (typeof root !== 'undefined') {
    root.ArgusSpatialRepository = RepoModule;
  }
})(typeof window !== 'undefined' ? window : globalThis);
