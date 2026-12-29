/**
 * Offline Spatial Awareness — Minimal Accessible Settings UI
 * Injects a collapsible "Offline Spatial Awareness" section inside SmartNav's existing
 * Settings/Profile dialog (#argus-profile-card) without adding extra popups or redesigning UI.
 * Injects ZERO DOM nodes when `featureFlagEnabled` is disabled.
 */
(function (root) {
  'use strict';

  const SpatialConfig = (typeof root !== 'undefined' && root.ArgusSpatialConfig) ||
    (typeof require !== 'undefined' ? require('../config/spatialConfig.js') : null);
  const RegionDownloaderMod = (typeof root !== 'undefined' && root.ArgusSpatialRegionDownloaderUI) ||
    (typeof require !== 'undefined' ? require('./regionDownloader.js') : null);

  class SpatialSettingsUI {
    constructor(options = {}) {
      this.service = options.service || null;
      this.doc = options.document || (typeof document !== 'undefined' ? document : null);
      this.regionDownloader = options.regionDownloader || (RegionDownloaderMod
        ? new RegionDownloaderMod.RegionDownloaderUI({
            service: this.service,
            document: this.doc,
            onStatusMessage: (msg, isErr) => this._setStatusMessage(msg, isErr)
          })
        : null);
      this._container = null;
      this._regionsContainer = null;
      this._sensorBox = null;
      this._feedbackBox = null;
      this._unsubState = null;
    }

    mount(targetParent = null) {
      if (!this.doc || !this.service || !this.service.featureFlagEnabled) {
        return false;
      }

      const host = targetParent || this.doc.getElementById('argus-profile-card');
      if (!host) return false;
      if (this.doc.getElementById('spatial-settings-section')) {
        return true;
      }

      const snap = this.service.getStatusSnapshot();
      const details = this.doc.createElement('details');
      details.id = 'spatial-settings-section';
      details.className = 'spatial-settings-details';
      details.setAttribute('aria-label', 'Offline Spatial Awareness Settings');

      const summary = this.doc.createElement('summary');
      summary.className = 'spatial-settings-summary';
      const titleSpan = this.doc.createElement('span');
      titleSpan.textContent = '🧭 Offline Spatial Awareness (Landmarks)';
      const badge = this.doc.createElement('span');
      badge.id = 'spatial-status-badge';
      badge.className = 'spatial-badge';
      badge.textContent = snap.enabled ? 'ACTIVE' : 'OFF';
      summary.appendChild(titleSpan);
      summary.appendChild(badge);
      details.appendChild(summary);

      const body = this.doc.createElement('div');
      body.className = 'spatial-settings-body';

      // 1. Enable/disable toggle
      body.appendChild(this._buildCheckboxRow(
        'spatial-toggle-enabled',
        'Enable offline landmark awareness',
        snap.enabled,
        async (checked) => {
          await this.service.updateSettings({ enabled: checked });
        }
      ));

      // 2. Voice announcements toggle
      body.appendChild(this._buildCheckboxRow(
        'spatial-toggle-voice',
        'Enable voice landmark announcements',
        snap.voiceEnabled,
        (checked) => {
          this.service.updateSettings({ voiceEnabled: checked });
        }
      ));

      // 3. Announcement radius selector
      const radRow = this.doc.createElement('div');
      radRow.className = 'spatial-toggle-row';
      const radLabel = this.doc.createElement('label');
      radLabel.setAttribute('for', 'spatial-radius-select');
      radLabel.textContent = 'Announcement radius';
      const radSelect = this.doc.createElement('select');
      radSelect.id = 'spatial-radius-select';
      radSelect.className = 'manual-input';
      radSelect.style.width = 'auto';
      for (const meters of [25, 50, 100, 200, 300, 500]) {
        const opt = this.doc.createElement('option');
        opt.value = String(meters);
        opt.textContent = `${meters} metres`;
        if (snap.maxRadiusMeters === meters) opt.selected = true;
        radSelect.appendChild(opt);
      }
      radSelect.addEventListener('change', () => {
        this.service.updateSettings({ maxRadiusMeters: Number(radSelect.value) });
      });
      radRow.appendChild(radLabel);
      radRow.appendChild(radSelect);
      body.appendChild(radRow);

      // 4. Landmark categories grid
      const catHeading = this.doc.createElement('div');
      catHeading.style.fontWeight = '600';
      catHeading.textContent = 'Landmark categories';
      body.appendChild(catHeading);

      const catGrid = this.doc.createElement('div');
      catGrid.className = 'spatial-categories-grid';
      const enabledSet = new Set(snap.enabledCategories || []);
      const categories = (SpatialConfig && SpatialConfig.LANDMARK_CATEGORIES) || {};
      for (const catKey of Object.keys(categories)) {
        const cat = categories[catKey];
        const lbl = this.doc.createElement('label');
        lbl.className = 'spatial-cat-label';
        const cb = this.doc.createElement('input');
        cb.type = 'checkbox';
        cb.value = cat.id;
        cb.checked = enabledSet.has(cat.id);
        cb.addEventListener('change', () => {
          const cur = new Set(this.service.settings.enabledCategories || []);
          if (cb.checked) cur.add(cat.id);
          else cur.delete(cat.id);
          this.service.updateSettings({ enabledCategories: Array.from(cur) });
        });
        const span = this.doc.createElement('span');
        span.textContent = (cat.labels && cat.labels.en) || cat.id;
        lbl.appendChild(cb);
        lbl.appendChild(span);
        catGrid.appendChild(lbl);
      }
      body.appendChild(catGrid);

      // 5. Sensor & offline data status box + active navigation stop control
      this._sensorBox = this.doc.createElement('div');
      this._sensorBox.id = 'spatial-sensor-status';
      this._sensorBox.className = 'spatial-status-box';
      body.appendChild(this._sensorBox);

      this._stopNavBtn = this.doc.createElement('button');
      this._stopNavBtn.type = 'button';
      this._stopNavBtn.id = 'spatial-btn-stop-nav';
      this._stopNavBtn.className = 'btn-profile-secondary';
      this._stopNavBtn.style.display = 'none';
      this._stopNavBtn.textContent = '⏹ Stop Active Voice Navigation';
      this._stopNavBtn.addEventListener('click', () => {
        if (this.service && typeof this.service.stopNavigation === 'function') {
          const res = this.service.stopNavigation();
          this._setStatusMessage(res.spokenText || 'Navigation stopped.');
        }
      });
      body.appendChild(this._stopNavBtn);

      // 6. Regional dataset management
      this._regionsContainer = this.doc.createElement('div');
      this._regionsContainer.id = 'spatial-regions-container';
      body.appendChild(this._regionsContainer);

      // 7. Manual / Developer Simulation fallback for laptops without GPS
      const simDetails = this.doc.createElement('details');
      simDetails.className = 'spatial-status-box';
      const simSum = this.doc.createElement('summary');
      simSum.style.cursor = 'pointer';
      simSum.style.fontWeight = '600';
      simSum.textContent = 'Manual Location / Developer Simulation (for devices without GPS)';
      simDetails.appendChild(simSum);

      const grid = this.doc.createElement('div');
      grid.className = 'spatial-manual-grid';
      grid.style.marginTop = '8px';

      const latIn = this.doc.createElement('input');
      latIn.type = 'number';
      latIn.step = '0.0001';
      latIn.id = 'spatial-manual-lat';
      latIn.className = 'manual-input';
      latIn.placeholder = 'Latitude (e.g. 14.4426)';
      latIn.setAttribute('aria-label', 'Manual Latitude');

      const lonIn = this.doc.createElement('input');
      lonIn.type = 'number';
      lonIn.step = '0.0001';
      lonIn.id = 'spatial-manual-lon';
      lonIn.className = 'manual-input';
      lonIn.placeholder = 'Longitude (e.g. 79.9865)';
      lonIn.setAttribute('aria-label', 'Manual Longitude');

      grid.appendChild(latIn);
      grid.appendChild(lonIn);
      simDetails.appendChild(grid);

      const btnRow = this.doc.createElement('div');
      btnRow.style.display = 'flex';
      btnRow.style.gap = '8px';
      btnRow.style.marginTop = '8px';

      const setManualBtn = this.doc.createElement('button');
      setManualBtn.type = 'button';
      setManualBtn.id = 'spatial-btn-set-manual';
      setManualBtn.className = 'btn-review-edit';
      setManualBtn.textContent = 'Apply Manual Coordinates';
      setManualBtn.addEventListener('click', () => {
        const lat = parseFloat(latIn.value);
        const lon = parseFloat(lonIn.value);
        if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
          this._setStatusMessage('Enter valid decimal latitude and longitude.', true);
          return;
        }
        this.service.setManualLocation(lat, lon);
        this._setStatusMessage(`Manual coordinates applied (${lat.toFixed(4)}, ${lon.toFixed(4)}).`);
      });

      const resetAutoBtn = this.doc.createElement('button');
      resetAutoBtn.type = 'button';
      resetAutoBtn.className = 'btn-review-edit';
      resetAutoBtn.textContent = 'Use Live GPS';
      resetAutoBtn.addEventListener('click', () => {
        this.service.updateSettings({ locationMode: 'auto' });
        if (this.service.locationProvider) {
          this.service.locationProvider.setMode('auto');
          if (this.service.settings.enabled) this.service.locationProvider.start();
        }
        this._setStatusMessage('Switched back to live device GPS mode.');
      });

      btnRow.appendChild(setManualBtn);
      btnRow.appendChild(resetAutoBtn);
      simDetails.appendChild(btnRow);
      body.appendChild(simDetails);

      // 8. Live feedback + attribution
      this._feedbackBox = this.doc.createElement('div');
      this._feedbackBox.id = 'spatial-feedback-msg';
      this._feedbackBox.className = 'spatial-status-box';
      this._feedbackBox.style.display = 'none';
      this._feedbackBox.setAttribute('role', 'status');
      this._feedbackBox.setAttribute('aria-live', 'polite');
      body.appendChild(this._feedbackBox);

      const attr = this.doc.createElement('div');
      attr.className = 'spatial-attribution';
      attr.textContent = SpatialConfig ? SpatialConfig.OSM_ATTRIBUTION : 'Data © OpenStreetMap contributors (ODbL)';
      body.appendChild(attr);

      details.appendChild(body);
      host.appendChild(details);
      this._container = details;

      this._regionsKey = '';
      this._refresh(snap);
      if (this.regionDownloader && this._regionsContainer) {
        this.regionDownloader.renderInto(this._regionsContainer);
        this._regionsKey = this._computeRegionsKey(snap);
      }

      this._unsubState = this.service.onStateChange((nextSnap) => {
        this._refresh(nextSnap);
        const nextKey = this._computeRegionsKey(nextSnap);
        if (nextKey !== this._regionsKey) {
          this._regionsKey = nextKey;
          this.refreshRegions();
        }
      });

      return true;
    }

    _computeRegionsKey(snap) {
      const manifests = (snap && snap.installedManifests) || [];
      return manifests.map((m) => `${m.regionId}:${m.version}:${m.landmarkCount}`).sort().join('|');
    }

    refreshRegions() {
      if (this.regionDownloader && this._regionsContainer) {
        this.regionDownloader.renderInto(this._regionsContainer);
      }
    }

    _buildCheckboxRow(id, labelText, initialChecked, onChange) {
      const row = this.doc.createElement('label');
      row.className = 'spatial-toggle-row';
      row.setAttribute('for', id);
      const span = this.doc.createElement('span');
      span.textContent = labelText;
      const input = this.doc.createElement('input');
      input.type = 'checkbox';
      input.id = id;
      input.checked = Boolean(initialChecked);
      input.addEventListener('change', () => onChange(input.checked));
      row.appendChild(span);
      row.appendChild(input);
      return row;
    }

    _refresh(snap) {
      const badge = this.doc ? this.doc.getElementById('spatial-status-badge') : null;
      if (badge) {
        badge.textContent = snap.enabled ? 'ACTIVE' : 'OFF';
      }
      if (this._sensorBox) {
        const gps = snap.sensorStatus && snap.sensorStatus.gpsSupported ? 'Available' : 'Unavailable';
        const perm = (snap.sensorStatus && snap.sensorStatus.permissionState) || 'prompt';
        const compass = snap.headingStatus && snap.headingStatus.compassAvailable ? 'Supported' : 'Unavailable';
        const covLabel = {
          covered: 'Regional offline data covered',
          outside_region: 'Outside downloaded region coverage',
          no_datasets: 'No offline regional dataset loaded yet',
          unknown: 'Awaiting location fix'
        }[snap.coverageStatus] || snap.coverageStatus;

        const nearestTxt = snap.lastDetections && snap.lastDetections.length > 0
          ? ` | Nearest: ${snap.lastDetections[0].name || snap.lastDetections[0].category} (~${snap.lastDetections[0].roundedDistanceMeters}m ${snap.lastDetections[0].direction})`
          : '';
        const modeTag = snap.lastLocationFix && snap.lastLocationFix.isSimulated
          ? ' | Mode: SIMULATED (not live GPS)'
          : (snap.lastLocationFix && snap.lastLocationFix.isManual ? ' | Mode: Manual Coordinates' : '');

        const activeNav = snap.activeNavigation;
        const navTxt = activeNav
          ? (activeNav.distanceMeters != null
              ? ` | Navigating: ${activeNav.destinationLabel} (~${activeNav.roundedDistanceMeters}m ${activeNav.direction})`
              : ` | Navigating: ${activeNav.destinationLabel} (${activeNav.status})`)
          : '';

        if (this._stopNavBtn) {
          this._stopNavBtn.style.display = activeNav ? 'inline-flex' : 'none';
        }

        this._sensorBox.textContent = `GPS: ${gps} (${perm}) | Compass: ${compass} | Offline Data: ${covLabel}${modeTag}${navTxt}${nearestTxt}`;
      }
    }

    _setStatusMessage(msg, isError = false) {
      if (!this._feedbackBox) return;
      this._feedbackBox.style.display = 'block';
      this._feedbackBox.style.color = isError ? '#DC2626' : '#141210';
      this._feedbackBox.textContent = String(msg || '');
    }

    unmount() {
      if (this._unsubState) {
        try { this._unsubState(); } catch (e) {}
        this._unsubState = null;
      }
      if (this._container && this._container.parentNode) {
        this._container.parentNode.removeChild(this._container);
      }
      this._container = null;
    }
  }

  const SettingsUIModule = {
    SpatialSettingsUI
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = SettingsUIModule;
  }
  if (typeof root !== 'undefined') {
    root.ArgusSpatialSettingsUI = SettingsUIModule;
  }
})(typeof window !== 'undefined' ? window : globalThis);
