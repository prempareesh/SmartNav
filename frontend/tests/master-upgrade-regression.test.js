/**
 * Comprehensive Regression Tests — SmartNav (Argus.AI) Master Upgrade
 * Verifies:
 * - Saved-language startup across ArgusShared, ProfileSetupUI, ArgusSpeechService, CompanionController
 * - Non-corruption of saved language preference during autoDetectLanguage turns
 * - Session-guarded recognition & standby callbacks (eliminating stale race conditions)
 * - Adaptive RMS VAD silence auto-stop & zero-frame safety guard
 * - Interactive 3D Robot tap-to-speak & keyboard accessibility
 * - Distinct error/listening/processing/speaking UI indicator states in CSS & DOM
 * - Full 3x3 cross-language wake-word matrix (EN/TE/HI) & spaced Telugu commands
 * - Firefox (no SpeechRecognition) graceful capability detection & non-looping Queue Detector exit
 * - Multilingual localization & TTS voice selection across NightVisionCore & all 6 module assets
 */

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ArgusShared = require('../assets/js/argus-shared.js');
const NightVisionCore = require('../assets/js/night-vision-core.js');
const ArgusIntroController = require('../assets/js/intro-morph-controller.js');

function createStorageMock(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
    clear: () => map.clear()
  };
}

function createFullDashboardEnv({
  initialStorage = {},
  initialSessionStorage = {},
  withSpeechRecognition = true,
  withAudioContext = false,
  fetchImpl = null,
  voices = [
    { name: 'Samantha (Enhanced)', lang: 'en-US', default: true },
    { name: 'Vani', lang: 'te-IN', default: false },
    { name: 'Lekha', lang: 'hi-IN', default: false }
  ]
} = {}) {
  const localStore = createStorageMock(initialStorage);
  const sessionStore = createStorageMock(initialSessionStorage);
  const spokenUtterances = [];
  const recognitionInstances = [];
  let recognitionAbortCount = 0;

  class MockElement {
    constructor(tag) {
      this.tagName = String(tag || 'DIV').toUpperCase();
      this.id = '';
      this.className = '';
      this._classes = new Set();
      this.classList = {
        add: (...cls) => cls.forEach((c) => this._classes.add(c)),
        remove: (...cls) => cls.forEach((c) => this._classes.delete(c)),
        contains: (c) => this._classes.has(c),
        toggle: (c, force) => {
          if (force !== undefined) force ? this._classes.add(c) : this._classes.delete(c);
          else this._classes.has(c) ? this._classes.delete(c) : this._classes.add(c);
        }
      };
      this.attributes = new Map();
      this.listeners = new Map();
      this.style = {};
      this.children = [];
      this.parentElement = null;
      this._innerHTML = '';
      this.textContent = '';
      this.innerText = '';
      this.value = '';
    }
    setAttribute(k, v) { this.attributes.set(k, String(v)); }
    getAttribute(k) { return this.attributes.has(k) ? this.attributes.get(k) : null; }
    addEventListener(ev, cb) {
      if (!this.listeners.has(ev)) this.listeners.set(ev, []);
      this.listeners.get(ev).push(cb);
    }
    removeEventListener(ev, cb) {
      if (!this.listeners.has(ev)) return;
      this.listeners.set(ev, this.listeners.get(ev).filter((f) => f !== cb));
    }
    dispatchEvent(ev) {
      const cbs = this.listeners.get(ev.type) || [];
      cbs.forEach((cb) => cb(ev));
    }
    click() { this.dispatchEvent({ type: 'click', defaultPrevented: false, preventDefault: () => {} }); }
    appendChild(ch) { ch.parentElement = this; this.children.push(ch); return ch; }
    prepend(ch) { ch.parentElement = this; this.children.unshift(ch); return ch; }
    insertBefore(ch, ref) {
      const idx = this.children.indexOf(ref);
      if (idx !== -1) this.children.splice(idx, 0, ch);
      else this.appendChild(ch);
      return ch;
    }
    _find(pred) {
      for (const ch of this.children) {
        if (pred(ch)) return ch;
        const hit = ch._find(pred);
        if (hit) return hit;
      }
      return null;
    }
    _findAll(pred, out) {
      for (const ch of this.children) {
        if (pred(ch)) out.push(ch);
        ch._findAll(pred, out);
      }
    }
    querySelector(sel) {
      if (sel.startsWith('#')) return this._find((el) => el.id === sel.slice(1));
      if (sel.startsWith('.')) return this._find((el) => el.classList.contains(sel.slice(1)));
      return this._find((el) => el.tagName.toLowerCase() === sel.toLowerCase());
    }
    querySelectorAll(sel) {
      const res = [];
      this._findAll((el) => (sel.startsWith('.') ? el.classList.contains(sel.slice(1)) : el.tagName.toLowerCase() === sel.toLowerCase()), res);
      return res;
    }
    set innerHTML(html) {
      this._innerHTML = html;
      for (const tagMatch of String(html).matchAll(/<[a-z0-9]+\b([^>]*\bid=["']([^"']+)["'][^>]*)>/gi)) {
        const attrs = tagMatch[1];
        const id = tagMatch[2];
        if (!this._find((el) => el.id === id)) {
          const el = new MockElement('div');
          el.id = id;
          const roleMatch = attrs.match(/\brole=["']([^"']+)["']/i);
          if (roleMatch) el.setAttribute('role', roleMatch[1]);
          const tabMatch = attrs.match(/\btabindex=["']([^"']+)["']/i);
          if (tabMatch) el.setAttribute('tabindex', tabMatch[1]);
          this.appendChild(el);
        }
      }
    }
    get innerHTML() { return this._innerHTML; }
    getBoundingClientRect() { return { left: 0, top: 0, width: 260, height: 260 }; }
    getContext() {
      return {
        clearRect: () => {}, save: () => {}, restore: () => {}, scale: () => {},
        translate: () => {}, rotate: () => {}, beginPath: () => {}, arc: () => {},
        ellipse: () => {}, fill: () => {}, stroke: () => {}, moveTo: () => {},
        lineTo: () => {}, fillRect: () => {}, strokeRect: () => {}, quadraticCurveTo: () => {},
        closePath: () => {}, createRadialGradient: () => ({ addColorStop: () => {} }),
        createLinearGradient: () => ({ addColorStop: () => {} })
      };
    }
  }

  const body = new MockElement('body');
  [
    ['companion-robot-stage', 'section'],
    ['interactive-3d-robot-container', 'div'],
    ['companion-robot-status', 'div'],
    ['companion-status-text', 'span'],
    ['companion-greeting-text', 'h1'],
    ['btn-tap-to-speak', 'button'],
    ['tap-to-speak-label', 'span'],
    ['btn-wake-toggle', 'button'],
    ['wake-toggle-label', 'span'],
    ['voice-hint-text', 'span'],
    ['voice-transcript-card', 'div'],
    ['voice-transcript-text', 'div'],
    ['btn-header-profile', 'button'],
    ['header-profile-name', 'span'],
    ['header-language-select', 'select'],
    ['sos-modal-overlay', 'div']
  ].forEach(([id, tag]) => {
    const el = new MockElement(tag);
    el.id = id;
    if (id === 'header-language-select') el.value = 'en';
    body.appendChild(el);
  });

  const documentMock = {
    readyState: 'complete',
    body,
    getElementById: (id) => body._find((el) => el.id === id),
    createElement: (tag) => new MockElement(tag),
    querySelector: (sel) => body.querySelector(sel),
    querySelectorAll: (sel) => body.querySelectorAll(sel),
    addEventListener: () => {}
  };

  class MockSpeechRecognition {
    constructor() {
      this.lang = 'en-IN';
      this.continuous = false;
      this.interimResults = true;
      this.maxAlternatives = 3;
      this.started = false;
      recognitionInstances.push(this);
    }
    start() {
      this.started = true;
      if (typeof this.onstart === 'function') this.onstart();
    }
    stop() { this.started = false; }
    abort() { this.started = false; recognitionAbortCount++; }
  }

  const windowListeners = new Map();
  let navHref = '';
  const windowMock = {
    innerWidth: 1280,
    innerHeight: 800,
    isSecureContext: true,
    location: {
      get href() { return navHref; },
      set href(v) { navHref = v; }
    },
    document: documentMock,
    localStorage: localStore,
    sessionStorage: sessionStore,
    navigator: {},
    SpeechSynthesisUtterance: function (text) {
      this.text = text;
      this.lang = '';
      this.voice = null;
    },
    speechSynthesis: {
      speaking: false,
      pending: false,
      paused: false,
      onvoiceschanged: null,
      getVoices: () => voices,
      cancel: () => { windowMock.speechSynthesis.speaking = false; },
      resume: () => {},
      speak: (utt) => {
        spokenUtterances.push({ text: utt.text, lang: utt.lang, voiceName: utt.voice ? utt.voice.name : '' });
        if (typeof utt.onend === 'function') setTimeout(() => utt.onend(), 5);
      }
    },
    addEventListener: (ev, cb) => {
      if (!windowListeners.has(ev)) windowListeners.set(ev, []);
      windowListeners.get(ev).push(cb);
    },
    removeEventListener: (ev, cb) => {
      if (!windowListeners.has(ev)) return;
      windowListeners.set(ev, windowListeners.get(ev).filter((f) => f !== cb));
    },
    dispatchEvent: (ev) => {
      (windowListeners.get(ev.type) || []).forEach((cb) => cb(ev));
    },
    setInterval: () => ({ unref: () => {} }),
    confirm: () => true,
    triggerEmergencySOS: () => {},
    fetch: fetchImpl
  };

  if (withSpeechRecognition) {
    windowMock.SpeechRecognition = MockSpeechRecognition;
    windowMock.webkitSpeechRecognition = MockSpeechRecognition;
  }
  if (withAudioContext) {
    windowMock.AudioContext = class {};
  }

  return {
    localStore,
    sessionStore,
    documentMock,
    windowMock,
    spokenUtterances,
    recognitionInstances,
    getRecognitionAbortCount: () => recognitionAbortCount,
    bootAllScripts() {
      global.window = windowMock;
      global.document = documentMock;
      global.localStorage = localStore;
      global.sessionStorage = sessionStore;
      global.SpeechSynthesisUtterance = windowMock.SpeechSynthesisUtterance;
      delete windowMock._argusSharedSpeechService;

      delete require.cache[require.resolve('../assets/js/argus-shared.js')];
      delete require.cache[require.resolve('../assets/js/voice-profile-core.js')];
      delete require.cache[require.resolve('../assets/js/profile-setup-ui.js')];
      delete require.cache[require.resolve('../assets/js/interactive-3d-robot.js')];
      delete require.cache[require.resolve('../assets/js/companion-controller.js')];

      windowMock.ArgusShared = require('../assets/js/argus-shared.js');
      global.ArgusShared = windowMock.ArgusShared;
      windowMock.ArgusProfile = require('../assets/js/voice-profile-core.js');
      global.ArgusProfile = windowMock.ArgusProfile;
      require('../assets/js/profile-setup-ui.js');
      const { Interactive3DRobot } = require('../assets/js/interactive-3d-robot.js');
      windowMock.Interactive3DRobot = Interactive3DRobot;
      require('../assets/js/companion-controller.js');
      return {
        shared: windowMock.ArgusShared,
        profile: windowMock.ArgusProfile,
        ui: windowMock.argusProfileUI,
        companion: windowMock.argusCompanion,
        robot: windowMock.argus3DRobot
      };
    }
  };
}

