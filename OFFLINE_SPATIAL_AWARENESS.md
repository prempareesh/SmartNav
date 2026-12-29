# Offline Spatial Awareness — SmartNav (Argus.AI) Technical Architecture & Guide

## 1. Existing Architecture Inspection & Integration Points

Before introducing Offline Spatial Awareness, SmartNav consisted of:
- **Frontend (`frontend/`):** Vanilla HTML/CSS/ES5+ UMD JavaScript (`index.html`, `assets/js/argus-shared.js`, `companion-controller.js`, `sos-controller.js`, `voice-profile-core.js`, `profile-setup-ui.js`) plus 7 independent camera/assistive modules (`frontend/modules/*`: PathGuide Pro, Object Detection Pro, VisionAid AI, Queue Detector, Optima Vision, Night Vision, Staircase Detection).
- **Backend (`backend/api/`):** Vercel Node.js (`22.x`) serverless endpoints (`/api/voice-intent`, `/api/vision`, `/api/staircase/analyze`, `/api/config`, `/api/sos`).
- **Audio & Priority Constraints:**
  - Real-time obstacle speech alerts (`frontend/modules/night-vision/script.js` + `ArgusShared.speech`) and Emergency SOS alerts (`sos-controller.js`) run locally via native `window.speechSynthesis`.
  - No previous landmark database or IndexedDB spatial store existed (`localStorage` is used strictly for small user profile preferences, emergency contacts, and language settings).
- **Least Invasive Integration Points:**
  1. **Feature Flag & Settings Modal:** Attached inside existing `#argus-profile-card` (accessed via footer **Settings** or header Profile button) only when `SpatialConfig.FEATURE_FLAG_DEFAULT` is enabled. When disabled, zero DOM nodes are injected and zero spatial listeners attach.
  2. **Audio Safety Priority:** Uses `ArgusShared.speech.speak(..., { priority: false })` gated by `PriorityManager`, which yields whenever `window.speechSynthesis.speaking`, `#sos-modal-overlay.active`, or companion voice interaction is active, and clears pending Tier 3–5 announcements when Tier 1 (obstacles) or Tier 2 (SOS) alerts trigger.
  3. **Script Registration:** Appended cleanly at the bottom of `frontend/index.html` plus `frontend/spatial-awareness/ui/spatialSettings.css` in `<head>`, plus optional scoped `/sw.js` registered only when enabled by the user on a secure context (`HTTPS` / `localhost`).

---

## 2. Newly Created & Modified Files

