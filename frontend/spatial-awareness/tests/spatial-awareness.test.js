/**
 * Offline Spatial Awareness — Comprehensive Unit, Integration & Failure-Mode Test Suite
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');

const SpatialConfig = require('../config/spatialConfig.js');
const DistanceCalc = require('../engine/distanceCalculator.js');
const BearingCalc = require('../engine/bearingCalculator.js');
const { FlatRTreeIndex, SQLiteRTreeIndex, SpatialSearchEngine } = require('../engine/spatialSearch.js');
const { LandmarkDetector } = require('../engine/landmarkDetector.js');
const { LocationFilter } = require('../location/locationFilter.js');
const { HeadingProvider } = require('../location/headingProvider.js');
const { LocationProvider } = require('../location/locationProvider.js');
const { PriorityManager, TIERS } = require('../audio/priorityManager.js');
const { AnnouncementQueue } = require('../audio/announcementQueue.js');
const { AnnouncementManager, formatAnnouncementText } = require('../audio/announcementManager.js');
const { MemorySpatialRepository, NodeSpatialRepository, BrowserSpatialRepository } = require('../data/spatialRepository.js');
const { RegionManager } = require('../data/regionManager.js');
const { DatasetManager } = require('../data/datasetManager.js');
const { SpatialAwarenessService } = require('../services/spatialAwarenessService.js');
const { SpatialSettingsUI } = require('../ui/spatialSettings.js');

function buildSignedPackage(regionId, regionName, bounds, landmarks, version = '2026.12.28') {
  const payloadObj = {
    schemaVersion: 1,
    manifest: {
      regionId,
      regionName,
      bounds,
      version,
      updatedAt: '2026-12-28T09:00:00Z',
      attribution: SpatialConfig.OSM_ATTRIBUTION
    },
    landmarks
  };
  const raw = Buffer.from(JSON.stringify(payloadObj), 'utf8');
  const gz = zlib.gzipSync(raw);
  const sha256 = crypto.createHash('sha256').update(gz).digest('hex');
  return { raw, gz, sha256, manifest: { ...payloadObj.manifest, compressedSize: gz.length, uncompressedSize: raw.length, sha256 } };
}

test('Offline Spatial Awareness Suite', async (t) => {
  await t.test('1. Haversine calculations & distance rounding avoid false precision', () => {
    assert.equal(DistanceCalc.haversineMeters(14.4426, 79.9865, 14.4426, 79.9865), 0);
    // ~111.3m north (~0.001 deg latitude)
    const dNorth = DistanceCalc.haversineMeters(14.4426, 79.9865, 14.4436, 79.9865);
    assert.ok(dNorth > 109 && dNorth < 113, `Expected ~111.2m, got ${dNorth}`);
    assert.equal(DistanceCalc.haversineMeters(NaN, 79.9, 14.4, 79.9), Infinity);

    // Distance rounding according to scale & GPS accuracy
    assert.equal(DistanceCalc.roundDistanceForSpeech(289, 12), 280);
    assert.equal(DistanceCalc.roundDistanceForSpeech(289, 30), 280);
    assert.equal(DistanceCalc.roundDistanceForSpeech(412, 20), 400);
    assert.equal(DistanceCalc.roundDistanceForSpeech(97, 10), 100);
  });

  await t.test('2. Bearing calculations and 0/360 degree angular wraparound', () => {
    const bNorth = BearingCalc.calculateInitialBearing(14.0, 80.0, 14.01, 80.0);
    const bEast = BearingCalc.calculateInitialBearing(14.0, 80.0, 14.0, 80.01);
    const bSouth = BearingCalc.calculateInitialBearing(14.0, 80.0, 13.99, 80.0);
    const bWest = BearingCalc.calculateInitialBearing(14.0, 80.0, 14.0, 79.99);

    assert.ok(bNorth < 1 || bNorth > 359);
    assert.ok(Math.abs(bEast - 90) < 1);
    assert.ok(Math.abs(bSouth - 180) < 1);
    assert.ok(Math.abs(bWest - 270) < 1);

    // Crucial wraparound checks across North (0 / 360)
    assert.equal(BearingCalc.normalizeSignedAngleDelta(5, 355), 10);
    assert.equal(BearingCalc.normalizeSignedAngleDelta(355, 5), -10);
    assert.equal(BearingCalc.normalizeSignedAngleDelta(0, 359), 1);
    assert.equal(BearingCalc.angularDifferenceDeg(358, 2), 4);

    assert.equal(BearingCalc.classifyRelativeDirection(15, true), 'ahead');
    assert.equal(BearingCalc.classifyRelativeDirection(-50, true), 'front_left');
    assert.equal(BearingCalc.classifyRelativeDirection(95, true), 'right');
    assert.equal(BearingCalc.classifyRelativeDirection(-150, true), 'behind');
    // Unreliable heading NEVER claims ahead
    assert.equal(BearingCalc.classifyRelativeDirection(5, false), 'nearby');
  });

  await t.test('3. FlatRTreeIndex and LandmarkDetector filter radius, categories & heading reliability', () => {
    const landmarks = [
      { id: 'lm1', name: 'Nellore Govt Hospital', category: 'hospital', lat: 14.4444, lon: 79.9865 }, // ~200m North
      { id: 'lm2', name: 'Main Bus Stop', category: 'bus_stop', lat: 14.4426, lon: 79.9860 },         // ~54m West
      { id: 'lm3', name: 'Far School', category: 'school', lat: 14.4526, lon: 79.9865 },             // ~1.1km North (out of 300m)
      { id: 'lm4', name: 'Behind Toilet', category: 'public_toilet', lat: 14.4416, lon: 79.9865 }    // ~111m South (behind)
    ];

    const idx = new FlatRTreeIndex(landmarks);
    const engine = new SpatialSearchEngine({ index: idx });
    const detector = new LandmarkDetector({ searchEngine: engine, config: SpatialConfig });

    const fix = { lat: 14.4426, lon: 79.9865, accuracy: 10, timestamp: Date.now() };
    const detFacingNorth = detector.detect(fix, { reliable: true, headingDeg: 0 }, {
      maxRadiusMeters: 300,
      enabledCategories: ['hospital', 'bus_stop', 'school', 'public_toilet']
    });

    assert.equal(detFacingNorth.length, 2); // Behind excluded (>0m) & Far excluded (>300m)
    assert.equal(detFacingNorth[0].id, 'lm2');
    assert.equal(detFacingNorth[0].direction, 'left');
    assert.equal(detFacingNorth[1].id, 'lm1');
    assert.equal(detFacingNorth[1].direction, 'ahead');

    // Category filter respected
    const onlyHosp = detector.detect(fix, { reliable: true, headingDeg: 0 }, {
      maxRadiusMeters: 300,
      enabledCategories: ['hospital']
    });
    assert.equal(onlyHosp.length, 1);
    assert.equal(onlyHosp[0].id, 'lm1');

    // Missing compass/heading gives neutral 'nearby'
    const neutral = detector.detect(fix, { available: false, reliable: false, headingDeg: null }, {
      maxRadiusMeters: 300,
      enabledCategories: ['hospital']
    });
    assert.equal(neutral[0].direction, 'nearby');
    assert.match(formatAnnouncementText(neutral[0], 'en'), /nearby\./);
  });

  await t.test('4. Threshold crossing, duplicate suppression, cooldown & direction-change re-announce', () => {
    const spoken = [];
    const am = new AnnouncementManager({
      cooldownMs: 60000,
      speakImpl: (text, item, done) => {
        spoken.push(text);
        done();
      }
    });

    const baseTime = 1000000;
    const detAt290 = [{
      id: 'hosp-1', name: 'Apollo', category: 'hospital',
      distanceMeters: 290, roundedDistanceMeters: 300, thresholdMeters: 300,
      direction: 'ahead', relativeDeg: 5, priority: 4
    }];
    am.evaluateAndEnqueue(detAt290, { language: 'en' }, baseTime);
    assert.equal(spoken.length, 1);
    assert.match(spoken[0], /approximately 300 metres/);

    // Minor GPS variation still in 300m bucket within cooldown -> suppressed!
    const detAt285 = [{
      ...detAt290[0], distanceMeters: 285, roundedDistanceMeters: 280
    }];
    am.evaluateAndEnqueue(detAt285, { language: 'en' }, baseTime + 5000);
    assert.equal(spoken.length, 1);

    // Crossing closer threshold (100m bucket) triggers new announcement
    const detAt95 = [{
      ...detAt290[0], distanceMeters: 95, roundedDistanceMeters: 100, thresholdMeters: 100
    }];
    am.evaluateAndEnqueue(detAt95, { language: 'en' }, baseTime + 10000);
    assert.equal(spoken.length, 2);

    // Turning direction >= 40 deg after 15s re-announces contextually
    const detTurnedLeft = [{
      ...detAt95[0], direction: 'left', relativeDeg: -85
    }];
    am.evaluateAndEnqueue(detTurnedLeft, { language: 'en' }, baseTime + 27000);
    assert.equal(spoken.length, 3);
    assert.match(spoken[2], /to your left/);
  });

  await t.test('5. GPS drift, sudden location jumps, stale fixes, and missing compass/GPS handling', () => {
    const filter = new LocationFilter({ maxAccuracyMeters: 100, maxStaleAgeMs: 10000 });
    const now = 2000000;

    // Stale rejected
    assert.equal(filter.process({ lat: 14.44, lon: 79.98, accuracy: 10, timestamp: now - 25000 }, now).reason, 'stale_fix');
    // Poor accuracy rejected
    assert.equal(filter.process({ lat: 14.44, lon: 79.98, accuracy: 250, timestamp: now }, now).reason, 'low_accuracy');
    // Valid first fix accepted
    assert.equal(filter.process({ lat: 14.4426, lon: 79.9865, accuracy: 15, timestamp: now }, now).accepted, true);

    // Small 2m drift suppressed cleanly while stationary
    const drift = filter.process({ lat: 14.442615, lon: 79.98651, accuracy: 15, timestamp: now + 2000 }, now + 2000);
    assert.equal(drift.accepted, true);
    assert.equal(drift.driftSuppressed, true);
    assert.equal(drift.fix.lat, 14.4426);

    // Impossible 2km teleport in 1 second filtered!
    const jump = filter.process({ lat: 14.4626, lon: 79.9865, accuracy: 15, timestamp: now + 3000 }, now + 3000);
    assert.equal(jump.accepted, false);
    assert.equal(jump.reason, 'location_jump_filtered');

    // Missing compass + stationary user -> unreliable heading
    const headingProv = new HeadingProvider();
    const hStationary = headingProv.getCurrentHeading(drift.fix, now + 2000);
    assert.equal(hStationary.reliable, false);

    // Compass circular wraparound 355 -> 5 stabilizes smoothly around North instead of ~180!
    headingProv.ingestDeviceOrientation({ webkitCompassHeading: 355, webkitCompassAccuracy: 10 }, now);
    const smoothed = headingProv.ingestDeviceOrientation({ webkitCompassHeading: 5, webkitCompassAccuracy: 10 }, now + 200);
    assert.ok(smoothed < 15 || smoothed > 345, `Compass wrapped badly to ${smoothed}`);

    // Permission denied stops geolocation watcher cleanly
    let watchCleared = false;
    let watchErrCb = null;
    const provider = new LocationProvider({
      navigatorObj: {
        geolocation: {
          watchPosition: (_ok, err) => { watchErrCb = err; return 77; },
          clearWatch: (id) => { if (id === 77) watchCleared = true; }
        }
      }
    });
    provider.start();
    watchErrCb({ code: 1, message: 'User denied Geolocation' });
    assert.equal(watchCleared, true);
    assert.equal(provider.getSensorStatus().permissionState, 'denied');

    // Missing GPS hardware handled gracefully without crashing + manual fallback
    const noGpsProvider = new LocationProvider({ navigatorObj: {} });
    assert.equal(noGpsProvider.start(), false);
    assert.equal(noGpsProvider.getSensorStatus().gpsSupported, false);
    const manualRes = noGpsProvider.setManualLocation(14.4426, 79.9865);
    assert.equal(manualRes.accepted, true);
    assert.equal(manualRes.fix.isManual, true);
  });

  await t.test('6. Offline startup, missing region, corrupted checksum, interrupted download, multi-region & SQLite RTree', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smartnav-spatial-test-'));
    try {
      const repo = new NodeSpatialRepository({ baseDir: tmpDir });
      const pkgNellore = buildSignedPackage(
        'nellore-ap-in',
        'Nellore District, AP',
        { minLat: 13.7, maxLat: 15.1, minLon: 79.35, maxLon: 80.25 },
        [{ id: 'nlr-1', name: 'VR College', category: 'college_university', subcategory: 'college', lat: 14.4430, lon: 79.9865 }],
        '1.0.0'
      );
      const pkgChennai = buildSignedPackage(
        'tamil-nadu-in',
        'Tamil Nadu',
        { minLat: 8.05, maxLat: 13.6, minLon: 76.2, maxLon: 80.38 },
        [{ id: 'chn-1', name: 'Chennai Central', category: 'railway_station', subcategory: 'station', lat: 13.0827, lon: 80.2750 }],
        '1.0.0'
      );

      // Simulate interrupted download resumption via Range header + atomic installation
      let calls = 0;
      const splitPoint = Math.floor(pkgNellore.gz.length / 2);
      const partialFirstHalf = new Uint8Array(pkgNellore.gz.subarray(0, splitPoint));
      const dm = new DatasetManager({
        repository: repo,
        fetchImpl: async (_url, opts) => {
          calls++;
          assert.match(opts.headers.Range, new RegExp(`bytes=${splitPoint}-`));
          return {
            ok: true,
            status: 206,
            arrayBuffer: async () => pkgNellore.gz.subarray(splitPoint)
          };
        }
      });

      const installed = await dm.downloadAndInstallRegion({
        ...pkgNellore.manifest,
        downloadUrl: 'https://offline-mirror.invalid/nellore.json.gz'
      }, { partialBytes: partialFirstHalf });
      assert.equal(calls, 1);
      assert.equal(installed.landmarkCount, 1);

      // Corrupted checksum/payload MUST fail AND preserve existing working offline DB!
      await assert.rejects(
        () => dm.installFromBytes(Buffer.from('corrupted-not-json'), pkgNellore.manifest),
        /SHA-256 checksum mismatch|corrupted/i
      );
      const preserved = await repo.getManifest('nellore-ap-in');
      assert.equal(preserved.version, '1.0.0');

      // Install second region (Tamil Nadu) -> multi-region works offline with ZERO network
      await dm.installFromBytes(new Uint8Array(pkgChennai.gz), pkgChennai.manifest);
      const allManifests = await dm.listInstalledRegions();
      assert.equal(allManifests.length, 2);

      const service = new SpatialAwarenessService({
        storage: null,
        settings: { ...SpatialConfig.getDefaultSettings(), enabled: true, voiceEnabled: false },
        datasetManager: new DatasetManager({
          repository: repo,
          regionManager: new RegionManager(),
          fetchImpl: () => { throw new Error('Network disabled in offline test!'); }
        }),
        locationProvider: new LocationProvider({ navigatorObj: {} })
      });
      await service.init();
      const loaded = service.getStatusSnapshot().loadedLandmarkCount;
      assert.equal(loaded, 2);

      // Covered region (Nellore)
      await service._handleLocationFix({ lat: 14.4426, lon: 79.9865, accuracy: 12, timestamp: Date.now(), isStationary: false, movementHeadingDeg: 0 });
      assert.equal(service.getStatusSnapshot().coverageStatus, 'covered');
      assert.equal(service.getStatusSnapshot().lastDetections[0].name, 'VR College');

      // Covered region (Chennai)
      await service._handleLocationFix({ lat: 13.0820, lon: 80.2750, accuracy: 12, timestamp: Date.now(), isStationary: false, movementHeadingDeg: 0 });
      assert.equal(service.getStatusSnapshot().coverageStatus, 'covered');
      assert.equal(service.getStatusSnapshot().lastDetections[0].name, 'Chennai Central');

      // Outside downloaded coverage (Delhi)
      await service._handleLocationFix({ lat: 28.6139, lon: 77.2090, accuracy: 12, timestamp: Date.now() });
      assert.equal(service.getStatusSnapshot().coverageStatus, 'outside_region');

      // Remove unused region
      await service.removeRegion('tamil-nadu-in');
      assert.equal(service.getStatusSnapshot().loadedLandmarkCount, 1);
      await service.dispose();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  await t.test('7. Audio priority (Tier 1/2 preempts landmarks), feature flag disablement & cleanup', async () => {
    const queue = new AnnouncementQueue({ maxAgeMs: 5000 });
    const pm = new PriorityManager({
      getWindow: () => ({ speechSynthesis: { speaking: true, pending: true } }),
      getDocument: () => null
    });
    const spoken = [];
    const am = new AnnouncementManager({
      priorityManager: pm,
      queue,
      speakImpl: (text, _item, done) => { spoken.push(text); done(); }
    });

    // While existing safety speech is active, Tier 4 landmark MUST wait and never cancel active speech
    am.evaluateAndEnqueue([{
      id: 's1', name: 'Govt School', category: 'school',
      distanceMeters: 90, roundedDistanceMeters: 90, thresholdMeters: 100,
      direction: 'ahead', priority: TIERS.IMPORTANT_LANDMARK
    }]);
    assert.equal(spoken.length, 0);
    assert.equal(queue.size(), 1);

    // Higher priority obstacle/SOS alert clears lower-priority queued landmarks
    am.onHigherPriorityAlert(TIERS.EMERGENCY_SOS);
    assert.equal(queue.size(), 0);

    // Feature flag disabled injects ZERO DOM nodes and refuses init
    const svcDisabled = new SpatialAwarenessService({ featureFlagEnabled: false, storage: null });
    assert.equal(await svcDisabled.init(), false);
    let appended = 0;
    const settingsUI = new SpatialSettingsUI({
      service: svcDisabled,
      document: {
        getElementById: () => ({ appendChild: () => { appended++; } }),
        createElement: () => ({})
      }
    });
    assert.equal(settingsUI.mount(), false);
    assert.equal(appended, 0);

    // Dispose cleans up watchId cleanly
    let cleared = false;
    const loc = new LocationProvider({
      navigatorObj: { geolocation: { watchPosition: () => 99, clearWatch: (id) => { if (id === 99) cleared = true; } } }
    });
    loc.start();
    const svc = new SpatialAwarenessService({
      featureFlagEnabled: true,
      storage: null,
      settings: { ...SpatialConfig.getDefaultSettings(), enabled: true, voiceEnabled: false },
      locationProvider: loc,
      datasetManager: new DatasetManager({ repository: new MemorySpatialRepository() })
    });
    await svc.init();
    await svc.dispose();
    assert.equal(cleared, true);
  });

  await t.test('8. Python OSM generator extracts nodes, ways, relations, prefers mapped entrances & writes valid SQLite RTree', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smartnav-osm-gen-'));
    try {
      const osmPath = path.join(tmpDir, 'nellore_sample.osm');
      const outDir = path.join(tmpDir, 'out');
      const sampleOsm = `<?xml version="1.0" encoding="UTF-8"?>
<osm version="0.6">
  <node id="101" lat="14.442600" lon="79.986500">
    <tag k="amenity" v="hospital"/>
    <tag k="name" v="District Hospital Nellore"/>
  </node>
  <!-- Large college perimeter with mapped entrance -->
  <node id="201" lat="14.450000" lon="79.990000"/>
  <node id="202" lat="14.451000" lon="79.990000">
    <tag k="entrance" v="main"/>
  </node>
  <node id="203" lat="14.451000" lon="79.991000"/>
  <way id="301">
    <nd ref="201"/><nd ref="202"/><nd ref="203"/>
    <tag k="amenity" v="college"/>
    <tag k="name" v="Sample Degree College"/>
  </way>
  <!-- Relation for large school campus -->
  <relation id="401">
    <member type="way" ref="301" role="outer"/>
    <member type="node" ref="202" role="entrance"/>
    <tag k="amenity" v="school"/>
    <tag k="name" v="ZPHS School"/>
  </relation>
  <node id="501" lat="14.444000" lon="79.987000">
    <tag k="railway" v="level_crossing"/>
  </node>
</osm>`;
      fs.writeFileSync(osmPath, sampleOsm, 'utf8');

      const scriptPath = path.join(__dirname, '..', '..', '..', 'tools', 'osm-dataset-generator', 'extract_osm.py');
      execFileSync('python3', [scriptPath, '--input', osmPath, '--output-dir', outDir, '--regions', 'nellore-ap-in', '--version', '2026.12.28']);

      const gzPath = path.join(outDir, 'nellore-ap-in.json.gz');
      const sqlitePath = path.join(outDir, 'nellore-ap-in.sqlite');
      const manifestPath = path.join(outDir, 'nellore-ap-in.manifest.json');
      assert.ok(fs.existsSync(gzPath));
      assert.ok(fs.existsSync(sqlitePath));
      assert.ok(fs.existsSync(manifestPath));

      const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      const gzBuf = fs.readFileSync(gzPath);
      const actualSha = crypto.createHash('sha256').update(gzBuf).digest('hex');
      assert.equal(manifest.sha256, actualSha);
      assert.equal(manifest.landmarkCount, 4);

      const unpacked = JSON.parse(zlib.gunzipSync(gzBuf).toString('utf8'));
      const college = unpacked.landmarks.find((l) => l.category === 'college_university');
      // Must prefer mapped entrance node 202 (14.451, 79.990) instead of polygon center!
      assert.equal(college.point_source, 'mapped_entrance');
      assert.equal(college.lat, 14.451);

      // Verify SQLite R*Tree virtual index queries cleanly via node:sqlite
      const db = new DatabaseSync(sqlitePath);
      try {
        const sqliteIndex = new SQLiteRTreeIndex(db);
        const hits = sqliteIndex.findNearby(14.4426, 79.9865, 300);
        assert.equal(hits.length, 2); // node 101 + crossing 501
      } finally {
        db.close();
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  await t.test('9. SpatialSettingsUI renders all accessibility controls inside existing #argus-profile-card with ODbL attribution', async () => {
    const svc = new SpatialAwarenessService({
      featureFlagEnabled: true,
      storage: null,
      settings: { ...SpatialConfig.getDefaultSettings(), enabled: false },
      datasetManager: new DatasetManager({ repository: new MemorySpatialRepository() }),
      locationProvider: new LocationProvider({ navigatorObj: {} })
    });
    await svc.init();

    const makeMockEl = (tag) => {
      const el = {
        tagName: tag.toUpperCase(),
        id: '',
        className: '',
        type: '',
        value: '',
        checked: false,
        textContent: '',
        style: {},
        attributes: {},
        children: [],
        listeners: {},
        setAttribute(k, v) { this.attributes[k] = String(v); },
        addEventListener(ev, cb) { (this.listeners[ev] = this.listeners[ev] || []).push(cb); },
        appendChild(c) { c.parentNode = this; this.children.push(c); return c; },
        removeChild(c) { this.children = this.children.filter((x) => x !== c); c.parentNode = null; return c; }
      };
      return el;
    };

    const card = makeMockEl('div');
    card.id = 'argus-profile-card';
    const allEls = [card];
    const mockDoc = {
      getElementById: (id) => allEls.find((e) => e.id === id) || null,
      createElement: (tag) => {
        const el = makeMockEl(tag);
        allEls.push(el);
        return el;
      }
    };

    const ui = new SpatialSettingsUI({ service: svc, document: mockDoc });
    assert.equal(ui.mount(), true);
    assert.ok(mockDoc.getElementById('spatial-settings-section'));
    assert.ok(mockDoc.getElementById('spatial-toggle-enabled'));
    assert.ok(mockDoc.getElementById('spatial-toggle-voice'));
    assert.ok(mockDoc.getElementById('spatial-radius-select'));
    assert.ok(mockDoc.getElementById('spatial-regions-container'));
    assert.ok(mockDoc.getElementById('spatial-manual-lat'));
    assert.ok(mockDoc.getElementById('spatial-manual-lon'));
    ui.unmount();
    await svc.dispose();
  });

  await t.test('10. BrowserSpatialRepository (IndexedDB) returns undefined on missing key and commits atomically', async () => {
    const stores = new Map([['manifests', new Map()], ['datasets', new Map()], ['staging', new Map()]]);
    const mockDb = {
      objectStoreNames: { contains: (n) => stores.has(n) },
      close() {},
      transaction: (_names, _mode) => {
        const tx = {
          oncomplete: null,
          onerror: null,
          onabort: null,
          objectStore: (name) => ({
            put: (val) => {
              stores.get(name).set(val.regionId, val);
              const req = { result: val.regionId };
              queueMicrotask(() => { if (tx.oncomplete) tx.oncomplete(); });
              return req;
            },
            get: (key) => {
              const req = { result: stores.get(name).get(key) };
              queueMicrotask(() => { if (tx.oncomplete) tx.oncomplete(); });
              return req;
            },
            getAll: () => {
              const req = { result: Array.from(stores.get(name).values()) };
              queueMicrotask(() => { if (tx.oncomplete) tx.oncomplete(); });
              return req;
            },
            delete: (key) => {
              stores.get(name).delete(key);
              const req = { result: undefined };
              return req;
            }
          })
        };
        return tx;
      }
    };
    const fakeIdb = {
      open: () => {
        const req = { result: mockDb, onupgradeneeded: null, onsuccess: null, onerror: null };
        queueMicrotask(() => { if (req.onsuccess) req.onsuccess(); });
        return req;
      }
    };

    const browserRepo = new BrowserSpatialRepository({ indexedDB: fakeIdb, navigatorObj: {} });
    assert.equal(await browserRepo.getManifest('does-not-exist'), undefined);
    await browserRepo.stageRegion('nlr', {
      manifest: { regionId: 'nlr', regionName: 'Nellore', bounds: { minLat: 13.7, maxLat: 15.1, minLon: 79.35, maxLon: 80.25 }, version: '1.0.0' },
      landmarks: [{ id: '1', name: 'Test', category: 'school', lat: 14.44, lon: 79.98 }],
      storedBytes: 120
    });
    // Wait for single-store tx completion before atomic multi-store commit
    await browserRepo.commitStagedRegion('nlr');
    const saved = await browserRepo.getManifest('nlr');
    assert.equal(saved.landmarkCount, 1);
    assert.equal(await browserRepo.getStagedRegion('nlr'), undefined);
    await browserRepo.close();
  });

  await t.test('11. autoProvisionFromCatalog preloads regions automatically and answerOfflineLandmarkQuery avoids category duplication', async () => {
    const pkg = buildSignedPackage(
      'andhra-pradesh-in',
      'Andhra Pradesh, India',
      { minLat: 12.6, maxLat: 19.2, minLon: 76.75, maxLon: 84.85 },
      [
        { id: 'h-1', name: 'Apollo Hospital', category: 'hospital', subcategory: 'hospital', lat: 14.4430, lon: 79.9865 },
        { id: 'b-1', name: '', category: 'bus_stop', subcategory: 'bus_stop', lat: 14.4426, lon: 79.9870 }
      ],
      '2026.12.28'
    );
    const catalogJson = {
      schemaVersion: 1,
      regions: [{ ...pkg.manifest, downloadUrl: '/spatial-datasets/andhra-pradesh-in.json.gz' }]
    };

    const repo = new MemorySpatialRepository();
    const dm = new DatasetManager({
      repository: repo,
      regionManager: new RegionManager(),
      fetchImpl: async (url) => {
        if (url.endsWith('manifest.json')) {
          return { ok: true, status: 200, json: async () => catalogJson };
        }
        if (url.endsWith('andhra-pradesh-in.json.gz')) {
          return { ok: true, status: 200, arrayBuffer: async () => pkg.gz };
        }
        return { ok: false, status: 404 };
      }
    });

    const svc = new SpatialAwarenessService({
      storage: null,
      settings: { ...SpatialConfig.getDefaultSettings(), enabled: true, voiceEnabled: false },
      datasetManager: dm,
      locationProvider: new LocationProvider({ navigatorObj: {} })
    });
    await svc.init();

    const prov = await svc.autoProvisionFromCatalog('./spatial-datasets/manifest.json', ['andhra-pradesh-in']);
    assert.deepEqual(prov.provisioned, ['andhra-pradesh-in']);
    assert.equal(svc.getStatusSnapshot().loadedLandmarkCount, 2);

    // Manual coordinates without compass -> honest neutral 'nearby' without duplicating 'Hospital'
    svc.setManualLocation(14.4426, 79.9865, 0);
    const stationaryRes = await svc.answerOfflineLandmarkQuery('nearest hospital', { language: 'en' });
    assert.equal(stationaryRes.ok, true);
    assert.match(stationaryRes.spokenText, /^Apollo Hospital approximately/i);
    assert.doesNotMatch(stationaryRes.spokenText, /Hospital Apollo Hospital/i);

    // Moving northward -> clear directional cue 'ahead'
    svc.injectSimulatedFix({ lat: 14.4426, lon: 79.9865, heading: 0, speed: 1.4 });
    const movingRes = await svc.answerOfflineLandmarkQuery('nearest hospital', { language: 'en' });
    assert.equal(movingRes.ok, true);
    assert.match(movingRes.spokenText, /^Apollo Hospital ahead in approximately/i);
    await svc.dispose();
  });

  await t.test('12. Destination-directed ("navigate to X") & compass ("navigate north") voice navigation, arrival & stop', async () => {
    const spoken = [];
    const repo = new MemorySpatialRepository();
    const pkg = buildSignedPackage(
      'andhra-pradesh-in',
      'Andhra Pradesh, India',
      { minLat: 12.6, maxLat: 19.2, minLon: 76.75, maxLon: 84.85 },
      [
        { id: 'hosp-1', name: 'Apollo Hospital', category: 'hospital', subcategory: 'hospital', lat: 14.4444, lon: 79.9865 }, // ~200m north
        { id: 'sch-1', name: 'Govt High School', category: 'school', subcategory: 'school', lat: 14.4426, lon: 79.9885 }    // ~215m east
      ],
      '2026.12.28'
    );

    const dm = new DatasetManager({ repository: repo, regionManager: new RegionManager() });
    await dm.installFromBytes(new Uint8Array(pkg.gz), pkg.manifest);

    const svc = new SpatialAwarenessService({
      storage: null,
      settings: { ...SpatialConfig.getDefaultSettings(), enabled: true, voiceEnabled: true },
      datasetManager: dm,
      locationProvider: new LocationProvider({ navigatorObj: {} }),
      audioOptions: {
        speakImpl: (text, _item, done) => { spoken.push(text); done(); }
      }
    });
    await svc.init();
    svc.injectSimulatedFix({ lat: 14.4426, lon: 79.9865, heading: 0, speed: 1.2 });

    // 1. Named landmark navigation
    const startRes = await svc.startNavigationTo('Apollo Hospital', { language: 'en' });
    assert.equal(startRes.ok, true);
    assert.match(startRes.spokenText, /Starting offline navigation to Apollo Hospital/i);
    assert.match(startRes.spokenText, /straight ahead \(north\)/i);
    assert.equal(svc.getActiveNavigation().destinationLabel, 'Apollo Hospital');

    // 2. Arrival within <= 25m speaks arrival and clears active navigation
    await svc._handleLocationFix({ lat: 14.44435, lon: 79.9865, accuracy: 8, timestamp: Date.now(), isStationary: false, movementHeadingDeg: 0 });
    assert.equal(svc.getActiveNavigation(), null);
    assert.ok(spoken.some((s) => /arrived near Apollo Hospital/i.test(s)));

    // 3. Compass direction navigation ("east") detects Govt High School ~215m east
    svc.injectSimulatedFix({ lat: 14.4426, lon: 79.9865, heading: 90, speed: 1.2 });
    const compassRes = await svc.startNavigationTo('east', { language: 'en' });
    assert.equal(compassRes.ok, true);
    assert.match(compassRes.spokenText, /east/i);
    assert.match(compassRes.spokenText, /Govt High School/i);
    assert.equal(svc.getActiveNavigation().type, 'compass');

    // 4. Stop navigation cleanly
    const stopRes = svc.stopNavigation('en');
    assert.equal(stopRes.ok, true);
    assert.equal(stopRes.wasActive, true);
    assert.equal(svc.getActiveNavigation(), null);

    // 5. Companion routing respects toggle ON vs OFF
    const compCode = fs.readFileSync(path.join(__dirname, '../../assets/js/companion-controller.js'), 'utf8');
    const mockWin = {
      document: { readyState: 'loading', addEventListener: () => {}, getElementById: () => null },
      argusSpatialService: null
    };
    const loadComp = new Function('window', 'document', 'root', compCode);
    loadComp(mockWin, mockWin.document, mockWin);
    const comp = mockWin.argusCompanion;
    const called = [];
    mockWin.argusSpatialService = {
      featureFlagEnabled: true,
      getStatusSnapshot: () => ({ enabled: false, loadedLandmarkCount: 2, activeNavigation: null }),
      startNavigationTo: async (dest) => { called.push(dest); return { spokenText: 'ok' }; }
    };
    assert.equal(comp._tryOfflineLandmarkQuery('navigate to Apollo Hospital'), false);
    assert.equal(called.length, 0);

    mockWin.argusSpatialService.getStatusSnapshot = () => ({ enabled: true, loadedLandmarkCount: 2, activeNavigation: null });
    comp.speechService = { speak: (_t, cb) => { if (cb) cb(); }, isSupported: () => true };
    assert.equal(comp._tryOfflineLandmarkQuery('navigate to Apollo Hospital'), true);
    assert.deepEqual(called, ['Apollo Hospital']);

    await svc.dispose();
  });
});
