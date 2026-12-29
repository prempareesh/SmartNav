/**
 * Offline Spatial Awareness — Bounded Priority Announcement Queue
 * Drops stale items automatically, enforces bounded length, and supports cancellation
 * when higher-priority obstacle or SOS alerts arrive.
 */
(function (root) {
  'use strict';

  class AnnouncementQueue {
    constructor(options = {}) {
      this.maxLength = Number.isFinite(options.maxLength) ? options.maxLength : 8;
      this.maxAgeMs = Number.isFinite(options.maxAgeMs) ? options.maxAgeMs : 12000;
      this._items = [];
    }

    enqueue(item, nowMs = Date.now()) {
      if (!item || typeof item.text !== 'string' || !item.text.trim()) return false;
      this.pruneStale(nowMs);

      // Deduplicate by landmark id + threshold currently sitting in queue
      const existingIdx = this._items.findIndex((q) => q.landmarkId && q.landmarkId === item.landmarkId);
      if (existingIdx !== -1) {
        if (item.distanceMeters < this._items[existingIdx].distanceMeters) {
          this._items[existingIdx] = { ...item, enqueuedAt: nowMs };
        }
      } else {
        this._items.push({ ...item, enqueuedAt: nowMs });
      }

      this._items.sort((a, b) => {
        if (a.priority !== b.priority) return a.priority - b.priority;
        if (a.distanceMeters !== b.distanceMeters) return a.distanceMeters - b.distanceMeters;
        return a.enqueuedAt - b.enqueuedAt;
      });

      if (this._items.length > this.maxLength) {
        this._items.length = this.maxLength;
      }
      return true;
    }

    dequeue(nowMs = Date.now()) {
      this.pruneStale(nowMs);
      return this._items.shift() || null;
    }

    peek(nowMs = Date.now()) {
      this.pruneStale(nowMs);
      return this._items[0] || null;
    }

    pruneStale(nowMs = Date.now()) {
      if (this._items.length === 0) return 0;
      const before = this._items.length;
      this._items = this._items.filter((item) => (nowMs - item.enqueuedAt) <= this.maxAgeMs);
      return before - this._items.length;
    }

    clearLowerPriority(minTierKeep = 2) {
      this._items = this._items.filter((item) => item.priority <= minTierKeep);
    }

    clear() {
      this._items = [];
    }

    size() {
      return this._items.length;
    }
  }

  const QueueModule = {
    AnnouncementQueue
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = QueueModule;
  }
  if (typeof root !== 'undefined') {
    root.ArgusAnnouncementQueue = QueueModule;
  }
})(typeof window !== 'undefined' ? window : globalThis);
