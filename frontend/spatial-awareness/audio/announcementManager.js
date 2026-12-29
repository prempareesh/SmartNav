/**
 * Offline Spatial Awareness — Context-Aware Offline Announcement Manager
 * Enforces cooldowns, threshold crossings, direction-change awareness, priority scheduling,
 * localized offline speech phrasing (EN/TE/HI), and strict non-interruption of obstacle/SOS alerts.
 */
(function (root) {
  'use strict';

  const SpatialConfig = (typeof root !== 'undefined' && root.ArgusSpatialConfig) ||
    (typeof require !== 'undefined' ? require('../config/spatialConfig.js') : null);
  const BearingCalc = (typeof root !== 'undefined' && root.ArgusBearingCalculator) ||
    (typeof require !== 'undefined' ? require('../engine/bearingCalculator.js') : null);
  const PriorityMod = (typeof root !== 'undefined' && root.ArgusSpatialPriorityManager) ||
    (typeof require !== 'undefined' ? require('./priorityManager.js') : null);
  const QueueMod = (typeof root !== 'undefined' && root.ArgusAnnouncementQueue) ||
    (typeof require !== 'undefined' ? require('./announcementQueue.js') : null);

  function getActiveLanguage() {
    try {
      if (root && root.ArgusShared && root.ArgusShared.language && typeof root.ArgusShared.language.getSaved === 'function') {
        return root.ArgusShared.language.getSaved();
      }
      if (typeof localStorage !== 'undefined') {
        const l = localStorage.getItem('argus_language_preference');
        if (l === 'te' || l === 'hi' || l === 'en') return l;
      }
    } catch (e) {}
    return 'en';
  }

  function formatAnnouncementText(detection, lang = 'en') {
    const safeLang = (lang === 'te' || lang === 'hi') ? lang : 'en';
    const catMeta = SpatialConfig && SpatialConfig.LANDMARK_CATEGORIES
      ? SpatialConfig.LANDMARK_CATEGORIES[detection.category]
      : null;
    const catLabel = (catMeta && catMeta.labels && catMeta.labels[safeLang]) || detection.category || 'Landmark';
    const trimmedName = detection.name ? detection.name.trim() : '';
    const lowerName = trimmedName.toLowerCase();
    const lowerCat = catLabel.toLowerCase();
    const name = trimmedName
      ? (lowerName.includes(lowerCat) ? trimmedName : `${catLabel} ${trimmedName}`)
      : catLabel;
    const dist = detection.roundedDistanceMeters || Math.round(detection.distanceMeters);
    const dir = detection.direction || 'nearby';

    if (safeLang === 'te') {
      const dirPhrases = {
        ahead: `${name} ముందు సుమారు ${dist} మీటర్లలో ఉంది.`,
        front_left: `${name} ముందు ఎడమవైపు సుమారు ${dist} మీటర్లలో ఉంది.`,
        front_right: `${name} ముందు కుడివైపు సుమారు ${dist} మీటర్లలో ఉంది.`,
        left: `${name} మీ ఎడమవైపు ${dist} మీటర్లలో ఉంది.`,
        right: `${name} మీ కుడివైపు ${dist} మీటర్లలో ఉంది.`,
        behind: `${name} వెనుక సుమారు ${dist} మీటర్లలో ఉంది.`,
        nearby: `${name} సమీపంలో సుమారు ${dist} మీటర్ల దూరంలో ఉంది.`
      };
      return dirPhrases[dir] || dirPhrases.nearby;
    }

    if (safeLang === 'hi') {
      const dirPhrases = {
        ahead: `${name} आगे लगभग ${dist} मीटर दूर है।`,
        front_left: `${name} आगे बाईं ओर लगभग ${dist} मीटर दूर है।`,
        front_right: `${name} आगे दाईं ओर लगभग ${dist} मीटर दूर है।`,
        left: `${name} आपकी बाईं ओर लगभग ${dist} मीटर दूर है।`,
        right: `${name} आपकी दाईं ओर लगभग ${dist} मीटर दूर है।`,
        behind: `${name} पीछे लगभग ${dist} मीटर दूर है।`,
        nearby: `${name} पास में लगभग ${dist} मीटर की दूरी पर है।`
      };
      return dirPhrases[dir] || dirPhrases.nearby;
    }

    // English accessible phrasing — never over-claims precision or road safety
    switch (dir) {
      case 'ahead':
        return `${name} ahead in approximately ${dist} metres.`;
      case 'front_left':
        return `${name} ahead to your left in approximately ${dist} metres.`;
      case 'front_right':
        return `${name} ahead to your right in approximately ${dist} metres.`;
      case 'left':
        return `${name} ${dist} metres to your left.`;
      case 'right':
        return `${name} ${dist} metres to your right.`;
      case 'behind':
        return `${name} approximately ${dist} metres behind you.`;
      default:
        return `${name} approximately ${dist} metres nearby.`;
    }
  }

  class AnnouncementManager {
    constructor(options = {}) {
      this.cooldownMs = Number.isFinite(options.cooldownMs) ? options.cooldownMs : 90000;
      this.directionChangeThresholdDeg = Number.isFinite(options.directionChangeThresholdDeg)
        ? options.directionChangeThresholdDeg : 40;
      this.priorityManager = options.priorityManager || (PriorityMod ? new PriorityMod.PriorityManager() : null);
      this.queue = options.queue || (QueueMod ? new QueueMod.AnnouncementQueue() : null);
      this.speakImpl = typeof options.speakImpl === 'function' ? options.speakImpl : null;
      this.getLanguage = typeof options.getLanguage === 'function' ? options.getLanguage : getActiveLanguage;
      this.history = new Map(); // landmarkId -> { lastAnnouncedAt, lastThreshold, lastDirection, lastRelativeDeg }
      this._drainTimer = null;
      this._isSpeaking = false;
      this._onAnnounceCallback = typeof options.onAnnounce === 'function' ? options.onAnnounce : null;
    }

    evaluateAndEnqueue(detections, options = {}, nowMs = Date.now()) {
      if (!Array.isArray(detections) || detections.length === 0) return [];
      const voiceEnabled = options.voiceEnabled !== false;
      const lang = options.language || this.getLanguage();
      const queued = [];

      for (let i = 0; i < detections.length; i++) {
        const d = detections[i];
        const prev = this.history.get(d.id);

        if (prev) {
          const elapsed = nowMs - prev.lastAnnouncedAt;
          const thresholdImproved = d.thresholdMeters < prev.lastThreshold;
          const sectorChanged = prev.lastDirection !== d.direction &&
            prev.lastDirection !== 'nearby' &&
            d.direction !== 'nearby';
          const angleShifted = BearingCalc &&
            typeof d.relativeDeg === 'number' &&
            typeof prev.lastRelativeDeg === 'number' &&
            BearingCalc.angularDifferenceDeg(d.relativeDeg, prev.lastRelativeDeg) >= this.directionChangeThresholdDeg;

          // Suppress repeat announcement unless a closer threshold crossed or direction materially shifted after 15s
          if (!thresholdImproved && !(sectorChanged && angleShifted && elapsed >= 15000)) {
            if (elapsed < this.cooldownMs || d.thresholdMeters >= prev.lastThreshold) {
              continue;
            }
          }
        }

        const text = formatAnnouncementText(d, lang);
        const entry = {
          landmarkId: d.id,
          text,
          language: lang,
          priority: d.priority,
          distanceMeters: d.distanceMeters,
          roundedDistanceMeters: d.roundedDistanceMeters,
          thresholdMeters: d.thresholdMeters,
          direction: d.direction,
          relativeDeg: d.relativeDeg,
          category: d.category,
          name: d.name
        };

        if (this.queue && this.queue.enqueue(entry, nowMs)) {
          queued.push(entry);
        }
      }

      if (voiceEnabled && queued.length > 0) {
        this.processQueue(nowMs);
      }
      return queued;
    }

    processQueue(nowMs = Date.now()) {
      if (!this.queue || this._isSpeaking) return false;
      const next = this.queue.peek(nowMs);
      if (!next) return false;

      // Never interrupt or delay Tier 1/2 safety speech or active user voice query
      if (this.priorityManager && this.priorityManager.isHigherPriorityBusy(next.priority, nowMs)) {
        return false;
      }

      const item = this.queue.dequeue(nowMs);
      if (!item) return false;

      this.history.set(item.landmarkId, {
        lastAnnouncedAt: nowMs,
        lastThreshold: item.thresholdMeters,
        lastDirection: item.direction,
        lastRelativeDeg: item.relativeDeg
      });

      this._speakOffline(item);
      return true;
    }

    _speakOffline(item) {
      this._isSpeaking = true;
      if (this._onAnnounceCallback) {
        try { this._onAnnounceCallback(item); } catch (e) {}
      }

      const done = () => {
        this._isSpeaking = false;
        if (this.queue && this.queue.size() > 0) {
          this._drainTimer = setTimeout(() => {
            this._drainTimer = null;
            this.processQueue(Date.now());
          }, 350);
          if (this._drainTimer && typeof this._drainTimer.unref === 'function') {
            this._drainTimer.unref();
          }
        }
      };

      if (this.speakImpl) {
        try {
          this.speakImpl(item.text, item, done);
        } catch (e) {
          done();
        }
        return;
      }

      // Use SmartNav offline native Web Speech API (priority: false ensures zero cancellation of existing safety audio)
      if (root && root.ArgusShared && root.ArgusShared.speech && typeof root.ArgusShared.speech.speak === 'function') {
        const started = root.ArgusShared.speech.speak(item.text, {
          lang: item.language,
          priority: false,
          utteranceGlobalKey: '_argusSpatialUtterance',
          onEnd: done,
          onError: done
        });
        if (!started) done();
        return;
      }

      const synth = typeof window !== 'undefined' ? window.speechSynthesis : null;
      const Utterance = (typeof window !== 'undefined' && window.SpeechSynthesisUtterance) ||
        (typeof SpeechSynthesisUtterance !== 'undefined' ? SpeechSynthesisUtterance : null);
      if (!synth || !Utterance || synth.speaking || synth.pending) {
        done();
        return;
      }

      try {
        const utt = new Utterance(item.text);
        utt.lang = item.language === 'te' ? 'te-IN' : (item.language === 'hi' ? 'hi-IN' : 'en-IN');
        utt.onend = done;
        utt.onerror = done;
        synth.speak(utt);
      } catch (e) {
        done();
      }
    }

    onHigherPriorityAlert(tier = 1) {
      if (this.priorityManager) {
        this.priorityManager.notifyHighPriorityAlert(tier);
      }
      if (this.queue) {
        this.queue.clearLowerPriority(2);
      }
    }

    reset() {
      if (this._drainTimer) {
        clearTimeout(this._drainTimer);
        this._drainTimer = null;
      }
      this._isSpeaking = false;
      this.history.clear();
      if (this.queue) this.queue.clear();
    }
  }

  const AnnouncementModule = {
    AnnouncementManager,
    formatAnnouncementText
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = AnnouncementModule;
  }
  if (typeof root !== 'undefined') {
    root.ArgusSpatialAnnouncementManager = AnnouncementModule;
  }
})(typeof window !== 'undefined' ? window : globalThis);
