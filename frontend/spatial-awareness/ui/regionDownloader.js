/**
 * Offline Spatial Awareness — Region & Dataset Manager UI Helper
 * Builds accessible region installation, storage readout, and local import controls
 * via safe DOM creation APIs (zero unsafe innerHTML for region/file strings).
 */
(function (root) {
  'use strict';

  function formatBytes(bytes) {
    if (!Number.isFinite(bytes) || bytes <= 0) return '0 KB';
    if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }

  class RegionDownloaderUI {
    constructor(options = {}) {
      this.service = options.service || null;
      this.doc = options.document || (typeof document !== 'undefined' ? document : null);
      this.onStatusMessage = typeof options.onStatusMessage === 'function' ? options.onStatusMessage : () => {};
    }

    renderInto(container) {
      if (!container || !this.doc || !this.service) return;
      container.innerHTML = '';

      const dm = this.service.datasetManager;
      const rm = dm && dm.regionManager;
      const snap = this.service.getStatusSnapshot();
      const installedMap = new Map(
        (snap.installedManifests || []).map((m) => [m.regionId, m])
      );
      const updates = rm ? rm.checkForUpdates(snap.installedManifests || []) : [];
      const updateMap = new Map(updates.map((u) => [u.regionId, u]));
      const catalog = rm ? rm.listCatalogRegions() : [];

      const headerRow = this.doc.createElement('div');
      headerRow.className = 'spatial-region-header';
      const storageSummary = this.doc.createElement('span');
      storageSummary.id = 'spatial-storage-summary';
      storageSummary.textContent = `Offline landmarks ready: ${snap.loadedLandmarkCount.toLocaleString()} (${snap.installedManifests.length} region${snap.installedManifests.length === 1 ? '' : 's'})`;
      headerRow.appendChild(storageSummary);
      container.appendChild(headerRow);

      // Local offline package import (Works completely without internet — .json or .json.gz)
      const importRow = this.doc.createElement('div');
      importRow.className = 'spatial-import-row';

      const fileInput = this.doc.createElement('input');
      fileInput.type = 'file';
      fileInput.id = 'spatial-import-file';
      fileInput.accept = '.json,.gz,.json.gz,application/json,application/gzip';
      fileInput.setAttribute('aria-label', 'Import offline regional dataset file');
      fileInput.style.display = 'none';

      const importBtn = this.doc.createElement('button');
      importBtn.type = 'button';
      importBtn.id = 'spatial-import-btn';
      importBtn.className = 'btn-profile-secondary';
      importBtn.textContent = '📂 Import Offline Dataset (.json.gz / .json)';
      importBtn.addEventListener('click', () => fileInput.click());

      fileInput.addEventListener('change', async () => {
        const file = fileInput.files && fileInput.files[0];
        if (!file) return;
        try {
          importBtn.disabled = true;
          this.onStatusMessage(`Importing ${file.name}...`);
          const res = await this.service.importOfflinePackage(file);
          this.onStatusMessage(`Installed ${res.regionId} (${res.landmarkCount} landmarks).`);
          this.renderInto(container);
        } catch (err) {
          this.onStatusMessage(err && err.message ? err.message : 'Dataset import failed.', true);
        } finally {
          importBtn.disabled = false;
          fileInput.value = '';
        }
      });

      importRow.appendChild(fileInput);
      importRow.appendChild(importBtn);
      container.appendChild(importRow);

      // Region catalog & installed region list
      const listEl = this.doc.createElement('div');
      listEl.className = 'spatial-region-list';

      const seenIds = new Set();
      const rows = [];
      for (const c of catalog) {
        seenIds.add(c.regionId);
        rows.push({ catalog: c, installed: installedMap.get(c.regionId) || null });
      }
      for (const inst of snap.installedManifests || []) {
        if (!seenIds.has(inst.regionId)) {
          rows.push({ catalog: inst, installed: inst });
        }
      }

      for (const row of rows) {
        const itemEl = this.doc.createElement('div');
        itemEl.className = 'spatial-region-item';

        const metaEl = this.doc.createElement('div');
        metaEl.className = 'spatial-region-meta';

        const title = this.doc.createElement('div');
        title.className = 'spatial-region-name';
        title.textContent = (row.installed && row.installed.regionName) || row.catalog.regionName || row.catalog.regionId;

        const detail = this.doc.createElement('div');
        detail.className = 'spatial-region-detail';
        if (row.installed) {
          const sizeTxt = formatBytes(row.installed.storedBytes || row.installed.uncompressedSize);
          detail.textContent = `Installed v${row.installed.version} • ${(row.installed.landmarkCount || 0).toLocaleString()} landmarks • ${sizeTxt}`;
        } else if (row.catalog.downloadUrl) {
          detail.textContent = `Available v${row.catalog.version || 'latest'} • ${formatBytes(row.catalog.compressedSize)}`;
        } else {
          detail.textContent = 'Not installed — use local import or configure a regional pack feed';
        }

        metaEl.appendChild(title);
        metaEl.appendChild(detail);

        const actionsEl = this.doc.createElement('div');
        actionsEl.className = 'spatial-region-actions';

        const pendingUpdate = updateMap.get(row.catalog.regionId);
        if (pendingUpdate && row.catalog.downloadUrl) {
          const updBtn = this.doc.createElement('button');
          updBtn.type = 'button';
          updBtn.className = 'btn-review-edit';
          updBtn.textContent = `Update to v${pendingUpdate.availableVersion}`;
          updBtn.addEventListener('click', async () => {
            try {
              updBtn.disabled = true;
              await this.service.downloadRegion(pendingUpdate.remoteManifest);
              this.renderInto(container);
            } catch (e) {
              this.onStatusMessage(e && e.message ? e.message : 'Update failed.', true);
              updBtn.disabled = false;
            }
          });
          actionsEl.appendChild(updBtn);
        } else if (!row.installed && row.catalog.downloadUrl) {
          const dlBtn = this.doc.createElement('button');
          dlBtn.type = 'button';
          dlBtn.className = 'btn-review-edit';
          dlBtn.textContent = 'Download';
          dlBtn.addEventListener('click', async () => {
            try {
              dlBtn.disabled = true;
              await this.service.downloadRegion(row.catalog);
              this.renderInto(container);
            } catch (e) {
              this.onStatusMessage(e && e.message ? e.message : 'Download failed.', true);
              dlBtn.disabled = false;
            }
          });
          actionsEl.appendChild(dlBtn);
        }

        if (row.installed) {
          const remBtn = this.doc.createElement('button');
          remBtn.type = 'button';
          remBtn.className = 'btn-review-edit';
          remBtn.textContent = 'Remove';
          remBtn.setAttribute('aria-label', `Remove ${title.textContent}`);
          remBtn.addEventListener('click', async () => {
            await this.service.removeRegion(row.installed.regionId);
            this.onStatusMessage(`Removed ${row.installed.regionId}.`);
            this.renderInto(container);
          });
          actionsEl.appendChild(remBtn);
        }

        itemEl.appendChild(metaEl);
        itemEl.appendChild(actionsEl);
        listEl.appendChild(itemEl);
      }

      container.appendChild(listEl);

      // Update real storage usage asynchronously when browser StorageManager API is available
      if (dm && typeof dm.getStorageReport === 'function') {
        dm.getStorageReport().then((rep) => {
          if (rep && storageSummary) {
            const used = formatBytes(rep.datasetBytes);
            const quota = rep.quotaBytes ? ` / ${formatBytes(rep.quotaBytes)} browser quota` : '';
            storageSummary.textContent = `Offline landmarks: ${snap.loadedLandmarkCount.toLocaleString()} (${snap.installedManifests.length} regions, ${used}${quota})`;
          }
        }).catch(() => {});
      }
    }
  }

  const DownloaderModule = {
    RegionDownloaderUI,
    formatBytes
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = DownloaderModule;
  }
  if (typeof root !== 'undefined') {
    root.ArgusSpatialRegionDownloaderUI = DownloaderModule;
  }
})(typeof window !== 'undefined' ? window : globalThis);