### Newly Created Files
- `frontend/spatial-awareness/config/spatialConfig.js` — Master feature flag, 14 landmark categories (EN/TE/HI), proximity thresholds (`[500, 300, 200, 100, 50, 25]`), directional sectors, accuracy/drift limits, and ODbL attribution.
- `frontend/spatial-awareness/engine/distanceCalculator.js` — WGS-84 Haversine distance, bounding-box expansion, and accuracy-scaled rounding.
- `frontend/spatial-awareness/engine/bearingCalculator.js` — Initial great-circle bearing, signed `(-180, 180]` angular delta with `0°/360°` wraparound handling, and sector classification (`ahead`, `front_left`, `front_right`, `left`, `right`, `behind`, `nearby`).
- `frontend/spatial-awareness/engine/spatialSearch.js` — Packed Hilbert-sorted TypedArray R-Tree (`FlatRTreeIndex`), Node/Desktop SQLite `R*Tree` adapter (`SQLiteRTreeIndex`), and movement-thresholded query cache (`SpatialSearchEngine`).
- `frontend/spatial-awareness/engine/landmarkDetector.js` — Bounding-box shortlist → Haversine filter → heading-safe sector classification → threshold crossing & category priority sorting.
- `frontend/spatial-awareness/engine/spatialWorker.js` — Off-main-thread Web Worker running `FlatRTreeIndex` + `LandmarkDetector`.
- `frontend/spatial-awareness/location/locationFilter.js` — Coordinate validation, stale-fix rejection, accuracy gate, stationary drift suppression, jump filtering, and movement heading derivation.
- `frontend/spatial-awareness/location/headingProvider.js` — Prefers verified GPS movement heading when walking; falls back to circular `(sin, cos)` EMA compass smoothing; emits `reliable: false` when stationary without compass.
- `frontend/spatial-awareness/location/locationProvider.js` — Adaptive `watchPosition`, `PERMISSION_DENIED`/`GPS_UNAVAILABLE` handling, external GNSS fix injection, manual coordinates, and clearly flagged `isSimulated: true` developer mode.
- `frontend/spatial-awareness/audio/priorityManager.js` — 5-tier safety hierarchy (`1: Obstacles`, `2: SOS`, `3: Crossings/Signals`, `4: Important Landmarks`, `5: General POIs`).
- `frontend/spatial-awareness/audio/announcementQueue.js` — Bounded queue (`maxLength: 8`, `maxAgeMs: 12000`) with deduplication and Tier 1/2 preemption.
- `frontend/spatial-awareness/audio/announcementManager.js` — Cooldown (`90s`), closer-threshold re-triggering, direction-change re-announcing (`>= 40°`), offline `speechSynthesis` playback in EN/TE/HI.
- `frontend/spatial-awareness/data/spatialRepository.js` — Platform-adaptive persistence: Browser IndexedDB (`argus_spatial_offline_v1`) + OPFS detection, Desktop OS app-data filesystem (`~/Library/Application Support/SmartNav/spatial-datasets` on macOS), and atomic `staging → commit` swap.
- `frontend/spatial-awareness/data/regionManager.js` — Manifest validator, area-sorted automatic region matching, outside-coverage detection, and semver update checking.
- `frontend/spatial-awareness/data/datasetManager.js` — Streaming download + `Range` resumption for interrupted downloads, SHA-256 verification, decompression-bomb size cap, local `.json`/`.json.gz` import, and multi-region management.
- `frontend/spatial-awareness/services/spatialAwarenessService.js` — Orchestration lifecycle (`init`, `enable`, `disable`, `reloadInstalledDatasets`, `dispose`).
- `frontend/spatial-awareness/ui/regionDownloader.js` — Region listing, storage consumption display, local package import, and removal controls.
- `frontend/spatial-awareness/ui/spatialSettings.js` & `spatialSettings.css` — Collapsible accessibility section rendered inside `#argus-profile-card`.
- `frontend/spatial-awareness/ui/spatialBootstrap.js` — Non-invasive runtime boot & opt-in Service Worker registration.
- `frontend/spatial-awareness/tests/spatial-awareness.test.js` & `benchmark.js` — Automated suite & 1k/10k/100k benchmarks.
- `frontend/sw.js` — Scoped network-first/offline-fallback shell Service Worker (excludes `/api/*`).
- `tools/osm-dataset-generator/extract_osm.py` — Standalone Python 3.9+ stdlib OpenStreetMap extractor generating `.json.gz`, `.sqlite` (`R*Tree`), and SHA-256 manifests.

### Modified Files & Reasons
- `frontend/index.html` — Included `spatialSettings.css` and `spatial-awareness/` scripts cleanly at page bottom.
- `vercel.json` — Added static build & routing entries for `/spatial-awareness/*` and `/sw.js`.
- `backend/package.json` — Added `../frontend/spatial-awareness/tests/*.test.js` to `npm test`.
- `.gitignore` & `.vercelignore` — Excluded downloaded OpenStreetMap archives (`osm-downloads/`), generated packages (`spatial-datasets/`), `.shp.zip`, `.osm.pbf`, and `.sqlite` files from Git and Vercel bundles.

---

## 3. Dependencies & Footprint

- **External Dependencies Added:** **0** (zero npm or pip packages added). Uses built-in Node (`22.x`/`25.x`), Python 3.9 (`sqlite3` with R*Tree, `zlib`, `zipfile`, `struct`), and Web Platform APIs (`IndexedDB`, `DecompressionStream`, `Web Crypto`, `Geolocation`, `speechSynthesis`).
- **Source Footprint Added:** **218,950 bytes (~214 KB)** across source modules, generator tool, and service worker (excluding automated tests/benchmarks). Downloaded OpenStreetMap archives and generated datasets live outside Git version control.

---

## 4. Generating & Updating Regional Datasets (OpenStreetMap ODbL)

Supported raw inputs:
- **Geofabrik Shapefile ZIP** (`southern-zone-latest-free.shp.zip`, covering **Andhra Pradesh**, **Tamil Nadu**, Karnataka, Kerala, Telangana, Puducherry from `https://download.geofabrik.de/asia/india/southern-zone.html`)
- **Raw OpenStreetMap XML** (`.osm` or `.osm.gz`, including mapped facility `entrance=main|yes|public` nodes, ways, and relations)

Run locally outside Git source:
```bash
python3 tools/osm-dataset-generator/extract_osm.py \
  --input osm-downloads/southern-zone-latest-free.shp.zip \
  --output-dir "$HOME/Library/Application Support/SmartNav/spatial-datasets" \
  --regions nellore-ap-in andhra-pradesh-in tamil-nadu-in
```

