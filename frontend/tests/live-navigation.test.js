/**
 * Automated Test Suite for Argus.AI Live Navigation Module
 * Verifies:
 * - Joined-word normalization ("railwaystation" -> "railway station", "busstop" -> "bus stop")
 * - Uber/Rapido-style polyline interpolation & bearing math for blind-user avatar animation
 * - Strict PrioritySpeechQueue preemption (Safety > Navigation > Landmarks) with zero overlap
 * - Multilingual obstacle warning & landmark announcement formatting (EN / TE / HI)
 * - Voice launch routing in companion-controller.js ("Hey Argus, navigate to railwaystation")
 * - Complete protection of existing 6 module commands ("Open PathGuide", "Open Object Detection", etc.)
 * - Vercel route & static asset existence for /live-navigation
 */

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const LiveNav = require('../modules/live-navigation/app.js');

function loadCompanionController() {
  const code = fs.readFileSync(path.join(__dirname, '../assets/js/companion-controller.js'), 'utf8');
  const navUrls = [];
  const spoken = [];
  const mockWin = {
    location: { href: 'http://localhost:3000/?nointro=1' },
    document: { readyState: 'loading', addEventListener: () => {}, getElementById: () => null },
    fetch: null,
    argusSpatialService: null
  };
  const fn = new Function('window', 'document', 'root', code);
  fn(mockWin, mockWin.document, mockWin);
  const comp = mockWin.argusCompanion;
  comp.speechService = {
    speak: (text, cb) => { spoken.push(text); if (cb) cb(); },
    isSupported: () => true
  };
  comp._speakAndExecuteRoute = (_route, msg, url) => {
    spoken.push(msg);
    navUrls.push(url || (_route && _route.url));
  };
  return { comp, mockWin, navUrls, spoken };
}

