#!/usr/bin/env node
/**
 * Offline Spatial Awareness — Reproducible Performance Benchmark
 * Measures R-Tree index build time, indexed bounding-box search latency, distance + direction latency,
 * and end-to-end decision latency for 1,000, 10,000, and 100,000 landmarks on both:
 *   1. Packed Hilbert FlatRTreeIndex (Browser & Web Worker engine)
 *   2. SQLite R*Tree Virtual Table (`node:sqlite` Desktop engine)
 */
const { performance } = require('node:perf_hooks');
const { DatabaseSync } = require('node:sqlite');

const SpatialConfig = require('../config/spatialConfig.js');
const { FlatRTreeIndex, SQLiteRTreeIndex, SpatialSearchEngine } = require('../engine/spatialSearch.js');
const { LandmarkDetector } = require('../engine/landmarkDetector.js');
const DistanceCalc = require('../engine/distanceCalculator.js');

const CATEGORIES = Object.keys(SpatialConfig.LANDMARK_CATEGORIES);

function generateSyntheticLandmarks(count, denseClusterCount = 200) {
  // Spread realistically across Nellore AP bounds, plus dense 200-landmark downtown cluster
  const items = new Array(count);
  for (let i = 0; i < count; i++) {
    const isDense = i < denseClusterCount;
    const lat = isDense
      ? 14.4426 + (((i * 7919) % 1000) / 1000 - 0.5) * 0.004
      : 13.7 + ((i * 7919) % 10000) / 10000 * 1.4;
    const lon = isDense
      ? 79.9865 + (((i * 6271) % 1000) / 1000 - 0.5) * 0.004
      : 79.35 + ((i * 6271) % 10000) / 10000 * 0.9;
    items[i] = {
      id: `bench-${i}`,
      name: `Landmark ${i}`,
      category: CATEGORIES[i % CATEGORIES.length],
      subcategory: 'synthetic',
      lat,
      lon,
      point_source: 'synthetic'
    };
  }
  return items;
}

function buildSQLiteRTree(landmarks) {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA journal_mode=OFF; PRAGMA synchronous=OFF;');
  db.exec(`
    CREATE TABLE landmarks (
      rowid_key INTEGER PRIMARY KEY,
      id TEXT, name TEXT, category TEXT, subcategory TEXT,
      lat REAL, lon REAL, region_id TEXT, dataset_version TEXT, updated_at TEXT, point_source TEXT
    );
    CREATE VIRTUAL TABLE landmarks_rtree USING rtree(id, min_lat, max_lat, min_lon, max_lon);
  `);
  const insLm = db.prepare('INSERT INTO landmarks VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
  const insRt = db.prepare('INSERT INTO landmarks_rtree VALUES (?, ?, ?, ?, ?)');
  db.exec('BEGIN');
  for (let i = 0; i < landmarks.length; i++) {
    const l = landmarks[i];
    const rowId = i + 1;
    insLm.run(rowId, l.id, l.name, l.category, l.subcategory, l.lat, l.lon, 'bench', '1.0.0', '', 'synthetic');
    insRt.run(rowId, l.lat, l.lat, l.lon, l.lon);
  }
  db.exec('COMMIT');
  return db;
}

function percentile95(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))];
}

function avg(values) {
  return values.reduce((a, b) => a + b, 0) / values.length;
}

