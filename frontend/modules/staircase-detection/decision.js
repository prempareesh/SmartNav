(function (root) {
  'use strict';

  const DIRECTIONS = new Set(['downstairs', 'upstairs']);

  const PHRASES = {
    en: {
      unavailable: 'Staircase detection is unavailable. Do not rely on it.',
      unclear: 'Camera view is unclear. Staircase detection may be unreliable.',
      uncertain: 'Stair direction is uncertain. Stop and check carefully.',
      none: 'No stairs detected in this view.',
      up_ahead: 'Stairs may be going up ahead. Stop and check.',
      up_left: 'Stairs may be going up on your left. Stop and check.',
      up_right: 'Stairs may be going up on your right. Stop and check.',
      down_ahead: 'Stairs may be going down ahead. Stop and check.',
      down_left: 'Stairs may be going down on your left. Stop and check.',
      down_right: 'Stairs may be going down on your right. Stop and check.'
    },
    te: {
      unavailable: 'మెట్ల గుర్తింపు అందుబాటులో లేదు. దీనిపై ఆధారపడవద్దు.',
      unclear: 'కెమెరా దృశ్యం అస్పష్టంగా ఉంది. మెట్ల గుర్తింపు విశ్వసనీయంగా ఉండకపోవచ్చు.',
      uncertain: 'మెట్ల దిశ స్పష్టంగా లేదు. ఆగి జాగ్రత్తగా తనిఖీ చేయండి.',
      none: 'ఈ దృశ్యంలో మెట్లు గుర్తించబడలేదు.',
      up_ahead: 'ముందు పైకి వెళ్లే మెట్లు ఉండవచ్చు. ఆగి తనిఖీ చేయండి.',
      up_left: 'మీ ఎడమవైపు పైకి వెళ్లే మెట్లు ఉండవచ్చు. ఆగి తనిఖీ చేయండి.',
      up_right: 'మీ కుడివైపు పైకి వెళ్లే మెట్లు ఉండవచ్చు. ఆగి తనిఖీ చేయండి.',
      down_ahead: 'ముందు కిందికి వెళ్లే మెట్లు ఉండవచ్చు. ఆగి తనిఖీ చేయండి.',
      down_left: 'మీ ఎడమవైపు కిందికి వెళ్లే మెట్లు ఉండవచ్చు. ఆగి తనిఖీ చేయండి.',
      down_right: 'మీ కుడివైపు కిందికి వెళ్లే మెట్లు ఉండవచ్చు. ఆగి తనిఖీ చేయండి.'
    },
    hi: {
      unavailable: 'सीढ़ी पहचान अभी उपलब्ध नहीं है। इस पर निर्भर न रहें।',
      unclear: 'कैमरा दृश्य अस्पष्ट है। सीढ़ी पहचान विश्वसनीय नहीं हो सकती।',
      uncertain: 'सीढ़ी की दिशा स्पष्ट नहीं है। रुककर सावधानी से जांचें।',
      none: 'इस दृश्य में कोई सीढ़ी नहीं मिली।',
      up_ahead: 'आगे ऊपर जाने वाली सीढ़ियाँ हो सकती हैं। रुककर जांचें।',
      up_left: 'आपके बाईं ओर ऊपर जाने वाली सीढ़ियाँ हो सकती हैं। रुककर जांचें।',
      up_right: 'आपके दाईं ओर ऊपर जाने वाली सीढ़ियाँ हो सकती हैं। रुककर जांचें।',
      down_ahead: 'आगे नीचे जाने वाली सीढ़ियाँ हो सकती हैं। रुककर जांचें।',
      down_left: 'आपके बाईं ओर नीचे जाने वाली सीढ़ियाँ हो सकती हैं। रुककर जांचें।',
      down_right: 'आपके दाईं ओर नीचे जाने वाली सीढ़ियाँ हो सकती हैं। रुककर जांचें।'
    }
  };

  function normalizeLang(lang) {
    const raw = String(lang || 'en').toLowerCase().trim();
    if (raw.startsWith('te')) return 'te';
    if (raw.startsWith('hi')) return 'hi';
    return 'en';
  }

  function directionPhrase(lang, direction, position) {
    const dict = PHRASES[normalizeLang(lang)] || PHRASES.en;
    const pos = (position === 'left' || position === 'right') ? position : 'ahead';
    const key = `${direction === 'downstairs' ? 'down' : 'up'}_${pos}`;
    return dict[key] || dict.up_ahead;
  }

  class StaircaseDecision {
    constructor(options = {}) {
      this.windowSize = options.windowSize || 5;
      this.confirmationHits = options.confirmationHits || 3;
      this.directionSwitchHits = options.directionSwitchHits || 4;
      this.cooldownMs = options.cooldownMs || 8000;
      this.clock = options.clock || (() => Date.now());
      this.language = normalizeLang(options.lang);
      this.reset();
    }

    setLanguage(lang) {
      this.language = normalizeLang(lang);
    }

    reset() {
      this.history = [];
      this.currentDirection = null;
      this.lastAnnouncementKey = '';
      this.lastAnnouncementTime = 0;
      this.state = 'NONE';
    }

    update(result, options = {}) {
      const now = Number.isFinite(options.now) ? options.now : this.clock();
      const lang = normalizeLang(options.lang || (result && result.language) || this.language);
      const dict = PHRASES[lang] || PHRASES.en;

      if (!result || result.status === 'error' || result.status === 'unavailable' || options.unavailable) {
        this.history.push({ label: null, observed: false, position: null, status: 'error' });
        this._trimHistory();
        this.state = 'UNCERTAIN';
        return this._result(
          'UNCERTAIN',
          null,
          'unavailable',
          dict.unavailable,
          now
        );
      }

      // Support both structured NVIDIA /api/staircase/analyze responses and detections-array payloads
      const isNvidiaSchema = ['observed', 'not_detected', 'uncertain'].includes(result.status);
      const isLegacySchema = ['detected', 'ambiguous', 'none'].includes(result.status) && Array.isArray(result.detections);
      if (!isNvidiaSchema && !isLegacySchema) {
        throw new TypeError('Invalid staircase inference response.');
      }

      if (isNvidiaSchema) {
        if (result.status === 'uncertain' && !result.stairs_detected) {
          this.history.push({ label: null, observed: true, position: null, status: 'ambiguous' });
          this._trimHistory();
          this.state = 'UNCERTAIN';
          return this._result('UNCERTAIN', null, 'camera-view-unclear', dict.unclear, now);
        }

        const dir = DIRECTIONS.has(result.direction) ? result.direction : null;
        const observed = Boolean(result.stairs_detected) || result.status === 'observed' || result.status === 'uncertain';
        this.history.push({
          label: result.status === 'observed' && dir ? dir : null,
          observed,
          position: result.position || 'ahead',
          status: result.status === 'not_detected' ? 'none' : result.status
        });
      } else {
        if (result.status === 'ambiguous' && result.detections.length === 0) {
          this.history.push({ label: null, observed: true, position: null, status: 'ambiguous' });
          this._trimHistory();
          this.state = 'UNCERTAIN';
          return this._result('UNCERTAIN', null, 'camera-view-unclear', dict.unclear, now);
        }

        const primary = result.detections.find((item) =>
          item && DIRECTIONS.has(item.label) && Number.isFinite(item.confidence)
        );
        const label = result.status === 'detected' && primary ? primary.label : null;
        this.history.push({
          label,
          observed: result.status !== 'none' && result.detections.length > 0,
          position: 'ahead',
          status: result.status
        });
      }

      this._trimHistory();

      const counts = { downstairs: 0, upstairs: 0 };
      const lastPositions = { downstairs: 'ahead', upstairs: 'ahead' };
      this.history.forEach((frame) => {
        if (frame.label) {
          counts[frame.label] += 1;
          if (frame.position) lastPositions[frame.label] = frame.position;
        }
      });

      const direction = Object.keys(counts).sort((a, b) => counts[b] - counts[a])[0];
      const directionHits = counts[direction];
      if (directionHits >= this.confirmationHits) {
        const switching = this.currentDirection && direction !== this.currentDirection;
        const requiredHits = switching ? this.directionSwitchHits : this.confirmationHits;
        if (directionHits >= requiredHits) {
          this.currentDirection = direction;
          this.state = 'CONFIRMED';
          const phrase = directionPhrase(lang, direction, lastPositions[direction]);
          return this._result(this.state, direction, `direction-${direction}-${lang}`, phrase, now);
        }
      }

      const observedFrames = this.history.filter((frame) => frame.observed).length;
      if (observedFrames > 0) {
        this.state = 'HYPOTHESIS';
        return this._result(this.state, null, `direction-uncertain-${lang}`, dict.uncertain, now);
      }

      const missedFrames = this.history.filter((frame) => frame.status === 'none').length;
      this.state = missedFrames >= this.confirmationHits ? 'NONE' : 'UNCERTAIN';
      const announcement = this.state === 'NONE' ? dict.none : null;
      return this._result(this.state, null, `${this.state.toLowerCase()}-${lang}`, announcement, now);
    }

    _trimHistory() {
      this.history = this.history.slice(-this.windowSize);
    }

    _result(state, className, key, message, now) {
      let announcement = null;
      if (message && (
        key !== this.lastAnnouncementKey ||
        now - this.lastAnnouncementTime >= this.cooldownMs
      )) {
        announcement = message;
        this.lastAnnouncementKey = key;
        this.lastAnnouncementTime = now;
      }
      return { state, className, announcement };
    }
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { StaircaseDecision, PHRASES };
  } else {
    root.StaircaseDecision = StaircaseDecision;
  }
})(typeof window !== 'undefined' ? window : globalThis);