### Transferring Datasets Between Devices Offline (Scenario C)
1. Copy the desired `<regionId>.json.gz` (for Web import) or `<regionId>.sqlite` (for Desktop) and `<regionId>.manifest.json` onto a USB drive, AirDrop, or local folder.
2. On the target device (with **zero internet**):
   - Open SmartNav → **Settings** → **🧭 Offline Spatial Awareness (Landmarks)**
   - Click **Import Offline Dataset (.json.gz / .json)** and select `<regionId>.json.gz`.
   - `DatasetManager` verifies decompression safety bounds and schema, stages the data, and commits atomically to browser IndexedDB.

---

## 5. Offline Testing Instructions

1. Start SmartNav locally over `http://localhost` (e.g., `npx serve frontend` or `python3 -m http.server 8080 --directory frontend`) — **`localhost` or `https://` is required** for Geolocation, IndexedDB, OPFS, and Service Worker APIs.
2. Open **Settings → 🧭 Offline Spatial Awareness** and import `nellore-ap-in.json.gz`.
3. Turn on **Enable offline landmark awareness** (registers `/sw.js`).
4. In Chrome/Edge/Safari DevTools → **Network → Offline** (disconnect Wi-Fi/ethernet):
   - Reload the page: the offline shell loads from Service Worker cache and IndexedDB loads the regional dataset with zero network calls.
   - Use **Manual Location / Developer Simulation** (e.g., Nellore coordinates `14.4426, 79.9865`) or DevTools Sensors override to verify threshold announcements.

---

## 6. Real Dataset Storage & Performance Benchmarks

### A. Downloaded Raw Archive & Extracted Regional Datasets (Geofabrik Southern Zone, Dec 28 2026)

- **Raw Downloaded Archive (gitignored & `.vercelignore`d):** `osm-downloads/southern-zone-latest-free.shp.zip` (`1,183 MiB` / `1,240,614,389` bytes covering South India including Andhra Pradesh & Tamil Nadu)
- **Generated Packages (`spatial-datasets/`, gitignored & `.vercelignore`d):**

| Region ID | Area Name | Landmarks Extracted | Compressed `.json.gz` | Uncompressed JSON | SQLite `R*Tree` `.sqlite` | SHA-256 (`.json.gz`) |
| :--- | :--- | ---: | ---: | ---: | ---: | :--- |
| `nellore-ap-in` | Nellore District, AP | 888 | 22,040 B (~21.5 KB) | 229,611 B (~224 KB) | 188 KB | `28995d60a3f8...` |
| `andhra-pradesh-in` | Andhra Pradesh | 55,586 | 1,287,368 B (~1.23 MB) | 14,472,405 B (~13.8 MB) | 11 MB | `f857ef8e9c4f...` |
| `tamil-nadu-in` | Tamil Nadu | 80,299 | 1,893,099 B (~1.81 MB) | 20,553,270 B (~19.6 MB) | 15 MB | `edec0b6e094a...` |
| `telangana-in` | Telangana | 17,179 | 414,222 B (~405 KB) | 4,418,398 B (~4.2 MB) | 3.2 MB | `728a6def2e46...` |
| `karnataka-in` | Karnataka | 48,501 | 1,126,498 B (~1.07 MB) | 12,394,742 B (~11.8 MB) | 9.0 MB | `ef0bea02264c...` |
| `kerala-in` | Kerala | 56,620 | 1,404,916 B (~1.34 MB) | 14,370,807 B (~13.7 MB) | 10 MB | `badd493abe4f...` |

When running locally against `./spatial-datasets/manifest.json`, SmartNav automatically preloads `andhra-pradesh-in`, `tamil-nadu-in`, and `telangana-in` (`153,064` real landmarks, `~3.44 MB` compressed) directly into browser IndexedDB on first load without prompting the user to upload files manually; `karnataka-in`, `kerala-in`, and `nellore-ap-in` remain ready for one-click install in Settings.

### B. Measured Spatial Query & Decision Latency (Real OSM Packs — 500 m radius)

- **Nellore AP (`14.4426, 79.9865`, 888 landmarks):** FlatRTree build `2.01 ms`, detect **`0.641 ms`** | SQLite R\*Tree detect **`0.123 ms`** (2 matches)
- **Vijayawada AP (`16.5062, 80.6480`, 55,586 landmarks):** FlatRTree build `17.89 ms`, detect **`0.271 ms`** | SQLite R\*Tree detect **`0.330 ms`** (12 matches)
- **Chennai TN (`13.0827, 80.2707`, 80,299 landmarks):** FlatRTree build `41.23 ms`, detect **`0.156 ms`** | SQLite R\*Tree detect **`4.454 ms`** (10 matches)