describe('SmartNav Master Upgrade Regression Suite', () => {
  test('1. Saved Telugu/Hindi preference survives startup without ProfileSetupUI overriding to en-US', () => {
    for (const saved of ['te', 'hi']) {
      const env = createFullDashboardEnv({
        initialStorage: {
          argus_language_preference: saved,
          argus_user_profile: JSON.stringify({ displayName: 'Prem', preferredLanguage: saved, completed: true })
        },
        initialSessionStorage: { argus_profile_skipped: 'true' }
      });

      const { companion, ui } = env.bootAllScripts();
      const expectedBcp = saved === 'te' ? 'te-IN' : 'hi-IN';

      assert.equal(ui.speechService.lang, expectedBcp, `ProfileSetupUI must preserve saved ${saved}`);
      assert.equal(companion.speechService, ui.speechService, 'Shared singleton must be unified');
      assert.equal(companion.speechService.lang, expectedBcp);
      assert.equal(companion.savedAppLanguage, saved);
      assert.equal(companion.currentLanguage, saved);
      assert.equal(env.documentMock.getElementById('header-language-select').value, saved);
      if (saved === 'te') {
        assert.equal(env.documentMock.getElementById('tap-to-speak-label').textContent, 'మాట్లాడడానికి నొక్కండి');
        assert.equal(env.documentMock.getElementById('companion-status-text').textContent, 'సిద్ధంగా ఉంది');
      } else {
        assert.equal(env.documentMock.getElementById('tap-to-speak-label').textContent, 'बोलने के लिए टैप करें');
        assert.equal(env.documentMock.getElementById('companion-status-text').textContent, 'तैयार है');
      }
      companion.destroy();
    }

    // Fresh user without preference defaults cleanly to English
    const freshEnv = createFullDashboardEnv({
      initialSessionStorage: { argus_profile_skipped: 'true' }
    });
    const { companion: freshCompanion } = freshEnv.bootAllScripts();
    assert.equal(freshCompanion.savedAppLanguage, 'en');
    assert.equal(freshCompanion.speechService.lang, 'en-IN');
    freshCompanion.destroy();
  });

  test('2. Auto-detecting Telugu utterance responds in Telugu WITHOUT corrupting saved English localStorage preference', async () => {
    const env = createFullDashboardEnv({
      initialStorage: { argus_language_preference: 'en' },
      initialSessionStorage: { argus_profile_skipped: 'true' },
      fetchImpl: async (url) => {
        if (url === '/api/voice-intent') {
          return {
            ok: true,
            json: async () => ({
              success: true,
              intent: {
                intent: 'general_question',
                transcript: 'భూమి అంటే ఏమిటి?',
                detectedLanguage: 'te',
                responseLanguage: 'te',
                targetModule: 'none',
                visionMode: 'scene',
                visionPrompt: '',
                confidence: 0.96,
                response: 'భూమి మనం నివసించే గ్రహం.'
              }
            })
          };
        }
        return { ok: false, status: 404 };
      }
    });

    const { companion } = env.bootAllScripts();
    await companion.processNaturalVoiceCommand('భూమి అంటే ఏమిటి?');
    await new Promise((r) => setTimeout(r, 35));

    assert.equal(companion.detectedRequestLanguage, 'te');
    assert.equal(companion.activeResponseLanguage, 'te');
    assert.equal(companion.savedAppLanguage, 'en', 'savedAppLanguage must stay English');
    assert.equal(env.localStore.getItem('argus_language_preference'), 'en', 'localStorage must NOT be overwritten');
    assert.equal(env.documentMock.getElementById('header-language-select').value, 'en', 'Header dropdown stays on user app preference');
    assert.ok(env.spokenUtterances.some((u) => u.text.includes('గ్రహం') && u.lang === 'te-IN'));
    companion.destroy();
  });

  test('3. Stale SpeechRecognition onend/onerror callbacks and cancelled wake restart timers cannot affect newer sessions', async () => {
    const env = createFullDashboardEnv({
      initialStorage: { argus_language_preference: 'en' },
      initialSessionStorage: { argus_profile_skipped: 'true' }
    });
    const { companion } = env.bootAllScripts();

    const svc = companion.speechService;
    svc.startListening(() => {}, { isWakeWord: false });
    const oldOnEnd = svc.recognition.onend;

    // Start a newer listening session
    svc.stopListening();
    svc.startListening(() => {}, { isWakeWord: false });
    assert.equal(svc.isListening, true);

    // Fire the stale session A onend handler -> MUST NOT clear session B
    oldOnEnd();
    assert.equal(svc.isListening, true, 'Stale recognition.onend must be ignored by session ID guard');

    // Scheduling wake restart and immediately disabling wake mode must cancel wakeRestartTimer cleanly
    companion.toggleWakeWord(true);
    companion._onListeningChange(true);
    companion._onListeningChange(false); // schedules 200ms wakeRestartTimer
    assert.ok(companion.wakeRestartTimer, 'wakeRestartTimer must be tracked');
    companion.toggleWakeWord(false); // calls _stopAllListening()
    assert.equal(companion.wakeRestartTimer, null, '_stopAllListening must clear wakeRestartTimer');

    await new Promise((r) => setTimeout(r, 260));
    assert.equal(companion.isListeningWakeWord, false, 'Wake mode must remain stopped after timer cleanup');
    companion.destroy();
  });

  test('4. Adaptive RMS VAD stops early after speech+silence and ignores suspended zero buffers safely', async () => {
    const prevNavDesc = Object.getOwnPropertyDescriptor(global, 'navigator');
    const prevFileReader = global.FileReader;

    const env = createFullDashboardEnv({ initialSessionStorage: { argus_profile_skipped: 'true' } });
    env.bootAllScripts();
    const Core = env.windowMock.ArgusProfile;
    const svc = new Core.ArgusSpeechService({ lang: 'en-IN' });

    let frameIdx = 0;
    let disconnected = false;
    let trackStops = 0;
    let fakeSamples = [];

    env.windowMock.AudioContext = class MockAudioContext {
      constructor() { this.state = 'running'; }
      resume() { return Promise.resolve(); }
      createMediaStreamSource() { return { connect: () => {}, disconnect: () => { disconnected = true; } }; }
      createAnalyser() {
        return {
          fftSize: 64,
          disconnect: () => {},
          getFloatTimeDomainData: (arr) => {
            const val = fakeSamples[Math.min(frameIdx, fakeSamples.length - 1)] || 0;
            frameIdx++;
            arr.fill(val);
          }
        };
      }
    };
    env.windowMock.MediaRecorder = class FastMediaRecorder {
      static isTypeSupported(t) { return t === 'audio/webm'; }
      constructor() { this.state = 'inactive'; this.mimeType = 'audio/webm'; }
      start() { this.state = 'recording'; }
      stop() {
        this.state = 'inactive';
        if (this.ondataavailable) {
          this.ondataavailable({ data: { size: 512, type: 'audio/webm' } });
        }
        if (this.onstop) this.onstop();
      }
    };
    global.FileReader = class MockFR {
      readAsDataURL() {
        this.result = 'data:audio/webm;base64,' + 'A'.repeat(256);
        if (this.onloadend) this.onloadend();
      }
    };
    global.Blob = function MockBlob(chunks, opts) { return { size: 512, type: opts.type }; };
    Object.defineProperty(global, 'navigator', {
      configurable: true,
      value: { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [{ stop: () => { trackStops++; } }] }) } }
    });

    try {
      // Case A: Warmup noise (0.003) -> speech (0.12) -> post-speech silence (0.002) triggers auto-stop well before 5000ms
      fakeSamples = [0.003, 0.003, 0.12, 0.14, 0.002, 0.002, 0.002, 0.002, 0.002];
      frameIdx = 0;
      const t0 = Date.now();
      const vadRes = await svc.recordAudioCommand({
        maxDurationMs: 5000,
        vadWarmupMs: 200,
        silenceStopMs: 400,
        noSpeechTimeoutMs: 2000
      });
      const elapsed = Date.now() - t0;
      assert.equal(vadRes.ok, true);
      assert.ok(elapsed < 1800, `Expected VAD early stop well under maxDurationMs, took ${elapsed}ms`);
      assert.equal(disconnected, true, 'VAD sourceNode must disconnect cleanly');
      assert.equal(trackStops, 1);

      // Case B: Exact-zero stream guard -> must NOT trigger false early VAD stop before manual stop
      fakeSamples = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
      frameIdx = 0;
      let stoppedByTimer = false;
      const zeroPromise = svc.recordAudioCommand({
        maxDurationMs: 1500,
        vadWarmupMs: 200,
        silenceStopMs: 400,
        noSpeechTimeoutMs: 300
      });
      await new Promise((r) => setTimeout(r, 450));
      assert.equal(svc.isListening, true, 'Zero-amplitude hardware stream must NOT be misclassified as VAD no-speech');
      stoppedByTimer = svc.stopAudioRecording();
      assert.equal(stoppedByTimer, true);
      const zeroRes = await zeroPromise;
      assert.equal(zeroRes.ok, true);
      assert.equal(trackStops, 2);
    } finally {
      global.FileReader = prevFileReader;
      if (prevNavDesc) Object.defineProperty(global, 'navigator', prevNavDesc);
    }
  });

  test('5. 3D Robot tap, Enter key, and distinct CSS/DOM state indicators avoid green-on-error bug', () => {
    const env = createFullDashboardEnv({ initialSessionStorage: { argus_profile_skipped: 'true' } });
    const { companion, robot } = env.bootAllScripts();

    let tapCalls = 0;
    companion.handleTapToSpeak = () => { tapCalls++; };

    const wrapper = env.documentMock.getElementById('robot-3d-wrapper');
    assert.ok(wrapper, '3D robot wrapper must exist');
    assert.equal(wrapper.getAttribute('role'), 'button');
    assert.equal(wrapper.getAttribute('tabindex'), '0');

    // Click when idle invokes handleTapToSpeak (not nonexistent handleTapToSpeakClick)
    robot.setState('idle');
    wrapper.click();
    assert.equal(tapCalls, 1);

    // Enter key when listening invokes handleTapToSpeak
    robot.setState('listening');
    wrapper.dispatchEvent({ type: 'keydown', key: 'Enter', preventDefault: () => {} });
    assert.equal(tapCalls, 2);

    // Ignored safely while processing
    robot.setState('processing');
    wrapper.click();
    assert.equal(tapCalls, 2);

    // Error state adds state-error across stage, wake pill, button & transcript card
    companion.setRobotState('error', 'Audio notice');
    assert.equal(env.documentMock.getElementById('companion-robot-stage').classList.contains('state-error'), true);
    assert.equal(env.documentMock.getElementById('btn-wake-toggle').classList.contains('state-error'), true);
    assert.equal(env.documentMock.getElementById('btn-tap-to-speak').classList.contains('is-error'), true);
    assert.equal(env.documentMock.getElementById('voice-transcript-card').classList.contains('has-error'), true);

    // Verify CSS defines red error indicator dot distinct from idle green
    const css = fs.readFileSync(path.join(__dirname, '../assets/css/companion-ui.css'), 'utf8');
    assert.match(css, /\.companion-hero-section\.state-error\s+\.status-indicator-dot[\s\S]*#EF4444/);
    companion.destroy();
  });

  test('6. Full 3x3 cross-language wake-word matrix, spaced Telugu commands, and Firefox unsupported fallback', () => {
    const env = createFullDashboardEnv({
      withSpeechRecognition: false, // Simulate Firefox (no SpeechRecognition, has SpeechSynthesis)
      initialStorage: { argus_language_preference: 'te' },
      initialSessionStorage: { argus_profile_skipped: 'true' }
    });
    const { shared, companion } = env.bootAllScripts();

    // Firefox capability check: wake word disabled honestly, zero crash on toggle
    const caps = shared.capabilities.detect();
    assert.equal(caps.supportsWakeWord, false);
    companion.toggleWakeWord();
    assert.equal(companion.wakeWordEnabled, false);
    assert.equal(companion.currentState, 'error');
    assert.ok(env.documentMock.getElementById('voice-transcript-text').textContent.includes('మాట్లాడడానికి నొక్కండి'));

    // 3x3 matrix across EN, TE, HI app languages x wake phrases
    const matrix = [
      ['en', 'Hey Argus', ''],
      ['en', 'హే ఆర్గస్, నా ముందు ఏముంది?', 'నా ముందు ఏముంది?'],
      ['en', 'हे आर्गस, मेरे सामने क्या है?', 'मेरे सामने क्या है?'],
      ['te', 'Hey Argus, open VisionAid', 'open VisionAid'],
      ['te', 'హే ఆర్గస్, పాత్ గైడ్ తెరువు', 'పాత్ గైడ్ తెరువు'],
      ['te', 'हे आर्गस, ऑब्जेक्ट डिटेक्शन खोलो', 'ऑब्जेक्ट डिटेक्शन खोलो'],
      ['hi', 'Hey Argus, read this', 'read this'],
      ['hi', 'హే ఆర్గస్, విజన్ ఎయిడ్ తెరువు', 'విజన్ ఎయిడ్ తెరువు'],
      ['hi', 'हे आर्गस, कतार डिटेक्टर खोलो', 'कतार डिटेक्टर खोलो']
    ];
    for (const [appLang, spokenPhrase, expectedRem] of matrix) {
      companion.setLanguage(appLang, false);
      assert.equal(companion._detectWakeWord(spokenPhrase), true, `Expected wake for (${appLang}): ${spokenPhrase}`);
      assert.equal(companion._extractAfterWakeWord(spokenPhrase), expectedRem);
    }

    // Spaced Telugu command explicit match ("పాత్ గైడ్ తెరువు" & "తెరువు పాత్ గైడ్")
    assert.equal(companion._isExplicitModuleCommand('పాత్ గైడ్ తెరువు'), true);
    assert.equal(companion._isExplicitModuleCommand('తెరువు పాత్ గైడ్'), true);
    companion.destroy();
  });

  test('7. NightVisionCore, Queue Detector HTML script & all 6 modules support localized speech cleanly', () => {
    const store = createStorageMock({ argus_language_preference: 'te' });
    const prevWindow = global.window;
    global.localStorage = store;
    global.window = { localStorage: store };
    const announcements = [];
    try {
      const nv = new NightVisionCore({
        mode: 'AUTO',
        shared: ArgusShared,
        onSpeechAnnounce: (msg) => announcements.push(msg)
      });
      nv.setMode('ON');
      assert.ok(announcements.some((m) => m.includes('నైట్ విజన్') && m.includes('ON')));

      store.setItem('argus_language_preference', 'hi');
      nv.setMode('OFF');
      assert.ok(announcements.some((m) => m.includes('नाइट विज़न') && m.includes('OFF')));
    } finally {
      global.window = prevWindow;
    }

    // Queue Detector inline script does not hardcode "en-US" and checks fatal error guard
    const qHtml = fs.readFileSync(path.join(__dirname, '../modules/queue-detection/index.html'), 'utf8');
    assert.equal(qHtml.includes('recognition.lang = "en-US"'), false, 'Hardcoded en-US must be removed from Queue Detector');
    assert.ok(qHtml.includes('getRecognitionLang'));
    assert.ok(qHtml.includes('fatalError'));
    assert.ok(qHtml.includes('తిరిగి'));
    assert.ok(qHtml.includes('वापस'));

    // All 6 module HTML entry points include shared language/speech script
    for (const rel of [
      'frontend/index.html',
      'frontend/modules/night-vision/index.html',
      'frontend/modules/object-detection/index.html',
      'frontend/modules/visual-explanation/index.html',
      'backend/python/visual-explanation/index.html',
      'frontend/modules/queue-detection/index.html',
      'frontend/modules/camera-check/index.html'
    ]) {
      const content = fs.readFileSync(path.join(__dirname, '../..', rel), 'utf8');
      assert.ok(content.includes('argus-shared.js'), `${rel} must include argus-shared.js`);
    }

    // Translated COCO labels for TE & HI
    assert.equal(ArgusShared.i18n.translateObjectLabel('person', 'te'), 'వ్యక్తి');
    assert.equal(ArgusShared.i18n.translateObjectLabel('chair', 'hi'), 'कुर्सी');
  });

  test('8. Standby callback epoch guard & speak() rapid-cancel race prevention', async () => {
    // Part A: Delayed standby callback from finished intent cannot override newer user listening session
    const env = createFullDashboardEnv({
      initialStorage: { argus_language_preference: 'en' },
      initialSessionStorage: { argus_profile_skipped: 'true' },
      fetchImpl: async () => ({
        ok: true,
        json: async () => ({
          success: true,
          intent: {
            intent: 'general_question',
            transcript: 'Hello',
            detectedLanguage: 'en',
            responseLanguage: 'en',
            targetModule: 'none',
            visionMode: 'scene',
            visionPrompt: '',
            confidence: 0.95,
            response: 'Hi there!'
          }
        })
      })
    });
    const { companion } = env.bootAllScripts();
    await companion.processNaturalVoiceCommand('Hello');
    // Wait for TTS onend (5ms) + 150ms acoustic guard so _standbyRecoveryTimer (800ms) is armed
    await new Promise((r) => setTimeout(r, 180));
    assert.ok(companion._standbyRecoveryTimer, '_standbyRecoveryTimer must be armed after response');

    // Start a new listening session while _standbyRecoveryTimer (800ms) is still pending
    companion.startCommandListening();
    assert.equal(companion.isListeningCommand, true);
    assert.equal(companion.currentState, 'listening');

    await new Promise((r) => setTimeout(r, 900));
    assert.equal(companion.isListeningCommand, true, 'Stale standby timer must NOT reset newer listening session');
    assert.equal(companion.currentState, 'listening');
    companion._stopAllListening();

    // Part B: Rapid speak('First') -> speak('Second') within 65ms settle must not let 'First' overwrite 'Second'
    const dispatchedTexts = [];
    const origSpeak = env.windowMock.speechSynthesis.speak;
    env.windowMock.speechSynthesis.speaking = true;
    env.windowMock.speechSynthesis.speak = (u) => dispatchedTexts.push(u.text);

    companion.speechService.speak('First stale message');
    env.windowMock.speechSynthesis.speaking = false;
    companion.speechService.isSpeaking = false;
    companion.speechService.speak('Second fresh message');

    await new Promise((r) => setTimeout(r, 120));
    assert.equal(dispatchedTexts.includes('First stale message'), false, 'Cancelled earlier timer must NOT overwrite newer speech');
    assert.equal(dispatchedTexts.includes('Second fresh message'), true);
    env.windowMock.speechSynthesis.speak = origSpeak;
    companion.destroy();
  });

  test('9. Queue Detector inline voice script uses saved EN/TE/HI language and stops on permission denial', () => {
    const qHtml = fs.readFileSync(path.join(__dirname, '../modules/queue-detection/index.html'), 'utf8');
    const scriptMatches = [...qHtml.matchAll(/<script>([\s\S]*?)<\/script>/g)];
    assert.ok(scriptMatches.length >= 1, 'Inline voice script must exist in queue-detection/index.html');
    const inlineCode = scriptMatches[scriptMatches.length - 1][1];

    const startCalls = [];
    let currentHref = '';
    const store = createStorageMock({ argus_language_preference: 'te' });
    const voices = [{ name: 'Vani', lang: 'te-IN' }];

    class QueueRecMock {
      constructor() {
        this.lang = '';
        QueueRecMock.latest = this;
      }
      start() {
        startCalls.push(this.lang);
        if (startCalls.length === 1) {
          // Simulate browser permission denial followed by browser onend event
          if (typeof this.onerror === 'function') this.onerror({ error: 'not-allowed' });
          if (typeof this.onend === 'function') this.onend();
        }
      }
      abort() {}
    }

    const mockWin = {
      SpeechRecognition: QueueRecMock,
      localStorage: store,
      speechSynthesis: { getVoices: () => voices },
      location: {
        get href() { return currentHref; },
        set href(v) { currentHref = v; }
      },
      addEventListener: () => {}
    };
    const prevWin = global.window;
    global.window = mockWin;
    global.localStorage = store;
    delete require.cache[require.resolve('../assets/js/argus-shared.js')];
    mockWin.ArgusShared = require('../assets/js/argus-shared.js');

    try {
      const fn = new Function('window', 'document', inlineCode);
      fn(mockWin, { hidden: false });

      assert.equal(startCalls[0], 'te-IN', 'Queue Detector voice recognition must use saved te-IN language');

      // Test localized Telugu & Hindi exit commands trigger navigation back to hub
      QueueRecMock.latest.onresult({ results: [[{ transcript: 'తిరిగి వెళ్ళు' }]] });
      assert.equal(currentHref, '../../index.html');
      currentHref = '';
      QueueRecMock.latest.onresult({ results: [[{ transcript: 'वापस जाओ' }]] });
      assert.equal(currentHref, '../../index.html');
    } finally {
      global.window = prevWin;
    }

    return new Promise((resolve) => {
      setTimeout(() => {
        assert.equal(startCalls.length, 1, 'Must NOT infinite-loop restart after not-allowed permission denial');
        resolve();
      }, 320);
    });
  });

  test('10. ArgusShared speech synthesis selects TE/HI voices & sets matching utterance.lang across module usage', () => {
    const dispatched = [];
    const store = createStorageMock({ argus_language_preference: 'te' });
    const mockVoices = [
      { name: 'Samantha', lang: 'en-US', default: true },
      { name: 'Vani', lang: 'te-IN', default: false },
      { name: 'Lekha', lang: 'hi-IN', default: false }
    ];
    const prevWin = global.window;
    const prevUtt = global.SpeechSynthesisUtterance;
    global.window = {
      localStorage: store,
      speechSynthesis: {
        speaking: false,
        pending: false,
        paused: false,
        getVoices: () => mockVoices,
        cancel: () => {},
        resume: () => {},
        speak: (u) => {
          dispatched.push({ text: u.text, lang: u.lang, voiceName: u.voice ? u.voice.name : '' });
          if (u.onend) u.onend();
        }
      }
    };
    global.SpeechSynthesisUtterance = function (text) { this.text = text; };

    try {
      ArgusShared.speech.speak('దారి ఖాళీగా ఉంది.');
      ArgusShared.speech.speak('रास्ता साफ है।', { lang: 'hi' });

      assert.equal(dispatched[0].lang, 'te-IN');
      assert.equal(dispatched[0].voiceName, 'Vani');
      assert.equal(dispatched[1].lang, 'hi-IN');
      assert.equal(dispatched[1].voiceName, 'Lekha');
    } finally {
      global.window = prevWin;
      global.SpeechSynthesisUtterance = prevUtt;
    }
  });

  test('11. Saved preference survives simulated page reloads, resolveModuleUrl sanitizes XSS & postJson aborts on timeout', async () => {
    // Part A: Two consecutive boot cycles preserve saved 'hi' without fallback to 'en'
    const persisted = createStorageMock();
    const env1 = createFullDashboardEnv({ initialSessionStorage: { argus_profile_skipped: 'true' } });
    // Copy persisted store into env1
    env1.localStore.setItem = (k, v) => persisted.setItem(k, v);
    env1.localStore.getItem = (k) => persisted.getItem(k);
    const { companion: c1 } = env1.bootAllScripts();
    c1.setLanguage('hi', true);
    c1.destroy();

    const env2 = createFullDashboardEnv({
      initialStorage: {
        argus_language_preference: persisted.getItem('argus_language_preference'),
        argus_user_profile: persisted.getItem('argus_user_profile')
      },
      initialSessionStorage: { argus_profile_skipped: 'true' }
    });
    const { companion: c2 } = env2.bootAllScripts();
    assert.equal(c2.savedAppLanguage, 'hi');
    assert.equal(c2.speechService.lang, 'hi-IN');
    c2.destroy();

    // Part B: Module URL builder safely encodes & preserves night-vision mode=ON
    const url = ArgusShared.navigation.resolveModuleUrl('visionaid', { mode: 'scene', prompt: '<script>x</script>hello' });
    assert.ok(url.startsWith('./modules/visual-explanation/index.html?mode=scene&prompt='));
    assert.equal(url.includes('<script>'), false);

    // Part C: postJson AbortController timeout rejects cleanly and aborts request
    let wasAborted = false;
    await assert.rejects(
      ArgusShared.api.postJson('/api/test', { a: 1 }, {
        timeoutMs: 1000,
        fetchImpl: () => {
          wasAborted = true;
          const err = new Error('Aborted');
          err.name = 'AbortError';
          return Promise.reject(err);
        }
      }),
      /Aborted/
    );
    assert.equal(wasAborted, true);
  });

  test('12. Intro stage mounts deterministic SVG eyes, morphs Eyes -> Argus + dashboard below, stops RAF & resumes 3D robot cleanly', () => {
    function createEl(tag, id, cls = []) {
      const attrs = new Map();
      const classes = new Set(cls);
      const listeners = new Map();
      const el = {
        tagName: tag.toUpperCase(),
        id,
        style: {},
        children: [],
        innerHTML: '',
        textContent: '',
        attributes: attrs,
        classList: {
          add: (...c) => c.forEach((x) => classes.add(x)),
          remove: (...c) => c.forEach((x) => classes.delete(x)),
          contains: (c) => classes.has(c)
        },
        setAttribute: (k, v) => attrs.set(k, String(v)),
        getAttribute: (k) => (attrs.has(k) ? attrs.get(k) : null),
        removeAttribute: (k) => attrs.delete(k),
        addEventListener: (ev, cb) => {
          if (!listeners.has(ev)) listeners.set(ev, []);
          listeners.get(ev).push(cb);
        },
        removeEventListener: (ev, cb) => {
          if (listeners.has(ev)) listeners.set(ev, listeners.get(ev).filter((f) => f !== cb));
        },
        querySelectorAll: () => [],
        querySelector: () => null,
        dispatch: (ev) => (listeners.get(ev.type) || []).forEach((cb) => cb(ev))
      };
      return el;
    }

    const stage = createEl('section', 'argus-intro-stage', ['argus-intro-stage']);
    const welcome = createEl('p', 'argus-intro-welcome');
    const eyes = createEl('div', 'argus-intro-eyes');
    const brandGroup = createEl('div', 'argus-intro-brand-group');
    const title = createEl('h2', 'argus-intro-title');
    const tag = createEl('p', 'argus-intro-tag');
    const hint = createEl('button', 'argus-intro-hint');
    const hintText = createEl('span', 'argus-intro-hint-text');
    const skipBtn = createEl('button', 'btn-skip-intro');
    const replayBtn = createEl('button', 'btn-replay-intro');
    const wrapper = createEl('div', 'companion-wrapper', ['companion-wrapper']);
    const hero = createEl('section', 'companion-robot-stage', ['companion-hero-section']);
    const tools = createEl('section', 'tools-grid', ['tools-grid-section']);
    const footer = createEl('footer', 'footer', ['companion-footer']);

    const docEl = createEl('html', 'html');
    const bodyEl = createEl('body', 'body');
    const winListeners = new Map();
    const dispatchedEvents = [];
    let rafCounter = 1;
    const cancelledRafs = [];
    let robotPausedState = 'uninitialized';

    const mockDoc = {
      hidden: false,
      documentElement: docEl,
      body: bodyEl,
      activeElement: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      getElementById: (id) => ({
        'argus-intro-stage': stage,
        'argus-intro-welcome': welcome,
        'argus-intro-eyes': eyes,
        'argus-intro-brand-group': brandGroup,
        'argus-intro-title': title,
        'argus-intro-tag': tag,
        'argus-intro-hint': hint,
        'argus-intro-hint-text': hintText,
        'btn-skip-intro': skipBtn,
        'btn-replay-intro': replayBtn,
        'companion-robot-stage': hero
      }[id] || null),
      querySelector: (sel) => ({
        '.companion-wrapper': wrapper,
        '.tools-grid-section': tools,
        '.companion-footer': footer
      }[sel] || null)
    };

    const mockWin = {
      scrollY: 0,
      innerWidth: 1280,
      innerHeight: 800,
      location: { search: '', hash: '' },
      matchMedia: () => ({ matches: false }),
      performance: { now: () => 0 },
      scrollTo: () => {},
      argusCompanion: {
        robot3D: {
          pause: () => { robotPausedState = 'paused'; },
          resume: () => { robotPausedState = 'resumed'; }
        }
      },
      requestAnimationFrame: () => rafCounter++,
      cancelAnimationFrame: (id) => cancelledRafs.push(id),
      addEventListener: (ev, cb) => {
        if (!winListeners.has(ev)) winListeners.set(ev, []);
        winListeners.get(ev).push(cb);
      },
      removeEventListener: () => {},
      dispatchEvent: (ev) => dispatchedEvents.push(ev.type),
      CustomEvent: function (name, opts) { this.type = name; this.detail = opts ? opts.detail : {}; }
    };

    const intro = new ArgusIntroController({ document: mockDoc, window: mockWin });
    assert.equal(intro.init(), true);
    assert.equal(bodyEl.classList.contains('intro-active'), true);
    assert.equal(robotPausedState, 'paused', '3D robot canvas stays paused while intro is running');
    assert.ok(eyes.innerHTML.includes('#ff6b1a') && eyes.innerHTML.includes('argus-eye-c0'));

    // T = 0.7: Welcome blurs in; Eyes still invisible
    intro.render(0.7);
    assert.ok(Number(welcome.style.opacity) > 0.7);
    assert.equal(Number(eyes.style.opacity), 0);

    // T = 5.0: Eyes & ARGUS AI visible together
    intro.render(5.0);
    assert.equal(eyes.style.opacity, '1.000');
    assert.equal(title.style.opacity, '1.000');
    assert.equal(hint.style.opacity, '1');

    // T = 5.65: Mid-morph — Eyes blurring & fading out while Argus + Form rise smoothly
    intro.render(5.65);
    assert.ok(Number(eyes.style.opacity) < 0.25);
    assert.ok(eyes.style.filter.includes('blur('));
    assert.ok(Number(wrapper.style.opacity) > 0.75);
    assert.equal(robotPausedState, 'resumed', '3D robot resumes smoothly during morph reveal');

    // Finish morph (T = 6): Eyes hidden, RAF cancelled, intro-active cleared, argus:intro-complete emitted
    intro._finishToDashboard({ skipped: false });
    assert.equal(intro.completed, true);
    assert.equal(bodyEl.classList.contains('intro-active'), false);
    assert.equal(stage.classList.contains('is-morphed-out'), true);
    assert.ok(cancelledRafs.length >= 1, 'Intro RAF must be cancelled after dashboard settles');
    assert.ok(dispatchedEvents.includes('argus:intro-complete'));

    // Once completed, scrolling back up or swiping down must NOT bring intro back
    const wheelCbs = winListeners.get('wheel') || [];
    wheelCbs.forEach((cb) => cb({ deltaY: -300, preventDefault: () => {} }));
    const tsCbs = winListeners.get('touchstart') || [];
    const teCbs = winListeners.get('touchend') || [];
    tsCbs.forEach((cb) => cb({ touches: [{ clientY: 100 }] }));
    teCbs.forEach((cb) => cb({ changedTouches: [{ clientY: 320 }] }));
    assert.equal(intro.completed, true, 'Scrolling back up after completion must keep dashboard active');
    assert.equal(robotPausedState, 'resumed');
    intro.destroy();
  });

  test('13. Reduced motion & ?nointro=1 bypass intro; ProfileSetupUI defers modal until argus:intro-complete when intro is active', () => {
    // 1. Reduced-motion & ?nointro=1 bypass check
    const docReduced = {
      documentElement: { classList: { add: () => {}, remove: () => {}, contains: () => false } },
      body: { classList: { add: () => {}, remove: () => {}, contains: () => false } },
      getElementById: (id) => (id === 'argus-intro-stage' ? { classList: { add: () => {}, remove: () => {} }, setAttribute: () => {} } : null),
      querySelector: () => ({ style: {}, classList: { add: () => {}, remove: () => {} } }),
      addEventListener: () => {}
    };
    const ctrl = new ArgusIntroController({
      document: docReduced,
      window: {
        location: { search: '?nointro=1', hash: '' },
        matchMedia: () => ({ matches: false }),
        dispatchEvent: () => {},
        CustomEvent: function (t) { this.type = t; }
      }
    });
    assert.equal(ctrl.init(), true);
    assert.equal(ctrl.completed, true);

    // 2. ProfileSetupUI onboarding modal wait check when intro-active class is present
    const profileJsPath = path.join(__dirname, '../assets/js/profile-setup-ui.js');
    const profileSrc = fs.readFileSync(profileJsPath, 'utf8');
    assert.match(profileSrc, /introActive[\s\S]*argus:intro-complete/, 'ProfileSetupUI must defer auto-open when intro-active is present');
  });

  test('14. White/Cream-White & Premium Orange color system applied across index, companion, robot, modals & all 6 modules without scroll-jank fixed backgrounds', () => {
    const readRel = (rel) => fs.readFileSync(path.join(__dirname, '../..', rel), 'utf8');
    const indexHtml = readRel('frontend/index.html');
    const introCss = readRel('frontend/assets/css/intro-stage.css');
    const companionCss = readRel('frontend/assets/css/companion-ui.css');
    const profileCss = readRel('frontend/assets/css/profile-setup.css');
    const sosCss = readRel('frontend/assets/css/sos-modal.css');
    const robotJs = readRel('frontend/assets/js/interactive-3d-robot.js');

    assert.ok(indexHtml.includes('id="argus-intro-stage"'));
    assert.ok(indexHtml.includes('assets/css/intro-stage.css'));
    assert.ok(indexHtml.includes('assets/js/intro-morph-controller.js'));
    assert.ok(indexHtml.includes('id="btn-skip-intro"'));
    assert.ok(indexHtml.includes('id="btn-replay-intro"'));
    assert.ok(introCss.includes('#ffffff') && introCss.includes('#111111') && introCss.includes('#ff6b1a'));
    assert.equal(/background-attachment\s*:\s*fixed/i.test(companionCss), false, 'Must not use laggy background-attachment: fixed');
    assert.ok(companionCss.includes('#FAF7F2') && companionCss.includes('#FF6B1A') && companionCss.includes('#141210'));
    assert.ok(profileCss.includes('#FFFDF9') && profileCss.includes('#FF6B1A') && sosCss.includes('#FFFDF9'));
    assert.ok(robotJs.includes('#FF6B1A') && robotJs.includes('pause()') && robotJs.includes('resume()'));

    // Check harmonized module stylesheets preserve safety states while adopting Cream-White + Orange ground
    assert.ok(readRel('frontend/modules/camera-check/style.css').includes('#FAF7F2') && readRel('frontend/modules/camera-check/style.css').includes('#FF6B1A'));
    assert.ok(readRel('frontend/modules/visual-explanation/vision-aid.css').includes('#FAF7F2') && readRel('frontend/modules/visual-explanation/vision-aid.css').includes('#FF6B1A'));
    assert.ok(readRel('frontend/modules/object-detection/style.css').includes('#FAF7F2') && readRel('frontend/modules/object-detection/style.css').includes('#FF6B1A'));
    assert.ok(readRel('frontend/modules/night-vision/style.css').includes('#faf7f2'));
    assert.ok(readRel('frontend/modules/queue-detection/style.css').includes('#faf7f2') && readRel('frontend/modules/queue-detection/style.css').includes('#FF6B1A'));
  });

  test('15. Intro stays completed per tab via sessionStorage and Queue Detector ignores TTS echo / casual single words', () => {
    // 1. Per-tab sessionStorage intro completion lock
    const tabSession = createStorageMock();
    const docStub = {
      documentElement: { classList: { add: () => {}, remove: () => {}, contains: () => false } },
      body: { classList: { add: () => {}, remove: () => {}, contains: () => false } },
      getElementById: (id) => (id === 'argus-intro-stage'
        ? { classList: { add: () => {}, remove: () => {} }, setAttribute: () => {}, removeAttribute: () => {}, style: {} }
        : { style: {}, addEventListener: () => {}, querySelectorAll: () => [] }),
      querySelector: () => ({ style: {}, classList: { add: () => {}, remove: () => {} } }),
      addEventListener: () => {},
      hidden: false
    };
    const firstVisitWin = {
      sessionStorage: tabSession,
      location: { search: '', hash: '' },
      matchMedia: () => ({ matches: false }),
      dispatchEvent: () => {},
      CustomEvent: function (t) { this.type = t; },
      requestAnimationFrame: () => 1,
      cancelAnimationFrame: () => {},
      addEventListener: () => {},
      removeEventListener: () => {}
    };
    const introFirst = new ArgusIntroController({ document: docStub, window: firstVisitWin });
    assert.equal(introFirst.init(), true);
    assert.equal(introFirst.completed, false, 'Fresh tab must start intro once');
    introFirst._finishToDashboard({ skipped: false });
    assert.equal(tabSession.getItem('argus_intro_completed'), '1');
    introFirst.destroy();

    // Navigating back to index.html in the same tab bypasses intro automatically
    const returnVisit = new ArgusIntroController({ document: docStub, window: firstVisitWin });
    assert.equal(returnVisit.init(), true);
    assert.equal(returnVisit.completed, true, 'Returning within same tab must not replay intro');

    // Fresh tab sessionStorage starts empty and replays intro once
    const freshTab = new ArgusIntroController({
      document: docStub,
      window: { ...firstVisitWin, sessionStorage: createStorageMock() }
    });
    assert.equal(freshTab.init(), true);
    assert.equal(freshTab.completed, false);
    freshTab.destroy();

    // 2. Queue Detector voice listener ignores TTS speaking, interim, low-confidence & single ambient words
    const qHtml = fs.readFileSync(path.join(__dirname, '../modules/queue-detection/index.html'), 'utf8');
    const scriptMatches = [...qHtml.matchAll(/<script>([\s\S]*?)<\/script>/g)];
    const inlineCode = scriptMatches[scriptMatches.length - 1][1];
    let navTarget = '';
    const synthMock = { speaking: true, pending: false, getVoices: () => [{ name: 'Ravi', lang: 'en-IN' }] };
    class RecSpy {
      constructor() { RecSpy.latest = this; }
      start() {}
      abort() {}
    }
    const qWin = {
      SpeechRecognition: RecSpy,
      localStorage: createStorageMock({ argus_language_preference: 'en' }),
      speechSynthesis: synthMock,
      location: { get href() { return navTarget; }, set href(v) { navTarget = v; } },
      addEventListener: () => {}
    };
    const prevWin = global.window;
    global.window = qWin;
    delete require.cache[require.resolve('../assets/js/argus-shared.js')];
    qWin.ArgusShared = require('../assets/js/argus-shared.js');
    try {
      new Function('window', 'document', inlineCode)(qWin, { hidden: false });

      // While TTS is speaking, even "go back" is ignored
      RecSpy.latest.onresult({ results: [[{ transcript: 'go back', confidence: 0.95 }]] });
      assert.equal(navTarget, '');

      // When quiet, interim results, low confidence, and casual single words ("return", "exit") do not hijack
      synthMock.speaking = false;
      const interim = [{ transcript: 'go back', confidence: 0.95 }];
      interim.isFinal = false;
      RecSpy.latest.onresult({ results: [interim] });
      RecSpy.latest.onresult({ results: [[{ transcript: 'go back', confidence: 0.4 }]] });
      RecSpy.latest.onresult({ results: [[{ transcript: 'please return near the exit', confidence: 0.95 }]] });
      assert.equal(navTarget, '');

      // Explicit multi-word exit command still navigates back cleanly
      RecSpy.latest.onresult({ results: [[{ transcript: 'go back', confidence: 0.95 }]] });
      assert.equal(navTarget, '../../index.html');
    } finally {
      global.window = prevWin;
    }
  });
});
