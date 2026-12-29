/**
 * Offline Spatial Awareness — Safety Priority Manager
 * Ensures landmark announcements (Tiers 3-5) NEVER preempt, delay, or interrupt
 * immediate obstacle alerts (Tier 1) or emergency SOS alerts (Tier 2).
 */
(function (root) {
  'use strict';

  const SpatialConfig = (typeof root !== 'undefined' && root.ArgusSpatialConfig) ||
    (typeof require !== 'undefined' ? require('../config/spatialConfig.js') : null);

  const TIERS = (SpatialConfig && SpatialConfig.PRIORITY_TIERS) || {
    IMMEDIATE_OBSTACLE_DANGER: 1,
    EMERGENCY_SOS: 2,
    CROSSING_TRAFFIC: 3,
    IMPORTANT_LANDMARK: 4,
    GENERAL_POI: 5
  };

  class PriorityManager {
    constructor(options = {}) {
      this.getWindow = options.getWindow || (() => (typeof window !== 'undefined' ? window : null));
      this.getDocument = options.getDocument || (() => (typeof document !== 'undefined' ? document : null));
      this.activeHighPriorityUntilMs = 0;
    }

    notifyHighPriorityAlert(tier = TIERS.IMMEDIATE_OBSTACLE_DANGER, holdMs = 3500) {
      if (tier <= TIERS.EMERGENCY_SOS) {
        this.activeHighPriorityUntilMs = Math.max(this.activeHighPriorityUntilMs, Date.now() + holdMs);
      }
    }

    isHigherPriorityBusy(candidateTier = TIERS.GENERAL_POI, nowMs = Date.now()) {
      // Tiers 1 & 2 never blocked by spatial subsystem
      if (candidateTier <= TIERS.EMERGENCY_SOS) return false;

      if (nowMs < this.activeHighPriorityUntilMs) {
        return true;
      }

      const doc = this.getDocument();
      if (doc && typeof doc.getElementById === 'function') {
        const sosModal = doc.getElementById('sos-modal-overlay');
        if (sosModal && sosModal.classList && sosModal.classList.contains('active')) {
          return true;
        }
      }

      const win = this.getWindow();
      if (win) {
        const comp = win.argusCompanion;
        if (comp && (comp.currentState === 'listening' || comp.currentState === 'processing' || comp.currentState === 'speaking')) {
          return true;
        }
        const synth = win.speechSynthesis;
        if (synth && (synth.speaking || synth.pending)) {
          return true;
        }
      }

      return false;
    }

    shouldPreemptQueueItem(incomingTier, currentItemTier) {
      return incomingTier < currentItemTier && incomingTier <= TIERS.EMERGENCY_SOS;
    }
  }

  const PriorityModule = {
    TIERS,
    PriorityManager
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = PriorityModule;
  }
  if (typeof root !== 'undefined') {
    root.ArgusSpatialPriorityManager = PriorityModule;
  }
})(typeof window !== 'undefined' ? window : globalThis);