### C. Measured Synthetic Scale Benchmarks (`benchmark.js` — 100 queries per scale)

| Landmark Count | FlatRTree Build | FlatRTree Query (Avg / P95) | FlatRTree Total Decision (Avg / P95) | SQLite R\*Tree Build | SQLite R\*Tree Query (Avg / P95) | SQLite R\*Tree Total Decision (Avg / P95) |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 1,000 | 3.27 ms | 0.004 ms / 0.005 ms | 0.008 ms / 0.010 ms | 3.74 ms | 0.002 ms / 0.003 ms | 0.003 ms / 0.006 ms |
| 10,000 | 3.53 ms | 0.006 ms / 0.001 ms | 0.003 ms / 0.010 ms | 39.27 ms | 0.003 ms / 0.008 ms | 0.004 ms / 0.013 ms |
| 100,000 | 45.69 ms | 0.001 ms / 0.002 ms | 0.005 ms / 0.035 ms | 436.65 ms | 0.007 ms / 0.047 ms | 0.012 ms / 0.070 ms |

All measured query (`< 30 ms`), distance/direction (`< 20 ms`), and total decision (`< 100 ms`) latencies remain far under target bounds, and spatial work executes asynchronously / off-main-thread (`spatialWorker.js`) so camera detection FPS is unaffected.

---

## 7. Known Limitations, Representative Points & Browser Caveats

- **Entrance vs Representative Point Accuracy:** When parsing `.osm`/`.osm.gz` XML, `extract_osm.py` explicitly prefers mapped `entrance=yes|main|public` / `role="entrance"` nodes on large facilities (hospitals, colleges, stations). When extracting from Geofabrik `.shp.zip` polygon layers (`gis_osm_pois_a_free_1`), individual entrance nodes are not linked to parent polygons in the shapefile layer, so the polygon's geometric centroid (`point_source: polygon_centroid`) is recorded; large campuses (universities, railway junctions, district hospitals) may therefore have an offset between their center coordinate and road-side gate.
- **Straight-Line vs Road-Network Distance:** All distances use WGS-84 Haversine straight-line distance (`"approximately X metres"`). Offline landmark awareness never implies a sidewalk, crossing, or route is safe or connected along a walkable road.
- **Boundary Clipping:** Built-in regional presets (`nellore-ap-in`, `andhra-pradesh-in`, `tamil-nadu-in`) clip via rectangular lat/lon bounding boxes, so border zones include nearby border towns from adjacent states (e.g., Tirupati/Puducherry border areas). Supply polygon boundary filtering if strict administrative border exclusion is needed.
- **Web Browser Offline & Background Constraints:**
  - `navigator.geolocation`, `DeviceOrientationEvent`, IndexedDB, and Service Workers require a **secure context** (`HTTPS` or `http://localhost`).
  - Mobile browsers (especially iOS Safari and Chrome on Android) throttle or suspend JavaScript and `watchPosition` when the browser tab is backgrounded or screen is locked; continuous background GPS requires native mobile/PWA wrapper support.
  - Web `DecompressionStream('gzip')` is supported in Chrome 80+, Edge 80+, Safari 16.4+, and Firefox 113+. Older browsers without `DecompressionStream` must import uncompressed `.json` regional files.
  - Native offline `speechSynthesis` voice quality for Telugu (`te-IN`) and Hindi (`hi-IN`) depends on whether OS offline TTS voice packs are installed on the device.
- **Unverified Live Hardware Checks in This Environment:** Automated tests (`node:test`) verify logic, mocks, IndexedDB/NodeFS storage, SQLite R*Tree, and Python OSM extraction; physical mobile walking trials with live device GPS, hardware compass, and OS screen lock were not run in this headless environment.

---

## 8. Disabling or Removing Offline Spatial Awareness

- **Instant Feature-Flag Disable:** Set `FEATURE_FLAG_DEFAULT = false` in `frontend/spatial-awareness/config/spatialConfig.js` (or toggle off in Settings). No UI nodes, listeners, IndexedDB writes, or Service Worker registrations occur when disabled.
- **Full Removal:**
  1. Remove the `spatial-awareness/` `<script>` and `<link>` tags added at the end of `frontend/index.html`.
  2. Delete `frontend/spatial-awareness/`, `frontend/sw.js`, and `tools/osm-dataset-generator/`.
  3. Revert the static entries in `vercel.json`, `backend/package.json`, `.gitignore`, and `.vercelignore`.
  4. Delete local cached folders `osm-downloads/` and `spatial-datasets/` (`~/Library/Application Support/SmartNav/spatial-datasets/`).

---
Data © OpenStreetMap contributors (ODbL).