describe('Live Navigation Module Suite', () => {

  test('1. Normalizes joined speech tokens like railwaystation and busstop', () => {
    assert.equal(LiveNav.normalizeDestinationQuery('railwaystation'), 'railway station');
    assert.equal(LiveNav.normalizeDestinationQuery('Nellore railwaystation.'), 'Nellore railway station');
    assert.equal(LiveNav.normalizeDestinationQuery('busstop'), 'bus stop');
    assert.equal(LiveNav.normalizeDestinationQuery('policestation'), 'police station');
    assert.equal(LiveNav.normalizeDestinationQuery('metrostation'), 'metro station');
  });

  test('2. Interpolates blind-user avatar smoothly along route polyline with bearing', () => {
    const pts = [
      { lat: 14.4400, lon: 79.9800 },
      { lat: 14.4450, lon: 79.9800 }, // north
      { lat: 14.4450, lon: 79.9850 }  // east
    ];
    const { cumulative, totalMeters } = LiveNav.buildCumulativeDistances(pts);
    assert.ok(totalMeters > 1000 && totalMeters < 1200);

    const start = LiveNav.interpolateAlongRoute(pts, cumulative, 0);
    assert.equal(start.lat, pts[0].lat);
    assert.ok(Math.abs(start.bearingDeg - 0) < 2, `Expected north bearing ~0, got ${start.bearingDeg}`);

    const midSecond = LiveNav.interpolateAlongRoute(pts, cumulative, cumulative[1] + 200);
    assert.equal(midSecond.segmentIndex, 1);
    assert.ok(Math.abs(midSecond.bearingDeg - 90) < 2, `Expected east bearing ~90, got ${midSecond.bearingDeg}`);

    const end = LiveNav.interpolateAlongRoute(pts, cumulative, totalMeters + 50);
    assert.equal(end.lat, pts[2].lat);
    assert.equal(end.lon, pts[2].lon);
  });

  test('3. PrioritySpeechQueue lets SAFETY preempt LANDMARK immediately with zero overlap', () => {
    let now = 1000;
    let cancels = 0;
    const activeStarts = [];
    const callbacks = [];

    const q = new LiveNav.PrioritySpeechQueue({
      nowFn: () => now,
      cancelFn: () => { cancels++; },
      speakFn: (entry, done) => {
        activeStarts.push(`${entry.tag}:${entry.text}`);
        callbacks.push(done);
      }
    });

    q.enqueue({ text: 'Apollo Hospital 120m right.', tier: LiveNav.TIER.LANDMARK, tag: 'LANDMARK' });
    assert.equal(activeStarts.length, 1);
    assert.equal(cancels, 0);

    // Person ahead (SAFETY tier) arrives while landmark is speaking -> preempts immediately!
    q.enqueue({
      text: 'Caution! Person very close ahead.',
      tier: LiveNav.TIER.SAFETY,
      tag: 'SAFETY',
      dedupeKey: 'obs-person-ahead-c',
      cooldownMs: 4500
    });
    assert.equal(cancels, 1);
    assert.equal(activeStarts[1], 'SAFETY:Caution! Person very close ahead.');

    // Duplicate spam within cooldown is suppressed
    const accepted = q.enqueue({
      text: 'Caution! Person very close ahead.',
      tier: LiveNav.TIER.SAFETY,
      tag: 'SAFETY',
      dedupeKey: 'obs-person-ahead-c',
      cooldownMs: 4500
    });
    assert.equal(accepted, false);

    // Allowed again after cooldown
    now += 5000;
    callbacks[1]();
    const acceptedAfter = q.enqueue({
      text: 'Caution! Person very close ahead.',
      tier: LiveNav.TIER.SAFETY,
      tag: 'SAFETY',
      dedupeKey: 'obs-person-ahead-c',
      cooldownMs: 4500
    });
    assert.equal(acceptedAfter, true);
  });

  test('4. Formats obstacle warnings and landmarks in English, Telugu, and Hindi', () => {
    assert.match(LiveNav.formatObstacleSpeech('person', 'ahead', true, 'en'), /Person very close ahead/i);
    assert.match(LiveNav.formatObstacleSpeech('person', 'ahead', true, 'te'), /వ్యక్తి/);
    assert.match(LiveNav.formatObstacleSpeech('person', 'ahead', true, 'hi'), /व्यक्ति/);

    assert.match(LiveNav.formatLandmarkSpeech({ name: 'City Hospital', category: 'hospital' }, 120, 'on your right', 'en'), /City Hospital.*120 m.*on your right/i);
    assert.match(LiveNav.formatLandmarkSpeech({ name: 'సిటీ ఆసుపత్రి', category: 'hospital' }, 120, 'మీ కుడి వైపు', 'te'), /సిటీ ఆసుపత్రి/);
    assert.match(LiveNav.formatLandmarkSpeech({ name: 'सिटी अस्पताल', category: 'hospital' }, 120, 'आपकी दाईं ओर', 'hi'), /सिटी अस्पताल/);
  });

  test('5. Companion voice launch handles "navigate to railwaystation" & protects existing 6 modules', async () => {
    const { comp, navUrls } = loadCompanionController();

    assert.equal(comp._extractNavigationDestination('navigate to railwaystation'), 'railway station');
    assert.equal(comp._extractNavigationDestination('take me to Apollo Hospital'), 'Apollo Hospital');
    assert.equal(comp._extractNavigationDestination('guide me to the nearest busstop'), 'bus stop');
    assert.equal(comp._extractNavigationDestination('navigate north'), 'north');

    // Existing module names must NEVER be hijacked
    assert.equal(comp._extractNavigationDestination('navigate to PathGuide'), null);
    assert.equal(comp._extractNavigationDestination('go to Night Vision'), null);
    assert.equal(comp._extractNavigationDestination('open Object Detection'), null);
    assert.equal(comp._extractNavigationDestination('stop navigation'), null);

    // End-to-end voice command launches Live Navigation map with normalized query
    comp.processVoiceCommand('navigate to railwaystation');
    assert.equal(navUrls.length, 1);
    assert.match(navUrls[0], /\/modules\/live-navigation\/index\.html\?destination=railway%20station&lang=en/);

    // Natural wake-word remainder also launches Live Navigation even if Spatial toggle is OFF
    navUrls.length = 0;
    const natRes = await comp.processNaturalVoiceCommand('navigate to railwaystation');
    assert.deepEqual(natRes, { liveNavigationLaunched: true });
    assert.equal(navUrls.length, 1);
    assert.match(navUrls[0], /destination=railway%20station/);
  });

  test('6. Live Navigation files and vercel.json alias route exist', () => {
    const rootDir = path.join(__dirname, '../..');
    assert.ok(fs.existsSync(path.join(rootDir, 'frontend/modules/live-navigation/index.html')));
    assert.ok(fs.existsSync(path.join(rootDir, 'frontend/modules/live-navigation/style.css')));
    assert.ok(fs.existsSync(path.join(rootDir, 'frontend/modules/live-navigation/app.js')));
    const html = fs.readFileSync(path.join(rootDir, 'frontend/modules/live-navigation/index.html'), 'utf8');
    assert.match(html, /maplibre-gl/);
    assert.match(html, /night-vision-core\.js/);
    assert.match(html, /coco-ssd/);
    assert.ok(fs.existsSync(path.join(rootDir, 'frontend/spatial-datasets/manifest.json')));
    assert.ok(fs.existsSync(path.join(rootDir, 'frontend/spatial-datasets/andhra-pradesh-in.json.gz')));
    const vercel = JSON.parse(fs.readFileSync(path.join(rootDir, 'vercel.json'), 'utf8'));
    assert.ok(vercel.routes.some((r) => r.dest === '/frontend/modules/live-navigation/index.html'));
    assert.ok(vercel.routes.some((r) => r.dest === '/frontend/spatial-datasets/$1'));
  });

  test('7. Gemini pathguide classification for "navigate to railway station" launches Live Navigation, not bare PathGuide Pro', async () => {
    const { comp, navUrls } = loadCompanionController();

    const destIntent = {
      intent: 'navigation',
      targetModule: 'pathguide',
      confidence: 0.96,
      detectedLanguage: 'en',
      responseLanguage: 'en',
      transcript: 'Hey Argus, navigate to railway station',
      response: 'Starting navigation.'
    };
    const validated1 = comp._validateClientIntent(destIntent);
    const res1 = await comp._executeIntentResult(validated1, validated1.transcript, null);
    assert.equal(res1.liveNavigationLaunched, true);
    assert.equal(navUrls.length, 1);
    assert.match(navUrls[0], /\/modules\/live-navigation\/index\.html\?destination=railway%20station&lang=en/);

    // Explicit PathGuide Pro request without a destination still opens PathGuide Pro!
    navUrls.length = 0;
    const modIntent = {
      intent: 'navigation',
      targetModule: 'pathguide',
      confidence: 0.95,
      detectedLanguage: 'en',
      responseLanguage: 'en',
      transcript: 'Open PathGuide Pro',
      response: 'Starting PathGuide Pro.'
    };
    const validated2 = comp._validateClientIntent(modIntent);
    await comp._executeIntentResult(validated2, validated2.transcript, null);
    assert.equal(navUrls.length, 1);
    assert.equal(navUrls[0], './modules/night-vision/index.html');
  });

  test('8. Dashboard displays GPS Navigation card & real bundled Nellore OSM dataset powers instant search', () => {
    const zlib = require('node:zlib');
    const rootDir = path.join(__dirname, '../..');

    // Dashboard UI/UX contains visible GPS Navigation card
    const dashHtml = fs.readFileSync(path.join(rootDir, 'frontend/index.html'), 'utf8');
    assert.match(dashHtml, /id="launcher-live-nav"/);
    assert.match(dashHtml, /href="\.\/modules\/live-navigation\/index\.html"/);
    assert.match(dashHtml, /GPS Navigation/);

    // Live Navigation UI exposes dataset pill, autocomplete dropdown & GPS fallback controls
    const navHtml = fs.readFileSync(path.join(rootDir, 'frontend/modules/live-navigation/index.html'), 'utf8');
    for (const id of ['dest-suggestions', 'dataset-pill', 'gps-fallback-bar', 'btn-retry-gps', 'btn-start-dataset', 'btn-pick-start-map']) {
      assert.ok(navHtml.includes(`id="${id}"`), `Missing #${id} in live-navigation/index.html`);
    }

    // Service worker cache bumped so browsers pick up the new card & JS
    const sw = fs.readFileSync(path.join(rootDir, 'frontend/sw.js'), 'utf8');
    assert.match(sw, /argus-spatial-shell-v([3-9]|\d{2,})/);

    // Real bundled Nellore dataset (888 OSM landmarks) decompresses and returns ranked nearby hits
    const gzBuf = fs.readFileSync(path.join(rootDir, 'frontend/spatial-datasets/nellore-ap-in.json.gz'));
    const parsed = JSON.parse(zlib.gunzipSync(gzBuf).toString('utf8'));
    assert.ok(Array.isArray(parsed.landmarks) && parsed.landmarks.length > 500);

    const nelloreCenter = { lat: 14.4426, lon: 79.9865 };
    const railHits = LiveNav.searchDatasetLandmarks(parsed.landmarks, 'railwaystation', nelloreCenter, 5);
    assert.ok(railHits.length >= 1, 'Expected at least 1 railway station in Nellore dataset');
    assert.ok(railHits[0].name.toLowerCase().includes('nellore') || railHits[0].category === 'railway_station');

    const hospHits = LiveNav.searchDatasetLandmarks(parsed.landmarks, 'hospital', nelloreCenter, 5);
    assert.ok(hospHits.length >= 2, 'Expected hospitals in Nellore dataset');
    assert.ok(hospHits[0].distMeters <= hospHits[1].distMeters, 'Expected distance-sorted results for equal score');
  });

  test('9. Complete Nellore pack (4,880+ locations) loads & 50km bound prevents 572km Bengaluru/Kerala jumps', () => {
    const zlib = require('node:zlib');
    const rootDir = path.join(__dirname, '../..');
    const fullGz = fs.readFileSync(path.join(rootDir, 'frontend/spatial-datasets/nellore-full-places.json.gz'));
    const fullData = JSON.parse(zlib.gunzipSync(fullGz).toString('utf8'));
    assert.ok(Array.isArray(fullData.landmarks) && fullData.landmarks.length >= 4000, `Expected >=4000 Nellore entries, got ${fullData.landmarks.length}`);

    // Combine ALL 6 South India packs + complete Nellore pack (~264k records)
    const pool = [...fullData.landmarks];
    for (const f of fs.readdirSync(path.join(rootDir, 'frontend/spatial-datasets')).filter((n) => n.endsWith('.json.gz') && n !== 'nellore-full-places.json.gz')) {
      const p = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(rootDir, 'frontend/spatial-datasets', f))).toString('utf8'));
      pool.push(...p.landmarks);
    }

    const nelloreCenter = { lat: 14.4426, lon: 79.9865 };
    const hits = LiveNav.searchDatasetLandmarks(pool, 'narayana engineering College', nelloreCenter, 5, { maxDistanceMeters: 50000 });
    for (const h of hits) {
      assert.ok(h.distMeters <= 50000, `Unexpected distant match ${h.name} at ${Math.round(h.distMeters)}m`);
    }

    // Explicit city query still searches across South India
    const blrHits = LiveNav.searchDatasetLandmarks(pool, 'Bangalore Kidney Foundation', nelloreCenter, 3, { maxDistanceMeters: 50000 });
    assert.ok(blrHits.length >= 1, 'Expected explicit city query to bypass 50km local clamp');
  });
});
