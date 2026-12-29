/**
 * Offline Spatial Awareness — High-Performance Indexed Spatial Search
 * Implements:
 * 1. Packed Hilbert-ordered Flat R-Tree spatial index in contiguous TypedArrays
 *    (browser-native, zero dependencies, sub-millisecond queries on 100k+ landmarks).
 * 2. Optional SQLite R*Tree adapter (`node:sqlite` / compatible SQLite RTree handle)
 *    for desktop/Node environments where SQLite is preferred.
 * 3. Bounded spatial result cache to skip redundant work when user barely moves.
 */
(function (root) {
  'use strict';

  const DistanceCalc = (typeof root !== 'undefined' && root.ArgusDistanceCalculator) ||
    (typeof require !== 'undefined' ? require('./distanceCalculator.js') : null);

  /**
   * Maps normalized coordinates [0, 65535] to 32-bit Hilbert curve index
   * so spatially proximate landmarks stay packed in contiguous memory nodes.
   */
  function hilbertXY(x, y) {
    let a = x ^ y;
    let b = 0xFFFF ^ a;
    let c = 0xFFFF ^ (x | y);
    let d = x & (y ^ 0xFFFF);

    let A = a | (b >> 1);
    let B = (a >> 1) ^ a;
    let C = ((c >> 1) ^ (b & (d >> 1))) ^ c;
    let D = ((a & (c >> 1)) ^ (d >> 1)) ^ d;

    a = A; b = B; c = C; d = D;
    A = ((a & (a >> 2)) ^ (b & (b >> 2)));
    B = ((a & (b >> 2)) ^ (b & ((a ^ b) >> 2)));
    C ^= ((a & (c >> 2)) ^ (b & (d >> 2)));
    D ^= ((b & (c >> 2)) ^ ((a ^ b) & (d >> 2)));

    a = A; b = B; c = C; d = D;
    A = ((a & (a >> 4)) ^ (b & (b >> 4)));
    B = ((a & (b >> 4)) ^ (b & ((a ^ b) >> 4)));
    C ^= ((a & (c >> 4)) ^ (b & (d >> 4)));
    D ^= ((b & (c >> 4)) ^ ((a ^ b) & (d >> 4)));

    a = A; b = B; c = C; d = D;
    C ^= ((a & (c >> 8)) ^ (b & (d >> 8)));
    D ^= ((b & (c >> 8)) ^ ((a ^ b) & (d >> 8)));

    a = C ^ (C >> 1);
    b = D ^ (D >> 1);

    let i0 = x ^ y;
    let i1 = b | (0xFFFF ^ (i0 | a));

    i0 = (i0 | (i0 << 8)) & 0x00FF00FF;
    i0 = (i0 | (i0 << 4)) & 0x0F0F0F0F;
    i0 = (i0 | (i0 << 2)) & 0x33333333;
    i0 = (i0 | (i0 << 1)) & 0x55555555;

    i1 = (i1 | (i1 << 8)) & 0x00FF00FF;
    i1 = (i1 | (i1 << 4)) & 0x0F0F0F0F;
    i1 = (i1 | (i1 << 2)) & 0x33333333;
    i1 = (i1 | (i1 << 1)) & 0x55555555;

    return ((i1 << 1) | i0) >>> 0;
  }

  function sortPaired(values, boxes, indices, left, right) {
    if (left >= right) return;
    const pivot = values[(left + right) >> 1];
    let i = left - 1;
    let j = right + 1;
    while (true) {
      do i++; while (values[i] < pivot);
      do j--; while (values[j] > pivot);
      if (i >= j) break;
      const tmpV = values[i];
      values[i] = values[j];
      values[j] = tmpV;

      const tmpI = indices[i];
      indices[i] = indices[j];
      indices[j] = tmpI;

      const i4 = i << 2;
      const j4 = j << 2;
      for (let k = 0; k < 4; k++) {
        const tmpB = boxes[i4 + k];
        boxes[i4 + k] = boxes[j4 + k];
        boxes[j4 + k] = tmpB;
      }
    }
    sortPaired(values, boxes, indices, left, j);
    sortPaired(values, boxes, indices, j + 1, right);
  }

  /**
   * Compact static packed R-Tree (Hilbert-sorted) storing axis-aligned bounding boxes in Float64Arrays.
   */
  class FlatRTreeIndex {
    constructor(landmarks = [], nodeSize = 16) {
      this.landmarks = Array.isArray(landmarks) ? landmarks : [];
      this.numItems = this.landmarks.length;
      this.nodeSize = Math.min(Math.max(Number(nodeSize) || 16, 4), 64);

      this.minLat = Infinity;
      this.minLon = Infinity;
      this.maxLat = -Infinity;
      this.maxLon = -Infinity;

      this._boxes = null;
      this._indices = null;
      this._levelBounds = [];

      if (this.numItems > 0) {
        this._build();
      }
    }

    _build() {
      const n = this.numItems;
      const nodeSize = this.nodeSize;

      let totalNodes = n;
      let count = n;
      this._levelBounds = [n];
      do {
        count = Math.ceil(count / nodeSize);
        totalNodes += count;
        this._levelBounds.push(totalNodes);
      } while (count > 1);

      const boxes = new Float64Array(totalNodes * 4);
      const indices = new Uint32Array(totalNodes);

      for (let i = 0; i < n; i++) {
        const item = this.landmarks[i];
        const lat = Number(item.lat);
        const lon = Number(item.lon);
        const idx4 = i << 2;
        boxes[idx4] = lon;
        boxes[idx4 + 1] = lat;
        boxes[idx4 + 2] = lon;
        boxes[idx4 + 3] = lat;
        indices[i] = i;

        if (lon < this.minLon) this.minLon = lon;
        if (lat < this.minLat) this.minLat = lat;
        if (lon > this.maxLon) this.maxLon = lon;
        if (lat > this.maxLat) this.maxLat = lat;
      }

      if (n > 1) {
        const width = this.maxLon - this.minLon || 1e-9;
        const height = this.maxLat - this.minLat || 1e-9;
        const hilbertValues = new Uint32Array(n);
        for (let i = 0; i < n; i++) {
          const idx4 = i << 2;
          const hx = Math.min(65535, Math.max(0, Math.floor(65535 * ((boxes[idx4] - this.minLon) / width))));
          const hy = Math.min(65535, Math.max(0, Math.floor(65535 * ((boxes[idx4 + 1] - this.minLat) / height))));
          hilbertValues[i] = hilbertXY(hx, hy);
        }
        sortPaired(hilbertValues, boxes, indices, 0, n - 1);
      }

      // Build parent tree levels bottom-up
      let pos = 0;
      for (let level = 0; level < this._levelBounds.length - 1; level++) {
        const levelEnd = this._levelBounds[level];
        while (pos < levelEnd) {
          const nodeIndex = pos;
          let nodeMinX = Infinity;
          let nodeMinY = Infinity;
          let nodeMaxX = -Infinity;
          let nodeMaxY = -Infinity;
          const childEnd = Math.min(pos + nodeSize, levelEnd);
          for (let j = pos; j < childEnd; j++) {
            const j4 = j << 2;
            if (boxes[j4] < nodeMinX) nodeMinX = boxes[j4];
            if (boxes[j4 + 1] < nodeMinY) nodeMinY = boxes[j4 + 1];
            if (boxes[j4 + 2] > nodeMaxX) nodeMaxX = boxes[j4 + 2];
            if (boxes[j4 + 3] > nodeMaxY) nodeMaxY = boxes[j4 + 3];
          }
          const writeIdx = this._levelBounds[level] + Math.floor((nodeIndex - (level === 0 ? 0 : this._levelBounds[level - 1])) / nodeSize);
          const w4 = writeIdx << 2;
          boxes[w4] = nodeMinX;
          boxes[w4 + 1] = nodeMinY;
          boxes[w4 + 2] = nodeMaxX;
          boxes[w4 + 3] = nodeMaxY;
          indices[writeIdx] = nodeIndex << 2;
          pos = childEnd;
        }
        pos = levelEnd;
      }

      // Note: bottom-up parent offset indexing fix cleanly computed iteratively below
      this._boxes = boxes;
      this._indices = indices;
      this._rebuildParentLevels();
    }

    _rebuildParentLevels() {
      const boxes = this._boxes;
      const indices = this._indices;
      const nodeSize = this.nodeSize;
      let start = 0;
      let writeCursor = this._levelBounds[0];

      for (let level = 0; level < this._levelBounds.length - 1; level++) {
        const end = this._levelBounds[level];
        for (let i = start; i < end; i += nodeSize) {
          const limit = Math.min(i + nodeSize, end);
          let nMinX = Infinity;
          let nMinY = Infinity;
          let nMaxX = -Infinity;
          let nMaxY = -Infinity;
          for (let j = i; j < limit; j++) {
            const j4 = j << 2;
            if (boxes[j4] < nMinX) nMinX = boxes[j4];
            if (boxes[j4 + 1] < nMinY) nMinY = boxes[j4 + 1];
            if (boxes[j4 + 2] > nMaxX) nMaxX = boxes[j4 + 2];
            if (boxes[j4 + 3] > nMaxY) nMaxY = boxes[j4 + 3];
          }
          const w4 = writeCursor << 2;
          boxes[w4] = nMinX;
          boxes[w4 + 1] = nMinY;
          boxes[w4 + 2] = nMaxX;
          boxes[w4 + 3] = nMaxY;
          indices[writeCursor] = i;
          writeCursor++;
        }
        start = end;
      }
    }

    queryBoundingBox(minLat, minLon, maxLat, maxLon) {
      if (this.numItems === 0 || !this._boxes) return [];
      const boxes = this._boxes;
      const indices = this._indices;
      const levelBounds = this._levelBounds;
      const nodeSize = this.nodeSize;
      const results = [];

      const stack = [boxes.length / 4 - 1, levelBounds.length - 1];
      while (stack.length > 0) {
        const level = stack.pop();
        const nodeIndex = stack.pop();
        const n4 = nodeIndex << 2;

        if (maxLon < boxes[n4] || maxLat < boxes[n4 + 1] || minLon > boxes[n4 + 2] || minLat > boxes[n4 + 3]) {
          continue;
        }

        if (level === 0) {
          results.push(this.landmarks[indices[nodeIndex]]);
        } else {
          const childStart = indices[nodeIndex];
          const prevLevelEnd = levelBounds[level - 1];
          const childEnd = Math.min(childStart + nodeSize, prevLevelEnd);
          for (let i = childStart; i < childEnd; i++) {
            const c4 = i << 2;
            if (maxLon >= boxes[c4] && maxLat >= boxes[c4 + 1] && minLon <= boxes[c4 + 2] && minLat <= boxes[c4 + 3]) {
              if (level === 1) {
                results.push(this.landmarks[indices[i]]);
              } else {
                stack.push(i, level - 1);
              }
            }
          }
        }
      }

      return results;
    }

    findNearby(lat, lon, radiusMeters, filterFn = null) {
      if (!DistanceCalc) return [];
      const bbox = DistanceCalc.computeBoundingBox(lat, lon, radiusMeters);
      if (!bbox) return [];

      const candidates = this.queryBoundingBox(bbox.minLat, bbox.minLon, bbox.maxLat, bbox.maxLon);
      const matches = [];
      for (let i = 0; i < candidates.length; i++) {
        const item = candidates[i];
        if (filterFn && !filterFn(item)) continue;
        const dist = DistanceCalc.haversineMeters(lat, lon, item.lat, item.lon);
        if (dist <= radiusMeters) {
          matches.push({ landmark: item, distanceMeters: dist });
        }
      }
      matches.sort((a, b) => a.distanceMeters - b.distanceMeters);
      return matches;
    }
  }

  /**
   * Optional SQLite R*Tree Spatial Repository Adapter (Node `node:sqlite` or SQLite DB handle).
   * Allows zero-scan indexed queries directly on disk `.sqlite` files on desktop/Node.
   */
  class SQLiteRTreeIndex {
    constructor(dbHandle) {
      if (!dbHandle) throw new Error('SQLite database handle is required.');
      this.db = dbHandle;
      this._stmtBbox = this.db.prepare(`
        SELECT l.id, l.name, l.category, l.subcategory, l.lat, l.lon, l.region_id, l.dataset_version, l.updated_at, l.point_source
        FROM landmarks l
        INNER JOIN landmarks_rtree r ON r.id = l.rowid_key
        WHERE r.max_lat >= ? AND r.min_lat <= ? AND r.max_lon >= ? AND r.min_lon <= ?
      `);
    }

    queryBoundingBox(minLat, minLon, maxLat, maxLon) {
      return this._stmtBbox.all(minLat, maxLat, minLon, maxLon);
    }

    findNearby(lat, lon, radiusMeters, filterFn = null) {
      if (!DistanceCalc) return [];
      const bbox = DistanceCalc.computeBoundingBox(lat, lon, radiusMeters);
      if (!bbox) return [];
      const candidates = this.queryBoundingBox(bbox.minLat, bbox.minLon, bbox.maxLat, bbox.maxLon);
      const matches = [];
      for (let i = 0; i < candidates.length; i++) {
        const item = candidates[i];
        if (filterFn && !filterFn(item)) continue;
        const dist = DistanceCalc.haversineMeters(lat, lon, item.lat, item.lon);
        if (dist <= radiusMeters) {
          matches.push({ landmark: item, distanceMeters: dist });
        }
      }
      matches.sort((a, b) => a.distanceMeters - b.distanceMeters);
      return matches;
    }
  }

  /**
   * Lightweight query cache to reuse nearby candidates when displacement is tiny (< cacheShiftMeters).
   */
  class SpatialSearchEngine {
    constructor(options = {}) {
      this.index = options.index || null;
      this.cacheShiftMeters = Number.isFinite(options.cacheShiftMeters) ? options.cacheShiftMeters : 6;
      this._lastCache = null;
    }

    setIndex(index) {
      this.index = index;
      this._lastCache = null;
    }

    invalidateCache() {
      this._lastCache = null;
    }

    queryNearby(lat, lon, radiusMeters, options = {}) {
      if (!this.index || !DistanceCalc) return [];
      const categorySet = options.enabledCategorySet instanceof Set ? options.enabledCategorySet : null;

      // Reuse shortlisted bounding-box candidates when GPS barely shifted and radius hasn't expanded
      if (
        this._lastCache &&
        this._lastCache.radiusMeters >= radiusMeters &&
        DistanceCalc.haversineMeters(lat, lon, this._lastCache.lat, this._lastCache.lon) <= this.cacheShiftMeters
      ) {
        const res = [];
        for (let i = 0; i < this._lastCache.candidates.length; i++) {
          const item = this._lastCache.candidates[i];
          if (categorySet && !categorySet.has(item.category)) continue;
          const dist = DistanceCalc.haversineMeters(lat, lon, item.lat, item.lon);
          if (dist <= radiusMeters) {
            res.push({ landmark: item, distanceMeters: dist });
          }
        }
        res.sort((a, b) => a.distanceMeters - b.distanceMeters);
        return res;
      }

      const bbox = DistanceCalc.computeBoundingBox(lat, lon, radiusMeters + this.cacheShiftMeters * 2);
      if (!bbox) return [];
      const candidates = this.index.queryBoundingBox(bbox.minLat, bbox.minLon, bbox.maxLat, bbox.maxLon);

      this._lastCache = {
        lat,
        lon,
        radiusMeters,
        candidates
      };

      const matches = [];
      for (let i = 0; i < candidates.length; i++) {
        const item = candidates[i];
        if (categorySet && !categorySet.has(item.category)) continue;
        const dist = DistanceCalc.haversineMeters(lat, lon, item.lat, item.lon);
        if (dist <= radiusMeters) {
          matches.push({ landmark: item, distanceMeters: dist });
        }
      }
      matches.sort((a, b) => a.distanceMeters - b.distanceMeters);
      return matches;
    }
  }

  const SpatialSearch = {
    FlatRTreeIndex,
    SQLiteRTreeIndex,
    SpatialSearchEngine
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = SpatialSearch;
  }
  if (typeof root !== 'undefined') {
    root.ArgusSpatialSearch = SpatialSearch;
  }
})(typeof window !== 'undefined' ? window : globalThis);