function runScaleBenchmark(count, denseClusterCount = 200) {
  const landmarks = generateSyntheticLandmarks(count, Math.min(denseClusterCount, Math.floor(count / 2)));
  const queries = 100;

  // 1. FlatRTreeIndex (Browser / Web Worker)
  const tBuild0 = performance.now();
  const flatIdx = new FlatRTreeIndex(landmarks);
  const flatBuildMs = performance.now() - tBuild0;

  const flatEngine = new SpatialSearchEngine({ index: flatIdx, cacheShiftMeters: 0 });
  const flatDetector = new LandmarkDetector({ searchEngine: flatEngine, config: SpatialConfig });

  const flatQueryTimes = [];
  const flatDetectTimes = [];
  let flatAvgHits = 0;

  for (let q = 0; q < queries; q++) {
    // Alternate between dense downtown cluster (around 14.4426, 79.9865) and broad regional sweep
    const lat = q % 2 === 0 ? 14.4426 + ((q % 5) - 2) * 0.0004 : 14.2 + (q % 10) * 0.02;
    const lon = q % 2 === 0 ? 79.9865 + ((q % 5) - 2) * 0.0004 : 79.6 + Math.floor(q / 10) * 0.02;
    const bbox = DistanceCalc.computeBoundingBox(lat, lon, 300);

    const tq0 = performance.now();
    const candidates = flatIdx.queryBoundingBox(bbox.minLat, bbox.minLon, bbox.maxLat, bbox.maxLon);
    flatQueryTimes.push(performance.now() - tq0);
    flatAvgHits += candidates.length;

    flatEngine.invalidateCache();
    const td0 = performance.now();
    flatDetector.detect(
      { lat, lon, accuracy: 12, timestamp: Date.now(), isStationary: false },
      { available: true, reliable: true, headingDeg: (q * 37) % 360 },
      { maxRadiusMeters: 300, enabledCategories: CATEGORIES }
    );
    flatDetectTimes.push(performance.now() - td0);
  }

  // 2. SQLite R*Tree (Desktop / Node)
  const tsBuild0 = performance.now();
  const db = buildSQLiteRTree(landmarks);
  const sqliteBuildMs = performance.now() - tsBuild0;
  const sqliteIdx = new SQLiteRTreeIndex(db);
  const sqliteEngine = new SpatialSearchEngine({ index: sqliteIdx, cacheShiftMeters: 0 });
  const sqliteDetector = new LandmarkDetector({ searchEngine: sqliteEngine, config: SpatialConfig });

  const sqliteQueryTimes = [];
  const sqliteDetectTimes = [];

  for (let q = 0; q < queries; q++) {
    // Alternate between dense downtown cluster (around 14.4426, 79.9865) and broad regional sweep
    const lat = q % 2 === 0 ? 14.4426 + ((q % 5) - 2) * 0.0004 : 14.2 + (q % 10) * 0.02;
    const lon = q % 2 === 0 ? 79.9865 + ((q % 5) - 2) * 0.0004 : 79.6 + Math.floor(q / 10) * 0.02;
    const bbox = DistanceCalc.computeBoundingBox(lat, lon, 300);

    const tq0 = performance.now();
    sqliteIdx.queryBoundingBox(bbox.minLat, bbox.minLon, bbox.maxLat, bbox.maxLon);
    sqliteQueryTimes.push(performance.now() - tq0);

    sqliteEngine.invalidateCache();
    const td0 = performance.now();
    sqliteDetector.detect(
      { lat, lon, accuracy: 12, timestamp: Date.now(), isStationary: false },
      { available: true, reliable: true, headingDeg: (q * 37) % 360 },
      { maxRadiusMeters: 300, enabledCategories: CATEGORIES }
    );
    sqliteDetectTimes.push(performance.now() - td0);
  }
  db.close();

  return {
    count,
    avgCandidatesPerQuery: Number((flatAvgHits / queries).toFixed(2)),
    flatRTree: {
      buildMs: Number(flatBuildMs.toFixed(2)),
      queryAvgMs: Number(avg(flatQueryTimes).toFixed(3)),
      queryP95Ms: Number(percentile95(flatQueryTimes).toFixed(3)),
      decisionAvgMs: Number(avg(flatDetectTimes).toFixed(3)),
      decisionP95Ms: Number(percentile95(flatDetectTimes).toFixed(3))
    },
    sqliteRTree: {
      buildMs: Number(sqliteBuildMs.toFixed(2)),
      queryAvgMs: Number(avg(sqliteQueryTimes).toFixed(3)),
      queryP95Ms: Number(percentile95(sqliteQueryTimes).toFixed(3)),
      decisionAvgMs: Number(avg(sqliteDetectTimes).toFixed(3)),
      decisionP95Ms: Number(percentile95(sqliteDetectTimes).toFixed(3))
    }
  };
}

if (require.main === module) {
  const sizes = [1000, 10000, 100000];
  const results = sizes.map(runScaleBenchmark);
  console.log(JSON.stringify(results, null, 2));
}

module.exports = { runScaleBenchmark };
