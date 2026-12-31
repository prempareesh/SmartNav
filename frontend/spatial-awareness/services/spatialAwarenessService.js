/**
 * Offline Spatial Awareness — Main Service Orchestrator
 * Features:
 * - Independently disableable via feature flag (`featureFlagEnabled`) and user toggle (`enabled`)
 * - Zero network requests during offline spatial sensing when regional datasets are installed
 * - Offloads R-Tree spatial indexing & candidate evaluation to Web Worker when available,
 *   with seamless async microtask fallback in headless/Node/restricted environments
 * - Clean resource lifecycle (`init`, `enable`, `disable`, `dispose`)
 */
(function (root) {
  'use strict';

  const SpatialConfig = (typeof root !== 'undefined' && root.ArgusSpatialConfig) ||
    (typeof require !== 'undefined' ? require('../config/spatialConfig.js') : null);
  const DistanceCalc = (typeof root !== 'undefined' && root.ArgusDistanceCalculator) ||
    (typeof require !== 'undefined' ? require('../engine/distanceCalculator.js') : null);
  const BearingCalc = (typeof root !== 'undefined' && root.ArgusBearingCalculator) ||
    (typeof require !== 'undefined' ? require('../engine/bearingCalculator.js') : null);
  const SpatialSearch = (typeof root !== 'undefined' && root.ArgusSpatialSearch) ||
    (typeof require !== 'undefined' ? require('../engine/spatialSearch.js') : null);
  const LandmarkDetectorMod = (typeof root !== 'undefined' && root.ArgusLandmarkDetector) ||
    (typeof require !== 'undefined' ? require('../engine/landmarkDetector.js') : null);
  const LocationProviderMod = (typeof root !== 'undefined' && root.ArgusLocationProvider) ||
    (typeof require !== 'undefined' ? require('../location/locationProvider.js') : null);
  const HeadingProviderMod = (typeof root !== 'undefined' && root.ArgusHeadingProvider) ||
    (typeof require !== 'undefined' ? require('../location/headingProvider.js') : null);
  const DatasetManagerMod = (typeof root !== 'undefined' && root.ArgusSpatialDatasetManager) ||
    (typeof require !== 'undefined' ? require('../data/datasetManager.js') : null);
  const AnnouncementMod = (typeof root !== 'undefined' && root.ArgusSpatialAnnouncementManager) ||
    (typeof require !== 'undefined' ? require('../audio/announcementManager.js') : null);

  class SpatialAwarenessService {
    constructor(options = {}) {
      this.storage = options.storage !== undefined
        ? options.storage
        : (typeof window !== 'undefined' ? window.localStorage : null);
      this.settings = options.settings || (SpatialConfig ? SpatialConfig.loadSettings(this.storage) : {});
      this.featureFlagEnabled = options.featureFlagEnabled !== undefined
        ? Boolean(options.featureFlagEnabled)
        : (this.settings.featureFlagEnabled !== false);

      this.datasetManager = options.datasetManager || (DatasetManagerMod ? new DatasetManagerMod.DatasetManager(options.datasetOptions) : null);
      this.locationProvider = options.locationProvider || (LocationProviderMod ? new LocationProviderMod.LocationProvider(options.locationOptions) : null);
      this.headingProvider = options.headingProvider || (HeadingProviderMod ? new HeadingProviderMod.HeadingProvider(options.headingOptions) : null);
      this.announcementManager = options.announcementManager || (AnnouncementMod ? new AnnouncementMod.AnnouncementManager(options.audioOptions) : null);

      this._searchEngine = SpatialSearch ? new SpatialSearch.SpatialSearchEngine() : null;
      this._detector = (LandmarkDetectorMod && this._searchEngine)
        ? new LandmarkDetectorMod.LandmarkDetector({ searchEngine: this._searchEngine, config: SpatialConfig })
        : null;

      this._worker = null;
      this._workerUrl = options.workerUrl || null;
      this._useWorker = Boolean(options.useWorker !== false && typeof Worker === 'function' && this._workerUrl);
      this._workerReqId = 0;
      this._pendingWorkerRequests = new Map();

      this._initialized = false;
      this._running = false;
      this._installedManifests = [];
      this._allLandmarks = [];
      this._loadedLandmarkCount = 0;
      this._lastLocationFix = null;
      this._lastDetections = [];
      this._activeNavigation = null;
      this._coverageStatus = 'unknown'; // 'unknown' | 'covered' | 'outside_region' | 'no_datasets'
      this._unsubFix = null;
      this._unsubErr = null;
      this._stateSubscribers = new Set();
      this._detectSeq = 0;
    }

    onStateChange(cb) {
      if (typeof cb === 'function') this._stateSubscribers.add(cb);
      return () => this._stateSubscribers.delete(cb);
    }

    _notifyState() {
      const snap = this.getStatusSnapshot();
      this._stateSubscribers.forEach((cb) => {
        try { cb(snap); } catch (e) {}
      });
    }

    getStatusSnapshot() {
      const sensor = this.locationProvider ? this.locationProvider.getSensorStatus() : {};
      const heading = this.headingProvider ? this.headingProvider.getCurrentHeading(this._lastLocationFix) : { available: false, reliable: false };
      return {
        featureFlagEnabled: this.featureFlagEnabled,
        enabled: Boolean(this.settings.enabled),
        running: this._running,
        voiceEnabled: this.settings.voiceEnabled !== false,
        maxRadiusMeters: this.settings.maxRadiusMeters || 300,
        enabledCategories: [...(this.settings.enabledCategories || [])],
        locationMode: this.settings.locationMode || 'auto',
        installedManifests: [...this._installedManifests],
        loadedLandmarkCount: this._loadedLandmarkCount,
        coverageStatus: this._coverageStatus,
        lastLocationFix: this._lastLocationFix,
        lastDetections: [...this._lastDetections],
        activeNavigation: this._activeNavigation ? { ...this._activeNavigation } : null,
        sensorStatus: sensor,
        headingStatus: heading
      };
    }

    async init() {
      if (!this.featureFlagEnabled) {
        return false;
      }
      if (this._initialized) return true;

      if (this.locationProvider) {
        this._unsubFix = this.locationProvider.onFix((fix) => this._handleLocationFix(fix));
        this._unsubErr = this.locationProvider.onError(() => this._notifyState());
      }

      this._initialized = true;
      await this.reloadInstalledDatasets();

      if (this.settings.enabled) {
        await this.enable();
      } else {
        this._notifyState();
      }
      return true;
    }

    async reloadInstalledDatasets() {
      if (!this.datasetManager) return 0;
      const { manifests, landmarks } = await this.datasetManager.loadAllInstalledLandmarks();
      this._installedManifests = manifests;
      this._allLandmarks = landmarks;
      this._loadedLandmarkCount = landmarks.length;

      if (this._installedManifests.length === 0) {
        this._coverageStatus = 'no_datasets';
      }

      if (this._useWorker) {
        try {
          await this._buildWorkerIndex(landmarks);
          this._notifyState();
          return landmarks.length;
        } catch (e) {
          this._disposeWorker();
        }
      }

      if (this._searchEngine && SpatialSearch) {
        const index = landmarks.length > 0 ? new SpatialSearch.FlatRTreeIndex(landmarks) : null;
        this._searchEngine.setIndex(index);
      }

      if (this._lastLocationFix) {
        this._updateCoverageStatus(this._lastLocationFix.lat, this._lastLocationFix.lon);
      }
      this._notifyState();
      return landmarks.length;
    }

    _ensureWorker() {
      if (this._worker || !this._useWorker) return this._worker;
      try {
        this._worker = new Worker(this._workerUrl);
        this._worker.onmessage = (ev) => {
          const msg = ev && ev.data ? ev.data : {};
          const entry = this._pendingWorkerRequests.get(msg.requestId);
          if (!entry) return;
          this._pendingWorkerRequests.delete(msg.requestId);
          if (msg.type === 'WORKER_ERROR') {
            entry.reject(new Error(msg.error || 'Worker error'));
          } else {
            entry.resolve(msg);
          }
        };
        this._worker.onerror = () => {
          this._disposeWorker();
        };
      } catch (e) {
        this._useWorker = false;
        this._worker = null;
      }
      return this._worker;
    }

    _disposeWorker() {
      if (this._worker) {
        try { this._worker.terminate(); } catch (e) {}
        this._worker = null;
      }
      for (const [, p] of this._pendingWorkerRequests) {
        try { p.reject(new Error('Spatial worker terminated.')); } catch (e) {}
      }
      this._pendingWorkerRequests.clear();
    }

    _sendWorkerMessage(payload) {
      const worker = this._ensureWorker();
      if (!worker) return Promise.reject(new Error('Worker unavailable.'));
      const requestId = ++this._workerReqId;
      return new Promise((resolve, reject) => {
        this._pendingWorkerRequests.set(requestId, { resolve, reject });
        worker.postMessage({ ...payload, requestId });
      });
    }

    async _buildWorkerIndex(landmarks) {
      return this._sendWorkerMessage({ type: 'BUILD_INDEX', landmarks });
    }

    _updateCoverageStatus(lat, lon) {
      if (this._installedManifests.length === 0) {
        this._coverageStatus = 'no_datasets';
        return this._coverageStatus;
      }
      const rm = this.datasetManager && this.datasetManager.regionManager;
      if (rm) {
        const covered = rm.detectCoveringInstalledRegions(lat, lon, this._installedManifests);
        this._coverageStatus = covered.length > 0 ? 'covered' : 'outside_region';
      } else {
        this._coverageStatus = 'covered';
      }
      return this._coverageStatus;
    }

    async enable() {
      if (!this.featureFlagEnabled) return false;
      if (!this._initialized) {
        await this.init();
      }
      this.settings.enabled = true;
      if (SpatialConfig) SpatialConfig.saveSettings({ enabled: true }, this.storage);

      if (this.headingProvider) {
        this.headingProvider.startCompass();
      }
      if (this.locationProvider) {
        this.locationProvider.setMode(this.settings.locationMode || 'auto');
        this.locationProvider.start();
      }
      this._running = true;
      this._notifyState();
      return true;
    }

    disable() {
      this._running = false;
      this.settings.enabled = false;
      if (SpatialConfig) SpatialConfig.saveSettings({ enabled: false }, this.storage);

      if (this.locationProvider) this.locationProvider.stop();
      if (this.headingProvider) this.headingProvider.stopCompass();
      if (this.announcementManager) this.announcementManager.reset();
      this._activeNavigation = null;
      this._lastDetections = [];
      this._notifyState();
    }

    updateSettings(partial = {}) {
      this.settings = {
        ...this.settings,
        ...partial
      };
      if (SpatialConfig) {
        SpatialConfig.saveSettings(this.settings, this.storage);
      }
      if (partial.enabled === true && !this._running) {
        return this.enable();
      }
      if (partial.enabled === false && this._running) {
        this.disable();
        return Promise.resolve(false);
      }
      if (this._lastLocationFix && this._running) {
        this._handleLocationFix(this._lastLocationFix);
      } else {
        this._notifyState();
      }
      return Promise.resolve(true);
    }

    async importOfflinePackage(fileOrBytes) {
      const result = await this.datasetManager.importLocalFile(fileOrBytes);
      await this.reloadInstalledDatasets();
      return result;
    }

    async downloadRegion(manifest) {
      const result = await this.datasetManager.downloadAndInstallRegion(manifest);
      await this.reloadInstalledDatasets();
      return result;
    }

    async removeRegion(regionId) {
      const ok = await this.datasetManager.removeRegion(regionId);
      await this.reloadInstalledDatasets();
      return ok;
    }

    /**
     * Discovers regional packs from a hosted or local `/spatial-datasets/manifest.json` catalog
     * and automatically installs any missing packs into local persistent storage (IndexedDB/FS)
     * without prompting the user to pick files manually.
     */
    async autoProvisionFromCatalog(catalogUrl = './spatial-datasets/manifest.json', autoRegionIds = ['andhra-pradesh-in', 'tamil-nadu-in']) {
      if (!this.featureFlagEnabled || !this.datasetManager) return { provisioned: [] };
      const provisioned = [];
      try {
        const list = await this.datasetManager.fetchManifestCatalog(catalogUrl);
        if (!Array.isArray(list) || list.length === 0) return { provisioned };

        const installed = await this.datasetManager.listInstalledRegions();
        const installedById = new Map(installed.map((m) => [m.regionId, m]));
        const wantIds = Array.isArray(autoRegionIds) && autoRegionIds.length > 0
          ? autoRegionIds
          : list.map((m) => m.regionId);

        for (const regionId of wantIds) {
          const entry = list.find((m) => m.regionId === regionId);
          if (!entry || !entry.downloadUrl) continue;
          const existing = installedById.get(regionId);
          if (existing && existing.version === entry.version && (existing.landmarkCount || 0) > 0) {
            continue;
          }
          await this.datasetManager.downloadAndInstallRegion(entry);
          provisioned.push(regionId);
        }

        if (provisioned.length > 0 || this._loadedLandmarkCount === 0) {
          await this.reloadInstalledDatasets();
        } else {
          this._notifyState();
        }
      } catch (e) {
        // Offline / unhosted static deployment: leave any already-stored IndexedDB regions intact
      }
      return { provisioned };
    }

    _normalizeJoinedPlaceWords(rawQuery) {
      return String(rawQuery || '')
        .toLowerCase()
        .replace(/\brailwaystation\b/g, 'railway station')
        .replace(/\btrainstation\b/g, 'train station')
        .replace(/\bbusstop\b/g, 'bus stop')
        .replace(/\bbusstand\b/g, 'bus stand')
        .replace(/\bbusstation\b/g, 'bus station')
        .replace(/\bpolicestation\b/g, 'police station')
        .replace(/\bfirestation\b/g, 'fire station')
        .replace(/\bmedicalshop\b/g, 'medical shop')
        .replace(/\btrafficsignal\b/g, 'traffic signal')
        .replace(/\bpublictoilet\b/g, 'public toilet')
        .replace(/\bmetrostation\b/g, 'metro station')
        .replace(/\s+/g, ' ')
        .trim();
    }

    _matchQueryCategory(rawQuery) {
      const q = this._normalizeJoinedPlaceWords(rawQuery);
      const map = [
        ['hospital', /\b(hospital|ఆసుపత్రి|अस्पताल)\b/i],
        ['clinic', /\b(clinic|doctor|doctors|క్లినిక్|क्लिनिक)\b/i],
        ['pharmacy', /\b(pharmacy|medical|chemist|medicine shop|మందుల|दवाखाना|मेडिकल)\b/i],
        ['bus_stop', /\b(bus\s*stop|bus\s*stand|bus\s*station|బస్|बस)\b/i],
        ['railway_station', /\b(railway\s*station|train\s*station|రైల్వే|रेलवे)\b/i],
        ['school', /\b(school|పాఠశాల|स्कूल)\b/i],
        ['college_university', /\b(college|university|కళాశాల|कॉलेज|विश्वविद्यालय)\b/i],
        ['police_station', /\b(police|పోలీస్|पुलिस)\b/i],
        ['fire_station', /\b(fire\s*station|అగ్నిమాపక|फायर)\b/i],
        ['bank_atm', /\b(bank|atm|బ్యాంక్|ఏటీఎం|बैंक|एटीएम)\b/i],
        ['pedestrian_crossing', /\b(pedestrian\s*crossing|crosswalk|zebra|క్రాసింగ్|क्रॉसिंग)\b/i],
        ['railway_crossing', /\b(railway\s*crossing|level\s*crossing)\b/i],
        ['traffic_signal', /\b(traffic\s*signal|traffic\s*light|సిగ్నల్|सिग्नल)\b/i],
        ['public_toilet', /\b(toilet|restroom|washroom|మరుగుదొడ్డి|शौचालय)\b/i]
      ];
      for (const [cat, re] of map) {
        if (re.test(q)) return cat;
      }
      return null;
    }

    async _acquireSingleFixIfPossible(timeoutMs = 5000) {
      if (this._lastLocationFix) return this._lastLocationFix;
      const geo = this.locationProvider && this.locationProvider.navigatorObj && this.locationProvider.navigatorObj.geolocation;
      if (!geo || typeof geo.getCurrentPosition !== 'function') return null;

      return new Promise((resolve) => {
        let done = false;
        const finish = (val) => { if (!done) { done = true; resolve(val); } };
        const timer = setTimeout(() => finish(null), timeoutMs);
        try {
          geo.getCurrentPosition(
            (pos) => {
              clearTimeout(timer);
              const c = pos && pos.coords;
              if (!c) return finish(null);
              const res = this.locationProvider.ingestRawFix({
                lat: c.latitude,
                lon: c.longitude,
                accuracy: c.accuracy,
                heading: c.heading,
                speed: c.speed,
                timestamp: pos.timestamp || Date.now(),
                source: 'gps'
              }, { bypassThrottle: true });
              finish(res && res.accepted ? res.fix : null);
            },
            () => { clearTimeout(timer); finish(null); },
            { enableHighAccuracy: true, maximumAge: 10000, timeout: timeoutMs }
          );
        } catch (e) {
          clearTimeout(timer);
          finish(null);
        }
      });
    }

    /**
     * Answers an on-demand offline landmark query using pre-installed regional datasets.
     */
    async answerOfflineLandmarkQuery(rawQuery, options = {}) {
      const lang = (options.language === 'te' || options.language === 'hi') ? options.language : 'en';
      if (this._loadedLandmarkCount === 0 && this.datasetManager) {
        await this.reloadInstalledDatasets();
      }
      if (this._loadedLandmarkCount === 0) {
        return {
          ok: false,
          reason: 'no_datasets',
          message: lang === 'te'
            ? 'ఆఫ్‌లైన్ ప్రాంతీయ డేటాసెట్ ఇంకా లోడ్ కాలేదు.'
            : (lang === 'hi' ? 'ऑफ़लाइन क्षेत्रीय डेटासेट अभी लोड नहीं हुआ है।' : 'Offline regional dataset is not loaded yet.')
        };
      }

      const fix = options.fix || await this._acquireSingleFixIfPossible();
      if (!fix) {
        return {
          ok: false,
          reason: 'location_needed',
          message: lang === 'te'
            ? 'ఆఫ్‌లైన్ ల్యాండ్‌మార్క్‌లు చెప్పడానికి మీ లొకేషన్ అనుమతి లేదా సెట్టింగ్స్‌లో మాన్యువల్ కోఆర్డినేట్స్ అవసరం.'
            : (lang === 'hi' ? 'ऑफ़लाइन लैंडमार्क बताने के लिए कृपया लोकेशन अनुमति दें या सेटिंग्स में निर्देशांक दर्ज करें।' : 'Offline datasets are ready. Please allow GPS access or enter manual coordinates in Settings to look up nearby landmarks.')
        };
      }

      const cov = this._updateCoverageStatus(fix.lat, fix.lon);
      if (cov === 'outside_region') {
        return {
          ok: false,
          reason: 'outside_region',
          message: lang === 'te'
            ? 'మీరు ప్రస్తుతం డౌన్‌లోడ్ చేసిన ప్రాంతం వెలుపల ఉన్నారు.'
            : (lang === 'hi' ? 'आप वर्तमान में डाउनलोड किए गए क्षेत्र से बाहर हैं।' : 'Your location is outside the currently installed regional datasets.')
        };
      }

      const matchedCategory = this._matchQueryCategory(rawQuery);
      const searchCats = matchedCategory ? [matchedCategory] : Object.keys((SpatialConfig && SpatialConfig.LANDMARK_CATEGORIES) || {});
      const radiusMeters = Number.isFinite(options.radiusMeters) ? options.radiusMeters : 2000;
      const headingState = this.headingProvider ? this.headingProvider.getCurrentHeading(fix, fix.timestamp) : { available: false, reliable: false };

      let detections = [];
      if (this._detector) {
        detections = this._detector.detect(fix, headingState, {
          ...this.settings,
          maxRadiusMeters: radiusMeters,
          enabledCategories: searchCats,
          announceBehindMaxMeters: radiusMeters,
          thresholdsMeters: [2000, 1500, 1000, 500, 300, 200, 100, 50, 25]
        });
      }

      if (detections.length === 0) {
        return {
          ok: true,
          detections: [],
          spokenText: lang === 'te'
            ? 'సమీపంలో ఎంచుకున్న ల్యాండ్‌మార్క్‌లు కనిపించలేదు.'
            : (lang === 'hi' ? 'पास में कोई चयनित लैंडमार्क नहीं मिला।' : `No matching offline landmarks found within ${radiusMeters} metres.`)
        };
      }

      const top = detections.slice(0, 2);
      const spokenText = AnnouncementMod
        ? top.map((d) => AnnouncementMod.formatAnnouncementText(d, lang)).join(' ')
        : `${top[0].name || top[0].category} is approximately ${top[0].roundedDistanceMeters} metres away.`;
      return { ok: true, detections, spokenText };
    }

    _parseCompassDirection(rawQuery) {
      const q = String(rawQuery || '').toLowerCase().trim();
      const entries = [
        ['northeast', 45, /\b(north[\s-]?east|ఈశాన్యం|उत्तर[\s-]?पूर्व)\b/i],
        ['northwest', 315, /\b(north[\s-]?west|వాయువ్యం|उत्तर[\s-]?पश्चिम)\b/i],
        ['southeast', 135, /\b(south[\s-]?east|ఆగ్నేయం|दक्षिण[\s-]?पूर्व)\b/i],
        ['southwest', 225, /\b(south[\s-]?west|నైరుతి|दक्षिण[\s-]?पश्चिम)\b/i],
        ['north', 0, /\b(north|ఉత్తరం|ఉత్తర|उत्तर)\b/i],
        ['east', 90, /\b(east|తూర్పు|पूर्व)\b/i],
        ['south', 180, /\b(south|దక్షిణం|దక్షిణ|दक्षिण)\b/i],
        ['west', 270, /\b(west|పడమర|పశ్చిమ|पश्चिम)\b/i]
      ];
      for (const [label, deg, re] of entries) {
        if (re.test(q)) return { label, bearingDeg: deg };
      }
      return null;
    }

    _bearingToCompassWord(bearingDeg, lang = 'en') {
      if (typeof bearingDeg !== 'number' || !Number.isFinite(bearingDeg)) return '';
      const dirs = ['north', 'northeast', 'east', 'southeast', 'south', 'southwest', 'west', 'northwest'];
      const teDirs = ['ఉత్తరం', 'ఈశాన్యం', 'తూర్పు', 'ఆగ్నేయం', 'దక్షిణం', 'నైరుతి', 'పడమర', 'వాయువ్యం'];
      const hiDirs = ['उत्तर', 'उत्तर-पूर्व', 'पूर्व', 'दक्षिण-पूर्व', 'दक्षिण', 'दक्षिण-पश्चिम', 'पश्चिम', 'उत्तर-पश्चिम'];
      const idx = Math.round((((bearingDeg % 360) + 360) % 360) / 45) % 8;
      if (lang === 'te') return teDirs[idx];
      if (lang === 'hi') return hiDirs[idx];
      return dirs[idx];
    }

    _directionPhrase(sector, bearingDeg, lang = 'en') {
      const compass = this._bearingToCompassWord(bearingDeg, lang);
      if (lang === 'te') {
        const map = {
          ahead: 'నేరుగా ముందు',
          front_left: 'ముందు ఎడమవైపు',
          front_right: 'ముందు కుడివైపు',
          left: 'ఎడమవైపు',
          right: 'కుడివైపు',
          behind: 'వెనుకవైపు — వెనక్కి తిరగండి',
          nearby: `${compass} దిశలో`
        };
        const base = map[sector] || map.nearby;
        return compass && sector !== 'nearby' ? `${base} (${compass})` : base;
      }
      if (lang === 'hi') {
        const map = {
          ahead: 'सीधे आगे',
          front_left: 'आगे बाईं ओर',
          front_right: 'आगे दाईं ओर',
          left: 'बाईं ओर',
          right: 'दाईं ओर',
          behind: 'पीछे — कृपया मुड़ें',
          nearby: `${compass} दिशा में`
        };
        const base = map[sector] || map.nearby;
        return compass && sector !== 'nearby' ? `${base} (${compass})` : base;
      }
      const map = {
        ahead: 'straight ahead',
        front_left: 'slightly to your left',
        front_right: 'slightly to your right',
        left: 'to your left',
        right: 'to your right',
        behind: 'behind you — turn around',
        nearby: `towards the ${compass}`
      };
      const base = map[sector] || map.nearby;
      return compass && sector !== 'nearby' ? `${base} (${compass})` : base;
    }

    _formatDisplayLandmarkName(lm, lang = 'en') {
      if (!lm) return 'Landmark';
      const catMeta = SpatialConfig && SpatialConfig.LANDMARK_CATEGORIES ? SpatialConfig.LANDMARK_CATEGORIES[lm.category] : null;
      const catLabel = (catMeta && catMeta.labels && catMeta.labels[lang]) || lm.category || 'Landmark';
      const trimmed = lm.name ? String(lm.name).trim() : '';
      if (!trimmed) return catLabel;
      return trimmed.toLowerCase().includes(catLabel.toLowerCase()) ? trimmed : `${catLabel} ${trimmed}`;
    }

    _findBestDestination(queryText, fix = null) {
      const q = this._normalizeJoinedPlaceWords(queryText)
        .replace(/^(?:the|a|an|nearest|closest|nearby)\s+/i, '')
        .trim();
      if (!q || !Array.isArray(this._allLandmarks) || this._allLandmarks.length === 0) {
        return null;
      }

      const categoryHint = this._matchQueryCategory(q);
      const tokens = q.split(/[^a-z0-9\u0C00-\u0C7F\u0900-\u097F]+/i).filter((t) => t.length >= 2);
      const isPureCategory = Boolean(
        categoryHint &&
        (tokens.length <= 2 && /^(hospital|clinic|pharmacy|medical|chemist|school|college|university|bus|stop|stand|station|railway|train|police|fire|bank|atm|pedestrian|crossing|traffic|signal|toilet|restroom|washroom|ఆసుపత్రి|పాఠశాల|కళాశాల|క్లినిక్|బస్|రైల్వే|పోలీస్|బ్యాంక్|ఏటీఎం|अस्पताल|स्कूल|कॉलेज|बस|रेलवे|पुलिस|बैंक|एटीएम)$/i.test(tokens[tokens.length - 1] || ''))
      );

      if (isPureCategory && fix && this._detector) {
        const nearby = this._detector.detect(
          fix,
          { available: false, reliable: false },
          {
            ...this.settings,
            maxRadiusMeters: 25000,
            enabledCategories: [categoryHint],
            announceBehindMaxMeters: 25000,
            thresholdsMeters: [25000, 10000, 5000, 2000, 1000, 500, 300, 200, 100, 50, 25]
          }
        );
        if (nearby.length > 0) {
          return nearby[0];
        }
      }

      let best = null;
      let bestScore = -1;
      let bestDist = Infinity;

      for (let i = 0; i < this._allLandmarks.length; i++) {
        const lm = this._allLandmarks[i];
        const nameLower = String(lm.name || '').toLowerCase();
        const catLower = String(lm.category || '').replace(/_/g, ' ').toLowerCase();
        const subLower = String(lm.subcategory || '').replace(/_/g, ' ').toLowerCase();

        let score = 0;
        if (isPureCategory && categoryHint && lm.category === categoryHint) {
          score = 92;
        } else if (nameLower && nameLower === q) {
          score = 100;
        } else if (nameLower && nameLower.includes(q)) {
          score = isPureCategory ? 45 : 75;
        } else if (tokens.length > 0 && nameLower) {
          let hits = 0;
          for (let j = 0; j < tokens.length; j++) {
            if (nameLower.includes(tokens[j]) || catLower.includes(tokens[j]) || subLower.includes(tokens[j])) {
              hits++;
            }
          }
          if (hits === tokens.length) {
            score = 55;
          } else if (hits > 0 && hits >= Math.ceil(tokens.length * 0.6)) {
            score = 25 + hits * 5;
          }
        }

        if (score === 0 && categoryHint && lm.category === categoryHint) {
          score = isPureCategory ? 40 : 12;
        }
        if (score <= 0) continue;

        const dist = (fix && DistanceCalc)
          ? DistanceCalc.haversineMeters(fix.lat, fix.lon, lm.lat, lm.lon)
          : Infinity;

        if (score > bestScore || (score === bestScore && dist < bestDist)) {
          best = lm;
          bestScore = score;
          bestDist = dist;
        }
      }
      return best;
    }

    _computeNavMetrics(target, fix, headingState) {
      const distanceMeters = DistanceCalc
        ? DistanceCalc.haversineMeters(fix.lat, fix.lon, target.lat, target.lon)
        : Infinity;
      const roundedDistanceMeters = DistanceCalc
        ? DistanceCalc.roundDistanceForSpeech(distanceMeters, fix.accuracy)
        : Math.round(distanceMeters);
      const bearingDeg = BearingCalc
        ? BearingCalc.calculateInitialBearing(fix.lat, fix.lon, target.lat, target.lon)
        : null;
      const headingReliable = Boolean(headingState && headingState.reliable && typeof headingState.headingDeg === 'number');
      const relativeDeg = (headingReliable && BearingCalc && bearingDeg !== null)
        ? BearingCalc.normalizeSignedAngleDelta(bearingDeg, headingState.headingDeg)
        : null;
      const direction = BearingCalc
        ? BearingCalc.classifyRelativeDirection(relativeDeg, headingReliable, this.settings.directionSectors)
        : 'nearby';
      return { distanceMeters, roundedDistanceMeters, bearingDeg, relativeDeg, direction };
    }

    _determineNavThreshold(distMeters) {
      const bands = [25, 50, 100, 200, 300, 500, 1000, 1500, 2500, 5000, 10000, 25000];
      for (const b of bands) {
        if (distMeters <= b) return b;
      }
      return Math.ceil(distMeters / 5000) * 5000;
    }

    _speakDirectNav(spokenText, lang = 'en') {
      if (!spokenText || !this.settings.voiceEnabled) return;
      if (this.announcementManager && this.announcementManager.queue && typeof this.announcementManager.evaluateAndEnqueue === 'function') {
        const entry = {
          landmarkId: `nav:${Date.now()}`,
          text: spokenText,
          language: lang,
          priority: (SpatialConfig && SpatialConfig.PRIORITY_TIERS.CROSSING_TRAFFIC) || 3,
          distanceMeters: 0,
          roundedDistanceMeters: 0,
          thresholdMeters: 25,
          direction: 'ahead',
          relativeDeg: 0,
          category: 'navigation',
          name: 'Navigation'
        };
        if (this.announcementManager.queue.enqueue(entry, Date.now())) {
          this.announcementManager.processQueue(Date.now());
        }
      }
    }

    getActiveNavigation() {
      return this._activeNavigation ? { ...this._activeNavigation } : null;
    }

    stopNavigation(lang = 'en') {
      if (!this._activeNavigation) {
        return {
          ok: true,
          wasActive: false,
          spokenText: lang === 'te' ? 'ప్రస్తుతం నావిగేషన్ ఆన్‌లో లేదు.' : (lang === 'hi' ? 'कोई सक्रिय नेविगेशन नहीं है।' : 'No active navigation to stop.')
        };
      }
      const prevLabel = this._activeNavigation.destinationLabel || 'destination';
      this._activeNavigation = null;
      this._notifyState();
      return {
        ok: true,
        wasActive: true,
        spokenText: lang === 'te'
          ? `${prevLabel} కు నావిగేషన్ ఆపబడింది.`
          : (lang === 'hi' ? `${prevLabel} के लिए नेविगेशन रोक दिया गया है।` : `Navigation to ${prevLabel} stopped.`)
      };
    }

    /**
     * Starts offline straight-line voice navigation to either a named/category landmark
     * (from preloaded OSM datasets) OR a compass direction (e.g. "north", "east", "south", "west").
     */
    async startNavigationTo(destinationQuery, options = {}) {
      const lang = (options.language === 'te' || options.language === 'hi') ? options.language : 'en';
      const cleanedDest = String(destinationQuery || '').replace(/[.?!,]+$/g, '').trim();
      if (!cleanedDest) {
        return {
          ok: false,
          reason: 'empty_destination',
          spokenText: lang === 'te' ? 'దయచేసి గమ్యస్థానం లేదా దిశ పేరు చెప్పండి.' : (lang === 'hi' ? 'कृपया गंतव्य या दिशा बताएं।' : 'Please specify a destination or direction to navigate to.')
        };
      }

      if (this._loadedLandmarkCount === 0 && this.datasetManager) {
        await this.reloadInstalledDatasets();
      }
      if (this._loadedLandmarkCount === 0) {
        return {
          ok: false,
          reason: 'no_datasets',
          spokenText: lang === 'te' ? 'ఆఫ్‌లైన్ డేటాసెట్ లోడ్ కాలేదు.' : (lang === 'hi' ? 'ऑफ़लाइन डेटासेट लोड नहीं है।' : 'Offline regional dataset is not loaded yet.')
        };
      }

      const fix = options.fix || await this._acquireSingleFixIfPossible();
      const compassDir = this._parseCompassDirection(cleanedDest);

      // 1. Compass-direction navigation (e.g. "navigate north", "go east")
      if (compassDir && !this._matchQueryCategory(cleanedDest) && cleanedDest.split(/\s+/).length <= 3) {
        const dirWord = this._bearingToCompassWord(compassDir.bearingDeg, lang);
        this._activeNavigation = {
          type: 'compass',
          destinationLabel: dirWord,
          bearingDeg: compassDir.bearingDeg,
          startedAt: Date.now(),
          lastProgressAt: Date.now(),
          language: lang,
          status: fix ? 'active' : 'awaiting_location'
        };

        if (!this._running && this.settings.enabled) {
          await this.enable();
        }
        this._notifyState();

        if (!fix) {
          return {
            ok: false,
            reason: 'location_needed',
            activeNavigation: this.getActiveNavigation(),
            spokenText: lang === 'te'
              ? `${dirWord} దిశలో నావిగేషన్ సిద్ధంగా ఉంది. దూరం చెప్పడానికి లొకేషన్ అనుమతి లేదా సెట్టింగ్స్‌లో మాన్యువల్ కోఆర్డినేట్స్ ఇవ్వండి.`
              : (lang === 'hi' ? `${dirWord} दिशा में नेविगेशन तैयार है। दूरी बताने के लिए कृपया लोकेशन अनुमति दें या सेटिंग्स में निर्देशांक दर्ज करें।` : `Compass navigation ${dirWord} is armed. Allow GPS access or enter manual coordinates in Settings to announce nearby landmarks ahead.`)
          };
        }

        const aheadLandmarks = this._findLandmarksAlongBearing(fix, compassDir.bearingDeg, 1000);
        const topHint = aheadLandmarks.length > 0
          ? (lang === 'te'
              ? `ముందు ${this._formatDisplayLandmarkName(aheadLandmarks[0], lang)} సుమారు ${aheadLandmarks[0].roundedDistanceMeters} మీటర్లలో ఉంది.`
              : (lang === 'hi' ? `आगे लगभग ${aheadLandmarks[0].roundedDistanceMeters} मीटर पर ${this._formatDisplayLandmarkName(aheadLandmarks[0], lang)} है।` : `Nearest landmark ahead is ${this._formatDisplayLandmarkName(aheadLandmarks[0], lang)} in approximately ${aheadLandmarks[0].roundedDistanceMeters} metres.`))
          : (lang === 'te' ? '1 కిలోమీటరు లోపల ఈ దిశలో ల్యాండ్‌మార్క్‌లు కనిపించలేదు.' : (lang === 'hi' ? '1 किलोमीटर के भीतर इस दिशा में कोई लैंडमार्क नहीं मिला।' : 'No mapped landmarks within 1 kilometre in that direction yet.'));

        const spokenText = lang === 'te'
          ? `${dirWord} దిశలో ఆఫ్‌లైన్ నావిగేషన్ ప్రారంభమైంది. ${topHint}`
          : (lang === 'hi' ? `${dirWord} दिशा में ऑफ़लाइन नेविगेशन शुरू हुआ। ${topHint}` : `Starting offline navigation ${dirWord}. ${topHint}`);
        return { ok: true, activeNavigation: this.getActiveNavigation(), detections: aheadLandmarks, spokenText };
      }

      // 2. Named or category destination landmark navigation (e.g. "navigate to Apollo Hospital", "navigate to bus stop")
      const target = this._findBestDestination(cleanedDest, fix);
      if (!target) {
        return {
          ok: false,
          reason: 'not_found',
          spokenText: lang === 'te'
            ? `డౌన్‌లోడ్ చేసిన ఆఫ్‌లైన్ డేటాలో "${cleanedDest}" కనిపించలేదు.`
            : (lang === 'hi' ? `डाउनलोड किए गए ऑफ़लाइन डेटा में "${cleanedDest}" नहीं मिला।` : `I could not find "${cleanedDest}" in your downloaded offline datasets. Try a nearby category like hospital, bus stop, school, or railway station.`)
        };
      }

      const label = this._formatDisplayLandmarkName(target, lang);
      this._activeNavigation = {
        type: 'landmark',
        target: { id: target.id, name: target.name, category: target.category, lat: target.lat, lon: target.lon },
        destinationLabel: label,
        startedAt: Date.now(),
        lastProgressAt: Date.now(),
        lastThreshold: null,
        lastDirection: null,
        distanceMeters: null,
        roundedDistanceMeters: null,
        bearingDeg: null,
        direction: 'nearby',
        language: lang,
        status: fix ? 'active' : 'awaiting_location'
      };

      if (!this._running && this.settings.enabled) {
        await this.enable();
      }

      if (!fix) {
        this._notifyState();
        return {
          ok: false,
          reason: 'location_needed',
          target,
          activeNavigation: this.getActiveNavigation(),
          spokenText: lang === 'te'
            ? `ఆఫ్‌లైన్ డేటాలో ${label} దొరికింది. లైవ్ వాయిస్ మార్గదర్శకత్వం కోసం లొకేషన్ అనుమతి లేదా సెట్టింగ్స్‌లో మాన్యువల్ కోఆర్డినేట్స్ ఇవ్వండి.`
            : (lang === 'hi' ? `ऑफ़लाइन डेटा में ${label} मिल गया। लाइव दूरी और दिशा के लिए कृपया लोकेशन अनुमति दें या सेटिंग्स में निर्देशांक दर्ज करें।` : `Found ${label} in your offline dataset. Allow GPS access or enter manual coordinates in Settings to start live voice distance and direction guidance.`)
        };
      }

      const headingState = this.headingProvider ? this.headingProvider.getCurrentHeading(fix, fix.timestamp) : { available: false, reliable: false };
      const metrics = this._computeNavMetrics(target, fix, headingState);
      this._activeNavigation.distanceMeters = metrics.distanceMeters;
      this._activeNavigation.roundedDistanceMeters = metrics.roundedDistanceMeters;
      this._activeNavigation.bearingDeg = metrics.bearingDeg;
      this._activeNavigation.direction = metrics.direction;
      this._activeNavigation.lastDirection = metrics.direction;
      this._activeNavigation.lastThreshold = this._determineNavThreshold(metrics.distanceMeters);
      this._notifyState();

      if (metrics.distanceMeters <= 25) {
        this._activeNavigation = null;
        this._notifyState();
        return {
          ok: true,
          arrived: true,
          target,
          spokenText: lang === 'te'
            ? `మీరు ఇప్పటికే ${label} సమీపంలో ఉన్నారు.`
            : (lang === 'hi' ? `आप पहले से ही ${label} के पास हैं।` : `You are already near ${label}.`)
        };
      }

      const dirPhrase = this._directionPhrase(metrics.direction, metrics.bearingDeg, lang);
      const distLabel = metrics.roundedDistanceMeters >= 1000
        ? `${(metrics.roundedDistanceMeters / 1000).toFixed(1)} kilometres`
        : `${metrics.roundedDistanceMeters} metres`;
      const spokenText = lang === 'te'
        ? `${label} కు ఆఫ్‌లైన్ నావిగేషన్ ప్రారంభమైంది. సుమారు ${metrics.roundedDistanceMeters} మీటర్లు, ${dirPhrase}. ఇది స్ట్రెయిట్-లైన్ మార్గదర్శకత్వం; అడ్డంకుల కోసం మీ కర్ర లేదా పాత్‌గైడ్ ఉపయోగించండి.`
        : (lang === 'hi' ? `${label} के लिए ऑफ़लाइन नेविगेशन शुरू हुआ। लगभग ${metrics.roundedDistanceMeters} मीटर, ${dirPhrase}। यह सीधी-रेखा मार्गदर्शन है; बाधाओं के लिए अपनी छड़ी या पाथगाइड का उपयोग करें।` : `Starting offline navigation to ${label}. Approximately ${distLabel} ${dirPhrase}. Straight-line guidance active; I will announce nearby landmarks as you move. Use your cane or PathGuide for road obstacles.`);

      return { ok: true, target, activeNavigation: this.getActiveNavigation(), spokenText };
    }

    _findLandmarksAlongBearing(fix, bearingDeg, maxRadiusMeters = 1000) {
      if (!this._detector || !BearingCalc) return [];
      const all = this._detector.detect(
        fix,
        { available: true, reliable: true, headingDeg: bearingDeg },
        {
          ...this.settings,
          maxRadiusMeters,
          enabledCategories: this.settings.enabledCategories || Object.keys((SpatialConfig && SpatialConfig.LANDMARK_CATEGORIES) || {}),
          announceBehindMaxMeters: 0,
          thresholdsMeters: [1000, 500, 300, 200, 100, 50, 25]
        }
      );
      return all.filter((d) => typeof d.relativeDeg === 'number' && Math.abs(d.relativeDeg) <= 45)
        .sort((a, b) => a.distanceMeters - b.distanceMeters);
    }

    _updateActiveNavigation(fix, headingState) {
      const nav = this._activeNavigation;
      if (!nav || !fix) return;
      const nowMs = Date.now();
      const lang = nav.language || 'en';

      if (nav.type === 'compass') {
        nav.status = 'active';
        if (nowMs - (nav.lastProgressAt || 0) < 15000) return;
        const ahead = this._findLandmarksAlongBearing(fix, nav.bearingDeg, 1000);
        if (ahead.length > 0) {
          nav.lastProgressAt = nowMs;
          const lm = ahead[0];
          const text = lang === 'te'
            ? `${nav.destinationLabel} దిశలో ముందు ${this._formatDisplayLandmarkName(lm, lang)} సుమారు ${lm.roundedDistanceMeters} మీటర్లలో ఉంది.`
            : (lang === 'hi' ? `${nav.destinationLabel} दिशा में आगे लगभग ${lm.roundedDistanceMeters} मीटर पर ${this._formatDisplayLandmarkName(lm, lang)} है।` : `Ahead ${nav.destinationLabel}, ${this._formatDisplayLandmarkName(lm, lang)} in approximately ${lm.roundedDistanceMeters} metres.`);
          this._speakDirectNav(text, lang);
        }
        return;
      }

      if (nav.type !== 'landmark' || !nav.target) return;
      const metrics = this._computeNavMetrics(nav.target, fix, headingState);
      nav.status = 'active';
      nav.distanceMeters = metrics.distanceMeters;
      nav.roundedDistanceMeters = metrics.roundedDistanceMeters;
      nav.bearingDeg = metrics.bearingDeg;
      nav.direction = metrics.direction;

      if (metrics.distanceMeters <= 25) {
        const arrivedMsg = lang === 'te'
          ? `మీరు ${nav.destinationLabel} సమీపంలోకి చేరుకున్నారు. నావిగేషన్ పూర్తయింది.`
          : (lang === 'hi' ? `आप ${nav.destinationLabel} के पास पहुँच गए हैं। नेविगेशन समाप्त हुआ।` : `You have arrived near ${nav.destinationLabel}. Navigation complete.`);
        this._activeNavigation = null;
        this._speakDirectNav(arrivedMsg, lang);
        return;
      }

      const newThreshold = this._determineNavThreshold(metrics.distanceMeters);
      const thresholdCloser = nav.lastThreshold === null || newThreshold < nav.lastThreshold;
      const directionChanged = nav.lastDirection && nav.lastDirection !== metrics.direction && (nowMs - (nav.lastProgressAt || 0) >= 12000);

      if (thresholdCloser || directionChanged) {
        nav.lastThreshold = Math.min(nav.lastThreshold || newThreshold, newThreshold);
        nav.lastDirection = metrics.direction;
        nav.lastProgressAt = nowMs;
        const dirPhrase = this._directionPhrase(metrics.direction, metrics.bearingDeg, lang);
        const msg = lang === 'te'
          ? `${nav.destinationLabel}: సుమారు ${metrics.roundedDistanceMeters} మీటర్లు, ${dirPhrase}.`
          : (lang === 'hi' ? `${nav.destinationLabel}: लगभग ${metrics.roundedDistanceMeters} मीटर, ${dirPhrase}।` : `${nav.destinationLabel}: approximately ${metrics.roundedDistanceMeters} metres ${dirPhrase}.`);
        this._speakDirectNav(msg, lang);
      }
    }

    setManualLocation(lat, lon, headingDeg = null) {
      if (!this.locationProvider) return null;
      this.updateSettings({ locationMode: 'manual' });
      return this.locationProvider.setManualLocation(lat, lon, headingDeg);
    }

    injectSimulatedFix(simFix) {
      if (!this.locationProvider) return null;
      this.updateSettings({ locationMode: 'simulated' });
      return this.locationProvider.injectSimulatedFix(simFix);
    }

    async _handleLocationFix(fix) {
      if (!this.featureFlagEnabled || !this.settings.enabled || !fix) {
        return [];
      }

      this._lastLocationFix = fix;
      const cov = this._updateCoverageStatus(fix.lat, fix.lon);
      if (cov !== 'covered' || this._loadedLandmarkCount === 0) {
        this._lastDetections = [];
        this._notifyState();
        return [];
      }

      const headingState = this.headingProvider ? this.headingProvider.getCurrentHeading(fix, fix.timestamp) : { available: false, reliable: false };
      this._updateActiveNavigation(fix, headingState);
      const seq = ++this._detectSeq;

      let detections = [];
      if (this._useWorker && this._worker) {
        try {
          const resp = await this._sendWorkerMessage({
            type: 'DETECT',
            locationFix: fix,
            headingState,
            settings: this.settings
          });
          if (seq !== this._detectSeq || !this._running) return [];
          detections = resp.detections || [];
        } catch (e) {
          if (this._detector) {
            detections = this._detector.detect(fix, headingState, this.settings);
          }
        }
      } else if (this._detector) {
        // Defer cleanly off immediate call stack to keep UI responsive
        await Promise.resolve();
        if (seq !== this._detectSeq || !this._running) return [];
        detections = this._detector.detect(fix, headingState, this.settings);
      }

      this._lastDetections = detections;
      if (this.announcementManager && detections.length > 0) {
        this.announcementManager.evaluateAndEnqueue(detections, {
          voiceEnabled: this.settings.voiceEnabled !== false
        });
      }
      this._notifyState();
      return detections;
    }

    async dispose() {
      this._running = false;
      this._initialized = false;
      if (this._unsubFix) { try { this._unsubFix(); } catch (e) {} this._unsubFix = null; }
      if (this._unsubErr) { try { this._unsubErr(); } catch (e) {} this._unsubErr = null; }
      if (this.locationProvider) this.locationProvider.dispose();
      if (this.headingProvider) this.headingProvider.stopCompass();
      if (this.announcementManager) this.announcementManager.reset();
      this._disposeWorker();
      if (this.datasetManager && this.datasetManager.repository) {
        try { await this.datasetManager.repository.close(); } catch (e) {}
      }
      this._stateSubscribers.clear();
    }
  }

  const ServiceModule = {
    SpatialAwarenessService
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = ServiceModule;
  }
  if (typeof root !== 'undefined') {
    root.ArgusSpatialAwarenessService = ServiceModule;
  }
})(typeof window !== 'undefined' ? window : globalThis);
